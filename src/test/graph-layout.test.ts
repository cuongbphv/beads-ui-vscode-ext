import { describe, expect, it } from 'vitest';

import type { Bead } from '../shared/types';
import {
  arrowNudge,
  buildGraphLayout,
  COL_W,
  edgeEndpoints,
  neighbourhood,
  NODE_H,
  NODE_W,
  NODE_MAX_W,
  nodeTitleLines,
  NUDGE_PX,
  otherLinksOf,
  ROW_H,
  withOtherLinks,
} from '../webview/lib/graph-layout';

function bead(partial: Partial<Bead> & Pick<Bead, 'id'>): Bead {
  return {
    title: partial.id,
    status: 'open',
    priority: 2,
    issue_type: 'task',
    ...partial,
  };
}

/** `B` depends_on `A` with kind `blocks` — bd's own reading is "A blocks B". */
function blocks(dependsOnId: string) {
  return { depends_on_id: dependsOnId, type: 'blocks' };
}

function parentChild(parentId: string) {
  return { depends_on_id: parentId, type: 'parent-child' };
}

describe('buildGraphLayout', () => {
  it('lays out a chain A->B->C by longest-path layer', () => {
    const beads: Bead[] = [
      bead({ id: 'a' }),
      bead({ id: 'b', dependencies: [blocks('a')] }),
      bead({ id: 'c', dependencies: [blocks('b')] }),
    ];

    const layout = buildGraphLayout(beads);
    const byId = new Map(layout.nodes.map((n) => [n.id, n]));

    expect(byId.get('a')?.x).toBe(0);
    expect(byId.get('b')?.x).toBe(COL_W);
    expect(byId.get('c')?.x).toBe(2 * COL_W);
  });

  it('dedupes a diamond so the shared sink appears once at the deepest layer', () => {
    const beads: Bead[] = [
      bead({ id: 'a' }),
      bead({ id: 'b', dependencies: [blocks('a')] }),
      bead({ id: 'c', dependencies: [blocks('a')] }),
      bead({ id: 'd', dependencies: [blocks('b'), blocks('c')] }),
    ];

    const layout = buildGraphLayout(beads);
    const dNodes = layout.nodes.filter((n) => n.id === 'd');
    expect(dNodes).toHaveLength(1);
    expect(dNodes[0].x).toBe(2 * COL_W);
    // Both edges into d are kept (not collapsed away).
    const intoD = layout.edges.filter((e) => e.to === 'd');
    expect(intoD).toHaveLength(2);
  });

  it('renders a cyclic dependency without hanging or crashing', () => {
    const beads: Bead[] = [
      bead({ id: 'a', dependencies: [blocks('b')] }),
      bead({ id: 'b', dependencies: [blocks('a')] }),
    ];

    const layout = buildGraphLayout(beads);
    expect(layout.nodes).toHaveLength(2);
    expect(layout.edges).toHaveLength(2);
    // Every node landed at a finite, non-negative coordinate.
    for (const node of layout.nodes) {
      expect(Number.isFinite(node.x)).toBe(true);
      expect(node.x).toBeGreaterThanOrEqual(0);
    }
  });

  it('drops an edge whose target is not in the visible bead set, without a ghost node', () => {
    const beads: Bead[] = [bead({ id: 'a', dependencies: [blocks('zzz')] })];

    const layout = buildGraphLayout(beads);
    expect(layout.nodes).toHaveLength(0);
    expect(layout.edges).toHaveLength(0);
  });

  it('only renders beads that have at least one valid edge', () => {
    const beads: Bead[] = [
      bead({ id: 'a' }),
      bead({ id: 'b', dependencies: [blocks('a')] }),
      bead({ id: 'lonely' }),
    ];

    const layout = buildGraphLayout(beads);
    const ids = layout.nodes.map((n) => n.id).sort();
    expect(ids).toEqual(['a', 'b']);
  });

  it('is deterministic across repeated calls on the same input', () => {
    const beads: Bead[] = [
      bead({ id: 'a' }),
      bead({ id: 'b', dependencies: [blocks('a')] }),
      bead({ id: 'c', dependencies: [blocks('a')] }),
    ];

    const first = buildGraphLayout(beads);
    const second = buildGraphLayout(beads);
    expect(second).toEqual(first);
  });

  it('breaks order ties by id when nothing else distinguishes two siblings', () => {
    const beads: Bead[] = [
      bead({ id: 'a' }),
      bead({ id: 'zed', dependencies: [blocks('a')] }),
      bead({ id: 'alpha', dependencies: [blocks('a')] }),
    ];

    const layout = buildGraphLayout(beads);
    const layer1 = layout.nodes.filter((n) => n.x === COL_W).sort((x, y) => x.y - y.y);
    expect(layer1.map((n) => n.id)).toEqual(['alpha', 'zed']);
  });

  it('reads the resolved edge shape (id / dependency_type) the same as the raw edge shape', () => {
    const beads: Bead[] = [
      bead({ id: 'a' }),
      bead({ id: 'b', dependencies: [{ id: 'a', dependency_type: 'blocks' }] }),
    ];

    const layout = buildGraphLayout(beads);
    const byId = new Map(layout.nodes.map((n) => [n.id, n]));
    expect(byId.get('b')?.x).toBe(COL_W);
    expect(layout.edges).toHaveLength(1);
    expect(layout.edges[0]).toMatchObject({ from: 'a', to: 'b', kind: 'blocks' });
  });

  it('renders parent-child edges alongside blocks edges', () => {
    const beads: Bead[] = [
      bead({ id: 'epic', issue_type: 'epic' }),
      bead({ id: 'task', dependencies: [parentChild('epic')] }),
    ];

    const layout = buildGraphLayout(beads);
    expect(layout.nodes.map((n) => n.id).sort()).toEqual(['epic', 'task']);
    expect(layout.edges[0]).toMatchObject({ from: 'epic', to: 'task', kind: 'parent-child' });
  });

  it('sizes long issue cards within a cap and anchors links at their actual right edge', () => {
    const beads: Bead[] = [
      bead({ id: 'long-id-012345678901234567890123456789', title: 'A descriptive long title that needs two lines' }),
      bead({ id: 'next', dependencies: [blocks('long-id-012345678901234567890123456789')] }),
    ];
    const layout = buildGraphLayout(beads);
    const source = layout.nodes.find((node) => node.id === beads[0].id)!;
    expect(source.width).toBeGreaterThan(NODE_W);
    expect(source.width).toBeLessThanOrEqual(NODE_MAX_W);
    expect(layout.edges[0].points[0].x).toBe(source.x + source.width);
  });

  it('orders opposing branches by dependency instead of alphabetical sink ID', () => {
    const beads: Bead[] = [
      bead({ id: 'a' }), bead({ id: 'z' }),
      bead({ id: 'b', dependencies: [blocks('z')] }),
      bead({ id: 'y', dependencies: [blocks('a')] }),
    ];
    const layout = buildGraphLayout(beads);
    const byId = new Map(layout.nodes.map((node) => [node.id, node]));
    expect(byId.get('y')!.y).toBeLessThan(byId.get('b')!.y);
    expect(buildGraphLayout([...beads].reverse()).nodes.map(({ id, x, y }) => ({ id, x, y })))
      .toEqual(layout.nodes.map(({ id, x, y }) => ({ id, x, y })));
  });

  it('keeps roots at the top of a tall graph instead of burying them halfway down', () => {
    const beads = [bead({ id: 'root' }), ...Array.from({ length: 12 }, (_, index) =>
      bead({ id: `child-${index}`, dependencies: [blocks('root')] }))];
    const layout = buildGraphLayout(beads);
    expect(layout.nodes.find((node) => node.id === 'root')?.y).toBe(0);
  });

  it('leaves out links that do not order work, unless every kind is asked for', () => {
    const beads: Bead[] = [
      bead({ id: 'a' }),
      bead({ id: 'b', dependencies: [{ depends_on_id: 'a', type: 'related' }] }),
    ];

    const layout = buildGraphLayout(beads);
    expect(layout.nodes).toHaveLength(0);
    expect(layout.edges).toHaveLength(0);
    expect(otherLinksOf(beads).count).toBe(1);

    const all = buildGraphLayout(beads, true);
    expect(all.nodes.map((node) => node.id).sort()).toEqual(['a', 'b']);
    expect(all.edges).toMatchObject([{ from: 'a', to: 'b', kind: 'related' }]);
  });

  it('draws the other links without moving an issue', () => {
    const beads: Bead[] = [
      bead({ id: 'a' }),
      bead({ id: 'b', dependencies: [blocks('a')] }),
      bead({ id: 'c', dependencies: [blocks('a'), { depends_on_id: 'b', type: 'related' }] }),
      bead({ id: 'loose', dependencies: [{ depends_on_id: 'a', type: 'caused-by' }] }),
      bead({ id: 'p' }),
      bead({ id: 'q', dependencies: [{ depends_on_id: 'p', type: 'supersedes' }] }),
    ];
    const work = buildGraphLayout(beads);
    const all = withOtherLinks(work, beads);
    expect(all.nodes.slice(0, work.nodes.length)).toEqual(work.nodes);

    const added = all.nodes.slice(work.nodes.length);
    expect(added.map((node) => node.id).sort()).toEqual(['loose', 'p', 'q']);
    for (const node of added) {
      expect(node.y).toBeGreaterThanOrEqual(work.height);
      expect(node.y + NODE_H).toBeLessThanOrEqual(all.height);
      expect(node.x + node.width).toBeLessThanOrEqual(all.width);
    }
    expect(new Set(all.nodes.map(({ x, y }) => `${x},${y}`)).size).toBe(all.nodes.length);
    expect(all.edges.map((edge) => edge.kind).sort()).toEqual(['blocks', 'blocks', 'caused-by', 'related', 'supersedes']);
    expect(withOtherLinks(work, beads.slice(0, 2))).toEqual(work);
  });

  it('finds what an issue is linked to, in both directions and one step only', () => {
    const beads: Bead[] = [
      bead({ id: 'root' }),
      bead({ id: 'mid', dependencies: [blocks('root')] }),
      bead({ id: 'leaf', dependencies: [{ depends_on_id: 'mid', type: 'related' }] }),
      bead({ id: 'far', dependencies: [blocks('leaf')] }),
    ];
    expect(neighbourhood(beads, 'mid').map((item) => item.id)).toEqual(['root', 'mid', 'leaf']);
    expect(neighbourhood(beads, 'absent')).toEqual([]);
  });

  it('produces an empty layout for an empty bead list', () => {
    const layout = buildGraphLayout([]);
    expect(layout.nodes).toEqual([]);
    expect(layout.edges).toEqual([]);
    expect(layout.width).toBe(0);
    expect(layout.height).toBe(0);
  });
});

