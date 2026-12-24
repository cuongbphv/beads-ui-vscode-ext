/**
 * The agents in the demo project: Claude Code and Codex sessions, the messages
 * between them, their git worktrees and the handoffs they left.
 *
 * Fleet reads real files, so these are real files: transcripts in the format
 * each tool writes, and worktrees made with `git worktree add`. They live next
 * to the demo workspace, and `demoAgentEnv` points the editor at them. Nothing
 * is written to the real `~/.claude` or `~/.codex`, and no session of the
 * person taking the screenshots can appear in one.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const LEAD = '7c1e4b9a-52d8-4f0e-9a36-b1d27f5c8e04';
const SSE_WORKER = 'a3f81c2e9d4b7056f';
const HEALTH_WORKER = 'b82d6e05c1f9a3474';
const DOCS_WORKER = 'c5907ba4e2d16f83a';
const CODEX_SESSION = '019b4e2f-6a71-7c03-8d5e-2f90c4b7a816';

const WORKTREES = [
  { dir: 'wt-201', branch: 'work/harbor-201-sse' },
  { dir: 'wt-505', branch: 'work/harbor-505-health' },
];

const MINUTE = 60;

/** Mirrors `encodeProjectDirName` in `src/extension/fleet/lib/session-locator.ts`. */
const encodeProjectDirName = (path) => path.replace(/[^A-Za-z0-9]/g, '-');

const agentHome = (workspace) => join(dirname(workspace), 'agent-home');
const manifestPath = (workspace) => join(agentHome(workspace), 'active.json');

const jsonl = (records) => records.map((record) => `${JSON.stringify(record)}\n`).join('');

/** Claude Code transcript records, dated relative to `now`. */
function claudeRecords(now) {
  let count = 0;
  const record = (type, secondsAgo, content, extra = {}) => ({
    type,
    uuid: `r${++count}`,
    timestamp: new Date(now.getTime() - secondsAgo * 1000).toISOString(),
    message: { role: type, content },
    ...extra,
  });
  return {
    user: (secondsAgo, text) => record('user', secondsAgo, text),
    say: (secondsAgo, text) => record('assistant', secondsAgo, [{ type: 'text', text }]),
    think: (secondsAgo, thinking) => record('assistant', secondsAgo, [{ type: 'thinking', thinking }]),
    /** A tool call and its result. */
    tool: (secondsAgo, name, input, output, extra) => {
      const id = `call_${++count}`;
      return [
        record('assistant', secondsAgo, [{ type: 'tool_use', id, name, input }]),
        record('user', secondsAgo - 2, [{ type: 'tool_result', tool_use_id: id, content: output }], extra),
      ];
    },
  };
}

/**
 * Every transcript of the demo fleet, as text. Pure, so the suite can check
 * what Fleet will read from it.
 *
 * @param {{ workspace: string, worktreeRoot: string, now: Date }} options
 */
