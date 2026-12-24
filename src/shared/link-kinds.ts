/**
 * What each kind of link means, read from either end.
 *
 * bd stores a link on the issue it was added to, as "this issue <kind> that
 * one". Some kinds do not read the way their name suggests, checked against bd
 * 1.4.2: `blocks` is stored on the issue that is blocked, `bd supersede <old>
 * --with <new>` stores `supersedes` on the old issue, and `bd duplicate <copy>
 * --of <original>` stores `duplicates` on the copy.
 *
 * bd accepts kinds beyond the ones listed here, so an unknown kind is shown
 * under its own name instead of being dropped.
 */
import { edgeKind, edgeTargetId, PARENT_CHILD, type Bead, type BeadDependency } from './types';

const LABELS: Record<string, { outgoing: string; incoming: string } | undefined> = {
  [PARENT_CHILD]: { outgoing: 'Child of', incoming: 'Parent of' },
  blocks: { outgoing: 'Depends on', incoming: 'Blocks' },
  tracks: { outgoing: 'Tracks', incoming: 'Tracked by' },
  related: { outgoing: 'Related', incoming: 'Related' },
  'relates-to': { outgoing: 'Relates to', incoming: 'Relates to' },
  'discovered-from': { outgoing: 'Discovered from', incoming: 'Led to discovering' },
  until: { outgoing: 'Active until', incoming: 'Keeps active' },
  'caused-by': { outgoing: 'Caused by', incoming: 'Caused' },
  validates: { outgoing: 'Validates', incoming: 'Validated by' },
  supersedes: { outgoing: 'Superseded by', incoming: 'Supersedes' },
  duplicates: { outgoing: 'Duplicate of', incoming: 'Has duplicate' },
};

export function linkLabel(kind: string, direction: 'outgoing' | 'incoming'): string {
  return LABELS[kind]?.[direction] ?? (direction === 'outgoing' ? kind : `${kind} (from the other issue)`);
}

export interface IssueLink {
  /** The issue at the other end. */
  id: string;
  /** The issue the link is stored on, and the one it points at: what removing it needs. */
  owner: string;
  target: string;
}

export interface LinkGroup {
  key: string;
  title: string;
  links: IssueLink[];
}

/**
 * Every link of an issue in both directions, grouped by what it means.
 * Parent and children are left out: the pane shows those on their own.
 */
export function linkGroups(issue: Bead, dependencies: readonly BeadDependency[], beads: readonly Bead[]): LinkGroup[] {
  const groups = new Map<string, LinkGroup>();
  const add = (kind: string, direction: 'outgoing' | 'incoming', link: IssueLink): void => {
    const title = linkLabel(kind, direction);
    const group = groups.get(title) ?? { key: `${direction}:${kind}`, title, links: [] };
    if (!group.links.some((known) => known.id === link.id)) group.links.push(link);
    groups.set(title, group);
  };

  for (const edge of dependencies) {
    const kind = edgeKind(edge);
    const target = edgeTargetId(edge);
    if (kind && target && kind !== PARENT_CHILD) add(kind, 'outgoing', { id: target, owner: issue.id, target });
  }
  for (const other of beads) {
    if (other.id === issue.id) continue;
    for (const edge of other.dependencies ?? []) {
      const kind = edgeKind(edge);
      if (!kind || kind === PARENT_CHILD || edgeTargetId(edge) !== issue.id) continue;
      add(kind, 'incoming', { id: other.id, owner: other.id, target: issue.id });
    }
  }

  const order = Object.keys(LABELS);
  const rank = (group: LinkGroup): number => {
    const [direction, kind] = [group.key.slice(0, 8), group.key.slice(9)];
    const known = order.indexOf(kind);
    return (known < 0 ? order.length : known) * 2 + (direction === 'incoming' ? 1 : 0);
  };
  return [...groups.values()].sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title));
}
