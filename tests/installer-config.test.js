import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildEntry, commitConfig, entryDiff, entryHash, entryState, normalizesFormatting, readClientConfig, showEntry, withEntry } from '../installer/client-config.mjs';
import { redact, writeFileAtomic } from '../installer/util.mjs';

const entry = (over = {}) => buildEntry({ node: '/n/node', serverPath: '/i/current/bridge/server.mjs', claudeBin: '/b/claude', glabBin: '/b/glab', ...over });
const tmp = () => mkdtempSync(join(tmpdir(), 'cfg-'));
const write = (text, mode = 0o644) => {
  const file = join(tmp(), 'claude_desktop_config.json');
  writeFileSync(file, text, { mode });
  fs.chmodSync(file, mode);
  return file;
};
const FOREIGN = { mcpServers: { other: { command: 'x', args: ['y'], env: { KEY: 'v' } }, second: { command: 'z' } }, globalShortcut: 'Ctrl+Space', nested: { a: [1, 2, { b: null }] } };

test('merging changes only mcpServers.cra-bridge and keeps every other key, server and the 2-space style', () => {
  const file = write(`${JSON.stringify(FOREIGN, null, 2)}\n`);
  const cfg = readClientConfig(file);
  const text = withEntry(cfg, entry());
  const result = JSON.parse(text);
  assert.deepEqual({ ...result, mcpServers: { ...result.mcpServers, 'cra-bridge': undefined } }, { ...FOREIGN, mcpServers: { ...FOREIGN.mcpServers, 'cra-bridge': undefined } });
  assert.deepEqual(result.mcpServers['cra-bridge'], entry());
  assert.equal(text, `${JSON.stringify({ ...FOREIGN, mcpServers: { ...FOREIGN.mcpServers, 'cra-bridge': entry() } }, null, 2)}\n`);
  assert.equal(normalizesFormatting(cfg), false);
});

test('tab indent, CRLF line endings and a missing final newline are kept', () => {
  const tab = readClientConfig(write(`${JSON.stringify({ a: 1 }, null, '\t')}\n`));
  assert.match(withEntry(tab, entry()), /^\{\n\t"a": 1,\n\t"mcpServers": \{\n\t\t"cra-bridge"/);
  const crlf = readClientConfig(write(JSON.stringify({ a: 1 }, null, 2).replaceAll('\n', '\r\n')));
  const text = withEntry(crlf, entry());
  assert.match(text, /\r\n/);
  assert.doesNotMatch(text.replaceAll('\r\n', ''), /\n/);
  assert.equal(text.endsWith('}'), true);
});

test('a missing or empty file starts from an empty object', () => {
  const missing = readClientConfig(join(tmp(), 'nope.json'));
  assert.equal(missing.exists, false);
  assert.deepEqual(JSON.parse(withEntry(missing, entry())), { mcpServers: { 'cra-bridge': entry() } });
  assert.deepEqual(readClientConfig(write('  \n')).data, {});
});

test('invalid JSON, non-objects and a bad mcpServers are refused without echoing file content', () => {
  const planted = ['{"mcpServers": {"x": {"env": {"TOKEN": "visible-planted-value"', '[1,2]', '"text"', '{"mcpServers": []}'];
  for (const text of planted) {
    const file = write(text);
    assert.throws(() => readClientConfig(file), (e) => e.exitCode === 3 && !e.message.includes('visible-planted-value') && /not touched|not valid JSON|not an object/.test(e.message), text);
    assert.equal(readFileSync(file, 'utf8'), text);
  }
});

test('entryState tells our entry, a changed entry and a foreign entry apart', () => {
  const ours = entry();
  const cfg = (e) => readClientConfig(write(JSON.stringify({ mcpServers: e ? { 'cra-bridge': e } : {} })));
  assert.equal(entryState(cfg(null), ours, null), 'absent');
  assert.equal(entryState(cfg(ours), ours, null), 'identical');
  const older = entry({ claudeBin: '/old/claude' });
  assert.equal(entryState(cfg(older), ours, entryHash(older)), 'ours');
  assert.equal(entryState(cfg(older), ours, null), 'foreign');
  assert.equal(entryState(cfg({ command: 'else' }), ours, entryHash(older)), 'foreign');
  assert.equal(entryHash({ b: 1, a: { d: 1, c: 2 } }), entryHash({ a: { c: 2, d: 1 }, b: 1 }));
});

test('commitConfig backs up first (same bytes and mode), then replaces atomically', () => {
  const original = `${JSON.stringify(FOREIGN, null, 2)}\n`;
  const file = write(original, 0o640);
  const cfg = readClientConfig(file);
  const backup = commitConfig(cfg, withEntry(cfg, entry()), { now: new Date('2026-01-02T03:04:05.678Z') });
  assert.match(backup, /\.cra-backup-20260102T030405678Z$/);
  assert.equal(readFileSync(backup, 'utf8'), original);
  assert.equal(statSync(backup).mode & 0o777, 0o640);
  assert.equal(statSync(file).mode & 0o777, 0o640);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).mcpServers['cra-bridge'].command, '/n/node');
  assert.deepEqual(readdirSync(join(file, '..')).filter((n) => n.includes('.cra-tmp-')), []);
});

test('only the last 5 backups are kept', () => {
  const file = write('{}\n');
  for (let i = 0; i < 8; i += 1) {
    const cfg = readClientConfig(file);
    commitConfig(cfg, withEntry(cfg, entry({ claudeBin: `/b/claude${i}` })), { now: new Date(Date.UTC(2026, 0, 1, 0, 0, i)) });
  }
  const backups = readdirSync(join(file, '..')).filter((n) => n.includes('.cra-backup-')).sort();
  assert.equal(backups.length, 5);
  assert.match(backups[0], /T000003/);
});

test('a crash between the temp write and the rename leaves the original file and no temp file', () => {
  const original = '{"keep":true}\n';
  const file = write(original);
  const cfg = readClientConfig(file);
  const crashing = { ...fs, renameSync: () => { throw new Error('simulated crash'); } };
  assert.throws(() => commitConfig(cfg, withEntry(cfg, entry()), { io: crashing }), /simulated crash/);
  assert.equal(readFileSync(file, 'utf8'), original);
  assert.deepEqual(readdirSync(join(file, '..')).filter((n) => n.includes('.cra-tmp-')), []);
});

test('writeFileAtomic applies the requested mode', () => {
  const file = join(tmp(), 'x.json');
  writeFileAtomic(file, '{}', 0o600);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test('a foreign entry is shown without its environment values, tokens or emails', () => {
  const planted = ['gh', 'p_', 'abcdefghijklmnop1234'].join('');
  const foreign = { command: 'x', args: ['--who', 'person@example.com'], env: { API_TOKEN: planted, CRA_CLAUDE_BIN: '/b/claude' } };
  const shown = showEntry(foreign) + entryDiff(foreign, entry());
  assert.doesNotMatch(shown, new RegExp(`${planted}|person@example`));
  assert.match(shown, /<hidden>/);
  assert.match(shown, /\/b\/claude/);
  assert.match(entryDiff(foreign, entry()), /^- /m);
  assert.match(entryDiff(foreign, entry()), /^\+ /m);
});

test('redact hides emails and token-looking strings', () => {
  assert.equal(redact('mail person@example.com now'), 'mail [email hidden] now');
  assert.doesNotMatch(redact(`t ${['xox', 'b-1234567890-abcdef'].join('')} ${['sk-', 'ant-abcdefghij1234'].join('')}`), /xoxb|sk-ant-abcdef/);
});
