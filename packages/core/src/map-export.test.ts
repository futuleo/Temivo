import { describe, expect, it } from 'vitest';
import { addNode, createMapLibrary, createTopicMap, editNode, linkMaps } from './map-library';
import { exportMapMarkdown, exportMapSvg, assertExportDimensions, MAP_EXPORT_LIMITS } from './map-export';
import type { MapLibrary } from './map-library';
import { PortableDataError } from './library-backup';

function fixture(): MapLibrary {
  let library = createMapLibrary([createTopicMap('one', '__proto__', '<script>alert("x")</script> & 😀'),
    createTopicMap('two', 'root', 'Linked [target](https://malicious.invalid)')]);
  library = addNode(library, 'one', { id: 'child', parentId: '__proto__', text: '<img src=x onerror=alert(1)>\nFull saved line' });
  library = editNode(library, 'one', 'child', {
    description: 'Not a clipped snippet: ' + 'complete '.repeat(40),
    context: { instructions: '**instructions**\n<script>\rmore\r\nlines', detail: 'detailed', depth: 42 },
  });
  library = { ...library, documents: library.documents.map((document) => document.map.id !== 'one' ? document : ({
    ...document, retiredNodeIds: ['old'],
    nodeMetadata: document.nodeMetadata.map((metadata) => metadata.nodeId !== 'child' ? metadata : ({
      ...metadata, provenance: { kind: 'ai', anchorNodeId: '__proto__', baselineRevision: 0, userEdited: true,
        baseline: { parentId: null, text: 'Baseline full text', description: 'Baseline full description' } },
    })),
  })) };
  return linkMaps(library, { sourceMapId: 'one', sourceNodeId: 'child', targetMapId: 'two' });
}

describe('saved map exports', () => {
  it('exports full text, metadata, hierarchy and references without executable XML/Markdown or domain mutation', () => {
    const library = fixture();
    const before = JSON.stringify(library);
    const svg = exportMapSvg(library, 'one');
    expect(svg.content).toContain('&lt;script&gt;');
    expect(svg.content).toContain('&amp;');
    expect(svg.content).toContain('&quot;');
    expect(svg.content).toContain('😀');
    expect(svg.content).toContain('Baseline full description');
    expect(svg.content).toContain('AI anchor: __proto__');
    expect(svg.content).toContain('depth: 42');
    expect(svg.content).toContain('Linked map ID: two');
    expect(svg.content).toContain(' C ');
    expect(svg.content).not.toMatch(/<script|<image|<foreignObject|href=|url\(|@import|<style/);
    expect(svg.content).toContain(`width="${svg.width}" height="${svg.height}"`);
    expect(svg.width * svg.height).toBeLessThanOrEqual(MAP_EXPORT_LIMITS.pixels);
    const markdown = exportMapMarkdown(library, 'one');
    expect(markdown).toContain('hierarchy level 2');
    expect(markdown).toContain('&lt;img src=x onerror=alert\\(1\\)&gt;');
    expect(markdown).toContain('\\*\\*instructions\\*\\*');
    expect(markdown).toContain('\\[target\\]\\(https://malicious');
    expect(markdown).toContain('complete '.repeat(40));
    expect(markdown).toContain('Baseline full text');
    expect(markdown).toContain('Retired node IDs:');
    expect(markdown).toContain('Document revision:');
    expect(JSON.stringify(library)).toBe(before);
  });
  it('exports forests, empty maps, blank lines, long lines, AI nonnull parents and all escaped punctuation', () => {
    let library = createMapLibrary([createTopicMap('one', 'root', "All 'apostrophes' & < > \"")]);
    library = addNode(library, 'one', { id: 'second', parentId: null, text: '' });
    library = editNode(library, 'one', 'second', { description: 'x'.repeat(130) + '\n\n' });
    library = { ...library, documents: library.documents.map((document) => ({ ...document,
      nodeMetadata: document.nodeMetadata.map((metadata) => ({ ...metadata, provenance: {
        kind: 'ai', anchorNodeId: 'root', baselineRevision: 0, userEdited: false,
        baseline: { parentId: 'root', text: '\\`*_{}[]()#+.!|~-', description: '' },
      } })),
    })) };
    expect(exportMapSvg(library, 'one').content).toContain('&apos;');
    expect(exportMapMarkdown(library, 'one')).toContain('Baseline parent: root');
    expect(exportMapSvg(createMapLibrary([{ kind: 'map-document', map: { id: 'empty', title: '', nodes: [] },
      revision: 0, generationSequence: 0, nodeMetadata: [], retiredNodeIds: [], activeGeneration: null }]), 'empty').width).toBe(660);
  });
  it.each(['\u0000', '\u000b', '\ud800', '\uffff'])('fails invalid XML text %s instead of truncating', (text) => {
    const library = createMapLibrary([createTopicMap('one', 'root', text)]);
    expect(() => exportMapSvg(library, 'one')).toThrow(PortableDataError);
    expect(() => exportMapMarkdown(library, 'one')).toThrow(PortableDataError);
  });
  it.each([[0, 1], [1, -1], [8193, 1], [1, 8193], [5000, 5000], [1.5, 1], [Infinity, 1]])(
    'rejects invalid/oversized pixel bounds %s x %s', (width, height) => {
      expect(() => assertExportDimensions(width, height)).toThrow();
    });
  it('rejects missing, excessive, deep and long maps explicitly without recursive traversal or clipped success', () => {
    expect(() => exportMapSvg(fixture(), 'missing')).toThrow();
    const nodes = Array.from({ length: 513 }, (_, index) => ({ id: `node-${index}`, parentId: index ? `node-${index - 1}` : null, text: '' }));
    const library: MapLibrary = { documents: [{ kind: 'map-document', map: { id: 'deep', title: '', nodes },
      revision: 0, generationSequence: 0, retiredNodeIds: [], activeGeneration: null,
      nodeMetadata: nodes.map((node) => ({ nodeId: node.id, revision: 0, description: '',
        context: { instructions: '', detail: 'brief', depth: 1 }, provenance: { kind: 'user' } })) }],
    links: [], collections: [], retiredMapIds: [] };
    expect(() => exportMapSvg(library, 'deep')).toThrow();
    expect(() => exportMapMarkdown(library, 'deep')).toThrow();
    const legal = { ...library, documents: library.documents.map((document) => ({
      ...document, map: { ...document.map, nodes: nodes.slice(0, 120) }, nodeMetadata: document.nodeMetadata.slice(0, 120),
    })) };
    expect(exportMapMarkdown(legal, 'deep')).toContain('hierarchy level 120');
    expect(() => exportMapSvg(legal, 'deep')).toThrow();
    const huge = createMapLibrary(Array.from({ length: 1 }, () => createTopicMap('huge', 'root', 'x'.repeat(200_000))));
    expect(() => exportMapSvg(huge, 'huge')).toThrow();
    const wideText = createMapLibrary([createTopicMap('big', 'root', '<'.repeat(200_000))]);
    expect(() => exportMapMarkdown(wideText, 'big')).toThrow();
  });
});
