/**
 * What agents told each other, newest first: assignments, messages and the
 * results handed back. Read-only; each end opens that agent's transcript.
 */
import { ArrowRight, MessagesSquare } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';

import type { FleetMessage, FleetSnapshot, TranscriptTarget } from '../../../shared/fleet';
import type { FleetLinks } from '../../../shared/fleet-links';
import { isAboutIssue, unansweredIds } from '../../../shared/fleet-messages';
import type { Bead } from '../../../shared/types';
import { agentLabel, shortAgentLabel } from '../../lib/agent-label';
import { absoluteTime, cn, relativeTime } from '../../lib/utils';
import { EmptyState } from '../primitives';

const KIND_LABEL: Record<FleetMessage['kind'], string> = {
  assignment: 'Assignment',
  message: 'Message',
  result: 'Result',
};

const NO_MESSAGES: FleetMessage[] = [];

export function Conversation({
  snapshot,
  links,
  beadsById,
  issueId,
  onIssueChange,
  unansweredOnly,
  onUnansweredOnlyChange,
  selectedTarget,
  onSelectTarget,
}: {
  snapshot: FleetSnapshot;
  links: FleetLinks;
  beadsById: ReadonlyMap<string, Bead>;
  issueId: string | null;
  onIssueChange: (id: string | null) => void;
  unansweredOnly: boolean;
  onUnansweredOnlyChange: (only: boolean) => void;
  selectedTarget: string | null;
  onSelectTarget: (target: TranscriptTarget) => void;
}): ReactNode {
  const messages = snapshot.messages ?? NO_MESSAGES;
  const unanswered = useMemo(() => unansweredIds(messages), [messages]);
  // Only issues an agent worked on: the full list would bury the few that matter.
  const issues = useMemo(
    () => [...new Set([...links.agentsByIssue.keys(), ...(issueId ? [issueId] : [])])].sort(),
    [links, issueId],
  );
  const shown = useMemo(
    () =>
      messages
        .filter((message) => !unansweredOnly || unanswered.has(message.id))
        .filter((message) => !issueId || isAboutIssue(message, issueId, links))
        .reverse(),
    [messages, unanswered, unansweredOnly, issueId, links],
  );

  if (messages.length === 0) {
    return (
      <EmptyState
        icon={<MessagesSquare className="size-10" />}
        title="No messages between agents"
        hint="Assignments, messages and results appear here once a session in this workspace starts a worker."
      />
    );
  }

  return (
    <div className="flex flex-col">
      <div className="border-border flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-3 py-2 text-xs">
        <label className="flex min-w-0 items-center gap-1.5">
          <span className="text-fg-muted">Issue</span>
          <select
            value={issueId ?? ''}
            onChange={(event) => onIssueChange(event.target.value || null)}
            className="bg-input-bg border-input-border text-fg max-w-56 min-w-0 rounded-md border px-1.5 py-1 text-sm"
          >
            <option value="">All issues</option>
            {issues.map((id) => (
              <option key={id} value={id}>
                {id} {beadsById.get(id)?.title ?? ''}
              </option>
            ))}
          </select>
        </label>
        <label className="flex cursor-pointer items-center gap-1.5">
          <input
            type="checkbox"
            checked={unansweredOnly}
            onChange={(event) => onUnansweredOnlyChange(event.target.checked)}
          />
          No reply yet
        </label>
        <span className="text-fg-muted ml-auto" role="status">
          {shown.length} of {messages.length}, newest first
        </span>
      </div>
      {shown.length === 0 ? (
        <EmptyState
          icon={<MessagesSquare className="size-10" />}
          title="No messages match"
          hint="Choose another issue or clear the No reply yet filter."
        />
      ) : (
        <ol className="divide-border divide-y">
          {shown.map((message) => (
            <li key={message.id} className="grid gap-1 px-3 py-2">
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
                <Endpoint target={message.from} snapshot={snapshot} selected={selectedTarget} onSelect={onSelectTarget} />
                <ArrowRight aria-label="to" className="text-fg-muted size-3 shrink-0" />
                {message.to ? (
                  <Endpoint target={message.to} snapshot={snapshot} selected={selectedTarget} onSelect={onSelectTarget} />
                ) : (
                  <span className="text-fg" title="No transcript in this workspace matches this name">
                    {message.toName}
                  </span>
                )}
                <span className="text-fg-muted">· {KIND_LABEL[message.kind]}</span>
                {message.failure ? <span className="text-danger">· {message.failure}</span> : null}
                {unanswered.has(message.id) ? (
                  <span
                    className="text-warning border-warning/50 rounded-sm border px-1"
                    title="The last message between these two agents. The recipient may have acted on it without writing back."
                  >
                    No reply yet
                  </span>
                ) : null}
                {message.at ? (
                  <time dateTime={message.at} title={absoluteTime(message.at)} className="text-fg-muted ml-auto">
                    {relativeTime(message.at)}
                  </time>
                ) : null}
              </div>
              <p
                className="text-fg line-clamp-4 text-sm break-words whitespace-pre-wrap"
                title={message.truncated ? 'Shortened. Open the sender to read all of it.' : undefined}
              >
                {message.text}
              </p>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function Endpoint({
  target,
  snapshot,
  selected,
  onSelect,
}: {
  target: TranscriptTarget;
  snapshot: FleetSnapshot;
  selected: string | null;
  onSelect: (target: TranscriptTarget) => void;
}): ReactNode {
  const label = agentLabel(target, snapshot);
  return (
    <button
      type="button"
      aria-label={`${label}: view its transcript`}
      aria-current={selected === target ? 'true' : undefined}
      title={label}
      onClick={() => onSelect(target)}
      className={cn(
        'surface-interactive text-fg hover:bg-surface-hover rounded-sm px-1 py-0.5 font-medium underline decoration-dotted underline-offset-2',
        selected === target && 'bg-surface-active',
      )}
    >
      {shortAgentLabel(target)}
    </button>
  );
}
