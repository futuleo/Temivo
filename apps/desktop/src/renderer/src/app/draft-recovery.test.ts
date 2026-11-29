import { describe, expect, it, vi } from 'vitest';
import type { RecoveryEntry, RecoverySnapshot } from '../../../shared/desktop-api';
import { DraftRecovery } from './draft-recovery';
import type { RecoveryPorts } from './draft-recovery';
import { DesktopPortError } from './workspace';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { resolve, reject, promise };
}

function entry(text = 'Draft', id = 'map'): RecoveryEntry {
  const original = { text: 'Saved', description: '', instructions: '', detail: 'brief', depth: '1' } as const;
  return { mapId: id, nodeId: id, draft: { original, fields: { ...original, text }, base: 'original-baseline' } };
}

function setup(overrides: Partial<RecoveryPorts> = {}, initial: readonly RecoveryEntry[] = []) {
  let snapshot: RecoverySnapshot = { revision: 0, entries: initial };
  const ports: RecoveryPorts = {
    loadDrafts: vi.fn(async () => snapshot),
    saveDrafts: vi.fn(async (entries, revision) => {
      snapshot = { entries, revision: revision + 1 };
      return snapshot;
    }),
    ...overrides,
  };
  const restore = vi.fn();
  const notify = vi.fn();
  const recovery = new DraftRecovery(ports, restore, notify);
  return { recovery, ports, restore, notify, stored: () => snapshot };
}

