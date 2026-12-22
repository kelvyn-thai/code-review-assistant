import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildManifest, createStoredZip } from '../../../scripts/package-release.mjs';
import { readStoredZip } from '../../../installer/zip.mjs';
import { makeEnv } from '../bridge/harness.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');
export const REPO_ROOT = ROOT;
export const sha = (data) => createHash('sha256').update(data).digest('hex');

let built;
export async function builtRelease() {
  if (built) return built;
  const app = path.join(mkdtempSync(path.join(tmpdir(), 'cra-rel-')), 'app');
  mkdirSync(app, { recursive: true });
  for (const item of ['package.json', 'LICENSE', 'src', 'scripts', 'bridge', 'installer', 'skills', 'release']) cpSync(path.join(ROOT, item), path.join(app, item), { recursive: true });
  const pkgPath = path.join(app, 'package.json');
  writeFileSync(pkgPath, JSON.stringify({ ...JSON.parse(readFileSync(pkgPath, 'utf8')), audience: 'private' }));
  execFileSync(process.execPath, [path.join(app, 'scripts/build.mjs')], { stdio: 'pipe' });
  const version = JSON.parse(readFileSync(pkgPath, 'utf8')).version;
  const mod = await import(`${pathToFileURL(path.join(app, 'scripts/package-release.mjs')).href}?harness`);
  const info = mod.createReleasePackage({ tag: `v${version}` });
  const zipPath = path.join(app, 'release-assets', info.archiveName);
  const zip = readFileSync(zipPath);
  built = { app, version, zip, zipPath, sumsPath: path.join(app, 'release-assets/SHA256SUMS'), files: new Map(readStoredZip(zip).map((e) => [e.name, e.data])) };
  return built;
}

export function packageFiles(files, version, tweak = (m) => m) {
  const next = new Map(files);
  const edit = (name, fn) => next.set(name, Buffer.from(`${JSON.stringify(fn(JSON.parse(next.get(name))), null, 2)}\n`));
  edit('version.json', (v) => ({ ...v, version, release: `v${version}` }));
  edit('package.json', (v) => ({ ...v, version }));
  tweak(next);
  const list = [...next].filter(([n]) => n !== 'manifest.json').map(([name, data]) => ({ name, data }));
  next.set('manifest.json', Buffer.from(`${JSON.stringify({ schemaVersion: 1, files: buildManifest(list) }, null, 2)}\n`));
  return next;
}

export async function makePackage(version, tweak) {
  const base = await builtRelease();
  const files = packageFiles(base.files, version, tweak);
  const dir = mkdtempSync(path.join(tmpdir(), 'cra-pkg-'));
  for (const [name, data] of files) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), data);
  }
  const zipName = `code-review-assistant-v${version}.zip`;
  const zip = createStoredZip([...files].map(([name, data]) => ({ name, data })).sort((a, b) => (a.name < b.name ? -1 : 1)));
  return { dir, version, zip, zipName, files, sums: `${sha(zip)}  ${zipName}\n` };
}

export function writeZipPair(dir, pkg, { zip = pkg.zip, sums } = {}) {
  const zipPath = path.join(dir, pkg.zipName);
  const sumsPath = path.join(dir, `SHA256SUMS-${pkg.version}`);
  writeFileSync(zipPath, zip);
  writeFileSync(sumsPath, sums ?? `${sha(zip)}  ${pkg.zipName}\n`);
  return { zipPath, sumsPath };
}

const modules = new Map();
const load = async (pkgDir) => {
  if (!modules.has(pkgDir)) modules.set(pkgDir, import(pathToFileURL(path.join(pkgDir, 'installer/cra.mjs')).href));
  return modules.get(pkgDir);
};

export function sandbox(options = {}) {
  const env = makeEnv(options);
  const sb = {
    env, root: env.root, home: env.home, configDir: env.configDir,
    installDir: path.join(env.root, 'inst'),
    clientConfig: path.join(env.root, 'client', 'claude_desktop_config.json'),
    current: (...parts) => path.join(env.root, 'inst', 'current', ...parts),
    writeClient: (value, text = `${JSON.stringify(value, null, 2)}\n`) => {
      mkdirSync(path.dirname(sb.clientConfig), { recursive: true });
      writeFileSync(sb.clientConfig, text);
    },
    readClient: () => JSON.parse(readFileSync(sb.clientConfig, 'utf8')),
    record: () => JSON.parse(readFileSync(path.join(env.configDir, 'install.json'), 'utf8')),
    backups: () => (existsSync(path.dirname(sb.clientConfig)) ? readdirSync(path.dirname(sb.clientConfig)).filter((n) => n.includes('.cra-backup-')).sort() : []),
    async run(pkg, argv, opt = {}) {
      const { main } = await load(pkg.dir ?? pkg);
      const out = [];
      const err = [];
      const asked = [];
      const answers = [...(opt.answers ?? [])];
      const ctx = {
        env: { PATH: `${env.fake}:/usr/bin:/bin`, HOME: env.home, LANG: 'en_US.UTF-8', ...opt.env },
        platform: opt.platform ?? process.platform, nodeVersion: opt.nodeVersion ?? process.versions.node, execPath: process.execPath,
        out: (l) => out.push(l), err: (l) => err.push(l), isTTY: opt.tty ?? false,
        ask: async (q) => {
          asked.push(q);
          const answer = answers.shift() ?? 'n';
          return typeof answer === 'function' ? answer() : answer;
        },
        fetch: opt.fetch ?? (() => { throw new Error('network is not allowed in this test'); }),
        now: () => opt.now ?? new Date(), handshakeTimeoutMs: 20_000,
      };
      const given = { 'client-config': sb.clientConfig, 'install-dir': sb.installDir, 'config-dir': env.configDir, ...opt.override };
      const paths = opt.noPaths ? [] : Object.entries(given).filter(([, v]) => v != null).flatMap(([k, v]) => [`--${k}`, v]);
      const code = await main([...argv, ...paths], ctx);
      return { code, out: out.join('\n'), err: err.join('\n'), text: `${out.join('\n')}\n${err.join('\n')}`, asked };
    },
    cleanup: () => env.cleanup(),
  };
  return sb;
}
