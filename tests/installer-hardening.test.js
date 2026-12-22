import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { collectPackageFiles } from '../scripts/package-release.mjs';
import { REPO_ROOT, makePackage, sandbox } from './fixtures/installer/harness.mjs';

let pkg;
let pkg2;
const boxes = [];
before(async () => {
  pkg = await makePackage('1.0.0');
  pkg2 = await makePackage('1.1.0');
});
after(() => boxes.forEach((b) => b.cleanup()));
const box = () => {
  const b = sandbox();
  boxes.push(b);
  return b;
};
const installed = async () => {
  const sb = box();
  const r = await sb.run(pkg, ['install', '--yes']);
  assert.equal(r.code, 0, r.text);
  return sb;
};
const walk = (d) => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])) : []);
const snapshot = (dir) => Object.fromEntries(walk(dir).map((f) => [f, lstatSync(f).isSymbolicLink() ? `-> ${readlinkSync(f)}` : readFileSync(f, 'utf8')]));
const put = (file, text = 'keep') => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const MARKER = '.code-review-assistant';
const runtimeManager = (dir) => {
  put(path.join(dir, 'versions', 'node', 'v20.0.0', 'bin', 'node'), 'runtime');
  put(path.join(dir, 'alias', 'default'), 'v20.0.0');
};

test('S1: install refuses a non-empty folder it did not create and deletes nothing in it', async () => {
  const sb = box();
  runtimeManager(sb.installDir);
  const before = snapshot(sb.installDir);
  for (const argv of [['install', '--yes'], ['install', '--dry-run'], ['install', '--yes', '--replace-existing']]) {
    const r = await sb.run(pkg, argv);
    assert.equal(r.code, 3, r.text);
    assert.match(r.err, /not empty and was not created by this installer/);
  }
  assert.deepEqual(snapshot(sb.installDir), before);
  assert.equal(existsSync(sb.clientConfig), false);
  assert.equal(existsSync(path.join(sb.configDir, 'install.json')), false);
});

test('S1: install marks its folder, and pruning removes only version and staging folders', async () => {
  const sb = await installed();
  assert.equal(existsSync(path.join(sb.installDir, MARKER)), true);
  const versions = path.join(sb.installDir, 'versions');
  put(path.join(versions, 'node', 'keep.txt'));
  put(path.join(versions, 'notes.txt'));
  put(path.join(versions, '0.9.0', 'old.txt'));
  put(path.join(versions, '.staging-0.9.0-dead', 'x'));
  put(path.join(versions, '.staging-0.9.0-dead.old', 'x'));
  const r = await sb.run(pkg2, ['install', '--yes']);
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(readdirSync(versions).sort(), ['1.0.0', '1.1.0', 'node', 'notes.txt']);
  assert.equal(readFileSync(path.join(versions, 'node', 'keep.txt'), 'utf8'), 'keep');
});

test('S1: uninstall without a record refuses a folder that is not ours, including a real folder named current', async () => {
  const sb = box();
  runtimeManager(sb.installDir);
  put(path.join(sb.installDir, 'current', 'data.txt'));
  const before = snapshot(sb.installDir);
  for (const argv of [['uninstall', '--yes'], ['uninstall', '--yes', '--purge', '--confirm-purge'], ['uninstall', '--dry-run']]) {
    const r = await sb.run(pkg, argv);
    assert.equal(r.code, 3, r.text);
    assert.match(r.err, /was not created by this installer.*Nothing was deleted/);
  }
  assert.deepEqual(snapshot(sb.installDir), before);
  assert.equal(existsSync(path.join(sb.configDir, 'signing.key')), true);
});

test('S1: a record for one folder does not make another folder ours', async () => {
  const sb = await installed();
  const other = path.join(sb.root, 'other');
  runtimeManager(other);
  const before = snapshot(other);
  const r = await sb.run(pkg, ['uninstall', '--yes'], { override: { 'install-dir': other } });
  assert.equal(r.code, 3, r.text);
  assert.deepEqual(snapshot(other), before);
  assert.equal(existsSync(sb.current('bridge/server.mjs')), true);
});

