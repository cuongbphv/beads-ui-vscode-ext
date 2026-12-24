// @vitest-environment jsdom

/**
 * `FleetView`: wires `useFleet()` to `WorkerList`/the loading and empty
 * states, and (beads-ui-vscode-ext-37b) a selected worker/session through to
 * the `Transcript` detail pane. The subscribe/unsubscribe contract itself is
 * `use-fleet.test.tsx`'s subject, and `Transcript`'s own rendering is
 * `fleet-transcript-view.test.tsx`'s; this file only checks that mount/unmount
 * drives `useFleet`, that each snapshot shape renders the right view, and that
 * selecting a row actually mounts the transcript pane (`subscribeTranscript`)
 * and closing it tears the subscription back down.
 */
import { act, createElement, useCallback, useState, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FleetSnapshot, TranscriptBackfill } from '../shared/fleet';
import type { FleetStatusFilter } from '../shared/fleet-filter';
import { linkFleet } from '../shared/fleet-links';
import type { HostEvent } from '../shared/protocol';
import type { Bead } from '../shared/types';
import { installPointerCapture, installResizeObserver, pointerEvent, TestResizeObserver } from './support/dom-harness';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const rpc = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; params: unknown }>,
  listeners: new Set<(event: HostEvent) => void>(),
  subscribeImpl: undefined as (() => Promise<unknown>) | undefined,
}));

vi.mock('../webview/bridge/rpc', () => ({
  asRpcError: (error: unknown) => ({ kind: 'unknown', message: error instanceof Error ? error.message : String(error) }),
  call: (method: string, params: unknown) => {
    rpc.calls.push({ method, params });
    if (method === 'subscribeFleet' && rpc.subscribeImpl) return rpc.subscribeImpl();
    if (method === 'subscribeTranscript') {
      const backfill: TranscriptBackfill = {
        target: (params as { targetId: string }).targetId as TranscriptBackfill['target'],
        events: [],
        offset: 0,
        truncated: false,
        totalBytes: 0,
      };
      return Promise.resolve(backfill);
    }
    return Promise.resolve({ ok: true });
  },
  onHostEvent: (listener: (event: HostEvent) => void) => {
    rpc.listeners.add(listener);
    return () => rpc.listeners.delete(listener);
  },
}));

const { FleetView, INITIAL_FLEET_NAV } = await import('../webview/views/FleetView');
const { useFleet } = await import('../webview/hooks/use-fleet');

/** `FleetView` with the state `App` holds for it: the subscription and where the reader is. */
function Harness(props: Omit<ComponentProps<typeof FleetView>, 'fleet' | 'links' | 'nav' | 'onNavChange' | 'renderIssue'>) {
  const fleet = useFleet();
  const [nav, setNav] = useState(INITIAL_FLEET_NAV);
  const onNavChange = useCallback((change: Partial<typeof nav>) => setNav((current) => ({ ...current, ...change })), []);
  return createElement(FleetView, {
    ...props, fleet, nav, onNavChange, links: linkFleet(fleet.snapshot, props.beadsById),
    renderIssue: (id, onClose) => createElement('button', { type: 'button', 'data-issue': id, onClick: onClose }, id),
  });
}

function fire(fleet: FleetSnapshot): void {
  for (const listener of [...rpc.listeners]) listener({ kind: 'event', name: 'fleetChanged', fleet });
}

function fireError(message: string | null): void {
  for (const listener of [...rpc.listeners]) listener({ kind: 'event', name: 'fleetError', message });
}

function snapshot(overrides: Partial<FleetSnapshot> = {}): FleetSnapshot {
  return {
    orchestrators: [],
    workers: [],
    worktrees: [],
    orphanWorktrees: [],
    generatedAt: new Date().toISOString(),
    ...overrides,
  };
}

let mounted: Root | undefined;
let container: HTMLElement | undefined;

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  installResizeObserver();
  installPointerCapture();
});

beforeEach(() => {
  rpc.calls.length = 0;
  rpc.subscribeImpl = undefined;
});

