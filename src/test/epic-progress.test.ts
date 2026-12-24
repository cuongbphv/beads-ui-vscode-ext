import { describe, expect, it } from 'vitest';

import { StatusIndex } from '../shared/model';
import type { Bead } from '../shared/types';
import { dayTicks } from '../webview/lib/chart-density';
import { epicProgress } from '../webview/lib/epic-progress';

const index = new StatusIndex([
  { name: 'open', category: 'active' },
  { name: 'shipped', category: 'done' },
] as ConstructorParameters<typeof StatusIndex>[0]);
const epic = (id: string): Bead => ({ id, title: id, status: 'open', priority: 1, issue_type: 'epic' });
const children = (parent: string, done: number, open: number): Bead[] =>
  Array.from({ length: done + open }, (_, position) => ({
    id: `${parent}.${position}`, title: 'x', status: position < done ? 'shipped' : 'open', priority: 1,
    issue_type: 'task', dependencies: [{ depends_on_id: parent, type: 'parent-child' }],
  }));

describe('epicProgress', () => {
  it('counts children by status category and leads with the unfinished epic nearest to done', () => {
    const beads = [
      epic('finished'), ...children('finished', 2, 0),
      epic('started'), ...children('started', 1, 3),
      epic('nearly'), ...children('nearly', 3, 1),
      epic('empty'),
    ];
    expect(epicProgress(beads, index).map((row) => [row.epic.id, row.done, row.total])).toEqual([
      ['nearly', 3, 4], ['started', 1, 4], ['finished', 2, 2],
    ]);
  });
});

describe('dayTicks', () => {
  const day = (month: number, date: number) => new Date(2026, month, date).getTime();

  it('spaces whole days evenly from the first to the last', () => {
    const ticks = dayTicks(day(7, 3), day(11, 24));
    expect(ticks).toHaveLength(6);
    expect([ticks[0], ticks.at(-1)]).toEqual([day(7, 3), day(11, 24)]);
    for (const tick of ticks) expect(new Date(tick).getHours()).toBe(0);
    const gaps = ticks.slice(1).map((tick, position) => Math.round((tick - ticks[position]) / 86_400_000));
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(1);
  });

  it('never names a day twice in a short range', () => {
    expect(dayTicks(day(7, 3), day(7, 5))).toEqual([day(7, 3), day(7, 4), day(7, 5)]);
    expect(dayTicks(day(7, 3), day(7, 3))).toEqual([day(7, 3)]);
  });
});
