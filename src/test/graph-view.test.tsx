// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Bead } from '../shared/types';
import { COL_W } from '../webview/lib/graph-layout';
import { GraphView } from '../webview/views/GraphView';
import { installPointerCapture, pointerEvent } from './support/dom-harness';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

interface AddDependencyCall {
  id: string;
  dependsOn: string;
  type?: string;
}

const rpc = vi.hoisted(() => ({
  addDependencyCalls: new Array<AddDependencyCall>(),
  /** Resolves immediately unless a test overrides this with a rejecting promise. */
  addDependencyResult: (): Promise<{ ok: true }> => Promise.resolve({ ok: true }),
}));

vi.mock('../webview/bridge/rpc', () => ({
  call: (method: string, params: unknown) => {
    if (method === 'addDependency') {
      rpc.addDependencyCalls.push(params as AddDependencyCall);
      return rpc.addDependencyResult();
    }
    return Promise.resolve({});
  },
  asRpcError: (error: unknown) => ({ kind: 'unknown', message: String(error) }),
}));

interface Notified {
  text: string;
  tone: string;
}

const toast = vi.hoisted(() => ({ messages: new Array<Notified>() }));

vi.mock('../webview/components/toast', () => ({
  useToast: () => ({
    notify: (text: string, tone = 'info') => {
      toast.messages.push({ text, tone });
    },
  }),
}));

let mountedRoot: ReturnType<typeof createRoot> | undefined;
let container: HTMLDivElement | undefined;

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  installPointerCapture();
});

afterEach(async () => {
  if (mountedRoot) {
    await act(async () => mountedRoot?.unmount());
    mountedRoot = undefined;
  }
  document.body.replaceChildren();
  container = undefined;
  rpc.addDependencyCalls.length = 0;
  rpc.addDependencyResult = () => Promise.resolve({ ok: true });
  toast.messages.length = 0;
});

function bead(partial: Partial<Bead> & Pick<Bead, 'id'>): Bead {
  return {
    title: partial.id,
    status: 'open',
    priority: 2,
    issue_type: 'task',
    ...partial,
  };
}

const linkedBeads: Bead[] = [
  bead({ id: 'a', title: 'Root cause' }),
  bead({
    id: 'b',
    title: 'Blocked follower',
    dependencies: [{ depends_on_id: 'a', type: 'blocks' }],
  }),
  // No dependencies of its own and nothing points at it — stays out of the
  // visible set entirely, per "only render beads with at least one edge".
  bead({ id: 'lonely', title: 'Untouched' }),
];

function props(overrides: Partial<Parameters<typeof GraphView>[0]> = {}): Parameters<typeof GraphView>[0] {
  return {
    beads: linkedBeads,
    onSelect: vi.fn(),
    selectedId: undefined,
    blockedIds: new Set<string>(),
    ...overrides,
  };
}

async function mount(overrides: Partial<Parameters<typeof GraphView>[0]> = {}): Promise<HTMLDivElement> {
  container = document.createElement('div');
  document.body.append(container);
  mountedRoot = createRoot(container);
  await act(async () => mountedRoot?.render(createElement(GraphView, props(overrides))));
  return container;
}

/**
 * A primary-button press-and-release with no intervening move — the pointer
 * sequence a real click, or a CDP/Playwright-driven synthetic mouse, produces.
 * Deliberately does *not* dispatch a native `click` event: activation now
 * fires off `pointerup` itself (beads-ui-vscode-ext-9e9.10), precisely
 * because a synthetic mouse can be relied on for `pointerdown`/`pointerup`
 * but not for the follow-on `click` a real browser synthesizes.
 */
async function clickNode(node: Element | null | undefined): Promise<void> {
  await act(async () => node?.dispatchEvent(pointerEvent('pointerdown')));
  await act(async () => node?.dispatchEvent(pointerEvent('pointerup')));
}

