import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HERE = path.dirname(new URL(import.meta.url).pathname);
export const SERVER = path.resolve(HERE, '../../../bridge/server.mjs');
export const HOST = 'gitlab.example.com';
export const PROJECT = 'acme/web';
export const MR_URL = 'https://gitlab.example.com/acme/web/-/merge_requests/7';
export const HEAD = 'a'.repeat(40);
export const MR_API = 'projects/acme%2Fweb/merge_requests/7';
export const TEST_KEY = 'ab'.repeat(32);
export const markerMac = (fp, scope = `${HOST}|acme/web!7`, key = TEST_KEY) => createHmac('sha256', key).update(`${scope}\n${fp}`).digest('hex').slice(0, 32);

const wrapper = (fixture, dir) => `#!${process.execPath}\nglobalThis.FAKE_DIR = ${JSON.stringify(dir)};\nimport(${JSON.stringify(pathToFileURL(path.join(HERE, fixture)).href)});\n`;

export const HOOK_CONTENT = [
  "import { useEffect, useState } from 'react';",
  'export function useCart(items) {',
  '  const [total, setTotal] = useState(0);',
  '  useEffect(() => { setTotal(items.length); }, [items]);',
  '  return total;',
  '}',
  '',
].join('\n');
export const CART_CONTENT = ["import React from 'react';", 'export const Cart = () => <div className="p-2 p-4">cart</div>;', '// legacy', ''].join('\n');
export const HOOK_PATH = 'src/hooks/useCart.ts';
export const CART_PATH = 'src/components/Cart.tsx';

const DIFFS = [
  { old_path: HOOK_PATH, new_path: HOOK_PATH, new_file: true, deleted_file: false, diff: `@@ -0,0 +1,6 @@\n${HOOK_CONTENT.trimEnd().split('\n').map((l) => `+${l}`).join('\n')}\n` },
  { old_path: CART_PATH, new_path: CART_PATH, new_file: false, deleted_file: false, diff: "@@ -1,3 +1,3 @@\n import React from 'react';\n-export const Cart = () => <div>cart</div>;\n+export const Cart = () => <div className=\"p-2 p-4\">cart</div>;\n // legacy\n" },
];

export const gitlabMr = (over = {}) => ({
  iid: 7, project_id: 42, title: 'Add cart hook', author: { username: 'dev-a', name: 'Dev A' }, assignees: [{ username: 'dev-b' }],
  source_branch: 'feature/cart', target_branch: 'main', state: 'opened', draft: false, sha: HEAD,
  description: 'Adds a cart hook.', diff_refs: { base_sha: 'b'.repeat(40), start_sha: 'c'.repeat(40), head_sha: HEAD }, ...over,
});

export const defaultRoutes = () => [
  { path: `^${MR_API}$`, out: gitlabMr() },
  { path: `^${MR_API}/diffs\\?`, out: DIFFS },
  { path: `^${MR_API}/discussions\\?`, out: [] },
  { path: '^user$', out: { username: 'tester' } },
  { path: `repository/files/${encodeURIComponent(HOOK_PATH)}/raw`, out: HOOK_CONTENT },
  { path: `repository/files/${encodeURIComponent(CART_PATH)}/raw`, out: CART_CONTENT },
];

