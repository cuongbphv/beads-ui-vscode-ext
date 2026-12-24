/** The handoffs for an epic, newest first: where work stopped and what comes next. */
import { ArrowRight, FileText } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import type { Handoff } from '../../shared/handoff';
import { asRpcError, call } from '../bridge/rpc';
import { useToast } from './toast';

const COLLAPSED = 3;

export function HandoffChain({ handoffs }: { handoffs: readonly Handoff[] }): ReactNode {
  const { notify } = useToast();
  const [expanded, setExpanded] = useState(false);
  if (handoffs.length === 0) return null;
  const shown = expanded ? handoffs : handoffs.slice(0, COLLAPSED);

  async function open(file: string): Promise<void> {
    try {
      await call('openHandoff', { file });
    } catch (error) {
      notify(asRpcError(error).message, 'error');
    }
  }

  return (
    <section aria-label="Session handoffs" className="border-border mt-3 rounded-md border">
      <h3 className="text-fg-muted flex items-center gap-1.5 px-2 py-1.5 text-xs">
        <FileText aria-hidden="true" className="size-3.5" />
        Session handoffs
      </h3>
      <ol className="border-border divide-border divide-y border-t">
        {shown.map((handoff, position) => (
          <li key={handoff.file}>
            <button
              type="button"
              onClick={() => void open(handoff.file)}
              title={`Open ${handoff.file}`}
              className="surface-interactive hover:bg-surface-hover grid w-full gap-0.5 px-2 py-1.5 text-left"
            >
              <span className="flex min-w-0 items-baseline gap-2">
                {handoff.seq !== undefined ? (
                  <span className="text-fg-muted shrink-0 text-xs tabular-nums">#{handoff.seq}</span>
                ) : null}
                <span className="min-w-0 flex-1 truncate text-sm">{handoff.title}</span>
              </span>
              {handoff.status || handoff.date ? (
                <span className="text-fg-muted text-xs">{[handoff.status, handoff.date].filter(Boolean).join(' · ')}</span>
              ) : null}
              {/* Only the newest step is still ahead; older ones have been taken up since. */}
              {position === 0 && handoff.next ? (
                <span className="text-fg flex items-start gap-1 text-xs">
                  <ArrowRight aria-hidden="true" className="text-fg-muted mt-0.5 size-3 shrink-0" />
                  <span className="line-clamp-2">Next: {handoff.next}</span>
                </span>
              ) : null}
            </button>
          </li>
        ))}
      </ol>
      {handoffs.length > COLLAPSED ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="border-border text-fg-muted hover:text-fg w-full border-t px-2 py-1 text-left text-xs"
        >
          {expanded ? 'Show fewer' : `Show ${handoffs.length - COLLAPSED} older`}
        </button>
      ) : null}
    </section>
  );
}
