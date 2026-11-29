import { describe, expect, it, vi } from 'vitest';
import {
  addMap, addNode, beginGeneration, createMapLibrary, createTopicMap, editNode, linkMaps, removeMap, removeNode,
} from '@temivo/core';
import type { GenerationChange, MapLibrary } from '@temivo/core';
import { createNodeDraft, isDraftDirty, nodeFingerprint, projectNodes } from '../entities/map';
import type { RecoveryEntry, RecoverySnapshot } from '../../../shared/desktop-api';
import { DesktopPortError, isRecoverableDraft, Workspace } from './workspace';
import type { WorkspacePorts } from './workspace';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fixture() {
  let library = createMapLibrary([createTopicMap('one', 'root', 'First world'), createTopicMap('two', 'root', 'Second world')]);
  library = addNode(library, 'one', { id: 'manual', parentId: 'root', text: 'My work' });
  return linkMaps(library, { sourceMapId: 'one', sourceNodeId: 'manual', targetMapId: 'two' });
}

async function setup(overrides: Partial<WorkspacePorts> = {}, initial = fixture()) {
  let revision = 0;
  let nextId = 0;
  const ports: WorkspacePorts = {
    loadDrafts: vi.fn(async () => ({ revision: 0, entries: [] })),
    saveDrafts: vi.fn(async (entries, revision) => ({ revision: revision + 1, entries })),
    load: vi.fn(async () => ({ library: initial, revision })),
    save: vi.fn(async (library, expectedRevision) => {
      if (expectedRevision !== revision) throw new DesktopPortError('VERSION_CONFLICT', 'Another window saved this library.');
      revision += 1;
      return { library, revision };
    }),
    generate: vi.fn(async () => []),
    cancel: vi.fn(async () => undefined),
    newId: () => `new-${++nextId}`,
    ...overrides,
  };
  const workspace = new Workspace(ports);
  await workspace.initialize();
  workspace.openWorld(initial.documents[0]?.map.id ?? 'one');
  return { workspace, ports };
}

