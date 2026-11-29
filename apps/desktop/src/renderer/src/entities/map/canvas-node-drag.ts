import type { Point } from './canvas-layout';
import { boundedOffset } from './canvas-presentation';

interface DragTarget {
  focus(options: { preventScroll: boolean }): void;
  setPointerCapture(id: number): void;
  hasPointerCapture(id: number): boolean;
  releasePointerCapture(id: number): void;
}

export function createNodeDrag(
  preview: (value: { nodeId: string; offset: Point } | null) => void,
  commit: (nodeId: string, offset: Point) => void,
) {
  let gesture: {
    nodeId: string; pointerId: number; target: DragTarget; start: Point;
    offset: Point; scale: number; dragged: boolean;
  } | null = null;
  const release = () => {
    const current = gesture;
    gesture = null;
    if (current?.target.hasPointerCapture(current.pointerId)) current.target.releasePointerCapture(current.pointerId);
  };
  const cancel = () => { preview(null); release(); };
  const position = (point: Point) => {
    if (!gesture || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
    const delta = { x: point.x - gesture.start.x, y: point.y - gesture.start.y };
    gesture.dragged ||= Math.hypot(delta.x, delta.y) >= 4;
    return gesture.dragged ? boundedOffset({
      x: gesture.offset.x + delta.x / gesture.scale, y: gesture.offset.y + delta.y / gesture.scale,
    }) : null;
  };
  return {
    start(input: {
      nodeId: string; pointerId: number; pointerType: string; button: number; point: Point;
      offset: Point; scale: number; target: DragTarget; preventDefault(): void;
    }) {
      if (gesture || input.pointerType === 'touch' || input.button !== 0 ||
        !Number.isFinite(input.point.x) || !Number.isFinite(input.point.y) ||
        !Number.isFinite(input.scale) || input.scale <= 0) return;
      input.preventDefault();
      gesture = { ...input, start: input.point, offset: boundedOffset(input.offset), dragged: false };
      input.target.focus({ preventScroll: true });
      input.target.setPointerCapture(input.pointerId);
    },
    move(pointerId: number, point: Point) {
      if (gesture?.pointerId !== pointerId) return;
      const offset = position(point);
      if (offset) preview({ nodeId: gesture.nodeId, offset });
    },
    end(pointerId: number, point: Point) {
      if (gesture?.pointerId !== pointerId) return;
      const offset = position(point);
      const nodeId = gesture.nodeId;
      release();
      preview(null);
      if (offset) commit(nodeId, offset);
    },
    cancel(pointerId?: number) {
      if (gesture && (pointerId === undefined || gesture.pointerId === pointerId)) cancel();
    },
    lost(pointerId: number) {
      if (gesture?.pointerId !== pointerId) return;
      gesture = null;
      preview(null);
    },
    dispose: cancel,
    isActive: () => gesture !== null,
  };
}
