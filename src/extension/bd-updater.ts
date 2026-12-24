/**
 * Finds newer bd releases and, once the user confirms, runs the update command
 * in a visible terminal. It never migrates a database: that stays a separate
 * decision, made from the dashboard's schema notice.
 */
import * as vscode from 'vscode';

import type { BdUpdateStatus } from '../shared/types';
import { toRpcError } from './store';
import type { BdService } from './bd/BdService';
import { detectInstall, fetchLatest, UPDATE_COMMANDS, type InstallMethod } from './bd/install';
import { isNewer, sameMinor } from './bd/version';

const LATEST_KEY = 'beadsDashboard.latestBd';
const NOTIFIED_KEY = 'beadsDashboard.notifiedBd';
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** After a failed background check: long enough not to retry on every tab switch while offline. */
const FAILURE_BACKOFF_MS = 60 * 60 * 1000;
const DOCS = 'https://github.com/gastownhall/beads/blob/main/docs/getting-started';
const UPGRADE_GUIDE = `${DOCS}/upgrading.md`;
const INSTALL_GUIDE = `${DOCS}/installation.md`;

interface CachedLatest {
  version: string;
  method: InstallMethod;
  checkedAt: number;
}

const openUrl = (url: string) => vscode.env.openExternal(vscode.Uri.parse(url));

export class BdUpdater {
  private updating = false;
  private lastFailure = -Infinity;

  constructor(
    private readonly bd: BdService,
    private readonly memory: vscode.Memento,
    private readonly log: (message: string) => void,
    /** Called when a different bd is in place, so the views read through it. */
    private readonly onUpdated: () => void,
  ) {}

  /**
   * What the dashboard shows. The network is asked at most once a day, and not
   * at all with `beadsDashboard.checkForBdUpdates` off; `force` is the user asking.
   */
  async status(force = false): Promise<BdUpdateStatus> {
    const [current, method] = await Promise.all([this.currentVersion(), detectInstall(this.bd.executable)]);
    const latest = await this.latest(method, force);
    return { current, ...(latest ? { latest } : {}), updateAvailable: isNewer(latest, current) };
  }

  /** Background check: one toast per release, and silence on any failure. */
  async notifyIfAvailable(): Promise<void> {
    try {
      const { current, latest, updateAvailable } = await this.status();
      if (!updateAvailable || this.memory.get(NOTIFIED_KEY) === latest) return;
      await this.memory.update(NOTIFIED_KEY, latest);
      const choice = await vscode.window.showInformationMessage(
        `bd ${latest} is available. You have ${current}.`, 'Update…', 'Release Notes',
      );
      if (choice === 'Update…') await this.update();
      else if (choice === 'Release Notes') await openUrl(`https://github.com/gastownhall/beads/releases/tag/v${latest}`);
    } catch (error) {
      this.log(`bd update check failed: ${toRpcError(error).message}`);
    }
  }

  /** Check now, confirm, update, then verify what actually runs afterwards. */
  async update(): Promise<void> {
    if (this.updating) return;
    this.updating = true;
    try {
      await this.checkAndUpdate();
    } catch (error) {
      const { kind, message } = toRpcError(error);
      this.log(`bd update failed: ${message}`);
      const guide = kind === 'bd-not-found' ? 'Install Guide' : 'Upgrade Guide';
      const choice = await vscode.window.showErrorMessage(`bd update: ${message}`, guide);
      if (choice) await openUrl(kind === 'bd-not-found' ? INSTALL_GUIDE : UPGRADE_GUIDE);
    } finally {
      this.updating = false;
    }
  }

