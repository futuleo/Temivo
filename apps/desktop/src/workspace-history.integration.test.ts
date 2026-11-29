import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addCollectionMember, addNode, beginGeneration, createCollection, createMapLibrary, createTopicMap,
  editNode, linkMaps, renameMap,
} from '@temivo/core';
import type { GenerationChange, MapLibrary } from '@temivo/core';
import type { LibrarySnapshot, RecoveryEntry, RecoverySnapshot } from './shared/desktop-api';
import { createNodeDraft, nodeFields } from './renderer/src/entities/map';
import { DesktopPortError, isRecoverableDraft, Workspace } from './renderer/src/app/workspace';
import type { WorkspacePorts } from './renderer/src/app/workspace';
import { DraftRecoveryStore } from './main/draft-recovery-store';
import { LibraryVersionConflictError, SqliteMindMapRepository } from './main/mind-map-repository';

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fixture(): MapLibrary {
  let library = createMapLibrary([createTopicMap('one', 'root', 'First'), createTopicMap('two', 'root', 'Second')]);
  library = addNode(library, 'one', { id: 'branch', parentId: 'root', text: 'Branch' });
  library = addNode(library, 'one', { id: 'leaf', parentId: 'branch', text: 'Leaf' });
  library = editNode(library, 'one', 'root', {
    description: 'Description A', context: { instructions: 'Instructions A', detail: 'detailed', depth: 2 },
  });
  library = linkMaps(library, { sourceMapId: 'one', sourceNodeId: 'branch', targetMapId: 'two' });
  library = linkMaps(library, { sourceMapId: 'two', sourceNodeId: 'root', targetMapId: 'one' });
  library = createCollection(library, 'collection', 'Collection');
  return addCollectionMember(library, 'collection', 'one');
}

async function setup(overrides: Partial<WorkspacePorts> = {}, initial = fixture(), entries: readonly RecoveryEntry[] = []) {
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
    generate: vi.fn(async () => []), cancel: vi.fn(async () => undefined),
    newId: () => `restored-${++id}`,
    ...overrides,
  };
  const workspace = new Workspace(ports);
  await workspace.initialize();
  workspace.openWorld(initial.documents[0]!.map.id);
  return { workspace, repository, recovery, ports };
}

