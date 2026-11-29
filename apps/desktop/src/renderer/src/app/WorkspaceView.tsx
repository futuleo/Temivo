import { useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { nodeFields, nodeFingerprint, parentChoices } from '../entities/map';
import type { CanvasCamera, NodeDraft, Point } from '../entities/map';
import type { ProviderSettingsProps } from '../features/provider-settings';
import { LibraryPage } from '../pages/library';
import { WorldPage } from '../pages/world';
import { SettingsPage } from '../pages/settings';
import { ConfirmDialog, Modal, NameDialog, Notice } from '../shared/ui';
import { LibraryNav } from '../widgets/library-nav';
import type { Workspace } from './workspace';
import { isRecoverableDraft } from './workspace';
import { protectWorkspaceClose } from './workspace-close';
import { handleHistoryShortcut } from './history-shortcuts';

type Dialog =
  | { kind: 'name'; title: string; label: string; value?: string; submitLabel: string; onSubmit: (value: string) => void }
  | { kind: 'confirm'; title: string; body: ReactNode; confirmLabel: string; onConfirm: () => void }
  | { kind: 'create-map'; initialTopic: string; source?: { mapId: string; nodeId: string } }
  | { kind: 'memberships'; mapId: string };

function DraftBaseline({ draft }: { draft: NodeDraft }) {
  return <details>
    <summary>Original baseline and comparison</summary>
    <label className="field">Original node text<textarea readOnly value={draft.original.text} /></label>
    <label className="field">Original description<textarea readOnly value={draft.original.description} /></label>
    <label className="field">Original AI instructions<textarea readOnly value={draft.original.instructions} /></label>
    <p className="help">Original depth: {draft.original.depth}; detail: {draft.original.detail}</p>
    <label className="field">Comparison fingerprint<textarea readOnly value={draft.base} /></label>
  </details>;
}

export function WorkspaceView({
  workspace,
  settings,
  aiReady,
}: {
  workspace: Workspace;
  settings: ProviderSettingsProps;
  aiReady: boolean;
}) {
  const state = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot, workspace.getSnapshot);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const navigationId = useId();
  const historyHelpId = useId();
  const document = workspace.currentDocument();
  const mapId = document?.map.id;
  const canvasActions = useMemo(() => {
    const id = state.path?.steps.at(-1)?.mapId;
    return id ? {
      onCameraChange: (camera: CanvasCamera) => workspace.rememberCamera(id, camera),
      onOffsetChange: (nodeId: string, offset: Point) => workspace.moveCanvasNode(id, nodeId, offset),
      onQuickAdd: (nodeId: string, relation: 'child' | 'sibling') => workspace.quickAddNode(id, nodeId, relation),
    } : {};
  }, [workspace, state.path]);
  const drafts = [...state.drafts.values()].filter((entry) => isRecoverableDraft(entry, state));
  useEffect(() => {
    void workspace.initialize();
  }, [workspace]);
  useEffect(() => protectWorkspaceClose(window, workspace, () => settings.dirty || settings.saving),
    [workspace, settings.dirty, settings.saving]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (dialog || state.importPreview || state.filePending || state.loading || state.saving || state.storageConflict || state.generation) return;
      const editable = event.composedPath().some((target) => target instanceof HTMLElement &&
        (target.isContentEditable || target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]') !== null));
      handleHistoryShortcut(event, editable, {
        undo: () => state.undoLabel !== null && workspace.undo(),
        redo: () => state.redoLabel !== null && workspace.redo(),
      });
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [workspace, dialog, state.importPreview, state.filePending, state.loading, state.saving, state.storageConflict, state.generation, state.undoLabel, state.redoLabel]);

  const library = state.library;
  if (!library) {
    return <main className="startup-state"><span className="brand-mark" aria-hidden="true">t.</span><h1>{state.loading ? 'Opening your worlds…' : 'Your library could not be opened'}</h1>{state.error && <Notice tone="error">{state.error}</Notice>}{!state.loading && <button type="button" className="primary" onClick={() => void workspace.initialize()}>Retry loading library</button>}<p className="help">No placeholder library is created when storage fails.</p></main>;
  }

  const disabled = state.saving || state.loading || state.storageConflict;
  const nodeId = mapId ? state.selectedNodes.get(mapId) : undefined;
  const node = document?.map.nodes.find((item) => item.id === nodeId);
  const currentFields = document && node ? nodeFields(document, node.id) : undefined;
  const draft = mapId && nodeId ? workspace.getDraft(mapId, nodeId) : undefined;
  const draftStale = !!(document && node && draft && draft.base !== nodeFingerprint(document, node.id));
  const proposal = mapId ? state.proposals.get(mapId) : undefined;
  const closeDialog = () => setDialog(null);
  const confirm = (title: string, body: ReactNode, confirmLabel: string, onConfirm: () => void) => setDialog({ kind: 'confirm', title, body, confirmLabel, onConfirm });
  const name = (title: string, label: string, submitLabel: string, onSubmit: (value: string) => void, value?: string) => setDialog({ kind: 'name', title, label, submitLabel, onSubmit, value });
  const rename = (id: string) => name('Rename map', 'Map title', 'Rename map', (value) => workspace.renameMap(id, value), library.documents.find((item) => item.map.id === id)?.map.title);
  const organize = (id: string) => setDialog({ kind: 'memberships', mapId: id });
  const create = () => setDialog({ kind: 'create-map', initialTopic: '' });
  const deleteMap = (id: string) => confirm('Delete this map?', <><p>This deletes the map and its nodes, and removes incoming links and collection memberships.</p><p>Other maps, including worlds linked from this map, will not be deleted. Unapplied node drafts remain in recovery; check their backup status before closing.</p></>, 'Delete map', () => workspace.deleteMap(id));

  return (
    <div className={`app-shell ${state.page === 'world' ? 'world-shell' : ''} ${state.page === 'world' && !navigationOpen ? 'navigation-closed' : ''}`}>
      <div id={navigationId} className="navigation-region" hidden={state.page === 'world' && !navigationOpen}>
        <LibraryNav library={library} collectionId={state.collectionId} page={state.page} draftCount={drafts.length} disabled={disabled}
        onLibrary={(id) => workspace.showLibrary(id)} onSettings={() => workspace.showSettings()}
        onCreateCollection={() => name('Create a collection', 'Collection name', 'Create collection', (value) => workspace.createCollection(value))} />
      </div>
      <main className="main-content" id="main-content" tabIndex={-1}>
        <div className={`status-bar ${state.dirty ? 'status-unsaved' : ''}`}>
          <div className="status-leading">{state.page === 'world' && <button type="button" aria-controls={navigationId} aria-expanded={navigationOpen} onClick={() => setNavigationOpen(!navigationOpen)}>{navigationOpen ? 'Hide navigation' : 'Navigation'}</button>}<span role="status"><span className="status-dot" aria-hidden="true" />{state.loading ? 'Reloading saved library…' : state.storageConflict ? 'Version conflict · Local work retained' : state.saving ? 'Saving library…' : state.dirty ? 'Changes kept locally · Not saved yet' : 'All applied changes saved on this device'}</span></div>
          <div className="actions">
            <div role="toolbar" aria-label="Session history" aria-describedby={historyHelpId} className="actions"
              title="Last 50 applied actions in this session. Reload and storage conflicts clear history. Typing and recovery resets are separate.">
              <span id={historyHelpId} className="sr-only">Last 50 applied actions in this session. Reload and storage conflicts clear history. Typing and recovery resets are separate.</span>
              <button type="button" disabled={disabled || !!state.generation || !state.undoLabel}
                aria-label={state.undoLabel ? `Undo: ${state.undoLabel}` : 'Undo'}
                aria-keyshortcuts="Control+Z Meta+Z" onClick={() => workspace.undo()}>Undo{state.undoLabel ? `: ${state.undoLabel}` : ''}</button>
              <button type="button" disabled={disabled || !!state.generation || !state.redoLabel}
                aria-label={state.redoLabel ? `Redo: ${state.redoLabel}` : 'Redo'}
                aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z" onClick={() => workspace.redo()}>Redo{state.redoLabel ? `: ${state.redoLabel}` : ''}</button>
            </div>
            {drafts.length > 0 && <span>{drafts.length} unapplied {drafts.length === 1 ? 'draft' : 'drafts'}</span>}
            {state.dirty && !state.storageConflict && <button type="button" disabled={state.saving} onClick={() => void workspace.save()}>Retry save</button>}
          </div>
        </div>
        <div className="global-notices">
          <div role="toolbar" aria-label="Library files" className="actions">
            <button type="button" disabled={disabled || state.filePending || state.dirty || !!state.generation}
              onClick={() => void workspace.exportSaved('backup')}>Save library backup as…</button>
            <button type="button" disabled={disabled || state.filePending || state.dirty || !!state.generation}
              onClick={() => void workspace.previewImport()}>Import library copies…</button>
            {state.page === 'world' && mapId && <>
              <button type="button" disabled={disabled || state.filePending || state.dirty || !!state.generation} onClick={() => void workspace.exportSaved('svg', mapId)}>Export map SVG…</button>
              <button type="button" disabled={disabled || state.filePending || state.dirty || !!state.generation} onClick={() => void workspace.exportSaved('png', mapId)}>Export map PNG…</button>
              <button type="button" disabled={disabled || state.filePending || state.dirty || !!state.generation} onClick={() => void workspace.exportSaved('markdown', mapId)}>Export map Markdown…</button>
            </>}
          </div>
          <p className="help">Files contain acknowledged saved fields only, never unapplied drafts, provider settings or keys. Save local changes first. Map images use automatic layout, not session camera/offsets; at most 512 nodes, 8,192 pixels per side and 16 million pixels. Oversized exports fail without truncation.</p>
          {state.filePending && <Notice><span role="status">Preparing file operation… No automatic library replacement.</span></Notice>}
          {state.fileError && <Notice tone="error">{state.fileError}</Notice>}
          {state.fileNotice && <Notice>{state.fileNotice}</Notice>}
          {state.historyNotice && <Notice>{state.historyNotice}</Notice>}
          <Notice tone={state.recovery.error ? 'error' : undefined}>
            <div className="section-heading"><span role="status">{state.recovery.status === 'backed-up'
              ? 'Node draft recovery is backed up on this device'
              : state.recovery.status === 'loading' ? 'Loading node draft recovery…'
                : state.recovery.status === 'saving' ? 'Backing up node drafts… Keep this window open'
                  : state.recovery.status === 'pending' ? 'Node draft backup pending · Keep this window open'
                    : state.recovery.error}</span>
              {state.recovery.status === 'failed' && <button type="button" onClick={() => void workspace.retryDraftRecovery()}>Retry draft backup</button>}
            </div>
            {state.recovery.retained.map((entry) => <details key={JSON.stringify([entry.mapId, entry.nodeId])}>
              <summary>Draft removal not yet backed up: {entry.draft.fields.text || 'Untitled draft'}</summary>
              <p className="help">These previous fields remain available for copying until the reset or discard is durably acknowledged. A failed removal can leave the previous checkpoint recoverable after restart.</p>
              <label className="field">Previous node text<textarea readOnly value={entry.draft.fields.text} /></label>
              <label className="field">Previous description<textarea readOnly value={entry.draft.fields.description} /></label>
              <label className="field">Previous AI instructions<textarea readOnly value={entry.draft.fields.instructions} /></label>
              <p>Depth {entry.draft.fields.depth}; detail {entry.draft.fields.detail}</p>
              <DraftBaseline draft={entry.draft} />
            </details>)}
            {state.recovery.conflicts.length > 0 && <div>
              {state.recovery.conflicts.map((conflict) => <article key={conflict.key} className="comparison">
                {([['THIS WINDOW', conflict.local], ['STORED CHECKPOINT', conflict.stored]] as const).map(([label, value]) => {
                  if (!value) return <div key={label}><strong>{label}</strong><p>Draft removed</p></div>;
                  return <div key={label}><strong>{label}</strong><p className="help">Map {value.mapId}; node {value.nodeId}</p>
                    <label className="field">Node text<textarea readOnly value={value.draft.fields.text} /></label>
                    <label className="field">Description<textarea readOnly value={value.draft.fields.description} /></label>
                    <label className="field">AI instructions<textarea readOnly value={value.draft.fields.instructions} /></label>
                    <p>Depth {value.draft.fields.depth}; detail {value.draft.fields.detail}</p></div>;
                })}
              </article>)}
              <div className="actions">
                <button type="button" disabled={state.saving || state.dirty} onClick={() => confirm('Keep this window’s conflicting drafts?', <p>The compared drafts from this window replace the stored versions. Other recovered drafts are retained. Nothing is applied to the library.</p>, 'Keep this window’s versions', () => workspace.resolveDraftRecovery(state.recovery.conflicts, 'local'))}>Keep this window’s versions…</button>
                <button type="button" disabled={state.saving || state.dirty} onClick={() => confirm('Use the stored conflicting drafts?', <p>The compared stored versions replace this window’s conflicting drafts. Copy local fields first if needed. Nothing is applied to the library.</p>, 'Use stored versions', () => workspace.resolveDraftRecovery(state.recovery.conflicts, 'stored'))}>Use stored versions…</button>
              </div>
            </div>}
          </Notice>
          {state.error && <Notice tone="error"><div className="section-heading"><span>{state.error}</span><button type="button" onClick={() => workspace.clearError()} aria-label="Dismiss error">Dismiss</button></div></Notice>}
          {state.saveError && <Notice tone="error"><p>{state.saveError} Local changes and typed drafts have not been replaced.</p>{state.storageConflict && <><p>Reloading keeps editable node text as drafts, but discards unsaved structural changes, titles, links and collection changes. There is no automatic overwrite.</p><div className="actions"><button type="button" disabled={state.loading} onClick={() => confirm('Reload the saved library?', <p>Your local node fields will remain as drafts for review. Unsaved map titles, deletions, links, collection and hierarchy changes will be discarded. Keep this window open if you need to record those changes first.</p>, 'Reload saved version', () => void workspace.reloadSaved())}>Reload saved version…</button></div></>}</Notice>}
          {state.generationStatus && <Notice><div className="section-heading"><span>{state.generationStatus}</span>{state.generation && <button type="button" onClick={() => void workspace.cancelGeneration()}>Cancel generation</button>}</div></Notice>}
          {[...state.proposals.keys()].filter((id) => state.page !== 'world' || id !== mapId).map((id) => <Notice key={id}><div className="section-heading"><span>AI proposals are waiting in {library.documents.find((item) => item.map.id === id)?.map.title || 'another world'}.</span><button type="button" onClick={() => workspace.openWorld(id)}>Review proposals</button></div></Notice>)}
        </div>
        {state.page === 'library' && <LibraryPage library={library} collectionId={state.collectionId} query={state.query} expandedMapIds={state.expandedWorlds} disabled={disabled}
          onQuery={(query) => workspace.setQuery(query)} onCreateMap={create} onRenameMap={rename} onDeleteMap={deleteMap} onOrganizeMap={organize}
          onRenameCollection={(id) => name('Rename collection', 'Collection name', 'Rename collection', (value) => workspace.renameCollection(id, value), library.collections.find((item) => item.id === id)?.title)}
          onDeleteCollection={(id) => confirm('Delete this collection?', <p>Only this collection is removed. Every map stays in All Maps and in its other collections.</p>, 'Delete collection', () => workspace.deleteCollection(id))}
          onToggleWorld={(id) => workspace.toggleWorld(id)} onOpenWorld={(id, via) => workspace.openWorld(id, via)} />}
        {state.page === 'settings' && <SettingsPage {...settings} />}
        {state.page === 'world' && document && state.path && <WorldPage key={document.map.id} library={library} document={document} path={state.path} selectedNodeId={node?.id ?? null} expandedNodeIds={state.expandedNodes.get(document.map.id) ?? []} disabled={disabled}
          canvas={{
            ...canvasActions,
            presentation: state.canvasPresentations.get(document.map.id),
          }}
          onSelect={(id) => workspace.selectNode(id)} onToggle={(id) => workspace.toggleNode(id)} onOpenWorld={(id) => workspace.followWorld(id)}
          onBreadcrumb={(index) => workspace.breadcrumb(index)} onBack={() => workspace.back()} onLibrary={() => workspace.showLibrary()}
          onAddRoot={() => name('Add a root node', 'Node text', 'Add node', (text) => workspace.addNode(document.map.id, null, text))}
          onRename={() => rename(document.map.id)} onCollections={() => organize(document.map.id)}
          nodeEditor={node && draft ? {
            document, node, draft, draftStale, disabled, generationBusy: state.generation?.mapId === document.map.id, aiReady,
            generationBlockedReason: proposal ? 'Review or dismiss the current proposals before generating again.'
              : state.generation && state.generation.mapId !== document.map.id ? 'Another world is generating. Finish or cancel that request first.'
                : settings.saving || settings.loading ? 'Wait for provider settings to finish loading or saving before generating.' : null,
            onChange: (fields) => workspace.changeDraft(document.map.id, node.id, fields),
            onApply: () => {
              if (draftStale) confirm('Apply your draft over changed fields?', <><p>Your draft will replace the current saved text, description and generation context for this node. Its current parent is kept.</p><div className="comparison"><div><span className="eyebrow">CURRENT FIELDS</span><p>{node.text || 'Untitled node'}</p><p>{currentFields?.description}</p><p>{currentFields?.instructions}</p><p>Depth {currentFields?.depth} · {currentFields?.detail}</p></div><div><span className="eyebrow">YOUR DRAFT</span><p>{draft.fields.text || 'Untitled node'}</p><p>{draft.fields.description}</p><p>{draft.fields.instructions}</p><p>Depth {draft.fields.depth} · {draft.fields.detail}</p></div></div></>, 'Apply my draft', () => { workspace.applyReviewedDraft(document.map.id, node.id, draft, nodeFingerprint(document, node.id)); });
              else workspace.applyDraft(document.map.id, node.id);
            },
            onReset: () => confirm('Reset this node draft?', <p>Your unapplied edits will be replaced with this node's current saved fields.</p>, 'Reset draft', () => workspace.resetDraft(document.map.id, node.id)),
            onReparent: (parentId) => workspace.reparent(document.map.id, node.id, parentId),
            onAddChild: () => name('Add a child node', 'Node text', 'Add child', (text) => workspace.addNode(document.map.id, node.id, text)),
            onDelete: () => confirm('Delete this subtree?', <><p>This removes {document.map.nodes.length - parentChoices(document, node.id).length} nodes, including this node and all saved descendants. This is separate from changing depth.</p><p>Linked worlds stay in All Maps. Unapplied drafts remain in recovery; check backup status before closing.</p></>, 'Delete subtree', () => workspace.deleteNode(document.map.id, node.id)),
            onGenerate: (mode) => void workspace.generate(document.map.id, node.id, mode),
            onSettings: () => workspace.showSettings(),
          } : null}
          worldLink={node ? {
            documents: library.documents, link: library.links.find((link) => link.sourceMapId === document.map.id && link.sourceNodeId === node.id), disabled,
            onLink: (id) => workspace.linkWorld(document.map.id, node.id, id),
            onCreate: () => setDialog({ kind: 'create-map', initialTopic: node.text, source: { mapId: document.map.id, nodeId: node.id } }),
            onOpen: () => workspace.followWorld(node.id),
            onDetach: () => confirm('Detach this world?', <p>The doorway is removed, but the linked map and all its content stay in All Maps.</p>, 'Detach world', () => workspace.detachWorld(document.map.id, node.id)),
          } : null}
          review={proposal ? {
            document, pending: proposal.pending, selectedIds: proposal.selectedIds, disabled,
            stale: document.revision !== proposal.pending.token.documentRevision || document.activeGeneration !== null,
            onToggle: (id) => workspace.toggleProposal(document.map.id, id),
            onAccept: () => confirm('Apply selected AI proposals?', <p>Selected proposals replace saved content. Unselected proposals will be discarded. Typed node drafts remain available for your review.</p>, 'Apply selected proposals', () => { workspace.approveProposals(document.map.id); }),
            onReject: () => workspace.dismissProposals(document.map.id),
          } : null} />}
        {drafts.length > 0 && <details className="draft-recovery"><summary>Unapplied node drafts ({drafts.length})</summary><p className="help">Backed-up node drafts return after restart, without changing saved maps. Pending or failed backups are only in this window. Apply recovered drafts explicitly; drafts for deleted nodes remain below for manual copying. Session Undo/Redo retains the last 50 applied actions, not typing or recovery resets, and clears on reload or storage conflict. Restored maps and nodes have new identities; old orphan draft copies remain until explicitly discarded.</p>
          {drafts.map((entry) => {
            const live = library.documents.find((item) => item.map.id === entry.mapId)?.map.nodes.some((item) => item.id === entry.nodeId);
            return <article key={JSON.stringify([entry.mapId, entry.nodeId])}><strong>{entry.draft.fields.text || 'Untitled draft'}</strong>
              {live ? <div className="actions"><button type="button" onClick={() => { workspace.openWorld(entry.mapId); workspace.selectNode(entry.nodeId); }}>Continue editing</button></div> : <><p className="help">The original map or node is no longer present. Copy these fields before discarding this draft.</p><label className="field">Node text<textarea readOnly value={entry.draft.fields.text} /></label><label className="field">Description<textarea readOnly value={entry.draft.fields.description} /></label><label className="field">AI instructions<textarea readOnly value={entry.draft.fields.instructions} /></label><p className="help">Depth: {entry.draft.fields.depth}; detail: {entry.draft.fields.detail}</p><DraftBaseline draft={entry.draft} /></>}
              <button type="button" className="danger-quiet" onClick={() => confirm('Discard this unapplied draft?', <p>This removes only the draft, not the saved node. This cannot be undone.</p>, 'Discard draft', () => {
                if (live) workspace.resetDraft(entry.mapId, entry.nodeId);
                else workspace.discardDraft(entry.mapId, entry.nodeId);
              })}>Discard draft…</button></article>;
          })}
        </details>}
      </main>
      {dialog?.kind === 'name' && <NameDialog title={dialog.title} label={dialog.label} initialValue={dialog.value} submitLabel={dialog.submitLabel} disabled={disabled} error={state.error} onClose={closeDialog} onSubmit={(value) => {
        const before = workspace.getSnapshot().library;
        dialog.onSubmit(value);
        if (workspace.getSnapshot().library !== before) closeDialog();
      }} />}
      {dialog?.kind === 'confirm' && <ConfirmDialog title={dialog.title} confirmLabel={dialog.confirmLabel} onClose={closeDialog} onConfirm={() => { dialog.onConfirm(); closeDialog(); }}>{dialog.body}</ConfirmDialog>}
      {dialog?.kind === 'create-map' && <Modal title={dialog.source ? 'Create a linked world' : 'Create a map'} onClose={closeDialog}>
        <form onSubmit={(event) => {
          event.preventDefault();
          if (disabled) return;
          const data = new FormData(event.currentTarget);
          const topic = data.get('topic');
          if (typeof topic !== 'string' || !topic.trim()) return;
          const before = workspace.getSnapshot().library;
          void workspace.createMap(topic.trim(), aiReady && data.get('generate') === 'on', dialog.source);
          if (workspace.getSnapshot().library !== before) closeDialog();
        }}>
          {state.error && <Notice tone="error">{state.error}</Notice>}
          <label className="field">Central word or phrase<input name="topic" autoFocus defaultValue={dialog.initialTopic} pattern=".*\S.*" required /></label>
          {aiReady ? <label className="check-label"><input type="checkbox" name="generate" defaultChecked disabled={settings.saving || settings.loading || state.generation !== null} />Generate initial branches with my AI provider</label> : <p className="help">Start locally. Configure an AI provider in Settings when you want to generate branches.</p>}
          {aiReady && (settings.saving || settings.loading || state.generation !== null) && <p className="help">AI is busy. This map can still be created locally; generate branches after the current operation finishes.</p>}
          <p className="help">The central node starts with editable description, instructions, detail and depth fields. All linked worlds are separate maps.</p>
          <div className="actions dialog-actions"><button type="button" onClick={closeDialog}>Cancel</button><button type="submit" className="primary" disabled={disabled}>Create map</button></div>
        </form>
      </Modal>}
      {state.importPreview && <Modal title="Review library copy import" onClose={() => workspace.cancelImport()}>
        <p>{state.importPreview.maps} maps, {state.importPreview.nodes} nodes, {state.importPreview.links} links, {state.importPreview.collections} collections, {state.importPreview.memberships} memberships.</p>
        <p>Copies receive fresh identities. Existing maps, independent linked worlds and drafts stay intact. Imported AI nodes are protected as user-reviewed content.</p>
        <p>Keys, provider settings, unapplied drafts, jobs and approvals are excluded. Nothing starts generating. Undo removes the imported copies, not your existing maps.</p>
        <p>Limits: 8 MB JSON, 1,000 maps and 20,000 nodes. Images: at most 512 nodes, 8,192 pixels per side and 16 million pixels; oversized exports fail without truncation.</p>
        <div className="actions dialog-actions">
          <button type="button" disabled={state.filePending} onClick={() => workspace.cancelImport()}>Cancel import</button>
          <button type="button" className="primary" disabled={disabled || state.filePending}
            onClick={() => void workspace.confirmImport(state.importPreview!)}>Confirm import copies</button>
        </div>
      </Modal>}
      {dialog?.kind === 'memberships' && <Modal title="Organize in collections" onClose={closeDialog}>
        <p className="help">Select any number of flat collections. Removing membership never deletes the map.</p>
        <div className="membership-list">{library.collections.map((collection) => <label key={collection.id} className="check-label"><input type="checkbox" disabled={disabled} checked={collection.mapIds.includes(dialog.mapId)} onChange={(event) => workspace.setMembership(collection.id, dialog.mapId, event.target.checked)} />{collection.title || 'Untitled collection'}</label>)}</div>
        {library.collections.length === 0 && <p>Create a collection from the sidebar first.</p>}
        <div className="actions dialog-actions"><button type="button" className="primary" onClick={closeDialog}>Done</button></div>
      </Modal>}
    </div>
  );
}
