import {
  addCollectionMember, addMap, addNode, advanceMapHistory, applyGenerationPlan, applyMapHistory, approveGenerationConflicts,
  beginGeneration, createCollection, createMapHistory, createTopicMap, editNode, followMapLink, historyLibraryKey, linkMaps,
  navigateBack, navigateToBreadcrumb, planGeneration, reconcileNavigation, removeCollection,
  removeCollectionMember, removeMap, removeNode, renameCollection, renameMap, reparentNode,
  recordMapHistory, remapHistoryNode, startNavigation, unlinkMap,
  exportMapSvg, importLibraryCopy, libraryIdentities, parseLibraryBackup, serializeLibraryBackup,
} from '@temivo/core';
import type {
  GenerationChange, GenerationMode, GenerationPlan, GenerationRequest, MapDocument, MapLibrary,
  IdentityRemapping, MapHistory, NavigationPath, PendingGenerationConflicts,
  LibraryBackup, SvgMapExport,
} from '@temivo/core';
import {
  boundedCamera, boundedOffset, createNodeDraft, draftEdit, isDraftDirty, nodeFields, nodeFingerprint, parentChoices, pruneCanvasPresentations, visibleDepth,
} from '../entities/map';
import type { CanvasCamera, CanvasPresentation, NodeDraft, NodeFields, Point } from '../entities/map';
import type { LibrarySnapshot, RecoveryEntry } from '../../../shared/desktop-api';
import type { ExportRequest, FileOutcome } from '../../../shared/library-files-api';
import { DraftRecovery } from './draft-recovery';
import type { RecoveryConflict, RecoveryPorts, RecoveryState } from './draft-recovery';

export interface WorkspacePorts extends RecoveryPorts {
  readonly files?: {
    openBackup(): Promise<FileOutcome<string>>;
    saveExport(request: ExportRequest): Promise<FileOutcome<null>>;
    rasterize(svg: SvgMapExport): Promise<string>;
  };
  load(): Promise<LibrarySnapshot>;
  save(library: MapLibrary, expectedRevision: number): Promise<LibrarySnapshot>;
  generate(request: GenerationRequest): Promise<readonly GenerationChange[]>;
  cancel(mapId: string, sequence: number): Promise<void>;
  newId(): string;
}

export class DesktopPortError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'DesktopPortError';
  }
}

export type DraftEntry = RecoveryEntry;

export interface ProposalEntry {
  readonly pending: PendingGenerationConflicts;
  readonly selectedIds: readonly string[];
}

export interface WorkspaceState {
  readonly filePending: boolean;
  readonly fileNotice: string | null;
  readonly fileError: string | null;
  readonly importPreview: ImportPreview | null;
  readonly library: MapLibrary | null;
  readonly revision: number | null;
  readonly loading: boolean;
  readonly saving: boolean;
  readonly dirty: boolean;
  readonly storageConflict: boolean;
  readonly error: string | null;
  readonly saveError: string | null;
  readonly page: 'library' | 'world' | 'settings';
  readonly collectionId: string | null;
  readonly query: string;
  readonly path: NavigationPath | null;
  readonly selectedNodes: ReadonlyMap<string, string>;
  readonly expandedNodes: ReadonlyMap<string, readonly string[]>;
  readonly expandedWorlds: readonly string[];
  readonly drafts: ReadonlyMap<string, DraftEntry>;
  readonly retainedDraftKeys: ReadonlySet<string>;
  readonly proposals: ReadonlyMap<string, ProposalEntry>;
  readonly generation: GenerationRequest | null;
  readonly generationStatus: string | null;
  readonly recovery: RecoveryState;
  readonly undoLabel: string | null;
  readonly redoLabel: string | null;
  readonly historyNotice: string | null;
  readonly canvasPresentations: ReadonlyMap<string, CanvasPresentation>;
}

export interface ImportPreview {
  readonly backup: LibraryBackup;
  readonly guard: string;
  readonly maps: number;
  readonly nodes: number;
  readonly links: number;
  readonly collections: number;
  readonly memberships: number;
}

function draftKey(mapId: string, nodeId: string): string {
  return JSON.stringify([mapId, nodeId]);
}

function hasDraftSource(library: MapLibrary | null, entry: DraftEntry): boolean {
  return library?.documents.find((document) => document.map.id === entry.mapId)
    ?.map.nodes.some((node) => node.id === entry.nodeId) ?? false;
}

function draftSourceChanged(library: MapLibrary | null, entry: DraftEntry): boolean {
  const document = library?.documents.find((item) => item.map.id === entry.mapId);
  return !document?.map.nodes.some((node) => node.id === entry.nodeId) ||
    entry.draft.base !== nodeFingerprint(document, entry.nodeId);
}

