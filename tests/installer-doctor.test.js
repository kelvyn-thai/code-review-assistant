import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CONTRACT_TOOLS, handshake } from '../installer/doctor.mjs';
import { makePackage, sandbox } from './fixtures/installer/harness.mjs';

let pkg;
const boxes = [];
before(async () => {
  pkg = await makePackage('1.0.0');
});
after(() => boxes.forEach((b) => b.cleanup()));
const installed = async () => {
  const sb = sandbox();
  boxes.push(sb);
  const r = await sb.run(pkg, ['install', '--yes']);
  assert.equal(r.code, 0, r.text);
  return sb;
};

test('doctor before install checks prerequisites, writes nothing and suggests install', async () => {
  const sb = sandbox();
  boxes.push(sb);
  const r = await sb.run(pkg, ['doctor']);
  assert.equal(r.code, 0, r.text);
  assert.match(r.out, /\[WARN\] Installation: not installed yet/);
  assert.match(r.out, /\[PASS\] Claude sign-in/);
  assert.equal(existsSync(sb.installDir), false);
  assert.equal(existsSync(sb.clientConfig), false);
});

test('doctor on a healthy install runs the real bridge handshake and lists what it cannot check', async () => {
  const sb = await installed();
  const r = await sb.run(pkg, ['doctor']);
  assert.equal(r.code, 0, r.text);
  assert.match(r.out, /\[PASS\] Installed version: 1\.0\.0/);
  assert.match(r.out, /\[PASS\] Installed files: \d+ files match manifest\.json sha256/);
  assert.match(r.out, /\[PASS\] Claude Desktop config entry: present, unchanged since install/);
  assert.match(r.out, /\[PASS\] Bridge handshake: 12 tools, bridge version 1\.0\.0/);
  assert.match(r.out, /\[PASS\] Claude as the bridge sees it: signed in, organization "Synthetic Org"/);
  assert.match(r.out, /\[PASS\] glab as the bridge sees it: signed in to gitlab\.example\.com/);
  assert.match(r.out, /\[WARN\] Artifact and Slack consent: cannot be checked from here/);
  assert.match(r.out, /Settings/);
});

test('the handshake only reads status: glab sees nothing but auth status', async () => {
  const sb = await installed();
  await sb.run(pkg, ['doctor']);
  const glabCalls = sb.env.glabLog().map((l) => l.argv.join(' '));
  assert.deepEqual([...new Set(glabCalls)], ['auth status']);
});

test('doctor fails when an installed file was changed, added or its artifact copy differs', async () => {
  const sb = await installed();
  writeFileSync(sb.current('src/core/config.js'), 'export const tampered = true;\n');
  const changed = await sb.run(pkg, ['doctor']);
  assert.equal(changed.code, 1);
  assert.match(changed.out, /\[FAIL\] Installed files.*modified: src\/core\/config\.js/);
  assert.match(changed.out, /\[WARN\] Bridge handshake: skipped/);

  const sb2 = await installed();
  writeFileSync(sb2.current('bridge/extra.mjs'), 'export {};\n');
  assert.match((await sb2.run(pkg, ['doctor'])).out, /unexpected file: bridge\/extra\.mjs/);

  const sb3 = await installed();
  writeFileSync(sb3.current('artifact/index.html'), '<html>changed</html>');
  assert.match((await sb3.run(pkg, ['doctor'])).out, /modified: artifact\/index\.html/);

  const sb4 = await installed();
  rmSync(sb4.current('bridge/tools.mjs'));
  assert.match((await sb4.run(pkg, ['doctor'])).out, /missing: bridge\/tools\.mjs/);
});

test('doctor fails when the Desktop entry is missing and warns when it was changed', async () => {
  const sb = await installed();
  const config = sb.readClient();
  const entry = config.mcpServers['cra-bridge'];
  config.mcpServers['cra-bridge'] = { ...entry, args: [...entry.args, '--x'] };
  sb.writeClient(config);
  const changed = await sb.run(pkg, ['doctor']);
  assert.equal(changed.code, 0, changed.text);
  assert.match(changed.out, /\[WARN\] Claude Desktop config entry: present, changed since install/);
  delete config.mcpServers['cra-bridge'];
  sb.writeClient(config);
  const missing = await sb.run(pkg, ['doctor']);
  assert.equal(missing.code, 1);
  assert.match(missing.out, /\[FAIL\] Claude Desktop config entry: mcpServers\["cra-bridge"\] is missing/);
});

test('doctor fails when the entry points to a server file that does not exist', async () => {
  const sb = await installed();
  const config = sb.readClient();
  config.mcpServers['cra-bridge'].args = [path.join(sb.root, 'gone', 'server.mjs')];
  sb.writeClient(config);
  const r = await sb.run(pkg, ['doctor']);
  assert.equal(r.code, 1);
  assert.match(r.out, /server path does not exist/);
});

test('doctor on invalid Desktop config JSON fails without echoing it', async () => {
  const sb = await installed();
  sb.writeClient(null, '{"mcpServers": {"x": {"env": {"TOKEN": "visible-planted-value"');
  const r = await sb.run(pkg, ['doctor']);
  assert.equal(r.code, 1);
  assert.match(r.out, /not valid JSON/);
  assert.doesNotMatch(r.text, /visible-planted-value/);
});

test('doctor reports a failed prerequisite after install', async () => {
  const sb = await installed();
  rmSync(sb.env.claudeBin);
  const r = await sb.run(pkg, ['doctor']);
  assert.equal(r.code, 1);
  assert.match(r.out, /\[FAIL\] Claude Code \(claude\): not found on PATH/);
});

test('doctor shows a signed-out Claude as the bridge sees it', async () => {
  const sb = await installed();
  writeFileSync(path.join(sb.env.fake, 'claude-auth.json'), JSON.stringify({ loggedIn: false }));
  const r = await sb.run(pkg, ['doctor']);
  assert.equal(r.code, 0);
  assert.match(r.out, /\[WARN\] Claude sign-in: not signed in/);
  assert.match(r.out, /\[WARN\] Claude as the bridge sees it: available but signed out/);
});

test('handshake rejects when the server never answers, exits early, or cannot start', async () => {
  const sleeper = await handshake({ command: process.execPath, args: ['-e', 'setTimeout(()=>{},30000)'], env: {}, timeoutMs: 300 }).catch((e) => e.message);
  assert.match(sleeper, /did not answer within/);
  const quitter = await handshake({ command: process.execPath, args: ['-e', ''], env: {}, timeoutMs: 5000 }).catch((e) => e.message);
  assert.match(quitter, /exited before it answered/);
  const missing = await handshake({ command: path.join('/nonexistent', 'node'), args: [], env: {}, timeoutMs: 5000 }).catch((e) => e.message);
  assert.match(missing, /could not be started/);
});

test('a bridge that exposes a tool outside the contract fails the handshake check', async () => {
  const extra = await makePackage('1.0.0', (files) => files.set('bridge/tools.mjs', Buffer.from(files.get('bridge/tools.mjs').toString().replace('    get_config:', "    run_shell: { description: 'x', inputSchema: obj(), run: async () => ({}) },\n    get_config:"))));
  const sb = sandbox();
  boxes.push(sb);
  assert.equal((await sb.run(extra, ['install', '--yes'])).code, 0);
  const r = await sb.run(extra, ['doctor']);
  assert.equal(r.code, 1);
  assert.match(r.out, /\[FAIL\] Bridge handshake: tool list differs from the contract; unexpected run_shell/);
  assert.equal(CONTRACT_TOOLS.length, 12);
});
