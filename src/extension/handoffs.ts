/**
 * Reading session handoff files from `docs/handoffs`, read-only and bounded.
 * Parsing them is `shared/handoff.ts`.
 */
import { promises as fs } from 'node:fs';
import { join, sep } from 'node:path';

import { HANDOFF_FILE, parseHandoff, type Handoff } from '../shared/handoff';

const MAX_FILES = 200;
const MAX_BYTES = 64 * 1024;

export async function readHandoffs(root: string): Promise<Handoff[]> {
  const directory = join(root, 'docs', 'handoffs');
  let names: string[];
  try {
    names = await fs.readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; // Handoffs are optional.
    throw error;
  }
  const files = names.filter((name) => HANDOFF_FILE.test(name)).sort().reverse().slice(0, MAX_FILES);
  const parsed = await Promise.all(files.map(async (file): Promise<Handoff | null> => {
    try {
      const handle = await fs.open(await handoffPath(root, file), 'r');
      try {
        const buffer = Buffer.alloc(MAX_BYTES);
        const { bytesRead } = await handle.read(buffer, 0, MAX_BYTES, 0);
        return parseHandoff(file, buffer.toString('utf8', 0, bytesRead));
      } finally {
        await handle.close();
      }
    } catch {
      return null; // One unreadable file must not hide the rest of the chain.
    }
  }));
  return parsed.filter((handoff): handoff is Handoff => handoff !== null);
}

/** The real path of a handoff, refusing a name or a link that leads outside its directory. */
export async function handoffPath(root: string, file: string): Promise<string> {
  if (!HANDOFF_FILE.test(file)) throw new Error('Not a handoff file name.');
  const directory = await fs.realpath(join(root, 'docs', 'handoffs'));
  const path = await fs.realpath(join(directory, file));
  if (!path.startsWith(directory + sep)) throw new Error('This handoff is outside docs/handoffs.');
  return path;
}
