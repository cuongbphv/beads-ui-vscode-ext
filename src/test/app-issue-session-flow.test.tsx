// @vitest-environment jsdom

/**
 * Going between an issue and the agents on it, through the whole `App`: from
 * the issue to a transcript and back without losing a draft, on to the Fleet
 * tab, and from a Fleet row to the issue.
 */
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FleetSnapshot } from '../shared/fleet';
import type { Bead, DashboardSnapshot } from '../shared/types';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const bridge = vi.hoisted(() => ({
  calls: new Array<{ method: string; params: unknown }>(),
  listeners: new Set<(event: unknown) => void>(),
}));

vi.mock('../webview/bridge/rpc', () => ({
  restore: () => undefined,
  persist: () => {},
  signalReady: () => {},
  onHostEvent: (listener: (event: unknown) => void) => {
    bridge.listeners.add(listener);
    return () => bridge.listeners.delete(listener);
  },
  call: (method: string, params: { targetId?: string }) => {
    bridge.calls.push({ method, params });
    if (method === 'showBead') return Promise.resolve({ bead: null, comments: [] });
    if (method === 'subscribeTranscript') {
      return Promise.resolve({ target: params.targetId, events: [], offset: 0, truncated: false, totalBytes: 0 });
    }
    if (method === 'listHandoffs') {
      return Promise.resolve([{ file: 'HANDOFF_shop-1.md', title: 'Basket so far', epics: ['shop-1'], seq: 1, next: 'Run the tests' }]);
    }
    if (method === 'getSyncStatus') return Promise.resolve({ mode: 'embedded', server_running: false });
    return Promise.resolve({ ok: true });
  },
  asRpcError: (error: unknown) => ({ kind: 'unknown', message: String(error) }),
}));

import { App } from '../webview/App';
import { installResizeObserver } from './support/dom-harness';

const bead = (id: string, title: string): Bead => ({ id, title, status: 'open', priority: 1, issue_type: 'task' });
const issues: DashboardSnapshot = {
  context: { bd_version: 'test', beads_dir: '.beads', repo_root: '/repo' },
  vocabulary: { statuses: [{ name: 'open', category: 'active' }], types: [] },
  stats: {
    total_issues: 2, open_issues: 2, in_progress_issues: 0, blocked_issues: 0,
    closed_issues: 0, deferred_issues: 0, pinned_issues: 0, ready_issues: 0,
  },
  beads: [bead('shop-1', 'Basket totals'), bead('shop-2', 'Coupons')],
  readyIds: [], blockedIds: [], gates: [], truncated: false, fetchedAt: '2026-12-20T00:00:00.000Z',
} as DashboardSnapshot;
const fleet: FleetSnapshot = {
  orchestrators: [{ sessionId: 'lead', workerIds: ['w1'], lastActivityAt: null }],
  workers: [{
    agentId: 'w1', sessionId: 'lead', beadId: 'shop-1', worktreePath: null, briefSummary: 'Fix totals',
    lastActivityAt: null, status: 'running', issues: [{ id: 'shop-2', action: 'updated', at: null }],
  }],
  worktrees: [], orphanWorktrees: [], generatedAt: '2026-12-20T00:00:00.000Z',
  messages: [
    { id: 'm1', kind: 'assignment', at: null, from: 'session:lead', to: 'agent:w1', toName: 'w1', text: 'Take the basket', truncated: false },
    { id: 'm2', kind: 'message', at: null, from: 'session:lead', to: null, toName: 'other', text: 'Unrelated', truncated: false },
  ],
};

