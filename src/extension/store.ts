/**
 * One cached snapshot, shared by every view.
 *
 * The tree and the dashboard both want the same data at the same moment; going
 * through the store means one `bd` fan-out per refresh instead of two, and one
 * place that decides when a refresh is due.
 */
import * as vscode from 'vscode';
import * as path from 'node:path';

import type { DashboardSnapshot } from '../shared/types';
import type { RpcError } from '../shared/protocol';
import { BdService, BdError } from './bd/BdService';
import { BdQueries } from './bd/queries';
import { BdMutations } from './bd/mutations';
import { ChangeProbeStrategy } from './bd/change-probe';
import { Debouncer, effectivePollSeconds, pollingEnabled } from './poll-gate';
import type { SnapshotCache } from './snapshot-cache';

export interface StoreState {
  snapshot?: DashboardSnapshot;
  error?: RpcError;
  loading: boolean;
}

/**
 * Cadence of the change probe when a Beads view is on screen.
 *
 * The headline use of this extension is watching an agent file and close beads
 * while you work, so "you have to press Refresh" is not an acceptable default.
 * What makes a live default affordable is that a tick is *not* a refresh: it is
 * one `bd list --limit 1` fingerprint (see `BdQueries.watermark`), and the
 * six-way snapshot fan-out only runs when that fingerprint moves.
 */
export const DEFAULT_POLL_SECONDS = 5;

/**
 * Probe ticks between forced full refreshes.
 *
 * The fingerprint cannot see two writes to the same issue inside the same
 * second, and a `bd delete` leaves a tombstone the list filters out. Neither is
 * worth a more expensive probe, but both would otherwise leave the view stale
 * indefinitely — so once a minute the answer is taken from the data itself.
 */
const FULL_RESYNC_TICKS = 12;

/**
 * Bind a view's visibility to the store's poll gate.
 *
 * Polling is charged to whoever is looking: the panel and each tree view hold an
 * observer while they are on screen and release it when they are not, so a
 * window sitting on an unrelated file spawns no `bd` at all.
 */
export function bindVisibility(
  store: BeadsStore,
  view: { visible: boolean; onDidChange: (listener: () => void) => vscode.Disposable },
): vscode.Disposable {
  let hold: vscode.Disposable | undefined = view.visible ? store.observe() : undefined;

  const subscription = view.onDidChange(() => {
    if (view.visible && !hold) hold = store.observe();
    else if (!view.visible && hold) {
      hold.dispose();
      hold = undefined;
    }
  });

  return {
    dispose: () => {
      subscription.dispose();
      hold?.dispose();
    },
  };
}

/** Normalise anything thrown below us into the shape the webview renders. */
export function toRpcError(error: unknown): RpcError {
  if (error instanceof BdError) return error.rpcError;
  return {
    kind: 'unknown',
    message: error instanceof Error ? error.message : String(error),
  };
}

export class BeadsStore implements vscode.Disposable {
  readonly bd: BdService;
  readonly queries: BdQueries;
  readonly mutations: BdMutations;

  private state: StoreState = { loading: false };
  private pollTimer: NodeJS.Timeout | undefined;
  private pending: Promise<StoreState> | undefined;

  /** How many views are currently on screen. Polling runs only above zero. */
  private observers = 0;
  /**
   * The change probe: decides whether a tick is news, and owns the 12-tick
   * full-resync backstop. See `src/extension/bd/change-probe.ts`.
   */
  private readonly changeProbe: ChangeProbeStrategy;

  /**
   * Whether the `.beads/last-touched` watcher has fired at least once.
   *
   * Stays false — and the fallback timer stays at the headline cadence — until
   * an event actually proves the watcher works on this filesystem. See
   * `effectivePollSeconds`.
   */
  private watcherActive = false;
  /** Coalesces a burst of writes behind one `.beads/last-touched` event into one probe. */
  private watchDebouncer = new Debouncer();
  private watchedBeadsDir: string | undefined;
  private watcherBinding: vscode.Disposable[] = [];

