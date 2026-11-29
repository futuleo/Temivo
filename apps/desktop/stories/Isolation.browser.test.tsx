import { expect, it, vi } from 'vitest';
import { createSettingsPorts } from '../src/renderer/src/app/desktop-ports';
import { Settings } from '../src/renderer/src/app/settings';
import { isolateRenderer, memoryApi } from './fixtures';

function rendererGlobals() {
  return {
    api: Object.getOwnPropertyDescriptor(window, 'temivo'),
    fetch: window.fetch,
    open: XMLHttpRequest.prototype.open,
  };
}

function restoreGlobals(previous: ReturnType<typeof rendererGlobals>) {
  if (previous.api) Object.defineProperty(window, 'temivo', previous.api);
  else Reflect.deleteProperty(window, 'temivo');
  window.fetch = previous.fetch;
  XMLHttpRequest.prototype.open = previous.open;
}

it('denies renderer fetch without dispatching a request, and fails cleanup even if a caller catches the error', async () => {
  const cleanup = isolateRenderer();
  await expect(window.fetch('https://fixture.invalid/never-contact')).rejects.toThrow('Unexpected fixture operation: renderer fetch');
  expect(cleanup).toThrow('Forbidden renderer operations: fetch');
});

it('denies unexpected bridge methods instead of providing a success-shaped fake', async () => {
  const cleanup = isolateRenderer();
  await expect(window.temivo.maps.loadLibrary()).rejects.toThrow('Unexpected fixture operation: maps.loadLibrary');
  expect(cleanup).toThrow('Forbidden renderer operations: maps.loadLibrary');
});

it('denies XMLHttpRequest before it can open a connection and restores the surrounding fixture guard', () => {
  const original = window.fetch;
  const cleanup = isolateRenderer();
  expect(() => new XMLHttpRequest().open('GET', 'https://fixture.invalid/never-contact')).toThrow('renderer XMLHttpRequest');
  expect(cleanup).toThrow('Forbidden renderer operations: XMLHttpRequest');
  expect(window.fetch).toBe(original);
});

it('fails cleanup when an inherited injected fake denial is caught instead of using the global bridge', async () => {
  const memory = memoryApi();
  const cleanup = isolateRenderer();
  try {
    await expect(memory.api.maps.list()).rejects.toThrow('Unexpected fixture operation: maps.list');
  } finally {
    expect(cleanup).toThrow('Forbidden renderer operations: maps.list');
  }
});

it('fails cleanup even when bridge sanitization and the settings controller both catch an injected denial', async () => {
  const settings = new Settings(createSettingsPorts(memoryApi().api.ai));
  const cleanup = isolateRenderer();
  try {
    await expect(settings.initialize()).resolves.toBeUndefined();
    expect(settings.getSnapshot().loaded).toBe(false);
    expect(settings.getSnapshot().error).toBe('The desktop connection failed. Your local work has been kept; retry the operation.');
  } finally {
    expect(cleanup).toThrow('Forbidden renderer operations: ai.getSettings');
  }
});

it('reuses injected fakes across guards without stale cleanup, stale collectors or supported-operation violations', async () => {
  const memory = memoryApi();
  let cleanup = isolateRenderer();
  try {
    await expect(memory.api.maps.loadLibrary()).resolves.toEqual({ ok: true, value: memory.library() });
    await expect(memory.api.drafts.load()).resolves.toEqual({ ok: true, value: memory.recovery() });
    expect(cleanup).not.toThrow();
    const obsoleteCleanup = cleanup;
    cleanup = isolateRenderer();
    const currentFetch = window.fetch;
    expect(obsoleteCleanup).not.toThrow();
    expect(window.fetch).toBe(currentFetch);
    await expect(memory.api.maps.get('one')).rejects.toThrow('Unexpected fixture operation: maps.get');
    expect(cleanup).toThrow('Forbidden renderer operations: maps.get');
    cleanup = isolateRenderer();
    await expect(memory.api.maps.loadLibrary()).resolves.toEqual({ ok: true, value: memory.library() });
    expect(cleanup).not.toThrow();
  } finally {
    cleanup();
  }
});

it.each([
  { order: [0, 1, 2] }, { order: [0, 2, 1] }, { order: [1, 0, 2] },
  { order: [1, 2, 0] }, { order: [2, 0, 1] }, { order: [2, 1, 0] },
])('preserves all globals through clean cleanup order $order and repeated closed callbacks', ({ order }) => {
  const original = rendererGlobals();
  const cleanups: (() => void)[] = [];
  const installed: ReturnType<typeof rendererGlobals>[] = [];
  const active = new Set([0, 1, 2]);
  try {
    for (let index = 0; index < 3; index += 1) {
      cleanups.push(isolateRenderer());
      installed.push(rendererGlobals());
    }
    for (const index of order) {
      expect(cleanups[index]).not.toThrow();
      active.delete(index);
      const top = [...active].at(-1);
      const expected = top === undefined ? original : installed[top];
      expect(rendererGlobals()).toEqual(expected);
      expect(cleanups[index]).not.toThrow();
      expect(rendererGlobals()).toEqual(expected);
    }
    expect(rendererGlobals()).toEqual(original);
  } finally {
    try { for (const cleanup of cleanups.reverse()) cleanup(); }
    finally { restoreGlobals(original); }
  }
});

it.each([false, true])('preserves nested guards after non-top retirement, with outer violations=%s', async (violatingA) => {
  const surrounding = rendererGlobals();
  const fetchDispatch = vi.fn(async () => new Response('Synthetic dispatcher; no network'));
  const xhrDispatch = vi.fn(() => undefined);
  Object.defineProperty(window, 'temivo', { configurable: true, enumerable: true, writable: true, value: memoryApi().api });
  window.fetch = fetchDispatch;
  XMLHttpRequest.prototype.open = xhrDispatch;
  const original = rendererGlobals();
  let cleanupA: (() => void) | undefined;
  let cleanupB: (() => void) | undefined;
  try {
    cleanupA = isolateRenderer();
    if (violatingA) await expect(window.temivo.maps.list()).rejects.toThrow('Unexpected fixture operation: maps.list');
    cleanupB = isolateRenderer();
    const guardB = rendererGlobals();
    if (violatingA) expect(cleanupA).toThrow('Forbidden renderer operations: maps.list');
    else expect(cleanupA).not.toThrow();
    expect(rendererGlobals()).toEqual(guardB);
    await expect(window.fetch('https://fixture.invalid/never-contact')).rejects.toThrow('Unexpected fixture operation: renderer fetch');
    expect(() => new XMLHttpRequest().open('GET', 'https://fixture.invalid/never-contact')).toThrow('Unexpected fixture operation: renderer XMLHttpRequest');
    expect(fetchDispatch).not.toHaveBeenCalled();
    expect(xhrDispatch).not.toHaveBeenCalled();
    expect(cleanupA).not.toThrow();
    expect(rendererGlobals()).toEqual(guardB);
    expect(cleanupB).toThrow('Forbidden renderer operations: fetch, XMLHttpRequest');
    expect(rendererGlobals()).toEqual(original);
    expect(cleanupB).not.toThrow();
    expect(cleanupA).not.toThrow();
    expect(rendererGlobals()).toEqual(original);
  } finally {
    try { cleanupB?.(); }
    finally {
      try { cleanupA?.(); }
      finally { restoreGlobals(surrounding); }
    }
  }
  expect(rendererGlobals()).toEqual(surrounding);
});
