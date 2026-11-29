import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCollection, createMapLibrary, createTopicMap, historyLibraryKey, renameMap, serializeLibraryBackup } from '@temivo/core';
import { SqliteMindMapRepository, LibraryVersionConflictError } from './main/mind-map-repository';
import { DraftRecoveryStore } from './main/draft-recovery-store';
import { Workspace, DesktopPortError } from './renderer/src/app/workspace';
import type { WorkspacePorts } from './renderer/src/app/workspace';
import type { LibrarySnapshot, RecoveryEntry } from './shared/desktop-api';
import { createNodeDraft } from './renderer/src/entities/map';

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { resolve, reject, promise };
}
const initial = createCollection(createMapLibrary([createTopicMap('one', 'root', 'Saved one')]), 'collection', 'Collection');
const content = serializeLibraryBackup(initial);

async function setup(overrides: Partial<WorkspacePorts> = {}, entries: readonly RecoveryEntry[] = []) {
  const repository = new SqliteMindMapRepository(':memory:');
  const recovery = new DraftRecoveryStore(':memory:');
  cleanups.push(() => repository.close(), () => recovery.close());
  await repository.saveLibrary(initial, 0);
  if (entries.length) await recovery.save(entries, 0);
  let id = 0;
  const ports: WorkspacePorts = {
    load: vi.fn(() => repository.loadLibrary()),
    save: vi.fn(async (library, revision) => {
      try { return await repository.saveLibrary(library, revision); }
      catch (error) {
        if (error instanceof LibraryVersionConflictError) throw new DesktopPortError('VERSION_CONFLICT', error.message);
        throw error;
      }
    }),
    loadDrafts: vi.fn(() => recovery.load()),
    saveDrafts: vi.fn((entries, revision) => recovery.save(entries, revision)),
    generate: vi.fn(async () => []), cancel: vi.fn(async () => undefined), newId: () => `copy-${++id}`,
    files: {
      openBackup: vi.fn(async () => ({ status: 'completed' as const, value: content })),
      saveExport: vi.fn(async () => ({ status: 'completed' as const, value: null })),
      rasterize: vi.fn(async () => 'data:image/png;base64,fixture'),
    }, ...overrides,
  };
  const workspace = new Workspace(ports);
  await workspace.initialize();
  workspace.openWorld('one');
  return { workspace, repository, recovery, ports };
}

