import type { RecoveryEntry, RecoverySnapshot } from '../../../shared/desktop-api';

export interface RecoveryPorts {
  loadDrafts(): Promise<RecoverySnapshot>;
  saveDrafts(entries: readonly RecoveryEntry[], expectedRevision: number): Promise<RecoverySnapshot>;
}

export interface RecoveryConflict {
  readonly key: string;
  readonly local: RecoveryEntry | null;
  readonly stored: RecoveryEntry | null;
}

export interface RecoveryState {
  readonly status: 'loading' | 'pending' | 'saving' | 'backed-up' | 'failed' | 'conflict';
  readonly error: string | null;
  readonly conflicts: readonly RecoveryConflict[];
  readonly retained: readonly RecoveryEntry[];
}

export function recoveryKey(entry: Pick<RecoveryEntry, 'mapId' | 'nodeId'>): string {
  return JSON.stringify([entry.mapId, entry.nodeId]);
}

function entriesMap(entries: readonly RecoveryEntry[]): Map<string, RecoveryEntry> {
  return new Map(entries.map((entry) => [recoveryKey(entry), entry]));
}

function equal(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function same(left: ReadonlyMap<string, RecoveryEntry>, right: ReadonlyMap<string, RecoveryEntry>): boolean {
  return left.size === right.size && [...left].every(([key, entry]) => equal(entry, right.get(key)));
}

export class DraftRecovery {
  private base = new Map<string, RecoveryEntry>();
  private desired = new Map<string, RecoveryEntry>();
  private readonly touched = new Set<string>();
  private readonly removals = new Map<string, { entry: RecoveryEntry; version: number }>();
  private protectedKeys = new Set<string>();
  private revision: number | null = null;
  private version = 0;
  private acknowledgedVersion = 0;
  private task: Promise<boolean> | null = null;
  private queued = false;
  private state: RecoveryState = { status: 'loading', error: null, conflicts: [], retained: [] };

  constructor(
    private readonly ports: RecoveryPorts,
    private readonly restore: (entries: ReadonlyMap<string, RecoveryEntry>) => void,
    private readonly notify: (state: RecoveryState) => void,
  ) {}

  getSnapshot(): RecoveryState { return this.state; }

  private update(patch: Partial<RecoveryState>): void {
    this.state = { ...this.state, ...patch };
    this.notify(this.state);
  }

  replace(entries: readonly RecoveryEntry[], protectedKeys: readonly string[] = []): void {
    this.protectedKeys = new Set(protectedKeys);
    const next = entriesMap(entries);
    for (const key of new Set([...this.desired.keys(), ...next.keys()])) {
      if (!equal(this.desired.get(key), next.get(key))) this.touched.add(key);
    }
    if (same(next, this.desired)) return;
    this.desired = next;
    this.version += 1;
    if (this.state.conflicts.length) {
      this.update({ conflicts: this.state.conflicts.map((conflict) => ({
        ...conflict, local: this.desired.get(conflict.key) ?? null,
      })) });
      return;
    }
    if (this.state.status !== 'failed' && this.revision !== null) {
      this.update({ status: 'pending' });
      this.schedule();
    }
  }

  remove(mapId: string, nodeId: string): void {
    const key = recoveryKey({ mapId, nodeId });
    this.touched.add(key);
    this.version += 1;
    const previous = this.desired.get(key);
    if (previous) {
      this.removals.set(key, { entry: previous, version: this.version });
      this.update({ retained: [...this.removals.values()].map(({ entry }) => entry) });
    }
    const entries = new Map(this.desired);
    entries.delete(key);
    this.replace([...entries.values()], [...this.protectedKeys]);
    if (this.revision !== null && this.state.status !== 'failed' && !this.state.conflicts.length) {
      this.update({ status: 'pending' });
      this.schedule();
    }
  }

  private schedule(): void {
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      if (this.state.status !== 'failed' && this.state.status !== 'conflict') void this.flush();
    });
  }

  initialize(): Promise<boolean> {
    if (this.task) return this.task;
    if (this.revision !== null) return Promise.resolve(this.state.status === 'backed-up');
    return this.retry();
  }

  retry(): Promise<boolean> {
    if (this.task) return this.task;
    if (this.state.conflicts.length) return Promise.resolve(false);
    this.task = this.readAndMerge().finally(() => {
      this.task = null;
      if (this.state.status === 'pending') this.schedule();
    });
    return this.task;
  }

  private async readAndMerge(): Promise<boolean> {
    this.update({ status: 'loading', error: null, conflicts: [] });
    try {
      const snapshot = await this.ports.loadDrafts();
      const remote = entriesMap(snapshot.entries);
      const merged = new Map(remote);
      const conflicts: RecoveryConflict[] = [];
      for (const key of new Set([...this.base.keys(), ...this.desired.keys(), ...this.touched, ...this.protectedKeys])) {
        const local = this.desired.get(key);
        if (!this.touched.has(key) && !this.protectedKeys.has(key) && equal(local, this.base.get(key))) continue;
        const stored = remote.get(key);
        if (!equal(stored, local) && (this.revision === null
          ? stored !== undefined : !equal(stored, this.base.get(key)))) {
          conflicts.push({ key, local: local ?? null, stored: stored ?? null });
        }
        if (local) merged.set(key, local);
        else merged.delete(key);
      }
      this.revision = snapshot.revision;
      this.base = remote;
      this.desired = merged;
      this.restore(merged);
      if (same(merged, remote)) {
        this.acknowledgedVersion = this.version;
        this.removals.clear();
        this.update({ retained: [] });
      }
      this.update({
        status: conflicts.length ? 'conflict' : same(merged, remote) ? 'backed-up' : 'pending',
        error: conflicts.length ? 'Another window changed the same drafts. Compare every field before choosing which versions to keep.' : null,
        conflicts,
      });
      return this.state.status === 'backed-up';
    } catch {
      this.update({ status: 'failed', error: 'Draft recovery could not be loaded. Existing checkpoints have not been replaced. Keep this window open and retry.' });
      return false;
    }
  }

  resolve(conflicts: readonly RecoveryConflict[], choice: 'local' | 'stored'): boolean {
    if (conflicts !== this.state.conflicts || !conflicts.length) return false;
    if (choice === 'stored') {
      for (const conflict of conflicts) {
        if (conflict.stored) this.desired.set(conflict.key, conflict.stored);
        else this.desired.delete(conflict.key);
      }
    }
    this.restore(new Map(this.desired));
    this.version += 1;
    this.update({ conflicts: [], error: null, status: 'pending' });
    this.schedule();
    return true;
  }

  flush(): Promise<boolean> {
    if (this.task) return this.task.then((ok) => this.state.status === 'pending' ? this.flush() : ok);
    if (this.revision === null || this.state.status === 'failed' || this.state.status === 'conflict') {
      return Promise.resolve(false);
    }
    this.task = this.writeLatest().finally(() => {
      this.task = null;
      if (this.state.status === 'pending') this.schedule();
    });
    return this.task;
  }

  private async writeLatest(): Promise<boolean> {
    while (!same(this.desired, this.base) || this.acknowledgedVersion !== this.version) {
      const submitted = new Map(this.desired);
      const submittedVersion = this.version;
      this.update({ status: 'saving', error: null });
      try {
        const saved = await this.ports.saveDrafts([...submitted.values()], this.revision ?? 0);
        const acknowledged = entriesMap(saved.entries);
        // Only this submitted checkpoint is acknowledged, never newer local typing.
        if (!same(acknowledged, submitted) || saved.revision !== (this.revision ?? 0) + 1) {
          throw new Error('Unexpected checkpoint acknowledgment.');
        }
        this.revision = saved.revision;
        this.base = acknowledged;
        this.acknowledgedVersion = submittedVersion;
        if (submittedVersion === this.version) this.touched.clear();
        for (const [key, removal] of this.removals) {
          if (removal.version <= submittedVersion &&
            (!submitted.has(key) || equal(submitted.get(key), this.desired.get(key)))) this.removals.delete(key);
        }
        this.update({ retained: [...this.removals.values()].map(({ entry }) => entry) });
      } catch (error) {
        const conflict = error instanceof Error && 'code' in error && error.code === 'VERSION_CONFLICT';
        this.update({
          status: 'failed',
          error: conflict
            ? 'Another window changed draft recovery. Retry to load and compare; no checkpoint was overwritten.'
            : 'Draft backup failed. The newest local edits are not backed up. Keep this window open and retry.',
        });
        return false;
      }
    }
    this.update({ status: 'backed-up', error: null });
    return true;
  }
}