test('S1: uninstall removes only what the installer made and keeps the folder when anything else is in it', async () => {
  const sb = await installed();
  put(path.join(sb.installDir, 'mine.txt'));
  put(path.join(sb.installDir, 'versions', 'node', 'keep.txt'));
  rmSync(sb.current());
  put(sb.current('data.txt'));
  const r = await sb.run(pkg, ['uninstall', '--yes']);
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(Object.keys(snapshot(sb.installDir)).map((f) => path.relative(sb.installDir, f)).sort(), ['current/data.txt', 'mine.txt', 'versions/node/keep.txt']);
  assert.equal(sb.readClient().mcpServers['cra-bridge'], undefined);
});

test('S2: the home folder, a link to it and any folder that contains it are refused as install or config folder', async () => {
  const sb = box();
  const link = path.join(sb.root, 'link-to-home');
  symlinkSync(sb.home, link);
  for (const flag of ['install-dir', 'config-dir']) {
    for (const dir of [sb.home, link, sb.root, path.join(link, '..', 'home'), path.parse(sb.root).root]) {
      for (const command of ['install', 'uninstall', 'doctor']) {
        const r = await sb.run(pkg, [command, '--yes'], { override: { [flag]: dir } });
        assert.equal(r.code, 2, `${command} --${flag} ${dir}: ${r.text}`);
        assert.match(r.err, /home folder or contains it/);
      }
    }
  }
  assert.deepEqual(readdirSync(sb.home).sort(), ['.agents', '.claude']);
  assert.equal(existsSync(sb.installDir), false);
});

test('S2: a recorded install folder that contains home is not followed', async () => {
  const sb = await installed();
  const recordFile = path.join(sb.configDir, 'install.json');
  writeFileSync(recordFile, JSON.stringify({ ...sb.record(), installDir: sb.root }));
  const r = await sb.run(pkg, ['status'], { override: { 'install-dir': null } });
  assert.equal(r.code, 0, r.text);
  assert.match(r.out, /Current link: missing/);
});

test('S2: an existing config folder keeps its mode, a new one is made owner-only', async () => {
  const sb = box();
  chmodSync(sb.configDir, 0o755);
  assert.equal((await sb.run(pkg, ['install', '--yes'])).code, 0);
  assert.equal(statSync(sb.configDir).mode & 0o777, 0o755);

  const fresh = box();
  const created = path.join(fresh.root, 'made', 'cfg');
  assert.equal((await fresh.run(pkg, ['install', '--yes'], { override: { 'config-dir': created } })).code, 0);
  assert.equal(statSync(created).mode & 0o777, 0o700);
});

test('S3: doctor never runs the command stored in install.json', async () => {
  const sb = await installed();
  const canary = path.join(sb.root, 'ran.txt');
  const planted = path.join(sb.root, 'planted.sh');
  writeFileSync(planted, `#!/bin/sh\necho ran > "${canary}"\n`, { mode: 0o755 });
  const record = sb.record();
  writeFileSync(path.join(sb.configDir, 'install.json'), JSON.stringify({ ...record, entry: { ...record.entry, command: planted, args: [planted] } }));
  const r = await sb.run(pkg, ['doctor']);
  assert.equal(r.code, 0, r.text);
  assert.match(r.out, /\[PASS\] Bridge handshake: 11 tools/);
  assert.equal(existsSync(canary), false);
});

test('S3: doctor warns when the programs found now differ from the entry written at install', async () => {
  const sb = await installed();
  const r = await sb.run(pkg, ['doctor'], { env: { PATH: `${path.join(sb.root, 'bin2')}:${sb.env.fake}:/usr/bin:/bin` } });
  assert.doesNotMatch(r.out, /Recorded entry/);
  mkdirSync(path.join(sb.root, 'bin2'));
  writeFileSync(path.join(sb.root, 'bin2', 'glab'), readFileSync(sb.env.glabBin), { mode: 0o755 });
  const moved = await sb.run(pkg, ['doctor'], { env: { PATH: `${path.join(sb.root, 'bin2')}:${sb.env.fake}:/usr/bin:/bin` } });
  assert.match(moved.out, /\[WARN\] Recorded entry: .*different path/);
});