describe('renderer workspace with isolated injected ports', () => {
  it('quick-adds child and sibling with fresh IDs, selected-node ancestor expansion, normal save/history and independent worlds', async () => {
    const { workspace, ports } = await setup();
    workspace.toggleNode('root');
    const childId = workspace.quickAddNode('one', 'manual', 'child')!;
    await workspace.save();
    expect(childId).toBe('new-1');
    expect(workspace.currentDocument()?.map.nodes.find((node) => node.id === childId)).toMatchObject({ parentId: 'manual', text: '' });
    expect(projectNodes(workspace.currentDocument()!, workspace.getSnapshot().expandedNodes.get('one')!).some((row) => row.node.id === childId)).toBe(true);
    expect(workspace.getSnapshot().selectedNodes.get('one')).toBe(childId);
    const siblingId = workspace.quickAddNode('one', childId, 'sibling')!;
    await workspace.save();
    expect(siblingId).toBe('new-2');
    expect(workspace.currentDocument()?.map.nodes.find((node) => node.id === siblingId)?.parentId).toBe('manual');
    expect(workspace.getSnapshot().undoLabel).toBe('Add node');
    expect(workspace.getSnapshot().library?.documents[1]).toEqual(fixture().documents[1]);
    workspace.undo();
    await workspace.save();
    expect(workspace.currentDocument()?.map.nodes.some((node) => node.id === siblingId)).toBe(false);
    workspace.redo();
    await workspace.save();
    expect(workspace.currentDocument()?.map.nodes.at(-1)?.id).not.toBe(siblingId);
    expect(workspace.getSnapshot().library?.documents[1]?.map).toEqual(fixture().documents[1]?.map);
    expect(workspace.getSnapshot().library?.documents[1]?.nodeMetadata).toEqual(fixture().documents[1]?.nodeMetadata);
    expect(workspace.getSnapshot().library?.links).toEqual(fixture().links);
    workspace.openWorld('two');
    expect(workspace.quickAddNode('one', 'root', 'child')).toBeNull();
    workspace.openWorld('one');
    expect(workspace.quickAddNode('one', 'missing', 'child')).toBeNull();
    expect(workspace.getSnapshot().error).toContain('available node');
    const rootId = workspace.quickAddNode('one', 'root', 'sibling')!;
    await workspace.save();
    expect(workspace.currentDocument()?.map.nodes.find((node) => node.id === rootId)?.parentId).toBeNull();
    expect(ports.save).toHaveBeenCalled();
  });

  it('reports quick-add save/ID failures explicitly and retains existing draft intent', async () => {
    const gate = deferred<{ library: MapLibrary; revision: number }>();
    const { workspace } = await setup({ save: () => gate.promise });
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Keep me' });
    const draft = workspace.getDraft('one', 'root');
    workspace.renameMap('one', 'Waiting');
    expect(workspace.quickAddNode('one', 'root', 'child')).toBeNull();
    expect(workspace.getSnapshot().error).toContain('current save');
    gate.resolve({ library: workspace.getSnapshot().library!, revision: 1 });
    await workspace.save();
    expect(workspace.getDraft('one', 'root')).toBe(draft);
    const failed = await setup({ newId: () => { throw new Error('ID fixture failure'); } });
    expect(failed.workspace.quickAddNode('one', 'root', 'child')).toBeNull();
    expect(failed.workspace.getSnapshot().error).toBe('ID fixture failure');
    await workspace.flushDraftRecovery();
  });

  it('keeps camera/offsets across map navigation without saving, revision changes, generation or history', async () => {
    const { workspace, ports } = await setup();
    const before = workspace.getSnapshot().library;
    workspace.rememberCamera('one', { viewport: { x: 25, y: -30, scale: 1.4 }, size: { width: 350, height: 450 } });
    workspace.moveCanvasNode('one', 'manual', { x: 75, y: 90 });
    workspace.moveCanvasNode('one', 'root', { x: 0, y: 0 });
    workspace.followWorld('manual');
    workspace.rememberCamera('two', { viewport: { x: -25, y: 70, scale: 0.5 }, size: { width: 500, height: 600 } });
    workspace.moveCanvasNode('two', 'root', { x: -40, y: 20 });
    workspace.back();
    expect(workspace.getSnapshot().canvasPresentations.get('one')?.camera?.viewport).toEqual({ x: 25, y: -30, scale: 1.4 });
    expect(workspace.getSnapshot().canvasPresentations.get('one')?.offsets.size).toBe(1);
    workspace.showSettings();
    workspace.openWorld('one');
    expect(workspace.getSnapshot().canvasPresentations.get('one')?.offsets.get('manual')).toEqual({ x: 75, y: 90 });
    expect(workspace.getSnapshot().library).toBe(before);
    expect(workspace.getSnapshot()).toMatchObject({ revision: 0, undoLabel: null, redoLabel: null, dirty: false });
    expect(ports.save).not.toHaveBeenCalled();
    expect(ports.generate).not.toHaveBeenCalled();
    workspace.moveCanvasNode('one', 'missing', { x: 1, y: 1 });
    expect(workspace.getSnapshot().error).toContain('no longer available');
    workspace.rememberCamera('missing', { viewport: { x: 0, y: 0, scale: 1 }, size: { width: 1, height: 1 } });
    expect(workspace.getSnapshot().canvasPresentations.has('missing')).toBe(false);
    workspace.moveCanvasNode('one', 'manual', { x: 0, y: 0 });
    expect(workspace.getSnapshot().canvasPresentations.get('one')!.offsets.has('manual')).toBe(false);
    workspace.moveCanvasNode('one', 'manual', { x: 200, y: 200 });
    workspace.deleteNode('one', 'manual');
    await workspace.save();
    expect(workspace.getSnapshot().canvasPresentations.get('one')!.offsets.has('manual')).toBe(false);
    workspace.undo();
    await workspace.save();
    const restored = workspace.currentDocument()!.map.nodes.find((node) => node.text === 'My work')!;
    expect(restored.id).not.toBe('manual');
    expect(workspace.getSnapshot().canvasPresentations.get('one')!.offsets.has(restored.id)).toBe(false);
    workspace.deleteMap('two');
    await workspace.save();
    expect(workspace.getSnapshot().canvasPresentations.has('two')).toBe(false);
    const fresh = await setup();
    expect(fresh.workspace.getSnapshot().canvasPresentations.size).toBe(0);
  });

  it('rejects stale inline/inspector comparisons after typing or newer saved content without losing original fields', async () => {
    const { workspace } = await setup();
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'First intent' });
    const reviewed = workspace.getDraft('one', 'root')!;
    const fingerprint = nodeFingerprint(workspace.currentDocument()!, 'root');
    workspace.changeDraft('one', 'root', { ...reviewed.fields, text: 'Newest typing' });
    expect(workspace.applyReviewedDraft('one', 'root', reviewed, fingerprint)).toBe(false);
    expect(workspace.getDraft('one', 'root')?.fields.text).toBe('Newest typing');
    expect(workspace.applyReviewedDraft('one', 'root', workspace.getDraft('one', 'root')!, 'obsolete')).toBe(false);
    expect(workspace.applyReviewedDraft('missing', 'root', reviewed, fingerprint)).toBe(false);
    expect(workspace.applyReviewedDraft('one', 'missing', reviewed, fingerprint)).toBe(false);
    expect(workspace.applyReviewedDraft('one', 'root', workspace.getDraft('one', 'root')!, fingerprint)).toBe(true);
    await workspace.save();
    expect(workspace.currentDocument()?.map.nodes[0]?.text).toBe('Newest typing');
    expect(workspace.getSnapshot().undoLabel).toBe('Apply node fields');
    workspace.undo();
    await workspace.save();
    expect(workspace.currentDocument()?.map.nodes[0]?.text).toBe('First world');
    await workspace.flushDraftRecovery();
  });

  it('reports failures before a library exists, does not apply missing drafts, and recovers through explicit initialization', async () => {
    const load = vi.fn<WorkspacePorts['load']>().mockRejectedValueOnce(null)
      .mockResolvedValue({ library: fixture(), revision: 0 });
    const { workspace, ports } = await setup({ load });
    expect(workspace.getSnapshot().error).toBe('Could not load your library. No data has been replaced.');
    expect(await workspace.save()).toBe(false);
    expect(workspace.getSnapshot().error).toContain('must be loaded');
    expect(workspace.applyDraft('missing', 'missing')).toBe(false);
    expect(workspace.getSnapshot().error).toContain('no longer available');
    expect(ports.save).not.toHaveBeenCalled();
    await workspace.initialize();
    workspace.openWorld('one');
    expect(workspace.getSnapshot().error).toBeNull();
    expect(workspace.currentDocument()?.map.title).toBe('First world');
  });

  it('keeps local library and drafts when explicit reload fails with a non-Error transport rejection', async () => {
    const { workspace, ports } = await setup();
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Keep typed text' });
    const library = workspace.getSnapshot().library;
    vi.mocked(ports.load).mockRejectedValueOnce('fixture failure');
    await workspace.reloadSaved();
    expect(workspace.getSnapshot()).toMatchObject({ loading: false, library, error: 'Reload failed. Your local work has been kept.' });
    expect(workspace.getDraft('one', 'root')?.fields.text).toBe('Keep typed text');
    expect(ports.save).not.toHaveBeenCalled();
    await workspace.flushDraftRecovery();
  });

  it('prevents changes during reload but keeps typing, then preserves that draft when the pending load completes', async () => {
    const next = deferred<{ library: MapLibrary; revision: number }>();
    const { workspace, ports } = await setup();
    vi.mocked(ports.load).mockReturnValueOnce(next.promise);
    const reload = workspace.reloadSaved();
    const before = workspace.getSnapshot().library;
    workspace.renameMap('one', 'Must not rename while reloading');
    expect(workspace.getSnapshot().library).toBe(before);
    expect(workspace.getSnapshot().error).toContain('Wait for the library reload');
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Typing while loading' });
    next.resolve({ library: fixture(), revision: 2 });
    await reload;
    expect(workspace.getDraft('one', 'root')?.fields.text).toBe('Typing while loading');
    expect(ports.save).not.toHaveBeenCalled();
    await workspace.flushDraftRecovery();
  });

  it('rejects results behind a failed concurrent library save while preserving both structural edits and newer drafts', async () => {
    const response = deferred<readonly GenerationChange[]>();
    const saving = deferred<{ library: MapLibrary; revision: number }>();
    const save = vi.fn<WorkspacePorts['save']>()
      .mockImplementationOnce(async (library, revision) => ({ library, revision: revision + 1 }))
      .mockImplementationOnce(() => saving.promise);
    const { workspace, ports } = await setup({ save, generate: vi.fn(() => response.promise) });
    const generation = workspace.generate('one', 'root', 'expand');
    await vi.waitFor(() => expect(ports.generate).toHaveBeenCalledOnce());
    workspace.renameMap('two', 'Local structural change');
    workspace.selectNode('manual');
    workspace.changeDraft('one', 'manual', { ...workspace.getDraft('one', 'manual')!.fields, text: 'Unapplied draft' });
    response.resolve([{ kind: 'upsert', nodeId: 'must-not-apply', parentId: 'root', text: 'Blocked AI result', description: '' }]);
    saving.reject(new Error('Concurrent library write failed.'));
    await generation;
    expect(workspace.currentDocument()?.map.nodes.some((node) => node.id === 'must-not-apply')).toBe(false);
    expect(workspace.getSnapshot()).toMatchObject({ dirty: true, generation: null });
    expect(workspace.getSnapshot().library?.documents[1]?.map.title).toBe('Local structural change');
    expect(workspace.getSnapshot().error).toContain('saving your current work failed');
    expect(workspace.getDraft('one', 'manual')?.fields.text).toBe('Unapplied draft');
    await workspace.flushDraftRecovery();
  });

  it('retains cancellation failure information and ignores a late rejected provider response', async () => {
    const response = deferred<readonly GenerationChange[]>();
    const { workspace, ports } = await setup({ generate: vi.fn(() => response.promise), cancel: async () => { throw null; } });
    const generation = workspace.generate('one', 'root', 'expand');
    await vi.waitFor(() => expect(ports.generate).toHaveBeenCalledOnce());
    await workspace.cancelGeneration();
    expect(workspace.getSnapshot().error).toBe('The provider could not confirm cancellation. Any late result will be ignored.');
    response.reject(new Error('Late rejected response must not replace the cancellation notice.'));
    await generation;
    expect(workspace.getSnapshot().error).toContain('could not confirm cancellation');
    expect(workspace.getSnapshot().generation).toBeNull();
    expect(workspace.currentDocument()?.map.nodes).toHaveLength(2);
  });

  it('reports unfinished saved generation without dispatching and saves a newly created map before optional initial generation', async () => {
    const unfinished = beginGeneration(fixture(), 'one', 'root', 'expand');
    const { workspace, ports } = await setup({}, unfinished.library);
    expect(workspace.getSnapshot().generationStatus).toContain('previous generation did not finish');
    expect(ports.generate).not.toHaveBeenCalled();
    await workspace.createMap('Generated new world', true);
    expect(ports.generate).toHaveBeenCalledOnce();
    expect(workspace.currentDocument()?.map.title).toBe('Generated new world');
    expect(workspace.getSnapshot()).toMatchObject({ dirty: false, generation: null, error: null });
    expect(ports.save).toHaveBeenCalledTimes(3);
  });

  it.each(['constructor', 'toString', '__proto__'])('supports the valid map/node identifier %s throughout navigation and generation', async (id) => {
    let initial = createMapLibrary([createTopicMap(id, id, `World ${id}`), createTopicMap('other-world', 'root', 'Other world')]);
    initial = addNode(initial, id, { id: 'manual', parentId: id, text: 'My branch' });
    initial = linkMaps(initial, { sourceMapId: id, sourceNodeId: id, targetMapId: 'other-world' });
    const { workspace, ports } = await setup({
      generate: vi.fn<WorkspacePorts['generate']>(async () => [
        { kind: 'upsert', nodeId: 'new-ai', parentId: id, text: 'New AI content', description: '' },
        { kind: 'upsert', nodeId: 'manual', parentId: id, text: 'Explicit proposal', description: '' },
      ]),
    }, initial);
    expect(workspace.getSnapshot().error).toBeNull();
    expect(workspace.getDraft(id, id)).toBeDefined();
    workspace.changeDraft(id, id, { ...workspace.getDraft(id, id)!.fields, description: 'Preserved context' });
    expect(workspace.applyDraft(id, id)).toBe(true);
    await workspace.save();
    await workspace.generate(id, id, 'refresh');
    expect(ports.generate).toHaveBeenCalledOnce();
    expect(workspace.currentDocument()?.map.nodes.some((node) => node.id === 'new-ai')).toBe(true);
    workspace.toggleProposal(id, 'manual');
    expect(workspace.approveProposals(id)).toBe(true);
    await workspace.save();
    expect(workspace.currentDocument()?.map.nodes.find((node) => node.id === 'manual')?.text).toBe('Explicit proposal');
    workspace.followWorld(id);
    expect(workspace.currentDocument()?.map.id).toBe('other-world');
    workspace.back();
    expect(workspace.currentDocument()?.map.id).toBe(id);
    workspace.showLibrary();
    workspace.openWorld(id);
    expect(workspace.getSnapshot().error).toBeNull();
    expect(workspace.getDraft(id, id)?.fields.description).toBe('Preserved context');
    workspace.changeDraft(id, id, { ...workspace.getDraft(id, id)!.fields, text: 'Unapplied during reload' });
    await workspace.reloadSaved();
    workspace.openWorld(id);
    expect(workspace.getDraft(id, id)?.fields.text).toBe('Unapplied during reload');
    expect(workspace.getSnapshot().selectedNodes.get(id)).toBe(id);
    expect(workspace.getSnapshot().expandedNodes.get(id)).toContain(id);
    expect(workspace.getSnapshot().proposals.size).toBe(0);
  });

  describe('durable workspace node drafts without application or provider runtime', () => {
    function recoveryPorts(initial: readonly RecoveryEntry[] = []) {
      let snapshot: RecoverySnapshot = { entries: initial, revision: 0 };
      const loadDrafts = vi.fn(async () => snapshot);
      const saveDrafts = vi.fn<WorkspacePorts['saveDrafts']>(async (entries, revision) => {
        if (revision !== snapshot.revision) throw new DesktopPortError('VERSION_CONFLICT', 'Draft checkpoint changed.');
        snapshot = { entries, revision: revision + 1 };
        return snapshot;
      });
      return { loadDrafts, saveDrafts, snapshot: () => snapshot };
    }

    function draftEntry(text = 'Recovered', mapId = 'one', nodeId = 'root'): RecoveryEntry {
      const document = fixture().documents.find((item) => item.map.id === 'one')!;
      const draft = createNodeDraft(document, 'root');
      return { mapId, nodeId, draft: {
        ...draft, fields: { text, description: 'Recovered description', instructions: 'Recovered context', detail: 'detailed', depth: 'unfinished' },
      } };
    }

    it('keeps acknowledged applied recovery protected when another window changes the same node and a disjoint draft triggers retry', async () => {
      const storage = recoveryPorts();
      const first = (await setup({
        ...storage, save: async () => { throw new DesktopPortError('STORAGE_ERROR', 'Library save failed.'); },
      })).workspace;
      first.changeDraft('one', 'root', { ...first.getDraft('one', 'root')!.fields, text: 'Applied B' });
      expect(await first.flushDraftRecovery()).toBe(true);
      expect(first.applyDraft('one', 'root')).toBe(true);
      expect(await first.save()).toBe(false);
      const second = (await setup(storage)).workspace;
      second.changeDraft('one', 'root', { ...second.getDraft('one', 'root')!.fields, text: 'Other window C' });
      expect(await second.flushDraftRecovery()).toBe(true);
      first.selectNode('manual');
      first.changeDraft('one', 'manual', { ...first.getDraft('one', 'manual')!.fields, text: 'Disjoint X' });
      expect(await first.flushDraftRecovery()).toBe(false);
      await first.retryDraftRecovery();
      await first.flushDraftRecovery();
      expect(storage.snapshot().entries.find((item) => item.nodeId === 'root')?.draft.fields.text).toBe('Other window C');
      expect(first.getSnapshot().recovery).toMatchObject({ status: 'conflict' });
      expect(first.getSnapshot().recovery.conflicts[0]).toMatchObject({
        local: { draft: { fields: { text: 'Applied B' } } },
        stored: { draft: { fields: { text: 'Other window C' } } },
      });
      expect(first.getDraft('one', 'manual')?.fields.text).toBe('Disjoint X');
      await first.reloadSaved();
      expect(first.resolveDraftRecovery(first.getSnapshot().recovery.conflicts, 'stored')).toBe(true);
      expect(await first.flushDraftRecovery()).toBe(true);
      expect(storage.snapshot().entries.find((item) => item.nodeId === 'root')?.draft.fields.text).toBe('Other window C');
      expect(storage.snapshot().entries.find((item) => item.nodeId === 'manual')?.draft.fields.text).toBe('Disjoint X');
      expect(first.getDraft('one', 'root')?.fields.text).toBe('Other window C');
      expect(first.currentDocument()?.map.nodes[0]?.text).toBe('First world');
    });

    it('preserves the latest return-to-saved fields during reload after an applied library save failed', async () => {
      const storage = recoveryPorts();
      const { workspace } = await setup({
        ...storage, save: async () => { throw new DesktopPortError('STORAGE_ERROR', 'Library save failed.'); },
      });
      const saved = workspace.getDraft('one', 'root')!;
      workspace.changeDraft('one', 'root', { ...saved.fields, text: 'Applied B' });
      workspace.applyDraft('one', 'root');
      expect(await workspace.save()).toBe(false);
      workspace.changeDraft('one', 'root', saved.fields);
      expect(isDraftDirty(workspace.getDraft('one', 'root')!)).toBe(true);
      await workspace.reloadSaved();
      expect(workspace.getDraft('one', 'root')?.fields).toEqual(saved.fields);
      expect(workspace.currentDocument()?.map.nodes[0]?.text).toBe(saved.fields.text);
      expect(await workspace.flushDraftRecovery()).toBe(true);
      expect(storage.snapshot().entries.some((item) => item.draft.fields.text === 'Applied B')).toBe(false);
    });

    it.each(['same-applied-content', 'changed-content', 'missing-node'] as const)(
      'preserves returned-to-baseline typing when reload finds %s instead of that baseline', async (kind) => {
        const storage = recoveryPorts();
        const { workspace, ports } = await setup({
          ...storage, save: async () => { throw new DesktopPortError('STORAGE_ERROR', 'Library save failed.'); },
        });
        const original = workspace.getDraft('one', 'root')!;
        workspace.changeDraft('one', 'root', { ...original.fields, text: 'Applied B' });
        workspace.applyDraft('one', 'root');
        await workspace.save();
        workspace.changeDraft('one', 'root', original.fields);
        const remote = kind === 'missing-node' ? removeNode(fixture(), 'one', 'root')
          : editNode(fixture(), 'one', 'root', { text: kind === 'same-applied-content' ? 'Applied B' : 'Remote D' });
        vi.mocked(ports.load).mockResolvedValue({ library: remote, revision: 2 });
        await workspace.reloadSaved();
        expect(workspace.getDraft('one', 'root')?.fields).toEqual(original.fields);
        expect(isDraftDirty(workspace.getDraft('one', 'root')!)).toBe(false);
        expect(isRecoverableDraft(workspace.getSnapshot().drafts.get(JSON.stringify(['one', 'root']))!, workspace.getSnapshot())).toBe(true);
        expect(workspace.getDraft('one', 'root')?.original).toEqual(original.original);
        expect(workspace.getDraft('one', 'root')?.base).toBe(original.base);
        expect(await workspace.flushDraftRecovery()).toBe(true);
        expect(storage.snapshot().entries.find((item) => item.nodeId === 'root')?.draft.fields).toEqual(original.fields);
        expect(workspace.getSnapshot().library).toBe(remote);
      },
    );

    it('retains the original durable baseline through multiple applies after failed library saves', async () => {
      const storage = recoveryPorts();
      const { workspace } = await setup({
        ...storage, save: async () => { throw new DesktopPortError('STORAGE_ERROR', 'Failed map save.'); },
      });
      const original = workspace.getDraft('one', 'root')!;
      workspace.changeDraft('one', 'root', { ...original.fields, text: 'First apply' });
      workspace.applyDraft('one', 'root');
      await workspace.save();
      workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Second apply' });
      workspace.applyDraft('one', 'root');
      await workspace.save();
      expect(await workspace.flushDraftRecovery()).toBe(true);
      expect(storage.snapshot().entries[0]?.draft.original).toEqual(original.original);
      expect(storage.snapshot().entries[0]?.draft.base).toBe(original.base);
      expect(storage.snapshot().entries[0]?.draft.fields.text).toBe('Second apply');
    });

    it.each([
      ['applied-fields', 'map'], ['returned-to-baseline', 'map'],
      ['applied-fields', 'node'], ['returned-to-baseline', 'node'],
    ] as const)('keeps %s recoverable when a later successful save deletes its source %s', async (kind, source) => {
      const storage = recoveryPorts();
      const save = vi.fn<WorkspacePorts['save']>()
        .mockRejectedValueOnce(new DesktopPortError('STORAGE_ERROR', 'Failed map save.'))
        .mockImplementation(async (library, revision) => ({ library, revision: revision + 1 }));
      const { workspace } = await setup({ ...storage, save });
      const original = workspace.getDraft('one', 'root')!;
      workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Never saved node text' });
      workspace.applyDraft('one', 'root');
      await workspace.save();
      if (kind === 'returned-to-baseline') workspace.changeDraft('one', 'root', original.fields);
      const expected = kind === 'returned-to-baseline' ? original.fields : { ...original.fields, text: 'Never saved node text' };
      expect(await workspace.flushDraftRecovery()).toBe(true);
      expect(storage.snapshot().entries[0]?.draft).toEqual({
        fields: expected, original: original.original, base: original.base,
      });
      if (source === 'map') workspace.deleteMap('one');
      else workspace.deleteNode('one', 'root');
      await workspace.save();
      expect(await workspace.flushDraftRecovery()).toBe(true);
      expect(workspace.getSnapshot().library?.documents.some((document) => document.map.id === 'one')).toBe(source === 'node');
      expect(workspace.getSnapshot().library?.documents.find((document) => document.map.id === 'one')?.map.nodes.some((node) => node.id === 'root')).not.toBe(true);
      expect(workspace.getDraft('one', 'root')?.fields).toEqual(expected);
      expect(isDraftDirty(workspace.getDraft('one', 'root')!)).toBe(kind === 'applied-fields');
      expect(isRecoverableDraft(workspace.getSnapshot().drafts.get(JSON.stringify(['one', 'root']))!, workspace.getSnapshot())).toBe(true);
      expect(storage.snapshot().entries[0]?.draft).toEqual({
        fields: expected, original: original.original, base: original.base,
      });
      const reopened = (await setup(storage, workspace.getSnapshot().library!)).workspace;
      expect(reopened.getDraft('one', 'root')).toEqual({
        fields: expected, original: original.original, base: original.base,
      });
      expect(reopened.getSnapshot().library?.documents.some((document) => document.map.id === 'one')).toBe(source === 'node');
      expect(reopened.getSnapshot().library?.documents.find((document) => document.map.id === 'one')?.map.nodes.some((node) => node.id === 'root')).not.toBe(true);
      await reopened.reloadSaved();
      expect(await reopened.flushDraftRecovery()).toBe(true);
      expect(reopened.getDraft('one', 'root')).toEqual({
        fields: expected, original: original.original, base: original.base,
      });
      expect(storage.snapshot().entries[0]?.draft.fields).toEqual(expected);
    });

    it.each(['map', 'node'] as const)('retains baseline-equal orphan intent after failed local %s deletion and reload of the missing source', async (source) => {
      const storage = recoveryPorts();
      const { workspace, ports } = await setup({
        ...storage, save: async () => { throw new DesktopPortError('STORAGE_ERROR', 'Library write failed.'); },
      });
      const original = workspace.getDraft('one', 'root')!;
      workspace.changeDraft('one', 'root', { ...original.fields, text: 'Applied B' });
      workspace.applyDraft('one', 'root');
      expect(await workspace.save()).toBe(false);
      workspace.changeDraft('one', 'root', original.fields);
      expect(await workspace.flushDraftRecovery()).toBe(true);
      if (source === 'map') workspace.deleteMap('one');
      else workspace.deleteNode('one', 'root');
      expect(await workspace.save()).toBe(false);
      const remote = source === 'map' ? removeMap(fixture(), 'one') : removeNode(fixture(), 'one', 'root');
      vi.mocked(ports.load).mockResolvedValue({ library: remote, revision: 2 });
      await workspace.reloadSaved();
      expect(workspace.getSnapshot().library).toBe(remote);
      expect(workspace.getSnapshot().revision).toBe(2);
      expect(workspace.getDraft('one', 'root')).toEqual(original);
      expect(isDraftDirty(workspace.getDraft('one', 'root')!)).toBe(false);
      expect(await workspace.flushDraftRecovery()).toBe(true);
      expect(storage.snapshot().entries[0]?.draft).toEqual(original);
      const reopened = (await setup(storage, remote)).workspace;
      expect(reopened.getDraft('one', 'root')).toEqual(original);
      expect(isRecoverableDraft(reopened.getSnapshot().drafts.get(JSON.stringify(['one', 'root']))!, reopened.getSnapshot())).toBe(true);
    });

    const reloadTransitions = (['map', 'node'] as const).flatMap((source) =>
      (['live', 'missing'] as const).flatMap((local) =>
        (['saved', 'applied', 'changed', 'missing'] as const).flatMap((remote) =>
          (['original', 'applied', 'distinct'] as const).map((latest) => ({ source, local, remote, latest })))));

    it.each(reloadTransitions)('$source source, local $local -> remote $remote, latest $latest retains the actual reviewed fields and baseline', async ({ source, local, remote, latest }) => {
      const initial = editNode(fixture(), 'one', 'root', {
        text: 'Original A', description: 'Description A',
        context: { instructions: 'Instructions A', detail: 'detailed', depth: 7 },
      });
      const storage = recoveryPorts();
      const { workspace, ports } = await setup({
        ...storage, save: vi.fn(async () => { throw new DesktopPortError('STORAGE_ERROR', 'Library write failed.'); }),
      }, initial);
      const original = workspace.getDraft('one', 'root')!;
      const appliedFields = { ...original.fields, text: 'Applied B', description: 'Description B', instructions: 'Instructions B', depth: '2' };
      const distinctFields = { ...original.fields, text: 'Latest C', description: 'Description C', instructions: 'Instructions C', depth: '11' };
      workspace.changeDraft('one', 'root', appliedFields);
      expect(workspace.applyDraft('one', 'root')).toBe(true);
      expect(await workspace.save()).toBe(false);
      const appliedLibrary = workspace.getSnapshot().library!;
      const fields = latest === 'original' ? original.fields : latest === 'applied' ? appliedFields : distinctFields;
      workspace.changeDraft('one', 'root', fields);
      expect(await workspace.flushDraftRecovery()).toBe(true);
      const expected = { ...original, fields };
      expect(storage.snapshot().entries.find((entry) => entry.mapId === 'one' && entry.nodeId === 'root')?.draft).toEqual(expected);
      if (source === 'map') workspace.deleteMap(local === 'missing' ? 'one' : 'two');
      else workspace.deleteNode('one', local === 'missing' ? 'root' : 'manual');
      expect(await workspace.save()).toBe(false);
      const remoteLibrary = remote === 'missing' ? (source === 'map' ? removeMap(initial, 'one') : removeNode(initial, 'one', 'root'))
        : remote === 'applied' ? appliedLibrary
          : remote === 'changed' ? editNode(initial, 'one', 'root', {
            text: 'Remote D', description: 'Description D',
            context: { instructions: 'Instructions D', detail: 'brief', depth: 5 },
          }) : initial;
      vi.mocked(ports.load).mockResolvedValue({ library: remoteLibrary, revision: 23 });
      await workspace.reloadSaved();
      expect(workspace.getDraft('one', 'root')).toEqual(expected);
      expect(workspace.getSnapshot().library).toBe(remoteLibrary);
      expect(workspace.getSnapshot().revision).toBe(23);
      expect(ports.save).toHaveBeenCalledTimes(2);
      const needsRecovery = latest !== 'original' || remote !== 'saved';
      expect(isDraftDirty(workspace.getDraft('one', 'root')!)).toBe(latest !== 'original');
      expect(isRecoverableDraft(workspace.getSnapshot().drafts.get(JSON.stringify(['one', 'root']))!, workspace.getSnapshot())).toBe(needsRecovery);
      expect(await workspace.flushDraftRecovery()).toBe(true);
      expect(storage.snapshot().entries.find((entry) => entry.mapId === 'one' && entry.nodeId === 'root')?.draft).toEqual(needsRecovery ? expected : undefined);
      const reopened = (await setup(storage, remoteLibrary)).workspace;
      expect(reopened.getDraft('one', 'root')).toEqual(expected);
      await reopened.reloadSaved();
      expect(await reopened.flushDraftRecovery()).toBe(true);
      expect(reopened.getDraft('one', 'root')).toEqual(expected);
      expect(storage.snapshot().entries.find((entry) => entry.mapId === 'one' && entry.nodeId === 'root')?.draft).toEqual(needsRecovery ? expected : undefined);
      if (remote === 'applied' || remote === 'changed') {
        expect(reopened.applyDraft('one', 'root')).toBe(false);
        expect(reopened.getSnapshot().library).toBe(remoteLibrary);
      }
    });

    it.each([
      ['map', 'changed'], ['map', 'missing'], ['node', 'changed'], ['node', 'missing'],
    ] as const)('does not recover pristine fields after failed %s deletion and %s-source reload', async (source, remote) => {
      const storage = recoveryPorts();
      const { workspace, ports } = await setup({
        ...storage, save: vi.fn(async () => { throw new DesktopPortError('STORAGE_ERROR', 'Deletion write failed.'); }),
      });
      if (source === 'map') workspace.deleteMap('one');
      else workspace.deleteNode('one', 'root');
      expect(await workspace.save()).toBe(false);
      const library = remote === 'missing' ? (source === 'map' ? removeMap(fixture(), 'one') : removeNode(fixture(), 'one', 'root'))
        : editNode(fixture(), 'one', 'root', { text: 'Remote D' });
      vi.mocked(ports.load).mockResolvedValue({ library, revision: 2 });
      await workspace.reloadSaved();
      expect(await workspace.flushDraftRecovery()).toBe(true);
      expect(storage.snapshot().entries).toEqual([]);
      expect(workspace.getSnapshot().library).toBe(library);
      expect(ports.save).toHaveBeenCalledOnce();
      const reopened = (await setup(storage, library)).workspace;
      expect(reopened.getDraft('one', 'root')?.fields.text).toBe(remote === 'changed' ? 'Remote D' : undefined);
    });

    it('holds explicitly applied stale-equal fields until library acknowledgment and preserves newer typing afterward', async () => {
      const original = createNodeDraft(fixture().documents[0]!, 'root');
      const library = editNode(fixture(), 'one', 'root', { text: 'Remote D' });
      const storage = recoveryPorts([{ mapId: 'one', nodeId: 'root', draft: original }]);
      const pending = deferred<{ library: MapLibrary; revision: number }>();
      const { workspace, ports } = await setup({ ...storage, save: vi.fn(() => pending.promise) }, library);
      expect(workspace.applyDraft('one', 'root')).toBe(false);
      expect(ports.save).not.toHaveBeenCalled();
      expect(workspace.applyDraft('one', 'root', true)).toBe(true);
      expect(await workspace.flushDraftRecovery()).toBe(true);
      expect(storage.snapshot().entries[0]?.draft).toEqual(original);
      const submitted = vi.mocked(ports.save).mock.calls[0]![0];
      const newer = { ...original.fields, text: 'Latest C', instructions: 'Latest instructions C' };
      workspace.changeDraft('one', 'root', newer);
      pending.resolve({ library: submitted, revision: 1 });
      expect(await workspace.save()).toBe(true);
      expect(await workspace.flushDraftRecovery()).toBe(true);
      expect(workspace.getSnapshot().library?.documents[0]?.map.nodes[0]?.text).toBe(original.fields.text);
      expect(storage.snapshot().entries[0]?.draft).toEqual({
        fields: newer, original: original.fields, base: nodeFingerprint(submitted.documents[0]!, 'root'),
      });
      const reopened = (await setup(storage, submitted)).workspace;
      expect(reopened.getDraft('one', 'root')).toEqual(storage.snapshot().entries[0]?.draft);
    });

    it('does not turn an ordinary clean selected node deletion into recoverable deletion history', async () => {
      const storage = recoveryPorts();
      const { workspace } = await setup(storage);
      workspace.deleteMap('one');
      expect(await workspace.save()).toBe(true);
      expect(await workspace.flushDraftRecovery()).toBe(true);
      expect(storage.snapshot().entries).toEqual([]);
      expect(isRecoverableDraft(workspace.getSnapshot().drafts.get(JSON.stringify(['one', 'root']))!, workspace.getSnapshot())).toBe(false);
      const reopened = (await setup(storage, workspace.getSnapshot().library!)).workspace;
      expect(reopened.getDraft('one', 'root')).toBeUndefined();
    });

    it.each([
      ['missing', 'changed'], ['missing', 'removed'],
      ['changed-live', 'changed'], ['changed-live', 'removed'],
    ] as const)('requires explicit stored-selection for baseline-equal %s recovery when another window has %s it', async (source, stored) => {
      const original = createNodeDraft(fixture().documents[0]!, 'root');
      const storage = recoveryPorts([{ mapId: 'one', nodeId: 'root', draft: original }]);
      const library = source === 'missing' ? removeMap(fixture(), 'one') : editNode(fixture(), 'one', 'root', { text: 'Remote D' });
      const first = (await setup(storage, library)).workspace;
      const second = (await setup(storage, library)).workspace;
      if (stored === 'changed') second.changeDraft('one', 'root', { ...original.fields, text: 'Other window C' });
      else if (source === 'missing') second.discardDraft('one', 'root');
      else second.resetDraft('one', 'root');
      expect(await second.flushDraftRecovery()).toBe(true);
      first.openWorld('two');
      first.changeDraft('two', 'root', { ...first.getDraft('two', 'root')!.fields, text: 'Disjoint X' });
      expect(await first.flushDraftRecovery()).toBe(false);
      await first.retryDraftRecovery();
      expect(await first.flushDraftRecovery()).toBe(false);
      expect(first.getSnapshot().recovery).toMatchObject({
        status: 'conflict',
        conflicts: [{ local: { draft: original }, stored: stored === 'changed' ? { draft: { fields: { text: 'Other window C' } } } : null }],
      });
      expect(first.getDraft('one', 'root')).toEqual(original);
      expect(storage.snapshot().entries.find((entry) => entry.mapId === 'one')?.draft.fields.text).toBe(stored === 'changed' ? 'Other window C' : undefined);
      expect(first.resolveDraftRecovery(first.getSnapshot().recovery.conflicts, 'stored')).toBe(true);
      expect(await first.flushDraftRecovery()).toBe(true);
      expect(first.getDraft('one', 'root')?.fields.text).toBe(stored === 'changed' ? 'Other window C' : source === 'changed-live' ? 'Remote D' : undefined);
      expect(storage.snapshot().entries.find((entry) => entry.mapId === 'one')?.draft.fields.text).toBe(stored === 'changed' ? 'Other window C' : undefined);
      expect(storage.snapshot().entries.find((entry) => entry.mapId === 'two')?.draft.fields.text).toBe('Disjoint X');
      expect(first.getSnapshot().library).toBe(library);
    });

    it.each(['missing', 'changed-live'] as const)('retains baseline-equal %s intent when recovery arrives before the library', async (source) => {
      const original = createNodeDraft(fixture().documents[0]!, 'root');
      const storage = recoveryPorts([{ mapId: 'one', nodeId: 'root', draft: original }]);
      const library = source === 'missing' ? removeMap(fixture(), 'one') : editNode(fixture(), 'one', 'root', { text: 'Remote D' });
      const load = deferred<{ library: MapLibrary; revision: number }>();
      const save = vi.fn<WorkspacePorts['save']>();
      const workspace = new Workspace({
        ...storage, load: () => load.promise, save,
        generate: vi.fn(), cancel: vi.fn(), newId: () => 'unused',
      });
      const initial = workspace.initialize();
      await vi.waitFor(() => expect(workspace.getDraft('one', 'root')).toEqual(original));
      expect(workspace.getSnapshot().library).toBeNull();
      load.resolve({ library, revision: 3 });
      await initial;
      workspace.openWorld('two');
      expect(await workspace.flushDraftRecovery()).toBe(true);
      expect(storage.snapshot().entries[0]?.draft).toEqual(original);
      expect(workspace.getSnapshot().revision).toBe(3);
      expect(save).not.toHaveBeenCalled();
    });

    it('restores full fields and unchanged original baseline without applying stale or missing-node content', async () => {
      const recovered = draftEntry();
      const orphan = draftEntry('Deleted node draft', 'deleted-map', '__proto__');
      const ports = recoveryPorts([recovered, orphan]);
      const remote = editNode(fixture(), 'one', 'root', { text: 'New saved content' });
      const { workspace, ports: all } = await setup(ports, remote);
      expect(workspace.getDraft('one', 'root')).toEqual(recovered.draft);
      expect(workspace.getDraft('deleted-map', '__proto__')).toEqual(orphan.draft);
      expect(workspace.currentDocument()?.map.nodes[0]?.text).toBe('New saved content');
      expect(workspace.applyDraft('one', 'root')).toBe(false);
      expect(all.save).not.toHaveBeenCalled();
      expect(all.generate).not.toHaveBeenCalled();
      expect(workspace.getSnapshot().proposals.size).toBe(0);
    });

    it('allows typing after library load while recovery load is pending, preserving both competing versions', async () => {
      const load = deferred<RecoverySnapshot>();
      const ports = recoveryPorts();
      const library = fixture();
      const workspace = new Workspace({
        ...ports, loadDrafts: () => load.promise,
        load: async () => ({ library, revision: 0 }), save: vi.fn(), generate: vi.fn(), cancel: vi.fn(), newId: () => 'unused',
      });
      const initial = workspace.initialize();
      await vi.waitFor(() => expect(workspace.getSnapshot().library).toBe(library));
      workspace.openWorld('one');
      workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'New typing' });
      load.resolve({ revision: 2, entries: [draftEntry('Previously backed up')] });
      await initial;
      expect(workspace.getDraft('one', 'root')?.fields.text).toBe('New typing');
      expect(workspace.getSnapshot().recovery).toMatchObject({ status: 'conflict' });
      expect(workspace.getSnapshot().recovery.conflicts[0]?.stored?.draft.fields.text).toBe('Previously backed up');
      expect(ports.saveDrafts).not.toHaveBeenCalled();
    });

    it('holds the submitted applied draft in recovery until its library save acknowledges success', async () => {
      const storage = recoveryPorts();
      const save = deferred<{ library: MapLibrary; revision: number }>();
      const { workspace } = await setup({ ...storage, save: () => save.promise });
      const original = workspace.getDraft('one', 'root')!;
      workspace.changeDraft('one', 'root', { ...original.fields, text: 'Applied draft' });
      workspace.applyDraft('one', 'root');
      expect(await workspace.flushDraftRecovery()).toBe(true);
      expect(storage.snapshot().entries[0]?.draft).toEqual({ ...original, fields: { ...original.fields, text: 'Applied draft' } });
      expect(workspace.getSnapshot().saving).toBe(true);
      save.resolve({ library: workspace.getSnapshot().library!, revision: 1 });
      await workspace.save();
      expect(await workspace.flushDraftRecovery()).toBe(true);
      expect(storage.snapshot().entries).toEqual([]);
    });

    it('retains applied drafts on library-save failure, including newer typing and original baseline across recovery reopen', async () => {
      const storage = recoveryPorts();
      const save = deferred<{ library: MapLibrary; revision: number }>();
      const { workspace } = await setup({ ...storage, save: () => save.promise });
      const original = workspace.getDraft('one', 'root')!;
      workspace.changeDraft('one', 'root', { ...original.fields, text: 'Applied' });
      workspace.applyDraft('one', 'root');
      workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Newer typing' });
      save.reject(new DesktopPortError('STORAGE_ERROR', 'Map save failed.'));
      expect(await workspace.save()).toBe(false);
      expect(await workspace.flushDraftRecovery()).toBe(true);
      expect(storage.snapshot().entries[0]?.draft).toEqual({ ...original, fields: { ...original.fields, text: 'Newer typing' } });
      const reopened = (await setup(storage)).workspace;
      expect(reopened.getDraft('one', 'root')?.fields.text).toBe('Newer typing');
      expect(reopened.getDraft('one', 'root')?.original).toEqual(original.original);
      expect(reopened.currentDocument()?.map.nodes[0]?.text).toBe('First world');
    });

    it('does not clear newer typing when an older applied library save succeeds', async () => {
      const storage = recoveryPorts();
      const save = deferred<{ library: MapLibrary; revision: number }>();
      const { workspace } = await setup({ ...storage, save: () => save.promise });
      workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Submitted' });
      workspace.applyDraft('one', 'root');
      const submitted = workspace.getSnapshot().library!;
      workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, description: 'Newer local description' });
      await workspace.flushDraftRecovery();
      save.resolve({ library: submitted, revision: 1 });
      await workspace.save();
      expect(await workspace.flushDraftRecovery()).toBe(true);
      expect(storage.snapshot().entries[0]?.draft.fields).toMatchObject({ text: 'Submitted', description: 'Newer local description' });
      expect(storage.snapshot().entries[0]?.draft.original.text).toBe('Submitted');
      expect(workspace.getDraft('one', 'root')?.fields.description).toBe('Newer local description');
    });

    it.each(['reset', 'discard'] as const)('retains previous recoverable fields after failed %s checkpoint removal until retry', async (action) => {
      const stored = draftEntry();
      const storage = recoveryPorts([stored]);
      const { workspace } = await setup(storage);
      storage.saveDrafts.mockRejectedValueOnce(new Error('Recovery disk failure'));
      if (action === 'reset') workspace.resetDraft('one', 'root');
      else workspace.discardDraft('one', 'root');
      expect(await workspace.flushDraftRecovery()).toBe(false);
      expect(workspace.hasUnbackedDrafts()).toBe(true);
      expect(workspace.getSnapshot().recovery.retained).toEqual([stored]);
      expect(storage.snapshot().entries).toEqual([stored]);
      await workspace.retryDraftRecovery();
      expect(await workspace.flushDraftRecovery()).toBe(true);
      expect(workspace.getSnapshot().recovery.retained).toEqual([]);
      expect(storage.snapshot().entries).toEqual([]);
    });

    it('keeps dirty drafts recoverable after source deletion without reviving the deleted map on restart', async () => {
      const storage = recoveryPorts();
      const { workspace } = await setup(storage);
      workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Retain deleted-map text' });
      workspace.deleteMap('one');
      await workspace.save();
      expect(await workspace.flushDraftRecovery()).toBe(true);
      const { workspace: reopened } = await setup(storage, workspace.getSnapshot().library!);
      expect(reopened.getSnapshot().library?.documents.some((document) => document.map.id === 'one')).toBe(false);
      expect(reopened.getDraft('one', 'root')?.fields.text).toBe('Retain deleted-map text');
    });

    it('explicit library reload preserves dirty originals and failed applied draft recovery instead of clearing it', async () => {
      const storage = recoveryPorts();
      const { workspace } = await setup({
        ...storage, save: async () => { throw new DesktopPortError('VERSION_CONFLICT', 'Map changed.'); },
      });
      const original = workspace.getDraft('one', 'root')!;
      workspace.changeDraft('one', 'root', { ...original.fields, text: 'Applied but not saved' });
      workspace.applyDraft('one', 'root');
      await workspace.save();
      await workspace.reloadSaved();
      expect(await workspace.flushDraftRecovery()).toBe(true);
      expect(workspace.getDraft('one', 'root')?.original).toEqual(original.original);
      expect(workspace.getDraft('one', 'root')?.base).toBe(original.base);
      expect(storage.snapshot().entries[0]?.draft.fields.text).toBe('Applied but not saved');
      expect(workspace.currentDocument()?.map.nodes[0]?.text).toBe('First world');
    });

    it('two workspaces cannot silently overwrite one another’s same-node checkpoint and stale comparison is rejected', async () => {
      const storage = recoveryPorts();
      const first = (await setup(storage)).workspace;
      const second = (await setup(storage)).workspace;
      first.changeDraft('one', 'root', { ...first.getDraft('one', 'root')!.fields, text: 'First window' });
      expect(await first.flushDraftRecovery()).toBe(true);
      second.changeDraft('one', 'root', { ...second.getDraft('one', 'root')!.fields, text: 'Second window' });
      expect(await second.flushDraftRecovery()).toBe(false);
      await second.retryDraftRecovery();
      expect(second.getSnapshot().recovery.status).toBe('conflict');
      const comparison = second.getSnapshot().recovery.conflicts;
      second.changeDraft('one', 'root', { ...second.getDraft('one', 'root')!.fields, text: 'Later second window' });
      expect(second.resolveDraftRecovery(comparison, 'local')).toBe(false);
      expect(second.resolveDraftRecovery(second.getSnapshot().recovery.conflicts, 'local')).toBe(true);
      expect(await second.flushDraftRecovery()).toBe(true);
      expect(storage.snapshot().entries[0]?.draft.fields.text).toBe('Later second window');
      expect(second.getSnapshot().revision).toBe(0);
    });
  });

  it('does not replace a failed load with a fake empty library', async () => {
    const { workspace } = await setup({ load: async () => { throw new DesktopPortError('STORAGE_ERROR', 'Storage is unavailable.'); } });
    expect(workspace.getSnapshot().library).toBeNull();
    expect(workspace.getSnapshot().error).toBe('Storage is unavailable.');
  });

  it('shares an initial load across repeated initialization', async () => {
    const load = deferred<{ library: MapLibrary; revision: number }>();
    const port = vi.fn(() => load.promise);
    const workspace = new Workspace({
      loadDrafts: async () => ({ revision: 0, entries: [] }), saveDrafts: vi.fn(),
      load: port, save: vi.fn(), generate: vi.fn(), cancel: vi.fn(), newId: () => 'unused',
    });
    const first = workspace.initialize();
    const second = workspace.initialize();
    expect(port).toHaveBeenCalledTimes(1);
    load.resolve({ library: fixture(), revision: 3 });
    await Promise.all([first, second]);
    expect(workspace.getSnapshot().revision).toBe(3);
  });

  it('keeps typed node drafts across navigation and storage failure, including later typing during save', async () => {
    const save = deferred<{ library: MapLibrary; revision: number }>();
    const { workspace, ports } = await setup({ save: () => save.promise });
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Edited locally', description: 'My description', depth: '2' });
    workspace.showSettings();
    workspace.showLibrary();
    workspace.openWorld('one');
    expect(workspace.getDraft('one', 'root')?.fields.text).toBe('Edited locally');
    expect(workspace.applyDraft('one', 'root')).toBe(true);
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Still typing' });
    save.reject(new DesktopPortError('STORAGE_ERROR', 'Disk is unavailable.'));
    await workspace.save();
    expect(workspace.getSnapshot()).toMatchObject({ dirty: true, saving: false, saveError: 'Disk is unavailable.' });
    expect(workspace.currentDocument()?.nodeMetadata[0]?.description).toBe('My description');
    expect(workspace.getDraft('one', 'root')?.fields.text).toBe('Still typing');
    expect(ports.generate).not.toHaveBeenCalled();
  });

  it('preserves local fields after CAS failure and retains them as drafts on explicit reload', async () => {
    const remote = fixture();
    const { workspace, ports } = await setup({ save: async () => { throw new DesktopPortError('VERSION_CONFLICT', 'Another window saved this library.'); } }, remote);
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Do not lose this' });
    workspace.applyDraft('one', 'root');
    await workspace.save();
    expect(workspace.getSnapshot().storageConflict).toBe(true);
    expect(ports.load).toHaveBeenCalledTimes(1);
    expect(workspace.currentDocument()?.map.nodes[0]?.text).toBe('Do not lose this');
    await workspace.reloadSaved();
    expect(workspace.currentDocument()?.map.nodes[0]?.text).toBe('First world');
    expect(workspace.getDraft('one', 'root')?.fields.text).toBe('Do not lose this');
    expect(isDraftDirty(workspace.getDraft('one', 'root')!)).toBe(true);
    expect(workspace.getSnapshot()).toMatchObject({ storageConflict: false, dirty: false });
  });

  it('uses the actual visited path and keeps linked worlds after detaching or deleting a source', async () => {
    const { workspace } = await setup();
    workspace.selectNode('manual');
    workspace.changeDraft('one', 'manual', { ...workspace.getDraft('one', 'manual')!.fields, text: 'Draft before leaving' });
    workspace.followWorld('manual');
    expect(workspace.getSnapshot().path?.steps.map((step) => step.mapId)).toEqual(['one', 'two']);
    workspace.back();
    expect(workspace.getDraft('one', 'manual')?.fields.text).toBe('Draft before leaving');
    workspace.detachWorld('one', 'manual');
    await workspace.save();
    workspace.deleteMap('one');
    await workspace.save();
    expect(workspace.getSnapshot().library?.documents.map((document) => document.map.id)).toEqual(['two']);
    expect(workspace.getDraft('one', 'manual')?.fields.text).toBe('Draft before leaving');
  });

  it('persists a new map and keeps collection removal separate from world lifecycle', async () => {
    const { workspace } = await setup();
    workspace.createCollection('Reading');
    await workspace.save();
    workspace.showLibrary('new-1');
    await workspace.createMap('New topic');
    expect(workspace.getSnapshot().library?.collections[0]?.mapIds).toEqual(['new-2']);
    workspace.deleteCollection('new-1');
    await workspace.save();
    expect(workspace.getSnapshot().library?.documents).toHaveLength(3);
    expect(workspace.getSnapshot().library?.collections).toHaveLength(0);
  });

  it('CAS-saves begun generation before dispatch and only applies protected changes after explicit approval', async () => {
    const changes: readonly GenerationChange[] = [
      { kind: 'upsert', nodeId: 'ai-new', parentId: 'root', text: 'AI branch', description: 'Generated' },
      { kind: 'upsert', nodeId: 'manual', parentId: 'root', text: 'Proposed rewrite', description: 'Proposal' },
    ];
    const { workspace, ports } = await setup({ generate: vi.fn(async () => changes) });
    await workspace.generate('one', 'root', 'refresh');
    expect(ports.save).toHaveBeenCalledTimes(2);
    expect(ports.generate).toHaveBeenCalledTimes(1);
    const firstSave = vi.mocked(ports.save).mock.calls[0];
    expect(firstSave?.[0].documents.find((document) => document.map.id === 'one')?.activeGeneration).toMatchObject({ anchorNodeId: 'root' });
    expect(workspace.currentDocument()?.map.nodes.find((node) => node.id === 'ai-new')?.text).toBe('AI branch');
    expect(workspace.currentDocument()?.map.nodes.find((node) => node.id === 'manual')?.text).toBe('My work');
    expect(workspace.getSnapshot().proposals.get('one')?.pending.conflicts).toHaveLength(1);
    workspace.toggleProposal('one', 'manual');
    expect(workspace.approveProposals('one')).toBe(true);
    await workspace.save();
    expect(workspace.currentDocument()?.map.nodes.find((node) => node.id === 'manual')?.text).toBe('Proposed rewrite');
    expect(workspace.getSnapshot().library?.documents).toHaveLength(2);
    expect(workspace.getSnapshot().proposals.get('one')).toBeUndefined();
  });

  it('does not automatically update an AI node that acquired an unapplied draft during generation', async () => {
    let calls = 0;
    const response = deferred<readonly GenerationChange[]>();
    const { workspace } = await setup({ generate: async () => {
      calls += 1;
      return calls === 1 ? [{ kind: 'upsert', nodeId: 'ai', parentId: 'root', text: 'Original AI text', description: '' }] : response.promise;
    } });
    await workspace.generate('one', 'root', 'expand');
    const generating = workspace.generate('one', 'root', 'refresh');
    await workspace.save();
    workspace.selectNode('ai');
    workspace.changeDraft('one', 'ai', { ...workspace.getDraft('one', 'ai')!.fields, text: 'Currently typing' });
    response.resolve([{ kind: 'upsert', nodeId: 'ai', parentId: 'root', text: 'AI refresh', description: '' }]);
    await generating;
    expect(workspace.getDraft('one', 'ai')?.fields.text).toBe('Currently typing');
    expect(workspace.currentDocument()?.map.nodes.find((node) => node.id === 'ai')?.text).toBe('Original AI text');
    expect(workspace.getSnapshot().error).toContain('affects an unapplied node draft');
    expect(workspace.applyDraft('one', 'ai')).toBe(true);
    await workspace.save();
    await workspace.generate('one', 'root', 'refresh');
    expect(workspace.currentDocument()?.map.nodes.find((node) => node.id === 'ai')?.text).toBe('Currently typing');
    expect(workspace.getSnapshot().proposals.get('one')?.pending.conflicts).toContainEqual({ nodeId: 'ai', reason: 'manual-or-edited' });
  });

  it('cancels before dispatch while begun state is still being saved, without a late provider request', async () => {
    const saving = deferred<{ library: MapLibrary; revision: number }>();
    let begun: MapLibrary | null = null;
    const { workspace, ports } = await setup({ save: (library) => { begun = library; return saving.promise; } });
    const generating = workspace.generate('one', 'root', 'expand');
    await workspace.cancelGeneration();
    expect(begun).not.toBeNull();
    saving.resolve({ library: begun!, revision: 1 });
    await generating;
    expect(ports.generate).not.toHaveBeenCalled();
    expect(ports.cancel).toHaveBeenCalledWith('one', 1);
    expect(workspace.getSnapshot().generationStatus).toContain('canceled');
  });

  it('does not automatically remove an AI ancestor of a dirty descendant draft', async () => {
    let calls = 0;
    const initial = editNode(fixture(), 'one', 'root', { context: { instructions: '', detail: 'brief', depth: 2 } });
    const { workspace } = await setup({
      generate: async () => {
        calls += 1;
        return calls === 1 ? [
          { kind: 'upsert', nodeId: 'ai-parent', parentId: 'root', text: 'AI parent', description: '' },
          { kind: 'upsert', nodeId: 'ai-child', parentId: 'ai-parent', text: 'AI detail', description: '' },
        ] : [{ kind: 'remove', nodeId: 'ai-parent' }];
      },
    }, initial);
    await workspace.generate('one', 'root', 'expand');
    workspace.selectNode('ai-child');
    workspace.changeDraft('one', 'ai-child', { ...workspace.getDraft('one', 'ai-child')!.fields, description: 'Unapplied detail' });
    await workspace.generate('one', 'root', 'refresh');
    expect(workspace.getSnapshot().error).toContain('affects an unapplied node draft');
    expect(workspace.currentDocument()?.map.nodes.find((node) => node.id === 'ai-child')?.parentId).toBe('ai-parent');
    expect(workspace.currentDocument()?.map.nodes.some((node) => node.id === 'ai-parent')).toBe(true);
    expect(workspace.getDraft('one', 'ai-child')?.fields.description).toBe('Unapplied detail');
  });

  it('reuses unchanged saved expansion content without overwriting an unrelated form draft', async () => {
    const change: GenerationChange = { kind: 'upsert', nodeId: 'ai', parentId: 'root', text: 'Saved AI content', description: '' };
    const { workspace } = await setup({ generate: async () => [change] });
    await workspace.generate('one', 'root', 'expand');
    workspace.selectNode('ai');
    workspace.changeDraft('one', 'ai', { ...workspace.getDraft('one', 'ai')!.fields, text: 'A new draft' });
    await workspace.generate('one', 'root', 'expand');
    expect(workspace.getSnapshot().error).toBeNull();
    expect(workspace.currentDocument()?.map.nodes.filter((node) => node.id === 'ai')).toHaveLength(1);
    expect(workspace.getDraft('one', 'ai')?.fields.text).toBe('A new draft');
  });

  it('applies generation to the latest library without replacing edits in another world', async () => {
    const response = deferred<readonly GenerationChange[]>();
    const { workspace } = await setup({ generate: () => response.promise });
    const generating = workspace.generate('one', 'root', 'expand');
    await workspace.save();
    workspace.openWorld('two');
    workspace.changeDraft('two', 'root', { ...workspace.getDraft('two', 'root')!.fields, text: 'Second world edited' });
    workspace.applyDraft('two', 'root');
    await workspace.save();
    response.resolve([{ kind: 'upsert', nodeId: 'ai', parentId: 'root', text: 'First world branch', description: '' }]);
    await generating;
    expect(workspace.currentDocument()?.map.id).toBe('two');
    expect(workspace.currentDocument()?.map.nodes[0]?.text).toBe('Second world edited');
    expect(workspace.getSnapshot().library?.documents.find((document) => document.map.id === 'one')?.map.nodes.some((node) => node.id === 'ai')).toBe(true);
    expect(workspace.getSnapshot().dirty).toBe(false);
  });

  it('keeps stale proposals unapplied after intervening structural edits', async () => {
    const { workspace } = await setup({
      generate: async () => [{ kind: 'upsert', nodeId: 'manual', parentId: 'root', text: 'Proposal', description: '' }],
    });
    await workspace.generate('one', 'root', 'refresh');
    workspace.toggleProposal('one', 'manual');
    workspace.reparent('one', 'manual', null);
    await workspace.save();
    expect(workspace.approveProposals('one')).toBe(false);
    expect(workspace.getSnapshot().error).toContain('stale');
    expect(workspace.currentDocument()?.map.nodes.find((node) => node.id === 'manual')?.text).toBe('My work');
    expect(workspace.getSnapshot().proposals.get('one')).toBeDefined();
  });

  it('rejects late generation after an applied edit and ignores locally canceled responses', async () => {
    const response = deferred<readonly GenerationChange[]>();
    const { workspace } = await setup({ generate: () => response.promise });
    const generating = workspace.generate('one', 'root', 'refresh');
    await workspace.save();
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'New topic' });
    workspace.applyDraft('one', 'root');
    await workspace.save();
    response.resolve([{ kind: 'upsert', nodeId: 'late', parentId: 'root', text: 'Old result', description: '' }]);
    await generating;
    expect(workspace.getSnapshot().error).toContain('stale');
    expect(workspace.currentDocument()?.map.nodes.some((node) => node.id === 'late')).toBe(false);

    const canceledResponse = deferred<readonly GenerationChange[]>();
    const canceled = await setup({ generate: () => canceledResponse.promise });
    const pending = canceled.workspace.generate('one', 'root', 'expand');
    await canceled.workspace.save();
    await canceled.workspace.cancelGeneration();
    canceledResponse.resolve([{ kind: 'upsert', nodeId: 'canceled', parentId: 'root', text: 'Never apply', description: '' }]);
    await pending;
    expect(canceled.ports.cancel).toHaveBeenCalledWith('one', 1);
    expect(canceled.workspace.currentDocument()?.map.nodes.some((node) => node.id === 'canceled')).toBe(false);
  });

  it('does not dispatch generation if begun state cannot be persisted', async () => {
    const { workspace, ports } = await setup({ save: async () => { throw new Error('Save failed.'); } });
    await workspace.generate('one', 'root', 'refresh');
    expect(ports.generate).not.toHaveBeenCalled();
    expect(workspace.getSnapshot()).toMatchObject({ dirty: true, generation: null });
    expect(workspace.getSnapshot().error).toContain('not sent');
  });

  it('keeps a stale draft until the user explicitly chooses to replace saved fields', async () => {
    const { workspace } = await setup();
    workspace.selectNode('manual');
    workspace.changeDraft('one', 'manual', { ...workspace.getDraft('one', 'manual')!.fields, text: 'My draft' });
    workspace.reparent('one', 'manual', null);
    await workspace.save();
    expect(workspace.getDraft('one', 'manual')?.base).not.toBe(nodeFingerprint(workspace.currentDocument()!, 'manual'));
    expect(workspace.applyDraft('one', 'manual')).toBe(false);
    expect(workspace.applyDraft('one', 'manual', true)).toBe(true);
    await workspace.save();
    expect(workspace.currentDocument()?.map.nodes.find((node) => node.id === 'manual')).toMatchObject({ text: 'My draft', parentId: null });
  });

  it('creates a world from a node without reusing map or node identities', async () => {
    const { workspace } = await setup();
    await workspace.createMap('Separate world', false, { mapId: 'one', nodeId: 'root' });
    expect(workspace.getSnapshot().path?.steps.map((step) => step.mapId)).toEqual(['one', 'new-1']);
    expect(workspace.getSnapshot().library?.documents).toHaveLength(3);
    expect(workspace.currentDocument()?.map.nodes[0]?.id).toBe('new-2');
  });

  it('keeps the selected node visible when moved under a previously collapsed parent', async () => {
    const initial = addNode(addNode(fixture(), 'one', { id: 'folder', parentId: null, text: 'Folder' }),
      'one', { id: 'nested', parentId: 'folder', text: 'Nested parent' });
    const { workspace } = await setup({}, initial);
    workspace.selectNode('manual');
    workspace.changeDraft('one', 'manual', { ...workspace.getDraft('one', 'manual')!.fields, text: 'Draft during move' });
    workspace.reparent('one', 'manual', 'nested');
    await workspace.save();
    const rows = projectNodes(workspace.currentDocument()!, workspace.getSnapshot().expandedNodes.get('one') ?? []);
    expect(rows.some((row) => row.node.id === 'manual')).toBe(true);
    expect(workspace.getSnapshot().selectedNodes.get('one')).toBe('manual');
    expect(workspace.getDraft('one', 'manual')?.fields.text).toBe('Draft during move');
  });

  it('does not resurrect moved AI descendants through renderer generation handlers', async () => {
    const initial = addMap(createMapLibrary([createTopicMap('one', 'root', 'Topic')]), createTopicMap('two', 'root', 'Other'));
    const { workspace } = await setup({
      generate: async () => [{ kind: 'remove', nodeId: 'outside' }],
    }, addNode(initial, 'one', { id: 'outside', parentId: null, text: 'Outside scope' }));
    await workspace.generate('one', 'root', 'refresh');
    expect(workspace.currentDocument()?.map.nodes.some((node) => node.id === 'outside')).toBe(true);
    expect(workspace.getSnapshot().error).not.toBeNull();
  });
});
