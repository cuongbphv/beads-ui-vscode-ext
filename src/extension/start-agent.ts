/**
 * "Work on this with an agent": a terminal with the command typed in, not run.
 * The user reads it, edits it if they like, and presses Enter.
 */
import * as vscode from 'vscode';

import type { AgentProvider } from '../shared/protocol';

const NAMES: Record<AgentProvider, string> = { claude: 'Claude Code', codex: 'Codex' };

/**
 * An id bd could have made and no shell gives a meaning to. The id is the only
 * part of the command that comes from the database, so this is what keeps a
 * crafted issue from putting its own command on the line.
 */
const PLAIN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** One line, double-quoted, free of `$`, `!`, `%` and backticks: it reads the same in sh, PowerShell and cmd. */
export function agentCommand(agent: AgentProvider, id: string): string {
  if (!PLAIN_ID.test(id)) throw new Error(`${id} cannot be put on a command line.`);
  return `${agent} "Work on beads issue ${id}. Read it with bd show ${id}, then claim it with bd update ${id} --claim before you start."`;
}

export function startAgent(cwd: string, agent: AgentProvider, id: string): void {
  const command = agentCommand(agent, id);
  const terminal = vscode.window.createTerminal({ name: `${NAMES[agent]}: ${id}`, cwd });
  terminal.show();
  terminal.sendText(command, false);
}
