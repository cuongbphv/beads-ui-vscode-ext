/**
 * The last good snapshot, kept on disk so the next window has something to show
 * while `bd` is still answering.
 *
 * It holds what `bd` printed, never anything read from `.beads`, and it is never
 * the answer: `BeadsStore` marks it `cached` and refreshes straight away.
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import * as path from 'node:path';

import type { DashboardSnapshot } from '../shared/types';

/** Raise when `DashboardSnapshot` changes in a way an older file would break. */
const FORMAT = 1;
const FILE = 'last-snapshot.json';

/** What a stored snapshot must have come from to be shown again. */
export interface SnapshotSource {
  extensionVersion: string;
  beadsDir: string;
}

export class SnapshotCache {
  private queued: DashboardSnapshot | undefined;
  private writing: Promise<void> | undefined;

  constructor(
    private readonly dir: string,
    private readonly source: SnapshotSource,
    private readonly log: (message: string) => void,
  ) {}

  /** `undefined` for no file, an unreadable one, or one from another source. */
  async read(): Promise<DashboardSnapshot | undefined> {
    let text: string;
    try {
      text = await readFile(path.join(this.dir, FILE), 'utf8');
    } catch {
      return undefined;
    }
    try {
      const { format, extensionVersion, beadsDir, snapshot } = JSON.parse(text);
      const usable =
        format === FORMAT &&
        extensionVersion === this.source.extensionVersion &&
        beadsDir === this.source.beadsDir &&
        isSnapshot(snapshot);
      return usable ? { ...snapshot, cached: true } : undefined;
    } catch (error) {
      this.log(`saved snapshot ignored: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  /** Never rejects. Snapshots that arrive during a write collapse into the latest one. */
  write(snapshot: DashboardSnapshot): Promise<void> {
    this.queued = snapshot;
    this.writing ??= this.drain().finally(() => { this.writing = undefined; });
    return this.writing;
  }

  private async drain(): Promise<void> {
    while (this.queued) {
      const snapshot = this.queued;
      this.queued = undefined;
      // Another window on this folder shares the directory, so the name is per process.
      const temporary = path.join(this.dir, `${FILE}.${process.pid}.tmp`);
      try {
        await mkdir(this.dir, { recursive: true });
        await writeFile(temporary, JSON.stringify({ format: FORMAT, ...this.source, snapshot }), { mode: 0o600 });
        await rename(temporary, path.join(this.dir, FILE));
      } catch (error) {
        this.log(`snapshot not saved: ${error instanceof Error ? error.message : String(error)}`);
        await rm(temporary, { force: true }).catch(() => {});
      }
    }
  }
}

function isSnapshot(value: unknown): value is DashboardSnapshot {
  const candidate = value as Partial<DashboardSnapshot> | null;
  return (
    typeof candidate === 'object' && candidate !== null &&
    [candidate.beads, candidate.readyIds, candidate.blockedIds, candidate.gates, candidate.vocabulary?.statuses]
      .every(Array.isArray) &&
    typeof candidate.stats === 'object' && candidate.stats !== null &&
    typeof candidate.context === 'object' && candidate.context !== null &&
    typeof candidate.fetchedAt === 'string'
  );
}
