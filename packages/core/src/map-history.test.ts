import { describe, expect, it } from 'vitest';
import {
  addCollectionMember, addMap, addNode, applyGenerationPlan, approveGenerationConflicts,
  beginGeneration, createCollection, createMapDocument, createMapLibrary, createTopicMap, editNode, isPristineAiNode,
  linkMaps, planGeneration, removeCollection, removeCollectionMember, removeMap, removeNode,
  renameCollection, renameMap, reparentNode, unlinkMap,
} from './index';
import type { MapLibrary } from './map-library';
import {
  advanceMapHistory, applyMapHistory, createMapHistory, historyLibraryKey, recordMapHistory,
  remapHistoryNode, StaleHistoryError,
} from './map-history';

function fixture(): MapLibrary {
  let library = createMapLibrary([
    createTopicMap('one', 'root', 'First'), createTopicMap('two', 'root', 'Second'),
  ]);
  library = addNode(library, 'one', { id: 'branch', parentId: 'root', text: 'Branch' });
  library = addNode(library, 'one', { id: 'leaf', parentId: 'branch', text: 'Leaf' });
  library = editNode(library, 'one', 'root', { context: { instructions: '', detail: 'brief', depth: 2 } });
  library = linkMaps(library, { sourceMapId: 'one', sourceNodeId: 'branch', targetMapId: 'two' });
  library = linkMaps(library, { sourceMapId: 'two', sourceNodeId: 'root', targetMapId: 'one' });
  library = createCollection(library, 'collection', 'Collection');
  return addCollectionMember(addCollectionMember(library, 'collection', 'one'), 'collection', 'two');
}

function controller(initial = fixture(), limit = 50) {
  let library = initial;
  let history = createMapHistory(library, limit);
  let id = 0;
  return {
    get library() { return library; },
    get history() { return history; },
    change(label: string, change: (value: MapLibrary) => MapLibrary) {
      const after = change(library);
      history = recordMapHistory(history, library, after, label);
      library = after;
    },
    go(direction: 'undo' | 'redo') {
      const result = applyMapHistory(history, library, direction, () => `fresh-${++id}`);
      library = result.library;
      history = result.history;
      return result;
    },
  };
}

