/** A small button that opens an issue, for rows about something else. */
import { CircleDot } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import type { FleetIssueAction } from '../../shared/fleet';
import type { Bead } from '../../shared/types';
import { ACTION_LABEL } from '../lib/agent-label';
import { cn } from '../lib/utils';

export function IssueChip({
  bead,
  action,
  showTitle = false,
  onOpen,
}: {
  bead: Pick<Bead, 'id' | 'title'>;
  action?: FleetIssueAction;
  showTitle?: boolean;
  onOpen: (id: string) => void;
}): ReactNode {
  return (
    <button
      type="button"
      aria-label={`Open issue ${bead.id}: ${bead.title}`}
      title={`${bead.title}${action ? ` (${ACTION_LABEL[action]})` : ''}`}
      onClick={(event) => {
        // The row around it opens a transcript; this opens the issue instead.
        event.stopPropagation();
        onOpen(bead.id);
      }}
      className={cn(
        'surface-interactive border-border text-fg hover:bg-surface-hover hover:border-border-strong',
        'inline-flex max-w-full min-w-0 items-center gap-1 rounded-sm border px-1.5 py-0.5 text-xs',
      )}
    >
      <CircleDot aria-hidden="true" className="text-fg-muted size-3 shrink-0" />
      <span className="truncate">
        <span className="font-mono">{bead.id}</span>
        {showTitle ? <span className="text-fg-muted"> {bead.title}</span> : null}
      </span>
    </button>
  );
}

const MAX_CHIPS = 3;

/** An agent's issues, capped so a long session does not bury its own row. */
export function IssueChips({
  issues,
  showTitle,
  onOpen,
}: {
  issues: readonly { bead: Bead; action: FleetIssueAction }[];
  showTitle?: boolean;
  onOpen: (id: string) => void;
}): ReactNode {
  const [expanded, setExpanded] = useState(false);
  const hidden = expanded ? 0 : Math.max(0, issues.length - MAX_CHIPS);
  return (
    <>
      {issues.slice(0, expanded ? undefined : MAX_CHIPS).map(({ bead, action }) => (
        <IssueChip key={bead.id} bead={bead} action={action} showTitle={showTitle} onOpen={onOpen} />
      ))}
      {hidden > 0 ? (
        <button
          type="button"
          aria-label={`Show ${hidden} more ${hidden === 1 ? 'issue' : 'issues'}`}
          onClick={(event) => {
            event.stopPropagation();
            setExpanded(true);
          }}
          className="surface-interactive text-fg-muted hover:text-fg hover:bg-surface-hover rounded-sm px-1.5 py-0.5 text-xs"
        >
          +{hidden}
        </button>
      ) : null}
    </>
  );
}