afterEach(async () => {
  if (mounted) {
    await act(async () => mounted?.unmount());
    mounted = undefined;
  }
  container?.remove();
  container = undefined;
  rpc.calls.length = 0;
  rpc.listeners.clear();
});

async function mount(
  options: {
    statusFilter?: FleetStatusFilter;
    onStatusFilterChange?: (filter: FleetStatusFilter) => void;
    detailWidth?: number;
    onDetailWidthChange?: (px: number) => void;
    beadsById?: ReadonlyMap<string, Bead>;
  } = {},
): Promise<HTMLElement> {
  container = document.createElement('div');
  document.body.append(container);
  mounted = createRoot(container);
  await act(async () =>
    mounted?.render(
      createElement(Harness, {
        detailWidth: options.detailWidth ?? 384,
        onDetailWidthChange: options.onDetailWidthChange ?? (() => {}),
        statusFilter: options.statusFilter ?? 'all',
        onStatusFilterChange: options.onStatusFilterChange ?? (() => {}),
        beadsById: options.beadsById ?? new Map(),
      }),
    ),
  );
  return container;
}

describe('FleetView', () => {
  it('subscribes to Fleet on mount and unsubscribes on unmount', async () => {
    await mount();
    expect(rpc.calls).toEqual([{ method: 'subscribeFleet', params: undefined }]);

    await act(async () => mounted?.unmount());
    mounted = undefined;

    expect(rpc.calls).toEqual([
      { method: 'subscribeFleet', params: undefined },
      { method: 'unsubscribeFleet', params: undefined },
    ]);
  });

  it('renders the no-data empty state before any fleetChanged has arrived', async () => {
    const el = await mount();
    expect(el.textContent).toContain('No fleet data yet');
  });

  it('renders WorkerList content once a snapshot arrives', async () => {
    const el = await mount();

    await act(async () =>
      fire(
        snapshot({
          orchestrators: [{ sessionId: 'session-1', workerIds: [], lastActivityAt: null }],
        }),
      ),
    );

    expect(el.textContent).toContain('session-1'.slice(0, 8));
    expect(el.textContent).not.toContain('No fleet data yet');
  });

  it('shows subscribe errors with Retry, then keeps the last snapshot timestamp visible', async () => {
    rpc.subscribeImpl = async () => { throw new Error('Host unavailable'); };
    const el = await mount();
    expect(el.getAttribute('aria-busy')).not.toBe('true');
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Host unavailable');
    expect(el.textContent).not.toContain('No fleet data yet');

    rpc.subscribeImpl = async () => ({ ok: true });
    const retry = el.querySelector('button') as HTMLButtonElement;
    await act(async () => retry.click());
    expect(rpc.calls.filter((call) => call.method === 'subscribeFleet')).toHaveLength(2);

    const generatedAt = '2026-10-03T01:00:00.000Z';
    await act(async () => fire(snapshot({ generatedAt })));
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(el.querySelector('[title="2026-10-03T01:00:00.000Z"]')?.textContent).toContain('Last Fleet snapshot');
  });

  it('replaces the misleading no-data state when a background discovery scan fails', async () => {
    const el = await mount();
    await act(async () => fireError('git status unavailable'));
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('git status unavailable');
    expect(el.textContent).not.toContain('No fleet data yet');
    await act(async () => fire(snapshot()));
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  it('renders the degraded hint when discovery reports no-claude-dir', async () => {
    const el = await mount();

    await act(async () => fire(snapshot({ degraded: { reason: 'no-claude-dir' }, providerDegraded: { claude: 'no-claude-dir', codex: 'no-codex-dir' } })));

    expect(el.textContent).toContain('No agent session data');
  });
});

describe('FleetView transcript pane (beads-ui-vscode-ext-37b)', () => {
  it('opens a provider-labelled Codex worker transcript', async () => {
    const el = await mount();
    await act(async () => fire(snapshot({
      orchestrators: [{ provider: 'codex', sessionId: 'codex-parent', workerIds: ['codex-child'], lastActivityAt: null }],
      workers: [{ provider: 'codex', agentId: 'codex-child', sessionId: 'codex-parent', beadId: null, worktreePath: null, briefSummary: '', lastActivityAt: null, status: 'running' }],
    })));
    const row = el.querySelector('li button[aria-label*="transcript"]') as HTMLElement;
    await act(async () => row.click());
    expect(rpc.calls).toContainEqual({ method: 'subscribeTranscript', params: { targetId: 'agent:codex-child' } });
    expect(el.querySelector('aside')?.getAttribute('aria-label')).toContain('Codex worker codex-child');
  });

  it('mounts the transcript pane and calls subscribeTranscript when a worker row is selected', async () => {
    const el = await mount();
    await act(async () =>
      fire(
        snapshot({
          orchestrators: [{ sessionId: 'session-1', workerIds: ['agent-a'], lastActivityAt: null }],
          workers: [
            {
              agentId: 'agent-a',
              sessionId: 'session-1',
              beadId: null,
              worktreePath: null,
              briefSummary: '',
              lastActivityAt: null,
              status: 'unknown',
            },
          ],
        }),
      ),
    );

    const row = el.querySelector('li button[aria-label*="transcript"]') as HTMLElement;
    await act(async () => row.dispatchEvent(new MouseEvent('click', { bubbles: true })));

    expect(rpc.calls).toContainEqual({ method: 'subscribeTranscript', params: { targetId: 'agent:agent-a' } });
    expect(el.querySelector('aside[aria-label^="Transcript for"]')).not.toBeNull();
  });

  it('unsubscribes the transcript and closes the pane when its close button is clicked', async () => {
    const el = await mount();
    await act(async () =>
      fire(
        snapshot({
          orchestrators: [{ sessionId: 'session-1', workerIds: ['agent-a'], lastActivityAt: null }],
          workers: [
            {
              agentId: 'agent-a',
              sessionId: 'session-1',
              beadId: null,
              worktreePath: null,
              briefSummary: '',
              lastActivityAt: null,
              status: 'unknown',
            },
          ],
        }),
      ),
    );

    const row = el.querySelector('li button[aria-label*="transcript"]') as HTMLElement;
    await act(async () => row.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(el.querySelector('aside[aria-label^="Transcript for"]')).not.toBeNull();

    const closeButton = el.querySelector('button[aria-label="Close transcript"]') as HTMLElement;
    await act(async () => closeButton.click());

    expect(el.querySelector('aside[aria-label^="Transcript for"]')).toBeNull();
    expect(rpc.calls).toContainEqual({
      method: 'unsubscribeTranscript',
      params: { targetId: 'agent:agent-a' },
    });
  });

  it('puts the worker list and transcript pane in the same flex-row container, not stacked (beads-ui-vscode-ext-w9a.8)', async () => {
    const el = await mount();
    await act(async () =>
      fire(
        snapshot({
          orchestrators: [{ sessionId: 'session-1', workerIds: ['agent-a'], lastActivityAt: null }],
          workers: [
            {
              agentId: 'agent-a',
              sessionId: 'session-1',
              beadId: null,
              worktreePath: null,
              briefSummary: '',
              lastActivityAt: null,
              status: 'unknown',
            },
          ],
        }),
      ),
    );

    const row = el.querySelector('li button[aria-label*="transcript"]') as HTMLElement;
    await act(async () => row.dispatchEvent(new MouseEvent('click', { bubbles: true })));

    const aside = el.querySelector('aside[aria-label^="Transcript for"]') as HTMLElement;
    // The nearest `flex` ancestor shared by the aside and the worker row must
    // be a row container (no `flex-col`) so the transcript pane sits beside
    // the list at `@3xl`+ instead of stacking underneath it.
    const rowContainer = aside.closest('div.flex') as HTMLElement;
    expect(rowContainer).not.toBeNull();
    expect(rowContainer.className).not.toMatch(/flex-col/);
    expect(rowContainer.contains(row)).toBe(true);
  });

  it('resizes the transcript pane when its splitter is dragged, once the container has been measured', async () => {
    const onDetailWidthChange = vi.fn();
    const el = await mount({ detailWidth: 384, onDetailWidthChange });
    await act(async () =>
      fire(
        snapshot({
          orchestrators: [{ sessionId: 'session-1', workerIds: ['agent-a'], lastActivityAt: null }],
          workers: [
            {
              agentId: 'agent-a',
              sessionId: 'session-1',
              beadId: null,
              worktreePath: null,
              briefSummary: '',
              lastActivityAt: null,
              status: 'unknown',
            },
          ],
        }),
      ),
    );

    const row = el.querySelector('li button[aria-label*="transcript"]') as HTMLElement;
    await act(async () => row.dispatchEvent(new MouseEvent('click', { bubbles: true })));

    // Real layout, not jsdom's default 0×0: without this the detail range
    // collapses to [320, 320] and no drag could ever move the pane, which
    // would look identical to a broken splitter without this test telling
    // the two apart.
    const observation = TestResizeObserver.observationOf((target) => target.classList.contains('@container'));
    expect(observation).toBeDefined();
    await act(async () => observation?.observer.emit(observation.target, 1200));

    const handle = el.querySelector('[role="separator"]') as HTMLElement;
    expect(handle).not.toBeNull();

    // The pane is right of the handle (`sign={-1}`): dragging the handle
    // left (negative deltaX) widens it.
    await act(async () => handle.dispatchEvent(pointerEvent('pointerdown', { clientX: 500 })));
    await act(async () => handle.dispatchEvent(pointerEvent('pointermove', { clientX: 450 })));

    expect(onDetailWidthChange).toHaveBeenCalledWith(434);
  });
});

describe('FleetView status filter (beads-ui-vscode-ext-w9a.6)', () => {
  it('narrows the visible workers and reports the choice to onStatusFilterChange', async () => {
    const onStatusFilterChange = vi.fn();
    const el = await mount({ statusFilter: 'all', onStatusFilterChange });

    await act(async () =>
      fire(
        snapshot({
          orchestrators: [{ sessionId: 'session-1', workerIds: ['agent-a', 'agent-b'], lastActivityAt: null }],
          workers: [
            {
              agentId: 'agent-running',
              sessionId: 'session-1',
              beadId: null,
              worktreePath: null,
              briefSummary: '',
              lastActivityAt: null,
              status: 'running',
            },
            {
              agentId: 'agent-idle',
              sessionId: 'session-1',
              beadId: null,
              worktreePath: null,
              briefSummary: '',
              lastActivityAt: null,
              status: 'idle',
            },
          ],
        }),
      ),
    );

    expect(el.querySelectorAll('li button[aria-label*="transcript"]')).toHaveLength(2);
    expect(el.textContent).toContain('Recent activity');
    expect(el.textContent).toContain('No recent activity');
    expect(el.textContent).not.toContain('Running');
    expect(el.textContent).not.toContain('Idle');

    const select = el.querySelector('select[aria-label="Activity"]') as HTMLSelectElement;
    expect(select).not.toBeNull();
    await act(async () => {
      select.value = 'running';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(onStatusFilterChange).toHaveBeenCalledWith('running');
  });

  it('actually narrows the rendered list when statusFilter="running" is passed in', async () => {
    const el = await mount({ statusFilter: 'running' });

    await act(async () =>
      fire(
        snapshot({
          orchestrators: [{ sessionId: 'session-1', workerIds: ['agent-a', 'agent-b'], lastActivityAt: null }],
          workers: [
            {
              agentId: 'agent-running',
              sessionId: 'session-1',
              beadId: null,
              worktreePath: null,
              briefSummary: '',
              lastActivityAt: null,
              status: 'running',
            },
            {
              agentId: 'agent-idle',
              sessionId: 'session-1',
              beadId: null,
              worktreePath: null,
              briefSummary: '',
              lastActivityAt: null,
              status: 'idle',
            },
          ],
        }),
      ),
    );

    const rows = Array.from(el.querySelectorAll('li button[aria-label*="transcript"]'));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.getAttribute('aria-label')).toContain('agent-running');
  });
});
