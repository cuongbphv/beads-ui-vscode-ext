/** Opt-in qualification of bd 1.4 behaviour; only mutates throwaway workspaces. */
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { BdService } from '../extension/bd/BdService';
import { BdMutations } from '../extension/bd/mutations';
import { BdQueries } from '../extension/bd/queries';
import { isNewer } from '../extension/bd/version';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const executable = process.env.BEADS_COMPAT_BD;
/** A bd from before the 1.4 schema, to create the database 1.4 must refuse. */
const olderExecutable = process.env.BEADS_COMPAT_OLD_BD;
const version = executable
  ? /\d+\.\d+\.\d+/.exec(execFileSync(executable, ['version'], { encoding: 'utf8' }))?.[0]
  : undefined;

const isGuarded = version !== undefined && !isNewer('1.4.0', version);

async function workspace(bdPath: string | undefined): Promise<{ cwd: string; bd: BdService }> {
  const cwd = await mkdtemp(path.join(tmpdir(), 'beads-guards-compat-'));
  execFileSync('git', ['init', '-q'], { cwd, windowsHide: true });
  vi.stubEnv('BEADS_DIR', path.join(cwd, '.beads'));
  const bd = new BdService({ cwd, bdPath });
  await bd.exec(['init', '--prefix', 'guard', '--quiet', '--non-interactive']);
  return { cwd, bd };
}

const remove = (cwd: string) => rm(cwd, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });

describe.skipIf(!isGuarded)('bd 1.4 guarded edits and gates', () => {
  let cwd: string;
  let bd: BdService;

  beforeAll(async () => {
    ({ cwd, bd } = await workspace(executable));
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (cwd) await remove(cwd);
  });

  it('writes over unrelated changes but refuses when the field itself moved', async () => {
    const mutations = new BdMutations(bd);
    const queries = new BdQueries(bd);
    const id = (await bd.exec(['create', 'guarded', '-d', 'old', '--silent'])).trim();

    await bd.exec(['update', id, '--claim']);
    await mutations.updateText(id, 'description', 'mine', 'old');
    expect((await queries.show(id)).bead?.description).toBe('mine');

    await expect(mutations.updateText(id, 'description', 'stale', 'old')).rejects.toMatchObject({
      rpcError: { kind: 'conflict' },
    });
    expect((await queries.show(id)).bead?.description).toBe('mine');

    await mutations.updateText(id, 'design', 'first design', '');
    expect((await queries.show(id)).bead?.design).toBe('first design');
  });

  it('reports open gates on the issue and drops them once resolved', async () => {
    const queries = new BdQueries(bd);
    const id = (await bd.exec(['create', 'gated', '--silent'])).trim();
    await bd.exec(['gate', 'create', '--type', 'human', '--blocks', id, '--reason', 'sign-off']);
    const gates = (await queries.show(id)).bead?.gated_by;
    expect(gates).toEqual([expect.objectContaining({ type: 'human', reason: 'sign-off' })]);

    await new BdMutations(bd).resolveGate(gates![0].id);
    expect((await queries.show(id)).bead?.gated_by ?? []).toEqual([]);
  });
});

describe.skipIf(!isGuarded || !olderExecutable)('bd 1.4 on an older database', () => {
  it('surfaces the refusal and never migrates, even with consent in the environment', async () => {
    const { cwd, bd: older } = await workspace(olderExecutable);
    try {
      vi.stubEnv('BD_ALLOW_MIGRATE', '1');
      const newer = new BdQueries(new BdService({ cwd, bdPath: executable }));
      await expect(newer.snapshot()).rejects.toMatchObject({ rpcError: { kind: 'schema-mismatch' } });
      // The older bd still opens it, so nothing was migrated.
      expect(await new BdQueries(older).list()).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      await remove(cwd);
    }
  });
});
