/**
 * Router coverage for the two new comment/notes RPC methods.
 *
 * `router.ts` imports the real `vscode` module for `copyText` only, which does
 * not exist outside an editor host — this file stubs just that one entry
 * point (see the `store-watcher.test.ts` precedent) so `handleRequest` can be
 * exercised directly with a fake `BeadsStore`.
 */
import { describe, expect, it, vi } from 'vitest';

import type { RouterHost } from '../extension/panel/router';
import type { BeadsStore } from '../extension/store';
import type { TranscriptBackfill } from '../shared/fleet';
import type { CreateBeadParams, RpcRequest, TextField } from '../shared/protocol';

vi.mock('vscode', () => ({
  env: { clipboard: { writeText: vi.fn() } },
}));

const { handleRequest } = await import('../extension/panel/router');

/** Records every call so a test can assert on the argv-shaped params. */
class FakeMutations {
  readonly calls: Array<{ method: string; args: unknown[] }> = [];

  async setStatus(id: string, status: string, observedStatus: string): Promise<void> {
    this.calls.push({ method: 'setStatus', args: [id, status, observedStatus] });
  }

  async setAssignee(id: string, assignee: string, observedAssignee: string): Promise<void> {
    this.calls.push({ method: 'setAssignee', args: [id, assignee, observedAssignee] });
  }

  async claim(id: string): Promise<void> {
    this.calls.push({ method: 'claim', args: [id] });
  }

  async comment(id: string, text: string): Promise<void> {
    this.calls.push({ method: 'comment', args: [id, text] });
  }

  async appendNotes(id: string, text: string): Promise<void> {
    this.calls.push({ method: 'appendNotes', args: [id, text] });
  }

  async create(input: CreateBeadParams): Promise<{ id: string }> {
    this.calls.push({ method: 'create', args: [input] });
    return { id: 'bd-new-1' };
  }

  async updateText(id: string, field: TextField, text: string, observedText?: string): Promise<void> {
    const guard = observedText === undefined ? [] : [observedText];
    this.calls.push({ method: 'updateText', args: [id, field, text, ...guard] });
  }

  async addDependency(id: string, dependsOn: string, type: string): Promise<void> {
    this.calls.push({ method: 'addDependency', args: [id, dependsOn, type] });
  }

  async removeDependency(id: string, dependsOn: string): Promise<void> {
    this.calls.push({ method: 'removeDependency', args: [id, dependsOn] });
  }

  async addLabel(id: string, label: string): Promise<void> {
    this.calls.push({ method: 'addLabel', args: [id, label] });
  }

  async removeLabel(id: string, label: string): Promise<void> {
    this.calls.push({ method: 'removeLabel', args: [id, label] });
  }

  async defer(id: string, until?: string, reason?: string): Promise<void> {
    this.calls.push({ method: 'defer', args: [id, until, reason] });
  }

  async undefer(id: string): Promise<void> {
    this.calls.push({ method: 'undefer', args: [id] });
  }

  async reopen(id: string, reason?: string): Promise<void> {
    this.calls.push({ method: 'reopen', args: [id, reason] });
  }

  async resolveGate(id: string, reason?: string): Promise<void> {
    this.calls.push({ method: 'resolveGate', args: [id, reason] });
  }
}

/** Records every call so a test can assert on the argv-shaped params. */
class FakeQueries {
  readonly calls: Array<{ method: string; args: unknown[] }> = [];
  historyResult: unknown = [];
  molSnapshotResult: unknown = {
    molecules: [],
    wisps: [],
    gates: [],
    fetchedAt: '2026-08-24T00:00:00Z',
    degraded: false,
  };
  doltStatusResult: unknown = { mode: 'embedded', server_running: false };
  healthReportResult: unknown = {
    stale: { ok: true, items: [] },
    orphans: { ok: true, items: [] },
    lint: { ok: true, items: [] },
    cycles: { ok: true, items: [] },
    staleDays: 30,
    fetchedAt: '2026-08-25T00:00:00Z',
  };

  async history(id: string, limit?: number): Promise<unknown> {
    this.calls.push({ method: 'history', args: [id, limit] });
    return this.historyResult;
  }

  async molSnapshot(): Promise<unknown> {
    this.calls.push({ method: 'molSnapshot', args: [] });
    return this.molSnapshotResult;
  }

