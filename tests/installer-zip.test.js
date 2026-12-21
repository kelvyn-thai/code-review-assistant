import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStoredZip } from '../scripts/package-release.mjs';
import { extractStoredZip, readStoredZip } from '../installer/zip.mjs';
import { rawZip } from './fixtures/installer/zipwriter.mjs';

const rejects = (zip, pattern, limits) => assert.throws(() => readStoredZip(zip, limits), (e) => e.exitCode === 5 && pattern.test(e.message));

test('a zip written by the release script reads back unchanged', () => {
  const zip = createStoredZip([{ name: 'a/b.txt', data: 'hello' }, { name: 'empty.txt', data: '' }]);
  assert.deepEqual(readStoredZip(zip).map((e) => [e.name, e.data.toString()]), [['a/b.txt', 'hello'], ['empty.txt', '']]);
});

for (const [label, name] of [['parent segment', '../evil.txt'], ['nested parent segment', 'a/../../evil.txt'], ['absolute path', '/etc/evil.txt'], ['drive path', 'C:/evil.txt'], ['backslash', 'a\\evil.txt'], ['empty segment', 'a//evil.txt'], ['dot segment', './evil.txt'], ['NUL', 'a\0b.txt']]) {
  test(`zip-slip: rejects ${label}`, () => rejects(rawZip([{ name, data: 'x' }]), /unsafe path/));
}

test('rejects symlink and special-file entries', () => {
  rejects(rawZip([{ name: 'link', data: '/etc/hosts', mode: 0o120777 }]), /symlink/);
  rejects(rawZip([{ name: 'fifo', data: '', mode: 0o010644 }]), /special file/);
});

test('rejects symlink mode bits whatever system the archive claims to come from', () => {
  for (const host of [0, 10, 19]) rejects(rawZip([{ name: 'link', data: '/etc/hosts', mode: 0o120777, host }]), /symlink/);
  assert.equal(readStoredZip(rawZip([{ name: 'plain.txt', data: 'x', mode: 0, host: 0 }])).length, 1);
});

test('rejects names with DEL or bidirectional control characters, and does not echo them', () => {
  for (const ch of ['\x7f', '\u202e', '\u200f', '\u2066', '\u061c']) {
    assert.throws(() => readStoredZip(rawZip([{ name: `a${ch}gpj.exe`, data: 'x' }])), (e) => e.exitCode === 5 && /unsafe path/.test(e.message) && !e.message.includes(ch));
  }
});

test('rejects duplicate entries, including ones that differ only by case', () => {
  rejects(rawZip([{ name: 'a.txt', data: '1' }, { name: 'a.txt', data: '2' }]), /duplicate/);
  rejects(rawZip([{ name: 'a.txt', data: '1' }, { name: 'A.TXT', data: '2' }]), /duplicate/);
});

test('rejects a file that sits inside another file', () => {
  rejects(rawZip([{ name: 'a', data: '1' }, { name: 'a/b', data: '2' }]), /inside a file/);
});

test('rejects oversized entries, too many bytes and too many entries', () => {
  rejects(rawZip([{ name: 'big', data: Buffer.alloc(11) }]), /larger than 10 bytes/, { entries: 5, entryBytes: 10, totalBytes: 100 });
  rejects(rawZip([{ name: 'a', data: Buffer.alloc(8) }, { name: 'b', data: Buffer.alloc(8) }]), /in total/, { entries: 5, entryBytes: 10, totalBytes: 12 });
  rejects(rawZip([1, 2, 3].map((n) => ({ name: `f${n}`, data: 'x' }))), /more than 2 entries/, { entries: 2, entryBytes: 10, totalBytes: 100 });
});

test('rejects compressed, encrypted, corrupt and mismatched entries', () => {
  rejects(rawZip([{ name: 'a', data: 'x', method: 8 }]), /compressed/);
  rejects(rawZip([{ name: 'a', data: 'x', flags: 0x801 }]), /encrypted/);
  rejects(rawZip([{ name: 'a', data: 'x', crc: 123 }]), /checksum/);
  rejects(rawZip([{ name: 'a', localName: 'b', data: 'x' }]), /does not match its header/);
  rejects(createStoredZip([{ name: 'a', data: 'x' }]).subarray(0, 40), /end-of-archive/);
  rejects(Buffer.from('not a zip at all, definitely'), /end-of-archive/);
});

test('extraction writes nothing at all when any entry is unsafe', () => {
  const dest = join(mkdtempSync(join(tmpdir(), 'zip-')), 'out');
  assert.throws(() => extractStoredZip(rawZip([{ name: 'ok.txt', data: 'x' }, { name: '../evil.txt', data: 'x' }]), dest), /unsafe path/);
  assert.equal(existsSync(dest), false);
  assert.equal(existsSync(join(dest, '..', 'evil.txt')), false);
});

test('extraction creates files and folders from a good archive and never overwrites', () => {
  const dest = join(mkdtempSync(join(tmpdir(), 'zip-')), 'out');
  extractStoredZip(createStoredZip([{ name: 'a/b/c.txt', data: 'deep' }]), dest);
  assert.equal(readFileSync(join(dest, 'a/b/c.txt'), 'utf8'), 'deep');
  assert.throws(() => extractStoredZip(createStoredZip([{ name: 'a/b/c.txt', data: 'again' }]), dest), /EEXIST/);
});
