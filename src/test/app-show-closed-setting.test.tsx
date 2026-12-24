// @vitest-environment jsdom

/** `beadsDashboard.showClosed` against a panel state that really stores what `App` persists. */
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const panel = vi.hoisted(() => ({
  state: undefined as { query?: { includeClosed?: boolean } } | undefined,
  listeners: new Set<(event: unknown) => void>(),
}));

vi.mock('../webview/bridge/rpc', () => ({
  restore: () => panel.state,
  persist: (state: object) => { panel.state = state; },
  signalReady: () => {},
  onHostEvent: (listener: (event: unknown) => void) => {
    panel.listeners.add(listener);
    return () => panel.listeners.delete(listener);
  },
  call: () => new Promise(() => undefined),
  asRpcError: (error: unknown) => ({ kind: 'unknown', message: String(error) }),
}));

import { App } from '../webview/App';
import { installResizeObserver } from './support/dom-harness';

let root: ReturnType<typeof createRoot>;
const emit = (event: object) => act(async () => { for (const listener of [...panel.listeners]) listener({ kind: 'event', ...event }); });
const open = () => act(async () => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  root.render(createElement(App));
});

beforeAll(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true; });
beforeEach(() => {
  installResizeObserver();
  panel.state = undefined;
  panel.listeners.clear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

it('applies the setting to a new panel, even when it has drawn again before the setting arrives', async () => {
  await open();
  await emit({ name: 'setTab', tab: 'board' });
  await emit({ name: 'settings', settings: { showClosed: false } });
  expect(panel.state?.query?.includeClosed).toBe(false);
});

it('keeps the filter a reopened panel already had, until the setting is changed', async () => {
  panel.state = { query: { includeClosed: true } };
  await open();
  await emit({ name: 'settings', settings: { showClosed: false } });
  expect(panel.state?.query?.includeClosed).toBe(true);
  await emit({ name: 'settings', settings: { showClosed: false } });
  expect(panel.state?.query?.includeClosed).toBe(false);
});
