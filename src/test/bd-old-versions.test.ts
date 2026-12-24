/** Fallbacks for bd releases that predate a flag or allow one process at a time. */
import { describe, expect, it, vi } from 'vitest';

import { BdError, BdService } from '../extension/bd/BdService';
import { BdMutations } from '../extension/bd/mutations';
import { BdQueries } from '../extension/bd/queries';

/** Rejects any command carrying one of `unknown`, the way an old bd does. */
function oldBd(unknown: string[], row: Record<string, unknown>) {
  const accepted: string[][] = [];
  const run = (args: string[]) => {
    const flag = unknown.find((name) => args.some((arg) => arg === name || arg.startsWith(`${name}=`)));
    if (flag) throw new BdError({ kind: 'bd-error', exitCode: 1, message: `unknown flag: ${flag}` });
    accepted.push(args);
  };
  const bd = {
    exec: async (args: string[]) => { run(args); return ''; },
    json: async (args: string[]) => { run(args); return [row]; },
  } as unknown as BdService;
  return { bd, writes: () => accepted.filter(([command]) => command === 'update'), accepted };
}

describe('bd without --if-status and --if-assignee (before 1.3)', () => {
  const flags = ['--if-status', '--if-assignee'];

  it('compares the current value itself, then writes without the flag', async () => {
    const { bd, writes } = oldBd(flags, { status: 'open' });
    const mutations = new BdMutations(bd);
    await mutations.setStatus('bd-1', 'closed', 'open');
    await mutations.setAssignee('bd-1', 'ana', '');
    expect(writes()).toEqual([['update', 'bd-1', '--status', 'closed'], ['update', 'bd-1', '--assignee', 'ana']]);
  });

  it('reports a conflict and writes nothing when the value moved', async () => {
    const { bd, writes } = oldBd(flags, { status: 'blocked' });
    await expect(new BdMutations(bd).setStatus('bd-1', 'closed', 'open')).rejects.toMatchObject({ rpcError: { kind: 'conflict' } });
    expect(writes()).toEqual([]);
  });
});

describe('bd without --if-revision (before 1.4)', () => {
  it.each([{ title: 'old' }, { title: 'old', revision: '5' }])('still saves when the text is unchanged: %j', async (row) => {
    const { bd, writes } = oldBd(['--if-revision'], row);
    await new BdMutations(bd).updateText('bd-1', 'title', 'new', 'old');
    expect(writes()).toEqual([['update', 'bd-1', '--title', 'new']]);
  });

  it('refuses when someone else changed the text', async () => {
    const { bd, writes } = oldBd(['--if-revision'], { title: 'theirs' });
    await expect(new BdMutations(bd).updateText('bd-1', 'title', 'new', 'old')).rejects.toMatchObject({ rpcError: { kind: 'conflict' } });
    expect(writes()).toEqual([]);
  });
});

it('reads comments from a bd without --include-comments (1.0)', async () => {
  const { bd } = oldBd(['--include-comments'], { id: 'bd-1', comments: [{ id: 'c1', text: 'hey' }] });
  expect((await new BdQueries(bd).show('bd-1', true)).comments).toHaveLength(1);
});

it('rereads the vocabulary after bd is replaced', async () => {
  const json = vi.fn(async () => []);
  const queries = new BdQueries({ jsonShared: json } as unknown as BdService);
  await queries.vocabulary();
  await queries.vocabulary();
  expect(json).toHaveBeenCalledTimes(2);
  queries.forgetVocabulary();
  await queries.vocabulary();
  expect(json).toHaveBeenCalledTimes(4);
});

it('takes turns once bd refuses a second process (1.0.0)', async () => {
  const bd = new BdService({ cwd: '/' });
  let running = 0;
  const spawn = vi.fn(async (args: string[]) => {
    if (running > 0) throw { code: 1, stderr: 'Error: embeddeddolt: another process holds the exclusive lock on /x' };
    running += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
    running -= 1;
    return { stdout: args[0], stderr: '' };
  });
  Object.assign(bd, { spawn });
  const names = ['a', 'b', 'c', 'd', 'e', 'f'];
  expect(await Promise.all(names.map((name) => bd.exec([name])))).toEqual(names);
  const calls = spawn.mock.calls.length;
  await Promise.all(names.map((name) => bd.exec([name])));
  expect(spawn.mock.calls.length - calls).toBe(names.length);
});
