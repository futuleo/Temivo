import { describe, expect, it } from 'vitest';
import {
  addNode, assertMapDocument, assertMapLibrary, beginGeneration, createMapLibrary, createTopicMap,
  editNode, InvalidMindMapError, navigateBack, planGeneration, projectLinkedWorlds, StaleGenerationError,
} from './index';

function fixture() {
  return addNode(createMapLibrary([createTopicMap('one', 'root', 'Topic')]), 'one', {
    id: 'child', parentId: 'root', text: 'Saved child',
  });
}

describe('untrusted rich snapshots and generation responses', () => {
  it.each([null, {}, 1, 'metadata'])('rejects a non-record metadata entry without altering the original document: %j', (entry) => {
    const document = fixture().documents[0]!;
    expect(() => assertMapDocument({ ...document, nodeMetadata: [entry] })).toThrow(InvalidMindMapError);
    expect(document.nodeMetadata).toHaveLength(2);
  });

  it.each([null, 1, 'collection'])('rejects a malformed collection: %j', (collection) => {
    expect(() => assertMapLibrary({ ...fixture(), collections: [collection] })).toThrow(InvalidMindMapError);
  });

  it('rejects duplicate collection identities even when each membership is valid', () => {
    const collection = { id: 'group', title: 'Group', mapIds: ['one'] };
    expect(() => assertMapLibrary({ ...fixture(), collections: [collection, { ...collection, mapIds: [] }] }))
      .toThrow('Collection identifiers must be unique.');
  });

  it.each([
    { kind: 'unknown' },
    null,
    { kind: 'ai', anchorNodeId: 'root', baselineRevision: 0, userEdited: 'false', baseline: { parentId: null, text: 'Topic', description: '' } },
  ])('rejects malformed node provenance: %j', (provenance) => {
    const document = fixture().documents[0]!;
    expect(() => assertMapDocument({
      ...document, nodeMetadata: document.nodeMetadata.map((metadata) => ({ ...metadata, provenance })),
    })).toThrow(InvalidMindMapError);
  });

  it('rejects an active token with zero sequence, wrong map, absent anchor or future revision', () => {
    const begun = beginGeneration(fixture(), 'one', 'root');
    const document = begun.library.documents[0]!;
    for (const token of [
      { ...document.activeGeneration, sequence: 0 },
      { ...document.activeGeneration, mapId: 'other' },
      { ...document.activeGeneration, anchorNodeId: 'missing' },
      { ...document.activeGeneration, documentRevision: document.revision + 1 },
    ]) {
      expect(() => assertMapDocument({ ...document, activeGeneration: token })).toThrow(InvalidMindMapError);
    }
  });

  it('fails revision overflow before a domain mutation and retains independent documents', () => {
    const original = fixture();
    const library = {
      ...original, documents: original.documents.map((document) => ({ ...document, revision: Number.MAX_SAFE_INTEGER })),
    };
    expect(() => editNode(library, 'one', 'root', { text: 'Must not apply' })).toThrow(InvalidMindMapError);
    expect(library.documents[0]?.map.nodes[0]?.text).toBe('Topic');
    expect(library.documents[0]?.revision).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('rejects missing or altered request-node snapshots before accepting even an empty AI response', () => {
    const begun = beginGeneration(fixture(), 'one', 'root');
    expect(() => planGeneration(begun.library, { ...begun.request, existingNodes: null as never }, []))
      .toThrow('A request must include its existing node snapshot.');
    for (const existingNodes of [
      [],
      begun.request.existingNodes.map((node) => ({ ...node, description: 'Tampered saved description' })),
      [null as never, ...begun.request.existingNodes.slice(1)],
    ]) {
      expect(() => planGeneration(begun.library, { ...begun.request, existingNodes }, [])).toThrow(StaleGenerationError);
    }
    expect(begun.library.documents[0]?.map.nodes[1]?.text).toBe('Saved child');
    expect(begun.library.documents[0]?.activeGeneration).toEqual({
      mapId: 'one', anchorNodeId: 'root', sequence: 1, documentRevision: 2, mode: 'refresh', requestedDepth: 1,
    });
  });
});

describe('untrusted traversal inputs', () => {
  it('rejects non-record steps and non-array expansion while retaining the saved world', () => {
    const library = fixture();
    expect(() => navigateBack(library, { steps: [null as never] })).toThrow('A navigation step is required.');
    expect(() => projectLinkedWorlds(library, 'one', null as never)).toThrow('Expanded map identifiers must be an array.');
    expect(library.documents[0]?.map.nodes).toHaveLength(2);
  });
});
