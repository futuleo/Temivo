import { assertMapId, InvalidMindMapError } from './mind-map';
import { assertMapLibrary, isRecord, nextRevision } from './map-library';
import type { MapLibrary } from './map-library';

export const BACKUP_LIMITS = {
  characters: 8_000_000, depth: 16, values: 1_000_000, string: 200_000,
  maps: 1_000, nodes: 20_000, collections: 2_000, identities: 100_000,
} as const;

export interface LibraryBackup {
  readonly format: 'temivo-library';
  readonly version: 1;
  readonly library: MapLibrary;
}

export class PortableDataError extends InvalidMindMapError {
  constructor() {
    super('Invalid, unsupported or oversized portable data. No content was imported or exported.');
    this.name = 'PortableDataError';
  }
}

function fail(): never { throw new PortableDataError(); }

function keys(value: unknown, expected: readonly string[]): asserts value is Record<string, unknown> {
  if (!isRecord(value) || Object.keys(value).length !== expected.length ||
    expected.some((key) => !Object.hasOwn(value, key))) fail();
}

// Bound work before domain validation, including hostile nested/extra-key DTOs.
function bound(value: unknown): void {
  const pending = [{ value, depth: 0 }];
  let count = 0;
  let characters = 0;
  while (pending.length) {
    const item = pending.pop()!;
    if (++count > BACKUP_LIMITS.values || item.depth > BACKUP_LIMITS.depth) fail();
    if (typeof item.value === 'string') {
      characters += item.value.length;
      if (item.value.length > BACKUP_LIMITS.string || characters > BACKUP_LIMITS.characters) fail();
    } else if (typeof item.value === 'object' && item.value !== null) {
      const values = Object.values(item.value);
      if (values.length + count + pending.length > BACKUP_LIMITS.values) fail();
      for (const child of values) pending.push({ value: child, depth: item.depth + 1 });
    }
  }
}

export function assertPortableLibrary(value: unknown): asserts value is MapLibrary {
  try {
    bound(value);
    keys(value, ['documents', 'links', 'collections', 'retiredMapIds']);
    assertMapLibrary(value);
    if (value.documents.length > BACKUP_LIMITS.maps || value.collections.length > BACKUP_LIMITS.collections ||
      value.documents.reduce((sum, document) => sum + document.map.nodes.length, 0) > BACKUP_LIMITS.nodes) fail();
    for (const document of value.documents) {
      keys(document, ['kind', 'map', 'revision', 'nodeMetadata', 'retiredNodeIds', 'generationSequence', 'activeGeneration']);
      keys(document.map, ['id', 'title', 'nodes']);
      for (const node of document.map.nodes) keys(node, ['id', 'parentId', 'text']);
      if (document.activeGeneration !== null) {
        keys(document.activeGeneration, ['mapId', 'anchorNodeId', 'sequence', 'documentRevision', 'mode', 'requestedDepth']);
      }
      for (const metadata of document.nodeMetadata) {
        keys(metadata, ['nodeId', 'revision', 'description', 'context', 'provenance']);
        keys(metadata.context, ['instructions', 'detail', 'depth']);
        if (metadata.provenance.kind === 'user') keys(metadata.provenance, ['kind']);
        else {
          keys(metadata.provenance, ['kind', 'anchorNodeId', 'baseline', 'baselineRevision', 'userEdited']);
          keys(metadata.provenance.baseline, ['parentId', 'text', 'description']);
        }
      }
    }
    for (const link of value.links) keys(link, ['sourceMapId', 'sourceNodeId', 'targetMapId']);
    for (const collection of value.collections) keys(collection, ['id', 'title', 'mapIds']);
  } catch { fail(); }
}

export function serializeLibraryBackup(library: MapLibrary): string {
  assertPortableLibrary(library);
  const backup: LibraryBackup = {
    format: 'temivo-library', version: 1,
    library: { ...library, documents: library.documents.map((document) => ({ ...document, activeGeneration: null })) },
  };
  const content = JSON.stringify(backup, null, 2);
  if (content.length > BACKUP_LIMITS.characters) fail();
  return content;
}

