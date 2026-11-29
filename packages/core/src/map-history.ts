import { assertMapId, InvalidMindMapError } from './mind-map';
import { assertMapLibrary, documentSnapshotKey, nextRevision, requireDocument } from './map-library';
import type { MapDocument, MapLibrary, NodeMetadata } from './map-library';

export interface HistoryEntry {
  readonly label: string;
  readonly before: MapLibrary;
  readonly after: MapLibrary;
}

export interface MapHistory {
  readonly undo: readonly HistoryEntry[];
  readonly redo: readonly HistoryEntry[];
  readonly expected: string;
  readonly limit: number;
}

export interface IdentityRemapping {
  readonly maps: ReadonlyMap<string, string>;
  readonly nodes: ReadonlyMap<string, { readonly mapId: string; readonly nodeId: string }>;
  readonly collections?: ReadonlyMap<string, string>;
}

export class StaleHistoryError extends InvalidMindMapError {
  constructor() {
    super('Undo/Redo no longer matches the current library. Reload or reset session history; local content is retained.');
    this.name = 'StaleHistoryError';
  }
}

export function historyNodeKey(mapId: string, nodeId: string): string {
  return JSON.stringify([mapId, nodeId]);
}

function provenance(metadata: NodeMetadata): unknown {
  const value = metadata.provenance;
  return value.kind === 'user' ? ['user'] : [
    'ai', value.anchorNodeId, value.baseline.parentId, value.baseline.text, value.baseline.description,
  ];
}

function nodeContents(document: MapDocument | undefined): ReadonlyMap<string, unknown> {
  if (!document) return new Map();
  const metadataById = new Map(document.nodeMetadata.map((metadata) => [metadata.nodeId, metadata]));
  return new Map(document.map.nodes.map((node) => {
    // Validated documents and their history templates have exactly one metadata entry per node.
    const metadata = metadataById.get(node.id)!;
    return [node.id, [node.id, node.parentId, node.text, metadata.description,
      metadata.context.instructions, metadata.context.detail, metadata.context.depth, provenance(metadata)]];
  }));
}

function content(library: MapLibrary): unknown {
  return [
    library.documents.map((document) => [document.map.id, document.map.title,
      [...nodeContents(document).values()]]),
    library.links.map((link) => [link.sourceMapId, link.sourceNodeId, link.targetMapId]),
    library.collections.map((collection) => [collection.id, collection.title, collection.mapIds]),
  ];
}

function equal(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

// Explicit field order guards divergent immutable branches, not just their revision counters.
export function historyLibraryKey(library: MapLibrary): string {
  assertMapLibrary(library);
  return JSON.stringify([content(library), library.retiredMapIds,
    library.documents.map((document) => [
      documentSnapshotKey(library, document),
      document.activeGeneration === null ? null : [
        document.activeGeneration.mapId, document.activeGeneration.anchorNodeId,
        document.activeGeneration.sequence, document.activeGeneration.documentRevision,
        document.activeGeneration.mode, document.activeGeneration.requestedDepth,
      ],
    ]),
  ]);
}

export function createMapHistory(library: MapLibrary, limit = 50): MapHistory {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new InvalidMindMapError('Session history must retain between 1 and 100 actions.');
  }
  return { undo: [], redo: [], expected: historyLibraryKey(library), limit };
}

function guard(history: MapHistory, library: MapLibrary): void {
  if (history.expected !== historyLibraryKey(library)) throw new StaleHistoryError();
}

export function recordMapHistory(
  history: MapHistory, before: MapLibrary, after: MapLibrary, label: string,
): MapHistory {
  guard(history, before);
  const expected = historyLibraryKey(after);
  if (!label.trim()) throw new InvalidMindMapError('History actions require a meaningful label.');
  if (equal(content(before), content(after))) return { ...history, expected };
  return {
    ...history, expected, redo: [],
    undo: [...history.undo, { label, before, after }].slice(-history.limit),
  };
}

export function advanceMapHistory(
  history: MapHistory, before: MapLibrary, after: MapLibrary,
): MapHistory {
  guard(history, before);
  if (!equal(content(before), content(after))) throw new StaleHistoryError();
  return { ...history, expected: historyLibraryKey(after) };
}

export function remapHistoryNode(
  identities: IdentityRemapping, mapId: string, nodeId: string,
): { readonly mapId: string; readonly nodeId: string } {
  return identities.nodes.get(historyNodeKey(mapId, nodeId)) ??
    { mapId: identities.maps.get(mapId) ?? mapId, nodeId };
}

