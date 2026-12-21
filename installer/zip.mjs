import fs from 'node:fs';
import path from 'node:path';
import { CliError, EXIT, safeRel } from './util.mjs';

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let value = n;
  for (let i = 0; i < 8; i += 1) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
  return value >>> 0;
});

export const crc32 = (data) => {
  let crc = 0xffffffff;
  for (const byte of data) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

export const ZIP_LIMITS = { entries: 2000, entryBytes: 16 * 1024 * 1024, totalBytes: 48 * 1024 * 1024 };

const bad = (why) => new CliError(EXIT.INTEGRITY, `Unsafe or unsupported zip: ${why}. Nothing was extracted.`);
const decoder = new TextDecoder('utf-8', { fatal: true });
// Control characters, DEL and bidirectional overrides can make a name display as something it is not.
const UNSAFE_NAME = /[\x00-\x1f\x7f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const UNSAFE_NAME_ALL = new RegExp(UNSAFE_NAME.source, 'g');

export function readStoredZip(buf, limits = ZIP_LIMITS) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw bad('no end-of-archive record');
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (buf.readUInt16LE(eocd + 4) !== 0 || buf.readUInt16LE(eocd + 6) !== 0 || buf.readUInt16LE(eocd + 8) !== count) throw bad('multi-disk archive');
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw bad('zip64 is not supported');
  if (count > limits.entries) throw bad(`more than ${limits.entries} entries`);
  if (cdOffset + cdSize > eocd) throw bad('corrupt directory');

  const files = [];
  const seen = new Set();
  const dirs = new Set();
  let total = 0;
  let pos = cdOffset;
  for (let n = 0; n < count; n += 1) {
    if (pos + 46 > cdOffset + cdSize || buf.readUInt32LE(pos) !== 0x02014b50) throw bad('corrupt directory entry');
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const size = buf.readUInt32LE(pos + 24);
    const storedSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const attrs = buf.readUInt32LE(pos + 38);
    const localAt = buf.readUInt32LE(pos + 42);
    if (pos + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) throw bad('corrupt directory entry');
    let name;
    try {
      name = decoder.decode(buf.subarray(pos + 46, pos + 46 + nameLen));
    } catch {
      throw bad('a name is not valid UTF-8');
    }
    pos += 46 + nameLen + extraLen + commentLen;

    const isDir = name.endsWith('/');
    const rel = isDir ? name.slice(0, -1) : name;
    if (!safeRel(rel) || UNSAFE_NAME.test(rel)) throw bad(`unsafe path "${name.replace(UNSAFE_NAME_ALL, '?').slice(0, 60)}"`);
    if (flags & 1) throw bad('encrypted entry');
    if (method !== 0 || size !== storedSize || size === 0xffffffff) throw bad(`entry "${rel}" is compressed or zip64`);
    const type = (attrs >>> 16) & 0o170000;
    if (type === 0o120000) throw bad(`symlink entry "${rel}"`);
    if (type !== 0 && type !== (isDir ? 0o040000 : 0o100000)) throw bad(`special file entry "${rel}"`);
    const key = rel.normalize('NFC').toLowerCase();
    if (seen.has(key)) throw bad(`duplicate entry "${rel}"`);
    seen.add(key);
    if (isDir) {
      dirs.add(key);
      continue;
    }
    if (size > limits.entryBytes) throw bad(`entry "${rel}" is larger than ${limits.entryBytes} bytes`);
    total += size;
    if (total > limits.totalBytes) throw bad(`more than ${limits.totalBytes} bytes in total`);
    if (localAt + 30 > cdOffset || buf.readUInt32LE(localAt) !== 0x04034b50) throw bad(`entry "${rel}" has no local header`);
    const lNameLen = buf.readUInt16LE(localAt + 26);
    const start = localAt + 30 + lNameLen + buf.readUInt16LE(localAt + 28);
    if (!buf.subarray(localAt + 30, localAt + 30 + lNameLen).equals(Buffer.from(name)) || start + size > cdOffset) throw bad(`entry "${rel}" does not match its header`);
    const data = buf.subarray(start, start + size);
    if (crc32(data) !== crc) throw bad(`entry "${rel}" fails its checksum`);
    files.push({ name: rel, data, key });
  }
  for (const { name, key } of files) {
    const parts = key.split('/');
    for (let i = 1; i < parts.length; i += 1) if (seen.has(parts.slice(0, i).join('/')) && !dirs.has(parts.slice(0, i).join('/'))) throw bad(`"${name}" sits inside a file`);
  }
  return files.map(({ name, data }) => ({ name, data }));
}

export function extractStoredZip(buf, dest, limits) {
  const entries = readStoredZip(buf, limits);
  const root = path.resolve(dest);
  fs.mkdirSync(root, { recursive: true });
  for (const { name, data } of entries) {
    const file = path.resolve(root, name);
    if (!file.startsWith(root + path.sep)) throw bad(`path escapes the target: ${name.slice(0, 60)}`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data, { flag: 'wx', mode: 0o644 });
  }
  return entries.map((e) => e.name);
}
