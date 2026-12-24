import { beforeEach, describe, expect, it, vi } from 'vitest';

const terminal = { show: vi.fn(), sendText: vi.fn() };
const createTerminal = vi.fn((_options: object) => terminal);
vi.mock('vscode', () => ({ window: { createTerminal } }));

const { agentCommand, startAgent } = await import('../extension/start-agent');

beforeEach(() => vi.clearAllMocks());

describe('startAgent', () => {
  it('types the command in the workspace without running it', () => {
    startAgent('/work', 'codex', 'shop-1.2');
    expect(createTerminal).toHaveBeenCalledWith({ name: 'Codex: shop-1.2', cwd: '/work' });
    expect(terminal.show).toHaveBeenCalled();
    expect(terminal.sendText).toHaveBeenCalledExactlyOnceWith(agentCommand('codex', 'shop-1.2'), false);
  });

  it('names the issue, how to read it and how to claim it', () => {
    const command = agentCommand('claude', 'shop-1');
    expect(command).toMatch(/^claude "[^"$`!%\\\r\n]*"$/);
    expect(command).toContain('bd show shop-1');
    expect(command).toContain('bd update shop-1 --claim');
  });

  it.each(['a"; rm -rf x', 'a b', 'a\nb', '$(x)', '`x`', '%PATH%', '-rf', ''])('opens nothing for the id %j', (id) => {
    expect(() => startAgent('/work', 'claude', id)).toThrow(/command line/);
    expect(createTerminal).not.toHaveBeenCalled();
  });
});
