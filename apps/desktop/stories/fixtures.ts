import { fn } from 'storybook/test';
import { addNode, createMapLibrary, createTopicMap, editNode, linkMaps } from '@temivo/core';
import type { GenerationChange, MapLibrary } from '@temivo/core';
import type { DesktopApi, DesktopResult, LibrarySnapshot, RecoveryEntry, RecoverySnapshot } from '../src/shared/desktop-api';
import { createWorkspacePorts } from '../src/renderer/src/app/desktop-ports';
import { Workspace } from '../src/renderer/src/app/workspace';
import type { ProviderSettingsProps } from '../src/renderer/src/features/provider-settings';

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

export function libraryFixture(): MapLibrary {
  let library = createMapLibrary([
    createTopicMap('one', 'root', 'First world'),
    createTopicMap('two', 'root', 'Second world'),
  ]);
  library = addNode(library, 'one', { id: 'branch', parentId: 'root', text: 'Protected branch' });
  library = addNode(library, 'one', { id: 'leaf', parentId: 'branch', text: 'Saved leaf' });
  library = editNode(library, 'one', 'root', {
    description: 'Original description',
    context: { instructions: 'Original instructions', detail: 'detailed', depth: 2 },
  });
  return linkMaps(library, { sourceMapId: 'one', sourceNodeId: 'branch', targetMapId: 'two' });
}

function forbidden(operation: string): never {
  throw new Error(`Unexpected fixture operation: ${operation}`);
}

export function deniedApi(deny: (operation: string) => never = forbidden): DesktopApi {
  return {
    platform: 'isolated-fixture',
    versions: { electron: 'not-running', chrome: 'browser-fixture', node: 'not-exposed' },
    maps: {
      loadLibrary: async () => deny('maps.loadLibrary'),
      saveLibrary: async () => deny('maps.saveLibrary'),
      list: async () => deny('maps.list'),
      get: async () => deny('maps.get'),
      save: async () => deny('legacy maps.save'),
      delete: async () => deny('legacy maps.delete'),
      getLinks: async () => deny('maps.getLinks'),
      link: async () => deny('legacy maps.link'),
      unlink: async () => deny('legacy maps.unlink'),
    },
    drafts: { load: async () => deny('drafts.load'), save: async () => deny('drafts.save') },
    ai: {
      getSettings: async () => deny('ai.getSettings'),
      updateSettings: async () => deny('ai.updateSettings'),
      generate: async () => deny('ai.generate'),
      cancelGeneration: async () => deny('ai.cancelGeneration'),
    },
  };
}

export function isolateRenderer(): () => void {
  const previousApi = Object.getOwnPropertyDescriptor(window, 'temivo');
  const previousFetch = window.fetch;
  const previousOpen = XMLHttpRequest.prototype.open;
  const violations: string[] = [];
  Object.defineProperty(window, 'temivo', { configurable: true, value: deniedApi((operation) => {
    violations.push(operation);
    return forbidden(operation);
  }) });
  window.fetch = async () => {
    violations.push('fetch');
    return forbidden('renderer fetch');
  };
  XMLHttpRequest.prototype.open = () => {
    violations.push('XMLHttpRequest');
    forbidden('renderer XMLHttpRequest');
  };
  return () => {
    if (previousApi) Object.defineProperty(window, 'temivo', previousApi);
    else Reflect.deleteProperty(window, 'temivo');
    window.fetch = previousFetch;
    XMLHttpRequest.prototype.open = previousOpen;
    if (violations.length) throw new Error(`Forbidden renderer operations: ${violations.join(', ')}`);
  };
}

export function settingsFixture(): ProviderSettingsProps {
  return {
    fields: { provider: 'openai-compatible', endpoint: '', model: '', keyAction: 'keep', apiKey: '' },
    hasStoredKey: false, dirty: false, loaded: true, loading: false, saving: false,
    error: null, status: null, onChange: fn(), onSave: fn(), onRetryLoad: fn(),
  };
}

export function memoryApi(initial = libraryFixture(), entries: readonly RecoveryEntry[] = []) {
  let library: LibrarySnapshot = { library: initial, revision: 0 };
  let recovery: RecoverySnapshot = { entries, revision: 0 };
  const api = deniedApi();
  const loadLibrary = fn(async (): Promise<DesktopResult<LibrarySnapshot>> => ({ ok: true, value: library }));
  const saveLibrary = fn(async (next: MapLibrary, expected: number): Promise<DesktopResult<LibrarySnapshot>> => {
    if (expected !== library.revision) return { ok: false, error: { code: 'VERSION_CONFLICT', message: 'Fixture library changed in another window.' } };
    library = { library: next, revision: expected + 1 };
    return { ok: true, value: library };
  });
  const loadDrafts = fn(async (): Promise<DesktopResult<RecoverySnapshot>> => ({ ok: true, value: recovery }));
  const saveDrafts = fn(async (next: readonly RecoveryEntry[], expected: number): Promise<DesktopResult<RecoverySnapshot>> => {
    if (expected !== recovery.revision) return { ok: false, error: { code: 'VERSION_CONFLICT', message: 'Fixture checkpoint changed in another window.' } };
    recovery = { entries: next, revision: expected + 1 };
    return { ok: true, value: recovery };
  });
  const generate = fn(async (): Promise<DesktopResult<readonly GenerationChange[]>> => ({
    ok: true, value: [
      { kind: 'upsert', nodeId: 'branch', parentId: 'root', text: 'Suggested branch', description: 'Suggested description' },
    ],
  }));
  const cancel = fn(async (): Promise<DesktopResult<null>> => ({ ok: true, value: null }));
  const fake: DesktopApi = {
    ...api,
    maps: { ...api.maps, loadLibrary, saveLibrary },
    drafts: { load: loadDrafts, save: saveDrafts },
    ai: { ...api.ai, generate, cancelGeneration: cancel },
  };
  return {
    api: fake, loadLibrary, saveLibrary, loadDrafts, saveDrafts, generate, cancel,
    library: () => library,
    recovery: () => recovery,
    remoteLibrary: (next: MapLibrary) => { library = { library: next, revision: library.revision + 1 }; },
    remoteDrafts: (next: readonly RecoveryEntry[]) => { recovery = { entries: next, revision: recovery.revision + 1 }; },
  };
}

export async function workspaceFixture(initial = libraryFixture(), entries: readonly RecoveryEntry[] = []) {
  const memory = memoryApi(initial, entries);
  let id = 0;
  const workspace = new Workspace(createWorkspacePorts(memory.api, () => `fixture-${++id}`));
  await workspace.initialize();
  if (initial.documents.some((document) => document.map.id === 'one')) workspace.openWorld('one');
  return { memory, workspace };
}
