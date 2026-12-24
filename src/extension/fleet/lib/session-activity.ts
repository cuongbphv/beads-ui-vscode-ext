/**
 * What one transcript says about issues and about other agents: the `bd`
 * commands it ran, and the messages it sent and received.
 *
 * Fed one JSONL line at a time and keeps only the extracted facts, so a
 * transcript of any size costs a small, bounded amount of memory. Pure: the
 * file reading lives in `ActivityScanner`.
 *
 * Shapes below were measured on Claude Code transcripts: a message a worker
 * sends back is stored in its parent's transcript as `<agent-message
 * from="<agentId>">`, and a finished worker's answer as a
 * `<task-notification>` holding a `<result>`. The Codex branch follows the
 * rollout records already covered by this repository's fixtures.
 * [Unverified] against a live Codex multi-agent session.
 */
import type { FleetIssueAction, FleetIssueRef, FleetMessage } from '../../../shared/fleet';
import { issuesInCommand } from './bd-commands';

/** Enough to recognise a message in a list; the transcript has the full text. */
export const MESSAGE_TEXT_CAP = 400;
const MAX_MESSAGES = 200;
const MAX_ISSUES = 100;
const MAX_PENDING = 500;

/** A message whose endpoints are still written the way the transcript wrote them. */
export interface RawMessage {
  id: string;
  kind: FleetMessage['kind'];
  at: string | null;
  /** `self` is the agent whose transcript this is. */
  from: string;
  to: string;
  text: string;
  truncated: boolean;
  failure?: string;
}

interface PendingCommand {
  issues: { id: string; action: FleetIssueAction }[];
  at: string | null;
}

/** Cheap test for lines worth parsing; everything else is skipped unread. */
const RELEVANT = /\bbd(?:\.exe)?\s|SendMessage|send_message|spawn_agent|followup_task|<agent-message|<task-notification|"Agent"|"Task"/;
/** Results matter only while a command or spawn is waiting for one. */
const RESULT = /tool_result|function_call_output/;

export class SessionActivity {
  private readonly issueRefs = new Map<string, FleetIssueRef>();
  private readonly messageLog = new Map<string, RawMessage>();
  /** Commands and spawns waiting for the result that says whether they worked. */
  private readonly pendingCommands = new Map<string, PendingCommand>();
  private readonly pendingSpawns = new Map<string, RawMessage>();

  get issues(): FleetIssueRef[] {
    return [...this.issueRefs.values()];
  }

  get messages(): RawMessage[] {
    return [...this.messageLog.values()];
  }

