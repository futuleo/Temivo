import { expect, it } from 'vitest';
import { createSettingsPorts } from '../src/renderer/src/app/desktop-ports';
import { Settings } from '../src/renderer/src/app/settings';
import { isolateRenderer, memoryApi } from './fixtures';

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
