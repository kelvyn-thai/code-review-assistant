import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { assertSafeGlabArgv, HOST, makeEnv, skillFile, startServer } from './fixtures/bridge/harness.mjs';

const CONTRACT_TOOLS = ['bridge_status', 'get_config', 'save_config', 'resolve_mrs', 'discover_skills', 'plan_review', 'review_start', 'review_status', 'review_cancel', 'save_draft', 'post_draft', 'mark_notified'];

describe('bridge MCP protocol', () => {
  let env;
  let server;
  before(async () => {
    env = makeEnv();
    server = await startServer(env);
  });
  after(async () => {
    await server.stop();
    env.cleanup();
  });

  it('answers initialize and ping', async () => {
    const init = await server.rpc('initialize', { protocolVersion: '2025-03-26' });
    assert.equal(init.result.serverInfo.name, 'cra-bridge');
    assert.deepEqual(init.result.capabilities, { tools: {} });
    assert.deepEqual((await server.rpc('ping')).result, {});
    assert.equal((await server.rpc('nope')).error.code, -32601);
  });

  it('lists exactly the contract tools and no shell-like tool', async () => {
    const { tools } = (await server.rpc('tools/list')).result;
    assert.deepEqual(tools.map((t) => t.name).sort(), [...CONTRACT_TOOLS].sort());
    for (const t of tools) {
      assert.doesNotMatch(t.name, /shell|exec|run|bash|command|approve|merge/);
      assert.equal(t.inputSchema.type, 'object');
    }
  });

  it('marks only the tools that change nothing as read-only', async () => {
    const { tools } = (await server.rpc('tools/list')).result;
    const readOnly = tools.filter((t) => t.annotations.readOnlyHint === true).map((t) => t.name).sort();
    assert.deepEqual(readOnly, ['bridge_status', 'discover_skills', 'get_config', 'plan_review', 'resolve_mrs', 'review_status']);
    for (const name of ['save_config', 'review_start', 'save_draft', 'post_draft']) {
      assert.deepEqual(tools.find((t) => t.name === name).annotations, { readOnlyHint: false }, name);
    }
  });

  it('rejects an unknown tool with a protocol error', async () => {
    const r = await server.call('run_shell', { command: 'id' });
    assert.ok(r.rpcError);
  });

  it('returns tool failures as isError with code and message only', async () => {
    const r = await server.call('review_status', { jobId: 'missing' });
    assert.equal(r.isError, true);
    assert.deepEqual(Object.keys(r.data).sort(), ['code', 'message']);
    assert.equal(r.data.code, 'unknown_job');
  });

  it('reports status through glab and claude', async () => {
    const s = await server.ok('bridge_status');
    assert.equal(s.glabAuthenticated, true);
    assert.equal(s.claudeAvailable, true);
    assert.equal(s.gitlabHost, HOST);
    assert.equal(s.config.gitlabHost, HOST);
  });

  it('takes its version from package.json', async () => {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    assert.equal((await server.ok('bridge_status')).version, pkg.version);
    assert.equal((await server.rpc('initialize', { protocolVersion: '2025-03-26' })).result.serverInfo.version, pkg.version);
  });

  it('reports a damaged state file as state_corrupt when a review starts', async () => {
    const file = path.join(env.configDir, 'state.json');
    fs.writeFileSync(file, 'garbage');
    const r = await server.call('review_start', { mrId: 'acme/web!7' });
    assert.equal(r.data.code, 'state_corrupt');
    assert.ok(fs.readdirSync(env.configDir).some((n) => n.startsWith('state.json.corrupt-')));
    assert.equal(fs.existsSync(file), false);
  });

  it('reports the headless claude account without email, ids or paths', async () => {
    const s = await server.ok('bridge_status');
    assert.deepEqual(s.claudeAccount, { loggedIn: true, authMethod: 'claude.ai', orgName: 'Synthetic Org' });
    assert.equal(s.configDir, 'default');
    assert.doesNotMatch(JSON.stringify(s), /person@example|org-synthetic|uuid-synthetic|synthetic\/home/);
    const call = env.claudeLog().find((l) => l.argv[0] === 'auth');
    assert.deepEqual(call.argv, ['auth', 'status']);
    assert.equal(call.env.CLAUDE_CONFIG_DIR, undefined);
  });

  it('passes CLAUDE_CONFIG_DIR through and reports only that it is custom', async () => {
    await server.stop();
    server = await startServer(env, { CLAUDE_CONFIG_DIR: '/synthetic/custom-profile' });
    const s = await server.ok('bridge_status');
    assert.equal(s.configDir, 'custom');
    assert.doesNotMatch(JSON.stringify(s), /custom-profile/);
    const call = env.claudeLog().findLast((l) => l.argv[0] === 'auth');
    assert.equal(call.env.CLAUDE_CONFIG_DIR, '/synthetic/custom-profile');
    assert.deepEqual(Object.keys(call.env).filter((k) => /token|gitlab|glab|anthropic/i.test(k)), []);
  });

  it('reports a signed-out claude without failing the status call', async () => {
    fs.writeFileSync(path.join(env.fake, 'claude-auth.json'), JSON.stringify({ loggedIn: false }));
    const s = await server.ok('bridge_status');
    assert.deepEqual(s.claudeAccount, { loggedIn: false, authMethod: '', orgName: '' });
  });

  it('saves config with private permissions', async () => {
    const saved = await server.ok('save_config', { config: { gitlabHost: 'https://gitlab.example.com/', maxDiffKb: 50, extraSkills: ['x'] } });
    assert.equal(saved.gitlabHost, HOST);
    assert.deepEqual(await server.ok('get_config'), saved);
    assert.equal(fs.statSync(env.configDir).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(env.configDir, 'config.json')).mode & 0o777, 0o600);
  });

  it('saves only an empty host or one glab is signed in to', async () => {
    const bad = await server.call('save_config', { config: { gitlabHost: 'evil.example.net' } });
    assert.equal(bad.data.code, 'host_not_signed_in');
    assert.equal((await server.ok('get_config')).gitlabHost, HOST);
    assert.equal((await server.ok('save_config', { config: { gitlabHost: '' } })).gitlabHost, '');
    assert.equal((await server.ok('save_config', { config: { gitlabHost: 'GitLab.Example.com' } })).gitlabHost, HOST);
  });

  it('discovers review and humanize skills from the Claude, agents and codex skill folders', async () => {
    skillFile(env.home, '.codex', 'review-codes-codex-only');
    skillFile(env.home, '.codex', 'review-codes-code-quality', 'Shadowed copy');
    await server.stop();
    server = await startServer(env);
    const d = await server.ok('discover_skills');
    assert.deepEqual(d.review.map((s) => s.name), ['review-codes-agents-only', 'review-codes-avoid-conflicting-tailwind-classes', 'review-codes-code-quality', 'review-codes-codex-only', 'review-codes-frontend-engineering', 'review-codes-react-hook-single-responsibility', 'review-codes-security', 'review-codes-you-might-not-need-an-effect']);
    assert.equal(d.review.find((s) => s.name === 'review-codes-code-quality').description, 'Synthetic review-codes-code-quality');
    assert.deepEqual(d.humanize, [{ name: 'humanizer' }, { name: 'caveman' }]);
    assert.deepEqual(d.missing, []);
  });

  it('finds a humanize skill that only lives in the agents folder', async () => {
    fs.rmSync(path.join(env.home, '.claude', 'skills', 'caveman'), { recursive: true });
    skillFile(env.home, '.agents', 'caveman');
    await server.stop();
    server = await startServer(env);
    assert.deepEqual((await server.ok('discover_skills')).missing, []);
  });

  it('follows CLAUDE_CONFIG_DIR when it is set', async () => {
    skillFile(path.join(env.root, 'profile'), '.', 'review-codes-custom-only');
    await server.stop();
    server = await startServer(env, { CLAUDE_CONFIG_DIR: path.join(env.root, 'profile') });
    const d = await server.ok('discover_skills');
    assert.deepEqual(d.review.map((x) => x.name), ['review-codes-agents-only', 'review-codes-code-quality', 'review-codes-codex-only', 'review-codes-custom-only', 'review-codes-frontend-engineering', 'review-codes-security', 'review-codes-you-might-not-need-an-effect']);
    assert.deepEqual(d.missing, ['humanizer']);
  });
});