  showMoleculeResult: unknown = {
    root: { id: 'mol-1', title: 'fixdemo', status: 'open', priority: 2, issue_type: 'molecule' },
    steps: [],
    parallelAvailable: false,
    progress: null,
  };

  async showMolecule(id: string): Promise<unknown> {
    this.calls.push({ method: 'showMolecule', args: [id] });
    return this.showMoleculeResult;
  }

  async doltStatus(): Promise<unknown> {
    this.calls.push({ method: 'doltStatus', args: [] });
    return this.doltStatusResult;
  }

  async healthReport(staleDays?: number): Promise<unknown> {
    this.calls.push({ method: 'healthReport', args: [staleDays] });
    return this.healthReportResult;
  }

  searchResult: unknown = [];

  async search(text: string, limit?: number): Promise<unknown> {
    this.calls.push({ method: 'search', args: [text, limit] });
    return this.searchResult;
  }
}

function makeStore(
  mutations: FakeMutations,
  queries: FakeQueries = new FakeQueries(),
  overrides: Partial<BeadsStore> = {},
): BeadsStore {
  return { mutations, queries, current: { loading: false }, ...overrides } as unknown as BeadsStore;
}

function makeHost(overrides: Partial<RouterHost> = {}): RouterHost {
  return {
    revealBead: vi.fn(), bdUpdateStatus: vi.fn(), updateBd: vi.fn(), listHandoffs: vi.fn(async () => []), openHandoff: vi.fn(async () => {}), startAgent: vi.fn(),
    fleetSubscribe: vi.fn(),
    fleetUnsubscribe: vi.fn(),
    transcriptSubscribe: vi.fn(async () => ({
      target: 'agent:worker-1',
      events: [],
      offset: 0,
      truncated: false,
      totalBytes: 0,
    })) as RouterHost['transcriptSubscribe'],
    transcriptPage: vi.fn(async () => ({ events: [], beforeOffset: 0, hasOlder: false })),
    transcriptBlock: vi.fn(async () => ({ type: 'text' as const, text: 'full', truncated: false })),
    transcriptUnsubscribe: vi.fn(),
    ...overrides,
  };
}

const host = makeHost();

function request(method: string, params: Record<string, unknown>): RpcRequest {
  return { kind: 'request', id: 1, method, params } as unknown as RpcRequest;
}

describe('router guarded edits', () => {
  it('passes the observed status and permits an observed unassigned assignee', async () => {
    const mutations = new FakeMutations();
    const store = makeStore(mutations);
    expect((await handleRequest(store, host, request('setStatus', {
      id: 'bd-1', status: 'review', observedStatus: 'open',
    }))).ok).toBe(true);
    expect((await handleRequest(store, host, request('setAssignee', {
      id: 'bd-1', assignee: 'ana', observedAssignee: '',
    }))).ok).toBe(true);
    expect(mutations.calls).toEqual([
      { method: 'setStatus', args: ['bd-1', 'review', 'open'] },
      { method: 'setAssignee', args: ['bd-1', 'ana', ''] },
    ]);
  });

  it('rejects edits without an observed value before any mutation call', async () => {
    const mutations = new FakeMutations();
    const store = makeStore(mutations);
    const status = await handleRequest(store, host, request('setStatus', { id: 'bd-1', status: 'review' }));
    const assignee = await handleRequest(store, host, request('setAssignee', { id: 'bd-1', assignee: 'ana' }));
    expect(status.ok).toBe(false);
    expect(assignee.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });
});

describe('router claimBead', () => {
  it('routes a valid issue ID to Beads atomic claim', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(makeStore(mutations), host, request('claimBead', { id: 'bd-1' }));
    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: { ok: true } });
    expect(mutations.calls).toEqual([{ method: 'claim', args: ['bd-1'] }]);
  });

  it('rejects an empty ID before a claim mutation', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(makeStore(mutations), host, request('claimBead', { id: '' }));
    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });
});

describe('router addComment', () => {
  it('calls mutations.comment with the trimmed-by-bd text and returns ok', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('addComment', { id: 'bd-1', text: 'looks good' }),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: { ok: true } });
    expect(mutations.calls).toEqual([{ method: 'comment', args: ['bd-1', 'looks good'] }]);
  });

  it('rejects an empty text before it ever reaches the mutation', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('addComment', { id: 'bd-1', text: '' }),
    );

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });

  it('rejects a whitespace-only text', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('addComment', { id: 'bd-1', text: '   ' }),
    );

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });

  it('rejects a missing text param', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('addComment', { id: 'bd-1' }),
    );

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });
});

