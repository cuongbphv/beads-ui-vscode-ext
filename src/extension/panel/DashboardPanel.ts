/**
 * The dashboard webview: a single reused panel, a strict CSP, and the
 * postMessage plumbing that connects it to the RPC router.
 */
import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';

import type { TranscriptBackfill, TranscriptBlock, TranscriptPage } from '../../shared/fleet';
import { isRpcRequest, type DashboardTab, type HostEvent } from '../../shared/protocol';
import type { FleetService } from '../fleet/FleetService';
import { TranscriptTailer, type TranscriptResolution } from '../fleet/TranscriptTailer';
import { bindVisibility, type BeadsStore } from '../store';
import { handleRequest, isMutation, type RouterHost } from './router';

/** What `extension.ts` supplies; this panel adds `fleetSubscribe`/`fleetUnsubscribe` itself. */
type ExtensionHost = Pick<RouterHost, 'revealBead' | 'bdUpdateStatus' | 'updateBd' | 'listHandoffs' | 'openHandoff' | 'startAgent'>;

export class DashboardPanel implements vscode.Disposable {
  private static current: DashboardPanel | undefined;

  static show(
    context: vscode.ExtensionContext,
    store: BeadsStore,
    fleet: FleetService,
    host: ExtensionHost,
    tab?: DashboardTab,
  ): DashboardPanel {
    const column = vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.One;

    if (DashboardPanel.current) {
      DashboardPanel.current.panel.reveal(column);
      if (tab) DashboardPanel.current.post({ kind: 'event', name: 'setTab', tab });
      return DashboardPanel.current;
    }

    const panel = vscode.window.createWebviewPanel('beadsDashboard.dashboard', 'Beads Dashboard', column, {
      enableScripts: true,
      // Keep the React tree alive when the user tabs away; rebuilding it means
      // another full bd fan-out.
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist'),
        vscode.Uri.joinPath(context.extensionUri, 'media')],
    });

