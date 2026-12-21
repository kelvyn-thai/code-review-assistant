import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { LATEST_URL, checksumFor } from '../installer/update.mjs';
import { rawZip } from './fixtures/installer/zipwriter.mjs';
import { makePackage, sandbox, sha, writeZipPair } from './fixtures/installer/harness.mjs';

let v1;
let v2;
let v3;
const boxes = [];
before(async () => {
  [v1, v2, v3] = [await makePackage('1.0.0'), await makePackage('1.1.0'), await makePackage('1.2.0')];
});
after(() => boxes.forEach((b) => b.cleanup()));
const installedV1 = async () => {
  const sb = sandbox();
  boxes.push(sb);
  assert.equal((await sb.run(v1, ['install', '--yes'])).code, 0);
  return sb;
};
const offline = (sb, pkg, opt = {}) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cra-zip-'));
  const { zipPath, sumsPath } = writeZipPair(dir, pkg, opt);
  return ['update', '--from', zipPath, '--checksums', sumsPath];
};
const currentVersion = (sb) => path.basename(readlinkSync(sb.current()));

test('update --from installs a newer version when the checksum matches, keeps the old one and the config entry', async () => {
  const sb = await installedV1();
  const config = readFileSync(sb.clientConfig, 'utf8');
  const r = await sb.run(v1, [...offline(sb, v2), '--yes']);
  assert.equal(r.code, 0, r.text);
  assert.match(r.out, /Checksum verified/);
  assert.equal(currentVersion(sb), '1.1.0');
  assert.deepEqual(readdirSync(path.join(sb.installDir, 'versions')).sort(), ['1.0.0', '1.1.0']);
  assert.equal(readFileSync(sb.clientConfig, 'utf8'), config);
  assert.equal(sb.record().version, '1.1.0');
  assert.equal(sb.record().previousVersion, '1.0.0');
  assert.equal((await sb.run(v1, ['doctor'])).code, 0);
});

test('a checksum mismatch is refused and nothing changes', async () => {
  const sb = await installedV1();
  const tampered = Buffer.concat([v2.zip, Buffer.from('x')]);
  const dir = mkdtempSync(path.join(tmpdir(), 'cra-zip-'));
  const { zipPath, sumsPath } = writeZipPair(dir, v2, { zip: tampered, sums: `${sha(v2.zip)}  ${v2.zipName}\n` });
  const r = await sb.run(v1, ['update', '--from', zipPath, '--checksums', sumsPath, '--yes']);
  assert.equal(r.code, 5);
  assert.match(r.err, /Checksum mismatch/);
  assert.equal(currentVersion(sb), '1.0.0');
  assert.deepEqual(readdirSync(path.join(sb.installDir, 'versions')), ['1.0.0']);
});

test('a checksum file without an entry for the zip is refused', async () => {
  const sb = await installedV1();
  const r = await sb.run(v1, [...offline(sb, v2, { sums: `${sha('x')}  other.zip\n` }), '--yes']);
  assert.equal(r.code, 5);
  assert.match(r.err, /no entry for/);
  assert.equal(currentVersion(sb), '1.0.0');
  assert.equal(checksumFor('abc  x\n', 'x'), null);
  assert.equal(checksumFor(`${'a'.repeat(64)} *x\n`, 'x'), 'a'.repeat(64));
});

test('a zip whose files do not match its own manifest is refused even with a valid checksum', async () => {
  const sb = await installedV1();
  const evil = await makePackage('1.1.0');
  const files = new Map(evil.files);
  files.set('bridge/mcp.mjs', Buffer.from('process.exit(0);\n'));
  const entries = [...files].map(([name, data]) => ({ name, data })).sort((a, b) => (a.name < b.name ? -1 : 1));
  const r = await sb.run(v1, [...offline(sb, evil, { zip: rawZip(entries) }), '--yes']);
  assert.equal(r.code, 5);
  assert.match(r.err, /does not match its manifest.*modified: bridge\/mcp\.mjs/);
  assert.equal(currentVersion(sb), '1.0.0');
});

test('zip-slip, symlink, duplicate and oversize archives with a valid checksum are rejected before anything is extracted or installed', async () => {
  const outside = path.join(tmpdir(), `cra-slip-${process.pid}.txt`);
  const attacks = [
    ['parent path', [{ name: `../${path.basename(outside)}`, data: 'owned' }]],
    ['absolute path', [{ name: outside, data: 'owned' }]],
    ['symlink', [{ name: 'bridge', data: outside, mode: 0o120777 }]],
    ['duplicate', [{ name: 'version.json', data: '{}' }, { name: 'version.json', data: '{}' }]],
    ['oversize', [{ name: 'big.bin', data: Buffer.alloc(17 * 1024 * 1024) }]],
  ];
  for (const [label, entries] of attacks) {
    const sb = await installedV1();
    const dir = mkdtempSync(path.join(tmpdir(), 'cra-zip-'));
    const zip = rawZip(entries);
    const { zipPath, sumsPath } = writeZipPair(dir, v2, { zip });
    const r = await sb.run(v1, ['update', '--from', zipPath, '--checksums', sumsPath, '--yes']);
    assert.equal(r.code, 5, `${label}: ${r.text}`);
    assert.match(r.err, /Unsafe or unsupported zip/, label);
    assert.equal(existsSync(outside), false, label);
    assert.equal(currentVersion(sb), '1.0.0', label);
  }
});

