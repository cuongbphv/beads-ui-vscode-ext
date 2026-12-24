/**
 * Fleet tab: types shared between the extension host and the webview,
 * describing the state of a `bead-fleet` run — orchestrators, workers, the
 * worktrees they live in and the git status of each — plus the transcript
 * events streamed for a given agent or session.
 *
 * Framework-free by contract (see CLAUDE.md): no `vscode`, no `react` here.
 * This file is types only; the parsers that build these values live under
 * `src/extension/fleet/lib/`.
 */

/** What a transcript subscription follows: one agent, or a whole session. */
export type TranscriptTarget = `agent:${string}` | `session:${string}`;

export interface WorktreeGitStatus {
  /** Current branch name, or `null` when detached or unreadable. */
  branch: string | null;
  /** Files with uncommitted changes (working tree + index), from `git status`. */
  changedFiles: number;
  /** Lines added against HEAD, from `git diff HEAD --numstat`. */
  insertions: number;
  /** Lines removed against HEAD, from `git diff HEAD --numstat`. */
  deletions: number;
  /** Set instead of throwing when git could not be read (timeout, not a repo, ...). */
  error?: string;
  /** ISO timestamp of when this status was last measured. */
  measuredAt: string;
}

export interface FleetWorktree {
  /** Absolute path to the worktree directory. */
  path: string;
  /** Directory's own name, e.g. `wt-19r1`. */
  dirName: string;
  /** Absent until a view that shows it asks for it to be measured. */
  git?: WorktreeGitStatus;
  /** bead id this worktree was matched to, via a worker's brief or a name match. */
  beadId: string | null;
}

/** How an agent is tied to an issue: its brief named it, or it ran that `bd` command. */
export type FleetIssueAction = 'assigned' | 'claimed' | 'updated' | 'closed';

/** One issue an agent worked on, read from its brief or its own `bd` commands. */
export interface FleetIssueRef {
  /** As the agent wrote it, so possibly a short id. */
  id: string;
  action: FleetIssueAction;
  /** ISO timestamp of the latest command on this issue; `null` when only the brief named it. */
  at: string | null;
}

/** One message between agents of a session, read from their transcripts. */
export interface FleetMessage {
  id: string;
  /** `assignment` is a spawn brief; `result` is what a finished worker handed back. */
  kind: 'assignment' | 'message' | 'result';
  at: string | null;
  from: TranscriptTarget;
  /** `null` when the recipient was named in a way no known agent matches. */
  to: TranscriptTarget | null;
  /** The recipient as written, kept for when `to` is `null`. */
  toName: string;
  text: string;
  truncated: boolean;
  /** A result that did not complete, e.g. `failed` or `killed`. */
  failure?: string;
}

export interface FleetWorker {
  /** Transcript provider. Older snapshots without this field are Claude Code. */
  provider?: 'claude' | 'codex';
  agentId: string;
  sessionId: string;
  /** bead id parsed from the spawn brief; `null` when the brief did not name one. */
  beadId: string | null;
  /** Worktree path parsed from the spawn brief; `null` when not detected. */
  worktreePath: string | null;
  /** First line of the spawn brief, for display in the worker list. */
  briefSummary: string;
  /** ISO timestamp of the most recent transcript event seen for this agent. */
  lastActivityAt: string | null;
  status: 'running' | 'idle' | 'unknown';
  /** Issues this agent's own `bd` commands touched. */
  issues?: FleetIssueRef[];
}

export interface FleetOrchestrator {
  /** Transcript provider. Older snapshots without this field are Claude Code. */
  provider?: 'claude' | 'codex';
  sessionId: string;
  /** Agent ids of the workers this session has spawned. Empty for a session that works alone. */
  workerIds: string[];
  /** ISO timestamp of the most recent transcript event seen for this session. */
  lastActivityAt: string | null;
  /** Measured like a worker's. Absent in snapshots from before sessions had one. */
  status?: FleetWorker['status'];
  /** Issues this session's own `bd` commands touched. */
  issues?: FleetIssueRef[];
}

export interface FleetSnapshot {
  orchestrators: FleetOrchestrator[];
  workers: FleetWorker[];
  worktrees: FleetWorktree[];
  /** Worktree paths on disk that no worker or bead id currently claims. */
  orphanWorktrees: string[];
  /** Set when discovery degraded — e.g. `~/.claude/projects` is missing. */
  degraded?: { reason: string };
  /** Provider-specific discovery failures; one missing store does not hide the other. */
  providerDegraded?: { claude?: string; codex?: string };
  /** The most recent messages between agents, oldest first. */
  messages?: FleetMessage[];
  /** ISO timestamp of when this snapshot was assembled. */
  generatedAt: string;
}

export interface TranscriptTextBlock {
  type: 'text';
  text: string;
  /** True when `text` was cut short to stay under the block's size cap. */
  truncated: boolean;
}

export interface TranscriptThinkingBlock {
  type: 'thinking';
  thinking: string;
  truncated: boolean;
}

export interface TranscriptToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  /** The tool's input, serialized to JSON and capped. */
  input: string;
  truncated: boolean;
}

export interface TranscriptToolResultBlock {
  type: 'tool_result';
  toolUseId: string;
  /** Flattened to text whether the source was a plain string or content blocks. */
  content: string;
  isError: boolean;
  truncated: boolean;
}

export type TranscriptBlock =
  | TranscriptTextBlock
  | TranscriptThinkingBlock
  | TranscriptToolUseBlock
  | TranscriptToolResultBlock;

export interface TranscriptEvent {
  uuid: string | null;
  /** Source-line digest for fetching a truncated block on demand. */
  sourceKey?: string;
  /** Every other transcript line type (attachments, summaries, ...) collapses to `'other'`. */
  role: 'user' | 'assistant' | 'other';
  timestamp: string | null;
  agentId: string | null;
  sessionId: string | null;
  blocks: TranscriptBlock[];
}

export interface TranscriptBackfill {
  target: TranscriptTarget;
  events: TranscriptEvent[];
  /** Byte offset in the source file immediately after the backfilled region. */
  offset: number;
  /** True when the backfill window was smaller than the whole transcript file. */
  truncated: boolean;
  totalBytes: number;
  /** Byte offset of the first complete line in this window; pass to getTranscriptPage. */
  beforeOffset?: number;
  /**
   * Set when more than half the lines in the backfilled window failed to
   * parse — the transcript format is an unofficial contract, so this is a
   * "the data may be incomplete" signal for the UI rather than a thrown error.
   */
  degraded?: boolean;
}

/** One bounded page preceding `beforeOffset`, oldest event first. */
export interface TranscriptPage {
  events: TranscriptEvent[];
  /** Cursor for the next older page. Zero means the beginning was reached. */
  beforeOffset: number;
  hasOlder: boolean;
  degraded?: boolean;
}
