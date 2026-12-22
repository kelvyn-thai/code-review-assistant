import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { crc32 } from '../installer/zip.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const UTF8_FLAG = 0x0800;
const ZIP_VERSION = 20;
const ZIP_DATE_1980_01_01 = 0x0021;

const walk = (dir) => readdirSync(dir).flatMap((name) => {
  const file = join(dir, name);
  return statSync(file).isDirectory() ? walk(file) : [file];
});

// Shipped source comes from git's index when there is one, so a stray untracked file in the working tree never reaches a release.
function sourceFiles(appRoot, base) {
  let files;
  try {
    files = execFileSync('git', ['ls-files', '-z', '--', base], { cwd: appRoot, stdio: ['ignore', 'pipe', 'ignore'] }).toString().split('\0').filter(Boolean);
    if (!files.length) throw new Error('nothing tracked');
  } catch {
    files = walk(join(appRoot, base)).map((file) => relative(appRoot, file).split('\\').join('/'));
  }
  for (const rel of [base, ...files]) {
    for (let at = rel; at !== '.'; at = dirname(at)) if (lstatSync(join(appRoot, at)).isSymbolicLink()) throw new Error(`${at} is a symlink; refusing to package ${base}/ (a link can pull in files from outside the project)`);
  }
  return files;
}

export function createStoredZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.from(entry.data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(ZIP_VERSION, 4);
    local.writeUInt16LE(UTF8_FLAG, 6);
    local.writeUInt16LE(ZIP_DATE_1980_01_01, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    localParts.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | ZIP_VERSION, 4);
    central.writeUInt16LE(ZIP_VERSION, 6);
    central.writeUInt16LE(UTF8_FLAG, 8);
    central.writeUInt16LE(ZIP_DATE_1980_01_01, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + data.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

function assertReleaseVersion(version, tag) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`package.json version is not release-safe: ${version}`);
  if (tag !== `v${version}`) throw new Error(`release tag ${tag} does not match package.json version v${version}`);
}

