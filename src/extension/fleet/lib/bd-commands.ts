/**
 * Which issues a shell command works on, read from the `bd` calls in it.
 *
 * This is evidence for the issue ↔ session link, so it only accepts ids that
 * are written out: `bd close $id` in a loop names no issue here and is left
 * unlinked rather than guessed at. Read-only commands (`bd show`, `bd list`)
 * are ignored, because looking at an issue is not working on it.
 *
 * A transcript can hold any text a tool or agent wrote, and this runs on the
 * extension host, so every step walks the command once. Do not fold the steps
 * back into one pattern: backtracking took seconds on a long command.
 */
import type { FleetIssueAction } from '../../../shared/fleet';

export interface BdIssueCommand {
  id: string;
  action: FleetIssueAction;
}

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const HEREDOC_OPENING = /(?<!<)<<-?[ \t]*(['"]?)([A-Za-z_]\w*)\1/g;
const SEPARATOR = /[\n;&|()]/;
const SHELL_KEYWORDS = new Set(['do', 'then', 'else']);
const ASSIGNMENT = /^[A-Za-z_]\w*=/;
const BD = /(?:^|\/)bd(?:\.exe)?$/;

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
  const code = blankQuoted(dropHeredocs(command.replace(/\\\r?\n/g, ' ')));

  const found: BdIssueCommand[] = [];
  for (const segment of code.split(SEPARATOR)) {
    const words = segment.split(/\s+/).filter(Boolean);
    const program = words.findIndex((word) => !SHELL_KEYWORDS.has(word) && !ASSIGNMENT.test(word));
    if (program < 0 || !BD.test(words[program])) continue;
    const { positionals, claim } = parseArguments(words.slice(program + 1));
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

/** Remove heredoc bodies. One that is never closed is left in place, as ordinary text. */
function dropHeredocs(command: string): string {
  if (!command.includes('<<')) return command;
  const lines = command.split('\n');
  const lastSeen = new Map(lines.map((line, index) => [line.trim(), index]));
  const kept: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    kept.push(lines[index]);
    for (const [, , delimiter] of lines[index].matchAll(HEREDOC_OPENING)) {
      if ((lastSeen.get(delimiter) ?? -1) <= index) continue;
      do index += 1; while (lines[index].trim() !== delimiter);
    }
  }
  return kept.join('\n');
}

/** Empty every quoted string, except one that is only an id: `bd close "shop-4"`. */
function blankQuoted(code: string): string {
  let out = '';
  let from = 0;
  // Once a quote has no partner, no later one of its kind has either.
  const unpaired = new Set<string>();
  for (let index = 0; index < code.length; index++) {
    const quote = code[index];
    if ((quote !== '"' && quote !== "'") || unpaired.has(quote)) continue;
    let end = index + 1;
    while (end < code.length && code[end] !== quote) end += quote === '"' && code[end] === '\\' ? 2 : 1;
    if (end >= code.length) {
      unpaired.add(quote);
      continue;
    }
    const text = code.slice(index + 1, end);
    out += code.slice(from, index) + (ID.test(text) ? text : '""');
    from = end + 1;
    index = end;
  }
  return out + code.slice(from);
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