  private readonly emitter = new vscode.EventEmitter<StoreState>();
  /** Fires on every state transition: loading, loaded, failed. */
  readonly onDidChange = this.emitter.event;

  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    readonly workspaceFolder: vscode.WorkspaceFolder,
    private readonly output: vscode.OutputChannel,
    private readonly cache?: Pick<SnapshotCache, 'read' | 'write'>,
  ) {
    this.bd = new BdService({
      cwd: workspaceFolder.uri.fsPath,
      bdPath: config().get<string>('bdPath'),
      log: (message) => this.output.appendLine(message),
    });
    this.queries = new BdQueries(this.bd);
    this.mutations = new BdMutations(this.bd);
    this.changeProbe = new ChangeProbeStrategy(this.queries, FULL_RESYNC_TICKS);

    // Any write we make invalidates the cache immediately — this is the
    // "refresh after mutation" half of DEC-004.
    this.disposables.push({ dispose: this.mutations.onChanged(() => void this.refresh()) });

    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('beadsDashboard.pollIntervalSeconds')) this.restartPolling();
        if (event.affectsConfiguration('beadsDashboard.issueLimit')) void this.refresh();
        // The `bd-not-found` toast sends the user to this setting, so the fix it
        // recommends has to work where it lands. `BdQueries`, `BdMutations` and
        // the mutation subscription above all hold this exact `BdService`, so it
        // is retargeted in place rather than rebuilt.
        if (event.affectsConfiguration('beadsDashboard.bdPath')) {
          this.bd.setBdPath(config().get<string>('bdPath'));
          this.reloadWithNewBd();
        }
      }),
      // An unfocused window cannot be watched, so it is not worth a process. The
      // catch-up probe on the way back in is what makes that safe.
      vscode.window.onDidChangeWindowState(() => {
        this.restartPolling();
        if (vscode.window.state.focused) void this.tick();
      }),
    );

    this.restartPolling();
  }

  /**
   * The watcher fired. Nobody is looking (`observers === 0`) means nothing
   * spawns; otherwise the debouncer coalesces a burst into one probe, which
   * runs through `tick()` — never a direct `refresh()` — so the existing
   * watermark check and 12-tick backstop stay the single source of truth for
   * whether anything actually changed.
   *
   * `watcherActive` flips on the first event of any kind, observed or not: it
   * is proof the watcher works on this filesystem, which is what the fallback
   * cadence in `restartPolling` cares about.
   */
  private readonly handleWatcherSignal = (): void => {
    const provenJustNow = !this.watcherActive;
    this.watcherActive = true;
    if (provenJustNow) this.restartPolling();

    if (this.observers === 0) return;
    if (!this.watchDebouncer.signal()) return;
    void this.tick();
  };

  /** Bind the doorbell to the directory that this snapshot's bd commands used.
   * A worktree or BEADS_DIR may resolve outside the opened workspace folder. */
  private bindWatcher(beadsDir: string | undefined): void {
    if (typeof beadsDir !== 'string' || !path.isAbsolute(beadsDir) || beadsDir === this.watchedBeadsDir) return;
    for (const disposable of this.watcherBinding) disposable.dispose();
    this.watcherBinding = [];
    this.watchedBeadsDir = undefined;
    this.watcherActive = false;
    this.watchDebouncer = new Debouncer();
    this.restartPolling();

    try {
      // last-touched may be created later; both events are doorbells only.
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(beadsDir), 'last-touched'),
      );
      this.watcherBinding = [
        watcher,
        watcher.onDidChange(this.handleWatcherSignal),
        watcher.onDidCreate(this.handleWatcherSignal),
      ];
      this.watchedBeadsDir = beadsDir;
    } catch (error) {
      this.output.appendLine(`watcher unavailable: ${toRpcError(error).message}`);
      // The normal probe timer remains at the configured cadence.
    }
  }

  /** A different bd is in place, by setting or by update: relearn it, then reload. */
  reloadWithNewBd(): void {
    this.bd.forgetExecutable();
    this.queries.forgetVocabulary();
    this.changeProbe.restart();
    void this.refresh();
  }

  /** Show what the last session saw until bd answers. A real snapshot is never replaced. */
  async restore(): Promise<void> {
    const snapshot = await this.cache?.read();
    if (snapshot && !this.state.snapshot) this.setState({ ...this.state, snapshot });
  }

  get current(): StoreState {
    return this.state;
  }

  /**
   * Register a view as on screen. Dispose the result when it is hidden.
   *
   * The first observer also probes immediately: a view that was hidden while an
   * agent worked would otherwise show a stale board for up to one interval.
   */
  observe(): vscode.Disposable {
    this.observers += 1;
    if (this.observers === 1) {
      this.restartPolling();
      void this.tick();
    }

    let released = false;
    return {
      dispose: () => {
        if (released) return;
        released = true;
        this.observers = Math.max(0, this.observers - 1);
        if (this.observers === 0) this.restartPolling();
      },
    };
  }

  /**
   * A caller arrived while a fetch was already in flight (see `refresh()`).
   * That fetch's underlying `bd` calls were launched before this caller
   * showed up, so its answer can miss whatever this caller wanted reflected
   * (e.g. its own just-completed mutation). Set inside `refresh()`, consumed
   * once by the single loop at the bottom of it — never causes more than one
   * extra fetch pass per flag set, and each pass can only set it again from
   * a genuinely new external call, not from anything internal to the loop.
   */
  private refreshQueued = false;

  /**
   * The state once there is something to show. Joins a fetch already running
   * instead of calling `refresh()`, which would queue a second one behind it.
   */
  async loaded(): Promise<StoreState> {
    return this.state.snapshot ? this.state : (this.pending ?? this.refresh());
  }

  /** Refresh, coalescing concurrent callers onto one in-flight fetch. */
  async refresh(): Promise<StoreState> {
    if (this.pending) {
      this.refreshQueued = true;
      return this.pending;
    }

    // Plain loop, not recursion into `refresh()`: everyone awaiting
    // `this.pending` gets the *last* pass's result, and there is exactly one
    // `loading: true` transition for the whole call, however many passes it
    // takes — re-entering the public `refresh()` here would have re-fired
    // `setState({loading: true})` on every trailing pass, which is what
    // produced beads-ui-vscode-ext-9e9.9's sustained-render regression
    // (reverted at e1ed87b): each pass's own two state flips (loading true,
    // then false+data) kept the board re-laying-out for as long as new
    // callers kept arriving. `this.pending` is cleared exactly once, here,
    // inside the one function that sets it — clearing it in every awaiting
    // caller instead would race: a caller's `finally` could fire after a
    // *later* refresh cycle had already replaced `this.pending`, wiping out
    // that newer cycle's in-flight marker and breaking its coalescing.
    this.setState({ ...this.state, loading: true, error: undefined });
    this.pending = (async () => {
      let result: StoreState;
      do {
        this.refreshQueued = false;
        result = await this.fetchOnce();
      } while (this.refreshQueued);
      this.pending = undefined;
      return result;
    })();

    return this.pending;
  }

  private async fetchOnce(): Promise<StoreState> {
    try {
      const limit = config().get<number>('issueLimit') ?? 2000;
      const snapshot = await this.queries.snapshot(limit);
      this.bindWatcher(snapshot.context.beads_dir);
      // The data is now current by definition; let the next probe re-establish
      // the fingerprint instead of guessing it from these rows.
      this.changeProbe.reset();
      void this.cache?.write(snapshot);
      return this.setState({ snapshot, loading: false, error: undefined });
    } catch (error) {
      const rpcError = toRpcError(error);
      this.output.appendLine(`refresh failed: ${rpcError.kind}: ${rpcError.message}`);
      if (rpcError.detail) this.output.appendLine(rpcError.detail);
      // Keep the last good snapshot on screen; a transient bd failure should
      // not blank the board.
      return this.setState({ ...this.state, loading: false, error: rpcError });
    }
  }

  private setState(next: StoreState): StoreState {
    this.state = next;
    this.emitter.fire(next);
    return next;
  }

  /**
   * One cycle of the change probe.
   *
   * Public for the unit suite, which drives it directly rather than waiting on a
   * timer. Delegates the "is this news?" decision to `changeProbe` (see
   * `src/extension/bd/change-probe.ts`) — that object owns the fingerprint
   * bookkeeping and the 12-tick full-resync backstop; this method's own job is
   * unchanged from before extraction: skip while a refresh is already in
   * flight, and never let a failed probe blank the board or spam the log.
   */
  async tick(): Promise<void> {
    // A refresh already in flight will answer the same question, and its
    // completion resets the fingerprint.
    if (this.pending) return;

    try {
      if (await this.changeProbe.shouldRefresh()) await this.refresh();
    } catch (error) {
      // A probe that fails is not news: `refresh()` owns error reporting, and a
      // transient failure must not blank the board or spam the log every tick.
      this.output.appendLine(`poll probe failed: ${toRpcError(error).message}`);
    }
  }

  private restartPolling(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = undefined;

    // `0` still means "never poll" — the escape hatch for anyone who wants the
    // extension to spawn nothing it was not asked to spawn. Nobody looking, or a
    // window in the background, costs no process either.
    const configured = config().get<number>('pollIntervalSeconds') ?? DEFAULT_POLL_SECONDS;
    if (!pollingEnabled(configured, this.observers, vscode.window.state.focused)) return;

    // Once the watcher has proven it fires, the timer is only a backstop for
    // the changes it cannot see (another workspace's `bd`, a clock skewed
    // filesystem, …), so it can afford to run six times slower.
    const seconds = effectivePollSeconds(configured, this.watcherActive);
    this.pollTimer = setInterval(() => void this.tick(), seconds * 1000);
  }

  dispose(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    for (const disposable of this.watcherBinding) disposable.dispose();
    this.emitter.dispose();
    for (const disposable of this.disposables) disposable.dispose();
  }
}

function config(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration('beadsDashboard');
}
