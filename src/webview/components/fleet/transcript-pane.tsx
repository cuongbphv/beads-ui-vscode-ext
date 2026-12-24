/**
 * One agent's transcript with its way in and out: back to where it was opened
 * from, and on to the issues the agent worked on. Shared by the Fleet tab and
 * the issue pane.
 */
import { ArrowLeft, Bot, ScrollText, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';

import type { FleetIssueAction, FleetSnapshot } from '../../../shared/fleet';
import type { Bead } from '../../../shared/types';
import { agentLabel } from '../../lib/agent-label';
import { IssueChips } from '../issue-chip';
import { Transcript } from './transcript';

export function TranscriptPane({
  target,
  snapshot,
  issues,
  back,
  onOpenIssue,
  onOpenInFleet,
  onClose,
}: {
  target: string;
  snapshot: FleetSnapshot | undefined;
  issues: readonly { bead: Bead; action: FleetIssueAction }[];
  /** Where the pane was opened from, when that is still underneath it. */
  back?: { label: string; onBack: () => void };
  onOpenIssue: (id: string) => void;
  onOpenInFleet?: () => void;
  /** Left out when `back` is given: going back is how that pane closes. */
  onClose?: () => void;
}): ReactNode {
  const label = agentLabel(target, snapshot);
  const backRef = useRef<HTMLButtonElement>(null);
  const hasBack = back !== undefined;
  const opener = useRef<Element | null>(null);
  // Before paint: once the browser applies `inert` to what is underneath, focus is gone.
  useLayoutEffect(() => {
    opener.current = document.activeElement;
  }, []);
  // The pane covers the control that opened it, so the keyboard moves here and returns there.
  useEffect(() => {
    if (!hasBack) return;
    backRef.current?.focus();
    return () => {
      if (opener.current instanceof HTMLElement) opener.current.focus({ preventScroll: true });
    };
  }, [hasBack]);

  return (
    <aside
      aria-label={`Transcript for ${label}`}
      className="bg-surface border-border @container flex h-full min-h-0 w-full flex-col border-l"
    >
      <header className="border-border flex items-center gap-2 border-b px-3 py-2">
        {back ? (
          <button
            ref={backRef}
            type="button"
            onClick={back.onBack}
            title={`Back to ${back.label}`}
            className="text-fg-muted hover:text-fg surface-interactive inline-flex max-w-[45%] min-w-0 shrink-0 items-center gap-1 rounded-sm text-sm"
          >
            <ArrowLeft aria-hidden="true" className="size-4 shrink-0" />
            <span className="sr-only">Back to </span>
            <span className="truncate font-mono text-xs">{back.label}</span>
          </button>
        ) : (
          <ScrollText aria-hidden="true" className="text-fg-muted size-3.5 shrink-0" />
        )}
        <span className="text-fg-strong min-w-0 truncate text-sm font-medium" title={label}>
          {label}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {onOpenInFleet ? (
            <button
              type="button"
              onClick={onOpenInFleet}
              title="Show this agent in the Fleet tab"
              className="text-fg-muted hover:text-fg surface-interactive inline-flex items-center gap-1 rounded-sm text-xs"
            >
              <Bot aria-hidden="true" className="size-3.5" />
              <span className="sr-only @sm:not-sr-only">Show in Fleet</span>
            </button>
          ) : null}
          {onClose ? (
            <button
              type="button"
              aria-label="Close transcript"
              onClick={onClose}
              className="text-fg-muted hover:text-fg surface-interactive rounded-sm"
            >
              <X aria-hidden="true" className="size-4" />
            </button>
          ) : null}
        </span>
      </header>
      {issues.length > 0 ? (
        <div className="border-border flex flex-wrap items-center gap-1.5 border-b px-3 py-1.5">
          <span className="text-fg-muted text-xs">Issues</span>
          <IssueChips issues={issues} showTitle onOpen={onOpenIssue} />
        </div>
      ) : null}
      <div className="min-h-0 flex-1">
        <Transcript targetId={target} />
      </div>
    </aside>
  );
}
