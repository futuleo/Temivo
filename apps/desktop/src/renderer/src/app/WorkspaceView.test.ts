import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { addNode, createMapLibrary, createTopicMap, editNode } from '@temivo/core';
import { App } from './index';
import { createNodeDraft, isDraftDirty } from '../entities/map';
import { DesktopPortError, Workspace } from './workspace';
import { protectWorkspaceClose } from './workspace-close';
import type { WorkspacePorts } from './workspace';
import { WorkspaceView } from './WorkspaceView';
import type { DesktopApi, RecoveryEntry, RecoverySnapshot } from '../../../shared/desktop-api';
import type { ProviderSettingsProps } from '../features/provider-settings';

const settings: ProviderSettingsProps = {
  fields: { provider: 'openai-compatible', endpoint: '', model: '', keyAction: 'keep', apiKey: '' },
  hasStoredKey: false, loaded: true, loading: false, dirty: false, saving: false, error: null, status: null,
  onChange: vi.fn(), onSave: vi.fn(), onRetryLoad: vi.fn(),
};

describe('assembled application presentation without a DOM or running app', () => {
  it.each(['Applied B', 'Remote D'])('offers explicit comparison/apply for a restored baseline-equal draft over %s', async (text) => {
    const initial = editNode(createMapLibrary([createTopicMap('one', 'root', 'Original A')]), 'one', 'root', {
      description: 'Description A', context: { instructions: 'Instructions A', detail: 'detailed', depth: 7 },
    });
    const original = createNodeDraft(initial.documents[0]!, 'root');
    const library = editNode(initial, 'one', 'root', {
      text, description: 'Changed description',
      context: { instructions: 'Changed instructions', detail: 'brief', depth: 3 },
    });
    let checkpoint: RecoverySnapshot = { revision: 1, entries: [{ mapId: 'one', nodeId: 'root', draft: original }] };
    const ports: WorkspacePorts = {
      load: async () => ({ library, revision: 2 }), save: vi.fn(),
      loadDrafts: async () => checkpoint,
      saveDrafts: vi.fn<WorkspacePorts['saveDrafts']>(async (entries, revision) => {
        expect(revision).toBe(checkpoint.revision);
        checkpoint = { entries, revision: revision + 1 };
        return checkpoint;
      }),
      generate: vi.fn(), cancel: vi.fn(), newId: () => 'unused',
    };
    const workspace = new Workspace(ports);
    await workspace.initialize();
    workspace.openWorld('one');
    expect(isDraftDirty(workspace.getDraft('one', 'root')!)).toBe(false);
    const html = renderToStaticMarkup(createElement(WorkspaceView, { workspace, settings, aiReady: true }));
    expect(html).toContain('Unapplied node drafts (1)');
    expect(html).toContain('Saved content changed while you were editing');
    expect(html).toMatch(/<button type="submit" class="primary">Apply my draft/);
    expect(html).not.toContain('>Applied fields</span>');
    expect(html).toContain('Original A');
    expect(html).toContain('Description A');
    expect(html).toContain('Instructions A');
    await workspace.generate('one', 'root', 'refresh');
    expect(ports.generate).not.toHaveBeenCalled();
    expect(ports.save).not.toHaveBeenCalled();
    expect(workspace.getSnapshot().library).toBe(library);
    expect(workspace.getDraft('one', 'root')).toEqual(original);
    expect(await workspace.flushDraftRecovery()).toBe(true);
    expect(checkpoint.entries[0]?.draft).toEqual(original);
    expect(workspace.applyDraft('one', 'root')).toBe(false);
    expect(workspace.getSnapshot().library).toBe(library);
    vi.mocked(ports.saveDrafts).mockRejectedValueOnce(new DesktopPortError('STORAGE_ERROR', 'Reset checkpoint failed.'));
    workspace.resetDraft('one', 'root');
    expect(await workspace.flushDraftRecovery()).toBe(false);
    expect(checkpoint.entries[0]?.draft).toEqual(original);
    expect(workspace.getSnapshot().recovery.retained[0]?.draft).toEqual(original);
    expect(workspace.hasUnbackedDrafts()).toBe(true);
    await workspace.retryDraftRecovery();
    expect(await workspace.flushDraftRecovery()).toBe(true);
    expect(checkpoint.entries).toEqual([]);
    expect(workspace.getSnapshot().recovery.retained).toEqual([]);
    expect(workspace.hasUnbackedDrafts()).toBe(false);
    expect(workspace.getDraft('one', 'root')).toEqual(createNodeDraft(library.documents[0]!, 'root'));
    expect(workspace.getSnapshot().library).toBe(library);
  });

  it('shows acknowledged baseline-equal orphan fields and comparison baseline after source deletion and reopen', async () => {
    let library = editNode(createMapLibrary([createTopicMap('one', 'root', 'Original A')]), 'one', 'root', {
      description: 'Original description A',
      context: { instructions: 'Original instructions A', detail: 'detailed', depth: 7 },
    });
    let libraryRevision = 0;
    let checkpoint: RecoverySnapshot = { revision: 0, entries: [] };
    const ports: WorkspacePorts = {
      load: async () => ({ library, revision: libraryRevision }),
      save: vi.fn<WorkspacePorts['save']>()
        .mockRejectedValueOnce(new DesktopPortError('STORAGE_ERROR', 'Library write failed.'))
        .mockImplementation(async (next, expected) => {
          expect(expected).toBe(libraryRevision);
          library = next;
          return { library, revision: ++libraryRevision };
        }),
      loadDrafts: async () => checkpoint,
      saveDrafts: vi.fn<WorkspacePorts['saveDrafts']>(async (entries, revision) => {
        expect(revision).toBe(checkpoint.revision);
        checkpoint = { entries, revision: revision + 1 };
        return checkpoint;
      }),
      generate: vi.fn(), cancel: vi.fn(), newId: () => 'unused',
    };
    const workspace = new Workspace(ports);
    await workspace.initialize();
    workspace.openWorld('one');
    const original = workspace.getDraft('one', 'root')!;
    workspace.changeDraft('one', 'root', { ...original.fields, text: 'Applied B' });
    workspace.applyDraft('one', 'root');
    expect(await workspace.save()).toBe(false);
    workspace.changeDraft('one', 'root', original.fields);
    expect(await workspace.flushDraftRecovery()).toBe(true);
    workspace.deleteMap('one');
    expect(await workspace.save()).toBe(true);
    expect(await workspace.flushDraftRecovery()).toBe(true);
    const reopened = new Workspace(ports);
    await reopened.initialize();
    const html = renderToStaticMarkup(createElement(WorkspaceView, { workspace: reopened, settings, aiReady: false }));
    expect(html).toContain('Unapplied node drafts (1)');
    for (const value of ['Original A', 'Original description A', 'Original instructions A', 'Depth: 7', 'detail: detailed', 'no longer present', 'Comparison fingerprint']) {
      expect(html).toContain(value);
    }
    expect(reopened.getDraft('one', 'root')).toEqual(original);
    expect(checkpoint.entries[0]?.draft).toEqual(original);
    expect(library.documents).toEqual([]);
    expect(ports.generate).not.toHaveBeenCalled();
    const listeners = new Set<(event: { preventDefault(): void; returnValue: unknown }) => void>();
    const cleanup = protectWorkspaceClose({
      addEventListener: (_type, listener) => { listeners.add(listener); },
      removeEventListener: (_type, listener) => { listeners.delete(listener); },
    }, reopened, () => false);
    const close = () => {
      const event = { preventDefault: vi.fn(), returnValue: null as unknown };
      for (const listener of listeners) listener(event);
      return event.preventDefault;
    };
    expect(close()).not.toHaveBeenCalled();
    vi.mocked(ports.saveDrafts).mockRejectedValueOnce(new DesktopPortError('STORAGE_ERROR', 'Draft removal failed.'));
    reopened.discardDraft('one', 'root');
    expect(await reopened.flushDraftRecovery()).toBe(false);
    expect(reopened.getSnapshot().recovery.retained[0]?.draft).toEqual(original);
    expect(checkpoint.entries[0]?.draft).toEqual(original);
    expect(close()).toHaveBeenCalledOnce();
    const retained = renderToStaticMarkup(createElement(WorkspaceView, { workspace: reopened, settings, aiReady: false }));
    for (const value of ['Original A', 'Original description A', 'Original instructions A', 'Comparison fingerprint', 'Retry draft backup']) {
      expect(retained).toContain(value);
    }
    await reopened.retryDraftRecovery();
    expect(await reopened.flushDraftRecovery()).toBe(true);
    expect(checkpoint.entries).toEqual([]);
    expect(close()).not.toHaveBeenCalled();
    cleanup();
    const discarded = new Workspace(ports);
    await discarded.initialize();
    expect(discarded.getDraft('one', 'root')).toBeUndefined();
    expect(library.documents).toEqual([]);
  });
  it.each(['constructor', 'toString', '__proto__'])('server-renders a loaded world and its proposals for the valid map/node ID %s', async (id) => {
    const library = addNode(createMapLibrary([createTopicMap(id, id, `World ${id}`)]), id, {
      id: 'manual', parentId: id, text: 'Protected branch',
    });
    let revision = 0;
    let saved = library;
    const workspace = new Workspace({
      loadDrafts: async () => ({ revision: 0, entries: [] }),
      saveDrafts: async (entries, revision) => ({ entries, revision: revision + 1 }),
      load: async () => ({ library: saved, revision }),
      save: async (value) => {
        saved = value;
        return { library: saved, revision: ++revision };
      },
      generate: async () => [{ kind: 'upsert', nodeId: 'manual', parentId: id, text: 'Suggested branch', description: '' }],
      cancel: async () => undefined,
      newId: () => 'unused',
    });
    await workspace.initialize();
    workspace.openWorld(id);
    const before = renderToStaticMarkup(createElement(WorkspaceView, { workspace, settings, aiReady: true }));
    expect(before).toContain(`World ${id}`);
    expect(before).toContain('Node details');
    await workspace.generate(id, id, 'refresh');
    const after = renderToStaticMarkup(createElement(WorkspaceView, { workspace, settings, aiReady: true }));
    expect(after).toContain('Review AI proposals');
    expect(after).toContain('Suggested branch');
    workspace.showLibrary();
    expect(renderToStaticMarkup(createElement(WorkspaceView, { workspace, settings, aiReady: true }))).toContain('Review proposals');
    await workspace.reloadSaved();
    workspace.openWorld(id);
    expect(renderToStaticMarkup(createElement(WorkspaceView, { workspace, settings, aiReady: true }))).toContain('Node details');
    await workspace.generate(id, id, 'refresh');
    expect(renderToStaticMarkup(createElement(WorkspaceView, { workspace, settings, aiReady: true }))).toContain('Review AI proposals');
  });

  it('connects the actual root entry without making IPC or provider calls during server rendering', () => {
    const api: DesktopApi = {
      files: { openBackup: vi.fn(), saveExport: vi.fn() },
      drafts: { load: vi.fn(), save: vi.fn() },
      maps: {
        loadLibrary: vi.fn(), saveLibrary: vi.fn(), list: vi.fn(), get: vi.fn(), save: vi.fn(),
        delete: vi.fn(), getLinks: vi.fn(), link: vi.fn(), unlink: vi.fn(),
      },
      ai: { getSettings: vi.fn(), updateSettings: vi.fn(), generate: vi.fn(), cancelGeneration: vi.fn() },
      platform: 'fixture',
      versions: { electron: 'fixture', chrome: 'fixture', node: 'fixture' },
    };
    const html = renderToStaticMarkup(createElement(App, { api }));
    expect(html).toContain('Opening your worlds');
    expect(api.maps.loadLibrary).not.toHaveBeenCalled();
    expect(api.maps.saveLibrary).not.toHaveBeenCalled();
  });

  it('keeps unsaved-node recovery accessible across library and world views', async () => {
    const library = createMapLibrary([createTopicMap('one', 'root', 'My world')]);
    const workspace = new Workspace({
      loadDrafts: async () => ({ revision: 0, entries: [] }),
      saveDrafts: async (entries, revision) => ({ entries, revision: revision + 1 }),
      load: async () => ({ library, revision: 1 }),
      save: async (value) => ({ library: value, revision: 2 }),
      generate: vi.fn(async () => []),
      cancel: vi.fn(async () => undefined),
      newId: () => 'unused',
    });
    await workspace.initialize();
    workspace.openWorld('one');
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Keep my draft' });
    workspace.showLibrary();
    const html = renderToStaticMarkup(createElement(WorkspaceView, { workspace, settings, aiReady: false }));
    expect(html).toContain('Unapplied node drafts (1)');
    expect(html).toContain('Keep my draft');
    expect(html).toContain('Continue editing');
    workspace.openWorld('one');
    const world = renderToStaticMarkup(createElement(WorkspaceView, { workspace, settings, aiReady: false }));
    expect(world).toContain('Visited worlds');
    expect(world).toContain('Keep my draft');
    expect(world).toContain('AI is not configured');
  });

  it('prioritizes the actual world canvas while retaining hidden navigation, editor and unapplied drafts', async () => {
    const library = createMapLibrary([createTopicMap('one', 'root', 'Thinking space')]);
    const ports = {
      loadDrafts: vi.fn(async () => ({ revision: 0, entries: [] })),
      saveDrafts: vi.fn(async (entries: readonly RecoveryEntry[], revision: number) => ({ entries, revision: revision + 1 })),
      load: vi.fn(async () => ({ library, revision: 1 })),
      save: vi.fn(async (value) => ({ library: value, revision: 2 })),
      generate: vi.fn(async () => []), cancel: vi.fn(async () => undefined), newId: () => 'unused',
    };
    const workspace = new Workspace(ports);
    await workspace.initialize();
    workspace.openWorld('one');
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, description: 'Retained while hidden' });
    const world = renderToStaticMarkup(createElement(WorkspaceView, { workspace, settings, aiReady: false }));
    expect(world).toContain('world-shell navigation-closed');
    expect(world).toMatch(/class="navigation-region" hidden=""/);
    expect(world).toMatch(/aria-label="Selected node inspector" hidden=""/);
    expect(world).toContain('Mind map canvas: Thinking space');
    expect(world).toContain('data-canvas-node="root"');
    expect(world).toContain('Retained while hidden');
    expect(world).toContain('Unapplied draft');
    expect(world).toContain('Navigation');
    expect(world).toContain('Node details');
    expect(world).toContain('Settings');
    expect(ports.save).not.toHaveBeenCalled();
    expect(ports.generate).not.toHaveBeenCalled();
    workspace.showLibrary();
    const page = renderToStaticMarkup(createElement(WorkspaceView, { workspace, settings, aiReady: false }));
    expect(page).not.toContain('navigation-closed');
    expect(page).not.toMatch(/class="navigation-region" hidden=""/);
  });

  it('renders actual backed-up, failed-removal and orphan recovery states without saving provider-form keys', async () => {
    const library = createMapLibrary([createTopicMap('one', 'root', 'Saved topic')]);
    let checkpoint: RecoverySnapshot = { revision: 0, entries: [] };
    const saveDrafts = vi.fn<WorkspacePorts['saveDrafts']>(async (entries, revision) => {
      checkpoint = { entries, revision: revision + 1 };
      return checkpoint;
    });
    const workspace = new Workspace({
      load: async () => ({ library, revision: 0 }), save: vi.fn(),
      loadDrafts: async () => checkpoint, saveDrafts, generate: vi.fn(), cancel: vi.fn(), newId: () => 'unused',
    });
    await workspace.initialize();
    workspace.openWorld('one');
    workspace.changeDraft('one', 'root', {
      text: 'Node draft', description: 'Node description', instructions: 'Node instructions', detail: 'detailed', depth: '2',
    });
    await workspace.flushDraftRecovery();
    const provider = { ...settings, dirty: true, fields: { ...settings.fields, apiKey: 'synthetic-provider-form-secret' } };
    const render = () => renderToStaticMarkup(createElement(WorkspaceView, { workspace, settings: provider, aiReady: false }));
    expect(render()).toContain('Node draft recovery is backed up on this device');
    expect(render()).not.toContain('not stored across app restarts');
    expect(JSON.stringify(checkpoint)).not.toMatch(/apiKey|synthetic-provider-form-secret|keyAction/);
    saveDrafts.mockRejectedValueOnce(new Error('fixture failure'));
    workspace.resetDraft('one', 'root');
    await workspace.flushDraftRecovery();
    expect(render()).toContain('Draft removal not yet backed up: Node draft');
    expect(render()).toContain('Previous AI instructions');
    expect(render()).toContain('Node instructions');
    expect(render()).toContain('Retry draft backup');
    await workspace.retryDraftRecovery();
    await workspace.flushDraftRecovery();
    expect(render()).not.toContain('Draft removal not yet backed up');
  });

  it('renders full competing checkpoint fields and explicit reconciliation rather than silent overwrite', async () => {
    const library = createMapLibrary([createTopicMap('one', 'root', 'Saved topic')]);
    let checkpoint: RecoverySnapshot = { revision: 0, entries: [] };
    const ports = {
      load: async () => ({ library, revision: 0 }), save: vi.fn(),
      loadDrafts: async () => checkpoint,
      saveDrafts: async (entries: readonly RecoveryEntry[], revision: number) => {
        if (revision !== checkpoint.revision) throw new DesktopPortError('VERSION_CONFLICT', 'compare');
        checkpoint = { entries, revision: revision + 1 };
        return checkpoint;
      },
      generate: vi.fn(), cancel: vi.fn(), newId: () => 'unused',
    };
    const first = new Workspace(ports);
    const second = new Workspace(ports);
    await Promise.all([first.initialize(), second.initialize()]);
    first.openWorld('one');
    second.openWorld('one');
    first.changeDraft('one', 'root', { text: 'Stored text', description: 'Stored description', instructions: 'Stored instructions', depth: '9', detail: 'detailed' });
    await first.flushDraftRecovery();
    second.changeDraft('one', 'root', { text: 'Local text', description: 'Local description', instructions: 'Local instructions', depth: 'unfinished', detail: 'brief' });
    await second.flushDraftRecovery();
    await second.retryDraftRecovery();
    const html = renderToStaticMarkup(createElement(WorkspaceView, { workspace: second, settings, aiReady: false }));
    for (const text of ['Stored text', 'Stored description', 'Stored instructions', 'Local text', 'Local description', 'Local instructions', 'unfinished', 'Keep this window', 'Use stored versions']) {
      expect(html).toContain(text);
    }
    expect(ports.save).not.toHaveBeenCalled();
  });
});
