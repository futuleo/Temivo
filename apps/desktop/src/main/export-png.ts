import { inflateSync } from 'node:zlib';
import { assertExportDimensions, PortableDataError } from '@temivo/core';

const CHUNK_TYPES = { IHDR: 0x49484452, IDAT: 0x49444154, IEND: 0x49454e44 } as const;

function crc(bytes: Uint8Array): number {
  let result = 0xffffffff;
  for (const byte of bytes) {
    result ^= byte;
    for (let bit = 0; bit < 8; bit += 1) result = (result >>> 1) ^ (result & 1 ? 0xedb88320 : 0);
  }
  return (result ^ 0xffffffff) >>> 0;
}

export function decodeExportPng(data: string, width: number, height: number): Uint8Array {
  assertExportDimensions(width, height);
  if (typeof data !== 'string' || data.length > 32_000_000 ||
    !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new PortableDataError();
  const encoded = data.slice('data:image/png;base64,'.length);
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.toString('base64') !== encoded) throw new PortableDataError();
  if (!bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new PortableDataError();
  let offset = 8, channels = 0, ended = false, seenData = false;
  const compressed: Buffer[] = [];
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > bytes.length || length > 24_000_000) throw new PortableDataError();
    const type = bytes.readUInt32BE(offset + 4);
    const chunk = bytes.subarray(offset + 8, end - 4);
    if (crc(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) throw new PortableDataError();
    if (type === CHUNK_TYPES.IHDR && offset === 8 && length === 13) {
      if (chunk.readUInt32BE(0) !== width || chunk.readUInt32BE(4) !== height ||
        chunk[8] !== 8 || (chunk[9] !== 2 && chunk[9] !== 6) ||
        chunk[10] !== 0 || chunk[11] !== 0 || chunk[12] !== 0) throw new PortableDataError();
      channels = chunk[9] === 6 ? 4 : 3;
    } else if (type === CHUNK_TYPES.IDAT && channels && !ended) {
      compressed.push(chunk);
      seenData = true;
    } else if (type === CHUNK_TYPES.IEND && channels && seenData && length === 0 && end === bytes.length) ended = true;
    else throw new PortableDataError();
    offset = end;
  }
  if (!ended || offset !== bytes.length) throw new PortableDataError();
  const stride = width * channels + 1;
  let raw: Buffer;
  try { raw = inflateSync(Buffer.concat(compressed), { maxOutputLength: height * stride }); }
  catch { throw new PortableDataError(); }
  if (raw.length !== height * stride) throw new PortableDataError();
  for (let row = 0; row < height; row += 1) if (raw[row * stride]! > 4) throw new PortableDataError();
  return bytes;
}
