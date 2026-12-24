/**
 * Discovering the fleet: which Claude Code sessions are running as fleet
 * orchestrators/workers against this workspace, which git worktrees exist
 * alongside it, and how each worktree's git status looks right now.
 *
 * This is the third deliberate process-spawn point outside `BdService` (after
 * `actor.ts`'s `git config user.name`): it shells out to `git worktree list`,
 * `git status`, and `git diff` — via `./worktree-git.ts` — to answer "what has
 * changed in this worktree", never a beads operation. Fleet data is not `bd`
 * data, so it does not go through `BdService`, but it owes the same
 * discipline that class is a contract for: every spawn is read-only, every
 * spawn is bounded, and a spawn failure degrades one row rather than the
 * whole snapshot.
 *
 * Discovery itself reads `~/.claude/projects/<mangled-cwd>` — Claude Code's
 * own transcript store, encoded per `./lib/session-locator.ts` — never a
 * `bd`/beads path, so cardinal sin #1 (never read `.beads/issues.jsonl`
 * directly) does not apply here: this is a different product's data, read
 * because the Fleet tab exists to watch it. A missing `~/.claude/projects`
 * degrades to a `'no-claude-dir'` snapshot rather than throwing.
 *
 * Watcher experiment (beads-ui-vscode-ext-37b): `~/.claude/projects` sits
 * outside every workspace folder, so whether
 * `vscode.workspace.createFileSystemWatcher` even fires for a `RelativePattern`
 * rooted there was `[Unverified]` going in — VS Code does not document this,
 * and some watcher backends silently no-op outside a workspace. Measured
 * against a real Extension Development Host (not assumed): it works. Three
 * runs each wrote a file, appended to it, then wrote a second file, all
 * inside a fresh out-of-workspace temp directory; `onDidChange` fired every
 * time (3/3, immediately), and `onDidCreate` fired for the *second* file
 * every time but never for the very first file created ~500ms after the
 * watcher was registered (latency measured at ~6.1s each run — i.e. it
 * caught the second file, not the first). That reads as a real, working
 * native watcher with a short startup race right after registration, not an
 * unsupported or silently-broken API. Given that race is bounded to the
 * first moments after `observe()` starts — exactly when the immediate
 * `tick()` below already covers it — the watcher is wired in as a fast path
 * (`scheduleWatchTick`), and polling (`DISCOVERY_INTERVAL_MS`) stays the
 * always-on baseline regardless: a missed or delayed watcher event costs at
 * most one poll interval, never a stuck snapshot.
 */
import type { Dirent } from 'node:fs';
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import * as vscode from 'vscode';

import type {
  FleetMessage,
  FleetOrchestrator,
  FleetSnapshot,
  FleetWorker,
  FleetWorktree,
  TranscriptTarget,
  WorktreeGitStatus,
} from '../../shared/fleet';
import { ActivityScanner } from './ActivityScanner';
import { matchWorktreesToBeads, type MatchableWorker, type MatchableWorktree } from './lib/bead-match';
import { findProjectDirFor } from './lib/session-locator';
import { beadIdInBrief, parseCodexAssignment, parseSpawnBrief } from './lib/spawn-brief';
import { Debouncer } from '../poll-gate';
import { listWorktrees, WorktreeGitProbe, type DiscoveredWorktree } from './worktree-git';
import type { TranscriptResolution } from './TranscriptTailer';

/** How often discovery re-scans while at least one subscriber is watching. */
export const DISCOVERY_INTERVAL_MS = 5_000;
/** Coalescing window for `fleetChanged` — a burst of filesystem events collapses into one push. */
export const EMIT_DEBOUNCE_MS = 500;
/**
 * Coalescing window for the `~/.claude/projects` file watcher's fast path —
 * a burst of writes (a transcript appending several lines) collapses into one
 * extra `tick()` instead of one per event. This is purely a latency
 * optimization on top of `DISCOVERY_INTERVAL_MS`'s poll, never a replacement
 * for it: see the class doc's "watcher experiment" note.
 */
export const WATCH_DEBOUNCE_MS = 300;
/** A worker with no transcript activity inside this window reads as idle, not running. */
const ACTIVE_WINDOW_MS = 2 * 60 * 1000;
/** How much of an agent transcript's first line is read to find its spawn brief. */
const BRIEF_READ_CAP_BYTES = 64 * 1024;
/** `briefSummary` is for a one-line list row, not a second copy of the brief. */
const BRIEF_SUMMARY_CAP_CHARS = 240;
const CODEX_META_READ_CAP_BYTES = 64 * 1024;
const CODEX_SCAN_CHUNK_BYTES = 64 * 1024;
const CODEX_SPAWN_SCAN_CAP_BYTES = 64 * 1024 * 1024;
const CODEX_MAX_SESSION_FILES = 500;
const CODEX_MAX_DIRECTORIES = 100;
/** The snapshot is pushed whole on every change, so it carries only the recent conversation. */
const MAX_SNAPSHOT_MESSAGES = 200;