    DashboardPanel.current = new DashboardPanel(context, panel, store, fleet, host, tab);
    return DashboardPanel.current;
  }

  static get active(): DashboardPanel | undefined {
    return DashboardPanel.current;
  }

  private readonly disposables: vscode.Disposable[] = [];

  /** Whether this webview session has called `subscribeFleet` and not yet `unsubscribeFleet`. */
  private fleetSubscribed = false;
  /** Whether the webview shows worktrees, and so needs their git status measured. */
  private fleetWorktrees = true;
  /** Non-`undefined` exactly while `fleet.observe()` is held for this panel; see `syncFleetObservation`. */
  private fleetHold: vscode.Disposable | undefined;
  /**
   * One tailer per panel — the Fleet tab only ever shows one transcript at a
   * time, and `TranscriptTailer` itself already enforces "a new subscribe
   * replaces the old one" (see its own class doc). Path resolution reuses
   * `fleet.filePathFor`/`fleet.transcriptsBaseDir` rather than re-deriving
   * `~/.claude/projects` layout here.
   */
  private readonly transcriptTailer: TranscriptTailer;

  /**
   * True once the webview's `ready` handshake message has arrived. Before
   * that, its `window.addEventListener('message', ...)` has not attached yet,
   * so anything posted is silently dropped — no error, no retry. `focus()`
   * queues into `pendingFocusId` instead of posting while this is false.
   */
  private ready = false;
  /**
   * The most recent bead id passed to `focus()` before `ready` fired, replayed
   * once it does (see `onMessage`'s `ready` branch). A second `focus()` call
   * before `ready` simply overwrites this — only the latest requested focus
   * matters, same as if both calls had landed after `ready`.
   */
  private pendingFocusId: string | undefined;

  private constructor(
    context: vscode.ExtensionContext,
    private readonly panel: vscode.WebviewPanel,
    private readonly store: BeadsStore,
    private readonly fleet: FleetService,
    private readonly host: ExtensionHost,
    private readonly initialTab?: DashboardTab,
  ) {
    panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'activity-bar.svg');
    panel.webview.html = this.render(context, panel.webview);

    this.transcriptTailer = new TranscriptTailer((targetId) => this.resolveTranscriptTarget(targetId));

    this.disposables.push(
      panel.webview.onDidReceiveMessage((message: unknown) => void this.onMessage(message)),
      panel.onDidDispose(() => this.dispose()),
      // A dashboard in a background tab is not being watched; `retainContextWhenHidden`
      // keeps its React tree alive, so it costs nothing to stop polling for it.
      bindVisibility(store, {
        get visible() {
          return panel.visible;
        },
        onDidChange: (listener) => panel.onDidChangeViewState(() => listener()),
      }),
      // A panel that drops out of view (another editor tab takes focus) is not
      // being watched either, even if the webview stayed subscribed to Fleet
      // from a previous frame — same discipline as the bd store's poll gate,
      // just keyed on "subscribed AND visible" instead of "visible" alone.
      panel.onDidChangeViewState(() => this.syncFleetObservation()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('beadsDashboard.showClosed')) this.postSettings();
      }),
      // Anything that changes the snapshot — a poll, a tree action, another
      // window's mutation — is pushed straight into the open panel.
      store.onDidChange((state) => {
        // The store keeps its last good snapshot through a failure. Re-sending
        // it would read as a successful refresh and clear the webview's error.
        if (state.loading) return;
        if (state.error) this.post({ kind: 'event', name: 'error', error: state.error });
        else if (state.snapshot) this.post({ kind: 'event', name: 'issuesChanged', snapshot: state.snapshot });
      }),
      fleet.onDidChange((snapshot) => {
        if (this.fleetSubscribed) this.post({ kind: 'event', name: 'fleetChanged', fleet: snapshot });
      }),
      fleet.onDidError((message) => {
        if (this.fleetSubscribed) this.post({ kind: 'event', name: 'fleetError', message: message ?? null });
      }),
    );
  }

  /** `RouterHost.fleetSubscribe`: start forwarding `fleetChanged` to this webview session. */
  fleetSubscribe(worktrees = true): void {
    this.fleetSubscribed = true;
    if (this.fleetWorktrees !== worktrees) {
      this.fleetHold?.dispose();
      this.fleetHold = undefined;
      this.fleetWorktrees = worktrees;
    }
    this.syncFleetObservation();
    // Catch the new subscriber up on whatever is already known, exactly like
    // the `ready` handler below does for `getSnapshot` — otherwise a fresh
    // subscriber waits out a full discovery tick for its first frame.
    if (this.fleet.snapshot) this.post({ kind: 'event', name: 'fleetChanged', fleet: this.fleet.snapshot });
    if (this.fleet.lastError) this.post({ kind: 'event', name: 'fleetError', message: this.fleet.lastError });
  }

  /** `RouterHost.fleetUnsubscribe`: stop forwarding `fleetChanged` to this webview session. */
  fleetUnsubscribe(): void {
    this.fleetSubscribed = false;
    this.syncFleetObservation();
  }

  /** `RouterHost.revealBead`: delegates to the extension-level host supplied at construction. */
  revealBead(id: string): void {
    this.host.revealBead(id);
  }

  bdUpdateStatus(): ReturnType<RouterHost['bdUpdateStatus']> {
    return this.host.bdUpdateStatus();
  }

  updateBd(): Promise<void> {
    return this.host.updateBd();
  }

  listHandoffs(): ReturnType<RouterHost['listHandoffs']> {
    return this.host.listHandoffs();
  }

  openHandoff(file: string): Promise<void> {
    return this.host.openHandoff(file);
  }

  startAgent(...args: Parameters<RouterHost['startAgent']>): void {
    this.host.startAgent(...args);
  }

  /**
   * `RouterHost.transcriptSubscribe`: start (or switch) this panel's single
   * transcript tail. `TranscriptTailer.subscribe` itself cancels whatever was
   * previously tailed, so there is nothing extra to release here first.
   */
  transcriptSubscribe(targetId: string): Promise<TranscriptBackfill> {
    return this.transcriptTailer.subscribe(targetId, (payload) => {
      this.post({
        kind: 'event',
        name: 'transcriptAppend',
        targetId,
        events: payload.events,
        totalBytes: payload.totalBytes,
        ...(payload.degraded ? { degraded: true } : {}),
      });
    });
  }

  transcriptPage(targetId: string, beforeOffset: number): Promise<TranscriptPage> {
    return this.transcriptTailer.page(targetId, beforeOffset);
  }

  transcriptBlock(targetId: string, sourceKey: string, blockIndex: number): Promise<TranscriptBlock> {
    return this.transcriptTailer.fullBlock(targetId, sourceKey, blockIndex);
  }

  /** `RouterHost.transcriptUnsubscribe`: stop tailing, if `targetId` is still the active one. */
  transcriptUnsubscribe(targetId: string): void {
    this.transcriptTailer.unsubscribe(targetId);
  }

  /**
   * Resolve a transcript `targetId` to the file/base-directory pair
   * `TranscriptTailer` needs, reusing `FleetService`'s already-discovered
   * session/worker associations and provider-specific containment base.
   */
  private resolveTranscriptTarget(targetId: string): TranscriptResolution | null {
    return this.fleet.transcriptLocationFor(targetId);
  }

  /**
   * `fleet.observe()` is held exactly while a webview session has subscribed
   * *and* this panel is on screen — holding it while merely subscribed would
   * keep discovery running for a panel sitting in a background tab, which is
   * exactly the cost `bindVisibility` exists to avoid for the bd store.
   */
  private syncFleetObservation(): void {
    const shouldObserve = this.fleetSubscribed && this.panel.visible;
    if (shouldObserve && !this.fleetHold) this.fleetHold = this.fleet.observe({ worktrees: this.fleetWorktrees });
    else if (!shouldObserve && this.fleetHold) {
      this.fleetHold.dispose();
      this.fleetHold = undefined;
    }
  }

  /**
   * Focus an issue in the open dashboard (used by the tree's click handler).
   * On a cold open, the panel/webview was just created by `DashboardPanel.show`
   * and its message listener has not attached yet — posting now would be
   * dropped silently, so the id is queued and replayed once `ready` fires
   * (see `onMessage`).
   */
  focus(id: string): void {
    this.panel.reveal(this.panel.viewColumn);
    if (this.ready) this.post({ kind: 'event', name: 'focusBead', id });
    else this.pendingFocusId = id;
  }

  setTab(tab: DashboardTab): void {
    this.post({ kind: 'event', name: 'setTab', tab });
  }

  private post(event: HostEvent): void {
    void this.panel.webview.postMessage(event);
  }

  /**
   * Push the settings the webview honours. Sent on connect and on change: the
   * webview has no `vscode`, so this is the only way `beadsDashboard.showClosed`
   * can reach the board it is documented to control.
   */
  private postSettings(): void {
    const config = vscode.workspace.getConfiguration('beadsDashboard');
    this.post({
      kind: 'event',
      name: 'settings',
      settings: { showClosed: config.get<boolean>('showClosed', true) },
    });
  }

  private async onMessage(message: unknown): Promise<void> {
    if ((message as { kind?: string })?.kind === 'ready') {
      // Before the data, so the first render already knows whether closed issues
      // belong on the board.
      this.postSettings();
      if (this.initialTab) this.post({ kind: 'event', name: 'setTab', tab: this.initialTab });
      const state = await this.store.loaded();
      if (state.snapshot) {
        this.post({ kind: 'event', name: 'issuesChanged', snapshot: state.snapshot });
      }
      if (state.error) this.post({ kind: 'event', name: 'error', error: state.error });

      // Only now is the webview guaranteed to have its message listener
      // attached. Flip the flag and replay whatever `focus()` queued while
      // this panel was still cold — see `focus()` and `pendingFocusId` above.
      this.ready = true;
      if (this.pendingFocusId !== undefined) {
        this.post({ kind: 'event', name: 'focusBead', id: this.pendingFocusId });
        this.pendingFocusId = undefined;
      }
      return;
    }

    if (!isRpcRequest(message)) return;

    const response = await handleRequest(this.store, this, message);
    void this.panel.webview.postMessage(response);

    // A mutation already fired the store's change event via BdMutations, which
    // broadcasts the fresh snapshot; nothing more to do but surface failures.
    if (!response.ok && isMutation(message.method)) {
      void vscode.window.showErrorMessage(`bd: ${response.error.message}`);
    }
  }

  /**
   * CSP: scripts and styles are nonce-gated and same-origin only. No remote
   * fonts, no CDN — the panel must work offline.
   */
  private render(context: vscode.ExtensionContext, webview: vscode.Webview): string {
    const nonce = randomBytes(16).toString('base64');
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview.js'),
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview.css'),
    );

    const csp = [
      `default-src 'none'`,
      `img-src ${webview.cspSource} data:`,
      `style-src ${webview.cspSource} 'nonce-${nonce}'`,
      `script-src 'nonce-${nonce}'`,
      `font-src ${webview.cspSource}`,
    ].join('; ');

    return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="${csp}" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <link href="${styleUri}" rel="stylesheet" />
    <title>Beads Dashboard</title>
  </head>
  <body>
    <div id="root"></div>
    <script nonce="${nonce}" src="${scriptUri}"></script>
  </body>
</html>`;
  }

  dispose(): void {
    DashboardPanel.current = undefined;
    this.fleetHold?.dispose();
    this.fleetHold = undefined;
    this.transcriptTailer.dispose();
    for (const disposable of this.disposables) disposable.dispose();
    this.panel.dispose();
  }
}