  addLine(line: string): void {
    const waiting = this.pendingCommands.size > 0 || this.pendingSpawns.size > 0;
    if (!RELEVANT.test(line) && !(waiting && RESULT.test(line))) return;
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return; // A partly written or malformed line carries no evidence.
    }
    if (!record || typeof record !== 'object') return;
    const at = typeof record.timestamp === 'string' ? record.timestamp : null;
    if (record.type === 'response_item') this.addCodexItem(objectOf(record.payload), at);
    else if (record.type === 'attachment') this.addInjected(objectOf(record.attachment).prompt, at);
    else this.addClaudeRecord(record, at);
  }

  private addClaudeRecord(record: Record<string, unknown>, at: string | null): void {
    const content = objectOf(record.message).content;
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }]
      : Array.isArray(content) ? content.map(objectOf) : [];
    for (const block of blocks) {
      if (block.type === 'tool_use' && typeof block.id === 'string') {
        this.addClaudeToolUse(block.id, block.name, objectOf(block.input), at);
      } else if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        const agentId = objectOf(record.toolUseResult).agentId;
        this.settle(block.tool_use_id, block.is_error === true, typeof agentId === 'string' ? agentId : undefined);
      } else if (block.type === 'text' && record.type === 'user') {
        this.addInjected(block.text, at);
      }
    }
  }

  private addClaudeToolUse(id: string, name: unknown, input: Record<string, unknown>, at: string | null): void {
    if (typeof input.command === 'string') this.addCommand(id, input.command, at);
    else if (name === 'SendMessage' && typeof input.to === 'string' && typeof input.message === 'string') {
      this.addMessage({ id, kind: 'message', at, from: 'self', to: input.to, ...capText(input.message) });
    } else if ((name === 'Agent' || name === 'Task') && typeof input.prompt === 'string') {
      const label = typeof input.description === 'string' ? input.description : 'new worker';
      bound(this.pendingSpawns, MAX_PENDING).set(id, {
        id, kind: 'assignment', at, from: 'self', to: label, ...capText(input.prompt),
      });
    }
  }

  /** Text the harness put into the conversation on another agent's behalf. */
  private addInjected(value: unknown, at: string | null): void {
    if (typeof value !== 'string') return;
    for (const element of elements(value, '<agent-message from="', '</agent-message>')) {
      const [from, afterName] = splitOnce(element, '"');
      const [, body] = splitOnce(afterName, '>');
      if (!from || !body) continue;
      const text = body.trim();
      // A queued message is stored once as an attachment and again on delivery.
      this.addMessage({ id: `in:${from}:${digest(text)}`, kind: 'message', at, from, to: 'self', ...capText(text) });
    }
    for (const body of elements(value, '<task-notification>', '</task-notification>')) {
      const from = tag(body, 'task-id');
      const status = tag(body, 'status');
      // Background shell commands use the same envelope; only agents hand back a result.
      const result = tag(body, 'result');
      if (!from || result === undefined) continue;
      this.addMessage({
        id: `result:${from}:${digest(result)}`, kind: 'result', at, from, to: 'self', ...capText(result),
        ...(status && status !== 'completed' ? { failure: status } : {}),
      });
    }
  }

  private addCodexItem(payload: Record<string, unknown>, at: string | null): void {
    const id = typeof payload.call_id === 'string' ? payload.call_id : undefined;
    if (!id) return;
    if (payload.type === 'function_call_output') {
      const output = typeof payload.output === 'string' ? payload.output : JSON.stringify(payload.output ?? '');
      const exit = /exit(?:ed with)?[ _]code["\s:]*(-?\d+)/i.exec(output);
      this.settle(id, exit !== null && exit[1] !== '0');
      return;
    }
    if (payload.type !== 'function_call' || typeof payload.arguments !== 'string') return;
    let args: Record<string, unknown>;
    try {
      args = objectOf(JSON.parse(payload.arguments));
    } catch {
      return;
    }
    const command = args.cmd ?? args.command;
    if (typeof command === 'string') this.addCommand(id, command, at);
    else if (Array.isArray(command)) this.addCommand(id, String(command.at(-1) ?? ''), at);
    else if (typeof args.message === 'string') {
      const spawn = payload.name === 'spawn_agent';
      const to = spawn ? args.task_name : args.target;
      if (typeof to !== 'string' || (!spawn && payload.name !== 'send_message' && payload.name !== 'followup_task')) return;
      const opaque = args.message.length >= 80 && /^gAAAA[A-Za-z0-9+/_=-]+$/.test(args.message);
      this.addMessage({
        id, kind: spawn ? 'assignment' : 'message', at, from: 'self', to,
        ...capText(opaque ? 'Codex stored this message encrypted, so its text is not available.' : args.message),
      });
    }
  }

  private addCommand(id: string, command: string, at: string | null): void {
    const issues = issuesInCommand(command);
    if (issues.length > 0) bound(this.pendingCommands, MAX_PENDING).set(id, { issues, at });
  }

  /** A command counts once its result is in and is not an error: a refused claim is no link. */
  private settle(id: string, failed: boolean, agentId?: string): void {
    const spawn = this.pendingSpawns.get(id);
    if (spawn) {
      this.pendingSpawns.delete(id);
      if (!failed) this.addMessage({ ...spawn, to: agentId ?? spawn.to });
    }
    const command = this.pendingCommands.get(id);
    if (!command) return;
    this.pendingCommands.delete(id);
    if (failed) return;
    for (const { id: issueId, action } of command.issues) {
      const known = this.issueRefs.get(issueId);
      // Notes written after a claim do not undo it; only another claim or a close does.
      const kept = known && action === 'updated' ? known.action : action;
      this.issueRefs.delete(issueId);
      bound(this.issueRefs, MAX_ISSUES).set(issueId, { id: issueId, action: kept, at: command.at });
    }
  }

  private addMessage(message: RawMessage): void {
    if (this.messageLog.has(message.id)) return;
    bound(this.messageLog, MAX_MESSAGES).set(message.id, message);
  }
}

/** Drop the oldest entry once `map` is full, then hand it back for the insert. */
function bound<K, V>(map: Map<K, V>, max: number): Map<K, V> {
  if (map.size >= max) map.delete(map.keys().next().value as K);
  return map;
}

function objectOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

/**
 * The text between each `open` and the next `close`. Searches by index rather
 * than with a lazy pattern, which rescans the text for every unclosed `open`.
 */
function* elements(value: string, open: string, close: string): Generator<string> {
  let from = 0;
  for (;;) {
    const start = value.indexOf(open, from);
    const end = start < 0 ? -1 : value.indexOf(close, start + open.length);
    if (end < 0) return;
    yield value.slice(start + open.length, end);
    from = end + close.length;
  }
}

function splitOnce(value: string, separator: string): [string, string] {
  const at = value.indexOf(separator);
  return at < 0 ? [value, ''] : [value.slice(0, at), value.slice(at + separator.length)];
}

function tag(body: string, name: string): string | undefined {
  for (const text of elements(body, `<${name}>`, `</${name}>`)) return text.trim();
  return undefined;
}

function capText(value: string): { text: string; truncated: boolean } {
  const text = value.trim();
  if (text.length <= MESSAGE_TEXT_CAP) return { text, truncated: false };
  return { text: `${text.slice(0, MESSAGE_TEXT_CAP).trimEnd()}…`, truncated: true };
}

/** FNV-1a: enough to tell two messages from one sender apart, with no crypto import. */
export function digest(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index++) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193);
  }
  return (hash >>> 0).toString(36);
}