describe('guarded fresh session history', () => {
  it.each([0, -1, 101, 1.5, Number.NaN])('rejects invalid history capacity %s', (limit) => {
    expect(() => createMapHistory(fixture(), limit)).toThrow('between 1 and 100');
  });

  it('bounds actions, does not record counter-only changes, and invalidates redo only on a new content change', () => {
    const value = controller(fixture(), 2);
    value.change('Rename 1', (library) => renameMap(library, 'one', '1'));
    value.change('Rename 2', (library) => renameMap(library, 'one', '2'));
    value.change('Rename 3', (library) => renameMap(library, 'one', '3'));
    expect(value.history.undo.map((entry) => entry.label)).toEqual(['Rename 2', 'Rename 3']);
    value.go('undo');
    const redo = value.history.redo;
    value.change('No content change', (library) => renameMap(library, 'one', '2'));
    expect(value.history.redo).toBe(redo);
    value.change('New change', (library) => renameMap(library, 'two', 'Other'));
    expect(value.history.redo).toEqual([]);
    expect(value.library.documents[0]?.map.title).toBe('2');
    expect(value.library.documents[1]?.map.title).toBe('Other');
  });

  it('rejects absent actions, empty labels, divergent equal-counter branches, altered jobs and stale recording', () => {
    const library = fixture();
    const history = createMapHistory(library);
    expect(() => applyMapHistory(history, library, 'undo', () => 'unused')).toThrow('no action');
    expect(() => applyMapHistory(history, library, 'redo', () => 'unused')).toThrow('no action');
    expect(() => recordMapHistory(history, library, library, ' ')).toThrow('meaningful label');
    const divergent = { ...library, documents: library.documents.map((document) => ({
      ...document, map: { ...document.map, title: 'Divergent' },
    })) };
    expect(() => applyMapHistory(history, divergent, 'undo', () => 'unused')).toThrow(StaleHistoryError);
    expect(() => recordMapHistory(history, divergent, library, 'Stale')).toThrow(StaleHistoryError);
    expect(() => advanceMapHistory(history, library, divergent)).toThrow(StaleHistoryError);
    const begun = beginGeneration(library, 'one', 'root');
    const advanced = advanceMapHistory(history, library, begun.library);
    const altered = { ...begun.library, documents: begun.library.documents.map((document) => ({
      ...document, activeGeneration: null,
    })) };
    expect(() => applyMapHistory(advanced, altered, 'undo', () => 'unused')).toThrow(StaleHistoryError);
    expect(historyLibraryKey(library)).toBe(historyLibraryKey(JSON.parse(JSON.stringify(library))));
  });

  it('materializes edits and moves with increasing document/node revisions and generation barriers', () => {
    const value = controller();
    value.change('Edit', (library) => editNode(library, 'one', 'leaf', {
      text: 'Changed', description: 'Description',
      context: { instructions: 'Instructions', detail: 'detailed', depth: 4 },
    }));
    value.change('Move', (library) => reparentNode(library, 'one', 'leaf', null));
    let previous = value.library;
    for (const direction of ['undo', 'undo', 'redo', 'redo'] as const) {
      value.go(direction);
      for (const document of value.library.documents) {
        const before = previous.documents.find((item) => item.map.id === document.map.id)!;
        expect(document.revision).toBeGreaterThan(before.revision);
        expect(document.generationSequence).toBeGreaterThan(before.generationSequence);
        expect(document.activeGeneration).toBeNull();
      }
      const current = value.library.documents[0]!.nodeMetadata.find((item) => item.nodeId === 'leaf')!;
      const before = previous.documents[0]!.nodeMetadata.find((item) => item.nodeId === 'leaf')!;
      expect(current.revision).toBeGreaterThan(before.revision);
      previous = value.library;
    }
    expect(value.library.documents[0]?.map.nodes.find((node) => node.id === 'leaf')).toMatchObject({
      parentId: null, text: 'Changed',
    });
    expect(value.library.documents[0]?.nodeMetadata.find((item) => item.nodeId === 'leaf')).toMatchObject({
      description: 'Description', context: { instructions: 'Instructions', detail: 'detailed', depth: 4 },
    });
  });

  it('restores a removed subtree with fresh identities, parent links, independent worlds and remapped earlier actions', () => {
    const value = controller();
    value.change('Edit leaf', (library) => editNode(library, 'one', 'leaf', { text: 'Edited leaf' }));
    value.change('Delete branch', (library) => removeNode(library, 'one', 'branch'));
    const removed = value.library;
    const undo = value.go('undo');
    const branch = remapHistoryNode(undo.identities, 'one', 'branch');
    const leaf = remapHistoryNode(undo.identities, 'one', 'leaf');
    expect(branch.nodeId).not.toBe('branch');
    expect(leaf.nodeId).not.toBe('leaf');
    expect(value.library.documents[0]?.retiredNodeIds).toEqual(['branch', 'leaf']);
    expect(value.library.documents[0]?.map.nodes.find((node) => node.id === leaf.nodeId)?.parentId).toBe(branch.nodeId);
    expect(value.library.links).toContainEqual({ sourceMapId: 'one', sourceNodeId: branch.nodeId, targetMapId: 'two' });
    expect(value.library.documents[1]?.map).toEqual(removed.documents[1]?.map);
    value.go('undo');
    expect(value.library.documents[0]?.map.nodes.find((node) => node.id === leaf.nodeId)?.text).toBe('Leaf');
    value.go('redo');
    expect(value.library.documents[0]?.map.nodes.find((node) => node.id === leaf.nodeId)?.text).toBe('Edited leaf');
    value.go('redo');
    expect(value.library.documents[0]?.retiredNodeIds).toEqual(expect.arrayContaining(['branch', 'leaf', branch.nodeId, leaf.nodeId]));
    const again = value.go('undo');
    expect(remapHistoryNode(again.identities, 'one', leaf.nodeId).nodeId).not.toBe(leaf.nodeId);
    expect(value.library.documents).toHaveLength(2);
  });

  it('restores deleted maps and cross-world cycles/memberships with fresh map and node IDs, including repeated redo', () => {
    const value = controller();
    const original = value.library;
    value.change('Delete map', (library) => removeMap(library, 'one'));
    const restored = value.go('undo');
    const id = restored.identities.maps.get('one')!;
    const branch = remapHistoryNode(restored.identities, 'one', 'branch').nodeId;
    expect(value.library.retiredMapIds).toContain('one');
    expect(value.library.documents.find((document) => document.map.id === id)?.retiredNodeIds)
      .toEqual(expect.arrayContaining(['root', 'branch', 'leaf']));
    expect(value.library.links).toEqual(expect.arrayContaining([
      { sourceMapId: 'two', sourceNodeId: 'root', targetMapId: id },
      { sourceMapId: id, sourceNodeId: branch, targetMapId: 'two' },
    ]));
    expect(value.library.collections[0]?.mapIds).toEqual([id, 'two']);
    expect(value.library.documents.find((document) => document.map.id === 'two')?.map).toEqual(original.documents[1]?.map);
    const sequence = value.library.documents.find((document) => document.map.id === id)!.generationSequence;
    value.go('redo');
    expect(value.library.documents.map((document) => document.map.id)).toEqual(['two']);
    const again = value.go('undo');
    const nextId = again.identities.maps.get(id)!;
    expect(nextId).not.toBe(id);
    expect(value.library.retiredMapIds).toEqual(expect.arrayContaining(['one', id]));
    expect(value.library.documents.find((document) => document.map.id === nextId)!.generationSequence).toBeGreaterThan(sequence);
    expect(value.library.documents.find((document) => document.map.id === nextId)!.retiredNodeIds)
      .toEqual(expect.arrayContaining(['root', 'branch', 'leaf']));
  });

  it('restores map and node creations on redo with new IDs rather than reusing deleted identities', () => {
    const value = controller();
    value.change('Create linked map', (library) => linkMaps(addMap(library, createTopicMap('new-map', 'new-root', 'New')), {
      sourceMapId: 'one', sourceNodeId: 'leaf', targetMapId: 'new-map',
    }));
    value.go('undo');
    expect(value.library.retiredMapIds).toContain('new-map');
    const redo = value.go('redo');
    expect(redo.identities.maps.get('new-map')).toBeDefined();
    const root = remapHistoryNode(redo.identities, 'new-map', 'new-root');
    value.change('Add child', (library) => addNode(library, root.mapId, {
      id: 'new-child', parentId: root.nodeId, text: 'Child',
    }));
    value.go('undo');
    const added = value.go('redo');
    const child = remapHistoryNode(added.identities, root.mapId, 'new-child');
    expect(child.nodeId).not.toBe('new-child');
    expect(value.library.documents.find((item) => item.map.id === root.mapId)?.retiredNodeIds).toContain('new-child');
  });

  it.each(['attach', 'replace', 'detach'] as const)('reverses %s world links without deleting targets', (kind) => {
    const value = controller();
    const initial = value.library.links;
    value.change(kind, (library) => kind === 'detach' ? unlinkMap(library, 'one', 'branch') : linkMaps(library, {
      sourceMapId: 'one', sourceNodeId: kind === 'attach' ? 'leaf' : 'branch', targetMapId: 'two',
    }));
    value.go('undo');
    expect(value.library.links).toEqual(expect.arrayContaining([...initial]));
    value.go('redo');
    expect(value.library.documents).toHaveLength(2);
  });

  it('reverses collection creation, rename, membership addition/removal and deletion without touching map content', () => {
    const value = controller();
    const maps = value.library.documents.map((document) => document.map);
    value.change('Create collection', (library) => createCollection(library, 'extra', 'Extra'));
    value.change('Rename collection', (library) => renameCollection(library, 'extra', 'Renamed'));
    value.change('Add member', (library) => addCollectionMember(library, 'extra', 'one'));
    value.change('Remove member', (library) => removeCollectionMember(library, 'extra', 'one'));
    value.change('Delete collection', (library) => removeCollection(library, 'extra'));
    for (let index = 0; index < 5; index += 1) value.go('undo');
    expect(value.library.collections).toEqual(fixture().collections);
    for (let index = 0; index < 5; index += 1) value.go('redo');
    expect(value.library.collections).toEqual(fixture().collections);
    expect(value.library.documents.map((document) => document.map)).toEqual(maps);
  });

  it('never turns edited AI nodes pristine or restores generation jobs and old approvals', () => {
    const initial = fixture();
    const begun = beginGeneration(initial, 'one', 'root');
    const result = applyGenerationPlan(begun.library, planGeneration(begun.library, begun.request, [
      { kind: 'upsert', nodeId: 'ai', parentId: 'root', text: 'Generated', description: 'Baseline' },
      { kind: 'upsert', nodeId: 'leaf', parentId: 'branch', text: 'Proposal', description: 'Proposed' },
    ]));
    const value = controller(result.library);
    expect(isPristineAiNode(value.library.documents[0]!, 'ai')).toBe(true);
    value.change('Edit AI', (library) => editNode(library, 'one', 'ai', { text: 'Manual edit' }));
    value.go('undo');
    expect(value.library.documents[0]?.map.nodes.find((node) => node.id === 'ai')?.text).toBe('Generated');
    expect(isPristineAiNode(value.library.documents[0]!, 'ai')).toBe(false);
    expect(() => approveGenerationConflicts(value.library, result.pendingConflicts!, ['leaf'])).toThrow('stale');
    value.go('redo');
    expect(isPristineAiNode(value.library.documents[0]!, 'ai')).toBe(false);
    expect(() => planGeneration(value.library, begun.request, [])).toThrow('stale');
    value.change('Delete AI anchor', (library) => removeNode(library, 'one', 'root'));
    const restored = value.go('undo');
    const anchor = remapHistoryNode(restored.identities, 'one', 'root').nodeId;
    const ai = remapHistoryNode(restored.identities, 'one', 'ai').nodeId;
    const metadata = value.library.documents[0]!.nodeMetadata.find((item) => item.nodeId === ai)!;
    expect(metadata.provenance).toMatchObject({
      kind: 'ai', anchorNodeId: anchor, baseline: { parentId: anchor }, userEdited: true,
    });
    expect(isPristineAiNode(value.library.documents[0]!, ai)).toBe(false);
  });

  it('reverses automatic and explicitly approved AI applications without retaining proposal receipts', () => {
    const value = controller();
    const start = beginGeneration(value.library, 'one', 'root');
    const history = advanceMapHistory(value.history, value.library, start.library);
    const applied = applyGenerationPlan(start.library, planGeneration(start.library, start.request, [
      { kind: 'upsert', nodeId: 'generated', parentId: 'root', text: 'Automatic', description: '' },
      { kind: 'upsert', nodeId: 'leaf', parentId: 'branch', text: 'Approved', description: '' },
    ]));
    let recorded = recordMapHistory(history, start.library, applied.library, 'Automatic AI');
    const approved = approveGenerationConflicts(applied.library, applied.pendingConflicts!, ['leaf']);
    recorded = recordMapHistory(recorded, applied.library, approved, 'Approved AI');
    const undoApproval = applyMapHistory(recorded, approved, 'undo', () => 'unused');
    expect(undoApproval.library.documents[0]?.map.nodes.find((node) => node.id === 'leaf')?.text).toBe('Leaf');
    const undoAutomatic = applyMapHistory(undoApproval.history, undoApproval.library, 'undo', () => 'unused');
    expect(undoAutomatic.library.documents[0]?.retiredNodeIds).toContain('generated');
    const redoAutomatic = applyMapHistory(undoAutomatic.history, undoAutomatic.library, 'redo', () => 'fresh-generated');
    expect(redoAutomatic.library.documents[0]?.map.nodes.find((node) => node.id === 'fresh-generated')?.text).toBe('Automatic');
    expect(redoAutomatic.library.documents.every((document) => document.activeGeneration === null)).toBe(true);
  });

  it.each(['constructor', '__proto__', 'toString'])('supports opaque identity %s without prototype lookups', (id) => {
    const value = controller(createMapLibrary([createTopicMap(id, id, 'Opaque')]));
    value.change('Delete', (library) => removeMap(library, id));
    const restored = value.go('undo');
    expect(restored.identities.maps.get(id)).toBeDefined();
    expect(remapHistoryNode(restored.identities, id, id).nodeId).not.toBe(id);
    expect(remapHistoryNode(restored.identities, 'missing', id)).toEqual({ mapId: 'missing', nodeId: id });
  });

  it.each(['one', 'root', 'branch', 'collection', ' ', 'retired'])('rejects invalid or previously observed restoration ID %s atomically', (id) => {
    let library = fixture();
    library = addNode(library, 'one', { id: 'retired', parentId: null, text: '' });
    library = removeNode(library, 'one', 'retired');
    const deleted = removeMap(library, 'one');
    const history = recordMapHistory(createMapHistory(library), library, deleted, 'Delete');
    const original = historyLibraryKey(deleted);
    expect(() => applyMapHistory(history, deleted, 'undo', () => id)).toThrow();
    expect(historyLibraryKey(deleted)).toBe(original);
    expect(history.undo).toHaveLength(1);
  });

  it('fails closed on exhausted counters and invalid libraries without mutating history', () => {
    const original = fixture();
    const renamed = renameMap(original, 'one', 'Changed');
    const exhausted = { ...renamed, documents: renamed.documents.map((document) => ({
      ...document, revision: Number.MAX_SAFE_INTEGER, generationSequence: Number.MAX_SAFE_INTEGER,
    })) };
    const history = recordMapHistory(createMapHistory(original), original, exhausted, 'Rename');
    expect(() => applyMapHistory(history, exhausted, 'undo', () => 'unused')).toThrow('safe integers');
    expect(() => historyLibraryKey({ ...original, retiredMapIds: ['one'] })).toThrow('retired');
    expect(history.undo).toHaveLength(1);
  });

  it('also accepts newly injected prototype-shaped IDs and remaps retired AI baseline references on surviving nodes', () => {
    const original = fixture();
    const deleted = removeMap(original, 'one');
    const history = recordMapHistory(createMapHistory(original), original, deleted, 'Delete');
    const ids = ['constructor', '__proto__', 'toString', 'fresh-leaf'];
    const restored = applyMapHistory(history, deleted, 'undo', () => ids.shift()!);
    expect(restored.library.documents.find((document) => document.map.id === 'constructor')?.map.nodes[0]?.id).toBe('__proto__');
    const started = beginGeneration(original, 'one', 'root');
    let library = applyGenerationPlan(started.library, planGeneration(started.library, started.request, [
      { kind: 'upsert', nodeId: 'ai', parentId: 'root', text: 'AI', description: '' },
    ])).library;
    library = reparentNode(library, 'one', 'ai', null);
    const value = controller(library);
    value.change('Delete root', (current) => removeNode(current, 'one', 'root'));
    const before = value.library.documents[0]!.nodeMetadata.find((item) => item.nodeId === 'ai')!;
    const inverse = value.go('undo');
    const root = remapHistoryNode(inverse.identities, 'one', 'root').nodeId;
    const after = value.library.documents[0]!.nodeMetadata.find((item) => item.nodeId === 'ai')!;
    expect(after.revision).toBeGreaterThan(before.revision);
    expect(after.provenance).toMatchObject({ kind: 'ai', anchorNodeId: root, baseline: { parentId: root }, userEdited: true });
    expect(value.library.documents[0]?.map.nodes.find((node) => node.id === 'ai')?.parentId).toBeNull();
  });

  it('retains sibling, map, link and collection ordering when restoring objects from the middle of their arrays', () => {
    let initial = fixture();
    initial = addNode(initial, 'one', { id: 'middle', parentId: 'root', text: 'Middle' });
    initial = addNode(initial, 'one', { id: 'last', parentId: 'root', text: 'Last' });
    initial = createCollection(initial, 'second-collection', 'Second collection');
    const value = controller(initial);
    value.change('Delete middle', (library) => removeNode(library, 'one', 'middle'));
    value.go('undo');
    expect(value.library.documents[0]?.map.nodes.map((node) => node.text)).toEqual(initial.documents[0]?.map.nodes.map((node) => node.text));
    value.change('Delete first map', (library) => removeMap(library, 'one'));
    value.go('undo');
    expect(value.library.documents.map((document) => document.map.title)).toEqual(['First', 'Second']);
    expect(value.library.collections.map((collection) => collection.title)).toEqual(['Collection', 'Second collection']);
    expect(value.library.links.map((link) => link.sourceMapId)).toEqual([
      value.library.documents[0]?.map.id, 'two',
    ]);
    value.change('Delete first collection', (library) => removeCollection(library, 'collection'));
    value.go('undo');
    expect(value.library.collections.map((collection) => collection.title)).toEqual(['Collection', 'Second collection']);
  });

  it('reconstructs automatically removed AI nodes and explicitly approved linked subtrees using fresh protected identities', () => {
    const started = beginGeneration(fixture(), 'one', 'root');
    const initial = applyGenerationPlan(started.library, planGeneration(started.library, started.request, [
      { kind: 'upsert', nodeId: 'ai', parentId: 'root', text: 'AI', description: '' },
    ])).library;
    const value = controller(initial);
    value.change('Automatic removal', (library) => {
      const begun = beginGeneration(library, 'one', 'root');
      return applyGenerationPlan(begun.library, planGeneration(begun.library, begun.request, [
        { kind: 'remove', nodeId: 'ai' },
      ])).library;
    });
    const undo = value.go('undo');
    const ai = remapHistoryNode(undo.identities, 'one', 'ai').nodeId;
    expect(isPristineAiNode(value.library.documents[0]!, ai)).toBe(false);
    value.go('redo');
    expect(value.library.documents[0]?.retiredNodeIds).toEqual(expect.arrayContaining(['ai', ai]));
    value.change('Approved subtree removal', (library) => {
      const begun = beginGeneration(library, 'one', 'root');
      const result = applyGenerationPlan(begun.library, planGeneration(begun.library, begun.request, [
        { kind: 'remove', nodeId: 'leaf' }, { kind: 'remove', nodeId: 'branch' },
      ]));
      return approveGenerationConflicts(result.library, result.pendingConflicts!, ['leaf', 'branch']);
    });
    const restored = value.go('undo');
    const branch = remapHistoryNode(restored.identities, 'one', 'branch').nodeId;
    const leaf = remapHistoryNode(restored.identities, 'one', 'leaf').nodeId;
    expect(value.library.documents[0]?.map.nodes.find((node) => node.id === leaf)?.parentId).toBe(branch);
    expect(value.library.links).toContainEqual({ sourceMapId: 'one', sourceNodeId: branch, targetMapId: 'two' });
    expect(value.library.documents[1]?.map.title).toBe('Second');
    value.go('redo');
    expect(value.library.documents[0]?.map.nodes.some((node) => node.id === branch)).toBe(false);
    expect(value.library.documents).toHaveLength(2);
  });

  it('round-trips a large map through a bounded action stack without mutating its input or losing counters/ordering', () => {
    const document = createMapDocument({
      id: 'large', title: 'Large',
      nodes: Array.from({ length: 1001 }, (_, index) => ({
        id: `node-${index}`, parentId: index === 0 ? null : 'node-0', text: `Node ${index}`,
      })),
    });
    const value = controller(createMapLibrary([document]));
    for (let index = 0; index < 10; index += 1) {
      value.change('Rename', (library) => renameMap(library, 'large', `Title ${index}`));
    }
    value.change('Delete', (library) => removeNode(library, 'large', 'node-500'));
    for (let index = 0; index < 11; index += 1) value.go('undo');
    expect(value.library.documents[0]?.map.title).toBe('Large');
    expect(value.library.documents[0]?.map.nodes.map((node) => node.text)).toEqual(document.map.nodes.map((node) => node.text));
    const revision = value.library.documents[0]!.revision;
    for (let index = 0; index < 11; index += 1) value.go('redo');
    expect(value.library.documents[0]?.map.nodes).toHaveLength(1000);
    expect(value.library.documents[0]!.revision).toBeGreaterThan(revision);
    expect(value.library.documents[0]?.retiredNodeIds).toContain('node-500');
    expect(document.map.title).toBe('Large');
    expect(document.map.nodes).toHaveLength(1001);
  });

  it('retains barriers for already deleted maps in older entries and preserves valid root AI provenance', () => {
    const root = createTopicMap('ai-world', 'ai-root', 'AI root');
    const initial = createMapLibrary([{ ...root, nodeMetadata: root.nodeMetadata.map((metadata) => ({
      ...metadata, provenance: {
        kind: 'ai', anchorNodeId: 'retired-anchor', baseline: { parentId: null, text: 'AI root', description: '' },
        baselineRevision: 0, userEdited: false,
      },
    })) }]);
    const value = controller(initial);
    value.change('Delete map', (library) => removeMap(library, 'ai-world'));
    value.change('Create other map', (library) => addMap(library, createTopicMap('other-map', 'other-root', 'Other')));
    value.go('undo');
    const restored = value.go('undo');
    const mapId = restored.identities.maps.get('ai-world')!;
    const document = value.library.documents.find((item) => item.map.id === mapId)!;
    expect(document.nodeMetadata[0]?.provenance).toMatchObject({
      kind: 'ai', anchorNodeId: 'retired-anchor', baseline: { parentId: null }, userEdited: true,
    });
    expect(document.retiredNodeIds).toContain('ai-root');
    expect(document.generationSequence).toBeGreaterThan(0);
  });
});
