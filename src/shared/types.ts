/**
 * Framework-free data model shared by the extension host and the webview.
 *
 * Field names mirror the JSON that `bd --json` emits (verified against
 * bd 1.1.2). Nothing here may import `vscode` or `react`.
 */

/** A beads status category. Kanban columns are grouped by this, never by name. */
export type StatusCategory = 'active' | 'wip' | 'done' | 'frozen' | 'unspecified';

/**
 * A status as reported by `bd statuses --json`. Statuses are user-extensible in
 * beads, so this list is loaded at runtime and never hardcoded.
 */
export interface StatusDef {
  name: string;
  category: StatusCategory;
  description?: string;
  /** Single-character glyph bd suggests for the status (e.g. "○", "◐", "✓"). */
  icon?: string;
  /** True when the status is user-defined rather than built into bd. */
  custom?: boolean;
}

/** An issue type as reported by `bd types --json`. Also user-extensible. */
export interface IssueTypeDef {
  name: string;
  description?: string;
  custom?: boolean;
}

/** Priority is an int 0..4 where 0 is most urgent. 0 is meaningful, never "unset". */
export type Priority = 0 | 1 | 2 | 3 | 4;

/**
 * One entry of a bead's `dependencies` array.
 *
 * bd reports this two different ways and both have to be understood:
 *
 *   `bd list --json`  → the raw edge: `{issue_id, depends_on_id, type}`
 *   `bd show --long`  → the *resolved* issue, with the edge kind moved onto it
 *                       as `dependency_type` and the id in `id`
 *
 * Reading the wrong one silently loses the whole Epic → Task hierarchy, so
 * `edgeTargetId` / `edgeKind` below are the only supported way to read it.
 */
export interface BeadDependency {
  /** Edge form: the issue the edge belongs to. */
  issue_id?: string;
  /** Edge form: the issue depended upon. */
  depends_on_id?: string;
  /** Edge form: `blocks` | `parent-child` | `related` | `discovered-from`. */
  type?: string;
  /** Resolved form: the depended-upon issue's id. */
  id?: string;
  /** Resolved form: its title, already fetched. */
  title?: string;
  /** Resolved form: the edge kind. */
  dependency_type?: string;
  status?: string;
  issue_type?: string;
  priority?: number;
  created_at?: string;
  created_by?: string;
  metadata?: string;
}

/** The id this edge points at, whichever shape bd used. */
export function edgeTargetId(edge: BeadDependency): string | undefined {
  return edge.depends_on_id ?? edge.id;
}

/** The kind of this edge, whichever shape bd used. */
export function edgeKind(edge: BeadDependency): string | undefined {
  return edge.type ?? edge.dependency_type;
}

/** The edge type beads uses to model the Epic → Task hierarchy. */
export const PARENT_CHILD = 'parent-child';

/**
 * The two core types that describe *plan* rather than work: an epic spans many
 * issues, a milestone marks a set of them complete and "contains no work
 * itself" (bd's own wording). Both belong in the plan section of the sidebar and
 * neither belongs in a triage list of unowned work.
 */
export const PLAN_TYPES = ['epic', 'milestone'] as const;

export function isPlanType(issueType: string | undefined): boolean {
  return (PLAN_TYPES as readonly string[]).includes(issueType ?? '');
}

/**
 * One issue, as returned by `bd list --json` / `bd show --json`.
 *
 * Field names and optionality mirror `internal/types/types.go` in the beads
 * source. List rows carry a subset; `bd show --long` fills in the rest.
 */