test('S3: a record whose version fields are not versions is rejected, so rollback cannot leave the versions folder', async () => {
  const sb = await installed();
  const outside = path.join(sb.root, 'outside');
  put(path.join(outside, 'bridge', 'server.mjs'), 'not ours');
  const recordFile = path.join(sb.configDir, 'install.json');
  const good = sb.record();
  for (const bad of [{ previousVersion: '../../outside' }, { previousVersion: 7 }, { version: '../../outside' }]) {
    writeFileSync(recordFile, JSON.stringify({ ...good, ...bad }));
    const r = await sb.run(pkg, ['update', '--rollback', '--yes']);
    assert.equal(r.code, 3, r.text);
    assert.match(r.err, /is damaged/);
    assert.equal(readlinkSync(sb.current()), path.join('versions', '1.0.0'));
  }
});

test('S4: install aborts when the Desktop config changes between the plan and the write', async () => {
  const sb = box();
  sb.writeClient({ mcpServers: { other: { command: 'x' } } });
  const changed = { mcpServers: { other: { command: 'x' }, added: { command: 'while-waiting' } } };
  const r = await sb.run(pkg, ['install'], { tty: true, answers: [() => { sb.writeClient(changed); return 'y'; }] });
  assert.equal(r.code, 3, r.text);
  assert.match(r.err, /changed while this command was running/);
  assert.deepEqual(sb.readClient(), changed);
  assert.deepEqual(sb.backups(), []);
  assert.throws(() => lstatSync(sb.current()), { code: 'ENOENT' });
  assert.equal(existsSync(path.join(sb.configDir, 'install.json')), false);
  assert.equal((await sb.run(pkg, ['install', '--yes'])).code, 0);
  assert.equal(sb.readClient().mcpServers.added.command, 'while-waiting');
});

test('S4: uninstall aborts, deleting nothing, when the Desktop config changes after the plan', async () => {
  const sb = await installed();
  const r = await sb.run(pkg, ['uninstall'], { tty: true, answers: [() => { sb.writeClient({ ...sb.readClient(), globalShortcut: 'new' }); return 'y'; }] });
  assert.equal(r.code, 3, r.text);
  assert.equal(sb.readClient().globalShortcut, 'new');
  assert.equal(typeof sb.readClient().mcpServers['cra-bridge'], 'object');
  assert.equal(existsSync(sb.current('bridge/server.mjs')), true);
  assert.equal(existsSync(path.join(sb.configDir, 'install.json')), true);
});

test('S5: a linked Desktop config stays a link through install and uninstall', async () => {
  const sb = box();
  const real = path.join(sb.root, 'dotfiles', 'desktop.json');
  put(real, `${JSON.stringify({ globalShortcut: 'Ctrl+Space' }, null, 2)}\n`);
  mkdirSync(path.dirname(sb.clientConfig), { recursive: true });
  symlinkSync(real, sb.clientConfig);
  assert.equal((await sb.run(pkg, ['install', '--yes'])).code, 0);
  assert.equal(lstatSync(sb.clientConfig).isSymbolicLink(), true);
  assert.equal(typeof JSON.parse(readFileSync(real, 'utf8')).mcpServers['cra-bridge'], 'object');
  assert.deepEqual(sb.backups(), []);
  assert.equal(readdirSync(path.dirname(real)).filter((n) => n.includes('.cra-backup-')).length, 1);
  assert.equal((await sb.run(pkg, ['doctor'])).code, 0);
  assert.equal((await sb.run(pkg, ['uninstall', '--yes'])).code, 0);
  assert.equal(lstatSync(sb.clientConfig).isSymbolicLink(), true);
  assert.deepEqual(JSON.parse(readFileSync(real, 'utf8')), { globalShortcut: 'Ctrl+Space', mcpServers: {} });
});