describe('router appendNotes', () => {
  it('calls mutations.appendNotes and returns ok', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('appendNotes', { id: 'bd-1', text: 'second line' }),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: { ok: true } });
    expect(mutations.calls).toEqual([{ method: 'appendNotes', args: ['bd-1', 'second line'] }]);
  });

  it('rejects an empty text', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('appendNotes', { id: 'bd-1', text: '' }),
    );

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });
});

describe('router bd updates', () => {
  it('leaves both the check and the confirmation to the host', async () => {
    const status = { current: '1.3.4', latest: '1.4.2', updateAvailable: true };
    const updateBd = vi.fn(async () => {});
    const updatingHost = makeHost({ bdUpdateStatus: async () => status, updateBd });
    expect(await handleRequest(makeStore(new FakeMutations()), updatingHost, request('getBdUpdate', {}))).toMatchObject({ ok: true, data: status });
    await handleRequest(makeStore(new FakeMutations()), updatingHost, request('updateBd', {}));
    expect(updateBd).toHaveBeenCalledOnce();
  });
});

describe('router startAgent', () => {
  it('hands the issue and a known agent to the host, and refuses any other agent', async () => {
    const startAgent = vi.fn();
    const starting = makeHost({ startAgent });
    const store = makeStore(new FakeMutations());
    expect(await handleRequest(store, starting, request('startAgent', { id: 'bd-1', agent: 'codex' }))).toMatchObject({ ok: true });
    expect(startAgent).toHaveBeenCalledExactlyOnceWith('bd-1', 'codex');

    for (const params of [{ id: 'bd-1', agent: 'sh' }, { id: 'bd-1' }, { agent: 'claude' }]) {
      expect(await handleRequest(store, starting, request('startAgent', params))).toMatchObject({ ok: false });
    }
    expect(startAgent).toHaveBeenCalledOnce();
  });
});

describe('router updateText', () => {
  it('calls mutations.updateText with the exact narrowed args and returns ok', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('updateText', { id: 'bd-1', field: 'description', text: 'Updated description.' }),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: { ok: true } });
    expect(mutations.calls).toEqual([
      { method: 'updateText', args: ['bd-1', 'description', 'Updated description.'] },
    ]);
  });

  it('passes observedText on, whatever the bd version', async () => {
    const mutations = new FakeMutations();
    await handleRequest(makeStore(mutations), host, request('updateText', {
      id: 'bd-1', field: 'design', text: 'new', observedText: 'old',
    }));
    expect(mutations.calls).toEqual([{ method: 'updateText', args: ['bd-1', 'design', 'new', 'old'] }]);
  });

  it('allows an empty text for design — bd\'s documented "clear"', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('updateText', { id: 'bd-1', field: 'design', text: '' }),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: { ok: true } });
    expect(mutations.calls).toEqual([{ method: 'updateText', args: ['bd-1', 'design', ''] }]);
  });

  it('rejects an empty text for field "title" before the mutation is ever called', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('updateText', { id: 'bd-1', field: 'title', text: '' }),
    );

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });

  it('rejects a field outside the allowlist before the mutation is ever called', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('updateText', { id: 'bd-1', field: 'assignee', text: 'ana' }),
    );

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });

  it('rejects a missing id before the mutation is ever called', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('updateText', { field: 'design', text: 'x' }),
    );

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });
});

describe('router createBead', () => {
  it('calls mutations.create with the exact narrowed params and returns the new id', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('createBead', {
        title: '  New task  ',
        type: 'bug',
        priority: '1',
        labels: ['ui', ' backend ', ''],
        due: '2026-09-01',
        estimate: 45,
        status: 'in_progress',
        bogus: 'ignored',
      }),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: { id: 'bd-new-1' } });
    expect(mutations.calls).toEqual([
      {
        method: 'create',
        args: [
          {
            title: 'New task',
            type: 'bug',
            priority: '1',
            labels: ['ui', 'backend'],
            due: '2026-09-01',
            estimate: 45,
            status: 'in_progress',
          },
        ],
      },
    ]);
  });

  it('rejects a missing title before the mutation is ever called', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(makeStore(mutations), host, request('createBead', {}));

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });

  it('rejects a whitespace-only title before the mutation is ever called', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('createBead', { title: '   ' }),
    );

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });

  it('rejects a malformed due date before the mutation is ever called', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('createBead', { title: 'ok', due: 'someday' }),
    );

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });

  it('rejects a non-positive estimate before the mutation is ever called', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('createBead', { title: 'ok', estimate: -5 }),
    );

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });
});

