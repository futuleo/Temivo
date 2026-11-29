import { DatabaseSync } from 'node:sqlite';
import { assertMapId, InvalidMindMapError } from '@temivo/core';
import type { RecoveryEntry, RecoverySnapshot } from '../shared/desktop-api';
import { assertStorageRevision, LibraryVersionConflictError } from './mind-map-repository';

const FORMAT_VERSION = 1;
const MAX_BYTES = 8 * 1024 * 1024;

function record(value: unknown, keys: readonly string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))) {
    throw new InvalidMindMapError('Invalid node draft checkpoint shape.');
  }
}

function text(value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length > MAX_BYTES) {
    throw new InvalidMindMapError('Invalid or oversized node draft text.');
  }
}

function fields(value: unknown): void {
  record(value, ['text', 'description', 'instructions', 'detail', 'depth']);
  for (const key of ['text', 'description', 'instructions', 'depth']) text(value[key]);
  if (value['detail'] !== 'brief' && value['detail'] !== 'detailed') {
    throw new InvalidMindMapError('Invalid node draft detail.');
  }
}

export function assertRecoveryEntries(value: unknown): asserts value is readonly RecoveryEntry[] {
  if (!Array.isArray(value) || value.length > 10000) {
    throw new InvalidMindMapError('Invalid or oversized node draft checkpoint.');
  }
  const ids = new Set<string>();
  for (const entry of value) {
    record(entry, ['mapId', 'nodeId', 'draft']);
    assertMapId(entry['mapId']);
    assertMapId(entry['nodeId']);
    record(entry['draft'], ['fields', 'original', 'base']);
    fields(entry['draft']['fields']);
    fields(entry['draft']['original']);
    text(entry['draft']['base']);
    const id = JSON.stringify([entry['mapId'], entry['nodeId']]);
    if (ids.has(id)) throw new InvalidMindMapError('Duplicate node draft identity.');
    ids.add(id);
  }
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > MAX_BYTES) {
    throw new InvalidMindMapError('The node draft checkpoint exceeds 8 MiB.');
  }
}

/** Independent of the authoritative library; opening errors remain retryable. */
export class DraftRecoveryStore {
  private database: DatabaseSync | null = null;

  constructor(private readonly path: string) {}

  private open(): DatabaseSync {
    if (this.database) return this.database;
    const database = new DatabaseSync(this.path);
    try {
      database.exec('PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL;');
      this.transaction(database, () => {
        const version = database.prepare('PRAGMA user_version').get()?.['user_version'];
        if (version === 0) {
          if (database.prepare("SELECT name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'").all().length) {
            throw new Error('Unversioned nonempty draft database.');
          }
          database.exec(`
            CREATE TABLE node_drafts (
              id INTEGER PRIMARY KEY CHECK (id = 1),
              revision INTEGER NOT NULL CHECK (revision >= 0 AND revision <= 9007199254740991),
              payload TEXT NOT NULL
            ) STRICT;
            INSERT INTO node_drafts VALUES (1, 0, '[]');
            PRAGMA user_version = 1;
          `);
        } else if (version !== FORMAT_VERSION) {
          throw new Error('Unsupported draft database version.');
        }
        this.read(database);
      });
      database.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
      this.database = database;
      return database;
    } catch (error) {
      database.close();
      throw error;
    }
  }

  async load(): Promise<RecoverySnapshot> {
    return this.read(this.open());
  }

  async save(entries: readonly RecoveryEntry[], expectedRevision: number): Promise<RecoverySnapshot> {
    assertStorageRevision(expectedRevision);
    assertRecoveryEntries(entries);
    const database = this.open();
    return this.transaction(database, () => {
      const current = this.read(database);
      if (current.revision !== expectedRevision) throw new LibraryVersionConflictError();
      if (current.revision === Number.MAX_SAFE_INTEGER) throw new Error('Draft revision exhausted.');
      const payload = JSON.stringify(entries);
      database.prepare('UPDATE node_drafts SET revision = ?, payload = ? WHERE id = 1 AND revision = ?')
        .run(current.revision + 1, payload, expectedRevision);
      const saved = this.read(database);
      if (saved.revision !== current.revision + 1 || JSON.stringify(saved.entries) !== payload) {
        throw new Error('Draft checkpoint write verification failed.');
      }
      return saved;
    });
  }

  close(): void {
    this.database?.close();
    this.database = null;
  }

  private read(database: DatabaseSync): RecoverySnapshot {
    if (database.prepare('PRAGMA user_version').get()?.['user_version'] !== FORMAT_VERSION) {
      throw new Error('Unsupported draft database version.');
    }
    const rows = database.prepare('SELECT id, revision, payload FROM node_drafts').all();
    const row = rows[0];
    if (rows.length !== 1 || !row || row['id'] !== 1 || typeof row['payload'] !== 'string' ||
      Buffer.byteLength(row['payload'], 'utf8') > MAX_BYTES) throw new Error('Invalid draft checkpoint.');
    try {
      assertStorageRevision(row['revision']);
      const entries: unknown = JSON.parse(row['payload']);
      assertRecoveryEntries(entries);
      return { revision: row['revision'], entries };
    } catch (error) {
      throw new Error('Invalid stored draft checkpoint.', { cause: error });
    }
  }

  private transaction<T>(database: DatabaseSync, action: () => T): T {
    database.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      database.exec('COMMIT');
      return result;
    } catch (error) {
      try { database.exec('ROLLBACK'); }
      catch (rollbackError) {
        throw new AggregateError([error, rollbackError], 'Draft transaction rollback failed.', { cause: rollbackError });
      }
      throw error;
    }
  }
}