export interface Bead {
  id: string;
  title: string;
  description?: string;
  /** Implementation notes captured at planning time (`bd update --design`). */
  design?: string;
  /** Definition of done (`bd update --acceptance`). */
  acceptance_criteria?: string;
  /** Free-form running notes (`bd update --notes`). */
  notes?: string;
  /** Link to a specification document. */
  spec_id?: string;
  status: string;
  priority: number;
  issue_type: string;
  /** Person in charge — who is working on it now. */
  assignee?: string;
  /** Human owner for attribution; beads stores the git author email. */
  owner?: string;
  created_by?: string;
  labels?: string[];
  created_at?: string;
  updated_at?: string;
  started_at?: string;
  closed_at?: string;
  close_reason?: string;
  closed_by_session?: string;
  /** When the work should be finished. Drives the timeline and the overdue flag. */
  due_at?: string;
  /** Hidden from `bd ready` until this moment. */
  defer_until?: string;
  /** Effort estimate in minutes. The timeline falls back to it when there is no due date. */
  estimated_minutes?: number;
  /** External tracker reference, e.g. "gh-9" or "jira-ABC". */
  external_ref?: string;
  /** Adapter that created the issue, when it was federated in. */
  source_system?: string;
  /** Arbitrary project metadata, as raw JSON. */
  metadata?: unknown;
  /**
   * When the current claim's lease expires. Hydrated from bd's ephemeral,
   * node-local leases table (`omitempty`), so it is ABSENT on any issue with
   * no active lease on this node — the common case. Absence means "no lease",
   * never "expired at epoch zero"; see `shared/lease.ts`.
   */
  lease_expires_at?: string;
  /** Last heartbeat from the lease owner. Same optionality as `lease_expires_at`. */
  heartbeat_at?: string;
  /** The replica that granted the lease. Empty/absent means provenance unknown. */
  lease_granted_node?: string;
  /** Open gates holding this issue (`bd show`, bd 1.4+). Absent when there are none. */
  gated_by?: Array<{ id: string; type?: string; reason?: string }>;
  /** Persistent context marker rather than a work item. */
  pinned?: boolean;
  /** Not synced via git. */
  ephemeral?: boolean;
  /**
   * Id of the epic this issue hangs off. bd derives it from the `parent-child`
   * edge and inlines it on list rows, so the hierarchy costs no extra calls.
   */
  parent?: string;
  /** Every edge touching this issue, inlined by `bd list` / `bd ready`. */
  dependencies?: BeadDependency[];
  /** Present on rows returned by `bd show --children`. */
  dependency_type?: string;
  dependency_count?: number;
  dependent_count?: number;
  comment_count?: number;
  /** Present on `bd blocked --json` rows. */
  blocked_by_count?: number;
  blocked_by?: string[];
  /** Present on `bd show --include-comments`. */
  comments?: BeadComment[];
}

/** What a gate is blocked on. `human` is the only kind the sidebar surfaces. */
export type GateAwaitType = 'human' | 'timer' | 'gh:run' | 'gh:pr' | 'bead';

/**
 * A gate, as returned by `bd gate list --json` (verified against bd 1.2.2).
 *
 * A gate is a real issue rather than a separate collection — `issue_type` is
 * always `'gate'` — so it carries the same core fields as `Bead`. The field
 * that names what it is waiting on is `await_type`, not `type`.
 */
export interface BdGate {
  id: string;
  title: string;
  description?: string;
  status: string;
  priority: number;
  issue_type: 'gate';
  owner?: string;
  created_at?: string;
  created_by?: string;
  updated_at?: string;
  await_type: GateAwaitType;
  /**
   * The thing being awaited, when `await_type` names one (`gh:pr` → the PR
   * number as a string, e.g. `"42"`). `omitempty` on bd's side — absent for
   * `await_type: 'human'` (verified against
   * `src/test/fixtures/mol/gate-list.json`, bd 1.2.2). Never fabricated when
   * absent.
   */
  await_id?: string;
  /**
   * Only present for `await_type: 'timer'`. A Go `time.Duration` serialised
   * as nanoseconds (e.g. `7200000000000` for 2h) — a number, not a string.
   * `omitempty` on bd's side — absent for every other `await_type` (verified
   * against `src/test/fixtures/mol/gate-list.json` /
   * `gate-show-timer.json`, bd 1.2.2). Never fabricated when absent.
   */
  timeout?: number;
}

/** A comment attached to an issue (`bd show --include-comments`). */
export interface BeadComment {
  id?: string | number;
  issue_id?: string;
  author?: string;
  text?: string;
  created_at?: string;
}

/** Type display metadata: one icon and one hue per issue type. */
export interface TypeStyle {
  /** Tailwind text colour class for the icon and the type chip. */
  className: string;
  /** CSS colour for chart series and timeline bars. */
  color: string;
}

/**
 * A distinct hue per built-in issue type, so a board column can be scanned by
 * shape *and* colour. Custom types fall back to the neutral entry.
 */
export const TYPE_STYLES: Record<string, TypeStyle> = {
  epic: { className: 'text-type-epic', color: 'var(--color-type-epic)' },
  milestone: { className: 'text-type-milestone', color: 'var(--color-type-milestone)' },
  feature: { className: 'text-type-feature', color: 'var(--color-type-feature)' },
  bug: { className: 'text-type-bug', color: 'var(--color-type-bug)' },
  task: { className: 'text-type-task', color: 'var(--color-type-task)' },
  chore: { className: 'text-type-chore', color: 'var(--color-type-chore)' },
  decision: { className: 'text-type-decision', color: 'var(--color-type-decision)' },
  spike: { className: 'text-type-spike', color: 'var(--color-type-spike)' },
  story: { className: 'text-type-story', color: 'var(--color-type-story)' },
};

