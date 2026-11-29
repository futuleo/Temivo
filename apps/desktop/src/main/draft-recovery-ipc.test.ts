import type { IpcMainInvokeEvent } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InvalidMindMapError } from '@temivo/core';
import { DRAFT_RECOVERY_CHANNELS } from '../shared/desktop-api';
import { registerDraftRecoveryIpc } from './draft-recovery-ipc';
import { LibraryVersionConflictError } from './mind-map-repository';

const handlers = vi.hoisted(() => new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>());
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, handler: typeof handlers extends Map<string, infer T> ? T : never) => handlers.set(name, handler) } }));
beforeEach(() => { handlers.clear(); });

describe('fixed node draft IPC with injected trust and storage', () => {
  const event = {} as IpcMainInvokeEvent;
  function setup(trusted = true) {
    const store = { load: vi.fn(async () => ({ revision: 0, entries: [] })), save: vi.fn(async () => ({ revision: 1, entries: [] })) };
    const trust = vi.fn(() => trusted);
    registerDraftRecoveryIpc(store, trust);
    return { store, trust };
  }

  it.each(Object.values(DRAFT_RECOVERY_CHANNELS))('authenticates before any %s access or input validation', async (channel) => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { store, trust } = setup(false);
      expect(await handlers.get(channel)?.(event, null, null)).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
      expect(trust).toHaveBeenCalledWith(event);
      expect(store.load).not.toHaveBeenCalled();
      expect(store.save).not.toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });

  it('validates before save and surfaces sanitized CAS/storage/read failures, never successful empty recovery', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const { store } = setup();
      expect(await handlers.get(DRAFT_RECOVERY_CHANNELS.save)?.(event, [{ apiKey: 'synthetic' }], 0)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
      expect(store.save).not.toHaveBeenCalled();
      store.save.mockRejectedValueOnce(new LibraryVersionConflictError());
      expect(await handlers.get(DRAFT_RECOVERY_CHANNELS.save)?.(event, [], 0)).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
      for (const failure of [new Error('/private/path synthetic-secret'), new InvalidMindMapError('/private/path synthetic-secret')]) {
        store.load.mockRejectedValueOnce(failure);
        const result = await handlers.get(DRAFT_RECOVERY_CHANNELS.load)?.(event);
        expect(result).toMatchObject({ ok: false, error: { code: 'STORAGE_ERROR' } });
        expect(JSON.stringify(result)).not.toMatch(/private|synthetic-secret/);
      }
      expect(JSON.stringify(error.mock.calls)).not.toMatch(/private|synthetic-secret/);
      expect(await handlers.get(DRAFT_RECOVERY_CHANNELS.save)?.(event, [], 0)).toEqual({ ok: true, value: { revision: 1, entries: [] } });
      expect(store.save).toHaveBeenLastCalledWith([], 0);
    } finally { warn.mockRestore(); error.mockRestore(); }
  });
});
