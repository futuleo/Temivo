import { describe, expect, it } from 'vitest';
import {
  addCollectionMember, addNode, createCollection, createMapLibrary, createTopicMap,
  editNode, linkMaps, removeMap, removeNode,
} from './map-library';
import { beginGeneration as begin } from './generation';
import {
  assertPortableLibrary, BACKUP_LIMITS, importLibraryCopy, libraryIdentities, parseLibraryBackup,
  PortableDataError, serializeLibraryBackup,
} from './library-backup';
import type { MapLibrary } from './map-library';
import { applyMapHistory, createMapHistory, recordMapHistory } from './map-history';

function fixture(): MapLibrary {
  let library = createMapLibrary([createTopicMap('__proto__', 'constructor', 'Full title <script>'),
    createTopicMap('second', 'constructor', 'Independent target'), createTopicMap('deleted', 'root', 'Gone')]);
  library = addNode(library, '__proto__', { id: 'ai', parentId: 'constructor', text: 'Full\ntext 😀' });
  library = addNode(library, '__proto__', { id: 'retired', parentId: null, text: 'Gone node' });
  library = removeNode(library, '__proto__', 'retired');
  library = removeMap(library, 'deleted');
  library = editNode(library, '__proto__', 'ai', { description: 'Description & "quoted"',
    context: { instructions: 'Full context\nsecond line', detail: 'detailed', depth: 17 } });
  library = { ...library, documents: library.documents.map((document) => document.map.id !== '__proto__' ? document : {
    ...document, nodeMetadata: document.nodeMetadata.map((metadata) => metadata.nodeId !== 'ai' ? metadata : {
      ...metadata, provenance: { kind: 'ai', anchorNodeId: 'retired',
        baseline: { parentId: 'missing-baseline-parent', text: 'Old generated text', description: 'Old description' },
        baselineRevision: 0, userEdited: false },
    }),
  }) };
  library = linkMaps(library, { sourceMapId: '__proto__', sourceNodeId: 'ai', targetMapId: 'second' });
  library = linkMaps(library, { sourceMapId: 'second', sourceNodeId: 'constructor', targetMapId: '__proto__' });
  library = createCollection(library, 'toString', 'Flat collection');
  library = addCollectionMember(library, 'toString', '__proto__');
  library = addCollectionMember(library, 'toString', 'second');
  return begin(library, '__proto__', 'constructor').library;
}

