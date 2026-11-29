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

interface IsolationScope {
  readonly violations: string[];
  previous: {
    readonly api: PropertyDescriptor | undefined;
    readonly fetch: typeof window.fetch;
    readonly open: typeof XMLHttpRequest.prototype.open;
  };
}

const isolationScopes: IsolationScope[] = [];

function forbidden(operation: string, violation = operation): never {
  isolationScopes.at(-1)?.violations.push(violation);
  throw new Error(`Unexpected fixture operation: ${operation}`);
}

export function deniedApi(): DesktopApi {
  return {
    files: { openBackup: async () => forbidden('files.openBackup'), saveExport: async () => forbidden('files.saveExport') },
    platform: 'isolated-fixture',
    versions: { electron: 'not-running', chrome: 'browser-fixture', node: 'not-exposed' },
    maps: {
      loadLibrary: async () => forbidden('maps.loadLibrary'),
      saveLibrary: async () => forbidden('maps.saveLibrary'),
      list: async () => forbidden('maps.list'),
      get: async () => forbidden('maps.get'),
      save: async () => forbidden('legacy maps.save'),
      delete: async () => forbidden('legacy maps.delete'),
      getLinks: async () => forbidden('maps.getLinks'),
      link: async () => forbidden('legacy maps.link'),
      unlink: async () => forbidden('legacy maps.unlink'),
    },
    drafts: { load: async () => forbidden('drafts.load'), save: async () => forbidden('drafts.save') },
    ai: {
      getSettings: async () => forbidden('ai.getSettings'),
      updateSettings: async () => forbidden('ai.updateSettings'),
      generate: async () => forbidden('ai.generate'),
      cancelGeneration: async () => forbidden('ai.cancelGeneration'),
    },
  };
}

export function isolateRenderer(): () => void {
  const scope: IsolationScope = {
    violations: [],
    previous: {
      api: Object.getOwnPropertyDescriptor(window, 'temivo'),
      fetch: window.fetch,
      open: XMLHttpRequest.prototype.open,
    },
  };
  isolationScopes.push(scope);
  let closed = false;
  Object.defineProperty(window, 'temivo', { configurable: true, value: deniedApi() });
  window.fetch = async () => forbidden('renderer fetch', 'fetch');
  XMLHttpRequest.prototype.open = () => forbidden('renderer XMLHttpRequest', 'XMLHttpRequest');
  return () => {
    if (closed) return;
    const index = isolationScopes.indexOf(scope);
    if (index < 0) throw new Error('The renderer isolation scope is not active.');
    const successor = isolationScopes[index + 1];
    closed = true;
    isolationScopes.splice(index, 1);
    if (successor) {
      // Keep the top guard installed and bypass retired wrappers when its successor closes.
      successor.previous = scope.previous;
    } else {
      const previous = scope.previous;
      if (previous.api) Object.defineProperty(window, 'temivo', previous.api);
      else Reflect.deleteProperty(window, 'temivo');
      window.fetch = previous.fetch;
      XMLHttpRequest.prototype.open = previous.open;
    }
    if (scope.violations.length) throw new Error(`Forbidden renderer operations: ${scope.violations.join(', ')}`);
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
