import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const load = (hash = '') => {
  const window = {};
  vm.runInNewContext(readFileSync(new URL('../demo/stub.js', import.meta.url), 'utf8'), { window, location: { hash, search: '' }, URLSearchParams, setTimeout: (fn) => fn() });
  return window;
};
const parse = (r) => JSON.parse(r.content[0].text);

test('demo stub mirrors the observed runtime shapes for listTools and describeTool', async () => {
  const mcp = await load().claude.use('mcp');
  const { servers } = await mcp.listTools();
  assert.deepEqual(Object.keys(servers[0]).sort(), ['authStatus', 'server', 'tools']);
  const writes = servers[1].tools.filter((t) => t.annotations.readOnlyHint === false).map((t) => t.name).sort();
  assert.equal(writes.join(), 'mark_notified,post_draft,review_cancel,review_start,save_config,save_draft');
  const d = await mcp.describeTool('Slack', 'slack_read_channel');
  assert.deepEqual(Object.keys(d).sort(), ['annotations', 'description', 'inputSchema', 'name']);
});

test('default scenario resolves the three synthetic MRs and rejects another host', async () => {
  const mcp = await load().claude.use('mcp');
  const base = 'https://gitlab.example.com';
  const res = parse(await mcp.callTool('host:cra-bridge', 'resolve_mrs', { urls: [`${base}/acme/dashboard/-/merge_requests/1537`, `${base}/acme/dashboard/-/merge_requests/1538`, `${base}/acme/portal/-/merge_requests/624`, 'https://other.example.com/a/b/-/merge_requests/1'] }));
  assert.deepEqual(res.mrs.map((m) => m.iid), [1537, 1538, 624]);
  assert.deepEqual(res.errors, [{ url: 'https://other.example.com/a/b/-/merge_requests/1', code: 'wrong_host' }]);
});

test('offline and slack-missing scenarios reject with server_not_connected', async () => {
  const off = await load('#offline').claude.use('mcp');
  await assert.rejects(off.callTool('host:cra-bridge', 'bridge_status', {}), (e) => e.code === 'server_not_connected');
  const noSlack = await load('#slack-missing').claude.use('mcp');
  await assert.rejects(noSlack.callTool('Slack', 'slack_search_channels', {}), (e) => e.code === 'server_not_connected');
});

test('head-changed scenario fails the first post only; partial-failure fails one comment', async () => {
  const mcp = await load('#head-changed').claude.use('mcp');
  const first = await mcp.callTool('host:cra-bridge', 'post_draft', { findingIds: ['f1'] });
  assert.equal(first.isError, true);
  assert.equal(parse(first).code, 'head_changed');
  assert.equal(parse(await mcp.callTool('host:cra-bridge', 'post_draft', { findingIds: ['f1'] })).results[0].status, 'posted');
  const partial = await load('#partial-failure').claude.use('mcp');
  const res = parse(await partial.callTool('host:cra-bridge', 'post_draft', { findingIds: ['f1', 'f2', 'f3'] }));
  assert.deepEqual(res.results.map((r) => r.status), ['posted', 'failed', 'skipped_duplicate']);
});

test('demo stub uses the real bridge stage names and error codes, and offers a restorable comment', async () => {
  const mcp = await load().claude.use('mcp');
  const status = async () => parse(await mcp.callTool('host:cra-bridge', 'review_status', { jobId: 'job-1' }));
  assert.equal((await status()).stage, 'diff');
  assert.equal((await status()).stage, 'review');
  const done = await status();
  assert.equal(done.state, 'done');
  const restorable = done.result.findings.filter((f) => f.originalComment && f.originalComment !== f.comment);
  assert.equal(restorable.length, 1);
  const failing = await load('#review-error').claude.use('mcp');
  const err = parse(await failing.callTool('host:cra-bridge', 'review_status', { jobId: 'job-1' }));
  assert.deepEqual([err.stage, err.error.code], ['review', 'claude_failed']);
  const partial = await load('#partial-failure').claude.use('mcp');
  const res = parse(await partial.callTool('host:cra-bridge', 'post_draft', { findingIds: ['f1', 'f2'] }));
  assert.equal(res.results[1].error, 'post_failed');
  const down = await load('#post-error').claude.use('mcp');
  assert.equal(parse(await down.callTool('host:cra-bridge', 'post_draft', { findingIds: ['f1'] })).code, 'internal');
});
