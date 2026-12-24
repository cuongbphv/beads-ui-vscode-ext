import { describe, expect, it } from 'vitest';

import type { FleetMessage, FleetSnapshot, FleetWorker } from '../shared/fleet';
import { activeAgentCounts, linkFleet } from '../shared/fleet-links';
import { isAboutIssue, unansweredIds } from '../shared/fleet-messages';
import type { Bead } from '../shared/types';

const bead = (id: string): Bead => ({ id, title: id, status: 'open', priority: 2, issue_type: 'task' });
const beads = new Map(['shop-12', 'shop-12.1', 'site-7'].map((id) => [id, bead(id)]));
const worker = (agentId: string, extra: Partial<FleetWorker> = {}): FleetWorker => ({
  agentId, sessionId: 's', beadId: null, worktreePath: null, briefSummary: '', lastActivityAt: null, status: 'idle', ...extra,
});
const fleet = (extra: Partial<FleetSnapshot>): FleetSnapshot => ({
  orchestrators: [], workers: [], worktrees: [], orphanWorktrees: [], generatedAt: '', ...extra,
});

describe('linkFleet', () => {
  it('links both ways, lets a command outrank the brief, and puts active agents first', () => {
    const links = linkFleet(fleet({
      workers: [
        worker('old', { beadId: 'shop-12', lastActivityAt: '2026-12-20T10:00:00Z' }),
        worker('new', { beadId: 'shop-12', status: 'running', issues: [{ id: 'shop-12', action: 'claimed', at: 't' }] }),
      ],
      orchestrators: [{ sessionId: 's', workerIds: ['old', 'new'], lastActivityAt: null, issues: [{ id: 'shop-12', action: 'closed', at: 't' }] }],
    }), beads);
    expect(links.agentsByIssue.get('shop-12')?.map(({ target, action, active }) => [target, action, active])).toEqual([
      ['agent:new', 'claimed', true], ['agent:old', 'assigned', false], ['session:s', 'closed', false],
    ]);
    expect(links.issuesByTarget.get('agent:new')).toEqual([{ bead: beads.get('shop-12'), action: 'claimed' }]);
  });

  it('resolves a short id only when one issue fits', () => {
    const both = new Map([...beads, ['app-7', bead('app-7')]]);
    const snapshot = fleet({ workers: [worker('a', { beadId: '7' })] });
    expect(linkFleet(snapshot, beads).agentsByIssue.has('site-7')).toBe(true);
    expect(linkFleet(snapshot, both).agentsByIssue.size).toBe(0);
  });

  it('counts active agents only, and not one that already closed the issue', () => {
    const links = linkFleet(fleet({ workers: [
      worker('a', { beadId: 'shop-12', status: 'running' }),
      worker('b', { beadId: 'shop-12' }),
      worker('c', { status: 'running', issues: [{ id: 'site-7', action: 'closed', at: null }] }),
    ] }), beads);
    expect([...activeAgentCounts(links)]).toEqual([['shop-12', 1]]);
  });
});

describe('messages', () => {
  const message = (id: string, from: string, to: string | null, extra: Partial<FleetMessage> = {}): FleetMessage => ({
    id, kind: 'message', at: null, from: from as FleetMessage['from'], to: to as FleetMessage['to'], toName: '', text: '', truncated: false, ...extra,
  });

  it('marks the last message between two agents, unless a result closed the exchange', () => {
    expect([...unansweredIds([
      message('1', 'session:s', 'agent:a', { kind: 'assignment' }),
      message('2', 'agent:a', 'session:s'),
      message('3', 'session:s', 'agent:b'),
      message('4', 'agent:b', 'session:s', { kind: 'result' }),
      message('5', 'session:s', null),
    ])]).toEqual(['2']);
  });

  it('ties a message to an issue by its worker, or by the full id in the text', () => {
    const links = linkFleet(fleet({ workers: [worker('a', { beadId: 'shop-12' })] }), beads);
    expect(isAboutIssue(message('1', 'session:s', 'agent:a'), 'shop-12', links)).toBe(true);
    const named = (text: string) => isAboutIssue(message('2', 'session:s', 'agent:z', { text }), 'shop-12', links);
    expect(named('Look at shop-12.')).toBe(true);
    expect(named('Look at shop-12.1')).toBe(false);
    expect(named('Look at shop-123')).toBe(false);
  });
});