function remapLibrary(library: MapLibrary, identities: IdentityRemapping): MapLibrary {
  const mapId = (id: string) => identities.maps.get(id) ?? id;
  const nodeId = (map: string, id: string) => remapHistoryNode(identities, map, id).nodeId;
  return {
    ...library,
    documents: library.documents.map((document) => ({
      ...document,
      map: { ...document.map, id: mapId(document.map.id), nodes: document.map.nodes.map((node) => ({
        ...node, id: nodeId(document.map.id, node.id),
        parentId: node.parentId === null ? null : nodeId(document.map.id, node.parentId),
      })) },
      nodeMetadata: document.nodeMetadata.map((metadata) => ({
        ...metadata, nodeId: nodeId(document.map.id, metadata.nodeId),
        provenance: metadata.provenance.kind === 'user' ? metadata.provenance : {
          ...metadata.provenance,
          anchorNodeId: nodeId(document.map.id, metadata.provenance.anchorNodeId),
          baseline: { ...metadata.provenance.baseline, parentId: metadata.provenance.baseline.parentId === null
            ? null : nodeId(document.map.id, metadata.provenance.baseline.parentId) },
        },
      })),
      activeGeneration: null,
    })),
    links: library.links.map((link) => ({
      sourceMapId: mapId(link.sourceMapId), sourceNodeId: nodeId(link.sourceMapId, link.sourceNodeId),
      targetMapId: mapId(link.targetMapId),
    })),
    collections: library.collections.map((collection) => ({
      ...collection, id: identities.collections?.get(collection.id) ?? collection.id, mapIds: collection.mapIds.map(mapId),
    })),
  };
}

function allocateIdentities(
  history: MapHistory, library: MapLibrary, target: MapLibrary, newId: () => string, reservedIds: readonly string[],
): IdentityRemapping {
  const used = new Set(reservedIds);
  for (const snapshot of [library, ...[...history.undo, ...history.redo].flatMap((entry) => [entry.before, entry.after])]) {
    for (const id of snapshot.retiredMapIds) used.add(id);
    for (const document of snapshot.documents) {
      used.add(document.map.id);
      for (const node of document.map.nodes) used.add(node.id);
      for (const id of document.retiredNodeIds) used.add(id);
      for (const metadata of document.nodeMetadata) {
        if (metadata.provenance.kind === 'ai') {
          used.add(metadata.provenance.anchorNodeId);
          if (metadata.provenance.baseline.parentId !== null) used.add(metadata.provenance.baseline.parentId);
        }
      }
    }
    for (const collection of snapshot.collections) used.add(collection.id);
  }
  const fresh = () => {
    const id = newId();
    assertMapId(id);
    if (used.has(id)) throw new InvalidMindMapError('Restoring history requires a fresh, unused identity.');
    used.add(id);
    return id;
  };
  const maps = new Map<string, string>();
  const nodes = new Map<string, { mapId: string; nodeId: string }>();
  const documentsById = new Map(library.documents.map((document) => [document.map.id, document]));
  for (const document of target.documents) {
    const current = documentsById.get(document.map.id);
    const currentNodeIds = new Set(current?.map.nodes.map((node) => node.id));
    if (!current) maps.set(document.map.id, fresh());
    for (const node of document.map.nodes) {
      if (!currentNodeIds.has(node.id)) {
        nodes.set(historyNodeKey(document.map.id, node.id), {
          mapId: maps.get(document.map.id) ?? document.map.id, nodeId: fresh(),
        });
      }
    }
  }
  const collections = new Map<string, string>();
  const currentCollections = new Set(library.collections.map((collection) => collection.id));
  for (const collection of target.collections) {
    if (!currentCollections.has(collection.id)) collections.set(collection.id, fresh());
  }
  return { maps, nodes, collections };
}

function protectedMetadata(desired: NodeMetadata, revision: number): NodeMetadata {
  return {
    ...desired, revision,
    provenance: desired.provenance.kind === 'user' ? desired.provenance : {
      ...desired.provenance, userEdited: true,
      baselineRevision: Math.min(desired.provenance.baselineRevision, revision),
    },
  };
}