  private async checkAndUpdate(): Promise<void> {
    const { current, latest, updateAvailable } = await this.status(true);
    if (!latest || !updateAvailable) {
      void vscode.window.showInformationMessage(`You have bd ${current}. The latest release is ${latest}.`);
      return;
    }

    const command = UPDATE_COMMANDS[await detectInstall(this.bd.executable)];
    const run = command ? 'Update bd' : 'Open Upgrade Guide';
    const choice = await vscode.window.showWarningMessage(
      `Update bd from ${current} to ${latest}?`,
      { modal: true, detail: confirmation(current, latest, command) },
      run,
      ...(command ? ['Read the Guide'] : []),
    );
    if (!choice) return;
    if (choice !== 'Update bd' || !command) {
      await openUrl(UPGRADE_GUIDE);
      return;
    }

    const exitCode = await runInTerminal(command);
    const installed = await this.currentVersion();
    this.log(`${command} exited with ${exitCode ?? 'no code'}; bd is ${installed}`);
    if (installed !== current) {
      this.onUpdated();
      void vscode.window.showInformationMessage(`bd is now ${installed}.`);
    } else {
      const picked = await vscode.window.showWarningMessage(
        exitCode === 0
          ? `The update finished, but the dashboard still runs bd ${current}. Check which bd it uses.`
          : `bd was not updated. The terminal shows why. The dashboard still runs bd ${current}.`,
        'Open Settings', 'Upgrade Guide',
      );
      if (picked === 'Open Settings') {
        await vscode.commands.executeCommand('workbench.action.openSettings', 'beadsDashboard.bdPath');
      } else if (picked) await openUrl(UPGRADE_GUIDE);
    }
  }

  private async currentVersion(): Promise<string> {
    const reply = await this.bd.json<{ version?: unknown }>(['version']);
    return typeof reply?.version === 'string' ? reply.version : 'unknown';
  }

  private async latest(method: InstallMethod, force: boolean): Promise<string | undefined> {
    if (!force && !vscode.workspace.getConfiguration('beadsDashboard').get<boolean>('checkForBdUpdates', true)) {
      return undefined;
    }
    const cached = this.memory.get<CachedLatest>(LATEST_KEY);
    const fresh = cached?.method === method && Date.now() - cached.checkedAt < CHECK_INTERVAL_MS;
    if (!force) {
      if (fresh) return cached.version;
      if (Date.now() - this.lastFailure < FAILURE_BACKOFF_MS) return undefined;
    }
    let version: string;
    try {
      version = await fetchLatest(method);
    } catch (error) {
      if (force) throw error;
      this.lastFailure = Date.now();
      this.log(`bd update check failed: ${toRpcError(error).message}`);
      return undefined;
    }
    await this.memory.update(LATEST_KEY, { version, method, checkedAt: Date.now() } satisfies CachedLatest);
    return version;
  }
}

function confirmation(current: string, latest: string, command: string | undefined): string {
  const lines = ['Stop agents and other programs that use bd first.'];
  if (!sameMinor(current, latest)) {
    lines.push(
      'This release may need a one-way database migration. bd then refuses to open the database until you run it, and older bd versions cannot open it afterwards.',
      'Before you update:\n1. If the database syncs with a remote, sync it with your current bd.\n2. Copy the .beads folder to a place outside the project.\n3. Plan to update every other bd that uses this database.',
    );
  }
  lines.push(command
    ? `This runs in a terminal:\n${command}`
    : 'The dashboard could not tell how this bd was installed. The guide has the command for each method.');
  return lines.join('\n\n');
}

/** Resolves with the exit code, or undefined when the terminal was closed early. */
async function runInTerminal(command: string): Promise<number | undefined> {
  const task = new vscode.Task(
    { type: 'shell' }, vscode.TaskScope.Global, 'Update bd', 'Beads', new vscode.ShellExecution(command), [],
  );
  task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, focus: true };
  const ended: vscode.Disposable[] = [];
  try {
    return await new Promise<number | undefined>((resolve, reject) => {
      let execution: vscode.TaskExecution | undefined;
      const ours = (candidate: vscode.TaskExecution) => candidate === execution || candidate.task.name === task.name;
      ended.push(
        vscode.tasks.onDidEndTaskProcess((event) => { if (ours(event.execution)) resolve(event.exitCode); }),
        // Also fires when no process ever started, where the event above does not.
        vscode.tasks.onDidEndTask((event) => { if (ours(event.execution)) setTimeout(() => resolve(undefined), 500); }),
      );
      vscode.tasks.executeTask(task).then((started) => { execution = started; }, reject);
    });
  } finally {
    for (const disposable of ended) disposable.dispose();
  }
}
