/**
 * Which issues a shell command works on, read from the `bd` calls in it.
 *
 * This is evidence for the issue ↔ session link, so it only accepts ids that
 * are written out: `bd close $id` in a loop names no issue here and is left
 * unlinked rather than guessed at. Read-only commands (`bd show`, `bd list`)
 * are ignored, because looking at an issue is not working on it.
 */
import type { FleetIssueAction } from '../../../shared/fleet';

export interface BdIssueCommand {
  id: string;
  action: FleetIssueAction;
}

const HEREDOC = /<<-?\s*(['"]?)([A-Za-z_]\w*)\1[\s\S]*?\n\s*\2(?=\s|$)/g;
const QUOTED = /"(?:[^"\\]|\\.)*"|'[^']*'/g;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const BD_CALL = /(?:^|[\n;&|(]|\b(?:do|then|else)\s)\s*(?:[A-Za-z_]\w*=\S*\s+)*(?:\S*\/)?bd(?:\.exe)?[ \t]+([^\n;&|)]*)/g;

/** Flags that stand alone. Any other flag is assumed to take the next word as its value. */
const BOOLEAN_FLAGS = new Set([
  '--claim', '--json', '--force', '-f', '--quiet', '-q', '--verbose', '-v', '--silent',
  '--no-auto-commit', '--no-daemon', '--sandbox', '--readonly', '--continue', '--suggest-next',
]);

/** Verb → what it says about the issue, and whether it takes several ids. */
const VERBS: Record<string, { action: FleetIssueAction; many: boolean } | undefined> = {
  update: { action: 'updated', many: true },
  close: { action: 'closed', many: true },
  done: { action: 'closed', many: true },
  reopen: { action: 'updated', many: true },
  comment: { action: 'updated', many: false },
  note: { action: 'updated', many: false },
};

export function issuesInCommand(command: string): BdIssueCommand[] {
  if (!/\bbd(?:\.exe)?\s/.test(command)) return [];
  // Prose inside quotes and heredocs can mention bd commands without running them.
  const code = command
    .replace(/\\\r?\n/g, ' ')
    .replace(HEREDOC, ' ')
    .replace(QUOTED, (quoted) => (ID.test(quoted.slice(1, -1)) ? quoted.slice(1, -1) : '""'));

  const found: BdIssueCommand[] = [];
  for (const [, rest] of code.matchAll(BD_CALL)) {
    const { positionals, claim } = parseArguments(rest.split(/\s+/).filter(Boolean));
    let [verb, ...ids] = positionals;
    if (verb === 'comments' && ids[0] === 'add') [verb, ids] = ['comment', ids.slice(1)];
    const meaning = VERBS[verb ?? ''];
    if (!meaning) continue;
    for (const id of meaning.many ? ids : ids.slice(0, 1)) {
      if (ID.test(id)) found.push({ id, action: verb === 'update' && claim ? 'claimed' : meaning.action });
    }
  }
  return found;
}

function parseArguments(words: string[]): { positionals: string[]; claim: boolean } {
  const positionals: string[] = [];
  let claim = false;
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    if (/^\d?[<>]/.test(word)) break; // Redirections end the arguments that matter.
    if (!word.startsWith('-')) positionals.push(word);
    else if (word === '--claim') claim = true;
    else if (!BOOLEAN_FLAGS.has(word) && !word.includes('=')) index += 1;
  }
  return { positionals, claim };
}