function templateOrder<T>(values: readonly T[], template: readonly T[], key: (value: T) => string): T[] {
  const positions = new Map(values.map((value, index) => [key(value), template.length + index]));
  template.forEach((value, index) => positions.set(key(value), index));
  // Every sorted value was indexed, including unrelated current content outside the template.
  return [...values].sort((left, right) => positions.get(key(left))! - positions.get(key(right))!);
}

function materialize(
  current: MapLibrary, source: MapLibrary, target: MapLibrary,
  original: MapLibrary, identities: IdentityRemapping, unmapped: MapLibrary,
): MapLibrary {
  const linkKey = (link: MapLibrary['links'][number]) => historyNodeKey(link.sourceMapId, link.sourceNodeId);
  const touchedLinks = new Set<string>();
  const links = new Map(current.links.map((link) => [linkKey(link), link]));
  const sourceLinks = new Map(source.links.map((link) => [linkKey(link), link]));
  const targetLinks = new Map(target.links.map((link) => [linkKey(link), link]));
  for (const key of new Set([...sourceLinks.keys(), ...targetLinks.keys()])) {
    const before = sourceLinks.get(key);
    const after = targetLinks.get(key);
    if (equal(before, after)) continue;
    touchedLinks.add(key);
    if (after) links.set(key, after);
    else links.delete(key);
  }
  const collections = new Map(current.collections.map((item) => [item.id, item]));
  const sourceCollections = new Map(source.collections.map((item) => [item.id, item]));
  const targetCollections = new Map(target.collections.map((item) => [item.id, item]));
  for (const id of new Set([...sourceCollections.keys(), ...targetCollections.keys()])) {
    const before = sourceCollections.get(id);
    const after = targetCollections.get(id);
    if (equal(before, after)) continue;
    if (after) collections.set(id, after);
    else collections.delete(id);
  }
  const retiredMapIds = new Set(current.retiredMapIds);
  const documents: MapDocument[] = [];
  const currentDocuments = new Map(current.documents.map((document) => [document.map.id, document]));
  const sourceDocuments = new Map(source.documents.map((document) => [document.map.id, document]));
  const targetDocuments = new Map(target.documents.map((document) => [document.map.id, document]));
  const unmappedDocuments = new Map(unmapped.documents.map((document) => [document.map.id, document]));
  for (const id of new Set([...current.documents, ...target.documents].map((item) => item.map.id))) {
    const live = currentDocuments.get(id);
    const before = sourceDocuments.get(id);
    const after = targetDocuments.get(id);
    if (before && !after) {
      retiredMapIds.add(id);
      continue;
    }
    const desired = after ?? requireDocument(current, id);
    const nodes = new Map(live?.map.nodes.map((node) => [node.id, node]));
    const metadata = new Map(live?.nodeMetadata.map((item) => [item.nodeId, item]));
    const desiredNodes = new Map(desired.map.nodes.map((node) => [node.id, node]));
    const desiredMetadataById = new Map(desired.nodeMetadata.map((item) => [item.nodeId, item]));
    const beforeMetadataById = new Map(before?.nodeMetadata.map((item) => [item.nodeId, item]));
    const beforeContents = nodeContents(before);
    const desiredContents = nodeContents(desired);
    const liveContents = nodeContents(live);
    const unmappedContents = nodeContents(unmappedDocuments.get(id));
    const retired = new Set([...(live?.retiredNodeIds ?? []), ...(before?.retiredNodeIds ?? []), ...desired.retiredNodeIds]);
    if (!live) {
      const old = original.documents.find((item) => identities.maps.get(item.map.id) === id);
      for (const node of old?.map.nodes ?? []) retired.add(node.id);
    }
    const ids = new Set([...beforeContents.keys(), ...desiredContents.keys()]);
    for (const nodeId of ids) {
      const previous = metadata.get(nodeId);
      const desiredNode = desiredNodes.get(nodeId);
      const oldContent = beforeContents.get(nodeId);
      const newContent = desiredContents.get(nodeId);
      const changed = !equal(oldContent, newContent) ||
        touchedLinks.has(historyNodeKey(id, nodeId)) ||
        (live !== undefined && !equal(liveContents.get(nodeId), unmappedContents.get(nodeId)));
      if (!changed && live) continue;
      if (!desiredNode) {
        nodes.delete(nodeId);
        metadata.delete(nodeId);
        retired.add(nodeId);
        continue;
      }
      const desiredMetadata = equal(oldContent, newContent) && previous
        ? previous : desiredMetadataById.get(nodeId)!;
      const priorRevision = beforeMetadataById.get(nodeId)?.revision ?? 0;
      nodes.set(nodeId, { ...desiredNode });
      metadata.set(nodeId, protectedMetadata(desiredMetadata,
        nextRevision(Math.max(previous?.revision ?? 0, desiredMetadata.revision, priorRevision))));
    }
    const generationSequence = nextRevision(Math.max(
      live?.generationSequence ?? 0, before?.generationSequence ?? 0, desired.generationSequence,
    ));
    const revision = nextRevision(Math.max(live?.revision ?? 0, before?.revision ?? 0,
      desired.revision, generationSequence - 1,
      [...metadata.values()].reduce((maximum, item) => Math.max(maximum, item.revision - 1), 0)));
    documents.push({
      ...desired,
      map: { id, title: before?.map.title !== after?.map.title ? desired.map.title : live?.map.title ?? desired.map.title,
        nodes: templateOrder([...nodes.values()], desired.map.nodes, (node) => node.id) },
      nodeMetadata: templateOrder([...metadata.values()], desired.nodeMetadata, (item) => item.nodeId), retiredNodeIds: [...retired],
      revision, generationSequence, activeGeneration: null,
    });
  }
  const result = {
    documents: templateOrder(documents, target.documents, (document) => document.map.id),
    links: templateOrder([...links.values()], target.links, linkKey),
    collections: templateOrder([...collections.values()], target.collections, (collection) => collection.id),
    retiredMapIds: [...retiredMapIds],
  };
  assertMapLibrary(result);
  return result;
}

