import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));

// Every build runs in a disposable copy of the app, so it never touches the real app folder.
const copyOfApp = () => {
  const parent = mkdtempSync(join(tmpdir(), 'app-copy-'));
  const app = join(parent, 'app');
  cpSync(root, app, { recursive: true, filter: (s) => !/node_modules|\/dist(\/|$)|release-assets/.test(s) });
  return { parent, app };
};
const build = (app, ...args) => execFileSync(process.execPath, [join(app, 'scripts/build.mjs'), ...args], { stdio: 'pipe' });

test('build copies source modules unchanged and stamps the version', () => {
  const { app } = copyOfApp();
  build(app);
  const html = readFileSync(join(app, 'dist/index.html'), 'utf8');
  assert.doesNotMatch(html, /\{\{VERSION\}\}/);
  assert.match(html, /<span id="app-version" data-build="[^"]+">v\d+\.\d+\.\d+<\/span>/);
  assert.match(html, /src="src\/app\/main\.js"/);
  for (const f of walk(join(app, 'src')).filter((x) => x.endsWith('.js'))) {
    const rel = f.slice(join(app, 'src').length);
    assert.equal(readFileSync(join(app, 'dist/src', rel), 'utf8'), readFileSync(f, 'utf8'), rel);
  }
});

test('build only ever writes <app>/dist: an argument is ignored and a symlinked dist is replaced, not followed', () => {
  const { parent, app } = copyOfApp();
  const elsewhere = join(parent, 'elsewhere');
  mkdirSync(elsewhere);
  writeFileSync(join(elsewhere, 'keep.txt'), 'x');
  symlinkSync(app, join(app, 'dist'));
  build(app, elsewhere, join(parent, 'APP'), `${app}/..`);
  assert.equal(lstatSync(join(app, 'dist')).isSymbolicLink(), false);
  assert.equal(existsSync(join(app, 'dist/index.html')), true);
  assert.equal(existsSync(join(app, 'src/core/config.js')), true);
  assert.equal(existsSync(join(elsewhere, 'keep.txt')), true);
  assert.deepEqual(readdirSync(elsewhere), ['keep.txt']);
  rmSync(parent, { recursive: true, force: true });
});

test('a symlink in src/ is shipped as a real file, so the capability gate scans what is released', () => {
  const { parent, app } = copyOfApp();
  symlinkSync(join(app, 'src/core/config.js'), join(app, 'src/linked.js'));
  build(app);
  assert.equal(lstatSync(join(app, 'dist/src/linked.js')).isSymbolicLink(), false);
  assert.equal(readFileSync(join(app, 'dist/src/linked.js'), 'utf8'), readFileSync(join(app, 'src/core/config.js'), 'utf8'));
  rmSync(parent, { recursive: true, force: true });
});

test('the displayed version comes only from package.json', () => {
  const { app } = copyOfApp();
  const pkgPath = join(app, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const before = pkg.version;
  writeFileSync(pkgPath, JSON.stringify({ ...pkg, version: '9.9.9' }));
  build(app);
  assert.match(readFileSync(join(app, 'dist/index.html'), 'utf8'), />v9\.9\.9</);
  for (const f of walk(join(app, 'dist'))) assert.equal(readFileSync(f, 'utf8').includes(`v${before}`), false, f);
});

test('a page from before the version marker still builds with the new build script', () => {
  const { app } = copyOfApp();
  const page = join(app, 'src/app/index.template.html');
  writeFileSync(page, readFileSync(page, 'utf8').replace(/<footer>.*<\/footer>/, '<footer><span>Version</span> {{VERSION}}</footer>'));
  build(app);
  const html = readFileSync(join(app, 'dist/index.html'), 'utf8');
  assert.match(html, /<span>Version<\/span> \d+\.\d+\.\d+<\/footer>/);
  assert.doesNotMatch(html, /\{\{/);
});
