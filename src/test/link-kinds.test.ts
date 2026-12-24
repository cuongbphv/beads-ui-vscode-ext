import { describe, expect, it } from 'vitest';

import { linkGroups, linkLabel } from '../shared/link-kinds';
import { DEP_TYPES } from '../shared/protocol';
import type { Bead } from '../shared/types';

const bead = (id: string, deps: [string, string][] = []): Bead => ({
  id, title: id, status: 'open', priority: 2, issue_type: 'task',
  dependencies: deps.map(([type, target]) => ({ issue_id: id, depends_on_id: target, type })),
});

describe('linkGroups', () => {
  it('shows every kind bd can add, from both ends', () => {
    const subject = bead('me', DEP_TYPES.map((type) => [type, `to-${type}`]));
    const others = DEP_TYPES.map((type) => bead(`from-${type}`, [[type, 'me']]));
    const shown = linkGroups(subject, subject.dependencies!, [subject, ...others]).flatMap((group) => group.links.map((link) => link.id));
    const expected = DEP_TYPES.filter((type) => type !== 'parent-child').flatMap((type) => [`to-${type}`, `from-${type}`]);
    expect(shown.sort()).toEqual(expected.sort());
  });

  it('says which way a link reads', () => {
    const old = bead('old', [['supersedes', 'new'], ['blocks', 'first']]);
    const all = [old, bead('new'), bead('first')];
    const titles = (id: string) => {
      const subject = all.find((candidate) => candidate.id === id)!;
      return linkGroups(subject, subject.dependencies!, all).map((group) => [group.title, group.links[0].id]);
    };
    expect(titles('old')).toEqual([['Depends on', 'first'], ['Superseded by', 'new']]);
    expect(titles('new')).toEqual([['Supersedes', 'old']]);
    expect(titles('first')).toEqual([['Blocks', 'old']]);
  });

  it('keeps where an incoming link is stored, which is what removing it needs', () => {
    const [group] = linkGroups(bead('me'), [], [bead('other', [['caused-by', 'me']])]);
    expect(group).toMatchObject({ title: 'Caused', links: [{ id: 'other', owner: 'other', target: 'me' }] });
  });

  it('shows a kind it does not know under its own name, and a mutual relation once', () => {
    const me = bead('me', [['waits-for', 'x'], ['related', 'y']]);
    const groups = linkGroups(me, me.dependencies!, [me, bead('y', [['related', 'me']])]);
    expect(groups.map((group) => [group.title, group.links.length])).toEqual([['Related', 1], ['waits-for', 1]]);
    expect(linkLabel('waits-for', 'incoming')).toContain('waits-for');
  });
});