describe('router addDependency', () => {
  it('calls mutations.addDependency with the default type "blocks" when none is given', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('addDependency', { id: 'bd-1', dependsOn: 'bd-2' }),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: { ok: true } });
    expect(mutations.calls).toEqual([{ method: 'addDependency', args: ['bd-1', 'bd-2', 'blocks'] }]);
  });

  it('calls mutations.addDependency with an explicit, allowlisted type', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('addDependency', { id: 'bd-1', dependsOn: 'bd-2', type: 'tracks' }),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: { ok: true } });
    expect(mutations.calls).toEqual([{ method: 'addDependency', args: ['bd-1', 'bd-2', 'tracks'] }]);
  });

  it('rejects a self-edge before the mutation is ever called', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('addDependency', { id: 'bd-1', dependsOn: 'bd-1' }),
    );

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });

  it('rejects a type outside the allowlist before the mutation is ever called', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('addDependency', { id: 'bd-1', dependsOn: 'bd-2', type: 'bogus' }),
    );

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });

  it('rejects a missing dependsOn before the mutation is ever called', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('addDependency', { id: 'bd-1' }),
    );

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });
});

describe('router removeDependency', () => {
  it('calls mutations.removeDependency with the exact narrowed args and returns ok', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('removeDependency', { id: 'bd-1', dependsOn: 'bd-2' }),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: { ok: true } });
    expect(mutations.calls).toEqual([{ method: 'removeDependency', args: ['bd-1', 'bd-2'] }]);
  });

  it('rejects a self-edge before the mutation is ever called', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('removeDependency', { id: 'bd-1', dependsOn: 'bd-1' }),
    );

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });

  it('rejects a missing id before the mutation is ever called', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('removeDependency', { dependsOn: 'bd-2' }),
    );

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });
});

describe('router addLabel', () => {
  it('calls mutations.addLabel with the exact narrowed args and returns ok', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('addLabel', { id: 'bd-1', label: 'ui' }),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: { ok: true } });
    expect(mutations.calls).toEqual([{ method: 'addLabel', args: ['bd-1', 'ui'] }]);
  });

  it('trims the label before it reaches the mutation', async () => {
    const mutations = new FakeMutations();
    await handleRequest(
      makeStore(mutations),
      host,
      request('addLabel', { id: 'bd-1', label: '  ui  ' }),
    );

    expect(mutations.calls).toEqual([{ method: 'addLabel', args: ['bd-1', 'ui'] }]);
  });

  it('rejects an empty or whitespace-only label before the mutation is ever called', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('addLabel', { id: 'bd-1', label: '   ' }),
    );

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });

  it('rejects a missing id before the mutation is ever called', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('addLabel', { label: 'ui' }),
    );

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });
});

describe('router removeLabel', () => {
  it('calls mutations.removeLabel with the exact narrowed args and returns ok', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('removeLabel', { id: 'bd-1', label: 'ui' }),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: { ok: true } });
    expect(mutations.calls).toEqual([{ method: 'removeLabel', args: ['bd-1', 'ui'] }]);
  });

  it('rejects a missing label before the mutation is ever called', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('removeLabel', { id: 'bd-1' }),
    );

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });
});

