/** Reading which issues an agent worked on, and what agents told each other, out of transcripts. */
import { appendFile, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ActivityScanner, MAX_AGE_MS } from '../extension/fleet/ActivityScanner';
import { issuesInCommand } from '../extension/fleet/lib/bd-commands';
import { MESSAGE_TEXT_CAP, SessionActivity } from '../extension/fleet/lib/session-activity';

const at = '2026-12-20T10:00:00.000Z';

describe('issuesInCommand', () => {
  it.each([
    ['bd update shop-12 --claim', [['shop-12', 'claimed']]],
    ['bd update --claim shop-12', [['shop-12', 'claimed']]],
    ['bd --json update shop-12 --status blocked', [['shop-12', 'updated']]],
    ['BD_ACTOR=ann bd close shop-1 shop-2 --reason "done; bd close shop-9"', [['shop-1', 'closed'], ['shop-2', 'closed']]],
    ['cd /repo && /usr/local/bin/bd close shop-1 2>&1 | tail -3', [['shop-1', 'closed']]],
    ['bd comment shop-1 "see shop-2"', [['shop-1', 'updated']]],
    ['bd comments add 19r.1 "note"', [['19r.1', 'updated']]],
    ['bd update "shop-4" \\\n  --append-notes "x"', [['shop-4', 'updated']]],
    ['(bd reopen shop-5)', [['shop-5', 'updated']]],
    ['if true; then bd close shop-6; fi', [['shop-6', 'closed']]],
    ["bd comment shop-7 --file - <<'EOF'\nbd close shop-1\nEOF\nbd close shop-8", [['shop-7', 'updated'], ['shop-8', 'closed']]],
    ['cat <<A <<B\nbd close shop-1\nA\nbd close shop-2\nB\nbd close shop-3', [['shop-3', 'closed']]],
    ['echo "<<EOF"\nbd close shop-9', [['shop-9', 'closed']]],
    ["echo it's\nbd close shop-10", [['shop-10', 'closed']]],
  ])('%s', (command, expected) => {
    expect(issuesInCommand(command).map(({ id, action }) => [id, action])).toEqual(expected);
  });

  it.each([
    'bd show shop-1',
    'bd list --status open',
    'for i in 1 2; do bd close $i; done',
    'echo "run bd close shop-1"',
    "cat > notes.md <<'EOF'\nbd close shop-1\nEOF",
    'abd close shop-1',
  ])('links nothing for: %s', (command) => {
    expect(issuesInCommand(command)).toEqual([]);
  });
});

// Transcripts hold whatever a tool printed, so parsing has to stay linear. Each
// of these took seconds or longer while the parsing was one backtracking pattern.
describe('hostile input stays fast', () => {
  const quickly = (work: () => unknown): void => {
    const start = performance.now();
    work();
    expect(performance.now() - start).toBeLessThan(1000);
  };

  it.each([
    ['unclosed heredocs', '<<A\n'.repeat(60_000)],
    ['blank lines', '\n'.repeat(120_000)],
    ['separators before a long word', ';/'.repeat(100_000)],
    ['escaped quotes', '\\"'.repeat(100_000)],
  ])('command with %s', (_name, filler) => {
    quickly(() => expect(issuesInCommand(`bd close shop-1\n${filler}x`)).toEqual([{ id: 'shop-1', action: 'closed' }]));
  });

  it.each(['<agent-message from="a">', '<task-notification>', '<task-notification><task-id>a</task-id><result></task-notification>'])(
    'unclosed %s', (opening) => {
      quickly(() => expect(activityOf(injected(opening.repeat(40_000))).messages).toEqual([]));
    },
  );
});

function activityOf(...records: unknown[]): SessionActivity {
  const activity = new SessionActivity();
  for (const record of records) activity.addLine(JSON.stringify(record));
  return activity;
}
const bash = (id: string, command: string, time = at) => ({
  type: 'assistant', timestamp: time, message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] },
});
const result = (id: string, isError = false) => ({
  type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: '' }] },
});
const injected = (text: string) => ({ type: 'user', timestamp: at, message: { content: [{ type: 'text', text }] } });