export function buildFleetTranscripts({ workspace, worktreeRoot, now }) {
  const { user, say, think, tool } = claudeRecords(now);
  const project = join('claude', 'projects', encodeProjectDirName(workspace));
  const subagents = join(project, LEAD, 'subagents');

  const sseBrief = [
    'Implement bead harbor-201: stream build logs over SSE.',
    'Replace the 2-second polling with one event per log chunk. Use the byte offset as the event id, so a dropped connection resumes with Last-Event-ID.',
    'Add backoff to the client and cover the reconnect path with tests.',
    'Do not touch the viewer buffer; that is harbor-204. Report back before you change the event format.',
    `Worktree: ${join(worktreeRoot, 'wt-201')}`,
  ].join('\n');
  const healthBrief = [
    'Implement bead harbor-505: health-check endpoint for build workers.',
    'Return 200 while the worker can take a build, and 503 once its lease has expired. harbor-502 is blocked until this is in.',
    'Keep the handler free of database calls. The scheduler will poll it every five seconds.',
    'Send me the response shape before you wire it into the scheduler.',
    `Worktree: ${join(worktreeRoot, 'wt-505')}`,
  ].join('\n');
  const docsBrief =
    'Fix bead harbor-601: the quickstart curl example returns 404. Check every other command on that page while you are there.';
  const docsResult =
    'harbor-601: the example still used /v1/deploy; the route is /v1/deploys. I fixed that and one more outdated path further down. All nine commands on the page now run. Ready for review.';

  const spawn = (secondsAgo, description, prompt, agentId) =>
    tool(secondsAgo, 'Agent', { description, prompt }, 'Worker started.', { toolUseResult: { agentId } });

  const lead = [
    user(48 * MINUTE, 'Take the realtime and platform issues that are ready. One worker per issue, each in its own worktree.'),
    ...tool(47 * MINUTE, 'Bash', { command: 'bd ready --json' }, '14 issues ready'),
    ...spawn(46 * MINUTE, 'Stream build logs over SSE', sseBrief, SSE_WORKER),
    ...spawn(45 * MINUTE, 'Health check for build workers', healthBrief, HEALTH_WORKER),
    ...spawn(44 * MINUTE, 'Fix the quickstart example', docsBrief, DOCS_WORKER),
    user(26 * MINUTE, `<task-notification><task-id>${DOCS_WORKER}</task-id><status>completed</status><result>${docsResult}</result></task-notification>`),
    ...tool(12 * MINUTE, 'SendMessage', {
      to: SSE_WORKER,
      message: 'Yes, keep the byte offset as the event id. Mai confirmed the storage layer never rewrites a chunk, so an offset stays valid after a reconnect.',
    }, 'Message sent.'),
    say(2 * MINUTE, 'harbor-601 is ready for review. harbor-201 and harbor-505 are still in progress.'),
  ];

  const sse = [
    user(46 * MINUTE, sseBrief),
    ...tool(45 * MINUTE, 'Bash', { command: 'bd update harbor-201 --claim' }, 'Updated issue: harbor-201'),
    ...tool(16 * MINUTE, 'SendMessage', {
      to: 'main',
      message: 'harbor-201: before I fix the event format, can I use the byte offset as the event id? It only works if a stored chunk is never rewritten.',
    }, 'Message sent.'),
    think(8 * MINUTE, '## Plan\n\n- Send one event per chunk, with the byte offset as its id\n- Resume from `Last-Event-ID` on reconnect\n- Double the retry delay up to 30 seconds'),
    ...tool(6 * MINUTE, 'Read', { path: 'src/server/log-stream.ts' }, 'export function nextDelay(previous: number): number {\n  return Math.min(previous * 2, 30_000);\n}'),
    ...tool(3 * MINUTE, 'Bash', { command: 'npm test -- log-stream' }, '✓ resumes from Last-Event-ID (38 ms)\n✓ doubles the delay up to 30 s (4 ms)\n✓ closes the stream when the build ends (12 ms)\n\nTests  42 passed (42)'),
    say(40, '## Log streaming works end to end\n\nA running build now appears as it is written, and a dropped connection continues where it stopped.\n\n- `src/server/log-stream.ts` sends one event per chunk, with the byte offset as its id\n- `src/client/tail.ts` reconnects with a delay that doubles up to 30 seconds\n\n```ts\ntest(\'resumes from Last-Event-ID\', async () => {\n  const lines = await tail({ lastEventId: \'8192\' });\n  expect(lines[0].offset).toBe(8192);\n});\n```\n\n**Result:** ✓ PASSED, 42 of 42 tests.\n\nNext is the load test with 500 open streams, which harbor-205 needs.'),
  ];

  const health = [
    user(45 * MINUTE, healthBrief),
    ...tool(44 * MINUTE, 'Bash', { command: 'bd update harbor-505 --claim' }, 'Updated issue: harbor-505'),
    ...tool(20 * MINUTE, 'Read', { path: 'src/server/worker.ts' }, 'export interface Lease {\n  buildId: string;\n  expiresAt: number;\n}'),
    ...tool(4 * MINUTE, 'SendMessage', {
      to: 'main',
      message: 'harbor-505: the endpoint returns { status, buildId, leaseExpiresAt }. Should a worker that is draining answer 503, or 200 with status "draining"? The scheduler treats 503 as dead.',
    }, 'Message sent.'),
    say(70, 'The endpoint and its tests are done. I am waiting for an answer about draining workers before I connect the scheduler.'),
  ];

  const docs = [
    user(44 * MINUTE, docsBrief),
    ...tool(30 * MINUTE, 'Bash', { command: 'bd comments add harbor-601 "Fixed the path; ready for review."' }, 'Comment added to harbor-601'),
    say(26 * MINUTE, docsResult),
  ];

  const codexAt = (secondsAgo) => new Date(now.getTime() - secondsAgo * 1000).toISOString();
  const item = (secondsAgo, payload) => ({ type: 'response_item', timestamp: codexAt(secondsAgo), payload });
  const codex = [
    { type: 'session_meta', timestamp: codexAt(22 * MINUTE), payload: { id: CODEX_SESSION, cwd: workspace, source: 'cli' } },
    item(22 * MINUTE, { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Work on harbor-210. Find out why SSE connections stay open after the tab closes.' }] }),
    item(21 * MINUTE, { type: 'function_call', name: 'exec_command', call_id: 'c1', arguments: JSON.stringify({ cmd: 'bd update harbor-210 --claim' }) }),
    item(21 * MINUTE - 2, { type: 'function_call_output', call_id: 'c1', output: 'Updated issue: harbor-210' }),
    item(90, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'The server never listens for the request\'s `close` event, so the worker slot is held until the build ends. I am adding the listener and a test that closes the client early.' }] }),
  ];
  const day = codexAt(22 * MINUTE).slice(0, 10);
  const stamp = codexAt(22 * MINUTE).slice(0, 19).replace(/:/g, '-');

  return [
    { path: join(project, `${LEAD}.jsonl`), text: jsonl(lead), active: true },
    { path: join(subagents, `agent-${SSE_WORKER}.jsonl`), text: jsonl(sse), active: true },
    { path: join(subagents, `agent-${HEALTH_WORKER}.jsonl`), text: jsonl(health), active: true },
    { path: join(subagents, `agent-${DOCS_WORKER}.jsonl`), text: jsonl(docs), active: false, secondsAgo: 26 * MINUTE },
    { path: join('codex', 'sessions', ...day.split('-'), `rollout-${stamp}-${CODEX_SESSION}.jsonl`), text: jsonl(codex), active: true },
  ];
}

