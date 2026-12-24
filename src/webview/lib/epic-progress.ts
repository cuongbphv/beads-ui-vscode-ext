/** How far each epic is, unfinished ones first. */
import { parentIdOf, type StatusIndex } from '../../shared/model';
import type { Bead } from '../../shared/types';

export interface EpicProgressRow {
  epic: Bead;
  done: number;
  total: number;
}

/** Epics with children. What is still open comes first, the nearest to done leading. */
export function epicProgress(beads: Bead[], index: StatusIndex): EpicProgressRow[] {
  const rows = new Map<string, EpicProgressRow>();
  for (const bead of beads) {
    if (bead.issue_type === 'epic') rows.set(bead.id, { epic: bead, done: 0, total: 0 });
  }
  for (const bead of beads) {
    const row = rows.get(parentIdOf(bead) ?? '');
    if (!row) continue;
    row.total += 1;
    if (index.isDone(bead.status)) row.done += 1;
  }
  const share = (row: EpicProgressRow): number => row.done / row.total;
  const finished = (row: EpicProgressRow): number => Number(row.done === row.total);
  return [...rows.values()]
    .filter((row) => row.total > 0)
    .sort((a, b) => finished(a) - finished(b) || share(b) - share(a) || b.total - a.total);
}