/** A transcript found by discovery, with what is needed to open and scan it. */
interface TranscriptFile {
  target: TranscriptTarget;
  /** The session the target belongs to; for a session, itself. */
  sessionId: string;
  path: string;
  baseDir: string;
  modifiedAt: string | null;
}

interface CodexSessionMeta {
  id: string;
  cwd: string;
  parentId: string | null;
  agentPath: string | null;
  filePath: string;
}

interface CodexSpawnCursor {
  offset: number;
  pending: Buffer;
  briefs: Map<string, string>;
}

export interface FleetServiceOptions {
  /** Override for `~/.claude/projects` — the test suite points this at a fixture directory. */
  projectsRoot?: string;
  /** Override for `~/.codex/sessions` — tests use an isolated fixture tree. */
  codexSessionsRoot?: string;
  /** Override for the discovery tick cadence. Production always uses the default. */
  intervalMs?: number;
  /** Injectable clock, for the test suite. */
  now?: () => number;
}

export class FleetService implements vscode.Disposable {
  private readonly projectsRoot: string;
  private readonly codexSessionsRoot: string;
  private readonly intervalMs: number;
  private readonly now: () => number;
  private readonly gitProbe: WorktreeGitProbe;
  private readonly emitDebouncer: Debouncer;

  private timer: NodeJS.Timeout | undefined;
  /** The fast-path watcher on `projectsRoot` — live only while `observers > 0`, same as `timer`. */
  private watcher: vscode.FileSystemWatcher | undefined;
  private watchDebounceTimer: NodeJS.Timeout | undefined;
  private observers = 0;
  /** Observers that also show worktrees, whose git status costs a process each to measure. */
  private worktreeObservers = 0;
  private scanning: Promise<void> | undefined;
  private lastEmittedComparable: string | undefined;
  private current: FleetSnapshot | undefined;
  private discoveryError: string | undefined;
  /** The on-disk directory name matching `cwd`, cached from the last successful scan (P4's transcript resolution). */
  private projectDirName: string | null = null;
  /** Claude Code transcripts by target, from the last completed scan. */
  private claudeFiles = new Map<TranscriptTarget, TranscriptFile>();
  /** Spawn briefs by transcript path. The first message of a transcript never changes. */
  private readonly briefs = new Map<string, string>();
  private readonly activity: ActivityScanner;
  private readonly codexMetaCache = new Map<string, CodexSessionMeta>();
  private readonly codexSpawnCursors = new Map<string, CodexSpawnCursor>();
  private readonly codexSessionPaths = new Map<string, string>();

  private readonly emitter = new vscode.EventEmitter<FleetSnapshot>();
  /** Fires with a fresh snapshot — debounced and skipped on no real change; see `maybeEmit`. */
  readonly onDidChange = this.emitter.event;
  private readonly errorEmitter = new vscode.EventEmitter<string | undefined>();
  /** A failed scan keeps the last good snapshot but must be visible to subscribers. */
  readonly onDidError = this.errorEmitter.event;

  constructor(
    private readonly cwd: string,
    private readonly log: (message: string) => void = () => {},
    options: FleetServiceOptions = {},
  ) {
    this.projectsRoot = options.projectsRoot ?? join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
    this.codexSessionsRoot = options.codexSessionsRoot ?? join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');
    this.intervalMs = options.intervalMs ?? DISCOVERY_INTERVAL_MS;
    this.now = options.now ?? Date.now;
    this.gitProbe = new WorktreeGitProbe(undefined, this.now);
    this.activity = new ActivityScanner(log, this.now);
    this.emitDebouncer = new Debouncer(EMIT_DEBOUNCE_MS, this.now);
  }

  /** The last snapshot computed, if any — for a fresh subscriber to catch up on without waiting for a tick. */
  get snapshot(): FleetSnapshot | undefined {
    return this.current;
  }

  get lastError(): string | undefined {
    return this.discoveryError;
  }

  /**
   * The directory every transcript path this service resolves must live
   * under — `TranscriptTailer`'s containment-check base. `null` until at
   * least one scan has found the project directory matching `cwd`.
   */
  get transcriptsBaseDir(): string | null {
    return this.projectDirName ? join(this.projectsRoot, this.projectDirName) : null;
  }

  /**
   * Resolve a transcript `targetId` (`agent:<agentId>` or `session:<sessionId>`,
   * per `TranscriptTarget`) to the absolute path of its transcript file, using
   * the session/worker associations the last scan already discovered — never
   * a fresh directory walk (Fleet P4 reuses P3's discovery here rather than
   * re-deriving it). Returns `null` when the project directory, or the
   * specific agent/session, is not (yet) known.
   */
  filePathFor(targetId: string): string | null {
    return this.claudeFiles.get(targetId as TranscriptTarget)?.path ?? null;
  }