/** Two sessions' notes on the log-streaming epic, in the format `bead-handoff` writes. */
export function buildHandoffs(now) {
  const day = (daysAgo) => new Date(now.getTime() - daysAgo * 86_400_000).toISOString().slice(0, 10);
  const handoff = (seq, daysAgo, title, status, next) => ({
    file: `HANDOFF_harbor-2_${String(seq).padStart(2, '0')}.md`,
    text: [
      `# ${title}`,
      '',
      `**Date:** ${day(daysAgo)}`,
      `**Status:** ${status}`,
      '**Epic(s):** harbor-2, harbor-201',
      `**Chain:** harbor-2 seq ${seq}`,
      '',
      "## Where we're going",
      '',
      `1. ${next}`,
      '',
    ].join('\n'),
  });
  return [
    handoff(1, 4, 'Choose SSE over WebSockets', 'Done', 'Write the endpoint and leave the viewer on polling.'),
    handoff(2, 1, 'Endpoint streams, client still polls', 'In progress', 'Switch the viewer to the stream and test a dropped connection.'),
  ];
}

const SOURCE_FILES = {
  'src/server/log-stream.ts': 'export function readLog(buildId: string): Promise<string> {\n  return storage.read(`logs/${buildId}`);\n}\n',
  'src/client/tail.ts': 'export function tail(buildId: string): void {\n  setInterval(() => refresh(buildId), 2_000);\n}\n',
  'src/server/worker.ts': 'export interface Lease {\n  buildId: string;\n  expiresAt: number;\n}\n',
};

