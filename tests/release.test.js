import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = new URL('..', import.meta.url).pathname;
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const tag = `v${packageJson.version}`;

function zipEntries(zip) {
  const entries = new Map();
  let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    const size = zip.readUInt32LE(offset + 18);
    const start = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
    entries.set(zip.subarray(offset + 30, offset + 30 + zip.readUInt16LE(offset + 26)).toString(), zip.subarray(start, start + size));
    offset = start + size;
  }
  return entries;
}

// Packaging runs in a disposable, already built copy of the app, so it never touches the real app folder.
let count = 0;
const builtCopy = async () => {
  const parent = mkdtempSync(join(tmpdir(), 'rel-copy-'));
  const app = join(parent, 'app');
  cpSync(root, app, { recursive: true, filter: (s) => !/node_modules|\/dist(\/|$)|release-assets/.test(s) });
  const copiedPackage = join(app, 'package.json');
  writeFileSync(copiedPackage, JSON.stringify({ ...JSON.parse(readFileSync(copiedPackage, 'utf8')), audience: 'private' }));
  execFileSync(process.execPath, [join(app, 'scripts/build.mjs')]);
  const mod = await import(`${pathToFileURL(join(app, 'scripts/package-release.mjs')).href}?run=${count++}`);
  return { app, mod };
};

test('release package is complete, versioned and reproducible', async () => {
  const { app, mod } = await builtCopy();
  const first = mod.createReleasePackage({ tag });
  const zip = readFileSync(join(app, 'release-assets', first.archiveName));
  const second = mod.createReleasePackage({ tag });
  assert.deepEqual(zip, readFileSync(join(app, 'release-assets', second.archiveName)));

  const entries = zipEntries(zip);
  for (const name of ['index.html', 'src/app/main.js', 'src/core/config.js', 'capabilities.json', 'INSTALL.md', 'LICENSE', 'version.json', 'package.json', 'manifest.json', 'bridge/server.mjs', 'bridge/tools.mjs', 'installer/cra.mjs', 'installer/zip.mjs']) assert.equal(entries.has(name), true, name);
  assert.equal([...entries.keys()].some((n) => /^(tests|scripts|demo|dist|node_modules)\/|(^|\/)\./.test(n)), false);
  const manifest = JSON.parse(entries.get('manifest.json'));
  assert.equal(manifest.schemaVersion, 1);
  assert.deepEqual(Object.keys(manifest.files), [...entries.keys()].filter((n) => n !== 'manifest.json'));
  for (const [name, digest] of Object.entries(manifest.files)) assert.equal(createHash('sha256').update(entries.get(name)).digest('hex'), digest, name);
  assert.deepEqual(JSON.parse(entries.get('version.json')), { name: packageJson.name, version: packageJson.version, release: tag, entry: 'index.html', capabilities: 'capabilities.json' });
  const digest = createHash('sha256').update(zip).digest('hex');
  assert.equal(readFileSync(join(app, 'release-assets/SHA256SUMS'), 'utf8'), `${digest}  ${first.archiveName}\n`);
});

test('release package rejects a tag that differs from package.json', async () => {
  const { mod } = await builtCopy();
  assert.throws(() => mod.createReleasePackage({ tag: 'v9.9.9' }), /does not match/);
});

test('packaging only ever writes <app>/release-assets: a symlinked release-assets is replaced, not followed', async () => {
  const { app, mod } = await builtCopy();
  symlinkSync(app, join(app, 'release-assets'));
  mod.createReleasePackage({ tag });
  assert.equal(lstatSync(join(app, 'release-assets')).isSymbolicLink(), false);
  assert.equal(existsSync(join(app, 'src/core/config.js')), true);
  assert.deepEqual(readdirSync(join(app, 'release-assets')).sort(), [`${packageJson.name}-${tag}.zip`, 'SHA256SUMS'].sort());
  rmSync(join(app, '..'), { recursive: true, force: true });
});

