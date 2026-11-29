import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { CSSProperties, ReactNode, PointerEventHandler, KeyboardEventHandler } from 'react';
import type { MapDocument, MapLink, NodeMetadata } from '@temivo/core';
import { BRANCH_COLORS, layoutNodes, visibleAnchor } from './canvas-layout';
import type { CanvasNode, Rectangle } from './canvas-layout';
import { boardKeyboardAction, canvasViewReducer, clientRectangleToCanvas, createCanvasView, MAX_SCALE, minimumScale, zoomLabel } from './canvas-viewport';
import { createCanvasPan } from './canvas-interaction';
import { boundedCamera, nodeMoveShortcut, offsetLayout, quickNodeShortcut } from './canvas-presentation';
import type { CanvasCamera, CanvasPresentation } from './canvas-presentation';
import type { Point } from './canvas-layout';
import { createNodeDrag } from './canvas-node-drag';

export interface NodeCanvasProps {
  document: MapDocument;
  links: readonly MapLink[];
  selectedNodeId: string | null;
  expandedNodeIds: readonly string[];
  onSelect: (nodeId: string) => void;
  onToggle: (nodeId: string) => void;
  onOpenWorld: (nodeId: string) => void;
  presentation?: CanvasPresentation;
  onCameraChange?: (camera: CanvasCamera) => void;
  onOffsetChange?: (nodeId: string, offset: Point) => void;
  onEdit?: (nodeId: string) => void;
  onQuickAdd?: (nodeId: string, relation: 'child' | 'sibling') => string | null;
  inlineEditor?: { nodeId: string; content: ReactNode } | null;
  disabled?: boolean;
}

export function NodeCanvas(props: NodeCanvasProps) {
  return <CanvasBoard key={props.document.map.id} {...props} />;
}

export function CanvasNodeCard({
  item, metadata, linked, selected, onSelect, onToggle, onOpenWorld, onFocusControl,
  onEdit, inlineContent, moveHandle,
}: {
  item: CanvasNode;
  metadata: NodeMetadata | undefined;
  linked: boolean;
  selected: boolean;
  onSelect: NodeCanvasProps['onSelect'];
  onToggle: NodeCanvasProps['onToggle'];
  onOpenWorld: NodeCanvasProps['onOpenWorld'];
  onFocusControl: (rectangle: Rectangle) => void;
  onEdit?: (nodeId: string) => void;
  inlineContent?: ReactNode;
  moveHandle?: ReactNode;
}) {
  const { node, depth, childCount, expanded, side, color, x, y, width, height } = item;
  const text = node.text || 'Untitled node';
  const style: CSSProperties & { '--branch-color': string } = {
    left: x, top: y, width, height, '--branch-color': BRANCH_COLORS[color] ?? BRANCH_COLORS[0],
  };
  return (
    <article data-canvas-node={node.id} style={style} onFocus={(event) => {
      if (event.target.matches(':focus-visible') || (inlineContent && event.target.tagName === 'TEXTAREA')) {
        onFocusControl(event.target.getBoundingClientRect());
      }
    }}
      className={`node-card node-${side} ${selected ? 'selected' : ''} ${inlineContent ? 'is-editing' : ''}`}>
      {inlineContent || <button type="button" className="node-content" aria-pressed={selected}
        onClick={() => onSelect(node.id)} onDoubleClick={() => onEdit?.(node.id)} title={text}>
        <span className="node-kind"><span className="node-color-dot" aria-hidden="true" />
          {depth === 0 ? 'CENTRAL TOPIC' : `LEVEL ${depth}`}
          {metadata?.provenance.kind === 'ai' ? (metadata.provenance.userEdited ? ' / AI + YOUR EDITS' : ' / AI') : ' / YOUR NODE'}
        </span>
        <strong>{text}</strong>
        {metadata?.description && <span className="node-description">{metadata.description}</span>}
      </button>}
      <div className="node-tools">
        {moveHandle}
        {linked && <button type="button" className="world-link" onClick={() => onOpenWorld(node.id)} aria-label={`Open world linked from ${text}`}>Open world <span aria-hidden="true">↗</span></button>}
        {childCount > 0 && <button type="button" className="branch-toggle" aria-expanded={expanded} onClick={() => onToggle(node.id)} aria-label={`${expanded ? 'Collapse' : 'Expand'} ${childCount} branches of ${text}`}><span aria-hidden="true">{expanded ? '−' : '+'}</span> {childCount}</button>}
      </div>
    </article>
  );
}