let root: ReturnType<typeof createRoot>;
let el: HTMLElement;
const emit = (event: object) => act(async () => { for (const listener of [...bridge.listeners]) listener({ kind: 'event', ...event }); });
const button = (name: string | RegExp): HTMLButtonElement => {
  const found = [...el.querySelectorAll('button')].find((candidate) => {
    const text = candidate.getAttribute('aria-label') ?? candidate.textContent ?? '';
    return typeof name === 'string' ? text === name : name.test(text);
  });
  if (!found) throw new Error(`no button ${name}`);
  return found;
};
const click = (name: string | RegExp) => act(async () => { button(name).focus(); button(name).click(); });
const details = (id: string) => el.querySelector(`aside[aria-label="Details for ${id}"]`);
const transcript = () => el.querySelector('aside[aria-label^="Transcript for"]');

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(async () => {
  installResizeObserver();
  bridge.calls.length = 0;
  bridge.listeners.clear();
  el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
  await act(async () => root.render(createElement(App)));
  await emit({ name: 'issuesChanged', snapshot: issues });
  await click('Board');
  await emit({ name: 'fleetChanged', fleet });
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

describe('issue and agent navigation', () => {
  it('marks a card that has an agent working on it', () => {
    const card = el.querySelector('[aria-label="shop-1: Basket totals"]');
    expect(card?.textContent).toContain('working');
  });

  it('opens a transcript over the issue and comes back to the same draft', async () => {
    await emit({ name: 'focusBead', id: 'shop-1' });
    const draft = el.querySelector<HTMLTextAreaElement>('#comment-draft')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(draft, 'half a thought');
      draft.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await click(/^Claude Code worker w1/);
    expect(transcript()?.getAttribute('aria-label')).toBe('Transcript for Claude Code worker w1');
    expect(details('shop-1')?.closest('[inert]')).not.toBeNull();
    expect(document.activeElement).toBe(button(/^Back to shop-1/));

    // Escape goes back one step, not out of the issue.
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(transcript()).toBeNull();
    expect(el.querySelector<HTMLTextAreaElement>('#comment-draft')?.value).toBe('half a thought');
    expect(document.activeElement).toBe(button(/^Claude Code worker w1/));

    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(details('shop-1')).toBeNull();
  });

  it('goes from the transcript to the other issue the agent worked on, or to Fleet', async () => {
    await emit({ name: 'focusBead', id: 'shop-1' });
    await click(/^Claude Code worker w1/);
    await click('Open issue shop-2: Coupons');
    expect(details('shop-2')).not.toBeNull();
    expect(transcript()).toBeNull();

    await click(/^Claude Code worker w1/);
    await click('Show in Fleet');
    expect(button('Fleet').getAttribute('aria-selected')).toBe('true');
    expect(transcript()).not.toBeNull();
  });

  it('opens an issue from a Fleet row, and from a transcript with a way back', async () => {
    await click('Fleet');
    await click('Open issue shop-1: Basket totals');
    expect(details('shop-1')).not.toBeNull();
    expect(transcript()).toBeNull();

    // From the issue to its agent, then to the issue again: each is one click.
    await click(/^Claude Code worker w1, /);
    expect(transcript()).not.toBeNull();
    expect(details('shop-1')).toBeNull();
    const chips = [...transcript()!.querySelectorAll('button')].filter((chip) => chip.getAttribute('aria-label')?.startsWith('Open issue shop-1'));
    await act(async () => chips[0].click());
    expect(details('shop-1')).not.toBeNull();
    await click(/Back to transcript/);
    expect(details('shop-1')).toBeNull();
    expect(transcript()).not.toBeNull();
  });

  it('shows the messages about the issue, and opens a handoff', async () => {
    await emit({ name: 'focusBead', id: 'shop-1' });
    expect(el.querySelector('[aria-label="Session handoffs"]')?.textContent).toContain('Next: Run the tests');
    await click(/Basket so far/);
    expect(bridge.calls).toContainEqual({ method: 'openHandoff', params: { file: 'HANDOFF_shop-1.md' } });

    await click('1 message about this issue');
    expect(el.textContent).toContain('Take the basket');
    expect(el.textContent).not.toContain('Unrelated');
    expect(el.textContent).toContain('1 of 2, newest first');
    expect([...el.querySelectorAll('ol li span')].some((badge) => badge.textContent === 'No reply yet')).toBe(true);
  });

  it('watches agents only where they are shown, and measures worktrees only for Fleet', async () => {
    const fleetCalls = () => bridge.calls.filter((call) => /Fleet$/.test(call.method));
    expect(fleetCalls().at(-1)).toEqual({ method: 'subscribeFleet', params: { worktrees: false } });
    await click('Fleet');
    expect(fleetCalls().at(-1)).toEqual({ method: 'subscribeFleet', params: undefined });
    await click('Roadmap');
    expect(fleetCalls().at(-1)?.method).toBe('unsubscribeFleet');
  });

  it('puts an agent command in a terminal from the issue, and says what to do next', async () => {
    await emit({ name: 'focusBead', id: 'shop-2' });
    await click('Codex');
    expect(bridge.calls).toContainEqual({ method: 'startAgent', params: { id: 'shop-2', agent: 'codex' } });
    expect(el.textContent).toContain('Press Enter there to start');
  });

  it('offers no agent for a closed issue', async () => {
    await emit({ name: 'issuesChanged', snapshot: {
      ...issues,
      vocabulary: { statuses: [{ name: 'shipped', category: 'done' }], types: [] },
      beads: [{ ...issues.beads[1], status: 'shipped' }],
    } });
    await emit({ name: 'focusBead', id: 'shop-2' });
    expect(details('shop-2')).not.toBeNull();
    expect(el.querySelector('[aria-label="Work on this with"]')).toBeNull();
  });

  it('goes from an issue to its links in the graph, and back to the full graph', async () => {
    const linked = [issues.beads[0], { ...issues.beads[1], dependencies: [{ depends_on_id: 'shop-1', type: 'related' }] },
      bead('shop-3', 'Epic'), { ...bead('shop-4', 'Child'), dependencies: [{ depends_on_id: 'shop-3', type: 'blocks' }] }];
    await emit({ name: 'issuesChanged', snapshot: { ...issues, beads: linked } });
    await emit({ name: 'focusBead', id: 'shop-1' });
    await click('View in Graph');
    expect(button('Roadmap').getAttribute('aria-selected')).toBe('true');
    const nodes = () => [...el.querySelectorAll('svg [role="button"]')].map((node) => node.getAttribute('aria-label')?.slice(0, 6));
    expect(nodes().sort()).toEqual(['shop-1', 'shop-2']);
    await click('Show the full graph');
    expect(nodes().sort()).toEqual(['shop-3', 'shop-4']);
  });

  it('leads from an empty Fleet to the issues an agent can be started on', async () => {
    await emit({ name: 'fleetChanged', fleet: { ...fleet, orchestrators: [], workers: [], messages: [] } });
    await click('Fleet');
    await click('Choose an issue');
    expect(button('Board').getAttribute('aria-selected')).toBe('true');
  });
});
