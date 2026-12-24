// SPDX-License-Identifier: Apache-2.0
//
// A strict reader of the ZIP archives a dossier is delivered in: stored entries only, as `buildEvidenceZip` writes them.
// It needs no library and no network. Anything it does not understand is a refusal with a code, never a guess:
// compression, flags, extra data, duplicate or unsafe names, a size or a CRC that disagrees with the entry, bytes in the
// archive that no entry owns.

import zlib from 'node:zlib';
const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
export const MAX_ENTRIES = 100000;
export const MAX_NAME_BYTES = 1024;

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

// zlib.crc32 (Node 20.15 and 22.2 onwards) runs in native code: the loop below costs 4 s for 96 MB and stops the process. It stays as the fallback and as the reference of the test.
export function crc32Reference(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
export const crc32 = typeof zlib.crc32 === 'function' ? (buffer) => zlib.crc32(buffer) >>> 0 : crc32Reference;

export class ZipError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const unsafeName = (name) => name === '' || name.startsWith('/') || name.endsWith('/') || name.includes('\\') || name.includes('\0') || /^[A-Za-z]:/u.test(name) || name.split('/').some((part) => part === '' || part === '.' || part === '..');

/** Reads the archive. Returns `[{ name, content }]` in the order of the central directory; throws `ZipError`. */
export function readZip(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buffer.length < 22) throw new ZipError('ZIP_TOO_SHORT', 'The file is too short to be an archive.');
  let end = -1;
  for (let at = buffer.length - 22; at >= Math.max(0, buffer.length - 22 - 0xffff); at -= 1) {
    if (buffer.readUInt32LE(at) === END && at + 22 + buffer.readUInt16LE(at + 20) === buffer.length) { end = at; break; }
  }
  if (end < 0) throw new ZipError('ZIP_NO_END', 'No end of central directory record: not a ZIP archive, or it is truncated.');
  const count = buffer.readUInt16LE(end + 10);
  if (buffer.readUInt16LE(end + 8) !== count || buffer.readUInt16LE(end + 4) !== 0 || buffer.readUInt16LE(end + 6) !== 0) throw new ZipError('ZIP_UNSUPPORTED', 'Split archives are not supported.');
  if (count > MAX_ENTRIES) throw new ZipError('ZIP_TOO_MANY_ENTRIES', 'The archive lists too many entries.');
  const centralSize = buffer.readUInt32LE(end + 12);
  const centralOffset = buffer.readUInt32LE(end + 16);
  if (centralOffset + centralSize !== end) throw new ZipError('ZIP_LAYOUT', 'The central directory does not end where the end record begins.');
  const entries = [];
  const names = new Set();
  let cursor = centralOffset;
  let expectedLocal = 0;
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > end || buffer.readUInt32LE(cursor) !== CENTRAL) throw new ZipError('ZIP_CENTRAL', 'A central directory entry is damaged.');
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const crc = buffer.readUInt32LE(cursor + 16);
    const compressed = buffer.readUInt32LE(cursor + 20);
    const size = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    if (flags !== 0 || method !== 0) throw new ZipError('ZIP_UNSUPPORTED', 'Only stored, unflagged entries are supported (a dossier is never compressed).');
    if (compressed !== size) throw new ZipError('ZIP_SIZE', 'Compressed and plain sizes differ for a stored entry.');
    if (extraLength !== 0 || commentLength !== 0) throw new ZipError('ZIP_UNSUPPORTED', 'Extra data and comments are not part of a dossier archive.');
    if (nameLength > MAX_NAME_BYTES) throw new ZipError('ZIP_NAME', `An entry name is longer than ${MAX_NAME_BYTES} bytes.`);
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength);
    if (unsafeName(name)) throw new ZipError('ZIP_NAME', `Unsafe entry name: ${JSON.stringify(name)}.`);
    if (names.has(name)) throw new ZipError('ZIP_DUPLICATE', `The entry ${name} occurs twice.`);
    names.add(name);
    if (localOffset !== expectedLocal || localOffset + 30 > centralOffset || buffer.readUInt32LE(localOffset) !== LOCAL) throw new ZipError('ZIP_LAYOUT', `The local header of ${name} is not where the archive layout puts it.`);
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    if (buffer.readUInt16LE(localOffset + 6) !== 0 || buffer.readUInt16LE(localOffset + 8) !== 0 || localExtraLength !== 0) throw new ZipError('ZIP_UNSUPPORTED', `The local header of ${name} has flags, compression or extra data.`);
    if (localNameLength !== nameLength || buffer.toString('utf8', localOffset + 30, localOffset + 30 + localNameLength) !== name) throw new ZipError('ZIP_LAYOUT', `The local and central names of ${name} differ.`);
    if (buffer.readUInt32LE(localOffset + 14) !== crc || buffer.readUInt32LE(localOffset + 18) !== size || buffer.readUInt32LE(localOffset + 22) !== size) throw new ZipError('ZIP_LAYOUT', `The local header of ${name} disagrees with the central directory.`);
    const dataStart = localOffset + 30 + localNameLength;
    if (dataStart + size > centralOffset) throw new ZipError('ZIP_LAYOUT', `The data of ${name} runs into the central directory.`);
    const content = buffer.subarray(dataStart, dataStart + size);
    if (crc32(content) !== crc) throw new ZipError('ZIP_CRC', `The CRC-32 of ${name} does not match its bytes.`);
    entries.push({ name, content });
    expectedLocal = dataStart + size;
    cursor += 46 + nameLength;
  }
  if (cursor !== end) throw new ZipError('ZIP_LAYOUT', 'The central directory holds bytes that no entry owns.');
  if (expectedLocal !== centralOffset) throw new ZipError('ZIP_LAYOUT', 'The archive holds bytes between the entries and the central directory that no entry owns.');
  return entries;
}
