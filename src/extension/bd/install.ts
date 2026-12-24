/**
 * How the configured bd was installed, and so which command updates it and
 * where its newest release is published.
 */
import { access, realpath } from 'node:fs/promises';
import path from 'node:path';

export type InstallMethod = 'homebrew' | 'npm' | 'bun' | 'other';

/** The commands from Beads' own upgrade guide. `other` has none we can pick safely. */
export const UPDATE_COMMANDS: Record<InstallMethod, string | undefined> = {
  homebrew: 'brew upgrade beads',
  npm: 'npm update -g @beads/bd',
  bun: 'bun install -g --trust @beads/bd',
  other: undefined,
};

const NPM_LATEST = 'https://registry.npmjs.org/@beads/bd/latest';
const BREW_FORMULA = 'https://formulae.brew.sh/api/formula/beads.json';
const REQUEST_TIMEOUT_MS = 10_000;

const exists = (file: string) => access(file).then(() => true, () => false);

/** The file a spawn of `command` would run, with symlinks followed. */
async function resolveExecutable(command: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const windows = process.platform === 'win32';
  const extensions = windows ? ['', ...(env.PATHEXT ?? '.EXE;.CMD').split(';')] : [''];
  const dirs = /[\\/]/.test(command) ? [''] : (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const extension of extensions) {
      const file = path.join(dir, command + extension);
      if (await exists(file)) return realpath(file).catch(() => file);
    }
  }
  return undefined;
}

export async function detectInstall(command: string, env: NodeJS.ProcessEnv = process.env): Promise<InstallMethod> {
  const file = await resolveExecutable(command, env);
  if (!file) return 'other';
  const normalized = file.replaceAll('\\', '/');
  if (normalized.includes('/Cellar/beads/')) return 'homebrew';
  if (normalized.includes('/.bun/')) return 'bun';
  // pnpm, yarn and volta keep the package under node_modules too, but npm must not update it there.
  if (/\/(\.?pnpm|\.?yarn|\.volta)\//.test(normalized)) return 'other';
  if (normalized.includes('/node_modules/@beads/bd/')) return 'npm';
  // On Windows npm writes a shim next to node_modules instead of a symlink.
  return (await exists(path.join(path.dirname(file), 'node_modules', '@beads', 'bd'))) ? 'npm' : 'other';
}

/** The newest release that `method` can install. Sends nothing but the request itself. */
export async function fetchLatest(method: InstallMethod, request: typeof fetch = fetch): Promise<string> {
  const response = await request(method === 'homebrew' ? BREW_FORMULA : NPM_LATEST, {
    headers: { accept: 'application/json', 'user-agent': 'vscode-extension' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`The release check answered HTTP ${response.status}.`);
  const body = (await response.json()) as { version?: unknown; versions?: { stable?: unknown } };
  const version = method === 'homebrew' ? body.versions?.stable : body.version;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error('The release check returned no usable version.');
  }
  return version;
}