test('an older or the same version from a zip never downgrades', async () => {
  const sb = await installedV1();
  await sb.run(v1, [...offline(sb, v2), '--yes']);
  const older = await sb.run(v1, [...offline(sb, v1), '--yes']);
  assert.equal(older.code, 3);
  const same = await sb.run(v1, [...offline(sb, v2), '--yes']);
  assert.equal(same.code, 0);
  assert.match(same.out, /Nothing to change/);
});

test('offline update needs both files, and update needs an existing install', async () => {
  const sb = await installedV1();
  assert.equal((await sb.run(v1, ['update', '--from', '/x.zip', '--yes'])).code, 2);
  const fresh = sandbox();
  boxes.push(fresh);
  const r = await fresh.run(v1, [...offline(fresh, v2), '--yes']);
  assert.equal(r.code, 3);
  assert.match(r.err, /Nothing is installed/);
});

test('only the last two versions are kept', async () => {
  const sb = await installedV1();
  await sb.run(v1, [...offline(sb, v2), '--yes']);
  await sb.run(v1, [...offline(sb, v3), '--yes']);
  assert.deepEqual(readdirSync(path.join(sb.installDir, 'versions')).sort(), ['1.1.0', '1.2.0']);
  assert.equal(sb.record().previousVersion, '1.1.0');
});

test('rollback switches back to the previous version, can flip forward, and needs a previous version', async () => {
  const sb = await installedV1();
  assert.equal((await sb.run(v1, ['update', '--rollback', '--yes'])).code, 3);
  await sb.run(v1, [...offline(sb, v2), '--yes']);
  const dry = await sb.run(v1, ['update', '--rollback', '--dry-run']);
  assert.match(dry.out, /roll back 1\.1\.0 -> 1\.0\.0/);
  assert.equal(currentVersion(sb), '1.1.0');
  assert.equal((await sb.run(v1, ['update', '--rollback'])).code, 4);
  const back = await sb.run(v1, ['update', '--rollback', '--yes']);
  assert.equal(back.code, 0, back.text);
  assert.equal(currentVersion(sb), '1.0.0');
  assert.equal(sb.record().version, '1.0.0');
  assert.equal(sb.record().previousVersion, '1.1.0');
  assert.equal((await sb.run(v1, ['doctor'])).code, 0);
  await sb.run(v1, ['update', '--rollback', '--yes']);
  assert.equal(currentVersion(sb), '1.1.0');
});

test('rollback refuses a previous version whose files were damaged', async () => {
  const sb = await installedV1();
  await sb.run(v1, [...offline(sb, v2), '--yes']);
  writeFileSync(path.join(sb.installDir, 'versions/1.0.0/bridge/mcp.mjs'), 'x');
  const r = await sb.run(v1, ['update', '--rollback', '--yes']);
  assert.equal(r.code, 5);
  assert.equal(currentVersion(sb), '1.1.0');
});

const GITHUB = 'https://github.com/kelvyn-thai/code-review-assistant/releases/download';
const GH_CONTENT = 'githubusercontent.com';
const OTHER_GH_HOST = `raw.${GH_CONTENT}`;
const origin = (host) => `${new URL(GITHUB).protocol}//${host}`;
const release = (pkg, over = {}) => ({
  tag_name: `v${pkg.version}`,
  assets: [
    { name: pkg.zipName, size: pkg.zip.length, browser_download_url: `${GITHUB}/v${pkg.version}/${pkg.zipName}` },
    { name: 'SHA256SUMS', size: pkg.sums.length, browser_download_url: `${GITHUB}/v${pkg.version}/SHA256SUMS` },
  ],
  ...over,
});
const fakeFetch = (pkg, { api = release(pkg), redirectTo = 'https://release-assets.githubusercontent.com', zip = pkg.zip, sums = pkg.sums, zipLength } = {}) => {
  const calls = [];
  const fn = async (url, init) => {
    const u = new URL(url);
    calls.push({ url: u.href, redirect: init.redirect, headers: init.headers });
    if (u.href === LATEST_URL) return new Response(JSON.stringify(api), { status: 200 });
    if (u.hostname === 'github.com') return new Response(null, { status: 302, headers: { location: `${redirectTo}${u.pathname}` } });
    const body = u.pathname.endsWith('SHA256SUMS') ? sums : zip;
    return new Response(body, { status: 200, headers: zipLength ? { 'content-length': String(zipLength) } : {} });
  };
  fn.calls = calls;
  return fn;
};