test('S5: a config holding a number that would not survive a re-save is refused before anything is installed', async () => {
  const sb = box();
  const text = '{\n  "windowId": 12345678901234567890,\n  "mcpServers": {}\n}\n';
  sb.writeClient(null, text);
  for (const argv of [['install', '--yes'], ['install', '--dry-run']]) {
    const r = await sb.run(pkg, argv);
    assert.equal(r.code, 3, r.text);
    assert.match(r.err, /too large to be re-saved exactly/);
  }
  assert.equal(readFileSync(sb.clientConfig, 'utf8'), text);
  assert.equal(existsSync(sb.installDir), false);
});

test('S5: the re-save note admits that unusual numbers may be reformatted', async () => {
  const sb = box();
  sb.writeClient(null, '{"scale": 1.0, "list": [1,2]}\n');
  const r = await sb.run(pkg, ['install', '--dry-run']);
  assert.match(r.out, /numbers written in an unusual form .* may be reformatted/);
  assert.doesNotMatch(r.out, /all other content is kept/);
});

test('S8: --yes alone never replaces an entry we did not write; --replace-existing does', async () => {
  const sb = box();
  const foreign = { mcpServers: { 'cra-bridge': { command: 'node', args: ['/elsewhere/server.mjs'] } } };
  sb.writeClient(foreign);
  const refused = await sb.run(pkg, ['install', '--yes']);
  assert.equal(refused.code, 3, refused.text);
  assert.match(refused.err, /--replace-existing/);
  assert.deepEqual(sb.readClient(), foreign);
  assert.equal(existsSync(sb.installDir), false);
  assert.equal((await sb.run(pkg, ['install', '--replace-existing'])).code, 4);
  assert.deepEqual(sb.readClient(), foreign);
  const done = await sb.run(pkg, ['install', '--yes', '--replace-existing']);
  assert.equal(done.code, 0, done.text);
  assert.equal(sb.readClient().mcpServers['cra-bridge'].command, process.execPath);
});

test('S8: --yes alone never removes an entry changed since install; --replace-existing does', async () => {
  const sb = await installed();
  const config = sb.readClient();
  config.mcpServers['cra-bridge'].args.push('--my-flag');
  sb.writeClient(config);
  const refused = await sb.run(pkg, ['uninstall', '--yes']);
  assert.equal(refused.code, 3, refused.text);
  assert.match(refused.err, /--replace-existing/);
  assert.deepEqual(sb.readClient(), config);
  assert.equal(existsSync(sb.current('bridge/server.mjs')), true);
  const done = await sb.run(pkg, ['uninstall', '--yes', '--replace-existing']);
  assert.equal(done.code, 0, done.text);
  assert.equal(sb.readClient().mcpServers['cra-bridge'], undefined);
});

test('S8: --yes --purge deletes nothing without --confirm-purge', async () => {
  const sb = await installed();
  const refused = await sb.run(pkg, ['uninstall', '--purge', '--yes']);
  assert.equal(refused.code, 3, refused.text);
  assert.match(refused.err, /--confirm-purge/);
  for (const f of ['signing.key', 'config.json', 'install.json']) assert.equal(existsSync(path.join(sb.configDir, f)), true, f);
  assert.equal(existsSync(sb.current('bridge/server.mjs')), true);
  assert.equal(typeof sb.readClient().mcpServers['cra-bridge'], 'object');
  assert.equal((await sb.run(pkg, ['uninstall', '--purge', '--confirm-purge'])).code, 4);
  assert.equal(existsSync(path.join(sb.configDir, 'signing.key')), true);
  const done = await sb.run(pkg, ['uninstall', '--purge', '--yes', '--confirm-purge']);
  assert.equal(done.code, 0, done.text);
  assert.equal(existsSync(sb.configDir), false);
});

