import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const repo = (extra = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'scan-'));
  mkdirSync(join(dir, 'scripts'));
  cpSync(join(root, 'scripts/scan-release.sh'), join(dir, 'scripts/scan-release.sh'));
  for (const [name, body] of Object.entries(extra)) writeFileSync(join(dir, name), body);
  spawnSync('git', ['init', '-q'], { cwd: dir });
  return dir;
};
const scan = (dir, env = {}) => {
  const r = spawnSync('sh', ['scripts/scan-release.sh'], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } });
  return { code: r.status, out: r.stdout + r.stderr };
};

test('the starter passes its own release scan, so a scaffolded app keeps a green CI', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scan-self-'));
  cpSync(root, dir, { recursive: true, filter: (s) => !/node_modules|\/dist(\/|$)|release-assets/.test(s) });
  spawnSync('git', ['init', '-q'], { cwd: dir });
  const r = scan(dir);
  assert.equal(r.code, 0, r.out);
});

test('a clean tree passes', () => {
  assert.equal(scan(repo({ 'a.txt': 'hello\n' })).code, 0);
});

test('a planted credential fails the scan', () => {
  const r = scan(repo({ 'a.txt': `${'api'}_key = abc\n` }));
  assert.equal(r.code, 1);
  assert.match(r.out, new RegExp(`HIT \\[${'sec'}rets\\]`));
});

test('a malformed denylist fails the scan instead of reporting clean', () => {
  const r = scan(repo({ 'a.txt': 'hello\n' }), { SCAN_DENYLIST: '(' });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /ERROR \[denylist\]/);
  assert.doesNotMatch(r.out, /clean \[denylist\]/);
});

test('a denylist term in the tree fails the scan', () => {
  const r = scan(repo({ 'a.txt': 'acme-internal\n' }), { SCAN_DENYLIST: 'acme-internal' });
  assert.equal(r.code, 1);
  assert.match(r.out, /HIT \[denylist\]/);
});
