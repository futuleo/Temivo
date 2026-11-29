import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { deflateSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMapLibrary, createTopicMap, serializeLibraryBackup } from '@temivo/core';
import type { IpcMainInvokeEvent } from 'electron';
import { LIBRARY_FILE_CHANNELS } from '../shared/desktop-api';
import { registerLibraryFilesIpc } from './library-files-ipc';
import type { LibraryFilePorts } from './library-files-ipc';
import { assertFilePath, FILE_BYTE_LIMIT, readBackupFile, writeExportFile } from './library-file-io';
import { decodeExportPng } from './export-png';

const ipc = vi.hoisted(() => ({ handlers: new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>() }));
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>) => ipc.handlers.set(name, handler) } }));
const library = createMapLibrary([createTopicMap('one', 'root', '<script>Full text</script>')]);
const backup = serializeLibraryBackup(library);
const event = {} as IpcMainInvokeEvent;
let directory = '';
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'temivo-stage4-files-'));
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  ipc.handlers.clear();
});
afterEach(async () => { await rm(directory, { recursive: true, force: true }); vi.restoreAllMocks(); });

function setup(overrides: Partial<LibraryFilePorts> = {}, trusted = vi.fn(() => true)) {
  const ports: LibraryFilePorts = {
    open: vi.fn(async () => ({ canceled: false, filePaths: [join(directory, 'fixture.json')] })),
    save: vi.fn(async (_event, extension) => ({ canceled: false, filePath: join(directory, `export.${extension}`) })),
    read: vi.fn(async () => backup), write: vi.fn(async () => undefined), ...overrides,
  };
  registerLibraryFilesIpc(ports, trusted);
  return { ports, trusted, open: (...args: unknown[]) => ipc.handlers.get(LIBRARY_FILE_CHANNELS.open)!(event, ...args),
    save: (...args: unknown[]) => ipc.handlers.get(LIBRARY_FILE_CHANNELS.save)!(event, ...args) };
}