describe('file workflow over real isolated SQLite/CAS/recovery', () => {
  it('previews without writing, confirms copies with CAS, and Undo/Redo uses fresh map/node/collection IDs without touching drafts', async () => {
    const orphan: RecoveryEntry = { mapId: 'orphan', nodeId: 'node', draft: createNodeDraft(initial.documents[0]!, 'root') };
    const { workspace, repository, recovery, ports } = await setup({}, [orphan]);
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Unapplied local intent' });
    const drafts = new Map(workspace.getSnapshot().drafts);
    await workspace.flushDraftRecovery();
    const recoverable = (await recovery.load()).entries;
    await workspace.previewImport();
    const reviewed = workspace.getSnapshot().importPreview!;
    expect(reviewed).toMatchObject({ maps: 1, nodes: 1, collections: 1, links: 0, memberships: 0 });
    expect(ports.save).not.toHaveBeenCalled();
    expect(await workspace.confirmImport(reviewed)).toBe(true);
    expect((await repository.loadLibrary()).revision).toBe(2);
    const copies = workspace.getSnapshot().library!;
    const firstCopy = copies.documents[1]!;
    const collection = copies.collections[1]!;
    expect(firstCopy.map.id).not.toBe('one');
    expect(workspace.getSnapshot().drafts).toEqual(drafts);
    expect(workspace.getSnapshot().page).toBe('world');
    expect(workspace.currentDocument()?.map.id).toBe('one');
    workspace.undo(); await workspace.save();
    expect(workspace.getSnapshot().library?.documents).toHaveLength(1);
    workspace.redo(); await workspace.save();
    expect(workspace.getSnapshot().library?.documents[1]?.map.id).not.toBe(firstCopy.map.id);
    expect(workspace.getSnapshot().library?.documents[1]?.map.nodes[0]?.id).not.toBe(firstCopy.map.nodes[0]?.id);
    expect(workspace.getSnapshot().library?.collections[1]?.id).not.toBe(collection.id);
    await workspace.flushDraftRecovery();
    expect((await recovery.load()).entries).toEqual(recoverable);
    expect(ports.generate).not.toHaveBeenCalled(); expect(ports.cancel).not.toHaveBeenCalled();
  });
  it.each(['typing', 'selection', 'navigation', 'edit', 'remote', 'same-revision-content'])(
    'rejects a reviewed preview after %s without writing or silently reconciling', async (change) => {
      const { workspace, repository, ports } = await setup();
      await workspace.previewImport();
      const reviewed = workspace.getSnapshot().importPreview!;
      if (change === 'typing') workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'New intent' });
      if (change === 'selection') workspace.showLibrary('collection');
      if (change === 'navigation') workspace.showSettings();
      if (change === 'edit') { workspace.renameMap('one', 'New local title'); await workspace.save(); }
      if (change === 'remote') await repository.saveLibrary(renameMap(initial, 'one', 'Remote'), 1);
      if (change === 'same-revision-content') vi.mocked(ports.load).mockResolvedValueOnce({ library: renameMap(initial, 'one', 'Divergent'), revision: 1 });
      const local = workspace.getSnapshot().library;
      const calls = vi.mocked(ports.save).mock.calls.length;
      expect(await workspace.confirmImport(reviewed)).toBe(false);
      expect(ports.save).toHaveBeenCalledTimes(calls);
      expect(workspace.getSnapshot().library).toBe(local);
      expect(workspace.getSnapshot().fileError).toMatch(/stale|no longer matches/);
    });
  it('guards edits and typing during the asynchronous remote preview check', async () => {
    const gate = deferred<LibrarySnapshot>();
    const { workspace, ports } = await setup();
    await workspace.previewImport();
    const reviewed = workspace.getSnapshot().importPreview!;
    vi.mocked(ports.load).mockReturnValueOnce(gate.promise);
    const applying = workspace.confirmImport(reviewed);
    workspace.renameMap('one', 'blocked');
    expect(workspace.getSnapshot().error).toContain('reviewed import');
    expect(workspace.undo()).toBe(false);
    expect(await workspace.confirmImport(reviewed)).toBe(false);
    workspace.cancelImport();
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Typing during check' });
    gate.resolve({ library: initial, revision: 1 });
    expect(await applying).toBe(false);
    expect(workspace.getDraft('one', 'root')?.fields.text).toBe('Typing during check');
    expect(ports.save).not.toHaveBeenCalled();
  });
  it('retains a failed import save and its history for an explicit retry using the same CAS', async () => {
    const { workspace, ports, repository } = await setup();
    await workspace.previewImport();
    vi.mocked(ports.save).mockRejectedValueOnce(new Error('Injected write failure'));
    expect(await workspace.confirmImport(workspace.getSnapshot().importPreview!)).toBe(false);
    expect(workspace.getSnapshot()).toMatchObject({ dirty: true, storageConflict: false, undoLabel: 'Import library copies' });
    expect(workspace.getSnapshot().fileNotice).toContain('NOT saved');
    expect((await repository.loadLibrary()).library.documents).toHaveLength(1);
    await workspace.exportSaved('backup');
    expect(ports.files!.saveExport).not.toHaveBeenCalled();
    expect(await workspace.save()).toBe(true);
    expect(vi.mocked(ports.save).mock.calls.map((call) => call[1])).toEqual([1, 1]);
    expect((await repository.loadLibrary()).library.documents).toHaveLength(2);
  });
  it('preserves newer draft typing behind the import save acknowledgment', async () => {
    const { workspace, ports, repository, recovery } = await setup();
    const gate = deferred<LibrarySnapshot>();
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Before confirmation' });
    await workspace.previewImport();
    vi.mocked(ports.save).mockReturnValueOnce(gate.promise);
    const confirming = workspace.confirmImport(workspace.getSnapshot().importPreview!);
    await vi.waitFor(() => expect(workspace.getSnapshot().saving).toBe(true));
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Latest while saving' });
    const latest = workspace.getDraft('one', 'root');
    gate.resolve(await repository.saveLibrary(workspace.getSnapshot().library!, 1));
    expect(await confirming).toBe(true);
    expect(workspace.getDraft('one', 'root')).toBe(latest);
    await workspace.flushDraftRecovery();
    expect((await recovery.load()).entries[0]?.draft.fields.text).toBe('Latest while saving');
    expect((await repository.loadLibrary()).library.documents[0]?.map.nodes[0]?.text).toBe('Saved one');
  });
  it('retains copies/drafts on a race after preview load and never retries with a newer CAS', async () => {
    const { workspace, ports, repository } = await setup();
    await workspace.previewImport();
    vi.mocked(ports.save).mockImplementationOnce(async (library, revision) => {
      await repository.saveLibrary(renameMap(initial, 'one', 'Other window'), 1);
      try { return await repository.saveLibrary(library, revision); }
      catch { throw new DesktopPortError('VERSION_CONFLICT', 'Remote revision changed'); }
    });
    expect(await workspace.confirmImport(workspace.getSnapshot().importPreview!)).toBe(false);
    expect(workspace.getSnapshot()).toMatchObject({ storageConflict: true, dirty: true });
    expect(workspace.getSnapshot().library?.documents).toHaveLength(2);
    expect(await workspace.save()).toBe(false);
    expect((await repository.loadLibrary()).library.documents[0]?.map.title).toBe('Other window');
  });
  it('does not resurrect source-file identities on import Redo even when absent from the original device', async () => {
    const { workspace, ports } = await setup();
    const source = createMapLibrary([createTopicMap('foreign-map', 'foreign-node', 'Foreign content')]);
    vi.mocked(ports.files!.openBackup).mockResolvedValueOnce({ status: 'completed', value: serializeLibraryBackup(source) });
    await workspace.previewImport();
    expect(await workspace.confirmImport(workspace.getSnapshot().importPreview!)).toBe(true);
    workspace.undo(); await workspace.save();
    const before = workspace.getSnapshot().library;
    ports.newId = () => 'foreign-map';
    expect(workspace.redo()).toBe(false);
    expect(workspace.getSnapshot().library).toBe(before);
    expect(workspace.getSnapshot().error).toContain('fresh, unused');
  });
  it('keeps earlier history and unresolved local/stored/orphan recovery conflicts through copy import', async () => {
    const draft = createNodeDraft(initial.documents[0]!, 'root');
    const base: RecoveryEntry = { mapId: 'one', nodeId: 'root', draft: {
      ...draft, fields: { ...draft.fields, text: 'Base checkpoint' },
    } };
    const orphan: RecoveryEntry = { ...base, mapId: 'orphan', nodeId: 'orphan-node' };
    const { workspace, ports, recovery } = await setup({}, [base, orphan]);
    vi.mocked(ports.saveDrafts).mockRejectedValueOnce(new DesktopPortError('VERSION_CONFLICT', 'Fixture recovery conflict'));
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Local intent' });
    workspace.discardDraft('orphan', 'orphan-node');
    expect(await workspace.flushDraftRecovery()).toBe(false);
    await recovery.save([
      { ...base, draft: { ...base.draft, fields: { ...base.draft.fields, text: 'Stored intent' } } },
      { ...orphan, draft: { ...orphan.draft, fields: { ...orphan.draft.fields, text: 'Stored orphan intent' } } },
    ], 1);
    await workspace.retryDraftRecovery();
    expect(workspace.getSnapshot().recovery.conflicts).toHaveLength(2);
    workspace.renameMap('one', 'Renamed before import'); await workspace.save();
    const conflicts = workspace.getSnapshot().recovery.conflicts;
    await workspace.previewImport();
    expect(await workspace.confirmImport(workspace.getSnapshot().importPreview!)).toBe(true);
    expect(workspace.getSnapshot().recovery.conflicts).toEqual(conflicts);
    expect(workspace.getDraft('one', 'root')?.fields.text).toBe('Local intent');
    workspace.undo(); await workspace.save();
    expect(workspace.getSnapshot().undoLabel).toBe('Rename map');
    workspace.undo(); await workspace.save();
    expect(workspace.currentDocument()?.map.title).toBe('Saved one');
    expect(workspace.getDraft('one', 'root')?.fields.text).toBe('Local intent');
    expect(workspace.getSnapshot().recovery.conflicts).toHaveLength(2);
  });
  it('exports only acknowledged snapshots, format dimensions and cancellation without saving domain changes', async () => {
    const { workspace, ports } = await setup();
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Excluded draft' });
    const before = historyLibraryKey(workspace.getSnapshot().library!);
    for (const format of ['backup', 'markdown', 'svg', 'png'] as const) await workspace.exportSaved(format, 'one');
    const calls = vi.mocked(ports.files!.saveExport).mock.calls;
    expect(calls[0]![0]).toEqual({ kind: 'backup', content });
    expect(calls[3]![0]).toMatchObject({ kind: 'png', width: expect.any(Number), height: expect.any(Number) });
    expect(JSON.stringify(calls)).not.toContain('Excluded draft');
    expect(historyLibraryKey(workspace.getSnapshot().library!)).toBe(before);
    expect(ports.save).not.toHaveBeenCalled();
    vi.mocked(ports.files!.saveExport).mockResolvedValueOnce({ status: 'cancelled' });
    await workspace.exportSaved('backup');
    expect(workspace.getSnapshot().fileNotice).toContain('cancelled');
    await workspace.exportSaved('svg');
    expect(workspace.getSnapshot().fileError).toContain('Select an existing');
    vi.mocked(ports.files!.saveExport).mockRejectedValueOnce(new Error('Save fixture error'));
    await workspace.exportSaved('backup');
    expect(workspace.getSnapshot().fileError).toContain('Save fixture error');
  });
  it('handles missing file capability, invalid input, stale/cancelled opening and failed loading/allocation', async () => {
    const absent = await setup({ files: undefined });
    await absent.workspace.exportSaved('backup');
    expect(absent.workspace.getSnapshot().fileError).toContain('unavailable');
    const fixture = await setup();
    const { workspace, ports } = fixture;
    vi.mocked(ports.files!.openBackup).mockResolvedValueOnce({ status: 'cancelled' });
    await workspace.previewImport();
    expect(workspace.getSnapshot().importPreview).toBeNull();
    vi.mocked(ports.files!.openBackup).mockResolvedValueOnce({ status: 'completed', value: '{}' });
    await workspace.previewImport();
    expect(workspace.getSnapshot().fileError).toContain('Invalid');
    vi.mocked(ports.files!.openBackup).mockRejectedValueOnce(new Error('Open failed'));
    await workspace.previewImport();
    expect(workspace.getSnapshot().fileError).toBe('Open failed');
    const gate = deferred<{ status: 'completed'; value: string }>();
    vi.mocked(ports.files!.openBackup).mockReturnValueOnce(gate.promise);
    const opening = workspace.previewImport();
    await workspace.previewImport();
    await workspace.exportSaved('backup');
    expect(workspace.getSnapshot().fileError).toContain('pending');
    workspace.cancelImport(); gate.resolve({ status: 'completed', value: content }); await opening;
    expect(workspace.getSnapshot().importPreview).toBeNull();
    const stale = deferred<{ status: 'completed'; value: string }>();
    vi.mocked(ports.files!.openBackup).mockReturnValueOnce(stale.promise);
    const task = workspace.previewImport(); workspace.showLibrary();
    stale.resolve({ status: 'completed', value: content }); await task;
    expect(workspace.getSnapshot().fileError).toContain('changed while opening');
    await workspace.previewImport();
    const reviewed = workspace.getSnapshot().importPreview!;
    vi.mocked(ports.load).mockRejectedValueOnce(new Error('Remote read failed'));
    expect(await workspace.confirmImport(reviewed)).toBe(false);
    await workspace.previewImport();
    ports.newId = () => 'collection';
    expect(await workspace.confirmImport(workspace.getSnapshot().importPreview!)).toBe(false);
    expect(workspace.getSnapshot().library?.documents).toHaveLength(1);
  });
});