export function skillFile(home, root, name, description = `Synthetic ${name}`) {
  const dir = path.join(home, root, 'skills', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\nBody\n`);
}

export function makeEnv({ config = { gitlabHost: HOST, followUpEnabled: false }, skills = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra-test-'));
  const fake = path.join(root, 'fake');
  const home = path.join(root, 'home');
  const configDir = path.join(root, 'config');
  fs.mkdirSync(fake);
  fs.mkdirSync(home);
  const glabBin = path.join(fake, 'glab');
  const claudeBin = path.join(fake, 'claude');
  fs.writeFileSync(glabBin, wrapper('fake-glab.mjs', fake), { mode: 0o755 });
  fs.writeFileSync(claudeBin, wrapper('fake-claude.mjs', fake), { mode: 0o755 });
  fs.mkdirSync(configDir, { mode: 0o700 });
  if (config) fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(configDir, 'signing.key'), TEST_KEY, { mode: 0o600 });
  if (skills) {
    for (const n of ['review-codes-code-quality', 'review-codes-frontend-engineering', 'review-codes-react-hook-single-responsibility', 'review-codes-you-might-not-need-an-effect', 'review-codes-avoid-conflicting-tailwind-classes']) skillFile(home, '.claude', n);
    skillFile(home, '.claude', 'humanizer');
    skillFile(home, '.claude', 'caveman');
    skillFile(home, '.agents', 'review-codes-agents-only');
  }
  const env = {
    root, fake, home, configDir, glabBin, claudeBin,
    setRoutes: (routes) => fs.writeFileSync(path.join(fake, 'routes.json'), JSON.stringify(routes)),
    setClaude: (script) => fs.writeFileSync(path.join(fake, 'claude.json'), JSON.stringify(script)),
    log: (name) => {
      try { return fs.readFileSync(path.join(fake, name), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
    },
    glabLog: () => env.log('glab.log'),
    claudeLog: () => env.log('claude.log'),
    state: () => JSON.parse(fs.readFileSync(path.join(configDir, 'state.json'), 'utf8')),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
  env.setRoutes(defaultRoutes());
  env.setClaude([]);
  return env;
}

const GET_PATHS = new RegExp(`^user$|^projects/acme%2Fweb/(merge_requests/\\d+(/(diffs|discussions)\\?per_page=100&page=\\d+)?|repository/files/[^/]+/raw\\?ref=[0-9a-f]{40}|repository/tree\\?path=[^&/]+&ref=[0-9a-f]{40}&per_page=100&page=\\d+)$`);
const POST_PATH = /^projects\/acme%2Fweb\/merge_requests\/\d+\/discussions$/;

export function assertSafeGlabArgv(argv) {
  if (argv[0] === 'auth') return assert.deepEqual(argv, ['auth', 'status']);
  assert.equal(argv[0], 'api', `unexpected glab command: ${argv.join(' ')}`);
  let rest = argv.slice(1);
  const isPost = rest[0] === '--method';
  if (isPost) {
    assert.equal(rest[1], 'POST');
    rest = rest.slice(2);
  }
  if (rest[0] === '--hostname') {
    assert.equal(rest[1], HOST);
    rest = rest.slice(2);
  }
  if (isPost) {
    assert.match(rest[0], POST_PATH);
    assert.equal(rest[1], '--input');
    assert.deepEqual(rest.slice(3), ['--header', 'Content-Type: application/json']);
  } else {
    assert.equal(rest.length, 1, `unexpected GET args: ${rest.join(' ')}`);
    assert.match(rest[0], GET_PATHS, `unexpected GET target: ${rest[0]}`);
  }
}

export async function startServer(env, extraEnv = {}) {
  const child = spawn(process.execPath, [SERVER], {
    env: {
      PATH: process.env.PATH, HOME: env.home, USER: 'tester', LOGNAME: 'tester', SHELL: '/bin/sh', TMPDIR: os.tmpdir(),
      CRA_CONFIG_DIR: env.configDir, CRA_GLAB_BIN: env.glabBin, CRA_CLAUDE_BIN: env.claudeBin,
      GITLAB_TOKEN: 'synthetic-gitlab-token', GLAB_TOKEN: 'synthetic-glab-token', ANTHROPIC_AUTH_TOKEN: 'synthetic-model-token', ...extraEnv,
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const pending = new Map();
  let buffer = '';
  let nextId = 1;
  child.stdout.on('data', (d) => {
    buffer += d;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buffer.slice(0, i));
      buffer = buffer.slice(i + 1);
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    }
  });
  const rpc = (method, params) => new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const server = {
    child, rpc,
    notify: (method) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`),
    async call(name, args = {}) {
      const res = await rpc('tools/call', { name, arguments: args });
      if (res.error) return { rpcError: res.error };
      const data = JSON.parse(res.result.content[0].text);
      return { isError: Boolean(res.result.isError), data };
    },
    async ok(name, args = {}) {
      const r = await server.call(name, args);
      assert.equal(r.isError, false, JSON.stringify(r));
      return r.data;
    },
    async stop() {
      child.stdin.end();
      await new Promise((r) => child.on('close', r));
      env.glabLog().forEach((l) => assertSafeGlabArgv(l.argv));
    },
  };
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  server.notify('notifications/initialized');
  return server;
}

export async function waitForJob(server, jobId, timeoutMs = 20_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const s = await server.ok('review_status', { jobId });
    if (s.state !== 'running') return s;
    assert.ok(Date.now() < end, 'review did not finish in time');
    await new Promise((r) => setTimeout(r, 25));
  }
}

export const REVIEW_SKILLS = ['review-codes-code-quality', 'review-codes-frontend-engineering', 'review-codes-react-hook-single-responsibility', 'review-codes-you-might-not-need-an-effect', 'review-codes-avoid-conflicting-tailwind-classes'];
