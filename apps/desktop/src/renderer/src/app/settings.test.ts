import { describe, expect, it, vi } from 'vitest';
import { Settings } from './settings';
import type { AiSettingsSummary as SettingsSummary } from '../../../shared/desktop-api';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const summary: SettingsSummary = {
  config: { provider: 'openai-compatible', endpoint: 'https://provider.invalid/v1', model: 'user-selected-model' },
  hasKey: true,
};

describe('settings draft state with injected metadata-only ports', () => {
  it('shares a pending load, reports a non-Error failure, and retries without replacing newer fields', async () => {
    const result = deferred<SettingsSummary>();
    const load = vi.fn().mockImplementationOnce(() => result.promise).mockResolvedValue(summary);
    const settings = new Settings({ load, save: vi.fn() });
    const first = settings.initialize();
    expect(settings.initialize()).toBe(first);
    settings.change({ ...settings.getSnapshot().fields, endpoint: 'https://draft.invalid/v2' });
    result.reject('fixture read failure');
    await first;
    expect(settings.getSnapshot()).toMatchObject({ loaded: false, loading: false, error: 'Settings could not be loaded. Your draft has been kept.' });
    await settings.initialize();
    expect(settings.getSnapshot().fields.endpoint).toBe('https://draft.invalid/v2');
    expect(settings.getSnapshot().fields.apiKey).toBe('');
    await settings.initialize();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('blocks applying settings before load and validates each required field without calling a port', async () => {
    const save = vi.fn();
    const settings = new Settings({ load: async () => ({ config: null, hasKey: false }), save });
    await settings.save();
    expect(settings.getSnapshot().error).toContain('Load the saved settings');
    await settings.initialize();
    for (const fields of [
      { ...settings.getSnapshot().fields, endpoint: ' ', model: 'model' },
      { ...settings.getSnapshot().fields, endpoint: 'https://fixture.invalid', model: ' ' },
      { ...settings.getSnapshot().fields, endpoint: 'https://fixture.invalid', model: 'model', keyAction: 'replace' as const, apiKey: ' ' },
    ]) {
      settings.change(fields);
      await settings.save();
      expect(settings.getSnapshot().error).toContain('Enter an endpoint');
      expect(settings.getSnapshot().fields).toBe(fields);
    }
    expect(save).not.toHaveBeenCalled();
    expect(settings.isReady()).toBe(false);
  });

  it('serializes settings save, canonicalizes only unchanged submitted fields, and retains newer protocol and URL', async () => {
    const result = deferred<SettingsSummary>();
    const save = vi.fn(() => result.promise);
    const settings = new Settings({ load: async () => summary, save });
    await settings.initialize();
    settings.change({ ...settings.getSnapshot().fields, model: 'new-model' });
    const pending = settings.save();
    await settings.save();
    settings.change({ ...settings.getSnapshot().fields, provider: 'anthropic', endpoint: 'https://newer.invalid/v1' });
    result.resolve({ config: { ...summary.config!, model: 'canonical-model' }, hasKey: false });
    await pending;
    expect(save).toHaveBeenCalledOnce();
    expect(settings.getSnapshot().fields).toMatchObject({
      provider: 'anthropic', endpoint: 'https://newer.invalid/v1', model: 'canonical-model', keyAction: 'keep', apiKey: '',
    });
    expect(settings.isDirty()).toBe(true);
    expect(settings.isReady()).toBe(false);
  });

  it('reports a non-Error save failure and retains all unsubmitted fields', async () => {
    const settings = new Settings({ load: async () => summary, save: async () => { throw null; } });
    await settings.initialize();
    settings.change({ ...settings.getSnapshot().fields, keyAction: 'remove' });
    await settings.save();
    expect(settings.getSnapshot()).toMatchObject({
      saving: false, fields: { keyAction: 'remove' }, error: 'Settings could not be saved. Your form draft has been kept.',
    });
    expect(settings.isDirty()).toBe(true);
  });

  it('does not populate a credential field from stored-key metadata', async () => {
    const settings = new Settings({ load: async () => summary, save: vi.fn() });
    await settings.initialize();
    expect(settings.getSnapshot().fields.apiKey).toBe('');
    expect(settings.getSnapshot().fields.keyAction).toBe('keep');
    expect(settings.isReady()).toBe(true);
    expect(settings.isDirty()).toBe(false);
  });

  it('keeps form edits typed while settings are loading', async () => {
    const result = deferred<SettingsSummary>();
    const settings = new Settings({ load: () => result.promise, save: vi.fn() });
    const loading = settings.initialize();
    settings.change({ ...settings.getSnapshot().fields, model: 'my-new-model' });
    result.resolve(summary);
    await loading;
    expect(settings.getSnapshot().fields.model).toBe('my-new-model');
    expect(settings.getSnapshot().status).toContain('draft has been kept');
  });

  it('clears only a successfully submitted key, preserving later connection and key edits', async () => {
    const result = deferred<SettingsSummary>();
    const save = vi.fn(() => result.promise);
    const settings = new Settings({ load: async () => summary, save });
    await settings.initialize();
    settings.change({ ...settings.getSnapshot().fields, keyAction: 'replace', apiKey: 'fixture-only-not-a-real-key' });
    const saving = settings.save();
    settings.change({ ...settings.getSnapshot().fields, model: 'changed-while-saving' });
    result.resolve(summary);
    await saving;
    expect(settings.getSnapshot().fields).toMatchObject({ apiKey: '', keyAction: 'keep', model: 'changed-while-saving' });
    expect(settings.isDirty()).toBe(true);

    const second = deferred<SettingsSummary>();
    const next = new Settings({ load: async () => summary, save: () => second.promise });
    await next.initialize();
    next.change({ ...next.getSnapshot().fields, keyAction: 'replace', apiKey: 'first-fixture' });
    const pending = next.save();
    next.change({ ...next.getSnapshot().fields, apiKey: 'newer-fixture' });
    second.resolve(summary);
    await pending;
    expect(next.getSnapshot().fields.apiKey).toBe('newer-fixture');
    expect(next.getSnapshot().fields.keyAction).toBe('replace');
  });

  it('retains user-entered configuration and key after a save failure without claiming readiness', async () => {
    const settings = new Settings({
      load: async () => ({ config: null, hasKey: false }),
      save: async () => { throw new Error('Protected key storage is unavailable.'); },
    });
    await settings.initialize();
    settings.change({ provider: 'anthropic', endpoint: 'https://provider.invalid/messages', model: 'chosen-model', keyAction: 'replace', apiKey: 'fixture-only' });
    await settings.save();
    expect(settings.getSnapshot().fields.apiKey).toBe('fixture-only');
    expect(settings.getSnapshot().error).toBe('Protected key storage is unavailable.');
    expect(settings.isReady()).toBe(false);
    expect(settings.isDirty()).toBe(true);
  });
});