describe('router deferBead', () => {
  it('calls mutations.defer with id only when until/reason are omitted', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('deferBead', { id: 'bd-1' }),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: { ok: true } });
    expect(mutations.calls).toEqual([{ method: 'defer', args: ['bd-1', undefined, undefined] }]);
  });

  it('calls mutations.defer with the exact narrowed until/reason', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('deferBead', { id: 'bd-1', until: 'tomorrow', reason: 'waiting on API access' }),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: { ok: true } });
    expect(mutations.calls).toEqual([
      { method: 'defer', args: ['bd-1', 'tomorrow', 'waiting on API access'] },
    ]);
  });

  it('accepts a free-form relative "until" expression, unlike setDue\'s strict YYYY-MM-DD', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('deferBead', { id: 'bd-1', until: '+1h' }),
    );

    expect(response.ok).toBe(true);
    expect(mutations.calls).toEqual([{ method: 'defer', args: ['bd-1', '+1h', undefined] }]);
  });

  it('narrows a blank until/reason to undefined rather than passing an empty string', async () => {
    const mutations = new FakeMutations();
    await handleRequest(
      makeStore(mutations),
      host,
      request('deferBead', { id: 'bd-1', until: '   ', reason: '' }),
    );

    expect(mutations.calls).toEqual([{ method: 'defer', args: ['bd-1', undefined, undefined] }]);
  });

  it('rejects a missing id before the mutation is ever called', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('deferBead', { until: 'tomorrow' }),
    );

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });
});

describe('router undeferBead', () => {
  it('calls mutations.undefer with just the id and returns ok', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('undeferBead', { id: 'bd-1' }),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: { ok: true } });
    expect(mutations.calls).toEqual([{ method: 'undefer', args: ['bd-1'] }]);
  });

  it('rejects a missing id before the mutation is ever called', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(makeStore(mutations), host, request('undeferBead', {}));

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });
});

describe('router reopenBead', () => {
  it('calls mutations.reopen with id only when reason is omitted', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('reopenBead', { id: 'bd-1' }),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: { ok: true } });
    expect(mutations.calls).toEqual([{ method: 'reopen', args: ['bd-1', undefined] }]);
  });

  it('calls mutations.reopen with the exact narrowed reason', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('reopenBead', { id: 'bd-1', reason: 'regression found' }),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: { ok: true } });
    expect(mutations.calls).toEqual([{ method: 'reopen', args: ['bd-1', 'regression found'] }]);
  });

  it('rejects a missing id before the mutation is ever called', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('reopenBead', { reason: 'oops' }),
    );

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });
});

describe('router resolveGate', () => {
  it('calls mutations.resolveGate with id only when reason is omitted', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('resolveGate', { id: 'gate-1' }),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: { ok: true } });
    expect(mutations.calls).toEqual([{ method: 'resolveGate', args: ['gate-1', undefined] }]);
  });

  it('calls mutations.resolveGate with the exact narrowed reason', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('resolveGate', { id: 'gate-1', reason: 'approved in review' }),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: { ok: true } });
    expect(mutations.calls).toEqual([{ method: 'resolveGate', args: ['gate-1', 'approved in review'] }]);
  });

  it('trims whitespace from reason the same way narrowReopenParams does, and drops a blank one', async () => {
    const mutations = new FakeMutations();
    await handleRequest(makeStore(mutations), host, request('resolveGate', { id: 'gate-1', reason: '   ' }));

    expect(mutations.calls).toEqual([{ method: 'resolveGate', args: ['gate-1', undefined] }]);
  });

  it('rejects a missing id before the mutation is ever called', async () => {
    const mutations = new FakeMutations();
    const response = await handleRequest(
      makeStore(mutations),
      host,
      request('resolveGate', { reason: 'approved' }),
    );

    expect(response.ok).toBe(false);
    expect(mutations.calls).toEqual([]);
  });
});

