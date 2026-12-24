/**
 * The agents on an issue: who claimed, updated or closed it, whether they are
 * active, and one click to what they are doing.
 */
import { Bot, ChevronRight, MessagesSquare } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import type { TranscriptTarget } from '../../shared/fleet';
import type { IssueAgent } from '../../shared/fleet-links';
import { ACTION_LABEL, providerLabel, shortAgentLabel, targetId } from '../lib/agent-label';
import { cn, relativeTime } from '../lib/utils';
import { StartAgent } from './start-agent';

/** More than this pushes the issue itself out of view; the rest stay one click away. */
const COLLAPSED = 3;

export function IssueAgents({
  agents,
  messageCount = 0,
  onOpenAgent,
  onOpenMessages,
  startOn,
}: {
  /** Active first, as `linkFleet` sorts them. */
  agents: readonly IssueAgent[];
  messageCount?: number;
  onOpenAgent: (target: TranscriptTarget) => void;
  onOpenMessages?: () => void;
  /** The issue a new agent can be started on. Absent once it is closed. */
  startOn?: string;
}): ReactNode {
  const [expanded, setExpanded] = useState(false);
  if (agents.length === 0) {
    return startOn ? (
      <section aria-label="Agents on this issue" className="border-border mt-3 rounded-md border">
        <StartAgent issueId={startOn} label="Work on this with" />
      </section>
    ) : null;
  }
  const shown = expanded ? agents : agents.slice(0, COLLAPSED);
  const active = agents.filter((agent) => agent.active).length;

  return (
    <section aria-label="Agents on this issue" className="border-border mt-3 rounded-md border">
      <h3 className="text-fg-muted flex items-center gap-1.5 px-2 py-1.5 text-xs">
        <Bot aria-hidden="true" className="size-3.5" />
        Agents
        {active > 0 ? <span className="text-success">· {active} active now</span> : null}
      </h3>
      <ul className="border-border divide-border divide-y border-t">
        {shown.map((agent) => (
          <li key={agent.target}>
            <button
              type="button"
              onClick={() => onOpenAgent(agent.target)}
              aria-label={`${providerLabel(agent.provider)} ${agent.role} ${targetId(agent.target)}, ${ACTION_LABEL[agent.action]}, ${agent.active ? 'active now' : 'not active'}: view its transcript`}
              title={`Open the transcript of ${agent.role} ${targetId(agent.target)}`}
              className="surface-interactive hover:bg-surface-hover flex w-full items-center gap-2 px-2 py-1.5 text-left text-sm"
            >
              <ActivityDot active={agent.active} />
              <span className="min-w-0 flex-1 truncate">
                {providerLabel(agent.provider)}{' '}
                <span className="text-fg-muted">{shortAgentLabel(agent.target)}</span>
              </span>
              <span className="text-fg-muted shrink-0 text-xs">
                {ACTION_LABEL[agent.action]}
                {agent.lastActivityAt ? ` · ${relativeTime(agent.lastActivityAt)}` : ''}
              </span>
              <ChevronRight aria-hidden="true" className="text-fg-muted size-3.5 shrink-0" />
            </button>
          </li>
        ))}
      </ul>
      {agents.length > COLLAPSED || (messageCount > 0 && onOpenMessages) ? (
        <div className="border-border flex flex-wrap gap-x-3 border-t px-2 py-1 text-xs">
          {agents.length > COLLAPSED ? (
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((open) => !open)}
              className="text-fg-muted hover:text-fg py-0.5"
            >
              {expanded ? 'Show fewer' : `Show ${agents.length - COLLAPSED} more`}
            </button>
          ) : null}
          {messageCount > 0 && onOpenMessages ? (
            <button
              type="button"
              onClick={onOpenMessages}
              className="text-fg-muted hover:text-fg inline-flex items-center gap-1 py-0.5"
            >
              <MessagesSquare aria-hidden="true" className="size-3" />
              {messageCount} {messageCount === 1 ? 'message' : 'messages'} about this issue
            </button>
          ) : null}
        </div>
      ) : null}
      {startOn ? (
        <div className="border-border border-t">
          <StartAgent issueId={startOn} label={active > 0 ? 'Start another' : 'Work on this with'} />
        </div>
      ) : null}
    </section>
  );
}

/** Filled while the agent is writing, hollow once it stops, so it does not rely on colour. */
export function ActivityDot({ active }: { active: boolean }): ReactNode {
  return (
    <span className="inline-flex shrink-0 items-center" title={active ? 'Active in the last 2 minutes' : 'No recent activity'}>
      <span
        aria-hidden="true"
        className={cn('size-2 rounded-full border', active ? 'border-success bg-success' : 'border-fg-muted')}
      />
      <span className="sr-only">{active ? 'Active' : 'Not active'}</span>
    </span>
  );
}