const tinyApp = () => {
  const app = mkdtempSync(path.join(tmpdir(), 'cra-pack-'));
  put(path.join(app, 'bridge', 'server.mjs'), 'export {};\n');
  put(path.join(app, 'installer', 'cra.mjs'), 'export {};\n');
  put(path.join(app, 'skills', 'review-codes-x', 'SKILL.md'), 'x');
  put(path.join(app, 'dist', 'index.html'), '<html></html>');
  put(path.join(app, 'package.json'), '{}');
  put(path.join(app, 'release', 'capabilities.json'), '{}');
  put(path.join(app, 'release', 'INSTALL.md'), 'x');
  return app;
};
const packed = (app) => collectPackageFiles({ dist: path.join(app, 'dist'), metadata: {}, appRoot: app }).map((f) => f.name);

test('S9: packaging refuses a symlinked file or folder under bridge/ or installer/', () => {
  const outside = mkdtempSync(path.join(tmpdir(), 'cra-outside-'));
  put(path.join(outside, 'private.txt'), 'not for release');
  const fileLink = tinyApp();
  symlinkSync(path.join(outside, 'private.txt'), path.join(fileLink, 'bridge', 'notes.mjs'));
  assert.throws(() => packed(fileLink), /bridge\/notes\.mjs is a symlink/);
  const dirLink = tinyApp();
  symlinkSync(outside, path.join(dirLink, 'installer', 'extra'));
  assert.throws(() => packed(dirLink), /installer\/extra is a symlink/);
  assert.equal(packed(tinyApp()).includes('bridge/server.mjs'), true);
});

test('S9: inside a git repository only tracked files ship; without git the folder is walked', () => {
  const app = tinyApp();
  put(path.join(app, 'installer', 'scratch.mjs'), 'untracked');
  assert.equal(packed(app).includes('installer/scratch.mjs'), true);
  const gitEnvRemoved = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const git = (...args) => execFileSync('git', args, { cwd: app, env: gitEnvRemoved, stdio: 'pipe' });
  git('init', '-q');
  git('add', 'bridge/server.mjs', 'installer/cra.mjs');
  const names = packed(app);
  assert.equal(names.includes('installer/scratch.mjs'), false);
  for (const name of ['bridge/server.mjs', 'installer/cra.mjs', 'index.html', 'manifest.json']) assert.equal(names.includes(name), true, name);
});

test('S12: doctor says what it really does to disk', async () => {
  const sb = await installed();
  const r = await sb.run(pkg, ['doctor']);
  assert.doesNotMatch(r.out, /nothing is written|read-only/);
  assert.match(r.out, /sets its config folder to owner-only access/);
});

test('S13 and S8: the README prompt and INSTALL.md carry the safety rules themselves', () => {
  const prompt = /```text\n([\s\S]*?)```/.exec(readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8'))[1];
  assert.match(prompt, /Artifact private/);
  assert.match(prompt, /never click Allow/i);
  assert.match(prompt, /sudo/);
  assert.equal(prompt.trim().split('\n').length <= 8, true);
  const guide = readFileSync(path.join(REPO_ROOT, 'release', 'INSTALL.md'), 'utf8');
  for (const flag of ['--replace-existing', '--confirm-purge']) assert.match(guide, new RegExp(flag));
  assert.match(guide, /ask the person/i);
});

test('a binary found through a symlinked PATH folder is recorded under the real folder', async () => {
  const { findExecutable } = await import('../installer/util.mjs');
  const fsm = await import('node:fs');
  const os = await import('node:os');
  const p = await import('node:path');
  const root = fsm.realpathSync(fsm.mkdtempSync(p.join(os.tmpdir(), 'cra-path-')));
  fsm.mkdirSync(p.join(root, 'real'));
  fsm.writeFileSync(p.join(root, 'real', 'tool'), '#!/bin/sh\n', { mode: 0o755 });
  fsm.symlinkSync(p.join(root, 'real'), p.join(root, 'shell-link'));
  assert.equal(findExecutable('tool', p.join(root, 'shell-link')), p.join(root, 'real', 'tool'));
  fsm.rmSync(root, { recursive: true, force: true });
});
