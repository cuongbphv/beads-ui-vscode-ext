import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { detectInstall, fetchLatest } from '../extension/bd/install';

let root: string;
beforeEach(async () => { root = await realpath(await mkdtemp(path.join(tmpdir(), 'bd-install-'))); });
afterEach(() => rm(root, { recursive: true, force: true }));

async function file(...parts: string[]): Promise<string> {
  const full = path.join(root, ...parts);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, '');
  return full;
}

describe('detectInstall', () => {
  it.each([
    [['Cellar', 'beads', '1.3.4', 'bin', 'bd'], 'homebrew'],
    [['lib', 'node_modules', '@beads', 'bd', 'bin', 'bd.js'], 'npm'],
    [['.bun', 'install', 'global', 'node_modules', '@beads', 'bd', 'bin', 'bd.js'], 'bun'],
    [['pnpm', 'global', 'node_modules', '@beads', 'bd', 'bin', 'bd.js'], 'other'],
    [['.local', 'bin', 'bd-real'], 'other'],
  ])('%j → %s', async (parts, expected) => {
    expect(await detectInstall(await file(...parts), {})).toBe(expected);
  });

  it.skipIf(process.platform === 'win32')('follows the symlink that PATH finds first', async () => {
    const target = await file('Cellar', 'beads', '1.3.4', 'bin', 'bd');
    await mkdir(path.join(root, 'bin'));
    await symlink(target, path.join(root, 'bin', 'bd'));
    await file('later', 'bd');
    const PATH = [path.join(root, 'empty'), path.join(root, 'bin'), path.join(root, 'later')].join(path.delimiter);
    expect(await detectInstall('bd', { PATH })).toBe('homebrew');
  });

  it('recognises an npm shim that sits next to node_modules', async () => {
    const shim = await file('npm', 'bd.cmd');
    await mkdir(path.join(root, 'npm', 'node_modules', '@beads', 'bd'), { recursive: true });
    expect(await detectInstall(shim, {})).toBe('npm');
  });

  it('answers other when bd is not installed', async () => {
    expect(await detectInstall('bd', { PATH: root })).toBe('other');
  });
});

describe('fetchLatest', () => {
  const reply = (body: unknown, status = 200) => vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));

  it('asks the index of the installer in use', async () => {
    const brew = reply({ versions: { stable: '1.4.1' } });
    expect(await fetchLatest('homebrew', brew)).toBe('1.4.1');
    expect(brew.mock.calls[0][0]).toBe('https://formulae.brew.sh/api/formula/beads.json');

    const npm = reply({ version: '1.4.2' });
    expect(await fetchLatest('other', npm)).toBe('1.4.2');
    expect(npm.mock.calls[0][0]).toBe('https://registry.npmjs.org/@beads/bd/latest');
  });

  it('rejects an HTTP failure and anything that is not a plain release number', async () => {
    await expect(fetchLatest('npm', reply({}, 503))).rejects.toThrow('HTTP 503');
    await expect(fetchLatest('npm', reply({ version: '1.4.2; rm -rf x' }))).rejects.toThrow('no usable version');
  });
});
