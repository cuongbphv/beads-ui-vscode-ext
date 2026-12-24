/**
 * Opt-in: every read and quick action of the dashboard against one real bd,
 * whatever its version. Run it with `BEADS_COMPAT_BD` set to each supported bd.
 */
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { BdService } from '../extension/bd/BdService';
import { BdMutations } from '../extension/bd/mutations';
import { BdQueries } from '../extension/bd/queries';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const executable = process.env.BEADS_COMPAT_BD;

describe.skipIf(!executable)('dashboard on this bd', () => {
  let cwd: string;
  let queries: BdQueries;
  let mutations: BdMutations;

  beforeAll(async () => {
    cwd = await mkdtemp(path.join(tmpdir(), 'beads-versions-compat-'));
    execFileSync('git', ['init', '-q'], { cwd, windowsHide: true });
    vi.stubEnv('BEADS_DIR', path.join(cwd, '.beads'));
    const bd = new BdService({ cwd, bdPath: executable });
    await bd.exec(['init', '--prefix', 'ver', '--quiet', '--non-interactive']);
    queries = new BdQueries(bd);
    mutations = new BdMutations(bd);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (cwd) await rm(cwd, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  });

  it('loads the snapshot, vocabulary and side panels', async () => {
    const { id } = await mutations.create({ title: 'first', type: 'task', priority: '1' });
    const snapshot = await queries.snapshot();
    expect(snapshot.beads.map((bead) => bead.id)).toEqual([id]);
    expect(snapshot.readyIds).toEqual([id]);
    expect(snapshot.vocabulary.statuses.length).toBeGreaterThan(0);
    expect(snapshot.vocabulary.types.length).toBeGreaterThan(0);
    expect((await queries.search('first')).map((bead) => bead.id)).toEqual([id]);
    expect((await queries.molSnapshot()).degraded).toBeFalsy();
  });

  it('applies the detail pane edits and reads them back', async () => {
    const { id } = await mutations.create({ title: 'edit me' });
    await mutations.setStatus(id, 'in_progress', 'open');
    await mutations.setAssignee(id, 'ana', '');
    await mutations.setPriority(id, 0);
    await mutations.updateText(id, 'description', 'new text', '');
    await mutations.addLabel(id, 'ui');
    await mutations.comment(id, 'hello');
    await mutations.appendNotes(id, 'note');
    const { bead, comments } = await queries.show(id, true);
    expect(bead).toMatchObject({
      status: 'in_progress', assignee: 'ana', priority: 0, description: 'new text', labels: ['ui'], notes: 'note',
    });
    expect(comments.map((comment) => comment.text)).toEqual(['hello']);
    expect((await queries.history(id)).length).toBeGreaterThan(0);
  });

  it('refuses stale edits without writing', async () => {
    const { id } = await mutations.create({ title: 'contested', description: 'theirs' });
    const conflict = { rpcError: { kind: 'conflict' } };
    await expect(mutations.setStatus(id, 'closed', 'in_progress')).rejects.toMatchObject(conflict);
    await expect(mutations.setAssignee(id, 'me', 'someone')).rejects.toMatchObject(conflict);
    await expect(mutations.updateText(id, 'description', 'mine', 'old')).rejects.toMatchObject(conflict);
    expect((await queries.show(id)).bead).toMatchObject({ status: 'open', description: 'theirs' });
  });

  it('blocks, claims, closes and reopens', async () => {
    const { id } = await mutations.create({ title: 'blocked' });
    const { id: blocker } = await mutations.create({ title: 'blocker' });
    await mutations.addDependency(id, blocker, 'blocks');
    expect((await queries.blocked()).map((bead) => bead.id)).toContain(id);
    await mutations.removeDependency(id, blocker);
    await mutations.claim(id);
    await mutations.close(id, 'done');
    expect((await queries.show(id)).bead?.status).toBe('closed');
    await mutations.reopen(id);
    expect((await queries.show(id)).bead?.status).toBe('open');
  });
});
