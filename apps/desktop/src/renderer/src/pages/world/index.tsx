import { useId, useRef, useState } from 'react';
import type { MapDocument, MapLibrary, NavigationPath } from '@temivo/core';
import { isDraftDirty, NodeCanvas } from '../../entities/map';
import type { NodeCanvasProps } from '../../entities/map';
import { NodeEditor, NodeInlineEditor } from '../../features/node-editor';
import type { NodeEditorProps } from '../../features/node-editor';
import { WorldLink } from '../../features/world-link';
import type { WorldLinkProps } from '../../features/world-link';
import { GenerationReview } from '../../features/generation-review';
import type { GenerationReviewProps } from '../../features/generation-review';
import { EmptyState } from '../../shared/ui';

export interface WorldPageProps {
  library: MapLibrary;
  document: MapDocument;
  path: NavigationPath;
  selectedNodeId: string | null;
  expandedNodeIds: readonly string[];
  nodeEditor: NodeEditorProps | null;
  worldLink: WorldLinkProps | null;
  review: GenerationReviewProps | null;
  disabled: boolean;
  onSelect: (nodeId: string) => void;
  onToggle: (nodeId: string) => void;
  onOpenWorld: (nodeId: string) => void;
  onBreadcrumb: (index: number) => void;
  onBack: () => void;
  onLibrary: () => void;
  onAddRoot: () => void;
  onRename: () => void;
  onCollections: () => void;
  canvas?: Pick<NodeCanvasProps, 'presentation' | 'onCameraChange' | 'onOffsetChange' | 'onQuickAdd'>;
}

export function WorldPage({
  library, document, path, selectedNodeId, expandedNodeIds, nodeEditor, worldLink, review, disabled,
  onSelect, onToggle, onOpenWorld, onBreadcrumb, onBack, onLibrary, onAddRoot, onRename, onCollections, canvas,
}: WorldPageProps) {
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inlineNodeId, setInlineNodeId] = useState<string | null>(null);
  const inspectorId = useId();
  const detailsButton = useRef<HTMLButtonElement>(null);
  const draftDirty = !!nodeEditor && isDraftDirty(nodeEditor.draft);
  return (
    <div className="world-page">
      <header className="world-header">
        <nav className="breadcrumbs" aria-label="Visited worlds">
          <button type="button" onClick={onLibrary}>All maps</button>
          {path.steps.map((step, index) => <span key={index}><span className="breadcrumb-divider" aria-hidden="true">/</span><button type="button" aria-current={index === path.steps.length - 1 ? 'page' : undefined} onClick={() => onBreadcrumb(index)}>{library.documents.find((item) => item.map.id === step.mapId)?.map.title || 'Untitled map'}</button></span>)}
        </nav>
        <div className="section-heading world-title"><div><p className="eyebrow">WORLD LEVEL {path.steps.length - 1}</p><h1>{document.map.title || 'Untitled map'}</h1></div><div className="actions"><button type="button" disabled={path.steps.length < 2} onClick={onBack}>← Back a world</button><button type="button" disabled={disabled} onClick={onRename}>Rename…</button><button type="button" disabled={disabled} onClick={onCollections}>Collections…</button><button type="button" className="primary" disabled={disabled} onClick={onAddRoot}>+ Root node</button></div></div>
        <div className="world-detail-bar">
          <p>{nodeEditor ? <><span className="eyebrow">SELECTED</span><strong>{nodeEditor.node.text || 'Untitled node'}</strong>{(draftDirty || nodeEditor.draftStale) && <span className="badge">{nodeEditor.draftStale ? 'Review draft' : 'Unapplied draft'}</span>}</> : 'Select a thought to explore its details.'}</p>
          <div className="actions">
            {nodeEditor && <>
              <button type="button" onClick={() => setInlineNodeId(nodeEditor.node.id)}>Edit text</button>
              {canvas?.onQuickAdd && (['child', 'sibling'] as const).map((relation) => <button type="button" key={relation} disabled={disabled}
                onClick={() => {
                  const id = canvas.onQuickAdd?.(nodeEditor.node.id, relation);
                  if (id) setInlineNodeId(id);
                }}>+ {relation === 'child' ? 'Child' : 'Sibling'}</button>)}
            </>}
          <button ref={detailsButton} type="button" className={inspectorOpen ? 'details-toggle active' : 'details-toggle'}
            aria-controls={inspectorId} aria-expanded={inspectorOpen} onClick={() => setInspectorOpen(!inspectorOpen)}>
            {inspectorOpen ? 'Hide details' : 'Node details'} <span aria-hidden="true">{inspectorOpen ? '−' : '+'}</span>
          </button></div>
        </div>
      </header>
      <div className={`world-layout ${inspectorOpen ? 'inspector-open' : ''}`}>
        <div className="world-workspace">
          <NodeCanvas {...canvas} document={document} links={library.links} selectedNodeId={selectedNodeId} expandedNodeIds={expandedNodeIds}
            disabled={disabled} onSelect={onSelect} onToggle={onToggle} onOpenWorld={onOpenWorld}
            onEdit={(id) => { onSelect(id); setInlineNodeId(id); }}
            inlineEditor={nodeEditor && inlineNodeId === nodeEditor.node.id ? {
              nodeId: inlineNodeId,
              content: <NodeInlineEditor key={inlineNodeId} {...nodeEditor} onClose={() => {
                setInlineNodeId(null);
                detailsButton.current?.focus({ preventScroll: true });
              }} />,
            } : null} />
        </div>
        <aside id={inspectorId} className="inspector" aria-label="Selected node inspector" hidden={!inspectorOpen}>
          <div className="inspector-heading"><span className="eyebrow">THOUGHT & CONTEXT</span><button type="button" onClick={() => {
            setInspectorOpen(false);
            detailsButton.current?.focus();
          }} aria-label="Close node details">Close</button></div>
          {nodeEditor ? <><NodeEditor {...nodeEditor} />{worldLink && <WorldLink key={selectedNodeId} {...worldLink} />}</> : <EmptyState title="Choose a thought"><p>Select a node to edit its text, context, depth or linked world.</p></EmptyState>}
        </aside>
      </div>
      {review && <GenerationReview {...review} />}
    </div>
  );
}
