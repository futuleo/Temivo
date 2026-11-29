import { describe, expect, it } from 'vitest';
import { createMapDocument, createMapLibrary } from '@temivo/core';
import { layoutNodes } from './canvas-layout';
import { boundedCamera, boundedOffset, nodeMoveShortcut, offsetLayout, pruneCanvasPresentations, quickNodeShortcut } from './canvas-presentation';
import { canvasViewReducer, createCanvasView, fitViewport } from './canvas-viewport';

const document = createMapDocument({ id: 'map', title: 'Map', nodes: [
  { id: 'root', parentId: null, text: 'Root' }, { id: 'child', parentId: 'root', text: 'Child' },
] });

describe('session-only canvas presentation and keyboard routing', () => {
  it('bounds camera and offsets and rejects nonfinite values', () => {
    expect(boundedOffset({ x: Infinity, y: NaN })).toEqual({ x: 0, y: 0 });
    expect(boundedOffset({ x: -1e10, y: 1e10 })).toEqual({ x: -100000, y: 100000 });
    expect(boundedOffset({ x: 16, y: -32 })).toEqual({ x: 16, y: -32 });
    expect(boundedCamera({ viewport: { x: NaN, y: Infinity, scale: NaN }, size: { width: Infinity, height: -1 } }))
      .toEqual({ viewport: { x: 0, y: 0, scale: 1 }, size: { width: 1, height: 1 } });
    for (const scale of [-2, 20, 0.4]) {
      const camera = boundedCamera({ viewport: { x: 1e20, y: -1e20, scale }, size: { width: 500, height: 600 } });
      expect(camera.viewport.scale).toBeGreaterThan(0);
      expect(camera.viewport.scale).toBeLessThanOrEqual(2);
      expect(Math.abs(camera.viewport.x)).toBeLessThan(Number.MAX_SAFE_INTEGER);
    }
    expect(boundedCamera({ viewport: { x: 0, y: 0, scale: 1 }, size: { width: 1e20, height: 1e20 } }).size)
      .toEqual({ width: 100000, height: 100000 });
  });

  it('moves only the card, redraws both edge ends, and fits actual shifted geometry', () => {
    const base = layoutNodes(document, ['root']);
    expect(offsetLayout(base, new Map())).toBe(base);
    const empty = layoutNodes(createMapDocument({ id: 'empty', title: '', nodes: [] }), []);
    expect(offsetLayout(empty, new Map([['root', { x: 4, y: 4 }]]))).toBe(empty);
    const moved = offsetLayout(base, new Map([['root', { x: 200, y: 100 }], ['child', { x: -800, y: 400 }]]));
    expect(moved.byId.get('root')!.x).toBe(base.byId.get('root')!.x + 200);
    expect(moved.edges[0]!.path).not.toBe(base.edges[0]!.path);
    expect(moved.edges[0]!.path).toContain(`M ${moved.byId.get('root')!.x} `);
    const right = offsetLayout(base, new Map([['root', { x: -200, y: 0 }]]));
    expect(right.edges[0]!.path).toContain(`M ${right.byId.get('root')!.x + right.byId.get('root')!.width} `);
    expect(right.byId.get('child')!.x).toBe(base.byId.get('child')!.x);
    expect(document.map.nodes[1]?.parentId).toBe('root');
    const size = { width: 350, height: 450 };
    const fit = fitViewport(moved.bounds, size);
    for (const node of moved.nodes) {
      expect(node.x * fit.scale + fit.x).toBeGreaterThanOrEqual(39.99);
      expect((node.x + node.width) * fit.scale + fit.x).toBeLessThanOrEqual(310.01);
      expect(node.y * fit.scale + fit.y).toBeGreaterThanOrEqual(39.99);
      expect((node.y + node.height) * fit.scale + fit.y).toBeLessThanOrEqual(410.01);
    }
    const initial = createCanvasView(base, 'root', size);
    const sync = canvasViewReducer(initial, { type: 'sync', layout: moved, anchorId: 'root', keepCamera: true });
    expect(sync.viewport).toBe(initial.viewport);
    expect(canvasViewReducer(sync, { type: 'fit' }).viewport).toEqual(fit);
    const restored = { ...createCanvasView(moved, 'root', size), viewport: fit, measured: true };
    expect(canvasViewReducer(restored, { type: 'resize', size: { width: 450, height: 450 } }).viewport.x).toBeCloseTo(fit.x + 50);
  });

  it('prunes deleted map/node IDs, keeps collapsed nodes and never transfers offsets to reused/fresh IDs', () => {
    const camera = { viewport: { x: 12, y: 34, scale: 1 }, size: { width: 500, height: 500 } };
    const previous = new Map([
      ['map', { camera, offsets: new Map([['child', { x: 25, y: 25 }], ['gone', { x: 90, y: 90 }]]) }],
      ['deleted', { camera, offsets: new Map([['root', { x: 300, y: 300 }]]) }],
    ]);
    const next = pruneCanvasPresentations(previous, createMapLibrary([document, createMapDocument({ ...document.map, id: 'fresh' })]));
    expect(next.size).toBe(1);
    expect(next.get('map')!.camera).toBe(camera);
    expect([...next.get('map')!.offsets.keys()]).toEqual(['child']);
    expect(previous.get('map')!.offsets.size).toBe(2);
  });

  it('keeps overlapping-card connection control points inside the actual node bounds for fit', () => {
    const base = layoutNodes(document, ['root']);
    const parent = base.byId.get('root')!, child = base.byId.get('child')!;
    const moved = offsetLayout(base, new Map([['child', { x: parent.x + 30 - child.x, y: 300 }]]));
    const numbers = moved.edges[0]!.path.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
    for (const index of [0, 2, 4, 6]) {
      expect(numbers[index]).toBeGreaterThanOrEqual(moved.bounds.x);
      expect(numbers[index]).toBeLessThanOrEqual(moved.bounds.x + moved.bounds.width);
    }
    for (const index of [1, 3, 5, 7]) {
      expect(numbers[index]).toBeGreaterThanOrEqual(moved.bounds.y);
      expect(numbers[index]).toBeLessThanOrEqual(moved.bounds.y + moved.bounds.height);
    }
  });

  it('routes quick additions only from an unmodified focused board and leaves native navigation reachable', () => {
    const input = { key: 'Tab', targetIsBoard: true, selectedNodeId: 'root', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false };
    expect(quickNodeShortcut(input)).toBe('child');
    expect(quickNodeShortcut({ ...input, key: 'Enter' })).toBe('sibling');
    expect(quickNodeShortcut({ ...input, key: 'x' })).toBeNull();
    expect(quickNodeShortcut({ ...input, selectedNodeId: null })).toBeNull();
    for (const blocked of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey', 'repeat'] as const) expect(quickNodeShortcut({ ...input, [blocked]: true })).toBeNull();
    expect(quickNodeShortcut({ ...input, targetIsBoard: false })).toBeNull();
  });

  it('offers keyboard card movement and reset without intercepting modifier shortcuts', () => {
    const input = { key: 'Home', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
    expect(nodeMoveShortcut(input)).toBe('reset');
    for (const [key, delta] of [
      ['ArrowLeft', { x: -16, y: 0 }], ['ArrowRight', { x: 16, y: 0 }],
      ['ArrowUp', { x: 0, y: -16 }], ['ArrowDown', { x: 0, y: 16 }],
    ] as const) expect(nodeMoveShortcut({ ...input, key })).toEqual(delta);
    expect(nodeMoveShortcut({ ...input, key: 'x' })).toBeNull();
    for (const modifier of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey'] as const) expect(nodeMoveShortcut({ ...input, [modifier]: true })).toBeNull();
  });
});