const AUDIENCES = ['private', 'internal', 'public'];
const LICENSE_FILES = ['LICENSE', 'LICENSE.md', 'LICENSE.txt'];
const PLACEHOLDER = /\{\{|\[(?:full ?name|holder|year)\]|<[^>]*(?:holder|year)[^>]*>|YOUR NAME/i;

export function validateAudience(appRoot = root) {
  const pkg = JSON.parse(readFileSync(join(appRoot, 'package.json'), 'utf8'));
  if (pkg.audience === undefined) return 'unset';
  if (!AUDIENCES.includes(pkg.audience)) throw new Error(`package.json audience must be one of ${AUDIENCES.join(', ')}`);
  if (pkg.audience === 'private') return 'private';
  const read = (name) => (existsSync(join(appRoot, name)) ? readFileSync(join(appRoot, name), 'utf8') : null);
  const problems = [];
  if (read('README.md') === null) problems.push('README.md is missing');
  if (!read('CHANGELOG.md')?.includes(`## [${pkg.version}]`)) problems.push(`CHANGELOG.md has no "## [${pkg.version}]" entry`);
  if (pkg.audience === 'public') {
    const file = LICENSE_FILES.find((name) => read(name) !== null);
    const text = file ? read(file) : '';
    if (!file || !text.trim()) problems.push('a LICENSE file is missing or empty');
    else if (PLACEHOLDER.test(text)) problems.push(`${file} still has a placeholder (copyright holder or year)`);
    if (typeof pkg.license !== 'string' || !pkg.license) problems.push('package.json license is not set');
    else if (pkg.license === 'MIT' && file && !/^MIT License/m.test(text)) problems.push(`package.json says MIT but ${file} is not the MIT License`);
  }
  if (problems.length) throw new Error(`audience ${pkg.audience}: ${problems.join('; ')}`);
  return pkg.audience;
}

export function validateBuild(dist, version) {
  const indexPath = join(dist, 'index.html');
  const html = readFileSync(indexPath, 'utf8');
  if (html.includes('{{VERSION}}') || html.includes('{{BUILD}}')) throw new Error('dist/index.html still contains a version placeholder');
  if (version) {
    const visible = html.replace(/<!--[\s\S]*?-->/g, '').match(/<([a-z0-9]+)\b([^>]*\bid="app-version"[^>]*)>([^<]*)</i);
    if (!visible || visible[3].trim() !== `v${version}` || /\bhidden\b|display:\s*none/i.test(visible[2])) throw new Error(`dist/index.html does not visibly display v${version} in the #app-version element`);
  }
  if (!html.includes('src/app/main.js')) throw new Error('dist/index.html does not reference src/app/main.js');

  const jsFiles = walk(join(dist, 'src')).filter((file) => file.endsWith('.js'));
  if (!jsFiles.length) throw new Error('dist/src contains no JavaScript application files');
  for (const file of jsFiles) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/from\s+['\"](\.{1,2}\/[^'\"]+)['\"]/g)) {
      const dependency = resolve(dirname(file), match[1]);
      if (!dependency.startsWith(resolve(dist) + '/')) throw new Error(`module escapes dist: ${relative(dist, file)} -> ${match[1]}`);
      readFileSync(dependency);
    }
  }

  const unwanted = walk(dist).map((file) => relative(dist, file)).filter((file) => file.includes('node_modules') || file.endsWith('.map'));
  if (unwanted.length) throw new Error(`unwanted release output: ${unwanted.join(', ')}`);
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

export function buildManifest(files) {
  return Object.fromEntries(files.filter((f) => f.name !== 'manifest.json').sort((a, b) => (a.name < b.name ? -1 : 1)).map((f) => [f.name, sha256(f.data)]));
}

const sortByName = (files) => files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

export function collectPackageFiles({ dist, metadata, appRoot = root }) {
  const rel = (base, file) => relative(base, file).split('\\').join('/');
  const files = walk(dist).map((file) => ({ name: rel(dist, file), data: readFileSync(file) }));
  for (const base of ['bridge', 'installer', 'skills']) for (const name of sourceFiles(appRoot, base)) if (!/(^|\/)\./.test(name)) files.push({ name, data: readFileSync(join(appRoot, name)) });
  files.push(
    { name: 'package.json', data: readFileSync(join(appRoot, 'package.json')) },
    { name: 'capabilities.json', data: readFileSync(join(appRoot, 'release/capabilities.json')) },
    { name: 'INSTALL.md', data: readFileSync(join(appRoot, 'release/INSTALL.md')) },
    ...(existsSync(join(appRoot, 'LICENSE')) ? [{ name: 'LICENSE', data: readFileSync(join(appRoot, 'LICENSE')) }] : []),
    { name: 'version.json', data: Buffer.from(`${JSON.stringify(metadata, null, 2)}\n`) }
  );
  sortByName(files);
  const manifest = { schemaVersion: 1, files: buildManifest(files) };
  files.push({ name: 'manifest.json', data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`) });
  return sortByName(files);
}

// Input and output folders are fixed (<app>/dist and <app>/release-assets) so the recursive delete below can never reach anything else.
export function createReleasePackage({ tag } = {}) {
  const dist = join(root, 'dist');
  const outputPath = join(root, 'release-assets');
  const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const releaseTag = tag ?? `v${packageJson.version}`;
  assertReleaseVersion(packageJson.version, releaseTag);
  const audience = validateAudience(root);
  validateBuild(dist, ['internal', 'public'].includes(audience) ? packageJson.version : undefined);

  const metadata = {
    name: packageJson.name,
    version: packageJson.version,
    release: releaseTag,
    entry: 'index.html',
    capabilities: 'capabilities.json'
  };
  const files = collectPackageFiles({ dist, metadata });

  rmSync(outputPath, { recursive: true, force: true });
  mkdirSync(outputPath, { recursive: true });
  const archiveName = `${packageJson.name}-${releaseTag}.zip`;
  const archive = createStoredZip(files);
  writeFileSync(join(outputPath, archiveName), archive);
  const digest = createHash('sha256').update(archive).digest('hex');
  writeFileSync(join(outputPath, 'SHA256SUMS'), `${digest}  ${archiveName}\n`);
  console.log(`packaged ${archiveName} (${files.length} files, sha256 ${digest})`);
  return { archiveName, digest, files: files.map(({ name }) => name), output: outputPath };
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isCli) {
  const tagArg = process.argv.find((arg) => arg.startsWith('--tag='));
  const dist = join(root, 'dist');
  if (process.argv.includes('--validate-only')) {
    const audience = validateAudience(root);
    validateBuild(dist, ['internal', 'public'].includes(audience) ? JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version : undefined);
    console.log(`validated ${dist} (audience: ${audience})`);
  } else {
    createReleasePackage({ tag: tagArg?.slice('--tag='.length) ?? process.env.RELEASE_TAG });
  }
}
