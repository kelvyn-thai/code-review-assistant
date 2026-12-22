import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { CART_PATH, defaultRoutes, HOOK_PATH, HOST, makeEnv, MR_API, MR_URL, startServer } from './fixtures/bridge/harness.mjs';

describe('resolve_mrs and plan_review', () => {
  let env;
  let server;
  beforeEach(async () => {
    env = makeEnv();
    server = await startServer(env);
  });
  afterEach(async () => {
    await server.stop();
    env.cleanup();
  });

  it('rejects another host before any network call', async () => {
    const r = await server.ok('resolve_mrs', { urls: ['https://gitlab.other.example.com/acme/web/-/merge_requests/3', 'not a url'] });
    assert.deepEqual(r.mrs, []);
    assert.deepEqual(r.errors.map((e) => e.code), ['invalid_url', 'wrong_host']);
    assert.equal(env.glabLog().filter((l) => l.argv[0] === 'api').length, 0);
  });

  it('filters to the configured host before deduplicating, whatever the link order', async () => {
    const foreign = 'https://gitlab.other.example.com/acme/web/-/merge_requests/7';
    for (const urls of [[foreign, MR_URL], [MR_URL, foreign]]) {
      const r = await server.ok('resolve_mrs', { urls });
      assert.deepEqual(r.mrs.map((m) => [m.id, m.host]), [['acme/web!7', HOST]]);
      assert.deepEqual(r.errors, [{ url: foreign, code: 'wrong_host' }]);
    }
  });

  it('resolves, dedupes and shapes merge requests', async () => {
    const r = await server.ok('resolve_mrs', { urls: [MR_URL, `${MR_URL}/diffs`, `${MR_URL}#note_1`] });
    assert.equal(r.mrs.length, 1);
    assert.deepEqual(r.mrs[0], {
      id: 'acme/web!7', url: MR_URL, host: HOST, projectPath: 'acme/web', iid: 7, projectId: 42, title: 'Add cart hook', author: 'dev-a', authorName: 'Dev A',
      assignees: ['dev-b'], sourceBranch: 'feature/cart', targetBranch: 'main', state: 'opened', draft: false, headSha: 'a'.repeat(40), review: { status: 'new' },
    });
    // One read of the signed-in account (it scopes the review history), then one per merge request.
    assert.deepEqual(env.glabLog().filter((l) => l.argv[0] === 'api').map((l) => l.argv), [['api', '--hostname', HOST, 'user'], ['api', '--hostname', HOST, MR_API]]);
  });

  it('reports a failed lookup per url without leaking glab output', async () => {
    env.setRoutes([]);
    const r = await server.ok('resolve_mrs', { urls: [MR_URL] });
    assert.deepEqual(r.errors, [{ url: MR_URL, code: 'not_found' }]);
  });

  it('plans skills from the changed files and installed skills', async () => {
    const plan = await server.ok('plan_review', { mrId: 'acme/web!7' });
    assert.deepEqual(plan.files.map((f) => [f.path, f.status]).sort(), [[CART_PATH, 'modified'], [HOOK_PATH, 'added']].sort());
    const names = plan.selected.map((s) => s.skill);
    assert.deepEqual(names.sort(), ['review-codes-avoid-conflicting-tailwind-classes', 'review-codes-code-quality', 'review-codes-frontend-engineering', 'review-codes-react-hook-single-responsibility', 'review-codes-you-might-not-need-an-effect']);
    assert.ok(plan.skipped.every((s) => s.reason === 'not installed'));
    assert.deepEqual(plan.limitations, []);
    assert.equal(plan.mr.headSha, 'a'.repeat(40));
  });

  it('refuses a merge request id on a different host', async () => {
    const r = await server.call('plan_review', { mrId: 'https://gitlab.other.example.com/acme/web/-/merge_requests/7' });
    assert.equal(r.data.code, 'wrong_host');
  });

  it('honors excluded skills and reports a truncated diff', async () => {
    await server.ok('save_config', { config: { gitlabHost: HOST, excludedSkills: ['review-codes-code-quality'], maxDiffKb: 10 } });
    const big = Array.from({ length: 400 }, (_, i) => `+const value${i} = ${i};`).join('\n');
    env.setRoutes([
      { path: `^${MR_API}$`, out: JSON.parse(JSON.stringify(defaultRoutes()[0].out)) },
      { path: `^${MR_API}/diffs\\?`, out: Array.from({ length: 3 }, (_, i) => ({ old_path: `src/big${i}.ts`, new_path: `src/big${i}.ts`, new_file: true, deleted_file: false, diff: `@@ -0,0 +1,400 @@\n${big}\n` })) },
    ]);
    const plan = await server.ok('plan_review', { mrId: 'acme/web!7' });
    assert.ok(plan.files.length < 3);
    assert.match(plan.limitations[0], /cut at 10 KB/);
    assert.ok(!plan.selected.some((s) => s.skill === 'review-codes-code-quality'));
  });
});