export function isRecoverableDraft(
  entry: DraftEntry,
  state: Pick<WorkspaceState, 'library' | 'retainedDraftKeys'>,
): boolean {
  // Equality with the old baseline does not resolve intent against a missing or changed source.
  return isDraftDirty(entry.draft) ||
    (state.retainedDraftKeys.has(draftKey(entry.mapId, entry.nodeId)) && draftSourceChanged(state.library, entry));
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export class Workspace {
  private state: WorkspaceState = {
    filePending: false, fileNotice: null, fileError: null, importPreview: null,
    library: null, revision: null, loading: true, saving: false, dirty: false,
    storageConflict: false, error: null, saveError: null, page: 'library',
    collectionId: null, query: '', path: null, selectedNodes: new Map(), expandedNodes: new Map(),
    expandedWorlds: [], drafts: new Map(), retainedDraftKeys: new Set(), proposals: new Map(), generation: null, generationStatus: null,
    recovery: { status: 'loading', error: null, conflicts: [], retained: [] },
    undoLabel: null, redoLabel: null, historyNotice: null, canvasPresentations: new Map(),
  };
  private readonly listeners = new Set<() => void>();
  private loadTask: Promise<void> | null = null;
  private saveTask: Promise<boolean> | null = null;
  private readonly recovery: DraftRecovery;
  private readonly appliedDrafts = new Map<string, { entry: DraftEntry }>();
  private history: MapHistory | null = null;
  private navigationMemory: NavigationPath | null = null;
  private savedSnapshot: LibrarySnapshot | null = null;
  private fileAttempt = 0;
  private confirmingImport = false;
  private readonly observedIdentities = new Set<string>();

  constructor(private readonly ports: WorkspacePorts) {
    this.recovery = new DraftRecovery(ports, (entries) => this.restoreDrafts(entries),
      (recovery) => this.update({ recovery }));
  }

  private restoreDrafts(entries: ReadonlyMap<string, DraftEntry>): void {
    const drafts = new Map(this.state.drafts);
    for (const [key, entry] of drafts) {
      if (isRecoverableDraft(entry, this.state) && !entries.has(key) && !this.appliedDrafts.has(key)) {
        const document = this.state.library?.documents.find((item) => item.map.id === entry.mapId);
        if (document?.map.nodes.some((node) => node.id === entry.nodeId)) {
          drafts.set(key, { ...entry, draft: createNodeDraft(document, entry.nodeId) });
        } else drafts.delete(key);
      }
    }
    for (const [key, entry] of entries) {
      if (!this.appliedDrafts.has(key)) drafts.set(key, entry);
    }
    // Recovery already owns the merge; do not feed pending applied entries back behind it.
    this.update({
      drafts,
      retainedDraftKeys: new Set([...entries].filter(([, entry]) => draftSourceChanged(this.state.library, entry)).map(([key]) => key)),
    }, false);
  }

  private checkpointDrafts(): void {
    const entries = new Map<string, DraftEntry>();
    const protectedKeys = new Set(this.appliedDrafts.keys());
    for (const [key, entry] of this.state.drafts) {
      const applied = this.appliedDrafts.get(key);
      if (isRecoverableDraft(entry, this.state)) {
        entries.set(key, applied ? { ...entry, draft: {
          ...entry.draft, original: applied.entry.draft.original, base: applied.entry.draft.base,
        } } : entry);
        if (this.state.retainedDraftKeys.has(key)) protectedKeys.add(key);
      } else if (applied) entries.set(key, applied.entry);
    }
    this.recovery.replace([...entries.values()], [...protectedKeys]);
  }

  readonly retryDraftRecovery = (): Promise<boolean> => this.recovery.retry();
  readonly flushDraftRecovery = (): Promise<boolean> => this.recovery.flush();
  resolveDraftRecovery(conflicts: readonly RecoveryConflict[], choice: 'local' | 'stored'): boolean {
    if (this.state.saving || this.appliedDrafts.size > 0) {
      this.update({ error: 'Save or explicitly reload applied library changes before resolving draft recovery.' });
      return false;
    }
    const resolved = this.recovery.resolve(conflicts, choice);
    if (!resolved) this.update({ error: 'The draft comparison changed. Review the latest versions before confirming.' });
    return resolved;
  }
  hasUnbackedDrafts(): boolean { return this.state.recovery.status !== 'backed-up'; }

  readonly getSnapshot = (): WorkspaceState => this.state;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private update(patch: Partial<WorkspaceState>, checkpoint = true): void {
    this.state = { ...this.state, ...patch };
    if (checkpoint && patch.drafts) this.checkpointDrafts();
    for (const listener of this.listeners) listener();
  }

  readonly initialize = (): Promise<void> => {
    const recovery = this.recovery.initialize();
    if (this.loadTask) return this.loadTask;
    if (this.state.library) return recovery.then(() => undefined);
    this.loadTask = Promise.all([this.loadInitial(), recovery]).then(() => undefined)
      .finally(() => { this.loadTask = null; });
    return this.loadTask;
  };

  private async loadInitial(): Promise<void> {
    this.update({ loading: true, error: null });
    try {
      const snapshot = await this.ports.load();
      this.savedSnapshot = snapshot;
      for (const id of libraryIdentities(snapshot.library)) this.observedIdentities.add(id);
      this.history = createMapHistory(snapshot.library);
      const retainedDraftKeys = new Set(this.state.retainedDraftKeys);
      for (const [key, entry] of this.state.drafts) {
        if (!draftSourceChanged(snapshot.library, entry)) retainedDraftKeys.delete(key);
      }
      this.update({
        library: snapshot.library, retainedDraftKeys, revision: snapshot.revision, loading: false,
        canvasPresentations: pruneCanvasPresentations(this.state.canvasPresentations, snapshot.library),
        generationStatus: snapshot.library.documents.some((document) => document.activeGeneration !== null)
          ? 'A previous generation did not finish in this session. Saved maps are unchanged; generate again when ready.'
          : null,
      });
    } catch (error) {
      this.update({ loading: false, error: errorMessage(error, 'Could not load your library. No data has been replaced.') });
    }
  }

  private available(): MapLibrary {
    if (!this.state.library) throw new Error('The library is not loaded.');
    if (this.state.loading) throw new Error('Wait for the library reload before applying changes. Your draft has been kept.');
    if (this.state.saving || this.saveTask) throw new Error('Wait for the current save before changing the library. You can keep typing in your draft.');
    if (this.state.storageConflict) throw new Error('Resolve the storage version conflict before applying more library changes. Your drafts are still editable.');
    if (this.confirmingImport) throw new Error('Wait for the reviewed import to finish. Your drafts are still editable.');
    return this.state.library;
  }

  private setLibrary(library: MapLibrary, patch: Partial<WorkspaceState> = {}): void {
    for (const id of libraryIdentities(library)) this.observedIdentities.add(id);
    const previousPath = patch.path === undefined ? this.state.path : patch.path;
    const path = previousPath ? reconcileNavigation(library, previousPath) : null;
    const drafts = new Map(patch.drafts ?? this.state.drafts);
    const retainedDraftKeys = new Set(patch.retainedDraftKeys ?? this.state.retainedDraftKeys);
    for (const [key, entry] of drafts) {
      if (!draftSourceChanged(library, entry)) retainedDraftKeys.delete(key);
      else if (isRecoverableDraft(entry, this.state) || this.appliedDrafts.has(key)) retainedDraftKeys.add(key);
      const document = library.documents.find((item) => item.map.id === entry.mapId);
      if (document?.map.nodes.some((node) => node.id === entry.nodeId) &&
        !isRecoverableDraft(entry, { library, retainedDraftKeys })) {
        drafts.set(key, { ...entry, draft: createNodeDraft(document, entry.nodeId) });
      }
    }
    this.update({
      ...patch,
      library, path, dirty: true, drafts, retainedDraftKeys, error: null,
      canvasPresentations: pruneCanvasPresentations(this.state.canvasPresentations, library),
      undoLabel: this.history?.undo.at(-1)?.label ?? null,
      redoLabel: this.history?.redo.at(-1)?.label ?? null,
      proposals: patch.proposals ?? new Map([...this.state.proposals].filter(([mapId]) => library.documents.some((document) => document.map.id === mapId))),
      page: (patch.page ?? this.state.page) === 'world' && !path ? 'library' : patch.page ?? this.state.page,
      expandedWorlds: (patch.expandedWorlds ?? this.state.expandedWorlds).filter((id) => library.documents.some((document) => document.map.id === id)),
      collectionId: library.collections.some((item) => item.id === (patch.collectionId === undefined ? this.state.collectionId : patch.collectionId))
        ? patch.collectionId === undefined ? this.state.collectionId : patch.collectionId : null,
    });
  }

  private recordHistory(before: MapLibrary, after: MapLibrary, label: string): void {
    if (!this.history) throw new Error('Session history is not initialized.');
    this.history = recordMapHistory(this.history, before, after, label);
  }

  private change(label: string, operation: (library: MapLibrary) => MapLibrary): boolean {
    try {
      const before = this.available();
      const library = operation(before);
      this.recordHistory(before, library, label);
      this.setLibrary(library);
      void this.save();
      return true;
    } catch (error) {
      this.update({ error: errorMessage(error, 'This change could not be applied. Your content has been kept.') });
      return false;
    }
  }

  readonly save = (): Promise<boolean> => {
    if (this.saveTask) return this.saveTask;
    this.saveTask = this.persist().finally(() => { this.saveTask = null; });
    return this.saveTask;
  };

  private async persist(): Promise<boolean> {
    const { library, revision } = this.state;
    const submittedDrafts = new Map(this.appliedDrafts);
    if (!library || revision === null) {
      this.update({ error: 'The library must be loaded before it can be saved.' });
      return false;
    }
    if (!this.state.dirty) return true;
    if (this.state.storageConflict) return false;
    this.update({ saving: true, saveError: null });
    try {
      const snapshot = await this.ports.save(library, revision);
      if (snapshot.revision !== revision + 1 || historyLibraryKey(snapshot.library) !== historyLibraryKey(library)) {
        throw new Error('Unexpected library save acknowledgment. Local content and drafts have been retained.');
      }
      this.savedSnapshot = snapshot;
      const drafts = new Map(this.state.drafts);
      const retainedDraftKeys = new Set(this.state.retainedDraftKeys);
      for (const [key, applied] of submittedDrafts) {
        if (this.appliedDrafts.get(key) !== applied) continue;
        const savedDocument = library.documents.find((item) => item.map.id === applied.entry.mapId);
        if (!hasDraftSource(library, applied.entry) || !savedDocument ||
          JSON.stringify(nodeFields(savedDocument, applied.entry.nodeId)) !== JSON.stringify(applied.entry.draft.fields)) {
          retainedDraftKeys.add(key);
          const current = drafts.get(key) ?? applied.entry;
          drafts.set(key, { ...current, draft: {
            ...current.draft, original: applied.entry.draft.original, base: applied.entry.draft.base,
          } });
        } else retainedDraftKeys.delete(key);
        this.appliedDrafts.delete(key);
      }
      this.update({ drafts, retainedDraftKeys, revision: snapshot.revision, saving: false, dirty: this.state.library !== library });
      return true;
    } catch (error) {
      const storageConflict = error instanceof DesktopPortError && error.code === 'VERSION_CONFLICT';
      if (storageConflict) this.history = createMapHistory(library);
      this.update({
        saving: false, dirty: true,
        storageConflict,
        ...(storageConflict ? { undoLabel: null, redoLabel: null,
          historyNotice: 'Session Undo/Redo was cleared after a storage conflict. Local content and recovery drafts remain; explicitly reload to reconcile.' } : {}),
        saveError: errorMessage(error, 'Saving failed. Changes remain in this session; retry before closing.'),
      });
      return false;
    }
  }

  async reloadSaved(): Promise<void> {
    if (this.state.saving || this.state.loading) return;
    this.update({ loading: true, error: null });
    await this.cancelGeneration();
    try {
      const snapshot = await this.ports.load();
      this.savedSnapshot = snapshot;
      const drafts = new Map(this.state.drafts);
      const retainedDraftKeys = new Set(this.state.retainedDraftKeys);
      const protectedDrafts = new Set([
        ...this.appliedDrafts.keys(),
        ...[...drafts].filter(([, entry]) => isRecoverableDraft(entry, this.state)).map(([key]) => key),
      ]);
      for (const [key, applied] of this.appliedDrafts) {
        const current = drafts.get(key) ?? applied.entry;
        drafts.set(key, { ...current, draft: {
          ...current.draft, original: applied.entry.draft.original, base: applied.entry.draft.base,
        } });
      }
      // Protected identities may have no current local node to visit in the preservation loop.
      for (const key of protectedDrafts) {
        const entry = drafts.get(key);
        if (entry && draftSourceChanged(snapshot.library, entry)) retainedDraftKeys.add(key);
        else retainedDraftKeys.delete(key);
      }
      for (const document of this.state.library?.documents ?? []) {
        const remote = snapshot.library.documents.find((item) => item.map.id === document.map.id);
        for (const node of document.map.nodes) {
          const key = draftKey(document.map.id, node.id);
          if (protectedDrafts.has(key)) continue;
          if (remote && nodeFingerprint(document, node.id) === nodeFingerprint(remote, node.id)) continue;
          const local = createNodeDraft(document, node.id);
          const original = remote?.map.nodes.some((item) => item.id === node.id) ? nodeFields(remote, node.id) : {
            text: '', description: '', instructions: '', detail: 'brief' as const, depth: '1',
          };
          drafts.set(key, { mapId: document.map.id, nodeId: node.id, draft: { ...local, original } });
        }
      }
      this.appliedDrafts.clear();
      this.history = createMapHistory(snapshot.library);
      this.navigationMemory = this.state.path;
      this.update({ drafts, retainedDraftKeys, proposals: new Map(), generationStatus: null });
      this.setLibrary(snapshot.library);
      this.update({ revision: snapshot.revision, loading: false, dirty: false, storageConflict: false, saveError: null,
        historyNotice: 'Session Undo/Redo was cleared by explicit reload. Retained node drafts still require review.' });
    } catch (error) {
      this.update({ loading: false, error: errorMessage(error, 'Reload failed. Your local work has been kept.') });
    }
  }

  showLibrary(collectionId: string | null = null): void {
    this.navigationMemory = null;
    this.update({ page: 'library', collectionId, query: '' });
  }

  private fileGuard(): string {
    return JSON.stringify([
      this.state.library ? historyLibraryKey(this.state.library) : null, this.state.revision,
      this.state.page, this.state.path, this.state.collectionId, [...this.state.selectedNodes],
      [...this.state.drafts], [...this.state.retainedDraftKeys], this.state.generation,
      this.state.recovery.conflicts, this.state.recovery.retained,
    ]);
  }

  private exportSnapshot(): LibrarySnapshot {
    if (!this.ports.files) throw new Error('File operations are unavailable in this session.');
    if (!this.savedSnapshot || !this.state.library || this.state.loading || this.state.saving ||
      this.state.dirty || this.state.storageConflict || this.state.generation || this.state.filePending) {
      throw new Error('Save applied library changes and finish pending work before exporting. Unapplied drafts are never included.');
    }
    if (this.savedSnapshot.revision !== this.state.revision ||
      historyLibraryKey(this.savedSnapshot.library) !== historyLibraryKey(this.state.library)) {
      throw new Error('The acknowledged saved snapshot does not match this library. No file was exported.');
    }
    return this.savedSnapshot;
  }

  async exportSaved(format: 'backup' | 'svg' | 'png' | 'markdown', mapId?: string): Promise<void> {
    if (this.state.filePending) {
      this.update({ fileError: 'Wait for the pending file operation before exporting.' });
      return;
    }
    this.update({ fileNotice: null, fileError: null });
    try {
      const snapshot = this.exportSnapshot();
      const files = this.ports.files!;
      let request: ExportRequest;
      if (format === 'backup') request = { kind: 'backup', content: serializeLibraryBackup(snapshot.library) };
      else {
        if (!mapId || !snapshot.library.documents.some((document) => document.map.id === mapId)) {
          throw new Error('Select an existing saved map before exporting.');
        }
        if (format === 'png') {
          const svg = exportMapSvg(snapshot.library, mapId);
          this.update({ filePending: true, fileError: null, fileNotice: null });
          request = { kind: 'png', data: await files.rasterize(svg), width: svg.width, height: svg.height };
        } else request = { kind: 'map', library: snapshot.library, mapId, format };
      }
      this.update({ filePending: true, fileError: null, fileNotice: null });
      const result = await files.saveExport(request);
      this.update({ fileNotice: result.status === 'cancelled' ? 'Export cancelled. No file was saved.'
        : `Exported acknowledged saved revision ${snapshot.revision}. Unapplied drafts, provider settings and keys are excluded; active jobs are not portable. Map images use automatic layout.` });
    } catch (error) {
      this.update({ fileError: errorMessage(error, 'File export failed. No library content was changed.') });
    } finally { this.update({ filePending: false }); }
  }

  async previewImport(): Promise<void> {
    if (this.state.filePending) return;
    const attempt = ++this.fileAttempt;
    this.update({ fileNotice: null, fileError: null, importPreview: null });
    try {
      this.exportSnapshot();
      const guard = this.fileGuard();
      this.update({ filePending: true, importPreview: null, fileError: null, fileNotice: null });
      const result = await this.ports.files!.openBackup();
      if (attempt !== this.fileAttempt) return;
      if (result.status === 'cancelled') {
        this.update({ fileNotice: 'Import cancelled. No library content was changed.' });
        return;
      }
      if (this.fileGuard() !== guard) throw new Error('The library, selection or drafts changed while opening the file. Open it again to review.');
      const backup = parseLibraryBackup(result.value);
      const library = backup.library;
      this.update({ importPreview: {
        backup, guard, maps: library.documents.length,
        nodes: library.documents.reduce((sum, document) => sum + document.map.nodes.length, 0),
        links: library.links.length, collections: library.collections.length,
        memberships: library.collections.reduce((sum, collection) => sum + collection.mapIds.length, 0),
      } });
    } catch (error) {
      this.update({ fileError: errorMessage(error, 'Could not preview this backup. No library content was changed.') });
    } finally { this.update({ filePending: false }); }
  }

  cancelImport(): void {
    if (this.confirmingImport) return;
    this.fileAttempt += 1;
    this.update({ importPreview: null, fileNotice: 'Import cancelled. No library content was changed.' });
  }

  async confirmImport(reviewed: ImportPreview): Promise<boolean> {
    if (this.state.filePending) return false;
    this.update({ fileNotice: null, fileError: null });
    try {
      this.exportSnapshot();
      if (this.state.importPreview !== reviewed || this.fileGuard() !== reviewed.guard) {
        throw new Error('This import preview is stale. Open the file again and review before confirming.');
      }
      this.confirmingImport = true;
      this.update({ filePending: true, fileError: null });
      const remote = await this.ports.load();
      if (this.state.importPreview !== reviewed || this.fileGuard() !== reviewed.guard) {
        throw new Error('The reviewed import no longer matches the local or saved library. No content was imported; explicitly reconcile and review again.');
      }
      if (remote.revision !== this.state.revision || historyLibraryKey(remote.library) !== historyLibraryKey(this.state.library!)) {
        this.history = createMapHistory(this.state.library!);
        this.update({ storageConflict: true, undoLabel: null, redoLabel: null,
          saveError: 'The saved library changed after import review. No copies were applied. Explicitly reload the saved version before reviewing again.',
          historyNotice: 'Session Undo/Redo was cleared after detecting a storage conflict. Local content and recovery drafts remain; reload requires explicit confirmation.' });
        throw new Error('The reviewed import no longer matches the saved library. No content was imported.');
      }
      const before = this.state.library!;
      const reserved = [
        ...this.observedIdentities,
        ...[...(this.history?.undo ?? []), ...(this.history?.redo ?? [])].flatMap((entry) =>
          [...libraryIdentities(entry.before), ...libraryIdentities(entry.after)]),
        ...[...this.state.drafts.values(), ...this.state.recovery.retained,
          ...this.state.recovery.conflicts.flatMap((conflict) => [conflict.local, conflict.stored]
            .filter((entry): entry is DraftEntry => entry !== null))].flatMap((entry) => [entry.mapId, entry.nodeId]),
      ];
      const after = importLibraryCopy(before, reviewed.backup, () => this.ports.newId(), reserved);
      for (const id of libraryIdentities(reviewed.backup.library)) this.observedIdentities.add(id);
      this.recordHistory(before, after, 'Import library copies');
      this.setLibrary(after, { importPreview: null });
      const saved = await this.save();
      this.update({ fileNotice: saved ? 'Imported copies saved. Existing maps and drafts were retained; Undo removes the copies.'
        : 'Imported copies are retained locally but NOT saved. Retry the same save, or explicitly reconcile a version conflict. Drafts were retained.' });
      return saved;
    } catch (error) {
      this.update({ importPreview: null, fileError: errorMessage(error, 'Import failed. Existing library content and drafts were retained.') });
      return false;
    } finally {
      this.confirmingImport = false;
      this.update({ filePending: false });
    }
  }

  showSettings(): void { this.navigationMemory = null; this.update({ page: 'settings' }); }
  setQuery(query: string): void { this.update({ query }); }
  clearError(): void { this.update({ error: null }); }

  currentDocument(): MapDocument | undefined {
    const id = this.state.path?.steps.at(-1)?.mapId;
    return this.state.library?.documents.find((document) => document.map.id === id);
  }

  openWorld(rootMapId: string, viaNodeIds: readonly string[] = []): void {
    const library = this.state.library;
    if (!library) return;
    try {
      let path = startNavigation(library, rootMapId);
      for (const nodeId of viaNodeIds) path = followMapLink(library, path, nodeId);
      this.visit(path);
    } catch (error) {
      this.update({ error: errorMessage(error, 'This world could not be opened.') });
    }
  }

  private visit(path: NavigationPath): void {
    this.navigationMemory = path;
    this.update({ path, page: 'world' });
    const document = this.currentDocument();
    if (!document) return;
    const expandedNodes = new Map(this.state.expandedNodes);
    if (!expandedNodes.has(document.map.id)) {
      let expanded: readonly string[] = [];
      for (const root of document.map.nodes.filter((node) => node.parentId === null)) {
        const depth = document.nodeMetadata.find((item) => item.nodeId === root.id)?.context.depth ?? 1;
        expanded = visibleDepth(document, expanded, root.id, depth);
      }
      expandedNodes.set(document.map.id, expanded);
    }
    this.update({ expandedNodes });
    const selected = this.state.selectedNodes.get(document.map.id);
    const nodeId = selected && document.map.nodes.some((node) => node.id === selected) ? selected : document.map.nodes[0]?.id;
    if (nodeId) this.selectNode(nodeId);
  }

  followWorld(nodeId: string): void {
    if (!this.state.library || !this.state.path) return;
    try { this.visit(followMapLink(this.state.library, this.state.path, nodeId)); }
    catch (error) { this.update({ error: errorMessage(error, 'This world link is no longer available.') }); }
  }

  breadcrumb(index: number): void {
    if (this.state.library && this.state.path) this.visit(navigateToBreadcrumb(this.state.library, this.state.path, index));
  }

  back(): void {
    if (this.state.library && this.state.path) this.visit(navigateBack(this.state.library, this.state.path));
  }

  selectNode(nodeId: string): void {
    const document = this.currentDocument();
    if (!document || !document.map.nodes.some((node) => node.id === nodeId)) return;
    const key = draftKey(document.map.id, nodeId);
    const expanded = new Set(this.state.expandedNodes.get(document.map.id) ?? []);
    let node = document.map.nodes.find((item) => item.id === nodeId);
    while (node?.parentId) {
      expanded.add(node.parentId);
      node = document.map.nodes.find((item) => item.id === node?.parentId);
    }
    this.update({
      selectedNodes: new Map(this.state.selectedNodes).set(document.map.id, nodeId),
      expandedNodes: new Map(this.state.expandedNodes).set(document.map.id, [...expanded]),
      drafts: new Map(this.state.drafts).set(key, this.state.drafts.get(key) ?? {
        mapId: document.map.id, nodeId, draft: createNodeDraft(document, nodeId),
      }),
    });
  }

  getDraft(mapId: string, nodeId: string): NodeDraft | undefined {
    return this.state.drafts.get(draftKey(mapId, nodeId))?.draft;
  }

  changeDraft(mapId: string, nodeId: string, fields: NodeFields): void {
    const key = draftKey(mapId, nodeId);
    const entry = this.state.drafts.get(key);
    if (entry) this.update({ drafts: new Map(this.state.drafts).set(key, { ...entry, draft: { ...entry.draft, fields } }) });
  }

  rememberCamera(mapId: string, camera: CanvasCamera): void {
    if (!this.state.library?.documents.some((item) => item.map.id === mapId)) return;
    const previous = this.state.canvasPresentations.get(mapId);
    this.update({ canvasPresentations: new Map(this.state.canvasPresentations).set(mapId, {
      camera: boundedCamera(camera), offsets: previous?.offsets ?? new Map(),
    }) }, false);
  }

  moveCanvasNode(mapId: string, nodeId: string, offset: Point): void {
    if (!this.state.library?.documents.find((item) => item.map.id === mapId)?.map.nodes.some((node) => node.id === nodeId)) {
      this.update({ error: 'This node is no longer available. Its presentation position was not changed.' });
      return;
    }
    const previous = this.state.canvasPresentations.get(mapId);
    const offsets = new Map(previous?.offsets);
    const next = boundedOffset(offset);
    if (next.x === 0 && next.y === 0) offsets.delete(nodeId);
    else offsets.set(nodeId, next);
    this.update({ canvasPresentations: new Map(this.state.canvasPresentations).set(mapId, {
      camera: previous?.camera ?? null, offsets,
    }) }, false);
  }

  applyReviewedDraft(mapId: string, nodeId: string, reviewed: NodeDraft, fingerprint: string): boolean {
    const document = this.state.library?.documents.find((item) => item.map.id === mapId);
    if (this.getDraft(mapId, nodeId) !== reviewed ||
      !document?.map.nodes.some((item) => item.id === nodeId) || nodeFingerprint(document, nodeId) !== fingerprint) {
      this.update({ error: 'The draft comparison changed. Review the latest fields before confirming. Your typing has been kept.' });
      return false;
    }
    return this.applyDraft(mapId, nodeId, true);
  }

  resetDraft(mapId: string, nodeId: string): void {
    if (this.appliedDrafts.has(draftKey(mapId, nodeId))) {
      this.update({ error: 'Save the applied changes before resetting their recovery draft.' });
      return;
    }
    const document = this.state.library?.documents.find((item) => item.map.id === mapId);
    if (!document?.map.nodes.some((node) => node.id === nodeId)) return;
    const key = draftKey(mapId, nodeId);
    this.recovery.remove(mapId, nodeId);
    const retainedDraftKeys = new Set(this.state.retainedDraftKeys);
    retainedDraftKeys.delete(key);
    this.update({ drafts: new Map(this.state.drafts).set(key, { mapId, nodeId, draft: createNodeDraft(document, nodeId) }), retainedDraftKeys });
  }

  discardDraft(mapId: string, nodeId: string): void {
    if (this.appliedDrafts.has(draftKey(mapId, nodeId))) {
      this.update({ error: 'Save the applied changes before discarding their recovery draft.' });
      return;
    }
    this.recovery.remove(mapId, nodeId);
    const drafts = new Map(this.state.drafts);
    const key = draftKey(mapId, nodeId);
    drafts.delete(key);
    const retainedDraftKeys = new Set(this.state.retainedDraftKeys);
    retainedDraftKeys.delete(key);
    this.update({ drafts, retainedDraftKeys });
  }

  applyDraft(mapId: string, nodeId: string, overwrite = false): boolean {
    const draft = this.getDraft(mapId, nodeId);
    const document = this.state.library?.documents.find((item) => item.map.id === mapId);
    if (!draft || !document) {
      this.update({ error: 'The original map or node is no longer available. Any retained draft is in the recovery section.' });
      return false;
    }
    if (!overwrite && draft.base !== nodeFingerprint(document, nodeId)) {
      this.update({ error: 'Saved content changed. Review your draft and explicitly confirm replacing the saved fields.' });
      return false;
    }
    try {
      const edit = draftEdit(draft);
      const before = this.available();
      const library = editNode(before, mapId, nodeId, edit);
      this.recordHistory(before, library, 'Apply node fields');
      const next = library.documents.find((item) => item.map.id === mapId);
      if (!next) throw new Error('This map is no longer available. Your draft has been kept.');
      const key = draftKey(mapId, nodeId);
      const previous = this.appliedDrafts.get(key);
      this.appliedDrafts.set(key, {
        entry: { mapId, nodeId, draft: previous ? {
          ...draft, original: previous.entry.draft.original, base: previous.entry.draft.base,
        } : draft },
      });
      this.setLibrary(library);
      this.update({
        drafts: new Map(this.state.drafts).set(key, { mapId, nodeId, draft: createNodeDraft(next, nodeId) }),
        expandedNodes: new Map(this.state.expandedNodes).set(mapId, visibleDepth(next, this.state.expandedNodes.get(mapId) ?? [], nodeId, Number(draft.fields.depth))),
      });
      void this.save();
      return true;
    } catch (error) {
      this.update({ error: errorMessage(error, 'The draft could not be applied. It has been kept.') });
      return false;
    }
  }

  toggleNode(nodeId: string): void {
    const mapId = this.currentDocument()?.map.id;
    if (!mapId) return;
    const expanded = this.state.expandedNodes.get(mapId) ?? [];
    this.update({ expandedNodes: new Map(this.state.expandedNodes).set(mapId, expanded.includes(nodeId) ? expanded.filter((id) => id !== nodeId) : [...expanded, nodeId]) });
  }

  toggleWorld(mapId: string): void {
    this.update({ expandedWorlds: this.state.expandedWorlds.includes(mapId) ? this.state.expandedWorlds.filter((id) => id !== mapId) : [...this.state.expandedWorlds, mapId] });
  }

  async createMap(topic: string, generateInitial = false, source?: { mapId: string; nodeId: string }): Promise<void> {
    try {
      const id = this.ports.newId();
      const document = createTopicMap(id, this.ports.newId(), topic);
      const before = this.available();
      let library = addMap(before, document);
      if (source) library = linkMaps(library, { sourceMapId: source.mapId, sourceNodeId: source.nodeId, targetMapId: id });
      else if (this.state.collectionId) library = addCollectionMember(library, this.state.collectionId, id);
      this.recordHistory(before, library, source ? 'Create linked world' : 'Create map');
      this.setLibrary(library);
      if (source && this.state.path?.steps.at(-1)?.mapId === source.mapId) this.followWorld(source.nodeId);
      else this.openWorld(id);
      const saved = await this.save();
      const root = document.map.nodes[0];
      if (saved && generateInitial && root) await this.generate(id, root.id, 'expand');
    } catch (error) {
      this.update({ error: errorMessage(error, 'The map could not be created. Your library has been kept.') });
    }
  }

  renameMap(mapId: string, title: string): void { this.change('Rename map', (library) => renameMap(library, mapId, title)); }
  deleteMap(mapId: string): void { this.change('Delete map', (library) => removeMap(library, mapId)); }
  createCollection(title: string): void { this.change('Create collection', (library) => createCollection(library, this.ports.newId(), title)); }
  renameCollection(id: string, title: string): void { this.change('Rename collection', (library) => renameCollection(library, id, title)); }
  deleteCollection(id: string): void { this.change('Delete collection', (library) => removeCollection(library, id)); }
  setMembership(collectionId: string, mapId: string, member: boolean): void {
    this.change(member ? 'Add collection membership' : 'Remove collection membership', (library) => member ? addCollectionMember(library, collectionId, mapId) : removeCollectionMember(library, collectionId, mapId));
  }
  addNode(mapId: string, parentId: string | null, text: string): string | null {
    let id = '';
    if (!this.change('Add node', (library) => {
      id = this.ports.newId();
      return addNode(library, mapId, { id, parentId, text });
    })) return null;
    this.selectNode(id);
    return id;
  }
  quickAddNode(mapId: string, nodeId: string, relation: 'child' | 'sibling'): string | null {
    const node = this.state.library?.documents.find((item) => item.map.id === mapId)?.map.nodes.find((item) => item.id === nodeId);
    if (!node || this.currentDocument()?.map.id !== mapId) {
      this.update({ error: 'Select an available node in this world before adding a thought.' });
      return null;
    }
    return this.addNode(mapId, relation === 'child' ? nodeId : node.parentId, '');
  }
  reparent(mapId: string, nodeId: string, parentId: string | null): void {
    if (this.change('Move subtree', (library) => reparentNode(library, mapId, nodeId, parentId))) this.selectNode(nodeId);
  }
  deleteNode(mapId: string, nodeId: string): void { this.change('Delete subtree', (library) => removeNode(library, mapId, nodeId)); }
  linkWorld(mapId: string, nodeId: string, targetMapId: string): void { this.change('Attach world link', (library) => linkMaps(library, { sourceMapId: mapId, sourceNodeId: nodeId, targetMapId })); }
  detachWorld(mapId: string, nodeId: string): void { this.change('Detach world link', (library) => unlinkMap(library, mapId, nodeId)); }

  private remapHistoryState(identities: IdentityRemapping, library: MapLibrary): Partial<WorkspaceState> {
    const drafts = new Map(this.state.drafts);
    const retainedDraftKeys = new Set(this.state.retainedDraftKeys);
    for (const [key, entry] of this.state.drafts) {
      const next = remapHistoryNode(identities, entry.mapId, entry.nodeId);
      if (next.mapId === entry.mapId && next.nodeId === entry.nodeId) continue;
      const nextKey = draftKey(next.mapId, next.nodeId);
      const applied = this.appliedDrafts.get(key);
      const draft = applied ? { ...entry.draft,
        original: applied.entry.draft.original, base: applied.entry.draft.base,
      } : entry.draft;
      // Keep the old orphan copy until the user explicitly discards its recovery entry.
      drafts.set(key, { ...entry, draft });
      drafts.set(nextKey, { ...next, draft });
      if (isRecoverableDraft(entry, this.state) || applied) {
        retainedDraftKeys.add(key);
        retainedDraftKeys.add(nextKey);
      }
    }
    const selectedNodes = new Map([...this.state.selectedNodes].map(([mapId, nodeId]) => {
      const next = remapHistoryNode(identities, mapId, nodeId);
      return [next.mapId, next.nodeId] as const;
    }));
    for (const [mapId, nodeId] of selectedNodes) {
      const document = library.documents.find((item) => item.map.id === mapId);
      const key = draftKey(mapId, nodeId);
      if (document?.map.nodes.some((node) => node.id === nodeId) && !drafts.has(key)) {
        drafts.set(key, { mapId, nodeId, draft: createNodeDraft(document, nodeId) });
      }
    }
    const expandedNodes = new Map([...this.state.expandedNodes].map(([mapId, ids]) => [
      identities.maps.get(mapId) ?? mapId, ids.map((id) => remapHistoryNode(identities, mapId, id).nodeId),
    ] as const));
    const rememberedPath = this.navigationMemory;
    const previousPath = rememberedPath ?? this.state.path;
    const path = previousPath ? { steps: previousPath.steps.map((step, index) => ({
      mapId: identities.maps.get(step.mapId) ?? step.mapId,
      viaNodeId: step.viaNodeId === null ? null :
        remapHistoryNode(identities, previousPath.steps[index - 1]!.mapId, step.viaNodeId).nodeId,
    })) } : null;
    this.navigationMemory = rememberedPath ? path : null;
    return { drafts, retainedDraftKeys, selectedNodes, expandedNodes, path,
      collectionId: this.state.collectionId === null ? null : identities.collections?.get(this.state.collectionId) ?? this.state.collectionId,
      page: rememberedPath && path && this.state.page !== 'settings' ? 'world' : this.state.page,
      expandedWorlds: this.state.expandedWorlds.map((id) => identities.maps.get(id) ?? id) };
  }

  private historyAction(direction: 'undo' | 'redo'): boolean {
    try {
      if (this.state.generation) throw new Error('Finish or cancel generation before using Undo/Redo. Typed drafts are retained.');
      const library = this.available();
      if (!this.history) throw new Error('Session history is not initialized.');
      const result = applyMapHistory(this.history, library, direction, () => this.ports.newId(), [...this.observedIdentities]);
      this.history = result.history;
      this.setLibrary(result.library, {
        ...this.remapHistoryState(result.identities, result.library), proposals: new Map(),
        generation: null, generationStatus: null, historyNotice: null,
      });
      void this.save();
      return true;
    } catch (error) {
      this.update({ error: errorMessage(error, 'Undo/Redo could not be applied. Local content and recovery drafts are retained.') });
      return false;
    }
  }

  readonly undo = (): boolean => this.historyAction('undo');
  readonly redo = (): boolean => this.historyAction('redo');

  private isCurrentGeneration(request: GenerationRequest): boolean {
    return this.state.generation === request;
  }

  private protectUnappliedDrafts(library: MapLibrary, plan: GenerationPlan): void {
    const document = library.documents.find((item) => item.map.id === plan.request.mapId);
    if (!document) return;
    const liveIds = new Set(document.map.nodes.map((node) => node.id));
    const dirtyIds = new Set([...this.state.drafts.values()]
      .filter((entry) => entry.mapId === document.map.id && liveIds.has(entry.nodeId) &&
        isRecoverableDraft(entry, { library, retainedDraftKeys: this.state.retainedDraftKeys }))
      .map((entry) => entry.nodeId));
    if (dirtyIds.size === 0) return;
    for (const change of plan.changes) {
      if (!plan.automaticNodeIds.includes(change.nodeId)) continue;
      const current = document.map.nodes.find((node) => node.id === change.nodeId);
      if (current && change.kind === 'upsert' && current.text === change.text && current.parentId === change.parentId &&
        document.nodeMetadata.find((item) => item.nodeId === change.nodeId)?.description === change.description) continue;
      const structural = current && (change.kind === 'remove' || change.parentId !== current.parentId);
      const unaffected = structural ? new Set(parentChoices(document, change.nodeId).map((node) => node.id)) : null;
      if (dirtyIds.has(change.nodeId) || (unaffected && [...dirtyIds].some((id) => !unaffected.has(id)))) {
        throw new Error('AI results were not applied because an automatic change affects an unapplied node draft. Your saved content and drafts are intact. Apply or reset those drafts, then generate again to review protected edits as proposals.');
      }
    }
  }

  async generate(mapId: string, nodeId: string, mode: GenerationMode): Promise<void> {
    if (this.state.generation || this.state.proposals.has(mapId)) {
      this.update({ error: 'Finish or cancel the current generation, and review or dismiss proposals before generating again.' });
      return;
    }
    let request: GenerationRequest | null = null;
    try {
      const draft = this.state.drafts.get(draftKey(mapId, nodeId));
      if (draft && isRecoverableDraft(draft, this.state)) throw new Error('Apply the selected node draft before generating.');
      const before = this.available();
      const begun = beginGeneration(before, mapId, nodeId, mode);
      if (!this.history) throw new Error('Session history is not initialized.');
      this.history = advanceMapHistory(this.history, before, begun.library);
      request = begun.request;
      this.setLibrary(begun.library);
      this.update({ generation: request, generationStatus: 'Saving generation context…' });
      if (!await this.save()) throw new Error('Generation was not sent because saving failed. Your content has been kept.');
      if (!this.isCurrentGeneration(request)) return;
      this.update({ generationStatus: 'Waiting for your AI provider… You can keep editing drafts.' });
      const changes = await this.ports.generate(request);
      if (!this.isCurrentGeneration(request)) return;
      if (this.saveTask && !await this.saveTask) throw new Error('AI results were not applied because saving your current work failed. Retry saving, then generate again.');
      if (!this.isCurrentGeneration(request)) return;
      const current = this.available();
      const plan = planGeneration(current, request, changes);
      this.protectUnappliedDrafts(current, plan);
      const result = applyGenerationPlan(current, plan);
      this.recordHistory(current, result.library, 'Apply automatic AI content');
      this.setLibrary(result.library);
      const proposals = new Map(this.state.proposals);
      if (result.pendingConflicts) proposals.set(mapId, { pending: result.pendingConflicts, selectedIds: [] });
      const generatedDocument = result.library.documents.find((document) => document.map.id === mapId);
      this.update({
        proposals, generation: null,
        expandedNodes: generatedDocument
          ? new Map(this.state.expandedNodes).set(mapId, visibleDepth(generatedDocument, this.state.expandedNodes.get(mapId) ?? [], nodeId, request.requestedDepth))
          : this.state.expandedNodes,
        generationStatus: result.pendingConflicts ? 'Safe AI changes applied locally. Protected content is waiting for your review.' : 'AI generation applied locally.',
      });
      await this.save();
    } catch (error) {
      if (request && !this.isCurrentGeneration(request)) return;
      this.update({ generation: null, generationStatus: null, error: errorMessage(error, 'Generation failed. Your existing content and drafts have been kept.') });
    }
  }

  async cancelGeneration(): Promise<void> {
    const request = this.state.generation;
    if (!request) return;
    this.update({ generation: null, generationStatus: 'Generation canceled. Existing content and drafts are unchanged.' });
    try { await this.ports.cancel(request.mapId, request.sequence); }
    catch (error) { this.update({ error: errorMessage(error, 'The provider could not confirm cancellation. Any late result will be ignored.') }); }
  }

  toggleProposal(mapId: string, nodeId: string): void {
    const entry = this.state.proposals.get(mapId);
    if (!entry) return;
    const selectedIds = entry.selectedIds.includes(nodeId) ? entry.selectedIds.filter((id) => id !== nodeId) : [...entry.selectedIds, nodeId];
    this.update({ proposals: new Map(this.state.proposals).set(mapId, { ...entry, selectedIds }) });
  }

  approveProposals(mapId: string): boolean {
    const entry = this.state.proposals.get(mapId);
    if (!entry) return false;
    if (!this.change('Apply selected AI proposals', (library) => approveGenerationConflicts(library, entry.pending, entry.selectedIds))) return false;
    this.dismissProposals(mapId);
    return true;
  }

  dismissProposals(mapId: string): void {
    const proposals = new Map(this.state.proposals);
    proposals.delete(mapId);
    this.update({ proposals });
  }
}