describe('GraphView', () => {
  it('renders a node for every bead in the visible (edge-bearing) set', async () => {
    const root = await mount();

    expect(root.querySelector('[aria-label^="a:"]')).not.toBeNull();
    expect(root.querySelector('[aria-label^="b:"]')).not.toBeNull();
  });

  it('excludes beads with no edges from the rendered nodes', async () => {
    const root = await mount();

    expect(root.querySelector('[aria-label^="lonely:"]')).toBeNull();
  });

  it('calls onSelect with the bead id from pointerdown/pointerup alone, with no native click event required', async () => {
    const onSelect = vi.fn();
    const root = await mount({ onSelect });

    const node = root.querySelector<SVGElement>('[aria-label^="b:"]');
    expect(node).not.toBeNull();
    // No `click` dispatch here — this is exactly the CDP/synthetic-mouse gap
    // beads-ui-vscode-ext-9e9.10 found: pointerdown/pointerup fire but the
    // browser never synthesizes the follow-on `click`.
    await clickNode(node);

    expect(onSelect).toHaveBeenCalledWith('b');
  });

  it('does not double-activate when a native click event also follows the pointer sequence, as a real mouse produces', async () => {
    const onSelect = vi.fn();
    const root = await mount({ onSelect });

    const node = root.querySelector<SVGElement>('[aria-label^="b:"]');
    await clickNode(node);
    await act(async () => node?.dispatchEvent(new MouseEvent('click', { bubbles: true })));

    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('calls onSelect with the bead id when Enter is pressed on a focused node', async () => {
    const onSelect = vi.fn();
    const root = await mount({ onSelect });

    const node = root.querySelector<SVGElement>('[aria-label^="a:"]');
    expect(node).not.toBeNull();
    await act(async () =>
      node?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
    );

    expect(onSelect).toHaveBeenCalledWith('a');
  });

  it('shows an empty state when no bead in the board has a dependency edge', async () => {
    const root = await mount({ beads: [bead({ id: 'solo' })] });

    expect(root.textContent).toContain('No dependencies');
    expect(root.querySelector('[role="button"]')).toBeNull();
  });

  it('announces a screen-reader summary of the visible graph', async () => {
    const root = await mount();

    const summary = root.querySelector('p.sr-only');
    expect(summary?.textContent).toMatch(/2 issues?/);
    expect(summary?.textContent).toMatch(/1 dependency link/);
  });

  it('wraps long titles inside a wider node instead of using a 22-character cutoff', async () => {
    const long = bead({ id: 'issue-with-a-long-id-12345', title: 'A descriptive issue title across multiple readable words' });
    const root = await mount({ beads: [long, bead({ id: 'child', dependencies: [{ depends_on_id: long.id, type: 'blocks' }] })] });
    const node = root.querySelector<SVGElement>('[aria-label^="issue-with-a-long-id-12345:"]')!;
    expect(Number(node.querySelector('rect')?.getAttribute('width'))).toBeGreaterThan(200);
    expect(node.querySelectorAll('tspan')).toHaveLength(2);
    expect(node.textContent).toContain('A descriptive issue title');
  });

  it('restores fit mode after manual zoom', async () => {
    const root = await mount();
    const zoomIn = root.querySelector<HTMLButtonElement>('button[title="Zoom in"]')!;
    await act(async () => zoomIn.click());
    expect(root.textContent).toContain('115%');
    const fit = root.querySelector<HTMLButtonElement>('button[title="Fit graph to view"]')!;
    await act(async () => fit.click());
    expect(root.textContent).toContain('100%');
  });

  it('fades unrelated links when a node receives keyboard focus', async () => {
    const root = await mount({ beads: [
      bead({ id: 'a' }), bead({ id: 'b', dependencies: [{ depends_on_id: 'a', type: 'blocks' }] }),
      bead({ id: 'c' }), bead({ id: 'd', dependencies: [{ depends_on_id: 'c', type: 'blocks' }] }),
    ] });
    const node = root.querySelector<SVGElement>('[aria-label^="a:"]')!;
    await act(async () => node.focus());
    const paths = [...root.querySelectorAll('g[aria-hidden="true"] path')];
    expect(paths.map((path) => path.getAttribute('opacity')).sort()).toEqual(['0.12', '0.85']);
  });

  describe('dragging a node', () => {
    /** `translate(x, y)` off the node group's own `transform` attribute. */
    function transformOf(node: Element): { x: number; y: number } {
      const match = /translate\(([-\d.]+),\s*([-\d.]+)\)/.exec(node.getAttribute('transform') ?? '');
      if (!match) throw new Error(`no translate() on ${node.outerHTML}`);
      return { x: Number(match[1]), y: Number(match[2]) };
    }

    it('moves the node transform live as the pointer drags past the threshold', async () => {
      const root = await mount();
      const node = root.querySelector<SVGElement>('[aria-label^="b:"]');
      expect(node).not.toBeNull();
      const start = transformOf(node!);

      await act(async () => node?.dispatchEvent(pointerEvent('pointerdown', { clientX: 0 })));
      await act(async () => node?.dispatchEvent(pointerEvent('pointermove', { clientX: 30 })));

      expect(transformOf(node!)).toEqual({ x: start.x + 30, y: start.y });
    });

    it('does not move the node before the drag threshold is crossed', async () => {
      const root = await mount();
      const node = root.querySelector<SVGElement>('[aria-label^="b:"]');
      const start = transformOf(node!);

      await act(async () => node?.dispatchEvent(pointerEvent('pointerdown', { clientX: 0 })));
      await act(async () => node?.dispatchEvent(pointerEvent('pointermove', { clientX: 2 })));

      expect(transformOf(node!)).toEqual(start);
    });

    it('does not activate the node when the drag crossed the threshold', async () => {
      const onSelect = vi.fn();
      const root = await mount({ onSelect });
      const node = root.querySelector<SVGElement>('[aria-label^="b:"]');

      await act(async () => node?.dispatchEvent(pointerEvent('pointerdown', { clientX: 0 })));
      await act(async () => node?.dispatchEvent(pointerEvent('pointermove', { clientX: 30 })));
      await act(async () => node?.dispatchEvent(pointerEvent('pointerup', { clientX: 30 })));

      expect(onSelect).not.toHaveBeenCalled();
    });

    it('still activates on a press-and-release that never crosses the threshold', async () => {
      const onSelect = vi.fn();
      const root = await mount({ onSelect });
      const node = root.querySelector<SVGElement>('[aria-label^="b:"]');

      await act(async () => node?.dispatchEvent(pointerEvent('pointerdown', { clientX: 0 })));
      await act(async () => node?.dispatchEvent(pointerEvent('pointerup', { clientX: 1 })));

      expect(onSelect).toHaveBeenCalledWith('b');
    });

    it('does not activate the node when the pointer sequence is cancelled rather than released', async () => {
      const onSelect = vi.fn();
      const root = await mount({ onSelect });
      const node = root.querySelector<SVGElement>('[aria-label^="b:"]');

      await act(async () => node?.dispatchEvent(pointerEvent('pointerdown', { clientX: 0 })));
      await act(async () => node?.dispatchEvent(pointerEvent('pointercancel', { clientX: 0 })));

      expect(onSelect).not.toHaveBeenCalled();
    });

    it('drops the in-progress drag when the browser takes the capture away', async () => {
      const root = await mount();
      const node = root.querySelector<SVGElement>('[aria-label^="b:"]');
      const start = transformOf(node!);

      await act(async () => node?.dispatchEvent(pointerEvent('pointerdown', { clientX: 0 })));
      await act(async () => node?.dispatchEvent(pointerEvent('pointermove', { clientX: 30 })));
      expect(transformOf(node!)).toEqual({ x: start.x + 30, y: start.y });

      await act(async () => node?.dispatchEvent(pointerEvent('lostpointercapture')));
      await act(async () => node?.dispatchEvent(pointerEvent('pointermove', { clientX: 60 })));

      // The move after capture is lost must not keep dragging the node.
      expect(transformOf(node!)).toEqual({ x: start.x + 30, y: start.y });
    });
  });

  describe('keyboard nudge', () => {
    function transformOf(node: Element): { x: number; y: number } {
      const match = /translate\(([-\d.]+),\s*([-\d.]+)\)/.exec(node.getAttribute('transform') ?? '');
      if (!match) throw new Error(`no translate() on ${node.outerHTML}`);
      return { x: Number(match[1]), y: Number(match[2]) };
    }

    it('nudges a focused node 8px per arrow key press', async () => {
      const root = await mount();
      const node = root.querySelector<SVGElement>('[aria-label^="b:"]');
      const start = transformOf(node!);

      await act(async () =>
        node?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })),
      );

      expect(transformOf(node!)).toEqual({ x: start.x + 8, y: start.y });
    });

    it('jumps a full grid cell with Shift+arrow', async () => {
      const root = await mount();
      const node = root.querySelector<SVGElement>('[aria-label^="b:"]');
      const start = transformOf(node!);

      await act(async () =>
        node?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }),
        ),
      );

      expect(transformOf(node!)).toEqual({ x: start.x + COL_W, y: start.y });
    });

    it('still selects on Enter/Space after adding the arrow-key handling', async () => {
      const onSelect = vi.fn();
      const root = await mount({ onSelect });
      const node = root.querySelector<SVGElement>('[aria-label^="a:"]');

      await act(async () =>
        node?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true })),
      );

      expect(onSelect).toHaveBeenCalledWith('a');
    });
  });

  describe('reset layout', () => {
    it('starts disabled with nothing dragged', async () => {
      const root = await mount();
      const resetButton = root.querySelector<HTMLButtonElement>('button[title="Reset layout"]');
      expect(resetButton).not.toBeNull();
      expect(resetButton?.disabled).toBe(true);
    });

    it('enables once a node has been moved and restores its original position on click', async () => {
      const root = await mount();
      const node = root.querySelector<SVGElement>('[aria-label^="b:"]');
      const transformOf = (): { x: number; y: number } => {
        const match = /translate\(([-\d.]+),\s*([-\d.]+)\)/.exec(node!.getAttribute('transform') ?? '');
        return { x: Number(match?.[1]), y: Number(match?.[2]) };
      };
      const before = transformOf();

      await act(async () =>
        node?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })),
      );
      expect(transformOf()).toEqual({ x: before.x + 8, y: before.y });

      const resetButton = root.querySelector<HTMLButtonElement>('button[title="Reset layout"]');
      expect(resetButton?.disabled).toBe(false);

      await act(async () => resetButton?.dispatchEvent(new MouseEvent('click', { bubbles: true })));

      expect(transformOf()).toEqual(before);
      expect(root.querySelector<HTMLButtonElement>('button[title="Reset layout"]')?.disabled).toBe(
        true,
      );
    });
  });

  describe('link mode', () => {
    async function arm(root: HTMLDivElement): Promise<void> {
      const linkButton = root.querySelector<HTMLButtonElement>('button[title="Link two issues"]');
      await act(async () => linkButton?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    }

    function kindButton(root: HTMLDivElement, kind: string): HTMLButtonElement | undefined {
      const dialog = root.querySelector('[role="dialog"]');
      return Array.from(dialog?.querySelectorAll('button') ?? []).find(
        (button) => button.textContent === kind,
      );
    }

    it('toggles armed state via the Link toolbar button', async () => {
      const root = await mount();
      const linkButton = root.querySelector<HTMLButtonElement>('button[title="Link two issues"]');
      expect(linkButton?.getAttribute('aria-pressed')).toBe('false');

      await arm(root);

      const armedButton = root.querySelector<HTMLButtonElement>('button[title="Cancel linking issues"]');
      expect(armedButton?.getAttribute('aria-pressed')).toBe('true');
    });

    it('renders a ring highlight on the first node clicked as the link source', async () => {
      const root = await mount();
      await arm(root);

      const nodeA = root.querySelector<SVGElement>('[aria-label^="a:"]');
      await clickNode(nodeA);

      expect(nodeA?.getAttribute('aria-label')).toContain('(link source)');
      expect(nodeA?.querySelector('rect[stroke="var(--color-accent)"]')).not.toBeNull();
    });

    it('calls addDependency with the source, target, and chosen kind on a source-then-target click sequence', async () => {
      const root = await mount();
      await arm(root);

      const nodeA = root.querySelector<SVGElement>('[aria-label^="a:"]');
      const nodeB = root.querySelector<SVGElement>('[aria-label^="b:"]');
      await clickNode(nodeA);
      await clickNode(nodeB);

      const blocksButton = kindButton(root, 'Depends on (blocks)');
      expect(blocksButton).not.toBeUndefined();

      await act(async () => blocksButton?.dispatchEvent(new MouseEvent('click', { bubbles: true })));

      expect(rpc.addDependencyCalls).toEqual([{ id: 'a', dependsOn: 'b', type: 'blocks' }]);
    });

    it('disarms on Escape, clearing the source selection and closing an open popover', async () => {
      const root = await mount();
      await arm(root);

      const nodeA = root.querySelector<SVGElement>('[aria-label^="a:"]');
      const nodeB = root.querySelector<SVGElement>('[aria-label^="b:"]');
      await clickNode(nodeA);
      await clickNode(nodeB);
      expect(root.querySelector('[role="dialog"]')).not.toBeNull();

      await act(async () =>
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
      );

      expect(root.querySelector('[role="dialog"]')).toBeNull();
      expect(root.querySelector('[aria-label^="a:"]')?.getAttribute('aria-label')).not.toContain(
        '(link source)',
      );
      expect(root.querySelector('button[title="Link two issues"]')).not.toBeNull();
      expect(rpc.addDependencyCalls).toHaveLength(0);
    });

    it('does not select the bead in the detail pane while armed', async () => {
      const onSelect = vi.fn();
      const root = await mount({ onSelect });
      await arm(root);

      const nodeA = root.querySelector<SVGElement>('[aria-label^="a:"]');
      await clickNode(nodeA);

      expect(onSelect).not.toHaveBeenCalled();
    });

    it('renders a cycle-rejection RpcError as a toast, the same path every other mutating RPC uses', async () => {
      rpc.addDependencyResult = () => Promise.reject(new Error('would create a cycle'));
      const root = await mount();
      await arm(root);

      const nodeA = root.querySelector<SVGElement>('[aria-label^="a:"]');
      const nodeB = root.querySelector<SVGElement>('[aria-label^="b:"]');
      await clickNode(nodeA);
      await clickNode(nodeB);

      const blocksButton = kindButton(root, 'Depends on (blocks)');
      await act(async () => blocksButton?.dispatchEvent(new MouseEvent('click', { bubbles: true })));

      expect(toast.messages).toEqual([{ text: 'Error: would create a cycle', tone: 'error' }]);
      // The popover closes regardless of outcome, per the "always closes" contract.
      expect(root.querySelector('[role="dialog"]')).toBeNull();
    });
  });

  it('adds the other kinds of link on request, labelled in the direction of the arrow', async () => {
    const root = await mount({ beads: [
      bead({ id: 'new' }), bead({ id: 'old', dependencies: [{ depends_on_id: 'new', type: 'supersedes' }] }),
    ] });
    expect(root.textContent).toContain('there is 1 link of other kinds');
    const show = [...root.querySelectorAll('button')].find((button) => button.textContent === 'Show all links');
    await act(async () => show?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(root.querySelectorAll('svg [role="button"]')).toHaveLength(2);
    // Drawn from "new" to "old".
    expect([...root.querySelectorAll('text')].map((text) => text.textContent)).toContain('Supersedes');

    const toggle = root.querySelector('button[aria-pressed="true"]');
    expect(toggle?.textContent).toBe('All links +1');
    await act(async () => toggle?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(root.textContent).toContain('No dependencies to show');
  });

  const press = (root: HTMLElement, name: string) => act(async () => {
    const button = [...root.querySelectorAll('button')].find((candidate) => candidate.textContent === name);
    if (!button) throw new Error(`no button ${name}`);
    button.click();
  });
  const drawn = (root: HTMLElement) =>
    [...root.querySelectorAll('svg [role="button"]')].map((node) => node.getAttribute('aria-label')?.split(':')[0]);

  it('says the links are on closed issues, and offers them, instead of claiming there are none', async () => {
    const onShowClosed = vi.fn();
    const root = await mount({ beads: [linkedBeads[2]], allBeads: linkedBeads, hiddenClosed: 2, onShowClosed });
    expect(root.textContent).toContain('The links are on closed issues');
    expect(root.textContent).toContain('2 closed issues are hidden');
    await press(root, 'Show closed issues');
    expect(onShowClosed).toHaveBeenCalledOnce();
  });

  it('still says there are no links when the hidden issues have none either', async () => {
    const root = await mount({ beads: [], allBeads: [linkedBeads[2]], hiddenClosed: 1, onShowClosed: vi.fn() });
    expect(root.textContent).toContain('This board has no links yet');
  });

  it('narrows to one issue and its links, past the filters, with a way back', async () => {
    const onClearFocus = vi.fn();
    const all = [...linkedBeads, bead({ id: 'c', dependencies: [{ depends_on_id: 'b', type: 'blocks' }] })];
    const root = await mount({ beads: [], allBeads: all, focus: 'a', onClearFocus });
    expect(drawn(root)).toEqual(['a', 'b']);
    expect(root.textContent).toContain('Links of a');
    expect(root.textContent).toContain('1 linked issue, filters not applied');
    await press(root, 'Show the full graph');
    expect(onClearFocus).toHaveBeenCalledOnce();
  });

  it('says so when the issue in focus has no links', async () => {
    const root = await mount({ allBeads: linkedBeads, focus: 'lonely', onClearFocus: vi.fn() });
    expect(root.textContent).toContain('lonely has no links');
    expect([...root.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['Show the full graph']);
  });

  it('makes the added links stand out and leaves every other issue where it was', async () => {
    const beads = [...linkedBeads.slice(0, 2),
      bead({ id: 'x' }), bead({ id: 'y', dependencies: [{ depends_on_id: 'x', type: 'related' }] })];
    const root = await mount({ beads });
    const place = (id: string) => root.querySelector(`[aria-label^="${id}:"]`)?.getAttribute('transform');
    const before = [place('a'), place('b')];
    await press(root, 'All links +1');
    expect([place('a'), place('b')]).toEqual(before);
    expect(root.querySelector('[aria-label^="a:"]')?.getAttribute('opacity')).toBe('0.5');
    expect(root.querySelector('[aria-label^="x:"]')?.getAttribute('opacity')).toBeNull();
  });
});
