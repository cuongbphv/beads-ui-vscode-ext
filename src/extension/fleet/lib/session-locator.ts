/**
 * The pure half of locating which `~/.claude/projects/<dir>` corresponds to a
 * given absolute path (a repo root or a worktree). The impure half — listing
 * that directory and reading session files inside it — belongs to
 * `FleetService` (P3), not here.
 *
 * Claude Code encodes a cwd into a project directory name by replacing every
 * non-alphanumeric character with `-`: `C:\Users\me\my.repo` becomes
 * `C--Users-me-my-repo`. Names over 200 characters are cut there and get a hash
 * suffix (documented at code.claude.com/docs). The transform is lossy (a real
 * `-` is indistinguishable from an encoded character), so a directory name is
 * never decoded back into a path here; instead, a candidate path is
 * re-encoded the same way and compared.
 *
 * The drive letter's case in the *encoded name* is not reliable: two
 * transcripts observed on this machine, from the same Claude Code version
 * and with an identically-cased `cwd` field, produced one project directory
 * starting `C--` and one starting `c--`. [Unverified] why the two differ —
 * this file does not depend on it, since every comparison here is
 * case-insensitive.
 */

const MAX_ENCODED_LENGTH = 200;

/** Mirror Claude Code's own project-directory encoding for a cwd, before truncation. Case is left as-is. */
export function encodeProjectDirName(absolutePath: string): string {
  if (typeof absolutePath !== 'string' || absolutePath.length === 0) return '';

  return absolutePath.replace(/[^A-Za-z0-9]/g, '-');
}

/** True when `dirName` is plausibly the encoded project directory for `absolutePath`. */
export function isProjectDirFor(dirName: string, absolutePath: string): boolean {
  if (typeof dirName !== 'string' || !dirName) return false;
  const encoded = encodeProjectDirName(absolutePath);
  if (!encoded) return false;
  const name = dirName.toLowerCase();
  if (encoded.length <= MAX_ENCODED_LENGTH) return name === encoded.toLowerCase();
  return name.startsWith(encoded.slice(0, MAX_ENCODED_LENGTH).toLowerCase()) && name.length > MAX_ENCODED_LENGTH;
}

/**
 * Pick the directory name in `dirNames` (as seen on disk) that matches
 * `absolutePath`. Returns `null` when none do, or when a truncated name fits
 * several directories: showing another project's sessions is worse than none.
 */
export function findProjectDirFor(dirNames: string[], absolutePath: string): string | null {
  const matches = dirNames.filter((name) => isProjectDirFor(name, absolutePath));
  const truncated = encodeProjectDirName(absolutePath).length > MAX_ENCODED_LENGTH;
  return truncated && matches.length > 1 ? null : matches[0] ?? null;
}
