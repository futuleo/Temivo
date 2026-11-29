import { ipcMain } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { InvalidMindMapError } from '@temivo/core';
import { DRAFT_RECOVERY_CHANNELS } from '../shared/desktop-api';
import type { DesktopResult, RecoverySnapshot } from '../shared/desktop-api';
import { assertRecoveryEntries } from './draft-recovery-store';
import type { DraftRecoveryStore } from './draft-recovery-store';
import { assertStorageRevision, LibraryVersionConflictError } from './mind-map-repository';

export function registerDraftRecoveryIpc(
  store: Pick<DraftRecoveryStore, 'load' | 'save'>,
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean,
): void {
  function handle(channel: string, action: (...args: unknown[]) => Promise<RecoverySnapshot>): void {
    ipcMain.handle(channel, async (event, ...args: unknown[]): Promise<DesktopResult<RecoverySnapshot>> => {
      if (!isTrustedSender(event)) {
        console.warn('Rejected an untrusted draft recovery request.');
        return { ok: false, error: { code: 'FORBIDDEN', message: 'This frame cannot access node drafts.' } };
      }
      try { return { ok: true, value: await action(...args) }; }
      catch (error) {
        if (error instanceof LibraryVersionConflictError) {
          console.warn('Rejected an outdated draft checkpoint.');
          return { ok: false, error: { code: 'VERSION_CONFLICT', message: 'Another window changed draft recovery. Reload and compare before retrying.' } };
        }
        if (error instanceof InvalidMindMapError && channel === DRAFT_RECOVERY_CHANNELS.save) {
          console.warn('Rejected invalid draft recovery input.');
          return { ok: false, error: { code: 'INVALID_INPUT', message: 'Invalid or oversized node draft checkpoint.' } };
        }
        console.error('Node draft recovery storage failed.');
        return { ok: false, error: { code: 'STORAGE_ERROR', message: 'Unable to access node draft recovery. Keep this window open and retry; local drafts are retained.' } };
      }
    });
  }
  handle(DRAFT_RECOVERY_CHANNELS.load, () => store.load());
  handle(DRAFT_RECOVERY_CHANNELS.save, (entries, expectedRevision) => {
    assertRecoveryEntries(entries);
    assertStorageRevision(expectedRevision);
    return store.save(entries, expectedRevision);
  });
}