export const DEFAULT_TYPE_STYLE: TypeStyle = {
  className: 'text-fg-muted',
  color: 'var(--color-fg-muted)',
};

export function typeStyle(type: string | undefined): TypeStyle {
  return (type && TYPE_STYLES[type]) || DEFAULT_TYPE_STYLE;
}

/** Chart colour per priority, matching the dot on the cards. */
export const PRIORITY_COLORS: Record<number, string> = {
  0: 'var(--color-p0)',
  1: 'var(--color-p1)',
  2: 'var(--color-p2)',
  3: 'var(--color-p3)',
  4: 'var(--color-p4)',
};

/** Workspace facts from `bd context --json` — the cheapest bootstrap call. */
export interface BdContext {
  bd_version: string;
  beads_dir: string;
  repo_root: string;
  database?: string;
  backend?: string;
  dolt_mode?: string;
  project_id?: string;
  role?: string;
  is_worktree?: boolean;
  is_redirected?: boolean;
  sync_remote?: string;
}

/**
 * `bd dolt status --json` (read-only — never `dolt push`/`dolt pull`).
 *
 * Verified against a real embedded-mode project (bd, this repo, 2026-08-24):
 * only `data_dir`, `data_dir_exists`, `mode`, `schema_version` and
 * `server_running` are present — there is no `ahead`/`behind`/last-sync
 * concept in this command's output for embedded mode. The CLI reference's
 * description of local-server and externally-managed modes (PID, port,
 * reachability, server version, database) is not itself a source of
 * ahead/behind/last-sync fields either — nothing in bd's docs describes this
 * command reporting a comparison against a remote. `ahead`/`behind`/
 * `lastSyncAt` below are kept purely defensive, in case a future bd build
 * adds them to a remote-mode payload; the parser never fabricates them, and
 * the webview renders them only when actually present.
 */
/** The bd in use and the newest release its installer offers. */
export interface BdUpdateStatus {
  current: string;
  /** Absent when update checks are off. */
  latest?: string;
  updateAvailable: boolean;
}

export interface SyncStatus {
  /** e.g. `"embedded"`, `"local-server"`, `"external"` — bd is the authority on the set. */
  mode: string;
  server_running: boolean;
  data_dir?: string;
  data_dir_exists?: boolean;
  schema_version?: number;
  /** Server process/endpoint fields, including the proxy endpoint in proxied mode. */
  pid?: number;
  port?: number;
  host?: string;
  reachable?: boolean;
  server_version?: string;
  database?: string;
  /** Unverified: no confirmed bd build emits these for `dolt status`. Render only if present. */
  ahead?: number;
  behind?: number;
  lastSyncAt?: string;
  /** True when bd's JSON could not be parsed into a usable shape; every other field is a safe fallback. */
  degraded?: boolean;
}

/** Counters from `bd stats --json` (the `summary` object). */
export interface BdStats {
  total_issues: number;
  open_issues: number;
  in_progress_issues: number;
  blocked_issues: number;
  closed_issues: number;
  deferred_issues: number;
  pinned_issues: number;
  ready_issues: number;
  epics_eligible_for_closure?: number;
  average_lead_time_hours?: number;
}

/** The runtime vocabulary, cached per session after the first load. */
export interface BdVocabulary {
  statuses: StatusDef[];
  types: IssueTypeDef[];
}

/** Filters accepted by the issue list query. Mirrors the `bd list` flags we use. */
export interface BeadFilters {
  status?: string[];
  type?: string[];
  priority?: number;
  label?: string[];
  parent?: string;
  ready?: boolean;
  /** Include closed issues. `bd list` hides them unless `--all` is passed. */
  all?: boolean;
  limit?: number;
  sort?: string;
}

/** An epic plus its children and a done/total rollup, built in the webview. */
export interface EpicGroup {
  epic: Bead;
  children: Bead[];
  doneCount: number;
  totalCount: number;
}

/** A kanban column derived from a status category, never from a status name. */
export interface BoardColumn {
  category: StatusCategory;
  label: string;
  /** Every status name that maps into this column. */
  statuses: string[];
  beads: Bead[];
}

