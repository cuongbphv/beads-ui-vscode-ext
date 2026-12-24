/** Questions the Fleet conversation answers: who still waits, and what concerns one issue. */
import type { FleetMessage } from './fleet';
import type { FleetLinks } from './fleet-links';

/**
 * Ids of the messages nobody has answered: the last one between two agents,
 * unless it is a result, which closes the exchange. An agent may have acted on
 * a message without writing back, so this means "no reply seen", not "ignored".
 */
export function unansweredIds(messages: readonly FleetMessage[]): ReadonlySet<string> {
  const lastByPair = new Map<string, FleetMessage>();
  for (const message of messages) {
    if (!message.to) continue;
    lastByPair.set([message.from, message.to].sort().join('|'), message);
  }
  return new Set([...lastByPair.values()].filter((message) => message.kind !== 'result').map((message) => message.id));
}

/** Whether a message is about an issue: a worker on it takes part, or the text names it. */
export function isAboutIssue(message: FleetMessage, issueId: string, links: FleetLinks): boolean {
  // Sessions touch many issues, so only a worker at either end ties a message to one.
  const workers = [message.from, message.to].filter((target) => target?.startsWith('agent:'));
  if (workers.some((target) => links.issuesByTarget.get(target!)?.some((link) => link.bead.id === issueId))) return true;
  const escaped = issueId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\w.-])${escaped}(?![\\w-]|\\.\\w)`).test(message.text);
}
