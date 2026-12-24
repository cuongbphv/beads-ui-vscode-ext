/**
 * Fleet: which orchestrator sessions and workers are running against this
 * workspace, which worktrees on disk are stale, and — once a worker or
 * session is selected — that target's live transcript (Fleet P4's
 * `Transcript`, wired in here for beads-ui-vscode-ext-37b).
 *
 * `App.tsx` holds the fleet snapshot and this view's navigation (`FleetNav`),
 * because issues on the other tabs link to agents too. It asks the host for
 * worktree git status only while this view is on screen.
 *
 * The list + transcript split mirrors `App.tsx`'s own bead-detail split: a
 * fixed, resizable side panel at `@3xl` and wider, an absolute overlay
 * covering the whole tab below that — same `Splitter`, same clamp/range
 * maths (`lib/drag-resize.ts`), just measured against this view's own
 * container instead of the whole dashboard's.
 *
 * The status filter above the list (beads-ui-vscode-ext-w9a.6) is owned here
 * and persisted by `App.tsx` alongside `fleetDetailWidth`; `WorkerList` itself
 * stays a pure function of `snapshot` + `statusFilter`.
 */
import { ArrowLeft, Bot, RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';

import { FLEET_STATUS_FILTERS, type FleetStatusFilter } from '../../shared/fleet-filter';
import type { FleetLinks } from '../../shared/fleet-links';
import type { Bead } from '../../shared/types';
import { Conversation } from '../components/fleet/conversation';
import { TranscriptPane } from '../components/fleet/transcript-pane';
import { WorkerList } from '../components/fleet/worker-list';
import { EmptyState, Select, Skeleton } from '../components/primitives';
import { Splitter } from '../components/splitter';
import type { FleetState } from '../hooks/use-fleet';
import { clamp, DETAIL_MIN_PX, detailMaxWidth, type Range } from '../lib/drag-resize';
import { cn } from '../lib/utils';

/** What the Fleet tab is showing. Held by `App`, so an issue can open an agent here and find it again. */
export interface FleetNav {
  mode: 'agents' | 'messages';
  /** The transcript in the side pane. */
  target: string | null;
  /** An issue shown over the transcript, or on its own. */
  openIssue: string | null;
  /** Narrows the messages to one issue. */
  messageIssue: string | null;
  unansweredOnly: boolean;
}

export const INITIAL_FLEET_NAV: FleetNav = {
  mode: 'agents',
  target: null,
  openIssue: null,
  messageIssue: null,
  unansweredOnly: false,
};

const STATUS_FILTER_LABELS: Record<FleetStatusFilter, string> = {
  all: 'All activity',
  running: 'Recent activity',
  idle: 'No recent activity',
};

const STATUS_FILTER_OPTIONS = FLEET_STATUS_FILTERS.map((value) => ({
  value,
  label: STATUS_FILTER_LABELS[value],
}));

export function FleetView({
  detailWidth,
  onDetailWidthChange,
  statusFilter,
  onStatusFilterChange,
  beadsById,
  fleet,
  links,
  nav,
  onNavChange,
  onChooseIssue,
  renderIssue,
}: {
  /** Persisted width (px) for the transcript side panel; see `App.tsx`'s `fleetDetailWidth`. */
  detailWidth: number;
  onDetailWidthChange: (px: number) => void;
  /** Persisted worker status filter; see `App.tsx`'s `fleetStatusFilter`. */
  statusFilter: FleetStatusFilter;
  onStatusFilterChange: (filter: FleetStatusFilter) => void;
  /** Issues by full id, for the worker rows' lease badges (beads-ui-vscode-ext-ayq.1). */
  beadsById: ReadonlyMap<string, Bead>;
  fleet: FleetState;
  links: FleetLinks;
  nav: FleetNav;
  onNavChange: (change: Partial<FleetNav>) => void;
  /** Leaves for a tab where an issue can be picked; offered while no agent is listed. */
  onChooseIssue?: () => void;
  /** The issue pane, supplied by `App` so an issue looks and works the same in every tab. */
  renderIssue: (id: string, onClose: () => void) => ReactNode;
}): ReactNode {
  const { snapshot, loading, error, retry } = fleet;
  const { target: selectedTarget, openIssue } = nav;
  const selectTarget = (target: string): void => onNavChange({ target, openIssue: null });
  // From a row the issue stands alone; from a transcript it returns there.
  const openIssueFromList = (id: string): void => onNavChange({ target: null, openIssue: id });
  const closeIssue = (): void => onNavChange({ openIssue: null });
  const messageCount = snapshot?.messages?.length ?? 0;

  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => setContainerWidth(entry.contentRect.width));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const detailRange = useMemo<Range>(
    () => ({ min: DETAIL_MIN_PX, max: detailMaxWidth(containerWidth) }),
    [containerWidth],
  );
  const detailPx = clamp(detailWidth, detailRange);

  // Matches `BeadDetail`'s own Escape-to-close contract.
  // The issue pane has its own listener, so with one open Escape goes back a single step.
  useEffect(() => {
    if (!selectedTarget || openIssue) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onNavChange({ target: null });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedTarget, openIssue, onNavChange]);

  // The `ResizeObserver` effect above depends on `containerRef.current`
  // being non-null the moment it runs — which is once, right after the
  // *first* commit, since its deps are `[]`. If this wrapper were only
  // rendered once `snapshot` arrived (as it briefly was), that first commit
  // would always be the loading/empty branch below, `containerRef.current`
  // would still be null when the effect ran, and it would never attach —
  // `containerWidth` stayed 0 forever, collapsing `detailRange` to exactly
  // `DETAIL_MIN_PX` and silently defeating the splitter for the component's
  // entire lifetime. Rendering this div unconditionally (mirroring `App.tsx`'s
  // own always-mounted `<main ref={mainRef}>`) is what makes the ref — and so
  // the observer — available from the very first render.
  return (
    <div
      ref={containerRef}
      className="@container flex h-full min-h-0 flex-col"
      style={{ '--fleet-detail-w': `${detailPx}px` } as CSSProperties}
    >
      {error ? (
        <div role="alert" className="border-danger/50 bg-danger/10 text-danger flex items-center gap-2 border-b px-3 py-2 text-sm">
          <span>Fleet data unavailable: {error.message}</span>
          <button type="button" onClick={retry} className="ml-auto inline-flex shrink-0 items-center gap-1 underline">
            <RefreshCw aria-hidden="true" className="size-3.5" /> Retry
          </button>
        </div>
      ) : null}
      {!snapshot ? (
        loading && !error ? (
          <div className="grid gap-2 p-3" aria-busy="true" aria-label="Loading fleet">
            <Skeleton className="h-16 rounded-lg" />
            <Skeleton className="h-16 rounded-lg" />
          </div>
        ) : error ? null : (
          <EmptyState
            icon={<Bot className="size-10" />}
            title="No fleet data yet"
            hint="Waiting for the first discovery scan from the extension host."
          />
        )
      ) : (
        <>
          {/* Same band wrapper Board/Roadmap use for their own `QuickFilterBar`
              (`border-border border-b px-3 py-2`), and the same compact `Select`
              Roadmap's own Sort/Zoom trailing controls use — the Fleet tab has no
              text query to filter, so a single picker fills the whole band. */}
          <div className="border-border flex flex-wrap items-center gap-2 border-b px-3 py-2">
            <div role="group" aria-label="Fleet view" className="border-border inline-flex rounded-md border p-0.5">
              {(['agents', 'messages'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={nav.mode === mode}
                  onClick={() => onNavChange({ mode })}
                  className={cn(
                    'surface-interactive rounded-sm px-2 py-0.5 text-sm',
                    nav.mode === mode ? 'bg-surface-active text-fg-strong' : 'text-fg-muted hover:text-fg',
                  )}
                >
                  {mode === 'agents' ? 'Agents' : 'Messages'}
                  {mode === 'messages' && messageCount > 0 ? (
                    <span className="text-fg-muted ml-1 text-xs tabular-nums">{messageCount}</span>
                  ) : null}
                </button>
              ))}
            </div>
            {nav.mode === 'agents' ? <Select
              label="Activity"
              value={statusFilter}
              onChange={(value) => onStatusFilterChange(value as FleetStatusFilter)}
              options={STATUS_FILTER_OPTIONS}
            /> : null}
            <span className="text-fg-muted ml-auto text-xs" title={snapshot.generatedAt}>
              Last Fleet snapshot: {snapshot.generatedAt ? new Date(snapshot.generatedAt).toLocaleString() : 'unknown'}
            </span>
          </div>

          {/* Row, not column: mirrors `App.tsx`'s own `<main className="flex ...">`
              split so the transcript pane sits *beside* the list at `@3xl`+
              instead of stacking underneath it. `relative` scopes the narrow-width
              absolute overlay below to just this row, leaving the filter band above
              uncovered. */}
          <div className="relative flex min-h-0 flex-1">
            <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
              {nav.mode === 'messages' ? (
                <Conversation
                  snapshot={snapshot}
                  links={links}
                  beadsById={beadsById}
                  issueId={nav.messageIssue}
                  onIssueChange={(messageIssue) => onNavChange({ messageIssue })}
                  unansweredOnly={nav.unansweredOnly}
                  onUnansweredOnlyChange={(unansweredOnly) => onNavChange({ unansweredOnly })}
                  selectedTarget={selectedTarget}
                  onSelectTarget={selectTarget}
                />
              ) : (
                <WorkerList
                  snapshot={snapshot}
                  selectedTarget={selectedTarget}
                  onSelectTarget={selectTarget}
                  statusFilter={statusFilter}
                  beadsById={beadsById}
                  links={links}
                  onOpenIssue={openIssueFromList}
                  onChooseIssue={onChooseIssue}
                />
              )}
            </div>

            {selectedTarget || openIssue ? (
              <>
                {/* Narrow: the pane covers the list, so there is nothing to split. */}
                <Splitter
                  className="hidden @3xl:block"
                  label="Resize transcript panel"
                  size={detailPx}
                  range={detailRange}
                  sign={-1}
                  onChange={onDetailWidthChange}
                />
                <div className="absolute inset-0 z-10 @3xl:static @3xl:z-auto @3xl:w-[var(--fleet-detail-w)] @3xl:shrink-0">
                  <div className="relative h-full">
                    {selectedTarget ? (
                      <div className="h-full" inert={openIssue !== null}>
                        <TranscriptPane
                          target={selectedTarget}
                          snapshot={snapshot}
                          issues={links.issuesByTarget.get(selectedTarget) ?? []}
                          onOpenIssue={(id) => onNavChange({ openIssue: id })}
                          onClose={() => onNavChange({ target: null })}
                        />
                      </div>
                    ) : null}
                    {openIssue ? (
                      <div className="bg-surface absolute inset-0 flex flex-col">
                        {selectedTarget ? (
                          <button
                            type="button"
                            onClick={closeIssue}
                            className="border-border text-fg-muted hover:text-fg surface-interactive flex items-center gap-1 border-b border-l px-3 py-1.5 text-left text-xs"
                          >
                            <ArrowLeft aria-hidden="true" className="size-3.5" /> Back to transcript
                          </button>
                        ) : null}
                        <div className="min-h-0 flex-1">{renderIssue(openIssue, closeIssue)}</div>
                      </div>
                    ) : null}
                  </div>
                </div>
              </>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
