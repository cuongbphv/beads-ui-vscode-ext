/**
 * Activation.
 *
 * Every degraded state has to be legible: no workspace folder, no Beads database
 * directory, no `bd` on PATH, or a `bd` that runs but refuses. None of them may
 * throw out of `activate()` — that would leave the view container empty with no
 * explanation.
 */
import { homedir } from 'node:os';

import * as vscode from 'vscode';

import { resolveDashboardTab } from '../shared/protocol';
import { ActorResolver } from './actor';
import { BdService } from './bd/BdService';
import { BdUpdater } from './bd-updater';
import { registerCommands } from './commands';
import { FleetService } from './fleet/FleetService';
import { createBeadsNotifier } from './notifications';
import { DashboardPanel } from './panel/DashboardPanel';
import { SnapshotCache } from './snapshot-cache';
import { handoffPath, readHandoffs } from './handoffs';
import { startAgent } from './start-agent';
import { createBeadsStatusBar } from './status-bar';
import { BeadsStore, bindVisibility, type StoreState } from './store';
import { BeadsTreeProvider } from './tree/BeadsTreeProvider';
import { pickBeadsFolder, resolveBeadsFolder } from './workspace';

let store: BeadsStore | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const output = vscode.window.createOutputChannel('Beads Dashboard');
  context.subscriptions.push(output);

  const selected = await resolveBeadsFolder(context.workspaceState, false);
  if (!selected) {
    // The tree's viewsWelcome explains what to do; the command still opens so
    // the user gets a real message rather than "command not found".
    context.subscriptions.push(
      vscode.commands.registerCommand('beadsDashboard.openDashboard', () =>
        vscode.window.showWarningMessage(
          'No Beads database resolves from this workspace. Check `bd context`, `BEADS_DIR`, or run `bd init`.',
        ),
      ),
      vscode.commands.registerCommand('beadsDashboard.showOutput', () => output.show(true)),
      // A bd too old to resolve the workspace also lands here, and updating is its way out.
      vscode.commands.registerCommand('beadsDashboard.updateBd', () => {
        const bd = new BdService({
          cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? homedir(),
          bdPath: vscode.workspace.getConfiguration('beadsDashboard').get<string>('bdPath'),
          log: (message) => output.appendLine(message),
        });
        return new BdUpdater(bd, context.globalState, (message) => output.appendLine(message), () => {}).update();
      }),
    );
    output.appendLine('No workspace folder resolves to a valid Beads database — staying idle.');
    return;
  }

  const { folder } = selected;
  output.appendLine(`Beads workspace: ${folder.uri.fsPath}`);
  output.appendLine(`Beads database directory: ${selected.context.beads_dir}${selected.context.is_redirected ? ' (redirected)' : ''}`);

  const cache = context.storageUri && new SnapshotCache(
    context.storageUri.fsPath,
    { extensionVersion: String(context.extension.packageJSON.version), beadsDir: selected.context.beads_dir ?? '' },
    (message) => output.appendLine(message),
  );
  store = new BeadsStore(folder, output, cache);
  context.subscriptions.push(store);
  await store.restore();
  // Started before any view exists: a visible view probes for changes at once,
  // and that would be one more bd process in front of the data itself.
  const firstLoad = store.refresh();

  const updater = new BdUpdater(
    store.bd, context.globalState, (message) => output.appendLine(message), () => store?.reloadWithNewBd(),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('beadsDashboard.updateBd', () => updater.update()),
  );

  // Fleet is a parallel data source, never a `bd` operation, so it gets its
  // own service rather than folding into BeadsStore — see FleetService's own
  // header doc for why it is allowed to spawn processes at all.
  const fleetService = new FleetService(folder.uri.fsPath, (message) => output.appendLine(message));
  context.subscriptions.push(fleetService);

  const actor = new ActorResolver(folder.uri.fsPath);
  const tree = new BeadsTreeProvider(store, actor, 'plan');
  const mineTree = new BeadsTreeProvider(store, actor, 'mine');
  context.subscriptions.push(
    actor,
    tree,
    mineTree,
    actor.onDidChange(() => {
      tree.refresh();
      mineTree.refresh();
    }),
  );
  // Fire-and-forget: the identity probe shells out to git, and the tree is
  // useful before it lands.
  void actor.resolve();

  // "Needs You" is declared first in package.json, so it sits on top.
  const mineView = vscode.window.createTreeView('beadsDashboard.needsYou', {
    treeDataProvider: mineTree,
  });
  const treeView = vscode.window.createTreeView('beadsDashboard.tree', {
    treeDataProvider: tree,
    showCollapseAll: true,
  });
  context.subscriptions.push(mineView, treeView);

  // Live refresh is paid for by whoever is looking: each view holds the store's
  // poll gate open only while it is actually on screen.
  for (const view of [mineView, treeView]) {
    context.subscriptions.push(
      bindVisibility(store, {
        get visible() {
          return view.visible;
        },
        onDidChange: (listener) => view.onDidChangeVisibility(() => listener()),
      }),
    );
  }

  const openDashboard = (id?: string): void => {
    // `.get<string>` rather than `.get<DashboardTab>`: the value on disk is
    // whatever a past version of this extension (or a hand-edited settings
    // file) put there, not something the current build's type can vouch for.
    // `resolveDashboardTab` is what turns that into a tab this build can
    // actually render — e.g. a leftover `'graph'` from before Graph merged
    // into Roadmap falls back to `'roadmap'` instead of reaching the webview.
    const rawTab = vscode.workspace
      .getConfiguration('beadsDashboard')
      .get<string>('defaultTab', 'overview');
    const defaultTab = resolveDashboardTab(rawTab);

    const panel = DashboardPanel.show(context, store!, fleetService, {
      revealBead,
      bdUpdateStatus: () => updater.status(),
      updateBd: () => updater.update(),
      listHandoffs: () => readHandoffs(folder.uri.fsPath),
      openHandoff: async (file) => {
        const path = await handoffPath(folder.uri.fsPath, file);
        await vscode.window.showTextDocument(vscode.Uri.file(path), { viewColumn: vscode.ViewColumn.Beside });
      },
      startAgent: (id, agent) => startAgent(folder.uri.fsPath, agent, id),
    }, defaultTab);
    if (id) panel.focus(id);
  };

  /**
   * Selecting an issue in the webview highlights it in the sidebar too. The plan
   * view is exhaustive, so it is tried first; "Needs You" only ever holds a
   * subset, and revealing there would scroll a view the issue may not be in.
   */
  const revealBead = (id: string): void => {
    const planNode = tree.nodeFor(id);
    if (planNode) {
      void treeView.reveal(planNode, { select: true, focus: false, expand: true });
      return;
    }
    const mineNode = mineTree.nodeFor(id);
    if (mineNode) void mineView.reveal(mineNode, { select: true, focus: false, expand: true });
  };

  /**
   * Switching the tracked folder rebuilds the store, the tree and the panel, so
   * it is done by reloading the window rather than by re-threading every
   * reference — the choice is remembered, so the reload lands on it.
   */
  const selectFolder = async (): Promise<void> => {
    const picked = await pickBeadsFolder(context.workspaceState, selected);
    if (!picked) return;

    const choice = await vscode.window.showInformationMessage(
      `Track beads in ${picked.folder.name} (${picked.context.beads_dir})?`,
      { detail: 'The window reloads so every view picks up the new folder.', modal: true },
      'Reload Window',
    );
    if (choice === 'Reload Window') {
      await vscode.commands.executeCommand('workbench.action.reloadWindow');
    }
  };

  context.subscriptions.push(
    ...registerCommands({
      store,
      output,
      openDashboard,
      panel: () => DashboardPanel.active,
      selectFolder,
    }),
  );

  // Keep the view container's title badge honest about how much is actionable.
  const showState = (state: StoreState): void => {
    const ready = state.snapshot?.readyIds.length ?? 0;
    treeView.badge = ready > 0 ? { value: ready, tooltip: `${ready} issue(s) ready` } : undefined;
    treeView.description = state.error ? 'bd unavailable' : undefined;
  };
  showState(store.current);
  context.subscriptions.push(store.onDidChange(showState));

  // Same affordance as the tree badge, but visible without the sidebar open.
  context.subscriptions.push(createBeadsStatusBar(store, vscode));

  // Opt-in toasts (`beadsDashboard.notifications`, default off): a gate opens,
  // or an issue assigned to `actor.current` becomes blocked. Wired before the
  // first load can land, so whatever that loads is the session's baseline
  // snapshot, never something to toast about.
  context.subscriptions.push(
    createBeadsNotifier(store, vscode, {
      getIdentity: () => actor.current,
      openDashboard,
    }),
  );

  // Not awaited: VS Code holds the first command back until activation ends, so
  // "Open Dashboard" would wait for bd before it could show even a saved board.
  void firstLoad.then((state) => {
    void updater.notifyIfAvailable();
    return reportFirstLoad(state, output, openDashboard);
  });
}

async function reportFirstLoad(
  state: StoreState,
  output: vscode.OutputChannel,
  openDashboard: () => void,
): Promise<void> {
  if (state.error) {
    // A first-run failure is worth interrupting for: nothing will work until
    // it is fixed, and the message names the fix.
    const action = state.error.kind === 'bd-not-found' ? 'Open Settings'
      : state.error.kind === 'schema-mismatch' ? 'Show Steps' : 'Show Log';
    const message = state.error.schema
      ? `the database is at schema v${state.error.schema.database}, but this bd needs v${state.error.schema.required}.`
      : state.error.message;
    const choice = await vscode.window.showErrorMessage(`Beads: ${message}`, action);
    if (choice === 'Open Settings') {
      await vscode.commands.executeCommand('workbench.action.openSettings', 'beadsDashboard.bdPath');
    } else if (choice === 'Show Steps') {
      openDashboard();
    } else if (choice === 'Show Log') {
      output.show(true);
    }
  } else {
    output.appendLine(`Loaded ${state.snapshot?.beads.length ?? 0} issues.`);
  }
}

export function deactivate(): void {
  store?.dispose();
  store = undefined;
}