describe('portable library backup', () => {
  it('retains every saved field in an exact versioned shape and neutralizes only active work', () => {
    const source = fixture();
    const backup = parseLibraryBackup(serializeLibraryBackup(source));
    expect(Object.keys(backup)).toEqual(['format', 'version', 'library']);
    expect(backup).toEqual({ format: 'temivo-library', version: 1,
      library: { ...source, documents: source.documents.map((document) => ({ ...document, activeGeneration: null })) } });
    expect(backup.library.documents[0]?.generationSequence).toBeGreaterThan(0);
    expect(JSON.parse(serializeLibraryBackup(backup.library))).toEqual(backup);
    expect(source.documents[0]?.activeGeneration).not.toBeNull();
    expect(libraryIdentities(source)).toContain('missing-baseline-parent');
  });
  it('makes additive fresh copies with cycles/memberships/tombstones/baselines preserved and stronger AI protection', () => {
    const source = fixture();
    const backup = parseLibraryBackup(serializeLibraryBackup(source));
    let id = 0;
    const imported = importLibraryCopy(source, backup, () => `fresh-${++id}`, ['reserved']);
    expect(imported.documents.slice(0, source.documents.length)).toEqual(source.documents);
    const first = imported.documents[2]!;
    const second = imported.documents[3]!;
    expect(first.map.title).toBe(source.documents[0]?.map.title);
    expect(first.map.nodes.map((node) => node.text)).toEqual(source.documents[0]?.map.nodes.map((node) => node.text));
    expect(first.map.nodes[1]?.parentId).toBe(first.map.nodes[0]?.id);
    expect(first.revision).toBe(source.documents[0]!.revision + 1);
    expect(first.generationSequence).toBe(source.documents[0]!.generationSequence + 1);
    expect(first.activeGeneration).toBeNull();
    const ai = first.nodeMetadata[1]!;
    expect(ai.provenance).toMatchObject({ kind: 'ai', userEdited: true, baselineRevision: 0,
      anchorNodeId: first.retiredNodeIds[0], baseline: { text: 'Old generated text', description: 'Old description' } });
    expect(ai.revision).toBe(source.documents[0]!.nodeMetadata[1]!.revision + 1);
    expect(imported.links.slice(2)).toEqual([
      { sourceMapId: first.map.id, sourceNodeId: first.map.nodes[1]!.id, targetMapId: second.map.id },
      { sourceMapId: second.map.id, sourceNodeId: second.map.nodes[0]!.id, targetMapId: first.map.id },
    ]);
    expect(imported.collections[1]?.mapIds).toEqual([first.map.id, second.map.id]);
    const old = new Set(libraryIdentities(source));
    expect(libraryIdentities({ ...imported, documents: imported.documents.slice(2), links: imported.links.slice(2),
      collections: imported.collections.slice(1), retiredMapIds: imported.retiredMapIds.slice(1) }).some((value) => old.has(value))).toBe(false);
  });
  it.each(['__proto__', 'constructor', 'deleted', 'retired', 'missing-baseline-parent', 'toString', 'reserved', ''])(
    'rejects colliding/reserved/invalid allocation %s without modifying the current library', (id) => {
      const source = fixture();
      const before = JSON.stringify(source);
      expect(() => importLibraryCopy(source, parseLibraryBackup(serializeLibraryBackup(source)), () => id, ['reserved'])).toThrow();
      expect(JSON.stringify(source)).toBe(before);
    });
  it('rejects repeated allocations, identity limits and revision overflow', () => {
    const source = fixture();
    const backup = parseLibraryBackup(serializeLibraryBackup(source));
    expect(() => importLibraryCopy(source, backup, () => 'fresh')).toThrow(PortableDataError);
    expect(() => importLibraryCopy(source, backup, () => 'x'.repeat(513))).toThrow(PortableDataError);
    expect(() => importLibraryCopy(source, backup, () => 'new',
      Array.from({ length: BACKUP_LIMITS.identities }, (_, index) => `reserved-${index}`))).toThrow(PortableDataError);
    const overflow = { ...backup, library: { ...backup.library, documents: backup.library.documents.map((document) => ({
      ...document, revision: Number.MAX_SAFE_INTEGER,
    })) } };
    let id = 0;
    expect(() => importLibraryCopy(source, overflow, () => `fresh-${++id}`)).toThrow();
  });
  it('accepts fresh prototype-shaped map/node/collection identities safely', () => {
    const source = createCollection(createMapLibrary([createTopicMap('map', 'node', 'Content')]), 'group', 'Group');
    const ids = ['__proto__', 'constructor', 'toString'];
    const imported = importLibraryCopy(createMapLibrary(), parseLibraryBackup(serializeLibraryBackup(source)), () => ids.shift()!);
    expect(imported.documents[0]?.map.id).toBe('__proto__');
    expect(imported.documents[0]?.map.nodes[0]?.id).toBe('constructor');
    expect(imported.collections[0]?.id).toBe('toString');
    expect(parseLibraryBackup(serializeLibraryBackup(imported)).library).toEqual(imported);
  });
  it('supports reserved source identities across pure-core import Undo/Redo', () => {
    const source = createMapLibrary([createTopicMap('source-map', 'source-node', 'Saved')]);
    const before = createMapLibrary();
    let id = 0;
    const after = importLibraryCopy(before, parseLibraryBackup(serializeLibraryBackup(source)), () => `copy-${++id}`);
    const history = recordMapHistory(createMapHistory(before), before, after, 'Import library copies');
    const undone = applyMapHistory(history, after, 'undo', () => `undo-${++id}`, libraryIdentities(source));
    expect(() => applyMapHistory(undone.history, undone.library, 'redo', () => 'source-map', libraryIdentities(source))).toThrow();
    const redone = applyMapHistory(undone.history, undone.library, 'redo', () => `redo-${++id}`, libraryIdentities(source));
    expect(redone.library.documents[0]?.map.id).not.toBe(after.documents[0]?.map.id);
    expect(redone.library.documents[0]?.map.nodes[0]?.text).toBe('Saved');
  });
  it.each(['', ' ', '{}', 'null', '[1]', '{"format":"temivo-library","version":2,"library":{}}', '{',
    '['.repeat(17) + '0' + ']'.repeat(17), 'x'.repeat(BACKUP_LIMITS.characters + 1)])(
    'rejects empty/unsupported/malformed/deep/oversized input', (content) => {
      expect(() => parseLibraryBackup(content)).toThrow(PortableDataError);
    });
  it('rejects all unknown fields including keys/jobs/receipts and never strips them into success', () => {
    const backup = parseLibraryBackup(serializeLibraryBackup(fixture()));
    const paths: readonly (readonly (string | number)[])[] = [
      [], ['library'], ['library', 'documents', 0], ['library', 'documents', 0, 'map'],
      ['library', 'documents', 0, 'map', 'nodes', 0], ['library', 'documents', 0, 'nodeMetadata', 0],
      ['library', 'documents', 0, 'nodeMetadata', 0, 'context'],
      ['library', 'documents', 0, 'nodeMetadata', 0, 'provenance'],
      ['library', 'documents', 0, 'nodeMetadata', 1, 'provenance'],
      ['library', 'documents', 0, 'nodeMetadata', 1, 'provenance', 'baseline'],
      ['library', 'links', 0], ['library', 'collections', 0],
    ];
    for (const path of paths) {
      const value: object = JSON.parse(JSON.stringify(backup));
      let target: object = value;
      for (const key of path) target = Reflect.get(target, key);
      Object.assign(target, { executableJob: {} });
      expect(() => parseLibraryBackup(JSON.stringify(value))).toThrow(PortableDataError);
    }
    expect(() => parseLibraryBackup(JSON.stringify({ ...backup, key: 'synthetic' }))).toThrow(PortableDataError);
    expect(() => parseLibraryBackup(JSON.stringify({ ...backup, library: fixture() }))).toThrow(PortableDataError);
    const active = fixture();
    expect(() => assertPortableLibrary({ ...active, documents: active.documents.map((document) => ({
      ...document, activeGeneration: { ...document.activeGeneration, extra: true },
    })) })).toThrow(PortableDataError);
  });
  it('rejects duplicate/escaped duplicate keys instead of accepting a hidden overwrite', () => {
    const content = serializeLibraryBackup(createMapLibrary());
    expect(() => parseLibraryBackup(content.replace('"version": 1', '"version": 1, "version": 1'))).toThrow();
    expect(() => parseLibraryBackup(content.replace('"version": 1', '"version": 1, "\\u0076ersion": 1'))).toThrow();
    expect(parseLibraryBackup(content.replace('"version":', '"version"  :'))).toEqual(parseLibraryBackup(content));
    const quoted = createMapLibrary([createTopicMap('one', 'root', '"quoted": { \\ " full text')]);
    expect(parseLibraryBackup(serializeLibraryBackup(quoted)).library).toEqual(quoted);
  });
  it('bounds objects, arrays, strings and aggregate serialized bytes explicitly', () => {
    const library = createMapLibrary();
    expect(() => assertPortableLibrary({ ...library, extra: Array.from({ length: BACKUP_LIMITS.values }, () => 0) })).toThrow();
    expect(() => serializeLibraryBackup(createMapLibrary([createTopicMap('map', 'root', 'x'.repeat(BACKUP_LIMITS.string + 1))]))).toThrow();
    const maps = Array.from({ length: 1001 }, (_, index) => createTopicMap(`map-${index}`, 'node', ''));
    expect(() => serializeLibraryBackup(createMapLibrary(maps))).toThrow();
    const collections = Array.from({ length: 2001 }, (_, index) => ({ id: `collection-${index}`, title: '', mapIds: [] }));
    expect(() => serializeLibraryBackup({ ...library, collections })).toThrow();
    expect(() => assertPortableLibrary({ ...library, extra: { nested: { values: [] } }, retiredMapIds: [null] })).toThrow();
  });
});
