import { describe, expect, it } from 'vitest';

import { buildDemoIssues } from '../../scripts/lib/demo-project.mjs';
import { buildFleetTranscripts, buildHandoffs } from '../../scripts/lib/fleet-demo-seed.mjs';
import { SessionActivity } from '../extension/fleet/lib/session-activity';
import { encodeProjectDirName } from '../extension/fleet/lib/session-locator';
import { parseSpawnBrief } from '../extension/fleet/lib/spawn-brief';
import { HANDOFF_FILE, handoffsFor, parseHandoff } from '../shared/handoff';

/** What the README images promise has to be what the extension reads from the demo files. */

const NOW = new Date(2026, 7, 4, 12, 0, 0);
const WORKSPACE = '/demo/harbor';
const transcripts = buildFleetTranscripts({ workspace: WORKSPACE, worktreeRoot: '/demo', now: NOW });

function activityOf(part: string): SessionActivity {
  const activity = new SessionActivity();
  const transcript = transcripts.find(({ path }) => path.includes(part));
  for (const line of transcript?.text.split('\n') ?? []) if (line) activity.addLine(line);
  return activity;
}

describe('demo fleet', () => {
  it('is stored where discovery looks for this workspace', () => {
    const claude = transcripts.filter(({ path }) => path.startsWith('claude'));
    expect(claude).toHaveLength(4);
    for (const { path } of claude) expect(path.split(/[\\/]/)).toContain(encodeProjectDirName(WORKSPACE));
  });

  it('links workers and the Codex session to issues that exist', () => {
    const known = new Set(buildDemoIssues(NOW).map((issue) => issue.id));
    const linked = transcripts.flatMap(({ path }) => activityOf(path).issues);
    expect(linked.map(({ id }) => id).sort()).toEqual(['harbor-201', 'harbor-210', 'harbor-505', 'harbor-601']);
    for (const { id } of linked) expect(known).toContain(id);
  });

  it('names a worktree in the brief of each worker that has one', () => {
    const brief = activityOf('7c1e4b9a').messages.find((message) => message.text.includes('harbor-505: health'));
    expect(brief?.kind).toBe('assignment');
    const worker = transcripts.find(({ path }) => path.includes('agent-b82d'))!;
    const first = JSON.parse(worker.text.split('\n')[0]) as { message: { content: string } };
    expect(parseSpawnBrief(first.message.content)).toEqual({ beadId: 'harbor-505', worktreePath: expect.stringContaining('wt-505') });
  });

  it('shows assignments, messages and a result', () => {
    const kinds = transcripts.flatMap(({ path }) => activityOf(path).messages.map((message) => message.kind));
    expect(new Set(kinds)).toEqual(new Set(['assignment', 'message', 'result']));
  });

  it('leaves a handoff chain on the streaming issue, newest first', () => {
    const files = buildHandoffs(NOW);
    for (const { file } of files) expect(file).toMatch(HANDOFF_FILE);
    const chain = handoffsFor(files.map(({ file, text }) => parseHandoff(file, text)), 'harbor-201');
    expect(chain.map(({ seq }) => seq)).toEqual([2, 1]);
    expect(chain[0].next).toMatch(/^Switch the viewer/);
  });
});
