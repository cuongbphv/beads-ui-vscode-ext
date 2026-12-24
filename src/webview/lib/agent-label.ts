/** How an agent is named on screen. */
import type { FleetIssueAction, FleetSnapshot, TranscriptTarget } from '../../shared/fleet';

export function providerLabel(provider: 'claude' | 'codex' | undefined): string {
  return provider === 'codex' ? 'Codex' : 'Claude Code';
}

/** The agent or session id without its `agent:` / `session:` prefix. */
export function targetId(target: string): string {
  return target.slice(target.indexOf(':') + 1);
}

/** Full name, for titles and assistive tech. */
export function agentLabel(target: string, snapshot: FleetSnapshot | undefined): string {
  const id = targetId(target);
  if (target.startsWith('agent:')) {
    const provider = snapshot?.workers.find((worker) => worker.agentId === id)?.provider;
    return `${providerLabel(provider)} worker ${id}`;
  }
  const session = snapshot?.orchestrators.find((orchestrator) => orchestrator.sessionId === id);
  return `${providerLabel(session?.provider)} ${session?.workerIds.length ? 'orchestrator' : 'session'} ${id}`;
}

/** Short name for a row that has little room. */
export function shortAgentLabel(target: TranscriptTarget): string {
  return `${target.startsWith('agent:') ? 'worker' : 'session'} ${targetId(target).slice(0, 8)}`;
}

export const ACTION_LABEL: Record<FleetIssueAction, string> = {
  assigned: 'assigned',
  claimed: 'claimed it',
  updated: 'updated it',
  closed: 'closed it',
};
