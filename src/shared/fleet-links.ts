/**
 * Which agents work on which issue, read from a Fleet snapshot.
 *
 * Agents write ids their own way, often short ones, so every id goes through
 * `resolveBeadBySuffix`: an id that fits no issue, or fits several, links
 * nothing.
 */
import { resolveBeadBySuffix } from './bead-id-match';
import type { FleetIssueAction, FleetOrchestrator, FleetSnapshot, FleetWorker, TranscriptTarget } from './fleet';
import type { Bead } from './types';

export interface IssueAgent {
  target: TranscriptTarget;
  provider: 'claude' | 'codex';
  role: 'worker' | 'session';
  /** Set when a session also runs workers. */
  workerCount: number;
  action: FleetIssueAction;
  /** When it last ran a `bd` command on the issue; `null` when only its brief names it. */
  actionAt: string | null;
  lastActivityAt: string | null;
  active: boolean;
}

export interface FleetLinks {
  agentsByIssue: ReadonlyMap<string, IssueAgent[]>;
  issuesByTarget: ReadonlyMap<string, { bead: Bead; action: FleetIssueAction }[]>;
}

export const NO_FLEET_LINKS: FleetLinks = { agentsByIssue: new Map(), issuesByTarget: new Map() };

export function linkFleet(snapshot: FleetSnapshot | undefined, beadsById: ReadonlyMap<string, Bead>): FleetLinks {
  if (!snapshot) return NO_FLEET_LINKS;
  const agentsByIssue = new Map<string, IssueAgent[]>();
  const issuesByTarget = new Map<string, { bead: Bead; action: FleetIssueAction }[]>();
  // A short id costs a scan over every issue, and agents repeat the same few.
  const resolved = new Map<string, Bead | undefined>();
  const resolveId = (id: string): Bead | undefined => {
    if (!resolved.has(id)) resolved.set(id, resolveBeadBySuffix(id, beadsById));
    return resolved.get(id);
  };

  const add = (agent: Omit<IssueAgent, 'action' | 'actionAt'>, source: FleetWorker | FleetOrchestrator): void => {
    const refs = [
      ...(source.issues ?? []),
      ...('beadId' in source && source.beadId ? [{ id: source.beadId, action: 'assigned' as const, at: null }] : []),
    ];
    const seen = new Set<string>();
    for (const ref of refs) {
      const bead = resolveId(ref.id);
      // The commands come first, so what an agent did wins over what it was told.
      if (!bead || seen.has(bead.id)) continue;
      seen.add(bead.id);
      push(agentsByIssue, bead.id, { ...agent, action: ref.action, actionAt: ref.at });
      push(issuesByTarget, agent.target, { bead, action: ref.action });
    }
  };

  for (const worker of snapshot.workers) {
    add({
      target: `agent:${worker.agentId}`, provider: worker.provider ?? 'claude', role: 'worker', workerCount: 0,
      lastActivityAt: worker.lastActivityAt, active: worker.status === 'running',
    }, worker);
  }
  for (const session of snapshot.orchestrators) {
    add({
      target: `session:${session.sessionId}`, provider: session.provider ?? 'claude', role: 'session',
      workerCount: session.workerIds.length, lastActivityAt: session.lastActivityAt,
      active: session.status === 'running',
    }, session);
  }
  for (const agents of agentsByIssue.values()) {
    agents.sort((a, b) => Number(b.active) - Number(a.active)
      || (b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? ''));
  }
  return { agentsByIssue, issuesByTarget };
}

/** Issues with an agent active on them right now, and how many. Closed work is not "being worked on". */
export function activeAgentCounts(links: FleetLinks): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const [id, agents] of links.agentsByIssue) {
    const active = agents.filter((agent) => agent.active && agent.action !== 'closed').length;
    if (active > 0) counts.set(id, active);
  }
  return counts;
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}