export function parseLibraryBackup(content: string): LibraryBackup {
  try {
    if (typeof content !== 'string' || !content.trim() || content.length > BACKUP_LIMITS.characters) fail();
    const containers: (Set<string> | null)[] = [];
    let quoted = false, escaped = false, start = 0;
    for (let index = 0; index < content.length; index += 1) {
      const character = content[index];
      if (quoted) {
        if (escaped) escaped = false;
        else if (character === '\\') escaped = true;
        else if (character === '"') {
          quoted = false;
          let next = index + 1;
          while (/\s/.test(content[next] ?? '') && next < content.length) next += 1;
          const object = containers.at(-1);
          if (content[next] === ':' && object) {
            const key: string = JSON.parse(content.slice(start, index + 1));
            if (object.has(key)) fail();
            object.add(key);
          }
        }
      } else if (character === '"') { quoted = true; start = index; }
      else if (character === '{' || character === '[') {
        containers.push(character === '{' ? new Set() : null);
        if (containers.length > BACKUP_LIMITS.depth) fail();
      } else if (character === '}' || character === ']') containers.pop();
    }
    const value: unknown = JSON.parse(content);
    keys(value, ['format', 'version', 'library']);
    if (value['format'] !== 'temivo-library' || value['version'] !== 1) fail();
    assertPortableLibrary(value['library']);
    if (value['library'].documents.some((document) => document.activeGeneration !== null)) fail();
    return { format: 'temivo-library', version: 1, library: value['library'] };
  } catch { fail(); }
}

export function libraryIdentities(library: MapLibrary): readonly string[] {
  const ids = new Set(library.retiredMapIds);
  for (const document of library.documents) {
    ids.add(document.map.id);
    for (const node of document.map.nodes) ids.add(node.id);
    for (const id of document.retiredNodeIds) ids.add(id);
    for (const metadata of document.nodeMetadata) {
      if (metadata.provenance.kind === 'ai') {
        ids.add(metadata.provenance.anchorNodeId);
        if (metadata.provenance.baseline.parentId !== null) ids.add(metadata.provenance.baseline.parentId);
      }
    }
  }
  for (const collection of library.collections) ids.add(collection.id);
  return [...ids];
}

export function importLibraryCopy(
  current: MapLibrary, backup: LibraryBackup, newId: () => string, reservedIds: readonly string[] = [],
): MapLibrary {
  assertMapLibrary(current);
  // Revalidate public API inputs, not just files previously parsed by a caller.
  bound(backup);
  const source = parseLibraryBackup(JSON.stringify(backup)).library;
  const used = new Set([...libraryIdentities(current), ...libraryIdentities(source), ...reservedIds]);
  const fresh = () => {
    const id = newId();
    assertMapId(id);
    if (id.length > 512 || used.has(id) || used.size >= BACKUP_LIMITS.identities) fail();
    used.add(id);
    return id;
  };
  const maps = new Map<string, string>();
  const nodesByMap = new Map<string, Map<string, string>>();
  for (const id of [...source.documents.map((document) => document.map.id), ...source.retiredMapIds]) maps.set(id, fresh());
  const documents = source.documents.map((document) => {
    const nodes = new Map<string, string>();
    nodesByMap.set(document.map.id, nodes);
    const nodeId = (id: string) => {
      const existing = nodes.get(id);
      if (existing !== undefined) return existing;
      const allocated = fresh();
      nodes.set(id, allocated);
      return allocated;
    };
    for (const node of document.map.nodes) nodeId(node.id);
    for (const id of document.retiredNodeIds) nodeId(id);
    return {
      ...document,
      map: { ...document.map, id: maps.get(document.map.id)!, nodes: document.map.nodes.map((node) => ({
        ...node, id: nodeId(node.id), parentId: node.parentId === null ? null : nodeId(node.parentId),
      })) },
      revision: nextRevision(document.revision),
      generationSequence: nextRevision(document.generationSequence),
      activeGeneration: null,
      retiredNodeIds: document.retiredNodeIds.map(nodeId),
      nodeMetadata: document.nodeMetadata.map((metadata) => ({
        ...metadata, nodeId: nodeId(metadata.nodeId), revision: nextRevision(metadata.revision),
        provenance: metadata.provenance.kind === 'user' ? metadata.provenance : {
          ...metadata.provenance, userEdited: true, anchorNodeId: nodeId(metadata.provenance.anchorNodeId),
          baseline: { ...metadata.provenance.baseline, parentId: metadata.provenance.baseline.parentId === null
            ? null : nodeId(metadata.provenance.baseline.parentId) },
        },
      })),
    };
  });
  const result: MapLibrary = {
    documents: [...current.documents, ...documents],
    retiredMapIds: [...current.retiredMapIds, ...source.retiredMapIds.map((id) => maps.get(id)!)],
    links: [...current.links, ...source.links.map((link) => ({
      sourceMapId: maps.get(link.sourceMapId)!,
      sourceNodeId: nodesByMap.get(link.sourceMapId)!.get(link.sourceNodeId)!,
      targetMapId: maps.get(link.targetMapId)!,
    }))],
    collections: [...current.collections, ...source.collections.map((collection) => ({
      ...collection, id: fresh(), mapIds: collection.mapIds.map((id) => maps.get(id)!),
    }))],
  };
  assertPortableLibrary(result);
  return result;
}