describe('serialized node draft recovery queue using isolated ports', () => {
  it('resolves an explicit stored removal without resurrecting the local entry or dropping disjoint work', async () => {
    const { recovery, ports, restore } = setup({}, [entry('base')]);
    await recovery.initialize();
    recovery.replace([entry('local'), entry('disjoint', 'other')]);
    vi.mocked(ports.saveDrafts).mockRejectedValueOnce(new DesktopPortError('VERSION_CONFLICT', 'Remote removal.'));
    expect(await recovery.flush()).toBe(false);
    vi.mocked(ports.loadDrafts).mockResolvedValueOnce({ entries: [], revision: 3 });
    await recovery.retry();
    expect(recovery.getSnapshot().conflicts).toEqual([{ key: '["map","map"]', local: entry('local'), stored: null }]);
    expect(recovery.resolve([], 'stored')).toBe(false);
    expect(recovery.resolve(recovery.getSnapshot().conflicts, 'stored')).toBe(true);
    expect([...restore.mock.calls.at(-1)![0].values()]).toEqual([entry('disjoint', 'other')]);
    expect(await recovery.flush()).toBe(true);
    expect(ports.saveDrafts).toHaveBeenLastCalledWith([entry('disjoint', 'other')], 3);
    expect(recovery.getSnapshot()).toMatchObject({ status: 'backed-up', conflicts: [], retained: [] });
  });
  it('retains a newer removal when an older empty checkpoint acknowledges and the newer empty write fails', async () => {
    const older = deferred<RecoverySnapshot>();
    const { recovery, ports } = setup({
      saveDrafts: vi.fn<RecoveryPorts['saveDrafts']>()
        .mockImplementationOnce(() => older.promise)
        .mockRejectedValueOnce(new Error('Newer removal failed.')),
    }, [entry('Acknowledged B')]);
    await recovery.initialize();
    recovery.remove('map', 'map');
    const task = recovery.flush();
    expect(ports.saveDrafts).toHaveBeenLastCalledWith([], 0);
    recovery.replace([entry('Newer C')]);
    recovery.remove('map', 'map');
    expect(recovery.getSnapshot().retained).toEqual([entry('Newer C')]);
    older.resolve({ entries: [], revision: 1 });
    expect(await task).toBe(false);
    expect(ports.saveDrafts).toHaveBeenLastCalledWith([], 1);
    expect(recovery.getSnapshot()).toMatchObject({ status: 'failed', retained: [entry('Newer C')] });
  });
  it('durably acknowledges rapid edit/reset even when the final checkpoint matches the old empty base', async () => {
    const { recovery, ports } = setup();
    await recovery.initialize();
    recovery.replace([entry('Never acknowledged')]);
    recovery.remove('map', 'map');
    expect(recovery.getSnapshot().retained).toEqual([entry('Never acknowledged')]);
    expect(await recovery.flush()).toBe(true);
    expect(ports.saveDrafts).toHaveBeenLastCalledWith([], 0);
    expect(recovery.getSnapshot()).toMatchObject({ status: 'backed-up', retained: [] });
  });

  it('CAS-checks acceptance of stored conflict versions even when the selected fields equal the read checkpoint', async () => {
    const { recovery, ports } = setup({}, [entry('base')]);
    await recovery.initialize();
    recovery.replace([entry('local')]);
    vi.mocked(ports.saveDrafts).mockRejectedValueOnce(new DesktopPortError('VERSION_CONFLICT', 'changed'));
    await recovery.flush();
    vi.mocked(ports.loadDrafts).mockResolvedValueOnce({ entries: [entry('stored')], revision: 4 });
    await recovery.retry();
    const comparison = recovery.getSnapshot().conflicts;
    vi.mocked(ports.saveDrafts).mockRejectedValueOnce(new DesktopPortError('VERSION_CONFLICT', 'changed after comparison'));
    expect(recovery.resolve(comparison, 'stored')).toBe(true);
    expect(await recovery.flush()).toBe(false);
    expect(ports.saveDrafts).toHaveBeenLastCalledWith([entry('stored')], 4);
    expect(recovery.getSnapshot().status).toBe('failed');
  });

  it.each([
    { revision: 0, entries: [entry()] },
    { revision: 1, entries: [] },
  ])('does not claim backup for an invalid checkpoint acknowledgment', async (snapshot) => {
    const { recovery } = setup({ saveDrafts: async () => snapshot });
    await recovery.initialize();
    recovery.replace([entry()]);
    expect(await recovery.flush()).toBe(false);
    expect(recovery.getSnapshot().status).toBe('failed');
  });
  it('loads/reloads empty versioned checkpoint without unnecessary writes', async () => {
    const { recovery, ports } = setup();
    expect(await recovery.initialize()).toBe(true);
    expect(recovery.getSnapshot().status).toBe('backed-up');
    expect(await recovery.flush()).toBe(true);
    await recovery.retry();
    expect(ports.saveDrafts).not.toHaveBeenCalled();
  });

  it('shares initialization and never overwrites newer local typing while load is pending', async () => {
    const load = deferred<RecoverySnapshot>();
    const { recovery, ports, restore } = setup({ loadDrafts: vi.fn(() => load.promise) });
    const first = recovery.initialize();
    const second = recovery.initialize();
    recovery.replace([entry('Newest local')]);
    load.resolve({ revision: 4, entries: [entry('Older checkpoint'), entry('Other world', 'other')] });
    await Promise.all([first, second]);
    expect(ports.loadDrafts).toHaveBeenCalledOnce();
    expect([...restore.mock.calls.at(-1)![0].values()]).toEqual([entry('Newest local'), entry('Other world', 'other')]);
    expect(recovery.getSnapshot().status).toBe('conflict');
    expect(ports.saveDrafts).not.toHaveBeenCalled();
    const comparison = recovery.getSnapshot().conflicts;
    expect(recovery.resolve(comparison, 'local')).toBe(true);
    expect(await recovery.flush()).toBe(true);
    expect(ports.saveDrafts).toHaveBeenCalledWith([entry('Newest local'), entry('Other world', 'other')], 4);
  });

  it('preserves reset/removal during load and requires comparison rather than resurrecting unseen drafts', async () => {
    const load = deferred<RecoverySnapshot>();
    const { recovery, ports } = setup({ loadDrafts: () => load.promise });
    const init = recovery.initialize();
    recovery.remove('map', 'map');
    load.resolve({ revision: 2, entries: [entry()] });
    await init;
    expect(recovery.getSnapshot().conflicts[0]).toMatchObject({ local: null, stored: entry() });
    expect(recovery.resolve(recovery.getSnapshot().conflicts, 'local')).toBe(true);
    expect(await recovery.flush()).toBe(true);
    expect(ports.saveDrafts).toHaveBeenCalledWith([], 2);
  });

  it('coalesces rapid typing and serializes newer typing behind the submitted checkpoint', async () => {
    const write = deferred<RecoverySnapshot>();
    const { recovery, ports } = setup({
      saveDrafts: vi.fn<RecoveryPorts['saveDrafts']>()
        .mockImplementationOnce(() => write.promise)
        .mockImplementation(async (entries, revision) => ({ entries, revision: revision + 1 })),
    });
    await recovery.initialize();
    recovery.replace([entry('one')]);
    recovery.replace([entry('two')]);
    const flush = recovery.flush();
    expect(ports.saveDrafts).toHaveBeenCalledOnce();
    expect(ports.saveDrafts).toHaveBeenLastCalledWith([entry('two')], 0);
    recovery.replace([entry('three')]);
    recovery.replace([entry('four')]);
    expect(recovery.getSnapshot().status).not.toBe('backed-up');
    write.resolve({ revision: 1, entries: [entry('two')] });
    expect(await flush).toBe(true);
    expect(ports.saveDrafts).toHaveBeenCalledTimes(2);
    expect(ports.saveDrafts).toHaveBeenLastCalledWith([entry('four')], 1);
    expect(recovery.getSnapshot().status).toBe('backed-up');
  });

  it('retains newest state and removal fields on write failure, then durably checkpoints explicit retry', async () => {
    const { recovery, ports } = setup({}, [entry()]);
    await recovery.initialize();
    vi.mocked(ports.saveDrafts).mockRejectedValueOnce(new Error('disk failure'));
    recovery.remove('map', 'map');
    expect(await recovery.flush()).toBe(false);
    expect(recovery.getSnapshot()).toMatchObject({ status: 'failed', retained: [entry()] });
    await recovery.retry();
    expect(await recovery.flush()).toBe(true);
    expect(recovery.getSnapshot()).toMatchObject({ status: 'backed-up', retained: [] });
    expect(ports.saveDrafts).toHaveBeenLastCalledWith([], 0);
  });

  it('does not acknowledge a removal from an older late save that still contains that draft', async () => {
    const write = deferred<RecoverySnapshot>();
    const { recovery, ports } = setup({ saveDrafts: vi.fn<RecoveryPorts['saveDrafts']>()
      .mockImplementationOnce(() => write.promise)
      .mockImplementationOnce(async () => { throw new Error('removal failure'); }) });
    await recovery.initialize();
    recovery.replace([entry()]);
    const task = recovery.flush();
    recovery.remove('map', 'map');
    write.resolve({ entries: [entry()], revision: 1 });
    expect(await task).toBe(false);
    expect(recovery.getSnapshot()).toMatchObject({ status: 'failed', retained: [entry()] });
    expect(ports.saveDrafts).toHaveBeenLastCalledWith([], 1);
  });

  it('keeps edits on read failure, never saves from a fake empty base, and retries once storage recovers', async () => {
    const { recovery, ports, restore } = setup({ loadDrafts: vi.fn<RecoveryPorts['loadDrafts']>()
      .mockRejectedValueOnce(new Error('corrupt read'))
      .mockResolvedValueOnce({ entries: [entry('other', 'other')], revision: 7 }) });
    recovery.replace([entry('local')]);
    expect(await recovery.initialize()).toBe(false);
    expect(restore).not.toHaveBeenCalled();
    expect(await recovery.flush()).toBe(false);
    expect(ports.saveDrafts).not.toHaveBeenCalled();
    await recovery.retry();
    expect(await recovery.flush()).toBe(true);
    expect(ports.saveDrafts).toHaveBeenLastCalledWith([entry('other', 'other'), entry('local')], 7);
  });

  it('reconciles disjoint CAS changes without dropping another window draft', async () => {
    const { recovery, ports } = setup();
    await recovery.initialize();
    recovery.replace([entry('local')]);
    vi.mocked(ports.saveDrafts).mockRejectedValueOnce(new DesktopPortError('VERSION_CONFLICT', 'changed'));
    expect(await recovery.flush()).toBe(false);
    vi.mocked(ports.loadDrafts).mockResolvedValueOnce({ revision: 3, entries: [entry('remote', 'other')] });
    await recovery.retry();
    expect(await recovery.flush()).toBe(true);
    expect(ports.saveDrafts).toHaveBeenLastCalledWith([entry('remote', 'other'), entry('local')], 3);
  });

  it.each(['local', 'stored'] as const)('blocks conflicting CAS writes until explicit %s comparison resolution', async (choice) => {
    const { recovery, ports } = setup({}, [entry('base')]);
    await recovery.initialize();
    recovery.replace([entry('local')]);
    vi.mocked(ports.saveDrafts).mockRejectedValueOnce(new DesktopPortError('VERSION_CONFLICT', 'changed'));
    await recovery.flush();
    vi.mocked(ports.loadDrafts).mockResolvedValueOnce({ revision: 2, entries: [entry('remote')] });
    await recovery.retry();
    expect(recovery.getSnapshot().status).toBe('conflict');
    expect(await recovery.flush()).toBe(false);
    expect(await recovery.retry()).toBe(false);
    const stale = recovery.getSnapshot().conflicts;
    recovery.replace([entry('new local')]);
    expect(recovery.resolve(stale, choice)).toBe(false);
    expect(recovery.resolve(recovery.getSnapshot().conflicts, choice)).toBe(true);
    await recovery.flush();
    if (choice === 'local') expect(ports.saveDrafts).toHaveBeenLastCalledWith([entry('new local')], 2);
    else expect(recovery.getSnapshot().status).toBe('backed-up');
  });

  it('read failures during retry preserve the previous CAS base and newer typing', async () => {
    const { recovery, ports } = setup({}, [entry('base')]);
    await recovery.initialize();
    vi.mocked(ports.loadDrafts).mockRejectedValueOnce(new Error('read failed'));
    const retry = recovery.retry();
    recovery.replace([entry('newer')]);
    expect(await retry).toBe(false);
    expect(recovery.getSnapshot().status).toBe('failed');
    expect(ports.saveDrafts).not.toHaveBeenCalled();
    await recovery.retry();
    await recovery.flush();
    expect(ports.saveDrafts).toHaveBeenLastCalledWith([entry('newer')], 0);
  });
});