const WORKTREE_EDITS = {
  'wt-201': {
    'src/server/log-stream.ts': 'export function streamLog(buildId: string, lastEventId = 0): ReadableStream {\n  return storage.follow(`logs/${buildId}`, { from: lastEventId });\n}\n\nexport function nextDelay(previous: number): number {\n  return Math.min(previous * 2, 30_000);\n}\n',
    'src/client/tail.ts': 'export function tail(buildId: string): EventSource {\n  return new EventSource(`/v1/builds/${buildId}/log`);\n}\n',
  },
  'wt-505': {
    'src/server/worker.ts': 'export interface Lease {\n  buildId: string;\n  expiresAt: number;\n}\n\nexport function health(lease: Lease, now: number): number {\n  return lease.expiresAt > now ? 200 : 503;\n}\n',
  },
};

function writeFiles(root, files) {
  for (const [name, text] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
}

/**
 * Write the fleet for a freshly seeded demo workspace.
 *
 * @param {string} outDir the seeded demo workspace (e.g. .../harbor)
 */
export function seedFleetDemo(outDir) {
  // Fleet compares paths as git and the agents report them, with links resolved
  // (on macOS the temp folder is one).
  const workspace = realpathSync(outDir);
  const root = dirname(workspace);
  const now = new Date();
  const git = (...args) => execFileSync('git', args, { cwd: workspace, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  writeFiles(workspace, SOURCE_FILES);
  writeFiles(
    workspace,
    Object.fromEntries(buildHandoffs(now).map(({ file, text }) => [join('docs', 'handoffs', file), text])),
  );
  git('add', '-A');
  git('commit', '-q', '-m', 'Set up the demo project');

  for (const { dir, branch } of WORKTREES) {
    const path = join(root, dir);
    // Left over from the previous seed, whose repository is already gone.
    rmSync(path, { recursive: true, force: true });
    git('worktree', 'add', '-q', '-b', branch, path);
    writeFiles(path, WORKTREE_EDITS[dir]);
  }

  const home = agentHome(workspace);
  rmSync(home, { recursive: true, force: true });
  const active = [];
  for (const { path, text, active: isActive, secondsAgo = 0 } of buildFleetTranscripts({ workspace, worktreeRoot: root, now })) {
    const file = join(home, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    const modified = new Date(now.getTime() - secondsAgo * 1000);
    utimesSync(file, modified, modified);
    if (isActive) active.push(file);
  }
  writeFileSync(manifestPath(workspace), JSON.stringify(active));
  return { agentHome: home, worktrees: WORKTREES.map(({ dir }) => dir) };
}

/** Points Claude Code and Codex discovery at the demo sessions, for a workspace that has them. */
export function demoAgentEnv(workspace) {
  const home = agentHome(workspace);
  return existsSync(manifestPath(workspace))
    ? { CLAUDE_CONFIG_DIR: join(home, 'claude'), CODEX_HOME: join(home, 'codex') }
    : {};
}

/**
 * Fleet calls an agent active for two minutes after its transcript was last
 * written, and a capture takes longer than that. Returns the function to stop.
 */
export function keepAgentsActive(workspace) {
  if (!existsSync(manifestPath(workspace))) return () => {};
  const files = JSON.parse(readFileSync(manifestPath(workspace), 'utf8'));
  const touch = () => {
    const now = new Date();
    for (const file of files) utimesSync(file, now, now);
  };
  touch();
  const timer = setInterval(touch, 30_000);
  return () => clearInterval(timer);
}