describe('router getHistory', () => {
  it('calls queries.history with the id and an omitted limit when none is given', async () => {
    const queries = new FakeQueries();
    const response = await handleRequest(
      makeStore(new FakeMutations(), queries),
      host,
      request('getHistory', { id: 'bd-1' }),
    );

    expect(response.ok).toBe(true);
    expect(queries.calls).toEqual([{ method: 'history', args: ['bd-1', undefined] }]);
  });

  it('passes a positive integer limit through to queries.history', async () => {
    const queries = new FakeQueries();
    await handleRequest(
      makeStore(new FakeMutations(), queries),
      host,
      request('getHistory', { id: 'bd-1', limit: 10 }),
    );

    expect(queries.calls).toEqual([{ method: 'history', args: ['bd-1', 10] }]);
  });

  it('floors a fractional limit before it reaches the query', async () => {
    const queries = new FakeQueries();
    await handleRequest(
      makeStore(new FakeMutations(), queries),
      host,
      request('getHistory', { id: 'bd-1', limit: 10.9 }),
    );

    expect(queries.calls).toEqual([{ method: 'history', args: ['bd-1', 10] }]);
  });

  it('ignores a non-positive limit, falling back to the default (undefined)', async () => {
    const queries = new FakeQueries();
    await handleRequest(
      makeStore(new FakeMutations(), queries),
      host,
      request('getHistory', { id: 'bd-1', limit: -5 }),
    );

    expect(queries.calls).toEqual([{ method: 'history', args: ['bd-1', undefined] }]);
  });

  it('returns the events queries.history resolves with', async () => {
    const queries = new FakeQueries();
    queries.historyResult = [{ field: 'status', kind: 'value', from: 'open', to: 'closed', actor: 'ana', at: 't' }];

    const response = await handleRequest(
      makeStore(new FakeMutations(), queries),
      host,
      request('getHistory', { id: 'bd-1' }),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: queries.historyResult });
  });

  it('rejects a missing id before the query is ever called', async () => {
    const queries = new FakeQueries();
    const response = await handleRequest(
      makeStore(new FakeMutations(), queries),
      host,
      request('getHistory', {}),
    );

    expect(response.ok).toBe(false);
    expect(queries.calls).toEqual([]);
  });
});

describe('router getMolSnapshot', () => {
  it('calls queries.molSnapshot with no params and returns its result', async () => {
    const queries = new FakeQueries();
    queries.molSnapshotResult = {
      molecules: [{ root: { id: 'mol-1' }, progress: null, stale: false, degraded: false }],
      wisps: [],
      gates: [],
      fetchedAt: '2026-08-24T12:00:00Z',
      degraded: false,
    };

    const response = await handleRequest(
      makeStore(new FakeMutations(), queries),
      host,
      request('getMolSnapshot', {}),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: queries.molSnapshotResult });
    expect(queries.calls).toEqual([{ method: 'molSnapshot', args: [] }]);
  });
});

describe('router showMolecule', () => {
  it('calls queries.showMolecule with the requested id and returns its result', async () => {
    const queries = new FakeQueries();
    queries.showMoleculeResult = {
      root: { id: 'mol-1', title: 'fixdemo', status: 'open', priority: 2, issue_type: 'molecule' },
      steps: [
        {
          issue: { id: 'step-a', title: 'Step A', status: 'open', priority: 2, issue_type: 'task' },
          status: 'ready',
          is_current: false,
          gate: { gateId: 'gate-1', awaitType: 'human' },
        },
      ],
      parallelAvailable: true,
      progress: { molecule_id: 'mol-1', molecule_title: 'fixdemo', total: 1, completed: 0, in_progress: 0, percent: 0 },
    };

    const response = await handleRequest(
      makeStore(new FakeMutations(), queries),
      host,
      request('showMolecule', { id: 'mol-1' }),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: queries.showMoleculeResult });
    expect(queries.calls).toEqual([{ method: 'showMolecule', args: ['mol-1'] }]);
  });

  it('rejects with no id reaching queries.showMolecule at all', async () => {
    const queries = new FakeQueries();

    const response = await handleRequest(makeStore(new FakeMutations(), queries), host, request('showMolecule', {}));

    expect(response.ok).toBe(false);
    expect(queries.calls).toEqual([]);
  });
});

describe('router getSyncStatus', () => {
  it('calls queries.doltStatus (read-only) and returns its result', async () => {
    const queries = new FakeQueries();
    queries.doltStatusResult = { mode: 'embedded', server_running: false, data_dir_exists: true };

    const response = await handleRequest(
      makeStore(new FakeMutations(), queries),
      host,
      request('getSyncStatus', {}),
    );

    expect(response).toEqual({
      kind: 'response',
      id: 1,
      ok: true,
      data: { mode: 'embedded', server_running: false, data_dir_exists: true },
    });
    expect(queries.calls).toEqual([{ method: 'doltStatus', args: [] }]);
  });
});