/** Everything the dashboard needs for a first paint, fetched in one round trip. */
export interface DashboardSnapshot {
  context: BdContext;
  vocabulary: BdVocabulary;
  stats: BdStats;
  beads: Bead[];
  readyIds: string[];
  blockedIds: string[];
  /** Open gates from `bd gate list --json`. Empty on a project with none. */
  gates: BdGate[];
  /** Scope of `beads`, distinct from the all-persistent-issues `stats` scope. */
  issueScope?: {
    loadedCount: number;
    /** Global count from `bd stats`, including persistent special issue classes. */
    projectTotal: number;
    /** Issue classes excluded by the ordinary `bd list --all` query. */
    excludedKinds: Array<'gates' | 'infrastructure' | 'templates'>;
    /** At least one more ordinary issue exists beyond the loaded window. */
    hasMore: boolean;
  };
  /** True when more ordinary issues exist beyond `beadsDashboard.issueLimit`. */
  truncated: boolean;
  fetchedAt: string;
  /** Saved by an earlier session and shown until bd answers; never a fresh answer. */
  cached?: true;
}

/**
 * One row of `bd lint --json`'s `results` array.
 *
 * Verified shape (bd 1.2.2, this repo, 2026-08-25):
 * `{total, issues, results: [{id, title, type, missing: string[], warnings}]}`.
 */
export interface LintFinding {
  id: string;
  title: string;
  type: string;
  missing: string[];
  warnings: number;
}

/**
 * One health-scorecard check's result (bead beads-ui-vscode-ext-72m.2).
 *
 * Mirrors the degradation convention `MolListItem`/`MolSnapshot` established
 * in `shared/mol.ts`: a failed read never throws past this shape, it flips
 * `ok` to `false` and carries the message that explains why `items` is
 * empty. One check failing must never blank the other three.
 */
export interface HealthCheck<T> {
  ok: boolean;
  items: T[];
  error?: string;
}

/**
 * `getHealthReport`'s result: one card per check, each independently
 * degradable via {@link HealthCheck}.
 *
 * `cycles` is typed `unknown[]` — `bd dep cycles --json` returned `[]`
 * against this project's own board (no cycles to sample), so the element
 * shape when a cycle actually exists is [Unverified]; the UI renders each
 * entry defensively rather than assuming a field name.
 *
 * `bd preflight` and `bd doctor` are deliberately excluded from this report:
 * `preflight` executes the project's own build/lint/test commands and
 * `doctor` calls out to GitHub to check for releases. Neither is a read-only
 * project-health check, so neither belongs in a report fetched on a button
 * click with no confirmation step. A "Run preflight…" escape hatch behind an
 * explicit confirmation is a later, separate bead — do not fold either
 * command into this RPC without re-reading this comment.
 */
export interface HealthReport {
  stale: HealthCheck<Bead>;
  orphans: HealthCheck<Bead>;
  lint: HealthCheck<LintFinding>;
  cycles: HealthCheck<unknown>;
  staleDays: number;
  fetchedAt: string;
}

/** Priority display metadata. Colour alone never conveys priority — see MASTER.md. */
export const PRIORITY_LABELS: Record<number, string> = {
  0: 'P0 · Critical',
  1: 'P1 · High',
  2: 'P2 · Normal',
  3: 'P3 · Low',
  4: 'P4 · Trivial',
};

/** Human label for each status category, used as the board column heading. */
export const CATEGORY_LABELS: Record<StatusCategory, string> = {
  // "Open", not "Ready": an issue blocked by a dependency still has an active
  // status, so this column is not the same set as `bd ready`.
  active: 'Open',
  wip: 'In Progress',
  done: 'Done',
  frozen: 'On Hold',
  unspecified: 'Other',
};

/** Column order on the board, left to right. */
export const CATEGORY_ORDER: StatusCategory[] = ['active', 'wip', 'frozen', 'done', 'unspecified'];

/** Normalise anything bd hands us into a known category. */
export function toCategory(value: string | undefined): StatusCategory {
  switch (value) {
    case 'active':
    case 'wip':
    case 'done':
    case 'frozen':
      return value;
    default:
      return 'unspecified';
  }
}

/** Clamp an arbitrary number into the 0..4 priority range. */
export function toPriority(value: number | undefined): Priority {
  if (typeof value !== 'number' || Number.isNaN(value)) return 2;
  const clamped = Math.min(4, Math.max(0, Math.round(value)));
  return clamped as Priority;
}
