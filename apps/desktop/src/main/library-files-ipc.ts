import { ipcMain } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import {
  assertPortableLibrary, exportMapMarkdown, exportMapSvg, parseLibraryBackup, PortableDataError, serializeLibraryBackup,
} from '@temivo/core';
import { LIBRARY_FILE_CHANNELS } from '../shared/library-files-api';
import type { DesktopResult } from '../shared/desktop-api';
import type { FileOutcome } from '../shared/library-files-api';
import { assertFilePath, FILE_BYTE_LIMIT } from './library-file-io';
import { decodeExportPng } from './export-png';

export interface LibraryFilePorts {
  open(event: IpcMainInvokeEvent): Promise<unknown>;
  save(event: IpcMainInvokeEvent, extension: string): Promise<unknown>;
  read(path: string): Promise<string>;
  write(path: string, extension: string, data: Uint8Array): Promise<void>;
}

function exact(value: unknown, fields: readonly string[]): asserts value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value) ||
    Object.keys(value).length !== fields.length || fields.some((key) => !Object.hasOwn(value, key))) throw new PortableDataError();
}

function output(request: unknown): { extension: string; data: Uint8Array } {
  if (!record(request)) throw new PortableDataError();
  if (request['kind'] === 'png') {
    exact(request, ['kind', 'data', 'width', 'height']);
    if (typeof request['data'] !== 'string' || typeof request['width'] !== 'number' || typeof request['height'] !== 'number') throw new PortableDataError();
    return { extension: 'png', data: decodeExportPng(request['data'], request['width'], request['height']) };
  }
  let content: string, extension: string;
  if (request['kind'] === 'backup') {
    exact(request, ['kind', 'content']);
    if (typeof request['content'] !== 'string') throw new PortableDataError();
    content = serializeLibraryBackup(parseLibraryBackup(request['content']).library);
    extension = 'json';
  } else if (request['kind'] === 'map') {
    exact(request, ['kind', 'library', 'mapId', 'format']);
    assertPortableLibrary(request['library']);
    if (typeof request['mapId'] !== 'string') throw new PortableDataError();
    if (request['format'] === 'svg') {
      content = exportMapSvg(request['library'], request['mapId']).content;
      extension = 'svg';
    } else if (request['format'] === 'markdown') {
      content = exportMapMarkdown(request['library'], request['mapId']);
      extension = 'md';
    } else throw new PortableDataError();
  } else throw new PortableDataError();
  const data = new TextEncoder().encode(content);
  if (data.byteLength > FILE_BYTE_LIMIT) throw new PortableDataError();
  return { extension, data };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function registerLibraryFilesIpc(
  ports: LibraryFilePorts, trusted: (event: IpcMainInvokeEvent) => boolean,
): void {
  function handle<T>(channel: string, action: (event: IpcMainInvokeEvent, args: unknown[]) => Promise<FileOutcome<T>>): void {
    ipcMain.handle(channel, async (event, ...args: unknown[]): Promise<DesktopResult<FileOutcome<T>>> => {
      if (!trusted(event)) {
        console.warn('Rejected an untrusted library file request.');
        return { ok: false, error: { code: 'FORBIDDEN', message: 'This frame cannot access library files.' } };
      }
      try { return { ok: true, value: await action(event, args) }; }
      catch (error) {
        const invalid = error instanceof PortableDataError;
        console.warn(invalid ? 'Rejected invalid portable file data.' : 'Library file operation failed.');
        return { ok: false, error: { code: invalid ? 'INVALID_INPUT' : 'STORAGE_ERROR',
          message: invalid ? error.message : 'Unable to read or save the selected file. Your library was not replaced.' } };
      }
    });
  }
  handle(LIBRARY_FILE_CHANNELS.open, async (event, args) => {
    if (args.length) throw new PortableDataError();
    const selected = await ports.open(event);
    if (!trusted(event)) throw new PortableDataError();
    if (typeof selected !== 'object' || selected === null || !('canceled' in selected) ||
      typeof selected.canceled !== 'boolean' || !('filePaths' in selected) || !Array.isArray(selected.filePaths)) throw new PortableDataError();
    if (selected.canceled) return { status: 'cancelled' };
    if (selected.filePaths.length !== 1) throw new PortableDataError();
    const path: unknown = selected.filePaths[0];
    assertFilePath(path, 'json');
    const content = await ports.read(path);
    if (!trusted(event)) throw new PortableDataError();
    parseLibraryBackup(content);
    return { status: 'completed', value: content };
  });
  handle(LIBRARY_FILE_CHANNELS.save, async (event, args) => {
    if (args.length !== 1) throw new PortableDataError();
    const { extension, data } = output(args[0]);
    const selected = await ports.save(event, extension);
    if (!trusted(event)) throw new PortableDataError();
    // Electron SaveDialogReturnValue also contains bookmark on some platforms.
    if (typeof selected !== 'object' || selected === null || !('canceled' in selected) ||
      typeof selected.canceled !== 'boolean') throw new PortableDataError();
    if (selected.canceled) return { status: 'cancelled' };
    const path = 'filePath' in selected ? selected.filePath : undefined;
    assertFilePath(path, extension);
    await ports.write(path, extension, data);
    return { status: 'completed', value: null };
  });
}