describe('router getHealthReport', () => {
  it('calls queries.healthReport with no staleDays when none is given, and returns its result', async () => {
    const queries = new FakeQueries();

    const response = await handleRequest(
      makeStore(new FakeMutations(), queries),
      host,
      request('getHealthReport', {}),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: queries.healthReportResult });
    expect(queries.calls).toEqual([{ method: 'healthReport', args: [undefined] }]);
  });

  it('narrows a positive finite staleDays through to queries.healthReport', async () => {
    const queries = new FakeQueries();

    await handleRequest(
      makeStore(new FakeMutations(), queries),
      host,
      request('getHealthReport', { staleDays: 7 }),
    );

    expect(queries.calls).toEqual([{ method: 'healthReport', args: [7] }]);
  });

  it('ignores a non-numeric/zero/negative staleDays and falls back to the default', async () => {
    const queries = new FakeQueries();

    await handleRequest(
      makeStore(new FakeMutations(), queries),
      host,
      request('getHealthReport', { staleDays: -3 }),
    );

    expect(queries.calls).toEqual([{ method: 'healthReport', args: [undefined] }]);
  });
});

describe('router searchBeads', () => {
  it('calls queries.search with no limit when none is given, and returns its result', async () => {
    const queries = new FakeQueries();
    queries.searchResult = [{ id: 'bd-9', title: 'found it' }];

    const response = await handleRequest(
      makeStore(new FakeMutations(), queries),
      host,
      request('searchBeads', { text: 'found' }),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: queries.searchResult });
    expect(queries.calls).toEqual([{ method: 'search', args: ['found', undefined] }]);
  });

  it('narrows a positive finite limit through to queries.search', async () => {
    const queries = new FakeQueries();

    await handleRequest(
      makeStore(new FakeMutations(), queries),
      host,
      request('searchBeads', { text: 'found', limit: 10 }),
    );

    expect(queries.calls).toEqual([{ method: 'search', args: ['found', 10] }]);
  });

  it('ignores a non-numeric/zero/negative limit and falls back to the default', async () => {
    const queries = new FakeQueries();

    await handleRequest(
      makeStore(new FakeMutations(), queries),
      host,
      request('searchBeads', { text: 'found', limit: -5 }),
    );

    expect(queries.calls).toEqual([{ method: 'search', args: ['found', undefined] }]);
  });

  it('rejects a missing text param before any argv is built', async () => {
    const queries = new FakeQueries();

    const response = await handleRequest(
      makeStore(new FakeMutations(), queries),
      host,
      request('searchBeads', {}),
    );

    expect(response.ok).toBe(false);
    expect(queries.calls).toEqual([]);
  });

  it('rejects a whitespace-only text before any argv is built', async () => {
    const queries = new FakeQueries();

    const response = await handleRequest(
      makeStore(new FakeMutations(), queries),
      host,
      request('searchBeads', { text: '   ' }),
    );

    expect(response.ok).toBe(false);
    expect(queries.calls).toEqual([]);
  });
});

describe('router Fleet wiring', () => {
  it('subscribeFleet calls host.fleetSubscribe and returns ok', async () => {
    const response = await handleRequest(
      makeStore(new FakeMutations()),
      host,
      request('subscribeFleet', {}),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: { ok: true } });
    expect(host.fleetSubscribe).toHaveBeenCalledTimes(1);
  });

  it('unsubscribeFleet calls host.fleetUnsubscribe and returns ok', async () => {
    const response = await handleRequest(
      makeStore(new FakeMutations()),
      host,
      request('unsubscribeFleet', {}),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: { ok: true } });
    expect(host.fleetUnsubscribe).toHaveBeenCalledTimes(1);
  });
});