  /** Resolve a discovered target with its own provider's containment base. */
  transcriptLocationFor(targetId: string): TranscriptResolution | null {
    if (targetId.startsWith('agent:')) {
      const agentId = targetId.slice('agent:'.length);
      const worker = this.current?.workers.find((candidate) => candidate.agentId === agentId);
      if (!worker) return null;
      if (worker.provider === 'codex') {
        const filePath = this.codexSessionPaths.get(agentId);
        return filePath ? { filePath, baseDir: this.codexSessionsRoot, provider: 'codex' } : null;
      }
    } else if (targetId.startsWith('session:')) {
      const sessionId = targetId.slice('session:'.length);
      const orchestrator = this.current?.orchestrators.find((candidate) => candidate.sessionId === sessionId);
      if (!orchestrator) return null;
      if (orchestrator.provider === 'codex') {
        const filePath = this.codexSessionPaths.get(sessionId);
        return filePath ? { filePath, baseDir: this.codexSessionsRoot, provider: 'codex' } : null;
      }
    } else return null;

    const file = this.claudeFiles.get(targetId as TranscriptTarget);
    return file ? { filePath: file.path, baseDir: file.baseDir, provider: 'claude' } : null;
  }

  /**
   * Register a subscriber as watching. Dispose the result to stop: the last
   * release also stops the timer, so nothing scans the filesystem or spawns
   * git while nobody is looking (verified in `FleetService.test.ts` and in
   * the bead's own closing simulation via a call counter).
   *
   * Pass `worktrees: false` to watch only which agents work on which issues:
   * the Board and the issue pane need that and never show a git status.
   */
  observe({ worktrees = true }: { worktrees?: boolean } = {}): vscode.Disposable {
    this.observers += 1;
    if (worktrees) this.worktreeObservers += 1;
    if (this.observers > 1 && worktrees && this.worktreeObservers === 1) {
      // A scan already under way may have skipped git, so measure in a new one.
      void (this.scanning ?? Promise.resolve()).then(() => this.tick());
    }
    if (this.observers === 1) {
      this.restartTimer();
      this.startWatcher();
      void this.tick();
    }

    let released = false;
    return {
      dispose: () => {
        if (released) return;
        released = true;
        if (worktrees) this.worktreeObservers -= 1;
        this.observers = Math.max(0, this.observers - 1);
        if (this.observers === 0) {
          this.restartTimer();
          this.stopWatcher();
        }
      },
    };
  }

  /** One discovery cycle: scan, then emit if the result is new. Public for the unit suite. */
  async tick(): Promise<void> {
    if (this.scanning) return this.scanning;

    this.scanning = (async () => {
      try {
        const snapshot = await this.scan();
        this.current = snapshot;
        if (this.discoveryError) {
          this.discoveryError = undefined;
          this.errorEmitter.fire(undefined);
        }
        this.maybeEmit(snapshot);
      } catch (error) {
        const message = errorMessage(error);
        this.log(`fleet discovery failed: ${message}`);
        if (message !== this.discoveryError) {
          this.discoveryError = message;
          this.errorEmitter.fire(message);
        }
      } finally {
        this.scanning = undefined;
      }
    })();

    return this.scanning;
  }

  private maybeEmit(snapshot: FleetSnapshot): void {
    const comparable = comparableJson(snapshot);
    // Unchanged since the last push: never worth an event, and never worth
    // spending the debounce window on either.
    if (comparable === this.lastEmittedComparable) return;
    if (!this.emitDebouncer.signal()) return;

    this.lastEmittedComparable = comparable;
    this.emitter.fire(snapshot);
  }

