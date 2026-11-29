import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, rename, unlink } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join } from 'node:path';
import { BACKUP_LIMITS, PortableDataError } from '@temivo/core';

export const FILE_BYTE_LIMIT = BACKUP_LIMITS.characters;

export function assertFilePath(path: unknown, extension: string): asserts path is string {
  if (typeof path !== 'string' || !isAbsolute(path) || path.length > 4096 ||
    Array.from(path).some((character) => character.charCodeAt(0) < 32) || extname(path).toLowerCase() !== `.${extension}`) throw new PortableDataError();
}

export async function readBackupFile(path: string): Promise<string> {
  assertFilePath(path, 'json');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > FILE_BYTE_LIMIT) throw new PortableDataError();
    // A bounded read remains bounded even if another process grows/replaces the selected file.
    const buffer = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw new PortableDataError();
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset));
  } finally { await file.close(); }
}

export async function writeExportFile(path: string, extension: string, data: Uint8Array): Promise<void> {
  assertFilePath(path, extension);
  if (!data.byteLength || data.byteLength > 24_000_000) throw new PortableDataError();
  const temporary = join(dirname(path), `.temivo-export-${randomUUID()}.tmp`);
  const file = await open(temporary, 'wx', 0o600);
  let committed = false;
  try {
    await file.writeFile(data);
    await file.sync();
    await file.close();
    await rename(temporary, path);
    committed = true;
  } finally {
    await file.close();
    if (!committed) await unlink(temporary);
  }
}
