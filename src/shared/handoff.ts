/**
 * Session handoffs: the markdown files one session leaves for the next in
 * `docs/handoffs/`, and the chain they form for an epic.
 *
 * The files are written by people and agents, so every header field is
 * optional here: a file missing one still shows up, with what it does have.
 */

export const HANDOFF_FILE = /^HANDOFF_[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;

export interface Handoff {
  /** File name inside `docs/handoffs`. */
  file: string;
  title: string;
  /** As written in the header; the format is the author's. */
  date?: string;
  status?: string;
  /** Issue ids the header lists. */
  epics: string[];
  /** The epic id naming the chain, and this file's place in it. */
  chain?: string;
  seq?: number;
  /** File name of the handoff this one continues. */
  parent?: string;
  /** First step under "Where we're going". */
  next?: string;
}

/** Longer than any real header line; bounds the matching on a file that is not one. */
const MAX_HEADER_LINE = 2000;

export function parseHandoff(file: string, text: string): Handoff {
  const lines = text.split(/\r\n|\r|\n/);
  const field = (name: string): string | undefined => {
    const label = new RegExp(`\\*\\*${name}:\\*\\*`, 'i');
    for (const line of lines) {
      const header = line.slice(0, MAX_HEADER_LINE);
      const match = label.exec(header);
      if (!match) continue;
      const value = header.slice(match.index + match[0].length).split(/·\s*\*\*/)[0].replace(/`/g, '').trim();
      if (value) return value;
    }
    return undefined;
  };

  const chain = /^(\S+)(?:\s+seq\s+(\d+))?/i.exec(field('Chain') ?? '');
  const parent = /HANDOFF_[A-Za-z0-9._-]*\.md/.exec(field('Parent') ?? '')?.[0];
  return {
    file,
    title: lines.find((line) => /^#\s+\S/.test(line))?.replace(/^#\s+/, '').trim() ?? file,
    date: field('Date'),
    status: field('Status'),
    epics: (field('Epic\\(s\\)') ?? field('Epics?') ?? '').split(/[\s,;]+/).filter((id) => /^[\w.-]+$/.test(id)),
    ...(chain ? { chain: chain[1], ...(chain[2] ? { seq: Number(chain[2]) } : {}) } : {}),
    ...(parent ? { parent } : {}),
    next: nextStep(lines),
  };
}

function nextStep(lines: string[]): string | undefined {
  const heading = lines.findIndex((line) => /^(?:#{1,6}\s|\*\*|\d+\.\s).*where we(?:'|’)?re going/i.test(line));
  if (heading < 0) return undefined;
  for (const line of lines.slice(heading + 1)) {
    if (/^#{1,6}\s/.test(line)) return undefined;
    const step = line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').replace(/^\[[ x]\]\s+/i, '').replace(/[*`]/g, '').trim();
    if (step) return step;
  }
  return undefined;
}

/** The handoffs that belong to an issue, newest first. */
export function handoffsFor(handoffs: readonly Handoff[], issueId: string): Handoff[] {
  return handoffs
    .filter((handoff) => handoff.chain === issueId || handoff.epics.includes(issueId))
    .sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0) || (b.date ?? '').localeCompare(a.date ?? '') || b.file.localeCompare(a.file));
}
