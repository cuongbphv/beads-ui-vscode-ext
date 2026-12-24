import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { handoffPath, readHandoffs } from '../extension/handoffs';
import { requireHandoffFile } from '../extension/panel/param-validation';
import { handoffsFor, parseHandoff } from '../shared/handoff';

const text = (seq: number, parent: string) => `# Basket totals, part ${seq}

**Date:** 2026-12-1${seq} · **Status:** IN PROGRESS
**Epic(s):** shop-1, shop-9 · **Chain:** shop-1 seq ${seq} · **Parent:** ${parent}

## 6. **Where we're going** — the next steps

1. Run the \`rounding\` test on **every** currency
2. Something else

## 7. Risks
`;

describe('parseHandoff', () => {
  it('reads the header and the first next step', () => {
    expect(parseHandoff('HANDOFF_b.md', text(2, 'HANDOFF_a.md'))).toEqual({
      file: 'HANDOFF_b.md', title: 'Basket totals, part 2', date: '2026-12-12', status: 'IN PROGRESS',
      epics: ['shop-1', 'shop-9'], chain: 'shop-1', seq: 2, parent: 'HANDOFF_a.md',
      next: 'Run the rounding test on every currency',
    });
  });

  it('keeps a file with no header, and does not take a step from the next section', () => {
    expect(parseHandoff('HANDOFF_x.md', "notes only\n## Where we're going\n\n## Risks\n- none")).toMatchObject({
      title: 'HANDOFF_x.md', epics: [], next: undefined,
    });
    expect(parseHandoff('HANDOFF_x.md', text(1, 'none — first')).parent).toBeUndefined();
  });

  it('stays fast on a header line of padding', () => {
    const start = performance.now();
    expect(parseHandoff('HANDOFF_x.md', `**Date:**${' '.repeat(64_000)}\rx\ry`).date).toBeUndefined();
    expect(parseHandoff('HANDOFF_x.md', `**Parent:** ${'HANDOFF_'.repeat(8_000)}`).parent).toBeUndefined();
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('orders a chain newest first and leaves other epics out', () => {
    const files = [1, 3, 2].map((seq) => parseHandoff(`HANDOFF_${seq}.md`, text(seq, 'none')));
    expect(handoffsFor(files, 'shop-1').map((handoff) => handoff.seq)).toEqual([3, 2, 1]);
    expect(handoffsFor(files, 'shop-9')).toHaveLength(3);
    expect(handoffsFor(files, 'shop-2')).toEqual([]);
  });
});

describe('reading docs/handoffs', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'handoffs-'));
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it('is empty when the directory does not exist', async () => {
    expect(await readHandoffs(root)).toEqual([]);
  });

  it('reads handoff files only, and refuses a link that leads outside', async () => {
    const dir = join(root, 'docs', 'handoffs');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'HANDOFF_shop-1_a_2026.md'), text(1, 'none'));
    await writeFile(join(dir, 'README.md'), '# not one');
    await writeFile(join(root, 'secret.md'), '# secret');
    await symlink(join(root, 'secret.md'), join(dir, 'HANDOFF_link.md'));
    expect((await readHandoffs(root)).map((handoff) => handoff.file)).toEqual(['HANDOFF_shop-1_a_2026.md']);
    await expect(handoffPath(root, 'HANDOFF_link.md')).rejects.toThrow('outside');
  });

  it.each(['../HANDOFF_a.md', 'HANDOFF_../../x.md', 'HANDOFF_a.txt', '/etc/passwd', '', 4])('rejects %s as a file name', (value) => {
    expect(() => requireHandoffFile(value, 'file')).toThrow('HANDOFF_*.md');
  });
});