describe('session Undo/Redo over isolated real SQLite library and draft stores', () => {
  it.each(['node', 'map'] as const)('opens clean selected fields after acknowledged orphan discard and repeated %s restoration', async (kind) => {
    const { workspace, recovery, repository } = await setup();
    const original = workspace.getDraft('one', 'root')!;
    const discarded = 'Explicitly discarded orphan intent';
    workspace.changeDraft('one', 'root', { ...original.fields, text: discarded });
    if (kind === 'map') workspace.deleteMap('one');
    else workspace.deleteNode('one', 'root');
    await workspace.save();
    await workspace.flushDraftRecovery();
    expect((await recovery.load()).entries[0]?.draft.fields.text).toBe(discarded);
    workspace.discardDraft('one', 'root');
    await workspace.flushDraftRecovery();
    expect(workspace.getDraft('one', 'root')).toBeUndefined();
    expect((await recovery.load()).entries).toEqual([]);
    let previous = { mapId: 'one', nodeId: 'root' };
    for (let cycle = 0; cycle < 2; cycle += 1) {
      expect(workspace.undo()).toBe(true);
      const document = workspace.currentDocument()!;
      const nodeId = workspace.getSnapshot().selectedNodes.get(document.map.id)!;
      expect(document.map.nodes.some((node) => node.id === nodeId)).toBe(true);
      expect(nodeId).not.toBe(previous.nodeId);
      if (kind === 'map') expect(document.map.id).not.toBe(previous.mapId);
      expect(workspace.getDraft(document.map.id, nodeId)).toEqual(createNodeDraft(document, nodeId));
      expect(workspace.getDraft(document.map.id, nodeId)?.fields).toEqual(original.fields);
      expect(workspace.getDraft('one', 'root')).toBeUndefined();
      await workspace.save();
      await workspace.flushDraftRecovery();
      expect((await recovery.load()).entries).toEqual([]);
      expect(workspace.getSnapshot().recovery.retained).toEqual([]);
      expect([...workspace.getSnapshot().drafts.values()].some((entry) => entry.draft.fields.text === discarded)).toBe(false);
      previous = { mapId: document.map.id, nodeId };
      if (cycle === 0) {
        expect(workspace.redo()).toBe(true);
        await workspace.save();
        workspace.discardDraft(previous.mapId, previous.nodeId);
        await workspace.flushDraftRecovery();
        expect(workspace.getDraft(previous.mapId, previous.nodeId)).toBeUndefined();
      }
    }
    workspace.changeDraft(previous.mapId, previous.nodeId, { ...original.fields, text: 'Fresh explicit edit' });
    expect(workspace.applyDraft(previous.mapId, previous.nodeId)).toBe(true);
    await workspace.save();
    await workspace.flushDraftRecovery();
    expect((await recovery.load()).entries).toEqual([]);
    expect((await repository.loadLibrary()).library.documents.find((document) => document.map.id === previous.mapId)
      ?.map.nodes.find((node) => node.id === previous.nodeId)?.text).toBe('Fresh explicit edit');
  });

  it('saves fresh inverses with the exact CAS revision and never drops tombstones across repeated restoration', async () => {
    const { workspace, repository, ports } = await setup();
    workspace.toggleWorld('one');
    workspace.deleteNode('one', 'branch');
    await workspace.save();
    expect(workspace.getSnapshot().undoLabel).toBe('Delete subtree');
    expect(workspace.undo()).toBe(true);
    await workspace.save();
    const branch = workspace.currentDocument()!.map.nodes.find((node) => node.text === 'Branch')!;
    const leaf = workspace.currentDocument()!.map.nodes.find((node) => node.text === 'Leaf')!;
    expect(leaf.parentId).toBe(branch.id);
    expect(workspace.currentDocument()?.retiredNodeIds).toEqual(['branch', 'leaf']);
    expect(workspace.getSnapshot().library?.links).toContainEqual({
      sourceMapId: 'one', sourceNodeId: branch.id, targetMapId: 'two',
    });
    expect(workspace.getSnapshot().expandedWorlds).toEqual(['one']);
    expect(workspace.redo()).toBe(true);
    await workspace.save();
    expect(workspace.currentDocument()?.retiredNodeIds).toEqual(expect.arrayContaining(['branch', 'leaf', branch.id, leaf.id]));
    expect(workspace.undo()).toBe(true);
    await workspace.save();
    expect(workspace.currentDocument()?.map.nodes.find((node) => node.text === 'Branch')?.id).not.toBe(branch.id);
    expect((await repository.loadLibrary()).library).toEqual(workspace.getSnapshot().library);
    expect(vi.mocked(ports.save).mock.calls.map(([, revision]) => revision)).toEqual([1, 2, 3, 4]);
    await workspace.flushDraftRecovery();
  });

  it('restores deleted world navigation, selection, cycles and flat membership without reviving old identities', async () => {
    const { workspace, repository } = await setup();
    workspace.selectNode('leaf');
    workspace.followWorld('branch');
    workspace.deleteMap('two');
    await workspace.save();
    expect(workspace.currentDocument()?.map.id).toBe('one');
    expect(workspace.undo()).toBe(true);
    await workspace.save();
    const restored = workspace.currentDocument()!;
    expect(restored.map.title).toBe('Second');
    expect(restored.map.id).not.toBe('two');
    expect(workspace.getSnapshot().path?.steps).toEqual([
      { mapId: 'one', viaNodeId: null }, { mapId: restored.map.id, viaNodeId: 'branch' },
    ]);
    expect(workspace.getSnapshot().selectedNodes.get(restored.map.id)).toBe(restored.map.nodes[0]?.id);
    workspace.back();
    expect(workspace.getSnapshot().selectedNodes.get('one')).toBe('leaf');
    workspace.deleteMap('one');
    await workspace.save();
    expect(workspace.getSnapshot().page).toBe('library');
    expect(workspace.undo()).toBe(true);
    await workspace.save();
    const first = workspace.currentDocument()!;
    expect(first.map.title).toBe('First');
    expect(first.map.id).not.toBe('one');
    expect(workspace.getSnapshot().selectedNodes.get(first.map.id)).toBe(first.map.nodes.find((node) => node.text === 'Leaf')?.id);
    expect(workspace.getSnapshot().library?.collections[0]?.mapIds).toContain(first.map.id);
    expect((await repository.loadLibrary()).library.links).toEqual(expect.arrayContaining([
      { sourceMapId: first.map.id, sourceNodeId: first.map.nodes.find((node) => node.text === 'Branch')!.id, targetMapId: restored.map.id },
      { sourceMapId: restored.map.id, sourceNodeId: restored.map.nodes[0]!.id, targetMapId: first.map.id },
    ]));
    await workspace.flushDraftRecovery();
  });

  it('does not move the user back to a restored map after explicit navigation elsewhere', async () => {
    const { workspace } = await setup();
    workspace.deleteMap('one');
    await workspace.save();
    workspace.openWorld('two');
    expect(workspace.undo()).toBe(true);
    await workspace.save();
    expect(workspace.currentDocument()?.map.id).toBe('two');
    workspace.showLibrary();
    workspace.renameMap('two', 'Changed');
    await workspace.save();
    workspace.undo();
    await workspace.save();
    expect(workspace.getSnapshot().page).toBe('library');
    await workspace.flushDraftRecovery();
  });

  it('retains latest dirty fields, originals and fingerprint across Undo/Redo and asynchronous acknowledgments', async () => {
    const gate = deferred<LibrarySnapshot>();
    const { workspace, ports, repository, recovery } = await setup();
    const original = workspace.getDraft('one', 'root')!;
    workspace.changeDraft('one', 'root', { ...original.fields, text: 'Applied B' });
    workspace.applyDraft('one', 'root');
    await workspace.save();
    workspace.changeDraft('one', 'root', {
      text: 'Newest C', description: 'Description C', instructions: 'Instructions C', detail: 'brief', depth: '7',
    });
    const latest = workspace.getDraft('one', 'root')!;
    vi.mocked(ports.save).mockImplementationOnce((library, revision) => {
      void repository.saveLibrary(library, revision).then(gate.resolve);
      return gate.promise;
    });
    workspace.undo();
    workspace.changeDraft('one', 'root', { ...latest.fields, text: 'Typed while inverse saves' });
    const newest = workspace.getDraft('one', 'root')!;
    await workspace.save();
    expect(workspace.getDraft('one', 'root')).toEqual(newest);
    expect(newest.original).toEqual(latest.original);
    expect(newest.base).toBe(latest.base);
    expect(workspace.currentDocument()?.map.nodes[0]?.text).toBe('First');
    workspace.redo();
    await workspace.save();
    expect(workspace.getDraft('one', 'root')).toEqual(newest);
    expect(workspace.currentDocument()?.map.nodes[0]?.text).toBe('Applied B');
    await workspace.flushDraftRecovery();
    expect((await recovery.load()).entries[0]?.draft).toEqual(newest);
  });

  it('keeps baseline-equal orphan intent and a remapped live copy through failed deletion restoration and restart', async () => {
    const { workspace, ports, repository, recovery } = await setup();
    const original = workspace.getDraft('one', 'root')!;
    vi.mocked(ports.save).mockRejectedValueOnce(new DesktopPortError('STORAGE_ERROR', 'Apply failed.'));
    workspace.changeDraft('one', 'root', { ...original.fields, text: 'Applied B' });
    workspace.applyDraft('one', 'root');
    expect(await workspace.save()).toBe(false);
    workspace.changeDraft('one', 'root', original.fields);
    workspace.deleteMap('one');
    await workspace.save();
    const orphan = workspace.getDraft('one', 'root')!;
    expect(orphan).toEqual(original);
    expect(isRecoverableDraft({ mapId: 'one', nodeId: 'root', draft: orphan }, workspace.getSnapshot())).toBe(true);
    vi.mocked(ports.save).mockRejectedValueOnce(new DesktopPortError('STORAGE_ERROR', 'Restoration failed.'));
    workspace.undo();
    expect(await workspace.save()).toBe(false);
    const restored = workspace.currentDocument()!;
    const root = restored.map.nodes.find((node) => node.parentId === null)!;
    expect(workspace.getDraft(restored.map.id, root.id)).toEqual(original);
    expect(workspace.getDraft('one', 'root')).toEqual(original);
    expect(workspace.getSnapshot()).toMatchObject({ dirty: true, redoLabel: 'Delete map' });
    expect((await repository.loadLibrary()).library.documents.some((document) => document.map.id === restored.map.id)).toBe(false);
    await workspace.flushDraftRecovery();
    expect((await recovery.load()).entries.map((entry) => entry.draft)).toEqual([original, original]);
    await workspace.save();
    const reopened = new Workspace(ports);
    await reopened.initialize();
    reopened.openWorld(restored.map.id);
    expect(reopened.getDraft(restored.map.id, root.id)).toEqual(original);
    expect(reopened.getDraft('one', 'root')).toEqual(original);
    expect(reopened.getSnapshot().undoLabel).toBeNull();
    vi.mocked(ports.saveDrafts).mockRejectedValueOnce(new DesktopPortError('STORAGE_ERROR', 'Discard failed.'));
    reopened.discardDraft('one', 'root');
    expect(await reopened.flushDraftRecovery()).toBe(false);
    expect(reopened.getSnapshot().recovery.retained[0]?.draft).toEqual(original);
    expect(reopened.getDraft(restored.map.id, root.id)).toEqual(original);
    await reopened.retryDraftRecovery();
    await reopened.flushDraftRecovery();
    expect((await recovery.load()).entries).toHaveLength(1);
  });

  it('does not retire unapplied inverse intent when an earlier failed apply is later saved as its undo', async () => {
    const { workspace, ports, recovery } = await setup();
    const original = workspace.getDraft('one', 'root')!;
    vi.mocked(ports.save).mockRejectedValueOnce(new DesktopPortError('STORAGE_ERROR', 'Apply failed.'));
    workspace.changeDraft('one', 'root', { ...original.fields, text: 'Unpersisted B' });
    workspace.applyDraft('one', 'root');
    await workspace.save();
    workspace.undo();
    await workspace.save();
    expect(workspace.currentDocument()?.map.nodes[0]?.text).toBe('First');
    expect(workspace.getDraft('one', 'root')?.fields.text).toBe('Unpersisted B');
    expect(workspace.getDraft('one', 'root')?.original).toEqual(original.original);
    await workspace.flushDraftRecovery();
    expect((await recovery.load()).entries[0]?.draft.fields.text).toBe('Unpersisted B');
  });

  it('retains failed inverse content and its redo stack, allowing explicit retry at the same storage revision', async () => {
    const { workspace, ports, repository } = await setup();
    workspace.renameMap('one', 'Renamed');
    await workspace.save();
    vi.mocked(ports.save).mockRejectedValueOnce(new DesktopPortError('STORAGE_ERROR', 'Inverse write failed.'));
    workspace.undo();
    expect(await workspace.save()).toBe(false);
    expect(workspace.currentDocument()?.map.title).toBe('First');
    expect(workspace.getSnapshot()).toMatchObject({ dirty: true, redoLabel: 'Rename map' });
    expect((await repository.loadLibrary()).library.documents[0]?.map.title).toBe('Renamed');
    const revision = vi.mocked(ports.save).mock.calls.at(-1)![1];
    expect(await workspace.save()).toBe(true);
    expect(vi.mocked(ports.save).mock.calls.at(-1)![1]).toBe(revision);
    expect(workspace.redo()).toBe(true);
    await workspace.save();
    expect(workspace.currentDocument()?.map.title).toBe('Renamed');
    await workspace.flushDraftRecovery();
  });

  it('clears history on inverse CAS failure without overwriting remote changes or newest drafts, then clears on explicit reload', async () => {
    const { workspace, ports, repository } = await setup();
    workspace.renameMap('one', 'Local title');
    await workspace.save();
    const saved = await repository.loadLibrary();
    const remote = editNode(renameMap(saved.library, 'two', 'Remote title'), 'one', 'root', { text: 'Remote node' });
    await repository.saveLibrary(remote, saved.revision);
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Newest draft' });
    workspace.undo();
    await workspace.save();
    expect(workspace.getSnapshot()).toMatchObject({ storageConflict: true, undoLabel: null, redoLabel: null, dirty: true });
    expect(workspace.getSnapshot().historyNotice).toContain('cleared after a storage conflict');
    expect(workspace.redo()).toBe(false);
    expect(workspace.getSnapshot().error).toContain('Resolve the storage version conflict');
    const calls = vi.mocked(ports.save).mock.calls.length;
    expect(await workspace.save()).toBe(false);
    expect(vi.mocked(ports.save).mock.calls).toHaveLength(calls);
    await workspace.reloadSaved();
    expect(workspace.getSnapshot()).toMatchObject({ dirty: false, storageConflict: false, undoLabel: null, redoLabel: null });
    expect(workspace.getSnapshot().library).toEqual(remote);
    expect(workspace.getDraft('one', 'root')?.fields.text).toBe('Newest draft');
    expect(workspace.getSnapshot().historyNotice).toContain('explicit reload');
    await workspace.flushDraftRecovery();
  });

  it('keeps history on failed reload, blocks admission during load/save, and rejects empty actions explicitly', async () => {
    const { workspace, ports } = await setup();
    expect(workspace.undo()).toBe(false);
    expect(workspace.getSnapshot().error).toContain('no action');
    workspace.clearError();
    expect(workspace.getSnapshot().error).toBeNull();
    workspace.renameMap('one', 'Changed');
    await workspace.save();
    vi.mocked(ports.load).mockRejectedValueOnce(new Error('Read failed.'));
    await workspace.reloadSaved();
    expect(workspace.getSnapshot().undoLabel).toBe('Rename map');
    const load = deferred<LibrarySnapshot>();
    vi.mocked(ports.load).mockReturnValueOnce(load.promise);
    const reload = workspace.reloadSaved();
    expect(workspace.undo()).toBe(false);
    expect(workspace.getSnapshot().error).toContain('library reload');
    load.resolve({ library: fixture(), revision: 1 });
    await reload;
    const save = deferred<LibrarySnapshot>();
    vi.mocked(ports.save).mockReturnValueOnce(save.promise);
    workspace.renameMap('one', 'Pending');
    expect(workspace.undo()).toBe(false);
    expect(workspace.getSnapshot().error).toContain('current save');
    save.resolve({ library: workspace.getSnapshot().library!, revision: 2 });
    await workspace.save();
    expect(workspace.undo()).toBe(true);
    await workspace.save();
    await workspace.flushDraftRecovery();
  });

  it.each(['revision', 'content'])('rejects a wrong %s acknowledgment without retiring drafts or history', async (kind) => {
    const { workspace, ports, recovery } = await setup();
    vi.mocked(ports.save).mockImplementationOnce(async (library, revision) => ({
      library: kind === 'content' ? fixture() : library,
      revision: kind === 'revision' ? revision : revision + 1,
    }));
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Keep B' });
    workspace.applyDraft('one', 'root');
    expect(await workspace.save()).toBe(false);
    expect(workspace.getSnapshot()).toMatchObject({ dirty: true, undoLabel: 'Apply node fields' });
    expect(workspace.getSnapshot().saveError).toContain('Unexpected library save acknowledgment');
    expect(workspace.getDraft('one', 'root')?.fields.text).toBe('Keep B');
    await workspace.flushDraftRecovery();
    expect((await recovery.load()).entries[0]?.draft.fields.text).toBe('Keep B');
  });

  it('blocks inverse admission while generation is pending and never admits canceled late callbacks', async () => {
    const response = deferred<readonly GenerationChange[]>();
    const { workspace, ports } = await setup({ generate: vi.fn(() => response.promise) });
    workspace.renameMap('one', 'Changed');
    await workspace.save();
    const generation = workspace.generate('one', 'root', 'expand');
    await vi.waitFor(() => expect(ports.generate).toHaveBeenCalledOnce());
    const library = workspace.getSnapshot().library;
    expect(workspace.undo()).toBe(false);
    expect(workspace.getSnapshot().library).toBe(library);
    expect(workspace.getSnapshot().error).toContain('Finish or cancel generation');
    await workspace.cancelGeneration();
    workspace.undo();
    await workspace.save();
    response.resolve([{ kind: 'upsert', nodeId: 'late', parentId: 'root', text: 'Late AI', description: '' }]);
    await generation;
    expect(workspace.currentDocument()?.map.nodes.some((node) => node.id === 'late')).toBe(false);
    expect(workspace.currentDocument()?.activeGeneration).toBeNull();
    expect(workspace.getSnapshot()).toMatchObject({ generation: null, generationStatus: null, redoLabel: 'Rename map' });
    workspace.redo();
    await workspace.save();
    expect(ports.generate).toHaveBeenCalledOnce();
    await workspace.flushDraftRecovery();
  });

  it('records automatic and selected AI applications, drops proposals on undo, and preserves edited AI protections', async () => {
    const { workspace, ports, repository } = await setup({
      generate: vi.fn<WorkspacePorts['generate']>(async () => [
        { kind: 'upsert', nodeId: 'generated', parentId: 'root', text: 'Automatic', description: 'Baseline' },
        { kind: 'upsert', nodeId: 'leaf', parentId: 'branch', text: 'Suggested', description: 'Suggested description' },
      ]),
    });
    await workspace.generate('one', 'root', 'refresh');
    expect(workspace.getSnapshot().undoLabel).toBe('Apply automatic AI content');
    workspace.toggleProposal('one', 'leaf');
    workspace.approveProposals('one');
    await workspace.save();
    expect(workspace.getSnapshot().undoLabel).toBe('Apply selected AI proposals');
    workspace.undo();
    await workspace.save();
    expect(workspace.currentDocument()?.map.nodes.find((node) => node.id === 'leaf')?.text).toBe('Leaf');
    expect(workspace.getSnapshot().proposals.size).toBe(0);
    workspace.undo();
    await workspace.save();
    expect(workspace.currentDocument()?.retiredNodeIds).toContain('generated');
    workspace.redo();
    await workspace.save();
    const generated = workspace.currentDocument()!.map.nodes.find((node) => node.text === 'Automatic')!;
    expect(generated.id).not.toBe('generated');
    expect(workspace.currentDocument()?.nodeMetadata.find((item) => item.nodeId === generated.id)?.provenance)
      .toMatchObject({ kind: 'ai', userEdited: true });
    workspace.redo();
    await workspace.save();
    expect(workspace.currentDocument()?.map.nodes.find((node) => node.id === 'leaf')?.text).toBe('Suggested');
    expect(ports.generate).toHaveBeenCalledOnce();
    expect((await repository.loadLibrary()).library).toEqual(workspace.getSnapshot().library);
    await workspace.flushDraftRecovery();
  });

  it('does not record generation initiation/cancellation, navigation, folding, settings or recovery reset as history', async () => {
    const initial = beginGeneration(fixture(), 'one', 'root').library;
    const original = createNodeDraft(initial.documents[0]!, 'root');
    const { workspace } = await setup({}, initial, [{
      mapId: 'one', nodeId: 'root', draft: { ...original, fields: { ...original.fields, text: 'Recovered' } },
    }]);
    workspace.toggleNode('root');
    workspace.toggleWorld('one');
    workspace.showLibrary('collection');
    workspace.showSettings();
    workspace.openWorld('one');
    workspace.selectNode('branch');
    workspace.followWorld('branch');
    workspace.back();
    workspace.resetDraft('one', 'root');
    await workspace.flushDraftRecovery();
    expect(workspace.getSnapshot().undoLabel).toBeNull();
    await workspace.generate('one', 'root', 'expand');
    expect(workspace.getSnapshot().undoLabel).toBeNull();
    expect(workspace.getSnapshot().redoLabel).toBeNull();
    expect(workspace.getSnapshot().library?.documents[0]?.map.nodes[0]?.text).toBe('First');
  });

  it('invalidates redo with each new applied domain action and remaps creation/selection on redo', async () => {
    const { workspace } = await setup();
    await workspace.createMap('Created', false, { mapId: 'one', nodeId: 'leaf' });
    const created = workspace.currentDocument()!;
    workspace.undo();
    await workspace.save();
    workspace.redo();
    await workspace.save();
    const restored = workspace.currentDocument()!;
    expect(restored.map.id).not.toBe(created.map.id);
    expect(workspace.getSnapshot().selectedNodes.get(restored.map.id)).toBe(restored.map.nodes[0]?.id);
    workspace.addNode(restored.map.id, restored.map.nodes[0]!.id, 'New child');
    await workspace.save();
    const child = workspace.getSnapshot().selectedNodes.get(restored.map.id)!;
    workspace.undo();
    await workspace.save();
    workspace.redo();
    await workspace.save();
    const newChild = workspace.getSnapshot().selectedNodes.get(restored.map.id)!;
    expect(newChild).not.toBe(child);
    workspace.reparent(restored.map.id, newChild, null);
    await workspace.save();
    workspace.undo();
    await workspace.save();
    workspace.renameMap(restored.map.id, 'New action');
    await workspace.save();
    expect(workspace.getSnapshot().redoLabel).toBeNull();
    expect(nodeFields(workspace.currentDocument()!, newChild).text).toBe('New child');
    await workspace.flushDraftRecovery();
  });

  it('keeps older recovery removals copyable when a late acknowledgment arrives after a new undo draft checkpoint', async () => {
    const gate = deferred<RecoverySnapshot>();
    const { workspace, ports, recovery } = await setup();
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Old draft' });
    await workspace.flushDraftRecovery();
    const current = await recovery.load();
    vi.mocked(ports.saveDrafts).mockImplementationOnce((entries, revision) => {
      expect(entries).toEqual([]);
      expect(revision).toBe(current.revision);
      return gate.promise;
    });
    workspace.resetDraft('one', 'root');
    const removing = workspace.flushDraftRecovery();
    await vi.waitFor(() => expect(workspace.getSnapshot().recovery.status).toBe('saving'));
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Latest draft' });
    workspace.renameMap('one', 'Changed');
    await workspace.save();
    workspace.undo();
    await workspace.save();
    gate.resolve(await recovery.save([], current.revision));
    await removing;
    await workspace.flushDraftRecovery();
    expect(workspace.getDraft('one', 'root')?.fields.text).toBe('Latest draft');
    expect((await recovery.load()).entries[0]?.draft.fields.text).toBe('Latest draft');
    expect(workspace.getSnapshot().recovery.retained).toEqual([]);
  });

  it('round-trips every collection and world-link action through repository CAS without altering independent map content', async () => {
    const { workspace } = await setup();
    const compareCollections = (actual: MapLibrary['collections'], expected: MapLibrary['collections'], restored: readonly string[]) => {
      expect(actual.map(({ title, mapIds }) => ({ title, mapIds }))).toEqual(expected.map(({ title, mapIds }) => ({ title, mapIds })));
      expected.forEach((collection, index) => {
        if (restored.includes(collection.id)) expect(actual[index]!.id).not.toBe(collection.id);
        else expect(actual[index]!.id).toBe(collection.id);
      });
    };
    const roundTrip = async (label: string, action: () => void) => {
      const before = workspace.getSnapshot().library!;
      action();
      await workspace.save();
      const after = workspace.getSnapshot().library!;
      expect(workspace.getSnapshot().undoLabel).toBe(label);
      expect(workspace.undo()).toBe(true);
      await workspace.save();
      expect(workspace.getSnapshot().library?.links).toEqual(before.links);
      compareCollections(workspace.getSnapshot().library!.collections, before.collections,
        before.collections.filter((item) => !after.collections.some((other) => other.id === item.id)).map((item) => item.id));
      expect(workspace.getSnapshot().library?.documents.map((document) => document.map)).toEqual(before.documents.map((document) => document.map));
      expect(workspace.redo()).toBe(true);
      await workspace.save();
      expect(workspace.getSnapshot().library?.links).toEqual(after.links);
      compareCollections(workspace.getSnapshot().library!.collections, after.collections,
        after.collections.filter((item) => !before.collections.some((other) => other.id === item.id)).map((item) => item.id));
      expect(workspace.getSnapshot().library?.documents.map((document) => document.map)).toEqual(after.documents.map((document) => document.map));
    };
    await roundTrip('Attach world link', () => workspace.linkWorld('one', 'root', 'two'));
    await roundTrip('Detach world link', () => workspace.detachWorld('one', 'root'));
    await roundTrip('Create collection', () => workspace.createCollection('New collection'));
    const collectionId = workspace.getSnapshot().library!.collections.at(-1)!.id;
    await roundTrip('Rename collection', () => workspace.renameCollection(collectionId, 'Renamed'));
    await roundTrip('Add collection membership', () => workspace.setMembership(collectionId, 'two', true));
    await roundTrip('Remove collection membership', () => workspace.setMembership(collectionId, 'two', false));
    await roundTrip('Delete collection', () => workspace.deleteCollection(collectionId));
    await workspace.flushDraftRecovery();
  });

  it('rejects a restoration identity failure atomically, retaining local history and orphan fields', async () => {
    const { workspace, ports } = await setup({ newId: () => 'one' });
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Keep draft' });
    workspace.deleteMap('one');
    await workspace.save();
    const before = workspace.getSnapshot().library;
    const calls = vi.mocked(ports.save).mock.calls.length;
    expect(workspace.undo()).toBe(false);
    expect(workspace.getSnapshot().library).toBe(before);
    expect(workspace.getSnapshot()).toMatchObject({ undoLabel: 'Delete map', redoLabel: null });
    expect(workspace.getSnapshot().error).toContain('fresh, unused identity');
    expect(workspace.getDraft('one', 'root')?.fields.text).toBe('Keep draft');
    expect(vi.mocked(ports.save).mock.calls).toHaveLength(calls);
    await workspace.flushDraftRecovery();
  });

  it('carries the original pending-apply recovery envelope into new identities when both apply and deletion writes fail', async () => {
    const { workspace, ports, recovery } = await setup();
    const original = workspace.getDraft('one', 'root')!;
    vi.mocked(ports.save).mockRejectedValueOnce(new DesktopPortError('STORAGE_ERROR', 'Apply failed.'));
    workspace.changeDraft('one', 'root', { ...original.fields, text: 'Applied B' });
    workspace.applyDraft('one', 'root');
    await workspace.save();
    workspace.changeDraft('one', 'root', { ...original.fields, text: 'Latest C' });
    vi.mocked(ports.save).mockRejectedValueOnce(new DesktopPortError('STORAGE_ERROR', 'Delete failed.'));
    workspace.deleteMap('one');
    await workspace.save();
    expect(workspace.undo()).toBe(true);
    const document = workspace.currentDocument()!;
    const root = document.map.nodes.find((node) => node.parentId === null)!;
    expect(workspace.getDraft(document.map.id, root.id)).toEqual({
      fields: { ...original.fields, text: 'Latest C' }, original: original.original, base: original.base,
    });
    await workspace.save();
    await workspace.flushDraftRecovery();
    const checkpoint = await recovery.load();
    expect(checkpoint.entries).toHaveLength(2);
    for (const entry of checkpoint.entries) {
      expect(entry.draft.fields.text).toBe('Latest C');
      expect(entry.draft.original).toEqual(original.original);
      expect(entry.draft.base).toBe(original.base);
    }
  });
});
