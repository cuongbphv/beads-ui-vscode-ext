/**
 * The isolated editor that the screenshots and the GIF are taken in.
 *
 * The built extension is copied into a throwaway extensions folder instead of
 * being loaded with `--extensionDevelopmentPath`: that flag puts
 * "[Extension Development Host]" in the title bar, which no user ever sees.
 * The theme is fixed so that images taken on different machines match.
 */
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { downloadAndUnzipVSCode } from '@vscode/test-electron';
import { _electron } from 'playwright';

import { cleanEnv } from './clean-env.mjs';
import { demoAgentEnv, keepAgentsActive } from './fleet-demo-seed.mjs';

const VERSION = process.env.VSCODE_TEST_VERSION ?? '1.105.0';
export const LAUNCH_TIMEOUT = 180_000;

const SETTINGS = {
  'workbench.colorTheme': 'Default Dark Modern',
  'window.autoDetectColorScheme': false,
  'window.autoDetectHighContrast': false,
  'workbench.startupEditor': 'none',
  'workbench.secondarySideBar.defaultVisibility': 'hidden',
  'workbench.tips.enabled': false,
  'chat.commandCenter.enabled': false,
  'extensions.ignoreRecommendations': true,
  'telemetry.telemetryLevel': 'off',
  'update.mode': 'none',
  // Its badge counts the edits in the demo worktrees, and its icon turns into a
  // clock whenever it happens to be refreshing.
  'git.enabled': false,
};
/** Off, or the images would announce whichever `bd` release was current that day. */
const NO_UPDATE_CHECK = { 'beadsDashboard.checkForBdUpdates': false };

/** VS Code opens the Command Palette with Cmd on macOS and Ctrl elsewhere. */
const PALETTE_KEY = process.platform === 'darwin' ? 'Meta+Shift+P' : 'Control+Shift+P';

async function installBuiltExtension(repoRoot, extensionsDir) {
  const manifest = JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8'));
  const target = join(extensionsDir, `${manifest.publisher}.${manifest.name}-${manifest.version}`);
  await mkdir(target, { recursive: true });
  for (const entry of ['package.json', 'dist', 'media', 'README.md', 'LICENSE']) {
    await cp(join(repoRoot, entry), join(target, entry), { recursive: true });
  }
}

/**
 * @param {{ repoRoot: string, workspace: string, size: { width: number, height: number }, videoDir?: string }} options
 */
export async function launchDemoEditor({ repoRoot, workspace, size, videoDir }) {
  console.log(`› resolving VS Code ${VERSION}`);
  const executablePath = await downloadAndUnzipVSCode(VERSION);
  const root = await mkdtemp(join(tmpdir(), 'beads-ui-demo-editor-'));
  const profileDir = join(root, 'profile');
  const extensionsDir = join(root, 'extensions');
  await mkdir(join(profileDir, 'User'), { recursive: true });
  const writeSettings = (settings) =>
    writeFile(join(profileDir, 'User', 'settings.json'), JSON.stringify(settings, null, 2));
  await writeSettings({ ...SETTINGS, ...NO_UPDATE_CHECK });
  await installBuiltExtension(repoRoot, extensionsDir);

  console.log(`› launching an isolated editor on ${workspace}`);
  const stopHeartbeat = keepAgentsActive(workspace);
  const cleanup = async () => {
    stopHeartbeat();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  };
  let app;
  try {
    app = await _electron.launch({
      executablePath,
      timeout: LAUNCH_TIMEOUT,
      ...(videoDir ? { recordVideo: { dir: videoDir, size } } : {}),
      args: [
        `--user-data-dir=${profileDir}`,
        `--extensions-dir=${extensionsDir}`,
        '--disable-workspace-trust',
        '--disable-gpu',
        '--no-sandbox',
        '--skip-welcome',
        '--skip-release-notes',
        '--disable-updates',
        workspace,
      ],
      env: cleanEnv({ BD_JSON_ENVELOPE: '0', ...demoAgentEnv(workspace) }),
    });
    const startedAt = Date.now();
    const window = await app.firstWindow({ timeout: LAUNCH_TIMEOUT });
    window.setDefaultTimeout(60_000);
    await window.locator('.monaco-workbench').waitFor({ state: 'visible' });
    await window.setViewportSize(size).catch(() => {});
    return {
      app,
      window,
      startedAt,
      /** Before photographing the settings page, which should show what a user starts with. */
      showDefaultSettings: () => writeSettings(SETTINGS),
      close: async () => {
        await app.close().catch(() => {});
        await cleanup();
      },
    };
  } catch (error) {
    await app?.close().catch(() => {});
    await cleanup();
    throw error;
  }
}

/** Run a command through the palette, the way a user would. */
export async function runCommand(window, title, { readMs = 0 } = {}) {
  await window.keyboard.press(PALETTE_KEY);
  await window.locator('.quick-input-widget').waitFor({ state: 'visible' });
  await window.locator('.quick-input-box input').fill(`>${title}`);
  await window.locator('.quick-input-list .monaco-list-row').first().waitFor();
  if (readMs > 0) await window.waitForTimeout(readMs);
  await window.keyboard.press('Enter');
  await window.locator('.quick-input-widget').waitFor({ state: 'hidden' }).catch(() => {});
}

export function dashboardFrame(window) {
  return window.frameLocator('iframe.webview').frameLocator('#active-frame');
}
