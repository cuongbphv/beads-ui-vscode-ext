import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SnapshotCache } from '../extension/snapshot-cache';
import type { DashboardSnapshot } from '../shared/types';

const source = { extensionVersion: '1.0.0', beadsDir: '/work/.beads' };
const snapshot = (fetchedAt: string): DashboardSnapshot => ({
  context: { bd_version: '1.4.2', beads_dir: '/work/.beads', repo_root: '/work' },
  vocabulary: { statuses: [], types: [] },
  stats: {
    total_issues: 1, open_issues: 1, in_progress_issues: 0, blocked_issues: 0,
    closed_issues: 0, deferred_issues: 0, pinned_issues: 0, ready_issues: 1,
  },
  beads: [{ id: 'a', title: 'A', status: 'open', priority: 1, issue_type: 'task' }],
  readyIds: ['a'], blockedIds: [], gates: [], truncated: false, fetchedAt,
} as unknown as DashboardSnapshot);

let dir: string;
let log: ReturnType<typeof vi.fn<(message: string) => void>>;
const file = () => path.join(dir, 'state', 'last-snapshot.json');
const cache = (from = source) => new SnapshotCache(path.join(dir, 'state'), from, log);

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'beads-cache-'));
  log = vi.fn();
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe('SnapshotCache', () => {
  it('gives back what it stored, marked as saved', async () => {
    await cache().write(snapshot('2026-12-24T00:00:00Z'));
    expect(await cache().read()).toEqual({ ...snapshot('2026-12-24T00:00:00Z'), cached: true });
    expect(await readFile(file(), 'utf8')).not.toContain('"cached"');
  });

  it.skipIf(process.platform === 'win32')('keeps the file readable by its owner only', async () => {
    await cache().write(snapshot('x'));
    expect((await stat(file())).mode & 0o777).toBe(0o600);
  });

  it('ignores a snapshot from another database or another version of the extension', async () => {
    await cache().write(snapshot('x'));
    expect(await cache({ ...source, beadsDir: '/other/.beads' }).read()).toBeUndefined();
    expect(await cache({ ...source, extensionVersion: '1.0.1' }).read()).toBeUndefined();
  });

  it('has nothing to show for a missing, broken or incomplete file', async () => {
    expect(await cache().read()).toBeUndefined();
    await cache().write(snapshot('x'));
    for (const text of ['', '{"format":1', 'null', JSON.stringify({ format: 1, ...source, snapshot: { beads: [] } })]) {
      await writeFile(file(), text);
      expect(await cache().read()).toBeUndefined();
    }
  });

  it('ends on the newest snapshot when several arrive at once, and leaves no temporary file', async () => {
    const target = cache();
    await Promise.all(['1', '2', '3'].map((at) => target.write(snapshot(at))));
    expect((await target.read())?.fetchedAt).toBe('3');
    expect(await readdir(path.dirname(file()))).toEqual(['last-snapshot.json']);
  });

  it('reports a folder it cannot write to instead of failing the refresh', async () => {
    await writeFile(path.join(dir, 'state'), 'a file where the folder should be');
    await expect(cache().write(snapshot('x'))).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('snapshot not saved'));
  });
});