export function applyMapHistory(
  history: MapHistory, library: MapLibrary, direction: 'undo' | 'redo', newId: () => string, reservedIds: readonly string[] = [],
): { readonly library: MapLibrary; readonly history: MapHistory; readonly identities: IdentityRemapping } {
  guard(history, library);
  const stack = history[direction];
  const entry = stack.at(-1);
  if (!entry) throw new InvalidMindMapError(`There is no action to ${direction}.`);
  const source = direction === 'undo' ? entry.after : entry.before;
  const target = direction === 'undo' ? entry.before : entry.after;
  const identities = allocateIdentities(history, library, target, newId, reservedIds);
  const current = remapLibrary(library, identities);
  const result = materialize(current, remapLibrary(source, identities),
    remapLibrary(target, identities), target, identities, library);
  const barriers = new Map<string, MapDocument[]>();
  for (const document of [...current.documents, ...result.documents]) {
    barriers.set(document.map.id, [...(barriers.get(document.map.id) ?? []), document]);
  }
  const retainBarriers = (snapshot: MapLibrary): MapLibrary => ({
    ...snapshot,
    documents: snapshot.documents.map((document) => {
      const versions = barriers.get(document.map.id) ?? [];
      const liveNodeIds = new Set(document.map.nodes.map((node) => node.id));
      const revisions = new Map<string, number>();
      for (const version of versions) {
        for (const metadata of version.nodeMetadata) {
          revisions.set(metadata.nodeId, Math.max(revisions.get(metadata.nodeId) ?? 0, metadata.revision));
        }
      }
      return {
        ...document,
        retiredNodeIds: [...new Set([...document.retiredNodeIds, ...versions.flatMap((item) => item.retiredNodeIds)])]
          .filter((id) => !liveNodeIds.has(id)),
        revision: Math.max(document.revision, ...versions.map((item) => item.revision)),
        generationSequence: Math.max(document.generationSequence, ...versions.map((item) => item.generationSequence)),
        nodeMetadata: document.nodeMetadata.map((metadata) => ({
          ...metadata,
          revision: Math.max(metadata.revision, revisions.get(metadata.nodeId) ?? 0),
        })),
      };
    }),
  });
  const remapEntry = (item: HistoryEntry): HistoryEntry => ({
    label: item.label,
    before: retainBarriers(remapLibrary(item.before, identities)),
    after: retainBarriers(remapLibrary(item.after, identities)),
  });
  const remaining = stack.slice(0, -1).map(remapEntry);
  const moved = remapEntry(entry);
  return {
    library: result, identities,
    history: {
      ...history, expected: historyLibraryKey(result),
      undo: direction === 'undo' ? remaining : [...history.undo.map(remapEntry), moved],
      redo: direction === 'redo' ? remaining : [...history.redo.map(remapEntry), moved],
    },
  };
}