describe('nodeTitleLines', () => {
  it('wraps readable titles and ellipsizes only beyond two lines', () => {
    expect(nodeTitleLines('A meaningful issue title that fits across two lines', NODE_W))
      .toHaveLength(2);
    const lines = nodeTitleLines('one two three four five six seven eight nine ten eleven twelve thirteen', NODE_W);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/…$/);
    expect(lines.every((line) => line.length <= Math.floor((NODE_W - 20) / 6.4))).toBe(true);
  });
});

describe('edgeEndpoints', () => {
  it('connects the right edge of the source box to the left edge of the target box', () => {
    const points = edgeEndpoints({ x: 0, y: 0 }, { x: COL_W, y: 0 });

    expect(points).toEqual([
      { x: NODE_W, y: NODE_H / 2 },
      { x: COL_W, y: NODE_H / 2 },
    ]);
  });

  it('follows arbitrary (e.g. dragged) positions rather than only grid-aligned ones', () => {
    const points = edgeEndpoints({ x: 37, y: 15 }, { x: 401, y: 260 });

    expect(points).toEqual([
      { x: 37 + NODE_W, y: 15 + NODE_H / 2 },
      { x: 401, y: 260 + NODE_H / 2 },
    ]);
  });
});

describe('arrowNudge', () => {
  it('moves 8px per arrow key press without shift', () => {
    expect(arrowNudge('ArrowRight', false)).toEqual({ dx: NUDGE_PX, dy: 0 });
    expect(arrowNudge('ArrowLeft', false)).toEqual({ dx: -NUDGE_PX, dy: 0 });
    expect(arrowNudge('ArrowDown', false)).toEqual({ dx: 0, dy: NUDGE_PX });
    expect(arrowNudge('ArrowUp', false)).toEqual({ dx: 0, dy: -NUDGE_PX });
  });

  it('jumps a full grid cell with shift held', () => {
    expect(arrowNudge('ArrowRight', true)).toEqual({ dx: COL_W, dy: 0 });
    expect(arrowNudge('ArrowLeft', true)).toEqual({ dx: -COL_W, dy: 0 });
    expect(arrowNudge('ArrowDown', true)).toEqual({ dx: 0, dy: ROW_H });
    expect(arrowNudge('ArrowUp', true)).toEqual({ dx: 0, dy: -ROW_H });
  });

  it('returns undefined for a non-arrow key so callers do not preventDefault it', () => {
    expect(arrowNudge('Enter', false)).toBeUndefined();
    expect(arrowNudge(' ', false)).toBeUndefined();
    expect(arrowNudge('Tab', false)).toBeUndefined();
  });
});
