import type { MapLibrary } from '@temivo/core';
import { connectionPath } from './canvas-layout';
import type { CanvasLayout, Point } from './canvas-layout';
import { MAX_SCALE, panViewport, viewSize } from './canvas-viewport';
import type { Viewport, ViewSize } from './canvas-viewport';

export interface CanvasCamera {
  readonly viewport: Viewport;
  readonly size: ViewSize;
}

export interface CanvasPresentation {
  readonly camera: CanvasCamera | null;
  readonly offsets: ReadonlyMap<string, Point>;
}

const MAX_OFFSET = 100_000;

export function boundedOffset(point: Point): Point {
  const bound = (value: number) => Math.max(-MAX_OFFSET, Math.min(MAX_OFFSET, Number.isFinite(value) ? value : 0));
  return { x: bound(point.x), y: bound(point.y) };
}

export function boundedCamera(camera: CanvasCamera): CanvasCamera {
  const size = viewSize(camera.size);
  return {
    size: { width: Math.min(100_000, size.width), height: Math.min(100_000, size.height) },
    viewport: {
      ...panViewport({ x: 0, y: 0, scale: 1 }, camera.viewport),
      scale: Math.max(0.000001, Math.min(MAX_SCALE, Number.isFinite(camera.viewport.scale) ? camera.viewport.scale : 1)),
    },
  };
}

export function pruneCanvasPresentations(
  presentations: ReadonlyMap<string, CanvasPresentation>, library: MapLibrary,
): ReadonlyMap<string, CanvasPresentation> {
  const result = new Map<string, CanvasPresentation>();
  for (const document of library.documents) {
    const previous = presentations.get(document.map.id);
    if (!previous) continue;
    const ids = new Set(document.map.nodes.map((node) => node.id));
    result.set(document.map.id, {
      ...previous, offsets: new Map([...previous.offsets].filter(([id]) => ids.has(id))),
    });
  }
  return result;
}

export function offsetLayout(layout: CanvasLayout, offsets: ReadonlyMap<string, Point>): CanvasLayout {
  if (!layout.nodes.length || !offsets.size) return layout;
  const nodes = layout.nodes.map((item) => {
    const offset = boundedOffset(offsets.get(item.node.id) ?? { x: 0, y: 0 });
    return { ...item, x: item.x + offset.x, y: item.y + offset.y };
  });
  const byId = new Map(nodes.map((item) => [item.node.id, item]));
  const edges = layout.edges.map((edge) => {
    const parent = byId.get(edge.sourceId)!;
    const child = byId.get(edge.targetId)!;
    return { ...edge, path: connectionPath(parent, child, child.x + child.width / 2 < parent.x + parent.width / 2 ? 'left' : 'right') };
  });
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const item of nodes) {
    left = Math.min(left, item.x);
    top = Math.min(top, item.y);
    right = Math.max(right, item.x + item.width);
    bottom = Math.max(bottom, item.y + item.height);
  }
  return {
    nodes, byId, edges, bounds: {
      x: left, y: top,
      width: right - left, height: bottom - top,
    },
  };
}

export function quickNodeShortcut(input: {
  key: string; targetIsBoard: boolean; selectedNodeId: string | null;
  ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; repeat: boolean;
}): 'child' | 'sibling' | null {
  if (!input.targetIsBoard || input.selectedNodeId === null || input.ctrlKey || input.metaKey || input.altKey || input.shiftKey || input.repeat) return null;
  return input.key === 'Tab' ? 'child' : input.key === 'Enter' ? 'sibling' : null;
}

export function nodeMoveShortcut(input: {
  key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean;
}): Point | 'reset' | null {
  if (input.ctrlKey || input.metaKey || input.altKey || input.shiftKey) return null;
  switch (input.key) {
    case 'ArrowLeft': return { x: -16, y: 0 };
    case 'ArrowRight': return { x: 16, y: 0 };
    case 'ArrowUp': return { x: 0, y: -16 };
    case 'ArrowDown': return { x: 0, y: 16 };
    case 'Home': return 'reset';
    default: return null;
  }
}
