/**
 * The Fleet tab's main view: orchestrator sessions and the workers they
 * spawned, plus a separate section for worktrees whose worker association is
 * unknown (`orphanWorktrees`). An unlinked worktree may still be active.
 *
 * A worker row and an orchestrator's header are both selectable — clicking
 * (or Enter/Space) calls `onSelectTarget` with the `TranscriptTarget` string
 * (`agent:<id>` / `session:<id>`) `FleetView` hands to its transcript pane,
 * mirroring `BeadCard`'s selectable-row convention: `role="button"`,
 * `aria-current="true"` on the selected one (a *selection*, not a toggle —
 * `aria-pressed` is reserved for the transcript's own follow-mode button).
 *
 * Purely presentational: every value here already arrived through
 * `use-fleet.ts` via the RPC bridge. This component never touches
 * `child_process`, the filesystem, or the network — the cardinal sin the
 * dashboard's webview half exists to never commit.
 *
 * Ordering and the status filter (beads-ui-vscode-ext-w9a.6) are both pure
 * functions from `shared/` (`sortByRecency`, `filterWorkersByStatus`) applied
 * here rather than inline, so they stay testable without mounting React.
 */
import { Bot, GitBranch, User } from 'lucide-react';
import type { KeyboardEvent, ReactNode } from 'react';

import { resolveBeadBySuffix } from '../../../shared/bead-id-match';
import type { FleetSnapshot, FleetWorker } from '../../../shared/fleet';
import { filterWorkersByStatus, type FleetStatusFilter } from '../../../shared/fleet-filter';
import { sortByRecency } from '../../../shared/fleet-sort';
import type { Bead } from '../../../shared/types';
import { cn, relativeTime } from '../../lib/utils';
import { LeaseBadge } from '../lease-badge';
import { EmptyState } from '../primitives';
import { GitChanges } from './git-changes';

/** Enter/Space activate a selectable row, matching `BeadCard`'s own keyboard contract. */
function onSelectableKeyDown(event: KeyboardEvent<HTMLElement>, onSelect: () => void): void {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  onSelect();
}

/**
 * Orchestrator header count (beads-ui-vscode-ext-w9a.9): always describes the
 * orchestrator's TRUE total worker count, never the status-filtered subset,
 * so an idle-but-real fleet never reads as "0 workers" / "no data". When the
 * filter hides some of that total, the count spells out the split instead of
 * silently reporting only what's visible below.
 */
function workerCountLabel(filteredCount: number, totalCount: number): string {
  const noun = `worker${totalCount === 1 ? '' : 's'}`;
  return filteredCount === totalCount ? `${totalCount} ${noun}` : `${filteredCount} of ${totalCount} ${noun}`;
}

const STATUS_LABEL: Record<FleetWorker['status'], string> = {
  running: 'Recent activity',
  idle: 'No recent activity',
  unknown: 'Activity unknown',
};

const STATUS_CLASS: Record<FleetWorker['status'], string> = {
  running: 'text-success',
  idle: 'text-fg-muted',
  unknown: 'text-fg-muted',
};

/** Discovery failures worth telling the user about, keyed by `providerDegraded` reason. */
const DISCOVERY_NOTICE: Record<string, string | undefined> = {
  'claude-read-error': 'Claude Code sessions could not be read.',
  'codex-read-error': 'Some Codex sessions could not be read, so this list may be incomplete.',
  'codex-scan-limited': 'Only the most recent Codex sessions are scanned, so older ones may be missing.',
};

function providerLabel(provider: FleetWorker['provider']): string {
  return provider === 'codex' ? 'Codex' : 'Claude Code';
}