function CanvasBoard({
  document,
  links,
  selectedNodeId,
  expandedNodeIds,
  onSelect,
  onToggle,
  onOpenWorld,
  presentation, onCameraChange, onOffsetChange, onEdit, onQuickAdd, inlineEditor, disabled,
}: NodeCanvasProps) {
  const boardRef = useRef<HTMLDivElement>(null);
  const helpId = useId();
  const baseLayout = useMemo(() => layoutNodes(document, expandedNodeIds), [document, expandedNodeIds]);
  const [localOffsets, setLocalOffsets] = useState<ReadonlyMap<string, Point>>(() => new Map());
  const [preview, setPreview] = useState<{ nodeId: string; offset: Point } | null>(null);
  const offsets = presentation?.offsets ?? localOffsets;
  const layout = useMemo(() => offsetLayout(baseLayout, preview
    ? new Map(offsets).set(preview.nodeId, preview.offset) : offsets), [baseLayout, offsets, preview]);
  const anchorId = useMemo(() => visibleAnchor(document, layout, selectedNodeId), [document, layout, selectedNodeId]);
  const [view, dispatch] = useReducer(canvasViewReducer, { layout, anchorId }, ({ layout, anchorId }) => {
    const camera = presentation?.camera ? boundedCamera(presentation.camera) : null;
    const initial = createCanvasView(layout, anchorId, camera?.size);
    return camera ? { ...initial, viewport: camera.viewport, measured: true } : initial;
  });
  const pan = useMemo(() => createCanvasPan(dispatch), [dispatch]);
  const commitOffset = useCallback((nodeId: string, offset: Point) => {
    if (onOffsetChange) onOffsetChange(nodeId, offset);
    else setLocalOffsets((previous) => {
      const next = new Map(previous);
      if (offset.x === 0 && offset.y === 0) next.delete(nodeId);
      else next.set(nodeId, offset);
      return next;
    });
  }, [onOffsetChange]);
  const drag = useMemo(() => createNodeDrag(setPreview, commitOffset), [commitOffset]);
  const previousLayout = useRef(baseLayout);
  const previousAnchor = useRef(anchorId);
  const paintedLayout = useRef(layout);
  const metadata = new Map(document.nodeMetadata.map((item) => [item.nodeId, item]));
  const linkedNodes = new Set(links.filter((link) => link.sourceMapId === document.map.id).map((link) => link.sourceNodeId));

  useLayoutEffect(() => {
    dispatch({ type: 'sync', layout, anchorId, keepCamera: previousLayout.current === baseLayout && previousAnchor.current === anchorId });
    previousLayout.current = baseLayout;
    previousAnchor.current = anchorId;
  }, [layout, anchorId, baseLayout]);
  useLayoutEffect(() => {
    const changed = paintedLayout.current !== layout;
    paintedLayout.current = layout;
    const board = boardRef.current;
    const control = board?.ownerDocument.activeElement;
    if (changed && !preview && board && control instanceof HTMLElement && board.contains(control) &&
      control.closest('[data-canvas-node]') && control.matches(':focus-visible')) {
      dispatch({ type: 'focus-control', rectangle: clientRectangleToCanvas(
        control.getBoundingClientRect(), board.getBoundingClientRect(), view.viewport,
      ) });
    }
  }, [layout, view.viewport, preview]);
  useEffect(() => {
    if (view.measured && !view.gesture) onCameraChange?.({ viewport: view.viewport, size: view.size });
  }, [onCameraChange, view.viewport, view.size, view.measured, view.gesture]);
  useEffect(() => { drag.cancel(); }, [drag, baseLayout, selectedNodeId, view.viewport]);
  useEffect(() => () => drag.dispose(), [drag]);
  useLayoutEffect(() => {
    const board = boardRef.current;
    if (!board) return;
    const measure = () => {
      const { width, height } = board.getBoundingClientRect();
      if (width > 0 && height > 0) dispatch({ type: 'resize', size: { width, height } });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(board);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const board = boardRef.current;
    if (!board) return;
    const wheel = (event: WheelEvent) => {
      if (event.target && event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
      const rectangle = board.getBoundingClientRect();
      dispatch({ type: 'wheel', wheel: event, anchor: { x: event.clientX - rectangle.left, y: event.clientY - rectangle.top } });
    };
    board.addEventListener('wheel', wheel, { passive: false });
    return () => board.removeEventListener('wheel', wheel);
  }, []);
  useEffect(() => () => pan.dispose(), [pan]);
  useEffect(() => {
    if (!view.gesture) pan.release();
  }, [pan, view.gesture]);

  return (
    <section className="node-canvas" aria-label="Map nodes">
      <div ref={boardRef} tabIndex={0} role="region"
        aria-label={`Mind map canvas: ${document.map.title || 'Untitled map'}`} aria-describedby={helpId}
        className={`canvas-viewport ${view.gesture?.dragged ? 'is-panning' : ''}`}
        onKeyDown={(event) => {
          const relation = onQuickAdd && !disabled ? quickNodeShortcut({
            ...event, targetIsBoard: event.target === event.currentTarget, selectedNodeId,
          }) : null;
          if (relation && selectedNodeId) {
            event.preventDefault();
            const id = onQuickAdd?.(selectedNodeId, relation);
            if (id) onEdit?.(id);
            return;
          }
          const action = boardKeyboardAction({ ...event, targetIsBoard: event.target === event.currentTarget });
          if (action) {
            event.preventDefault();
            if (event.key === 'Escape') drag.cancel();
            dispatch(action);
          }
        }}
        onPointerDown={(event) => {
          const isControl = event.target instanceof Element && !!event.target.closest('button, a, input, textarea, select, summary, [data-canvas-node], [data-canvas-controls]');
          pan.start({
            pointerId: event.pointerId, pointerType: event.pointerType, button: event.button, isControl,
            point: { x: event.clientX, y: event.clientY }, target: event.currentTarget,
            preventDefault: () => event.preventDefault(),
          });
        }}
        onPointerMove={(event) => {
          pan.move(event.pointerId, { x: event.clientX, y: event.clientY });
        }}
        onPointerUp={(event) => {
          pan.end(event.pointerId, { x: event.clientX, y: event.clientY });
        }}
        onPointerCancel={(event) => pan.cancel(event.pointerId)}
        onLostPointerCapture={(event) => pan.lost(event.pointerId)}>
        <div className="canvas-caption" data-canvas-controls>
          <div><span className="eyebrow">YOUR THINKING SPACE</span><span className="canvas-node-count">{layout.nodes.length} of {document.map.nodes.length} nodes visible</span></div>
          <span className="canvas-local-label">Collapse to focus. Saved branches stay safe.</span>
        </div>
        {layout.nodes.length === 0 && <div className="canvas-empty"><span className="canvas-empty-symbol" aria-hidden="true">+</span><h2>A little space for a big idea.</h2><p>This world is a blank page. Add a root node to begin.</p></div>}
        <div className="canvas-scene" style={{ transform: `translate(${view.viewport.x}px, ${view.viewport.y}px) scale(${view.viewport.scale})` }}>
          {layout.edges.length > 0 && <svg className="canvas-edges" aria-hidden="true" focusable="false"
            style={{ left: layout.bounds.x, top: layout.bounds.y }} width={layout.bounds.width} height={layout.bounds.height}
            viewBox={`${layout.bounds.x} ${layout.bounds.y} ${layout.bounds.width} ${layout.bounds.height}`}>
            {layout.edges.map((edge) => <path key={edge.targetId} data-edge-from={edge.sourceId} data-edge-to={edge.targetId} d={edge.path}
              stroke={BRANCH_COLORS[edge.color]} fill="none" strokeWidth={2} vectorEffect="non-scaling-stroke" />)}
          </svg>}
          {layout.nodes.map((item) => <CanvasNodeCard key={item.node.id} item={item} metadata={metadata.get(item.node.id)}
            linked={linkedNodes.has(item.node.id)} selected={selectedNodeId === item.node.id}
            onSelect={onSelect} onToggle={onToggle} onOpenWorld={onOpenWorld}
            onEdit={onEdit}
            inlineContent={inlineEditor?.nodeId === item.node.id ? inlineEditor.content : null}
            moveHandle={selectedNodeId === item.node.id && !inlineEditor ? <NodeMoveHandle nodeId={item.node.id}
              onStart={(event) => drag.start({
                nodeId: item.node.id, pointerId: event.pointerId, pointerType: event.pointerType, button: event.button,
                point: { x: event.clientX, y: event.clientY }, offset: offsets.get(item.node.id) ?? { x: 0, y: 0 },
                scale: view.viewport.scale, target: event.currentTarget, preventDefault: () => event.preventDefault(),
              })}
              onMove={(event) => drag.move(event.pointerId, { x: event.clientX, y: event.clientY })}
              onEnd={(event) => drag.end(event.pointerId, { x: event.clientX, y: event.clientY })}
              onCancel={(event) => drag.cancel(event.pointerId)} onLost={(event) => drag.lost(event.pointerId)}
              onKey={(event) => {
                if (event.key === 'Escape') { event.preventDefault(); drag.cancel(); return; }
                const action = nodeMoveShortcut(event);
                if (!action) return;
                event.preventDefault();
                const previous = offsets.get(item.node.id) ?? { x: 0, y: 0 };
                const next = action === 'reset' ? { x: 0, y: 0 } : { x: previous.x + action.x, y: previous.y + action.y };
                commitOffset(item.node.id, next);
              }} /> : null}
            onFocusControl={(rectangle) => {
              if (drag.isActive()) return;
              const board = boardRef.current;
              if (board) dispatch({
                type: 'focus-control',
                rectangle: clientRectangleToCanvas(rectangle, board.getBoundingClientRect(), view.viewport),
              });
            }} />)}
        </div>
        <div className="canvas-toolbar" role="group" aria-label="Canvas view controls" data-canvas-controls>
          <button type="button" aria-label="Zoom out" title="Zoom out" disabled={view.viewport.scale <= minimumScale(layout, view.size)} onClick={() => dispatch({ type: 'zoom', factor: 1 / 1.2 })}>−</button>
          <output aria-label="Canvas zoom">{zoomLabel(view.viewport.scale)}</output>
          <button type="button" aria-label="Zoom in" title="Zoom in" disabled={view.viewport.scale >= MAX_SCALE} onClick={() => dispatch({ type: 'zoom', factor: 1.2 })}>+</button>
          <span className="toolbar-divider" aria-hidden="true" />
          <button type="button" onClick={() => dispatch({ type: 'fit' })}>Fit map</button>
          <button type="button" disabled={selectedNodeId === null || !layout.byId.has(selectedNodeId)} onClick={() => {
            if (selectedNodeId !== null) dispatch({ type: 'reveal', nodeId: selectedNodeId });
          }}>Focus selected</button>
        </div>
        <details className="canvas-help" data-canvas-controls>
          <summary aria-label="Canvas controls help">? <span>Controls</span></summary>
          <p id={helpId}>Drag the empty board with a mouse or pen to pan. Scroll to pan; Ctrl/Cmd + scroll to zoom at the pointer. When the board is focused: arrows pan, +/- zoom, F fits, Tab adds a child, Enter adds a sibling (Shift+Tab leaves the board). Double-click text or use Edit text. Drag the selected card's Move handle; on that handle, arrows move, Home resets, Esc cancels. Camera and positions last only this session; they are not saved or part of Undo. Touch pinch is not supported.</p>
        </details>
      </div>
    </section>
  );
}

function NodeMoveHandle({
  nodeId, onStart, onMove, onEnd, onCancel, onLost, onKey,
}: {
  nodeId: string;
  onStart: PointerEventHandler<HTMLButtonElement>; onMove: PointerEventHandler<HTMLButtonElement>;
  onEnd: PointerEventHandler<HTMLButtonElement>; onCancel: PointerEventHandler<HTMLButtonElement>;
  onLost: PointerEventHandler<HTMLButtonElement>; onKey: KeyboardEventHandler<HTMLButtonElement>;
}) {
  return <button type="button" className="node-move-handle" aria-label="Move selected node"
    title="Drag to move this card only; arrows move, Home resets, Esc cancels"
    data-move-node={nodeId} onPointerDown={onStart} onPointerMove={onMove} onPointerUp={onEnd}
    onPointerCancel={onCancel} onLostPointerCapture={onLost} onKeyDown={onKey}>Move</button>;
}
