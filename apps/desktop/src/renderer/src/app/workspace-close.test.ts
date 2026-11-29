import { describe, expect, it, vi } from 'vitest';
import { createMapLibrary, createTopicMap } from '@temivo/core';
import type { RecoverySnapshot } from '../../../shared/desktop-api';
import { Workspace } from './workspace';
import type { WorkspacePorts } from './workspace';
import { protectWorkspaceClose } from './workspace-close';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => { resolve = yes; });
  return { promise, resolve };
}

describe('actual renderer close protection with injected lifecycle', () => {
  async function setup(saveDrafts: WorkspacePorts['saveDrafts']) {
    const library = createMapLibrary([createTopicMap('map', 'root', 'Topic')]);
    const workspace = new Workspace({
      load: async () => ({ library, revision: 0 }), save: vi.fn(),
      loadDrafts: async () => ({ revision: 0, entries: [] }), saveDrafts,
      generate: vi.fn(), cancel: vi.fn(), newId: () => 'unused',
    });
    await workspace.initialize();
    workspace.openWorld('map');
    const listeners = new Set<(event: { preventDefault(): void; returnValue: unknown }) => void>();
    const target = {
      addEventListener: vi.fn((_type: 'beforeunload', listener: (event: { preventDefault(): void; returnValue: unknown }) => void) => { listeners.add(listener); }),
      removeEventListener: vi.fn((_type: 'beforeunload', listener: (event: { preventDefault(): void; returnValue: unknown }) => void) => { listeners.delete(listener); }),
    };
    let otherUnsaved = false;
    const cleanup = protectWorkspaceClose(target, workspace, () => otherUnsaved);
    const close = () => {
      const event = { preventDefault: vi.fn(), returnValue: null as unknown };
      for (const listener of listeners) listener(event);
      return event.preventDefault;
    };
    return { workspace, close, cleanup, target, other: (value: boolean) => { otherUnsaved = value; } };
  }

  it('flushes on close but blocks until the latest durable acknowledgment, not an older late acknowledgment', async () => {
    const older = deferred<RecoverySnapshot>();
    const newer = deferred<RecoverySnapshot>();
    const saveDrafts = vi.fn<WorkspacePorts['saveDrafts']>()
      .mockImplementationOnce(() => older.promise)
      .mockImplementationOnce(() => newer.promise);
    const { workspace, close, cleanup, target } = await setup(saveDrafts);
    workspace.changeDraft('map', 'root', { ...workspace.getDraft('map', 'root')!.fields, text: 'First' });
    expect(close()).toHaveBeenCalledOnce();
    const first = saveDrafts.mock.calls[0]![0];
    workspace.changeDraft('map', 'root', { ...workspace.getDraft('map', 'root')!.fields, text: 'Newer' });
    older.resolve({ revision: 1, entries: first });
    await vi.waitFor(() => expect(saveDrafts).toHaveBeenCalledTimes(2));
    expect(close()).toHaveBeenCalledOnce();
    newer.resolve({ revision: 2, entries: saveDrafts.mock.calls[1]![0] });
    await workspace.flushDraftRecovery();
    expect(close()).not.toHaveBeenCalled();
    cleanup();
    expect(target.removeEventListener).toHaveBeenCalledWith('beforeunload', expect.any(Function));
  });

  it('does not remove library or provider/proposal guards when drafts are backed up', async () => {
    const { workspace, close, other } = await setup(async (entries, revision) => ({ entries, revision: revision + 1 }));
    expect(close()).not.toHaveBeenCalled();
    other(true);
    expect(close()).toHaveBeenCalledOnce();
    other(false);
    workspace.changeDraft('map', 'root', { ...workspace.getDraft('map', 'root')!.fields, text: 'Draft' });
    await workspace.flushDraftRecovery();
    expect(close()).not.toHaveBeenCalled();
    workspace.applyDraft('map', 'root');
    await workspace.save();
    expect(close()).toHaveBeenCalledOnce();
    expect(workspace.getSnapshot().dirty).toBe(true);
  });

  it('keeps failed recovery guarded even after local reset/discard hides the live dirty draft', async () => {
    const saveDrafts = vi.fn<WorkspacePorts['saveDrafts']>(async (entries, revision) => ({ entries, revision: revision + 1 }));
    const { workspace, close } = await setup(saveDrafts);
    workspace.changeDraft('map', 'root', { ...workspace.getDraft('map', 'root')!.fields, text: 'Retained' });
    await workspace.flushDraftRecovery();
    saveDrafts.mockRejectedValueOnce(new Error('failed removal'));
    workspace.resetDraft('map', 'root');
    await workspace.flushDraftRecovery();
    expect(close()).toHaveBeenCalledOnce();
    expect(workspace.getSnapshot().recovery.retained[0]?.draft.fields.text).toBe('Retained');
    await workspace.retryDraftRecovery();
    await workspace.flushDraftRecovery();
    expect(close()).not.toHaveBeenCalled();
  });

  it.each(['reset', 'discard'] as const)('keeps newer %s fields copyable and guarded after an older empty acknowledgment', async (action) => {
    const older = deferred<RecoverySnapshot>();
    const saveDrafts = vi.fn<WorkspacePorts['saveDrafts']>(async (entries, revision) => ({ entries, revision: revision + 1 }));
    const { workspace, close } = await setup(saveDrafts);
    workspace.changeDraft('map', 'root', { ...workspace.getDraft('map', 'root')!.fields, text: 'Acknowledged B' });
    await workspace.flushDraftRecovery();
    saveDrafts.mockImplementationOnce(() => older.promise).mockRejectedValueOnce(new Error('Newer removal failed.'));
    const remove = () => {
      if (action === 'reset') workspace.resetDraft('map', 'root');
      else workspace.discardDraft('map', 'root');
    };
    remove();
    const pending = workspace.flushDraftRecovery();
    workspace.selectNode('root');
    workspace.changeDraft('map', 'root', { ...workspace.getDraft('map', 'root')!.fields, text: 'Newer C', instructions: 'Copy this context' });
    remove();
    older.resolve({ revision: 2, entries: [] });
    expect(await pending).toBe(false);
    expect(workspace.getSnapshot().recovery.retained[0]?.draft.fields).toMatchObject({
      text: 'Newer C', instructions: 'Copy this context',
    });
    expect(close()).toHaveBeenCalledOnce();
    await workspace.retryDraftRecovery();
    expect(await workspace.flushDraftRecovery()).toBe(true);
    expect(workspace.getSnapshot().recovery.retained).toEqual([]);
    expect(close()).not.toHaveBeenCalled();
  });
});