describe('SessionActivity', () => {
  it('counts a command only once it succeeded', () => {
    const activity = activityOf(bash('1', 'bd update shop-1 --claim'), bash('2', 'bd update shop-2 --claim'), result('1', true));
    expect(activity.issues).toEqual([]);
    activity.addLine(JSON.stringify(result('2')));
    expect(activity.issues).toEqual([{ id: 'shop-2', action: 'claimed', at }]);
  });

  it('keeps a claim through later notes, and replaces it when the issue is closed', () => {
    const later = '2026-12-20T11:00:00.000Z';
    const activity = activityOf(
      bash('1', 'bd update shop-1 --claim'), result('1'), bash('2', 'bd comment shop-1 "half way"', later), result('2'));
    expect(activity.issues).toEqual([{ id: 'shop-1', action: 'claimed', at: later }]);
    activity.addLine(JSON.stringify(bash('3', 'bd close shop-1')));
    activity.addLine(JSON.stringify(result('3')));
    expect(activity.issues).toMatchObject([{ action: 'closed' }]);
  });

  it('reads a queued message once, although the transcript stores it twice', () => {
    const text = 'Peer update:\n<agent-message from="abc">Ready for review.</agent-message>';
    const activity = activityOf({ type: 'attachment', timestamp: at, attachment: { type: 'queued_command', prompt: text } }, injected(text));
    expect(activity.messages).toMatchObject([{ kind: 'message', from: 'abc', to: 'self', text: 'Ready for review.' }]);
  });

  it('takes a result from a finished agent, not from a background command', () => {
    const activity = activityOf(
      injected('<task-notification><task-id>abc</task-id><status>failed</status><result>Stuck on types.</result></task-notification>'),
      injected('<task-notification><task-id>sh1</task-id><status>completed</status><summary>Command done</summary></task-notification>'));
    expect(activity.messages).toMatchObject([{ kind: 'result', from: 'abc', failure: 'failed', text: 'Stuck on types.' }]);
  });

  it('shortens long text and says so', () => {
    const [message] = activityOf(injected(`<agent-message from="abc">${'x'.repeat(5000)}</agent-message>`)).messages;
    expect(message.text.length).toBeLessThanOrEqual(MESSAGE_TEXT_CAP + 1);
    expect(message.truncated).toBe(true);
  });

  it('reads Codex commands and messages, and names an encrypted message as unreadable', () => {
    const item = (payload: object) => ({ type: 'response_item', timestamp: at, payload });
    const call = (id: string, name: string, args: object) =>
      item({ type: 'function_call', call_id: id, name, arguments: JSON.stringify(args) });
    const activity = activityOf(
      call('1', 'exec_command', { cmd: 'bd close shop-1' }),
      item({ type: 'function_call_output', call_id: '1', output: 'Process exited with code 0' }),
      call('2', 'exec_command', { cmd: 'bd close shop-2' }),
      item({ type: 'function_call_output', call_id: '2', output: 'Process exited with code 1' }),
      call('3', 'spawn_agent', { task_name: 'basket', message: 'Fix it' }),
      call('4', 'send_message', { target: '/root', message: `gAAAA${'b'.repeat(100)}` }));
    expect(activity.issues).toMatchObject([{ id: 'shop-1', action: 'closed' }]);
    expect(activity.messages).toMatchObject([
      { kind: 'assignment', to: 'basket', text: 'Fix it' },
      { kind: 'message', to: '/root', text: expect.stringContaining('encrypted') },
    ]);
  });

  it('survives malformed lines', () => {
    const activity = new SessionActivity();
    for (const line of ['', '{"bd close shop-1', 'null bd x', '[] "Agent"', '{"type":"response_item"} bd x']) activity.addLine(line);
    expect(activity.issues).toEqual([]);
  });
});

describe('ActivityScanner', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'fleet-activity-'));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const done = (n: number) => `${JSON.stringify(bash(`c${n}`, `bd close shop-${n}`))}\n${JSON.stringify(result(`c${n}`))}\n`;
  const file = async (path: string) => ({ path, modifiedAt: (await stat(path)).mtime.toISOString() });

  it('continues where it stopped, through a line that was only half written', async () => {
    const path = join(dir, 'a.jsonl');
    const second = done(2);
    await writeFile(path, done(1) + second.slice(0, 40));
    const scanner = new ActivityScanner();
    await scanner.scan([await file(path)]);
    expect(scanner.activityOf(path)?.issues.map((issue) => issue.id)).toEqual(['shop-1']);
    await appendFile(path, second.slice(40));
    await scanner.scan([await file(path)]);
    expect(scanner.activityOf(path)?.issues.map((issue) => issue.id)).toEqual(['shop-1', 'shop-2']);
  });

  it('starts over when a transcript was replaced by a shorter one, and forgets one that is gone', async () => {
    const path = join(dir, 'a.jsonl');
    await writeFile(path, done(1) + done(2));
    const scanner = new ActivityScanner();
    await scanner.scan([await file(path)]);
    await writeFile(path, done(3));
    await scanner.scan([await file(path)]);
    expect(scanner.activityOf(path)?.issues.map((issue) => issue.id)).toEqual(['shop-3']);
    await scanner.scan([]);
    expect(scanner.activityOf(path)).toBeUndefined();
  });

  it('spends its budget on the newest transcripts and leaves the rest for the next scan', async () => {
    const [older, newer] = [join(dir, 'old.jsonl'), join(dir, 'new.jsonl')];
    await writeFile(older, done(1));
    await writeFile(newer, done(2));
    const now = Date.now();
    const files = [
      { path: older, modifiedAt: new Date(now - 60_000).toISOString() },
      { path: newer, modifiedAt: new Date(now).toISOString() },
    ];
    const scanner = new ActivityScanner(undefined, () => now, 10);
    await scanner.scan(files);
    expect(scanner.activityOf(newer)?.issues).toHaveLength(1);
    expect(scanner.activityOf(older)).toBeUndefined();
    await scanner.scan(files);
    expect(scanner.activityOf(older)?.issues).toHaveLength(1);
  });

  it('skips old transcripts, and an oversized line without losing the next one', async () => {
    const [old, big] = [join(dir, 'old.jsonl'), join(dir, 'big.jsonl')];
    await writeFile(old, done(1));
    await writeFile(big, `"${'x'.repeat(10 * 1024 * 1024)}"\n${done(2)}`);
    const scanner = new ActivityScanner();
    await scanner.scan([{ path: old, modifiedAt: new Date(Date.now() - MAX_AGE_MS - 1000).toISOString() }, await file(big)]);
    expect(scanner.activityOf(old)).toBeUndefined();
    expect(scanner.activityOf(big)?.issues.map((issue) => issue.id)).toEqual(['shop-2']);
  });
});
