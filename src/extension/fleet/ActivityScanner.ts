/**
 * Reads transcripts incrementally for `SessionActivity`.
 *
 * Each file is read once and then only from where the last scan stopped. A
 * scan has a byte budget, spent on the most recently active transcripts first,
 * so opening a workspace with a long history fills in over a few scans rather
 * than stalling the first one.
 */
import { promises as fs } from 'node:fs';

import { SessionActivity } from './lib/session-activity';

const CHUNK_BYTES = 1024 * 1024;
export const SCAN_BUDGET_BYTES = 96 * 1024 * 1024;
/** A line longer than this is a pasted file or an image, not a command or a message. */
const MAX_LINE_BYTES = 8 * 1024 * 1024;
/** Older sessions say nothing about who is working on an issue now. */
export const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

interface Cursor {
  offset: number;
  pending: Buffer;
  /** Inside a line that outgrew `MAX_LINE_BYTES`; skip to its end. */
  skipping: boolean;
  activity: SessionActivity;
}

export interface ScanFile {
  path: string;
  /** ISO mtime, already read by discovery. */
  modifiedAt: string | null;
}

export class ActivityScanner {
  private readonly cursors = new Map<string, Cursor>();

  constructor(
    private readonly log: (message: string) => void = () => {},
    private readonly now: () => number = Date.now,
    private readonly budget: number = SCAN_BUDGET_BYTES,
  ) {}

  activityOf(path: string): SessionActivity | undefined {
    return this.cursors.get(path)?.activity;
  }

  async scan(files: readonly ScanFile[]): Promise<void> {
    const paths = new Set(files.map((file) => file.path));
    for (const path of this.cursors.keys()) if (!paths.has(path)) this.cursors.delete(path);

    const oldest = this.now() - MAX_AGE_MS;
    const recent = files
      .map((file) => ({ path: file.path, time: Date.parse(file.modifiedAt ?? '') }))
      .filter((file) => file.time >= oldest)
      .sort((a, b) => b.time - a.time);
    let left = this.budget;
    for (const { path } of recent) {
      if (left <= 0) return;
      left -= await this.read(path, left);
    }
  }

  private async read(path: string, budget: number): Promise<number> {
    let cursor = this.cursors.get(path);
    let used = 0;
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    try {
      const { size } = await fs.stat(path);
      if (cursor && size === cursor.offset) return 0;
      if (!cursor || size < cursor.offset) {
        cursor = { offset: 0, pending: Buffer.alloc(0), skipping: false, activity: new SessionActivity() };
        this.cursors.set(path, cursor);
      }
      handle = await fs.open(path, 'r');
      const buffer = Buffer.alloc(Math.min(CHUNK_BYTES, size - cursor.offset));
      while (cursor.offset < size && used < budget) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - cursor.offset), cursor.offset);
        if (bytesRead === 0) break;
        cursor.offset += bytesRead;
        used += bytesRead;
        this.consume(cursor, buffer.subarray(0, bytesRead));
      }
    } catch (error) {
      this.log(`fleet activity: could not read a transcript: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await handle?.close().catch(() => {});
    }
    return used;
  }

  private consume(cursor: Cursor, chunk: Buffer): void {
    let start = 0;
    if (cursor.skipping) {
      const end = chunk.indexOf(10);
      if (end < 0) return;
      cursor.skipping = false;
      start = end + 1;
    }
    const last = chunk.lastIndexOf(10);
    if (last >= start) {
      const complete = Buffer.concat([cursor.pending, chunk.subarray(start, last)]).toString('utf8');
      for (const line of complete.split('\n')) cursor.activity.addLine(line);
      cursor.pending = Buffer.from(chunk.subarray(last + 1));
    } else {
      cursor.pending = Buffer.concat([cursor.pending, chunk.subarray(start)]);
    }
    if (cursor.pending.length > MAX_LINE_BYTES) {
      cursor.pending = Buffer.alloc(0);
      cursor.skipping = true;
    }
  }
}
