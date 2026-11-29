import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createMapLibrary, createTopicMap, editNode } from '@temivo/core';
import type { RecoveryEntry } from '../shared/desktop-api';
import { assertRecoveryEntries, DraftRecoveryStore } from './draft-recovery-store';
import { LibraryVersionConflictError, SqliteMindMapRepository } from './mind-map-repository';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const action of cleanup.splice(0).reverse()) action(); });

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'temivo-draft-test-'));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'drafts.sqlite');
  const store = new DraftRecoveryStore(path);
  cleanup.push(() => store.close());
  return { path, directory, store };
}

function inspect(path: string) {
  const database = new DatabaseSync(path);
  cleanup.push(() => database.close());
  return database;
}

function entry(id = 'map'): RecoveryEntry {
  const original = { text: 'Saved', description: '', instructions: '', detail: 'brief', depth: '1' } as const;
  return {
    mapId: id, nodeId: id,
    draft: { original, fields: { text: 'Draft', description: 'Description', instructions: 'Instructions', detail: 'detailed', depth: 'not-yet-valid' }, base: 'old-fingerprint' },
  };
}

describe('independent node draft checkpoint in fresh isolated SQLite fixtures', () => {
  it('reopens actual stores from disk without applying, then checkpoints removal after library save acknowledgment', async () => {
    const { directory, path, store } = fixture();
    const mapPath = join(directory, 'map-library.sqlite');
    const repository = new SqliteMindMapRepository(mapPath);
    cleanup.push(() => repository.close());
    await repository.saveLibrary(createMapLibrary([createTopicMap('map', 'root', 'Persisted topic')]), 0);
    const draft: RecoveryEntry = {
      mapId: 'map', nodeId: 'root', draft: {
        original: { text: 'Persisted topic', description: '', instructions: '', detail: 'brief', depth: '1' },
        fields: { text: 'Backed-up text', description: 'Backed-up description', instructions: 'Backed-up instructions', detail: 'detailed', depth: '7' },
        base: 'original-baseline',
      },
    };
    await store.save([draft], 0);
    expect((await repository.loadLibrary()).revision).toBe(1);
    store.close();
    const reopenedStore = new DraftRecoveryStore(path);
    cleanup.push(() => reopenedStore.close());
    const recovered = await reopenedStore.load();
    expect(recovered.entries).toEqual([draft]);
    const before = await repository.loadLibrary();
    expect(before.library.documents[0]?.map.nodes[0]?.text).toBe('Persisted topic');
    const fields = recovered.entries[0]!.draft.fields;
    await repository.saveLibrary(editNode(before.library, 'map', 'root', {
      text: fields.text, description: fields.description,
      context: { instructions: fields.instructions, detail: fields.detail, depth: Number(fields.depth) },
    }), before.revision);
    await reopenedStore.save([], recovered.revision);
    reopenedStore.close();
    const finalStore = new DraftRecoveryStore(path);
    cleanup.push(() => finalStore.close());
    expect((await finalStore.load()).entries).toEqual([]);
    expect((await repository.loadLibrary()).library.documents[0]?.map.nodes[0]?.text).toBe('Backed-up text');
    expect((await repository.loadLibrary()).revision).toBe(2);
  });
  it('round-trips originals, arbitrary draft depth, orphan identities and empty checkpoint across reopen', async () => {
    const { path, store } = fixture();
    expect(await store.load()).toEqual({ revision: 0, entries: [] });
    const entries = [entry('deleted-map')];
    expect(await store.save(entries, 0)).toEqual({ revision: 1, entries });
    store.close();
    expect(await store.load()).toEqual({ revision: 1, entries });
    expect(await store.save([], 1)).toEqual({ revision: 2, entries: [] });
    store.close();
    expect(await store.load()).toEqual({ revision: 2, entries: [] });
    const db = inspect(path);
    expect(db.prepare('PRAGMA user_version').get()?.['user_version']).toBe(1);
    expect(db.prepare('PRAGMA journal_mode').get()?.['journal_mode']).toBe('wal');
  });

  it('reopens baseline-equal orphan intent without filtering or rewriting its fields or fingerprint', async () => {
    const { path, store } = fixture();
    const initial = entry('__proto__');
    const orphan = { ...initial, draft: { ...initial.draft, fields: initial.draft.original } };
    expect(await store.save([orphan], 0)).toEqual({ revision: 1, entries: [orphan] });
    store.close();
    const reopened = new DraftRecoveryStore(path);
    cleanup.push(() => reopened.close());
    expect(await reopened.load()).toEqual({ revision: 1, entries: [orphan] });
    expect(await reopened.save([], 1)).toEqual({ revision: 2, entries: [] });
    reopened.close();
    expect(await reopened.load()).toEqual({ revision: 2, entries: [] });
  });

  it.each(['constructor', '__proto__', 'toString'])('preserves opaque identity %s', async (id) => {
    const { store } = fixture();
    expect((await store.save([entry(id)], 0)).entries).toEqual([entry(id)]);
  });

  it('CAS prevents two owners from overwriting checkpoints, including empty removals', async () => {
    const { path, store } = fixture();
    const second = new DraftRecoveryStore(path);
    cleanup.push(() => second.close());
    await Promise.all([store.load(), second.load()]);
    await store.save([entry()], 0);
    await expect(second.save([], 0)).rejects.toBeInstanceOf(LibraryVersionConflictError);
    expect(await second.load()).toEqual({ revision: 1, entries: [entry()] });
  });

  it('does not change the authoritative library database or its CAS revision', async () => {
    const { directory, store } = fixture();
    const library = new SqliteMindMapRepository(join(directory, 'maps.sqlite'));
    cleanup.push(() => library.close());
    const before = await library.saveLibrary(createMapLibrary(), 0);
    await store.save([entry()], 0);
    await store.save([], 1);
    expect(await library.loadLibrary()).toEqual(before);
  });

  it.each([
    'CREATE TABLE unrelated (id TEXT);',
    'CREATE TABLE sqliteXprivate (id TEXT);',
    'PRAGMA user_version = 2;',
    'CREATE TABLE node_drafts(id INTEGER, revision INTEGER, payload TEXT); PRAGMA user_version = 1;',
  ])('refuses unsupported or unversioned state unchanged: %s', async (sql) => {
    const { path, store } = fixture();
    const db = inspect(path);
    db.exec(sql);
    const before = db.prepare('SELECT sql FROM sqlite_schema').all();
    const version = db.prepare('PRAGMA user_version').get();
    await expect(store.load()).rejects.toThrow();
    expect(db.prepare('SELECT sql FROM sqlite_schema').all()).toEqual(before);
    expect(db.prepare('PRAGMA user_version').get()).toEqual(version);
  });

  it('refuses corrupt bytes without resetting them, and lazy failure is retryable', async () => {
    const { path, store } = fixture();
    const bytes = Buffer.from('not a SQLite database');
    writeFileSync(path, bytes);
    await expect(store.load()).rejects.toThrow();
    expect(readFileSync(path)).toEqual(bytes);
    rmSync(path);
    expect(await store.load()).toEqual({ revision: 0, entries: [] });
  });

  it.each(['not-json', '{}', '[{"mapId":"one"}]'])('does not report malformed checkpoint %s as empty', async (payload) => {
    const { path, store } = fixture();
    await store.load();
    const db = inspect(path);
    db.prepare('UPDATE node_drafts SET payload = ?').run(payload);
    await expect(store.load()).rejects.toThrow();
    expect(db.prepare('SELECT payload FROM node_drafts').get()?.['payload']).toBe(payload);
  });

  it('rolls back a failed or trigger-corrupted checkpoint, keeping the previous complete version', async () => {
    const { path, store } = fixture();
    await store.save([entry()], 0);
    const db = inspect(path);
    db.exec("CREATE TRIGGER corrupt AFTER UPDATE ON node_drafts BEGIN UPDATE node_drafts SET payload = '{}'; END;");
    await expect(store.save([], 1)).rejects.toThrow();
    expect(await store.load()).toEqual({ revision: 1, entries: [entry()] });
    db.exec('DROP TRIGGER corrupt; CREATE TRIGGER fail BEFORE UPDATE ON node_drafts BEGIN SELECT RAISE(ABORT, \'write failed\'); END;');
    await expect(store.save([], 1)).rejects.toThrow();
    expect(await store.load()).toEqual({ revision: 1, entries: [entry()] });
    db.exec('DROP TRIGGER fail;');
    expect(await store.save([], 1)).toEqual({ revision: 2, entries: [] });
  });

  it('rolls back an unsuccessful initialization rather than adopting incomplete format v1', async () => {
    const { path, store } = fixture();
    const db = inspect(path);
    db.exec('CREATE TABLE unrelated (id TEXT);');
    await expect(store.save([], 0)).rejects.toThrow();
    expect(db.prepare('PRAGMA user_version').get()?.['user_version']).toBe(0);
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'node_drafts'").all()).toEqual([]);
  });

  it('rejects duplicate identities, malformed values, extra secret/job fields and oversized checkpoints before writing', async () => {
    const { store } = fixture();
    for (const input of [
      [entry(), entry()],
      [{ ...entry(), apiKey: 'synthetic-secret-must-not-be-stored' }],
      [{ ...entry(), expectedSnapshots: [] }],
      [{ ...entry(), draft: { ...entry().draft, provider: {} } }],
      [{ ...entry(), draft: { ...entry().draft, fields: { ...entry().draft.fields, text: 42 } } }],
      [{ ...entry(), draft: { ...entry().draft, base: 'x'.repeat(8 * 1024 * 1024) } }],
    ]) {
      expect(() => assertRecoveryEntries(input)).toThrow();
    }
    await expect(store.save([entry(), entry()], 0)).rejects.toThrow();
    expect(await store.load()).toEqual({ revision: 0, entries: [] });
  });
});