function crc(bytes: Buffer): number {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  }
  return (value ^ 0xffffffff) >>> 0;
}
function png(options: { color?: number; filter?: number; raw?: Buffer; width?: number; height?: number; chunks?: string[] } = {}): string {
  const chunk = (type: string, payload: Buffer) => {
    const size = Buffer.alloc(4), checksum = Buffer.alloc(4);
    size.writeUInt32BE(payload.length);
    const content = Buffer.concat([Buffer.from(type), payload]);
    checksum.writeUInt32BE(crc(content));
    return Buffer.concat([size, content, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(options.width ?? 1, 0); header.writeUInt32BE(options.height ?? 1, 4);
  header[8] = 8; header[9] = options.color ?? 6;
  const chunks = [
    chunk('IHDR', header), chunk('IDAT', deflateSync(options.raw ?? Buffer.from([options.filter ?? 0, 255, 255, 255, 255]))),
    ...(options.chunks ?? []).map((type) => chunk(type, Buffer.alloc(0))), chunk('IEND', Buffer.alloc(0)),
  ];
  return `data:image/png;base64,${Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ...chunks]).toString('base64')}`;
}

function highBitChunk(type: string, byteIndex: number | null): string {
  const bytes = Buffer.from(png().split(',')[1]!, 'base64');
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + length + 12;
    if (bytes.subarray(offset + 4, offset + 8).equals(Buffer.from(type))) {
      for (let index = 0; index < 4; index += 1) {
        if (byteIndex === null || byteIndex === index) bytes[offset + 4 + index] = bytes[offset + 4 + index]! | 0x80;
      }
      bytes.writeUInt32BE(crc(bytes.subarray(offset + 4, end - 4)), end - 4);
      return `data:image/png;base64,${bytes.toString('base64')}`;
    }
    offset = end;
  }
  throw new Error('The PNG fixture chunk was not found.');
}

describe('fixed native file IPC', () => {
  it.each(['IHDR', 'IDAT', 'IEND'])('rejects CRC-correct high-bit %s chunk names before save dialog/write', async (type) => {
    for (const byteIndex of [null, 0, 1, 2, 3]) {
      const { ports, save } = setup();
      expect(await save({ kind: 'png', data: highBitChunk(type, byteIndex), width: 1, height: 1 }))
        .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
      expect(ports.save).not.toHaveBeenCalled();
      expect(ports.write).not.toHaveBeenCalled();
    }
  });
  it('authorizes before inspecting hostile inputs, dialogs or file access', async () => {
    const { ports, open, save } = setup({}, vi.fn(() => false));
    const hostile = new Proxy({}, { get() { throw new Error('must not parse'); }, ownKeys() { throw new Error('must not inspect'); } });
    expect(await open(hostile)).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(await save(hostile)).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    for (const port of Object.values(ports)) expect(port).not.toHaveBeenCalled();
  });
  it('opens validated portable content only, saves canonical backup/svg/markdown and never exposes paths', async () => {
    const { ports, open, save } = setup();
    expect(await open()).toEqual({ ok: true, value: { status: 'completed', value: backup } });
    for (const request of [{ kind: 'backup', content: backup }, { kind: 'map', library, mapId: 'one', format: 'svg' },
      { kind: 'map', library, mapId: 'one', format: 'markdown' }, { kind: 'png', data: png(), width: 1, height: 1 }]) {
      expect(await save(request)).toEqual({ ok: true, value: { status: 'completed', value: null } });
    }
    expect(ports.write).toHaveBeenCalledTimes(4);
    expect(new TextDecoder().decode(vi.mocked(ports.write).mock.calls[1]![2])).not.toContain('<script>');
    expect(JSON.stringify(await save({ kind: 'backup', content: backup }))).not.toContain(directory);
  });
  it('uses real fixture IO and never touches existing user files', async () => {
    await writeFile(join(directory, 'fixture.json'), backup);
    const { open, save } = setup({ read: readBackupFile, write: writeExportFile });
    expect(await open()).toMatchObject({ ok: true });
    expect(await save({ kind: 'backup', content: backup })).toMatchObject({ ok: true });
    expect(await readFile(join(directory, 'export.json'), 'utf8')).toBe(backup);
    expect(await readdir(directory)).toEqual(['export.json', 'fixture.json']);
  });
  it('reports dialog cancellation as cancellation, not backup/import success', async () => {
    const { ports, open, save } = setup({
      open: vi.fn(async () => ({ canceled: true, filePaths: [] })),
      save: vi.fn(async () => ({ canceled: true })),
    });
    expect(await open()).toEqual({ ok: true, value: { status: 'cancelled' } });
    expect(await save({ kind: 'backup', content: backup })).toEqual({ ok: true, value: { status: 'cancelled' } });
    expect(ports.read).not.toHaveBeenCalled(); expect(ports.write).not.toHaveBeenCalled();
  });
  it.each([null, {}, { canceled: 1, filePaths: [] }, { canceled: false, filePaths: [] },
    { canceled: false, filePaths: ['/tmp/a.json', '/tmp/b.json'] }, { canceled: false, filePaths: [42] },
    { canceled: false, filePaths: ['relative.json'] }, { canceled: false, filePaths: ['/tmp/app.exe'] }])(
    'rejects malformed native open result %j before IO', async (selected) => {
      const { ports, open } = setup({ open: vi.fn(async () => selected) });
      expect(await open()).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
      expect(ports.read).not.toHaveBeenCalled();
    });
  it.each([null, {}, { canceled: 'no' }, { canceled: false }, { canceled: false, filePath: '/tmp/wrong.exe' }])(
    'rejects malformed native save result %j before write', async (selected) => {
      const { ports, save } = setup({ save: vi.fn(async () => selected) });
      expect(await save({ kind: 'backup', content: backup })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
      expect(ports.write).not.toHaveBeenCalled();
    });
  it('rejects a destroyed/replaced owner after either native dialog and after read', async () => {
    for (const mode of ['open', 'save', 'read']) {
      const trusted = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(mode === 'read').mockReturnValue(false);
      const fixture = setup({}, trusted);
      const result = mode === 'save' ? await fixture.save({ kind: 'backup', content: backup }) : await fixture.open();
      expect(result).toMatchObject({ ok: false });
      if (mode !== 'read') expect(fixture.ports.read).not.toHaveBeenCalled();
      expect(fixture.ports.write).not.toHaveBeenCalled();
    }
  });
  it.each([undefined, null, [], {}, { kind: 'other' }, { kind: 'backup', content: 4 }, { kind: 'backup', content: '{}' },
    { kind: 'backup', content: backup, rawPath: '/tmp/forbidden' }, { kind: 'map', library, mapId: 4, format: 'svg' },
    { kind: 'map', library, mapId: 'one', format: 'exe' }, { kind: 'png', data: 4, width: 1, height: 1 }])(
    'rejects invalid exports %j before dialogs', async (request) => {
      const { ports, save } = setup();
      expect(await save(request)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
      expect(ports.save).not.toHaveBeenCalled();
    });
  it('rejects arity and invalid read data; sanitizes every dialog/IO failure', async () => {
    const fixture = setup();
    expect(await fixture.open('not-allowed')).toMatchObject({ ok: false });
    expect(await fixture.save()).toMatchObject({ ok: false });
    expect(await fixture.save({}, {})).toMatchObject({ ok: false });
    const invalid = setup({ read: vi.fn(async () => '{}') });
    expect(await invalid.open()).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    for (const port of ['open', 'save', 'read', 'write'] as const) {
      const failed = setup({ [port]: vi.fn(async () => { throw new Error('/private/synthetic-secret-path'); }) });
      const result = port === 'open' || port === 'read' ? await failed.open() : await failed.save({ kind: 'backup', content: backup });
      expect(result).toMatchObject({ ok: false, error: { code: 'STORAGE_ERROR' } });
      expect(JSON.stringify(result)).not.toContain('private');
    }
  });
});

describe('bounded native fixture IO', () => {
  it('reads exact UTF8 and atomically replaces only the selected fixture', async () => {
    const path = join(directory, 'test.json');
    await writeFile(path, backup);
    expect(await readBackupFile(path)).toBe(backup);
    await writeExportFile(path, 'json', new TextEncoder().encode('replacement'));
    expect(await readFile(path, 'utf8')).toBe('replacement');
    expect(await readdir(directory)).toEqual(['test.json']);
    expect(() => assertFilePath(join(directory, 'UPPER.JSON'), 'json')).not.toThrow();
  });
  it('rejects empty/oversized/nonUTF8/symlink/directory/invalid paths without unbounded reads', async () => {
    const path = join(directory, 'test.json');
    for (const content of [Buffer.alloc(0), Buffer.alloc(FILE_BYTE_LIMIT + 1), Buffer.from([255])]) {
      await writeFile(path, content);
      await expect(readBackupFile(path)).rejects.toThrow();
    }
    const link = join(directory, 'link.json');
    await symlink(path, link);
    await expect(readBackupFile(link)).rejects.toThrow();
    await expect(readBackupFile(directory)).rejects.toThrow();
    for (const value of [1, '', 'relative.json', '/tmp/a.exe', '/tmp/a\u0000.json', '/tmp/' + 'x'.repeat(4096) + '.json']) {
      expect(() => assertFilePath(value, 'json')).toThrow();
    }
  });
  it('rejects invalid write sizes and cleans temporary files after a rename failure', async () => {
    await expect(writeExportFile(join(directory, 'test.json'), 'json', new Uint8Array())).rejects.toThrow();
    await expect(writeExportFile(join(directory, 'test.json'), 'json', new Uint8Array(24_000_001))).rejects.toThrow();
    // A fixture directory cannot be replaced by a regular file.
    const destination = join(directory, 'directory.json');
    const { mkdir } = await import('node:fs/promises');
    await mkdir(destination);
    await expect(writeExportFile(destination, 'json', Buffer.from('data'))).rejects.toThrow();
    expect(await readdir(directory)).toEqual(['directory.json']);
    await expect(writeExportFile(join(directory, 'missing', 'test.json'), 'json', Buffer.from('data'))).rejects.toThrow();
  });
});

describe('actual bounded PNG validation', () => {
  it.each(['IHDR', 'IDAT', 'IEND'])('rejects CRC-correct high-bit %s chunk names without lossy decoding', (type) => {
    for (const byteIndex of [null, 0, 1, 2, 3]) {
      const data = highBitChunk(type, byteIndex);
      const bytes = Buffer.from(data.split(',')[1]!, 'base64');
      if (type === 'IHDR' && byteIndex === null) expect(bytes.subarray(12, 16).toString('hex')).toBe('c9c8c4d2');
      expect(() => decodeExportPng(data, 1, 1)).toThrow();
    }
  });
  it('validates signature, exact dimensions, CRC, decompression, channels and row filters', () => {
    expect(decodeExportPng(png(), 1, 1).length).toBeGreaterThan(60);
    expect(decodeExportPng(png({ color: 2, raw: Buffer.from([4, 255, 255, 255]) }), 1, 1).length).toBeGreaterThan(60);
    for (const data of ['', 'data:image/svg+xml;base64,YQ==', 'data:image/png;base64,YQ==', png({ width: 2 }),
      png({ height: 2 }), png({ color: 0 }), png({ filter: 5 }), png({ raw: Buffer.from([0]) }), png({ raw: Buffer.alloc(20) }),
      png({ chunks: ['evil'] }), png().slice(0, -12), png().replace('iVBOR', 'aaaaa')]) {
      expect(() => decodeExportPng(data, 1, 1)).toThrow();
    }
    const bytes = Buffer.from(png().split(',')[1]!, 'base64');
    bytes[30] = 255;
    expect(() => decodeExportPng(`data:image/png;base64,${bytes.toString('base64')}`, 1, 1)).toThrow();
    const noEnd = Buffer.from(png().split(',')[1]!, 'base64').subarray(0, -12);
    expect(() => decodeExportPng(`data:image/png;base64,${noEnd.toString('base64')}`, 1, 1)).toThrow();
    expect(() => decodeExportPng(png(), 8193, 1)).toThrow();
  });
});