  private restartTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    if (this.observers === 0) return;
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
  }

  /**
   * Best-effort fast path on top of the poll: watch `projectsRoot` for any
   * create/change/delete and schedule an extra `tick()` shortly after,
   * rather than waiting out the rest of the current poll interval. Never a
   * substitute for the timer above — see the class doc's watcher experiment
   * — so a watcher that fails to construct (or never fires) just leaves
   * discovery exactly as fast as the poll, no worse.
   */
  private startWatcher(): void {
    if (this.watcher) return;
    try {
      const pattern = new vscode.RelativePattern(vscode.Uri.file(this.projectsRoot), '**/*');
      this.watcher = vscode.workspace.createFileSystemWatcher(pattern);
      const onEvent = (): void => this.scheduleWatchTick();
      this.watcher.onDidCreate(onEvent);
      this.watcher.onDidChange(onEvent);
      this.watcher.onDidDelete(onEvent);
    } catch (error) {
      this.log(`fleet discovery: could not start a file watcher for ${this.projectsRoot}: ${errorMessage(error)}`);
      this.watcher = undefined;
    }
  }

  private stopWatcher(): void {
    if (this.watchDebounceTimer) clearTimeout(this.watchDebounceTimer);
    this.watchDebounceTimer = undefined;
    this.watcher?.dispose();
    this.watcher = undefined;
  }

  private scheduleWatchTick(): void {
    if (this.watchDebounceTimer) clearTimeout(this.watchDebounceTimer);
    this.watchDebounceTimer = setTimeout(() => void this.tick(), WATCH_DEBOUNCE_MS);
  }

  private async scan(): Promise<FleetSnapshot> {
    const generatedAt = new Date().toISOString();
    let checkouts: DiscoveredWorktree[] = [];
    try {
      checkouts = await listWorktrees(this.cwd);
    } catch (error) {
      this.log(`fleet discovery: git worktree list failed: ${errorMessage(error)}`);
    }
    // A session opened inside a worktree of this repository works on the same issues.
    const directories = [...new Set([
      resolve(this.cwd),
      ...checkouts.filter((worktree) => !worktree.bare).map((worktree) => resolve(worktree.path)),
    ])];
    const [claude, codex] = await Promise.all([
      this.discoverSessions(directories),
      this.discoverCodexSessions(directories, checkouts),
    ]);
    const files = [...claude.files, ...codex.files];
    await this.activity.scan(files);

    const issuesOf = new Map(files.map((file) => [file.target, this.activity.activityOf(file.path)?.issues ?? []]));
    const workers = [...claude.workers, ...codex.workers].map((worker) => {
      const issues = issuesOf.get(`agent:${worker.agentId}`) ?? [];
      return issues.length > 0 ? { ...worker, issues } : worker;
    });
    // A session is listed when it spawned a worker, or when it worked on an issue itself.
    const orchestrators = [...claude.orchestrators, ...codex.orchestrators]
      .map((session) => {
        const issues = issuesOf.get(`session:${session.sessionId}`) ?? [];
        return {
          ...session,
          status: workerStatus(session.lastActivityAt, this.now()),
          ...(issues.length > 0 ? { issues } : {}),
        };
      })
      .filter((session) => session.workerIds.length > 0 || session.issues !== undefined);
    const messages = this.conversation(files, codex.agentNames);
    // Only what the snapshot lists can be opened.
    const listed = new Set<string>([
      ...workers.map((worker) => `agent:${worker.agentId}`),
      ...orchestrators.map((session) => `session:${session.sessionId}`),
    ]);
    this.claudeFiles = new Map(
      claude.files.filter((file) => listed.has(file.target)).map((file) => [file.target, file]),
    );

    const { worktrees, orphanWorktrees } = await this.measureWorktrees(checkouts, workers);
    const providerDegraded = {
      ...(claude.degraded ? { claude: claude.degraded.reason } : {}),
      ...(codex.degraded ? { codex: codex.degraded.reason } : {}),
    };

    return {
      orchestrators,
      workers,
      worktrees,
      orphanWorktrees,
      ...(messages.length > 0 ? { messages } : {}),
      degraded: workers.length === 0 ? claude.degraded : undefined,
      providerDegraded: Object.keys(providerDegraded).length > 0 ? providerDegraded : undefined,
      generatedAt,
    };
  }

  /** Every scanned message with its endpoints resolved to transcripts, oldest first. */
  private conversation(files: TranscriptFile[], agentNames: ReadonlyMap<string, TranscriptTarget>): FleetMessage[] {
    const targets = new Set(files.map((file) => file.target));
    const resolveName = (name: string, file: TranscriptFile): TranscriptTarget | null => {
      if (name === 'self') return file.target;
      if (name === 'main' || name === '/root') return `session:${file.sessionId}`;
      if (targets.has(`agent:${name}`)) return `agent:${name}`;
      return agentNames.get(`${file.sessionId}:${name.split('/').filter(Boolean).at(-1) ?? ''}`) ?? null;
    };

    const byKey = new Map<string, FleetMessage>();
    for (const file of files) {
      for (const raw of this.activity.activityOf(file.path)?.messages ?? []) {
        const from = resolveName(raw.from, file);
        if (!from) continue; // Not an agent of this workspace: nothing to open or link.
        const to = resolveName(raw.to, file);
        // A message to the main agent is stored by both sides; the text and the two ends identify it.
        const key = raw.kind === 'message' ? `${from}>${to ?? raw.to}:${raw.text}:${raw.at?.slice(0, 13) ?? ''}` : raw.id;
        if (byKey.has(key)) continue;
        byKey.set(key, {
          id: `${file.sessionId}:${raw.id}`, kind: raw.kind, at: raw.at, from, to, toName: raw.to,
          text: raw.text, truncated: raw.truncated,
          ...(raw.failure ? { failure: raw.failure } : {}),
        });
      }
    }
    return [...byKey.values()]
      .sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''))
      .slice(-MAX_SNAPSHOT_MESSAGES);
  }

  /**
   * Walk the `~/.claude/projects` directory of each checkout for session
   * transcripts and the `subagents/agent-*.jsonl` files of their workers.
   * Whether a session without workers belongs in the fleet depends on what it
   * did, so that is decided by `scan` once transcripts are read.
   */
  private async discoverSessions(directories: string[]): Promise<{
    orchestrators: FleetOrchestrator[];
    workers: FleetWorker[];
    files: TranscriptFile[];
    degraded?: { reason: string };
  }> {
    const nothing = { orchestrators: [], workers: [], files: [] };
    let projectDirNames: string[];
    try {
      const entries = await fs.readdir(this.projectsRoot, { withFileTypes: true });
      projectDirNames = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    } catch (error) {
      this.projectDirName = null;
      if (isEnoent(error)) return { ...nothing, degraded: { reason: 'no-claude-dir' } };
      this.log(`fleet discovery: could not read ${this.projectsRoot}: ${errorMessage(error)}`);
      return { ...nothing, degraded: { reason: 'claude-read-error' } };
    }

    this.projectDirName = findProjectDirFor(projectDirNames, this.cwd);
    const projectPaths = new Set(
      directories
        .map((directory) => findProjectDirFor(projectDirNames, directory))
        .filter((name): name is string => name !== null)
        .map((name) => join(this.projectsRoot, name)),
    );
    const found = await Promise.all([...projectPaths].map((path) => this.readProject(path)));
    return {
      orchestrators: found.flatMap((project) => project.orchestrators),
      workers: found.flatMap((project) => project.workers),
      files: found.flatMap((project) => project.files),
      ...(found.some((project) => project.failed) ? { degraded: { reason: 'claude-read-error' } } : {}),
    };
  }

  private async readProject(projectPath: string): Promise<{
    orchestrators: FleetOrchestrator[];
    workers: FleetWorker[];
    files: TranscriptFile[];
    failed: boolean;
  }> {
    const orchestrators: FleetOrchestrator[] = [];
    const workers: FleetWorker[] = [];
    const files: TranscriptFile[] = [];
    let topEntries: Dirent[];
    try {
      topEntries = await fs.readdir(projectPath, { withFileTypes: true });
    } catch (error) {
      this.log(`fleet discovery: could not read ${projectPath}: ${errorMessage(error)}`);
      return { orchestrators, workers, files, failed: true };
    }

    for (const entry of topEntries) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      const sessionId = entry.name.slice(0, -'.jsonl'.length);
      const path = join(projectPath, entry.name);
      const lastActivityAt = await mtimeIso(path);
      files.push({ target: `session:${sessionId}`, sessionId, path, baseDir: projectPath, modifiedAt: lastActivityAt });

      const subagentsDir = join(projectPath, sessionId, 'subagents');
      // No `subagents` directory: an ordinary session, with no workers to list.
      const agentEntries = await fs.readdir(subagentsDir, { withFileTypes: true }).catch((): Dirent[] => []);
      const workerIds: string[] = [];
      for (const file of agentEntries) {
        const agentId = file.isFile() ? /^agent-(.+)\.jsonl$/.exec(file.name)?.[1] : undefined;
        if (!agentId) continue;
        const agentPath = join(subagentsDir, file.name);
        const worker = await this.readWorker(agentId, sessionId, agentPath);
        workers.push(worker);
        workerIds.push(agentId);
        files.push({
          target: `agent:${agentId}`, sessionId, path: agentPath, baseDir: projectPath,
          modifiedAt: worker.lastActivityAt,
        });
      }
      orchestrators.push({ sessionId, workerIds, lastActivityAt });
    }

    return { orchestrators, workers, files, failed: false };
  }

  private async readWorker(agentId: string, sessionId: string, filePath: string): Promise<FleetWorker> {
    const lastActivityAt = await mtimeIso(filePath);
    const brief = this.briefs.get(filePath) ?? await readFirstUserMessage(filePath);
    if (brief) this.briefs.set(filePath, brief.slice(0, BRIEF_READ_CAP_BYTES));
    const parsed = brief ? parseSpawnBrief(brief) : null;

    return {
      agentId,
      sessionId,
      beadId: parsed?.beadId ?? (brief ? beadIdInBrief(brief) : null),
      worktreePath: parsed?.worktreePath ?? null,
      briefSummary: brief ? firstLineOf(brief) : '',
      lastActivityAt,
      status: workerStatus(lastActivityAt, this.now()),
    };
  }

  /** Discover Codex rollout files by metadata, then attach children via parent thread ids. */
  private async discoverCodexSessions(directories: string[], checkouts: DiscoveredWorktree[]): Promise<{
    orchestrators: FleetOrchestrator[];
    workers: FleetWorker[];
    files: TranscriptFile[];
    /** `<session id>:<task name>` to the worker it names; Codex addresses messages by task name. */
    agentNames: Map<string, TranscriptTarget>;
    degraded?: { reason: string };
  }> {
    const nothing = { orchestrators: [], workers: [], files: [], agentNames: new Map<string, TranscriptTarget>() };
    const paths: string[] = [];
    let visited = 0;
    let malformed = false;
    let limited = false;
    const visit = async (dir: string): Promise<void> => {
      if (++visited > CODEX_MAX_DIRECTORIES || paths.length >= CODEX_MAX_SESSION_FILES) {
        limited = true;
        return;
      }
      let entries: Dirent[];
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch (error) {
        if (dir === this.codexSessionsRoot) throw error;
        malformed = true;
        return;
      }
      // YYYY/MM/DD directories and rollout timestamps sort newest first.
      for (const entry of entries.sort((a, b) => b.name.localeCompare(a.name))) {
        if (paths.length >= CODEX_MAX_SESSION_FILES) {
          limited = true;
          break;
        }
        const path = join(dir, entry.name);
        if (entry.isDirectory()) await visit(path);
        else if (entry.isFile() && /^rollout-.*\.jsonl$/.test(entry.name)) paths.push(path);
      }
    };

    try {
      await visit(this.codexSessionsRoot);
    } catch (error) {
      if (isEnoent(error)) return { ...nothing, degraded: { reason: 'no-codex-dir' } };
      this.log(`fleet discovery: could not read Codex sessions: ${errorMessage(error)}`);
      return { ...nothing, degraded: { reason: 'codex-read-error' } };
    }

    const fileSet = new Set(paths);
    for (const path of this.codexMetaCache.keys()) {
      if (!fileSet.has(path)) this.codexMetaCache.delete(path);
    }
    for (const path of this.codexSpawnCursors.keys()) {
      if (!fileSet.has(path)) this.codexSpawnCursors.delete(path);
    }

    const metas: CodexSessionMeta[] = [];
    this.codexSessionPaths.clear();
    for (const filePath of paths) {
      const meta = this.codexMetaCache.get(filePath) ?? await readCodexMeta(filePath);
      if (meta) {
        this.codexMetaCache.set(filePath, meta);
        metas.push(meta);
        this.codexSessionPaths.set(meta.id, filePath);
      }
      else malformed = true;
    }
    const byId = new Map(metas.map((meta) => [meta.id, meta]));
    const workspaces = new Set(directories);
    const children = new Map<string, CodexSessionMeta[]>();
    for (const meta of metas) {
      if (!meta.parentId || !byId.has(meta.parentId)) continue;
      const siblings = children.get(meta.parentId) ?? [];
      siblings.push(meta);
      children.set(meta.parentId, siblings);
    }

    const orchestrators: FleetOrchestrator[] = [];
    const workers: FleetWorker[] = [];
    // Only registered worktrees are candidates for an assignment inferred from
    // a bead ID/task name. A missing or ambiguous match stays unclaimed.
    const codexWorktreePaths = checkouts
      .filter((worktree) => !worktree.bare && /^wt-/i.test(worktree.dirName))
      .map((worktree) => worktree.path);
    const files: TranscriptFile[] = [];
    const agentNames = new Map<string, TranscriptTarget>();
    for (const meta of metas) {
      // A worker of a known session is listed under its parent, not on its own.
      if (!workspaces.has(resolve(meta.cwd)) || (meta.parentId && byId.has(meta.parentId) && !children.has(meta.id))) continue;
      const directChildren = children.get(meta.id) ?? [];
      const briefs = directChildren.length > 0
        ? await this.readCodexSpawnBriefs(meta.filePath) : new Map<string, string>();
      const sessionActivityAt = await mtimeIso(meta.filePath);
      files.push({
        target: `session:${meta.id}`, sessionId: meta.id, path: meta.filePath,
        baseDir: this.codexSessionsRoot, modifiedAt: sessionActivityAt,
      });
      for (const child of directChildren) {
        const taskName = child.agentPath?.split('/').filter(Boolean).at(-1) ?? '';
        const brief = briefs.get(taskName) ?? '';
        const parsed = parseCodexAssignment(brief, taskName, codexWorktreePaths);
        const lastActivityAt = await mtimeIso(child.filePath);
        if (taskName) agentNames.set(`${meta.id}:${taskName}`, `agent:${child.id}`);
        files.push({
          target: `agent:${child.id}`, sessionId: meta.id, path: child.filePath,
          baseDir: this.codexSessionsRoot, modifiedAt: lastActivityAt,
        });
        workers.push({
          provider: 'codex',
          agentId: child.id,
          sessionId: meta.id,
          beadId: parsed?.beadId ?? null,
          worktreePath: parsed?.worktreePath ?? null,
          briefSummary: codexBriefSummary(brief, taskName, child.id),
          lastActivityAt,
          status: workerStatus(lastActivityAt, this.now()),
        });
      }
      orchestrators.push({
        provider: 'codex',
        sessionId: meta.id,
        workerIds: directChildren.map((child) => child.id),
        lastActivityAt: sessionActivityAt,
      });
    }
    return {
      orchestrators,
      workers,
      files,
      agentNames,
      degraded: limited ? { reason: 'codex-scan-limited' }
        : malformed ? { reason: 'codex-read-error' } : undefined,
    };
  }

  /** Incrementally inspect only spawn calls; never retain message history. */
  private async readCodexSpawnBriefs(filePath: string): Promise<Map<string, string>> {
    let cursor = this.codexSpawnCursors.get(filePath);
    if (!cursor) {
      cursor = { offset: 0, pending: Buffer.alloc(0), briefs: new Map() };
      this.codexSpawnCursors.set(filePath, cursor);
    }
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    try {
      handle = await fs.open(filePath, 'r');
      const size = (await handle.stat()).size;
      if (size < cursor.offset) {
        cursor.offset = 0;
        cursor.pending = Buffer.alloc(0);
        cursor.briefs.clear();
      }
      const end = Math.min(size, cursor.offset + CODEX_SPAWN_SCAN_CAP_BYTES);
      const buffer = Buffer.alloc(CODEX_SCAN_CHUNK_BYTES);
      while (cursor.offset < end) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, end - cursor.offset), cursor.offset);
        if (!bytesRead) break;
        cursor.offset += bytesRead;
        const chunk = Buffer.concat([cursor.pending, buffer.subarray(0, bytesRead)]);
        let start = 0;
        for (let index = 0; index < chunk.length; index++) {
          if (chunk[index] !== 10) continue;
          const line = chunk.subarray(start, index).toString('utf8');
          if (line.includes('spawn_agent')) {
            try {
              const record = JSON.parse(line) as { payload?: { type?: string; name?: string; arguments?: string } };
              if (record.payload?.type === 'function_call' && record.payload.name === 'spawn_agent') {
                const args = JSON.parse(record.payload.arguments ?? '{}') as { task_name?: string; message?: string };
                if (typeof args.task_name === 'string' && typeof args.message === 'string') {
                  cursor.briefs.set(args.task_name, args.message.slice(0, BRIEF_READ_CAP_BYTES));
                }
              }
            } catch { /* An incomplete or malformed rollout line is skipped. */ }
          }
          start = index + 1;
        }
        cursor.pending = chunk.subarray(start);
        if (cursor.pending.length > 1024 * 1024) cursor.pending = Buffer.alloc(0);
      }
    } catch (error) {
      this.log(`fleet discovery: could not read Codex spawn metadata: ${errorMessage(error)}`);
    } finally {
      await handle?.close().catch(() => {});
    }
    return cursor.briefs;
  }

  /**
   * Match worktrees to issues and measure each one's git status. Only `wt-*`
   * directories are the Fleet tab's business — the primary checkout (this
   * workspace itself) is never something a worker spawns, and would
   * otherwise show up as a permanently "orphaned" worktree.
   */
  private async measureWorktrees(
    discovered: DiscoveredWorktree[],
    workers: FleetWorker[],
  ): Promise<{ worktrees: FleetWorktree[]; orphanWorktrees: string[] }> {
    const fleetWorktrees = discovered.filter((worktree) => !worktree.bare && /^wt-/i.test(worktree.dirName));

    const matchableWorktrees: MatchableWorktree[] = fleetWorktrees.map((worktree) => ({
      path: worktree.path,
      dirName: worktree.dirName,
    }));
    const matchableWorkers: MatchableWorker[] = workers.map((worker) => ({
      agentId: worker.agentId,
      beadId: worker.beadId,
      worktreePath: worker.worktreePath,
    }));
    const { worktreeToBeadId, orphanWorktrees } = matchWorktreesToBeads(matchableWorktrees, matchableWorkers);

    const worktrees = await Promise.all(
      fleetWorktrees.map(async (worktree): Promise<FleetWorktree> => ({
        path: worktree.path,
        dirName: worktree.dirName,
        git: await this.gitStatusOf(worktree),
        beadId: worktreeToBeadId.get(worktree.path) ?? null,
      })),
    );

    return { worktrees, orphanWorktrees };
  }

  /** Spawns git only for an observer that shows it; otherwise the last reading, if there is one. */
  private async gitStatusOf(worktree: DiscoveredWorktree): Promise<WorktreeGitStatus | undefined> {
    if (this.observers === 0 || this.worktreeObservers > 0) {
      return this.gitProbe.statusFor(worktree.path, worktree.branch);
    }
    return this.current?.worktrees.find((known) => known.path === worktree.path)?.git;
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.stopWatcher();
    this.emitter.dispose();
    this.errorEmitter.dispose();
  }
}