describe('router transcript wiring', () => {
  it('validates a full-block request before reading the transcript', async () => {
    const localHost = makeHost();
    const sourceKey = 'a'.repeat(64);
    const valid = await handleRequest(makeStore(new FakeMutations()), localHost,
      request('getTranscriptBlock', { targetId: 'agent:worker-1', sourceKey, blockIndex: 0 }));
    expect(valid.ok).toBe(true);
    expect(localHost.transcriptBlock).toHaveBeenCalledWith('agent:worker-1', sourceKey, 0);
    for (const params of [
      { targetId: '../bad', sourceKey, blockIndex: 0 },
      { targetId: 'agent:worker-1', sourceKey: 'bad', blockIndex: 0 },
      { targetId: 'agent:worker-1', sourceKey, blockIndex: -1 },
    ]) {
      const invalid = await handleRequest(makeStore(new FakeMutations()), localHost, request('getTranscriptBlock', params));
      expect(invalid.ok).toBe(false);
    }
    expect(localHost.transcriptBlock).toHaveBeenCalledTimes(1);
  });
  it('validates the older-page cursor and forwards only a safe target and offset', async () => {
    const localHost = makeHost();
    const response = await handleRequest(
      makeStore(new FakeMutations()),
      localHost,
      request('getTranscriptPage', { targetId: 'agent:worker-1', beforeOffset: 123 }),
    );
    expect(response.ok).toBe(true);
    expect(localHost.transcriptPage).toHaveBeenCalledWith('agent:worker-1', 123);
    const badOffset = await handleRequest(
      makeStore(new FakeMutations()),
      localHost,
      request('getTranscriptPage', { targetId: 'agent:worker-1', beforeOffset: -1 }),
    );
    expect(badOffset.ok).toBe(false);
    expect(localHost.transcriptPage).toHaveBeenCalledTimes(1);
  });
  it('subscribeTranscript calls host.transcriptSubscribe with the targetId and returns its backfill', async () => {
    const backfill: TranscriptBackfill = {
      target: 'agent:worker-1',
      events: [],
      offset: 42,
      truncated: false,
      totalBytes: 42,
    };
    const localHost = makeHost({ transcriptSubscribe: vi.fn(async () => backfill) });

    const response = await handleRequest(
      makeStore(new FakeMutations()),
      localHost,
      request('subscribeTranscript', { targetId: 'agent:worker-1' }),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: backfill });
    expect(localHost.transcriptSubscribe).toHaveBeenCalledWith('agent:worker-1');
  });

  it('subscribeTranscript surfaces a rejection from host.transcriptSubscribe (e.g. an unknown target) as an RpcError', async () => {
    const localHost = makeHost({
      transcriptSubscribe: vi.fn(async () => {
        throw new Error('Unknown transcript target: agent:ghost');
      }),
    });

    const response = await handleRequest(
      makeStore(new FakeMutations()),
      localHost,
      request('subscribeTranscript', { targetId: 'agent:ghost' }),
    );

    expect(response.ok).toBe(false);
    if (!response.ok) expect(response.error.message).toMatch(/unknown transcript target/i);
  });

  it('subscribeTranscript rejects a targetId containing a space, before the host is ever called', async () => {
    const localHost = makeHost();
    const response = await handleRequest(
      makeStore(new FakeMutations()),
      localHost,
      request('subscribeTranscript', { targetId: 'agent: bad id' }),
    );

    expect(response.ok).toBe(false);
    expect(localHost.transcriptSubscribe).not.toHaveBeenCalled();
  });

  it('subscribeTranscript rejects a targetId containing a path traversal segment, before the host is ever called', async () => {
    const localHost = makeHost();
    const response = await handleRequest(
      makeStore(new FakeMutations()),
      localHost,
      request('subscribeTranscript', { targetId: '../../etc/passwd' }),
    );

    expect(response.ok).toBe(false);
    expect(localHost.transcriptSubscribe).not.toHaveBeenCalled();
  });

  it('unsubscribeTranscript calls host.transcriptUnsubscribe with the targetId and returns ok', async () => {
    const localHost = makeHost();
    const response = await handleRequest(
      makeStore(new FakeMutations()),
      localHost,
      request('unsubscribeTranscript', { targetId: 'session:abc123' }),
    );

    expect(response).toEqual({ kind: 'response', id: 1, ok: true, data: { ok: true } });
    expect(localHost.transcriptUnsubscribe).toHaveBeenCalledWith('session:abc123');
  });

  it('unsubscribeTranscript rejects a missing targetId, before the host is ever called', async () => {
    const localHost = makeHost();
    const response = await handleRequest(
      makeStore(new FakeMutations()),
      localHost,
      request('unsubscribeTranscript', {}),
    );

    expect(response.ok).toBe(false);
    expect(localHost.transcriptUnsubscribe).not.toHaveBeenCalled();
  });
});

describe('router getSnapshot', () => {
  const error = { kind: 'schema-mismatch' as const, message: 'refused', schema: { database: 66, required: 74 } };

  it('reports a failed refresh with its kind, even when an older snapshot is held', async () => {
    const store = makeStore(new FakeMutations(), undefined, {
      refresh: async () => ({ loading: false, error, snapshot: { beads: [] } }),
    } as unknown as Partial<BeadsStore>);
    expect(await handleRequest(store, host, request('getSnapshot', {}))).toEqual({
      kind: 'response', id: 1, ok: false, error,
    });
  });
});
