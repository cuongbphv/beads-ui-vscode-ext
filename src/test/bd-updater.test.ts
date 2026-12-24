/** The update flow: when it asks, what it runs, and how it reports the result. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const editor = vi.hoisted(() => ({
  enabled: true,
  exitCode: 0 as number | undefined,
  ran: [] as string[],
  answer: undefined as string | undefined,
  endProcess: undefined as ((event: unknown) => void) | undefined,
  onRun: () => {},
}));
const install = vi.hoisted(() => ({ detectInstall: vi.fn(), fetchLatest: vi.fn() }));

vi.mock('../extension/bd/install', async (original) => ({ ...(await original<object>()), ...install }));
vi.mock('vscode', () => {
  const ask = () => vi.fn(async () => editor.answer);
  return {
    window: { showInformationMessage: ask(), showWarningMessage: ask(), showErrorMessage: ask() },
    workspace: { getConfiguration: () => ({ get: () => editor.enabled }) },
    env: { openExternal: vi.fn() },
    commands: { executeCommand: vi.fn() },
    Uri: { parse: (url: string) => url },
    EventEmitter: class {},
    TaskScope: { Global: 1 },
    TaskRevealKind: { Always: 1 },
    ShellExecution: class { constructor(readonly commandLine: string) {} },
    Task: class { constructor(_d: unknown, _s: unknown, readonly name: string, _src: string, readonly execution: { commandLine: string }) {} },
    tasks: {
      onDidEndTaskProcess: (listener: (event: unknown) => void) => { editor.endProcess = listener; return { dispose: () => {} }; },
      onDidEndTask: () => ({ dispose: () => {} }),
      executeTask: async (task: { execution: { commandLine: string } }) => {
        editor.ran.push(task.execution.commandLine);
        editor.onRun();
        const execution = { task };
        queueMicrotask(() => editor.endProcess?.({ execution, exitCode: editor.exitCode }));
        return execution;
      },
    },
  };
});

const vscode = await import('vscode');
const { BdUpdater } = await import('../extension/bd-updater');
const { BdError } = await import('../extension/bd/BdService');

let installed: string;
let memory: Map<string, unknown>;
const onUpdated = vi.fn();

function updater(json: () => Promise<unknown> = async () => ({ version: installed })) {
  return new BdUpdater(
    { executable: 'bd', json } as never,
    { get: (key: string) => memory.get(key), update: async (key: string, value: unknown) => void memory.set(key, value) } as never,
    () => {},
    onUpdated,
  );
}
const modal = () => vi.mocked(vscode.window.showWarningMessage).mock.calls[0] as unknown as [string, { detail: string }, ...string[]];

beforeEach(() => {
  vi.clearAllMocks();
  installed = '1.3.4';
  memory = new Map();
  Object.assign(editor, { enabled: true, exitCode: 0, ran: [], answer: undefined, onRun: () => {} });
  install.detectInstall.mockResolvedValue('homebrew');
  install.fetchLatest.mockResolvedValue('1.4.2');
});

describe('BdUpdater.update', () => {
  it('warns about the migration, runs the installer command and refreshes', async () => {
    editor.answer = 'Update bd';
    editor.onRun = () => { installed = '1.4.2'; };
    await updater().update();
    expect(modal()[0]).toBe('Update bd from 1.3.4 to 1.4.2?');
    expect(modal()[1].detail).toMatch(/one-way database migration[\s\S]*Copy the \.beads folder[\s\S]*brew upgrade beads/);
    expect(editor.ran).toEqual(['brew upgrade beads']);
    expect(onUpdated).toHaveBeenCalledOnce();
  });

  it('runs nothing without confirmation, and leaves the migration out of a patch update', async () => {
    installed = '1.4.1';
    await updater().update();
    expect(modal()[1].detail).not.toContain('migration');
    expect(editor.ran).toEqual([]);
  });

  it('opens the guide instead of guessing a command for an unknown install', async () => {
    install.detectInstall.mockResolvedValue('other');
    editor.answer = 'Open Upgrade Guide';
    await updater().update();
    expect(editor.ran).toEqual([]);
    expect(vscode.env.openExternal).toHaveBeenCalledWith(expect.stringContaining('upgrading.md'));
  });

  it.each([[0, 'still runs bd 1.3.4'], [1, 'was not updated']])(
    'exit %s with the old bd still in place is not reported as a success', async (exitCode, text) => {
      editor.answer = 'Update bd';
      editor.exitCode = exitCode;
      await updater().update();
      expect(vi.mocked(vscode.window.showWarningMessage).mock.calls[1][0]).toContain(text);
      expect(onUpdated).not.toHaveBeenCalled();
    });

  it('says so when there is nothing newer, and when bd is missing', async () => {
    installed = '1.4.2';
    await updater().update();
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('You have bd 1.4.2. The latest release is 1.4.2.');

    await updater(async () => { throw new BdError({ kind: 'bd-not-found', message: 'Could not run "bd".' }); }).update();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('Could not run'), 'Install Guide');
  });
});

describe('BdUpdater background check', () => {
  it('announces a release once and asks the network once a day', async () => {
    await updater().notifyIfAvailable();
    await updater().notifyIfAvailable();
    expect(vscode.window.showInformationMessage).toHaveBeenCalledOnce();
    expect(install.fetchLatest).toHaveBeenCalledOnce();
  });

  it('stays off the network when disabled, except when the user asks', async () => {
    editor.enabled = false;
    expect(await updater().status()).toEqual({ current: '1.3.4', updateAvailable: false });
    expect(install.fetchLatest).not.toHaveBeenCalled();
    await updater().update();
    expect(install.fetchLatest).toHaveBeenCalledOnce();
  });

  it('is silent offline and does not retry on every call', async () => {
    install.fetchLatest.mockRejectedValue(new Error('offline'));
    const offline = updater();
    await offline.notifyIfAvailable();
    expect(await offline.status()).toEqual({ current: '1.3.4', updateAvailable: false });
    expect(install.fetchLatest).toHaveBeenCalledOnce();
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });
});
