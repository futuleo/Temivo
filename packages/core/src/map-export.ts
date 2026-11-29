import { assertPortableLibrary, PortableDataError } from './library-backup';
import type { MapDocument, MapLibrary } from './map-library';

export const MAP_EXPORT_LIMITS = { nodes: 512, dimension: 8192, pixels: 16_000_000, characters: 1_000_000 } as const;
export interface SvgMapExport { readonly content: string; readonly width: number; readonly height: number }

function safeText(value: string): string {
  if (Array.from(value).some((character) => character.charCodeAt(0) < 32 && ![9, 10, 13].includes(character.charCodeAt(0))) ||
    /[\ud800-\udfff\ufffe\uffff]/u.test(value)) {
    throw new PortableDataError();
  }
  return value;
}
function xml(value: string): string {
  return safeText(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
  })[character]!);
}
function markdown(value: string): string {
  return safeText(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/([\\`*_{}[\]()#+.!|~-])/g, '\\$1');
}
function bounded(content: string): string {
  if (content.length > MAP_EXPORT_LIMITS.characters) throw new PortableDataError();
  return content;
}
function documentFor(library: MapLibrary, mapId: string): MapDocument {
  assertPortableLibrary(library);
  const document = library.documents.find((item) => item.map.id === mapId);
  if (!document || document.map.nodes.length > MAP_EXPORT_LIMITS.nodes) throw new PortableDataError();
  return document;
}

function fields(library: MapLibrary, document: MapDocument, nodeId: string): string[] {
  const node = document.map.nodes.find((item) => item.id === nodeId)!;
  const metadata = document.nodeMetadata.find((item) => item.nodeId === nodeId)!;
  const link = library.links.find((item) => item.sourceMapId === document.map.id && item.sourceNodeId === nodeId);
  const provenance = metadata.provenance;
  return [
    `Text: ${node.text}`, `Description: ${metadata.description}`,
    `Context: ${metadata.context.instructions}`, `Detail: ${metadata.context.detail}; depth: ${metadata.context.depth}`,
    `Node ID: ${node.id}`, `Parent ID: ${node.parentId ?? '(root)'}`, `Revision: ${metadata.revision}`,
    `Provenance: ${provenance.kind}`,
    ...(provenance.kind === 'ai' ? [
      `AI anchor: ${provenance.anchorNodeId}`, `Baseline text: ${provenance.baseline.text}`,
      `Baseline description: ${provenance.baseline.description}`, `Baseline parent: ${provenance.baseline.parentId ?? '(root)'}`,
      `Baseline revision: ${provenance.baselineRevision}; user edited: ${provenance.userEdited}`,
    ] : []),
    ...(link ? [`Linked map: ${library.documents.find((item) => item.map.id === link.targetMapId)!.map.title}`,
      `Linked map ID: ${link.targetMapId}`] : []),
  ];
}

function ordered(document: MapDocument): { id: string; depth: number }[] {
  const children = new Map<string | null, string[]>();
  for (const node of document.map.nodes) {
    const group = children.get(node.parentId) ?? [];
    group.push(node.id);
    children.set(node.parentId, group);
  }
  const stack = (children.get(null) ?? []).map((id) => ({ id, depth: 0 })).reverse();
  const result: { id: string; depth: number }[] = [];
  while (stack.length) {
    const node = stack.pop()!;
    result.push(node);
    for (const id of [...(children.get(node.id) ?? [])].reverse()) stack.push({ id, depth: node.depth + 1 });
  }
  return result;
}

function heading(document: MapDocument): string[] {
  return [
    `Map: ${document.map.title}`, `Map ID: ${document.map.id}`,
    `Document revision: ${document.revision}; generation sequence: ${document.generationSequence}`,
    `Retired node IDs: ${JSON.stringify(document.retiredNodeIds)}`,
    'Saved fields only. Automatic layout; camera, offsets, folds and unapplied drafts are not exported.',
  ];
}

export function exportMapMarkdown(library: MapLibrary, mapId: string): string {
  const document = documentFor(library, mapId);
  const lines = heading(document).map(markdown);
  for (const node of ordered(document)) {
    lines.push('', `## Node (hierarchy level ${node.depth + 1})`, ...fields(library, document, node.id).map(markdown));
  }
  return bounded(lines.join('\n\n') + '\n');
}

function wrap(values: readonly string[]): string[] {
  const lines: string[] = [];
  for (const value of values) {
    for (const line of safeText(value).split(/\r\n|\r|\n/)) {
      const characters = Array.from(line);
      if (!characters.length) lines.push('');
      for (let offset = 0; offset < characters.length; offset += 64) lines.push(characters.slice(offset, offset + 64).join(''));
    }
  }
  return lines;
}

export function assertExportDimensions(width: number, height: number): void {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
    width > MAP_EXPORT_LIMITS.dimension || height > MAP_EXPORT_LIMITS.dimension ||
    width * height > MAP_EXPORT_LIMITS.pixels) throw new PortableDataError();
}

export function exportMapSvg(library: MapLibrary, mapId: string): SvgMapExport {
  const document = documentFor(library, mapId);
  const title = wrap(heading(document));
  const nodes = ordered(document).map((node) => ({ ...node, lines: wrap(fields(library, document, node.id)) }));
  let top = title.length * 18 + 48;
  const positioned = nodes.map((node) => {
    const box = { ...node, x: 32 + node.depth * 80, y: top, height: node.lines.length * 18 + 32 };
    top += box.height + 28;
    return box;
  });
  const width = Math.max(660, ...positioned.map((node) => node.x + 628));
  const height = top + 24;
  assertExportDimensions(width, height);
  const byId = new Map(positioned.map((node) => [node.id, node]));
  const text = (lines: readonly string[], x: number, y: number) => lines.map((line, index) =>
    `<text x="${x}" y="${y + index * 18}"${line ? ` textLength="${Array.from(line).length * 8}" lengthAdjust="spacingAndGlyphs"` : ''} xml:space="preserve">${xml(line)}</text>`).join('');
  const edges = positioned.map((node) => {
    const parentId = document.map.nodes.find((item) => item.id === node.id)!.parentId;
    const parent = parentId === null ? undefined : byId.get(parentId);
    return parent ? `<path d="M ${parent.x + 8} ${parent.y + parent.height} C ${parent.x + 8} ${node.y}, ${node.x - 16} ${node.y}, ${node.x} ${node.y + 16}" fill="none" stroke="#488572" stroke-width="2"/>` : '';
  }).join('');
  const content = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="#ffffff"/><g font-family="monospace" font-size="14" fill="#152b24">${text(title, 32, 32)}${edges}${positioned.map((node) =>
    `<rect x="${node.x}" y="${node.y}" width="600" height="${node.height}" rx="8" fill="#f4f8f6" stroke="#488572"/>${text(node.lines, node.x + 12, node.y + 24)}`).join('')}</g></svg>`;
  return { content: bounded(content), width, height };
}
