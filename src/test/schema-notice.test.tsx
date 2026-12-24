// @vitest-environment jsdom

/** The dashboard when bd refuses the database over its schema version. */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const bridge = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; params: unknown }>,
  listeners: [] as Array<(event: unknown) => void>,
}));

vi.mock('../webview/bridge/rpc', () => ({
  restore: () => undefined,
  persist: () => {},
  signalReady: () => {},
  onHostEvent: (listener: (event: unknown) => void) => {
    bridge.listeners.push(listener);
    return () => {};
  },
  call: (method: string, params: unknown) => {
    bridge.calls.push({ method, params });
    return method === 'copyText' ? Promise.resolve({ ok: true }) : new Promise(() => undefined);
  },
  asRpcError: (error: unknown) => error,
}));

import { App } from '../webview/App';
import { installResizeObserver } from './support/dom-harness';

let root: Root | undefined;
let container: HTMLElement;

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(async () => {
  installResizeObserver();
  bridge.calls.length = 0;
  bridge.listeners.length = 0;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(createElement(App)));
});
afterEach(async () => {
  await act(async () => root?.unmount());
  container.remove();
});

async function refuse(database: number, required: number): Promise<void> {
  const error = { kind: 'schema-mismatch', message: 'raw bd text', schema: { database, required } };
  await act(async () => bridge.listeners.forEach((listener) => listener({ kind: 'event', name: 'error', error })));
}

function button(text: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === text);
}

describe('schema notice', () => {
  it('explains a pending migration and only ever copies the command', async () => {
    await refuse(66, 74);
    const notice = container.querySelector('[role="alert"]');
    expect(notice?.textContent).toContain('needs a schema migration');
    expect(notice?.textContent).toMatch(/v66.*v74/);
    expect(notice?.textContent).toContain('one-way');
    expect(container.textContent).not.toContain('No data from bd yet');

    await act(async () => button('Copy command')?.click());
    expect(bridge.calls).toEqual([{ method: 'copyText', params: { text: 'bd migrate schema' } }]);

    await act(async () => button('Check again')?.click());
    expect(bridge.calls.at(-1)?.method).toBe('getSnapshot');
  });

  it('offers no migration when the database is newer than bd', async () => {
    await refuse(74, 66);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('newer than your bd');
    expect(container.textContent).not.toContain('bd migrate schema');
    expect(button('Copy command')).toBeUndefined();
    await act(async () => button('Update bd')?.click());
    expect(bridge.calls.at(-1)).toEqual({ method: 'updateBd', params: {} });
  });
});