describe('glab argument safety', () => {
  it('accepts only read GETs and the single discussion POST', () => {
    const p = 'projects/acme%2Fweb/merge_requests/7';
    assertSafeGlabArgv(['api', '--hostname', HOST, p]);
    assertSafeGlabArgv(['api', '--hostname', HOST, 'user']);
    assert.throws(() => assertSafeGlabArgv(['api', '--hostname', HOST, 'users']));
    assert.throws(() => assertSafeGlabArgv(['api', '--hostname', HOST, 'user/emails']));
    assertSafeGlabArgv(['api', '--hostname', HOST, `${p}/diffs?per_page=100&page=1`]);
    assertSafeGlabArgv(['api', '--method', 'POST', '--hostname', HOST, `${p}/discussions`, '--input', '/tmp/x.json', '--header', 'Content-Type: application/json']);
    for (const bad of [
      ['api', '--method', 'POST', '--hostname', HOST, `${p}/approve`, '--input', 'f', '--header', 'Content-Type: application/json'],
      ['api', '--method', 'PUT', '--hostname', HOST, `${p}/merge`],
      ['api', '-X', 'PUT', p],
      ['api', '--hostname', HOST, `${p}/approve`],
      ['api', '--hostname', HOST, p, '--method', 'DELETE'],
      ['mr', 'merge', '7'],
      ['api', '--method', 'POST', '--hostname', HOST, `${p}/discussions`, '--input', 'f'],
    ]) assert.throws(() => assertSafeGlabArgv(bad), bad.join(' '));
  });

  it('has no approve, merge, rebase or close path in the bridge source', () => {
    const dir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../bridge');
    const sources = fs.readdirSync(dir).filter((f) => f.endsWith('.mjs')).map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]);
    for (const [f, text] of sources) {
      assert.doesNotMatch(text, /approve|rebase|\/merge['"`\s]|state_event|\/unapprove/i, f);
      const hasMethod = /--method/.test(text);
      assert.equal(hasMethod, f === 'glab.mjs', `--method only belongs in glab.mjs (${f})`);
    }
    assert.equal((sources.find(([f]) => f === 'glab.mjs')[1].match(/--method/g) || []).length, 1);
  });
});