const { validateAudience, validateBuild } = await import(pathToFileURL(join(root, 'scripts/package-release.mjs')).href);
const MIT = (holder = 'Example Holder') => `MIT License\n\nCopyright (c) 2026 ${holder}\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software.\n`;
const project = (pkg, files = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'aud-'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'demo', version: '1.2.3', ...pkg }));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
};
const docs = { 'README.md': '# demo\n', 'CHANGELOG.md': '## [1.2.3]\n- first\n' };

test('private and unset audiences need no license, README or changelog', () => {
  assert.equal(validateAudience(project({ audience: 'private' })), 'private');
  assert.equal(validateAudience(project({})), 'unset');
});

test('an unknown audience is rejected', () => {
  assert.throws(() => validateAudience(project({ audience: 'world' })), /audience must be one of/);
});

test('internal needs a README and a changelog entry for the version, and no license', () => {
  assert.equal(validateAudience(project({ audience: 'internal' }, docs)), 'internal');
  assert.throws(() => validateAudience(project({ audience: 'internal' }, { 'README.md': '#', 'CHANGELOG.md': '## [0.0.1]\n' })), /no "## \[1\.2\.3\]" entry/);
  assert.throws(() => validateAudience(project({ audience: 'internal' })), /README\.md is missing/);
});

test('public needs a real license that matches package.json, and never guesses MIT', () => {
  const pub = { audience: 'public', license: 'MIT' };
  assert.equal(validateAudience(project(pub, { ...docs, LICENSE: MIT() })), 'public');
  assert.throws(() => validateAudience(project(pub, docs)), /LICENSE file is missing/);
  assert.throws(() => validateAudience(project(pub, { ...docs, LICENSE: MIT('<copyright holder>') })), /placeholder/);
  assert.throws(() => validateAudience(project(pub, { ...docs, LICENSE: MIT('{{COPYRIGHT_HOLDER}}') })), /placeholder/);
  assert.throws(() => validateAudience(project({ audience: 'public' }, { ...docs, LICENSE: MIT() })), /license is not set/);
  assert.throws(() => validateAudience(project(pub, { ...docs, LICENSE: 'Apache License\nVersion 2.0\n' })), /not the MIT License/);
});

test('public keeps an existing non-MIT license without asking for MIT', () => {
  assert.equal(validateAudience(project({ audience: 'public', license: 'Apache-2.0' }, { ...docs, LICENSE: 'Apache License\nVersion 2.0, January 2004\n' })), 'public');
});

test('a build that does not show the package.json version is rejected', () => {
  const dist = mkdtempSync(join(tmpdir(), 'dist-'));
  writeFileSync(join(dist, 'index.html'), '<span>v1.0.0</span> src/app/main.js');
  assert.throws(() => validateBuild(dist, '2.0.0'), /visibly display v2\.0\.0/);
});

const distWith = (html) => {
  const dist = mkdtempSync(join(tmpdir(), 'dist-'));
  mkdirSync(join(dist, 'src'));
  writeFileSync(join(dist, 'src/main.js'), 'export {};\n');
  writeFileSync(join(dist, 'index.html'), `${html}<script src="src/app/main.js"></script>`);
  return dist;
};

test('the version must be visible text in #app-version, not a comment, attribute or hidden element', () => {
  assert.doesNotThrow(() => validateBuild(distWith('<span id="app-version">v1.2.3</span>'), '1.2.3'));
  for (const html of ['<!-- v1.2.3 -->', '<span id="app-version" data-v="v1.2.3">v9.9.9</span>', '<span id="app-version" hidden>v1.2.3</span>', '<span id="app-version" style="display:none">v1.2.3</span>', '<span>v1.2.3</span>']) {
    assert.throws(() => validateBuild(distWith(html), '1.2.3'), /visibly display v1\.2\.3/, html);
  }
});

test('a page from before this change still builds and validates without a version marker', () => {
  assert.doesNotThrow(() => validateBuild(distWith('<footer>Version 1.2.3+abc.def</footer>')));
});