test('update --check needs consent before any network use, then only reads release metadata', async () => {
  const sb = await installedV1();
  const fetch = fakeFetch(v2);
  const refused = await sb.run(v1, ['update', '--check'], { fetch });
  assert.equal(refused.code, 4);
  assert.equal(fetch.calls.length, 0);
  const r = await sb.run(v1, ['update', '--check', '--yes'], { fetch });
  assert.equal(r.code, 0, r.text);
  assert.match(r.out, /Installed: 1\.0\.0\. Latest release: 1\.1\.0/);
  assert.match(r.out, new RegExp(`${v2.zipName.replaceAll('.', '\\.')} \\(${v2.zip.length} bytes\\)`));
  assert.deepEqual(fetch.calls.map((c) => c.url), [LATEST_URL]);
  assert.equal(fetch.calls[0].headers.Authorization, undefined);
  assert.equal(currentVersion(sb), '1.0.0');
});

test('update --check says so when already current', async () => {
  const sb = await installedV1();
  const r = await sb.run(v1, ['update', '--check', '--yes'], { fetch: fakeFetch(v1) });
  assert.match(r.out, /Already up to date/);
});

test('a full network update downloads from github release hosts only, verifies, then installs', async () => {
  const sb = await installedV1();
  const fetch = fakeFetch(v2);
  const r = await sb.run(v1, ['update'], { fetch, tty: true, answers: ['y', 'y', 'y'] });
  assert.equal(r.code, 0, r.text);
  assert.equal(r.asked.length, 3);
  assert.match(r.out, new RegExp(`Will download ${v2.zipName.replaceAll('.', '\\.')} \\(${v2.zip.length} bytes\\)`));
  assert.equal(currentVersion(sb), '1.1.0');
  const hosts = new Set(fetch.calls.map((c) => new URL(c.url).hostname));
  assert.deepEqual([...hosts].sort(), ['api.github.com', 'github.com', 'release-assets.githubusercontent.com']);
  assert.ok(fetch.calls.every((c) => c.redirect === 'manual'));
});

test('both GitHub release download hosts are accepted', async () => {
  for (const host of ['objects', 'release-assets']) {
    const sb = await installedV1();
    const fetch = fakeFetch(v2, { redirectTo: origin(`${host}.${GH_CONTENT}`) });
    const r = await sb.run(v1, ['update', '--yes'], { fetch });
    assert.equal(r.code, 0, `${host}: ${r.text}`);
    assert.equal(currentVersion(sb), '1.1.0');
  }
});

test('declining the network consent or the download does nothing', async () => {
  const sb = await installedV1();
  const fetch = fakeFetch(v2);
  assert.equal((await sb.run(v1, ['update'], { fetch, tty: true, answers: ['n'] })).code, 4);
  assert.equal(fetch.calls.length, 0);
  assert.equal((await sb.run(v1, ['update'], { fetch, tty: true, answers: ['y', 'n'] })).code, 4);
  assert.deepEqual(fetch.calls.map((c) => c.url), [LATEST_URL]);
  assert.equal(currentVersion(sb), '1.0.0');
});

test('network update refuses unexpected hosts, odd assets, oversize downloads and bad checksums', async () => {
  const cases = [
    ['asset on another host', fakeFetch(v2, { api: release(v2, { assets: [{ name: v2.zipName, size: 10, browser_download_url: `https://evil.example.com/${v2.zipName}` }, { name: 'SHA256SUMS', size: 10, browser_download_url: `${GITHUB}/v1.1.0/SHA256SUMS` }] }) }), 6],
    ['asset of another repository', fakeFetch(v2, { api: release(v2, { assets: [{ name: v2.zipName, size: 10, browser_download_url: `https://github.com/other/repo/releases/download/v1.1.0/${v2.zipName}` }, { name: 'SHA256SUMS', size: 10, browser_download_url: `${GITHUB}/v1.1.0/SHA256SUMS` }] }) }), 6],
    ['redirect to another host', fakeFetch(v2, { redirectTo: 'https://evil.example.com' }), 6],
    ['redirect to a githubusercontent host that does not serve releases', fakeFetch(v2, { redirectTo: origin(OTHER_GH_HOST) }), 6],
    ['a tag that is not a version', fakeFetch(v2, { api: release(v2, { tag_name: '../../x' }) }), 6],
    ['a download larger than the limit', fakeFetch(v2, { zipLength: 999 * 1024 * 1024 }), 6],
    ['a checksum that does not match', fakeFetch(v2, { sums: `${'0'.repeat(64)}  ${v2.zipName}\n` }), 5],
  ];
  for (const [label, fetch, code] of cases) {
    const sb = await installedV1();
    const r = await sb.run(v1, ['update', '--yes'], { fetch });
    assert.equal(r.code, code, `${label}: ${r.text}`);
    assert.equal(currentVersion(sb), '1.0.0', label);
    assert.ok(fetch.calls.every((c) => !['evil.example.com', OTHER_GH_HOST].includes(new URL(c.url).hostname)), label);
  }
});

test('a network failure is reported as such and changes nothing', async () => {
  const sb = await installedV1();
  const r = await sb.run(v1, ['update', '--yes'], { fetch: async () => { throw new Error('offline'); } });
  assert.equal(r.code, 6);
  assert.match(r.err, /Could not reach GitHub/);
});