function workerStatus(lastActivityAt: string | null, now: number): FleetWorker['status'] {
  if (!lastActivityAt) return 'unknown';
  const timestamp = Date.parse(lastActivityAt);
  if (Number.isNaN(timestamp)) return 'unknown';
  return now - timestamp <= ACTIVE_WINDOW_MS ? 'running' : 'idle';
}

/** Read one bounded JSONL metadata line; Codex embeds large base instructions in it. */
async function readCodexMeta(filePath: string): Promise<CodexSessionMeta | null> {
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    handle = await fs.open(filePath, 'r');
    const buffer = Buffer.alloc(CODEX_META_READ_CAP_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const end = buffer.subarray(0, bytesRead).indexOf(10);
    if (end < 0) return null;
    const record = JSON.parse(buffer.subarray(0, end).toString('utf8')) as {
      type?: string;
      payload?: Record<string, unknown>;
    };
    const payload = record.payload;
    if (record.type !== 'session_meta' || !payload) return null;
    if (typeof payload.id !== 'string' || typeof payload.cwd !== 'string') return null;
    const parentId = typeof payload.parent_thread_id === 'string' ? payload.parent_thread_id
      : typeof payload.forked_from_id === 'string' ? payload.forked_from_id : null;
    return {
      id: payload.id,
      cwd: payload.cwd,
      parentId,
      agentPath: typeof payload.agent_path === 'string' ? payload.agent_path : null,
      filePath,
    };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function mtimeIso(filePath: string): Promise<string | null> {
  try {
    const stat = await fs.stat(filePath);
    return stat.mtime.toISOString();
  } catch {
    return null;
  }
}

/**
 * Read just enough of an agent transcript to find its first user message, the
 * spawn brief, without loading a file that can run into the megabytes. Claude
 * Code may write attachment or context records ahead of it. Returns `null` when
 * the capped window holds no readable brief; the caller then leaves the worker
 * unmatched rather than guessing.
 */
async function readFirstUserMessage(filePath: string): Promise<string | null> {
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    handle = await fs.open(filePath, 'r');
    const buffer = Buffer.alloc(BRIEF_READ_CAP_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, BRIEF_READ_CAP_BYTES, 0);
    const text = buffer.subarray(0, bytesRead).toString('utf8');
    for (const line of text.split('\n')) {
      const brief = userMessageText(line);
      if (brief?.trim()) return brief;
    }
    return null;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/** The text of one transcript line when it is a user message, else `null`. */
function userMessageText(line: string): string | null {
  let record: { type?: string; message?: { role?: string; content?: unknown } };
  try {
    record = JSON.parse(line) as typeof record;
  } catch {
    return null; // Blank, malformed, or cut off by the read cap.
  }
  if ((record?.type ?? record?.message?.role ?? 'user') !== 'user') return null;
  const content = record?.message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  return content
    .map((block) =>
      block && typeof block === 'object' && typeof (block as { text?: unknown }).text === 'string'
        ? (block as { text: string }).text
        : '',
    )
    .join('\n');
}

function firstLineOf(text: string): string {
  const line = text.split('\n')[0] ?? '';
  return line.length > BRIEF_SUMMARY_CAP_CHARS ? `${line.slice(0, BRIEF_SUMMARY_CAP_CHARS)}…` : line;
}

/** Codex may store a spawn message as an opaque encoded token. It is useful
 * for neither task matching nor a human-readable worker label; show the
 * stable agent name instead of leaking a truncated token into Fleet. */
function codexBriefSummary(brief: string, taskName: string, agentId: string): string {
  const line = brief.split('\n')[0]?.trim() ?? '';
  if (!line || (line.length >= 80 && /^[A-Za-z0-9+/_=-]+$/.test(line))) {
    return `Codex agent ${taskName || agentId}`;
  }
  return firstLineOf(brief);
}

/**
 * The same snapshot in JSON, minus the timestamps that change on every scan
 * regardless of whether anything real did (`generatedAt`, each worktree's
 * `git.measuredAt`) — what `maybeEmit` diffs to decide whether a tick was a
 * no-op.
 */
function comparableJson(snapshot: FleetSnapshot): string {
  return JSON.stringify(snapshot, (key, value) =>
    key === 'generatedAt' || key === 'measuredAt' ? undefined : value,
  );
}

function isEnoent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === 'ENOENT';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
