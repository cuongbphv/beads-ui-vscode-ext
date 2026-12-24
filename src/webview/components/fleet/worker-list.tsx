/**
 * The Fleet tab's main view: orchestrator sessions and the workers they
 * spawned, plus a separate section for worktrees whose worker association is
 * unknown (`orphanWorktrees`). An unlinked worktree may still be active.
 *
 * A worker row and a session's header both open a transcript: each holds a
 * real button carrying the name and `aria-current` (a *selection*, not a
 * toggle), and a click anywhere else on the row counts as that button. The
 * issues an agent worked on are separate buttons beside it, which is why the
 * row itself cannot be one.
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
import type { ReactNode } from 'react';

import { resolveBeadBySuffix } from '../../../shared/bead-id-match';
import type { FleetSnapshot, FleetWorker } from '../../../shared/fleet';
import { NO_FLEET_LINKS, type FleetLinks } from '../../../shared/fleet-links';
import { filterWorkersByStatus, matchesStatusFilter, type FleetStatusFilter } from '../../../shared/fleet-filter';
import { sortByRecency } from '../../../shared/fleet-sort';
import type { Bead } from '../../../shared/types';
import { providerLabel } from '../../lib/agent-label';
import { cn, relativeTime } from '../../lib/utils';
import { IssueChip, IssueChips } from '../issue-chip';
import { LeaseBadge } from '../lease-badge';
import { Button, EmptyState } from '../primitives';
import { GitChanges } from './git-changes';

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

export function WorkerList({
  snapshot,
  selectedTarget,
  onSelectTarget,
  statusFilter = 'all',
  beadsById,
  links = NO_FLEET_LINKS,
  onOpenIssue = () => {},
  onChooseIssue,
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
  /** Which issues each agent worked on; see `shared/fleet-links.ts`. */
  links?: FleetLinks;
  onOpenIssue?: (id: string) => void;
  /** Where to pick an issue to start an agent on, offered while there is nothing to list. */
  onChooseIssue?: () => void;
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
  // A session that works alone is its own activity, so the filter applies to it.
  const orchestrators = sortByRecency(snapshot.orchestrators).filter(
    (session) => session.workerIds.length > 0 || matchesStatusFilter(session.status ?? 'unknown', statusFilter),
  );
  const allSortedWorkers = sortByRecency(snapshot.workers);
  const sortedWorkers = filterWorkersByStatus(allSortedWorkers, statusFilter);

  if (snapshot.orchestrators.length === 0 && staleWorktrees.length === 0) {
    return (
      <div className="p-3">
        {discoveryNotice}
        <EmptyState
          icon={<Bot className="size-10" />}
          title="No fleet activity"
          hint="No Claude Code or Codex session in this workspace has started a worker or worked on an issue yet. Open an issue to start one on it. Fleet does not read other agents' sessions; their work still shows on the Board."
          action={onChooseIssue ? <Button variant="primary" onClick={onChooseIssue}>Choose an issue</Button> : undefined}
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
              onClick={() => onSelectTarget(sessionTarget)}
              className={cn(
                'surface-interactive text-fg-muted flex cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-xs',
                workers.length > 0 && 'border-border border-b',
                sessionSelected && 'bg-surface-active text-fg',
              )}
            >
              <Bot aria-hidden="true" className="size-3.5" />
              {/* No handler of its own: its click reaches the row, which handles both. */}
              <button
                type="button"
                aria-current={sessionSelected ? 'true' : undefined}
                aria-label={`${providerLabel(orchestrator.provider)} ${totalWorkers > 0 ? 'orchestrator session' : 'session'} ${orchestrator.sessionId}: view its transcript`}
                className="rounded-sm text-left"
              >
                {providerLabel(orchestrator.provider)}{' '}
                <span className="font-mono">
                  {totalWorkers > 0 ? 'orchestrator' : 'session'} {orchestrator.sessionId.slice(0, 8)}
                </span>
              </button>
              {totalWorkers > 0 ? <span>· {workerCountLabel(workers.length, totalWorkers)}</span> : (
                <span className={STATUS_CLASS[orchestrator.status ?? 'unknown']}>
                  · {STATUS_LABEL[orchestrator.status ?? 'unknown']}
                </span>
              )}
              <IssueChips issues={links.issuesByTarget.get(sessionTarget) ?? []} onOpen={onOpenIssue} />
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
                    onClick={() => onSelectTarget(workerTarget)}
                    className={cn(
                      'surface-interactive flex cursor-pointer flex-col gap-1 px-3 py-2',
                      workerSelected && 'bg-surface-active',
                    )}
                  >
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <User aria-hidden="true" className="size-3.5 shrink-0" />
                      <button
                        type="button"
                        aria-current={workerSelected ? 'true' : undefined}
                        aria-label={`${providerLabel(worker.provider)} worker ${worker.agentId}: view its transcript`}
                        className="text-fg-muted rounded-sm text-left text-xs"
                      >
                        {providerLabel(worker.provider)}{' '}
                        <span className="font-mono">{worker.agentId.slice(0, 8)}</span>
                      </button>
                      <span className={cn('text-xs font-medium', STATUS_CLASS[worker.status])}>
                        {STATUS_LABEL[worker.status]}
                      </span>
                      <IssueChips issues={links.issuesByTarget.get(workerTarget) ?? []} onOpen={onOpenIssue} />
                      {/* An id that fits no issue, or several, stays text: there is nothing sure to open. */}
                      {worker.beadId && !bead ? (
                        <span className="text-fg-muted font-mono text-xs" title="No single issue matches this id">
                          {worker.beadId}
                        </span>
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
                <WorktreeIssue id={worktree.beadId} beadsById={beadsById} onOpen={onOpenIssue} />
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

function WorktreeIssue({
  id,
  beadsById,
  onOpen,
}: {
  id: string | null;
  beadsById: ReadonlyMap<string, Bead>;
  onOpen: (id: string) => void;
}): ReactNode {
  if (!id) return null;
  const bead = resolveBeadBySuffix(id, beadsById);
  return bead ? (
    <IssueChip bead={bead} onOpen={onOpen} />
  ) : (
    <span className="text-fg-muted font-mono text-xs">{id}</span>
  );
}
