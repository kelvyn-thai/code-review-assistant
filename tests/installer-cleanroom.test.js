import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { extractStoredZip } from '../installer/zip.mjs';
import { builtRelease, sandbox, sha } from './fixtures/installer/harness.mjs';

const CONTRACT_TOOLS = ['bridge_status', 'get_config', 'save_config', 'resolve_mrs', 'discover_skills', 'plan_review', 'review_start', 'review_status', 'review_cancel', 'save_draft', 'post_draft', 'mark_notified'];

function extract(zipPath, dir) {
  try {
    execFileSync('unzip', ['-q', zipPath, '-d', dir]);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    extractStoredZip(readFileSync(zipPath), path.join(dir, '.'));
  }
}

function listTools(serverPath, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [serverPath], { env, stdio: ['pipe', 'pipe', 'inherit'] });
    let buffer = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('timeout')); }, 15_000);
    child.stdout.on('data', (d) => {
      buffer += d;
      const line = buffer.split('\n').find((l) => l.includes('"id":2'));
      if (line) {
        clearTimeout(timer);
        child.kill('SIGKILL');
        resolve(JSON.parse(line).result.tools.map((t) => t.name));
      }
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
  });
}

test('clean room: the real release zip, extracted into an empty folder, installs and its bridge answers tools/list', async () => {
  const release = await builtRelease();
  assert.equal(readFileSync(release.sumsPath, 'utf8'), `${sha(release.zip)}  ${path.basename(release.zipPath)}\n`);
  const fresh = mkdtempSync(path.join(tmpdir(), 'cra-clean-'));
  const pkgDir = path.join(fresh, 'package');
  mkdirSync(pkgDir);
  extract(release.zipPath, pkgDir);
  const sb = sandbox();
  const env = { PATH: `${sb.env.fake}:/usr/bin:/bin`, HOME: sb.home, LANG: 'en_US.UTF-8' };
  const flags = ['--client-config', sb.clientConfig, '--install-dir', sb.installDir, '--config-dir', sb.configDir];
  const cra = (dir, ...args) => spawnSync(process.execPath, [path.join(dir, 'installer/cra.mjs'), ...args, ...flags], { env, encoding: 'utf8', cwd: fresh });

  const dry = cra(pkgDir, 'install', '--dry-run');
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.equal(existsSync(sb.installDir), false);

  const noConsent = cra(pkgDir, 'install');
  assert.equal(noConsent.status, 4, noConsent.stdout + noConsent.stderr);
  assert.equal(existsSync(sb.installDir), false);

  const install = cra(pkgDir, 'install', '--yes');
  assert.equal(install.status, 0, install.stdout + install.stderr);
  assert.equal(readlinkSync(sb.current()), path.join('versions', release.version));

  const entry = sb.readClient().mcpServers['cra-bridge'];
  assert.deepEqual((await listTools(entry.args[0], { ...env, ...entry.env })).sort(), [...CONTRACT_TOOLS].sort());

  const doctor = cra(sb.current(), 'doctor');
  assert.equal(doctor.status, 0, doctor.stdout + doctor.stderr);
  assert.match(doctor.stdout, /\[PASS\] Bridge handshake: 12 tools/);
  assert.match(doctor.stdout, /\[PASS\] Installed files/);

  const again = cra(pkgDir, 'install', '--yes');
  assert.match(again.stdout, /Nothing to change/);

  const removed = cra(sb.current(), 'uninstall', '--yes');
  assert.equal(removed.status, 0, removed.stdout + removed.stderr);
  assert.deepEqual(sb.readClient().mcpServers, {});
  assert.equal(existsSync(sb.installDir), false);
  sb.cleanup();
});