export function WorkerList({
  snapshot,
  selectedTarget,
  onSelectTarget,
  statusFilter = 'all',
  beadsById,
}: {
  snapshot: FleetSnapshot;
  /** The `TranscriptTarget` string currently shown in the detail pane, or `null` when none is. */
  selectedTarget: string | null;
  onSelectTarget: (targetId: string) => void;
  /** Narrows which workers are listed under each orchestrator. Defaults to 'all'. */
  statusFilter?: FleetStatusFilter;
  /**
   * The dashboard's issues keyed by full bead id (built once in `App.tsx`),
   * so a worker row can show its bead's claim-lease liveness
   * (beads-ui-vscode-ext-ayq.1). A worker brief that named a short id still
   * resolves via unique-suffix match (beads-ui-vscode-ext-ayq.5,
   * `resolveBeadBySuffix`): an exact full-id hit short-circuits, otherwise a
   * short id must match exactly one bead in the map or no chip renders —
   * never a guessed, possibly-wrong one.
   */
  beadsById: ReadonlyMap<string, Bead>;
}): ReactNode {
  // A missing directory only means that harness is not used here; the rest
  // means sessions exist that this list does not show.
  const notices = Object.values(snapshot.providerDegraded ?? {})
    .map((reason) => DISCOVERY_NOTICE[reason])
    .filter((notice): notice is string => notice !== undefined);
  const discoveryNotice = notices.length > 0 ? (
    <p role="status" className="border-warning/50 text-warning rounded-md border px-3 py-2 text-xs">
      {notices.join(' ')}
    </p>
  ) : null;

  if (snapshot.degraded && notices.length === 0 && snapshot.providerDegraded?.codex === 'no-codex-dir'
      && snapshot.orchestrators.length === 0 && snapshot.orphanWorktrees.length === 0) {
    return (
      <EmptyState
        icon={<Bot className="size-10" />}
        title="No agent session data"
        hint="No Claude Code or Codex session directory was found on this machine."
      />
    );
  }

  const worktreeByPath = new Map(snapshot.worktrees.map((worktree) => [worktree.path, worktree]));
  const orphanPaths = new Set(snapshot.orphanWorktrees);
  const staleWorktrees = snapshot.worktrees.filter((worktree) => orphanPaths.has(worktree.path));

  // Most recently active first; the status filter only ever narrows which
  // workers show up under their (still recency-sorted) orchestrator.
  const orchestrators = sortByRecency(snapshot.orchestrators);
  const allSortedWorkers = sortByRecency(snapshot.workers);
  const sortedWorkers = filterWorkersByStatus(allSortedWorkers, statusFilter);

  if (snapshot.orchestrators.length === 0 && staleWorktrees.length === 0) {
    return (
      <div className="p-3">
        {discoveryNotice}
        <EmptyState
          icon={<Bot className="size-10" />}
          title="No fleet activity"
          hint="No Claude Code or Codex session in this workspace has spawned a worker yet. Fleet does not read other agents' sessions; their work still shows on the Board."
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 p-3">
      {discoveryNotice}
      {orchestrators.map((orchestrator) => {
        const workers = sortedWorkers.filter((worker) => worker.sessionId === orchestrator.sessionId);
        const totalWorkers = allSortedWorkers.filter(
          (worker) => worker.sessionId === orchestrator.sessionId,
        ).length;
        const sessionTarget = `session:${orchestrator.sessionId}`;
        const sessionSelected = selectedTarget === sessionTarget;
        return (
          <section key={orchestrator.sessionId} className="border-border rounded-md border">
            <header
              role="button"
              tabIndex={0}
              aria-current={sessionSelected ? 'true' : undefined}
              aria-label={`${providerLabel(orchestrator.provider)} orchestrator session ${orchestrator.sessionId}: view its transcript`}
              onClick={() => onSelectTarget(sessionTarget)}
              onKeyDown={(event) => onSelectableKeyDown(event, () => onSelectTarget(sessionTarget))}
              className={cn(
                'surface-interactive border-border text-fg-muted flex cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-2 text-xs',
                sessionSelected && 'bg-surface-active text-fg',
              )}
            >
              <Bot aria-hidden="true" className="size-3.5" />
              <span>{providerLabel(orchestrator.provider)}</span>
              <span className="font-mono">orchestrator {orchestrator.sessionId.slice(0, 8)}</span>
              <span>· {workerCountLabel(workers.length, totalWorkers)}</span>
              {orchestrator.lastActivityAt ? (
                <span className="ml-auto" title={orchestrator.lastActivityAt}>
                  {relativeTime(orchestrator.lastActivityAt)}
                </span>
              ) : null}
            </header>
            <ul className="divide-border divide-y">
              {workers.map((worker) => {
                const worktree = worker.worktreePath ? worktreeByPath.get(worker.worktreePath) : undefined;
                // The bead this worker claims, when the dashboard knows it —
                // exact id or an unambiguous short-id suffix match, never a
                // guess (beads-ui-vscode-ext-ayq.5).
                const bead = worker.beadId ? resolveBeadBySuffix(worker.beadId, beadsById) : undefined;
                const workerTarget = `agent:${worker.agentId}`;
                const workerSelected = selectedTarget === workerTarget;
                return (
                  <li
                    key={worker.agentId}
                    role="button"
                    tabIndex={0}
                    aria-current={workerSelected ? 'true' : undefined}
                    aria-label={`${providerLabel(worker.provider)} worker ${worker.agentId}: view its transcript`}
                    onClick={() => onSelectTarget(workerTarget)}
                    onKeyDown={(event) => onSelectableKeyDown(event, () => onSelectTarget(workerTarget))}
                    className={cn(
                      'surface-interactive flex cursor-pointer flex-col gap-1 px-3 py-2',
                      workerSelected && 'bg-surface-active',
                    )}
                  >
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <User aria-hidden="true" className="size-3.5 shrink-0" />
                      <span className="text-fg-muted text-xs">{providerLabel(worker.provider)}</span>
                      <span className={cn('text-xs font-medium', STATUS_CLASS[worker.status])}>
                        {STATUS_LABEL[worker.status]}
                      </span>
                      {worker.beadId ? (
                        <span className="text-fg-muted font-mono text-xs">{worker.beadId}</span>
                      ) : null}
                      {/* Claim liveness of the bead this worker holds; renders
                          nothing when the bead is unknown or carries no lease. */}
                      {bead ? <LeaseBadge bead={bead} /> : null}
                      {worker.lastActivityAt ? (
                        <span className="text-fg-muted ml-auto text-xs" title={worker.lastActivityAt}>
                          {relativeTime(worker.lastActivityAt)}
                        </span>
                      ) : null}
                    </div>
                    {worker.briefSummary ? (
                      <p className="text-fg truncate text-sm" title={worker.briefSummary}>
                        {worker.briefSummary}
                      </p>
                    ) : null}
                    {worker.worktreePath ? (
                      <div className="text-fg-muted flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                        <span className="inline-flex min-w-0 items-center gap-1 break-all" title={worker.worktreePath}>
                          <GitBranch aria-hidden="true" className="size-3" />
                          {worktree?.dirName ?? worker.worktreePath}
                        </span>
                        <GitChanges git={worktree?.git} />
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}

      {staleWorktrees.length > 0 ? (
        <section className="border-warning/50 rounded-md border" aria-label="Unassociated worktrees">
          <header className="border-warning/50 text-warning border-b px-3 py-2 text-xs font-medium">
            Unassociated worktrees — worker link unknown
          </header>
          <ul className="divide-border divide-y">
            {staleWorktrees.map((worktree) => (
              <li key={worktree.path} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-sm">
                <GitBranch aria-hidden="true" className="text-fg-muted size-3.5 shrink-0" />
                <span className="min-w-0 font-mono break-all" title={worktree.path}>
                  {worktree.dirName}
                </span>
                {worktree.beadId ? (
                  <span className="text-fg-muted font-mono text-xs">{worktree.beadId}</span>
                ) : null}
                <span className="ml-auto">
                  <GitChanges git={worktree.git} />
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
