import test from 'node:test';
import assert from 'node:assert/strict';
import { bridgeClient, pollReview, isBridgeOffline, BRIDGE } from '../src/adapters/bridge.js';
import { ToolError } from '../src/adapters/connector.js';

const recorder = (answers = {}) => {
  const calls = [];
  const call = async (server, tool, input) => {
    calls.push([server, tool, input]);
    const a = answers[tool];
    if (a instanceof Error) throw a;
    return typeof a === 'function' ? a(input) : a;
  };
  return { calls, bridge: bridgeClient(call) };
};

test('every bridge call targets host:cra-bridge with the contract argument names', async () => {
  const { calls, bridge } = recorder();
  await bridge.status();
  await bridge.resolveMrs(['u']);
  await bridge.planReview('m1', 'frontend');
  await bridge.reviewStart('m1', 'frontend', ['s']);
  await bridge.saveDraft('d1', [{ findingId: 'f1', comment: 'x', included: true }]);
  await bridge.postDraft('d1', ['f1'], 'abc');
  assert.ok(calls.every(([s]) => s === BRIDGE));
  assert.deepEqual(calls.map((c) => c[1]), ['bridge_status', 'resolve_mrs', 'plan_review', 'review_start', 'save_draft', 'post_draft']);
  assert.deepEqual(calls[5][2], { draftId: 'd1', findingIds: ['f1'], confirm: true, expectedHeadSha: 'abc' });
  assert.deepEqual(calls[3][2], { mrId: 'm1', profile: 'frontend', skills: ['s'] });
});

test('reviewStart sends skills only when there is at least one', async () => {
  const { calls, bridge } = recorder();
  await bridge.reviewStart('m1', 'frontend', []);
  await bridge.reviewStart('m1', undefined, undefined);
  assert.deepEqual(calls.map((c) => c[2]), [{ mrId: 'm1', profile: 'frontend' }, { mrId: 'm1' }]);
});

test('server_not_connected means the bridge is offline; other codes do not', () => {
  assert.equal(isBridgeOffline(new ToolError('server_not_connected', 'x')), true);
  assert.equal(isBridgeOffline(new ToolError('head_changed', 'x')), false);
  assert.equal(isBridgeOffline(null), false);
});

const fakeClock = () => { let t = 0; return { now: () => t, sleep: async (ms) => { t += ms; } }; };

test('pollReview reports stages, then returns the result', async () => {
  const seq = [{ state: 'running', stage: 'diff' }, { state: 'running', stage: 'review' }, { state: 'done', result: { draftId: 'd' } }];
  const stages = [];
  const clock = fakeClock();
  const result = await pollReview({ reviewStatus: async () => seq.shift() }, 'j', { onStage: (s) => stages.push(s), ...clock });
  assert.deepEqual(result, { draftId: 'd' });
  assert.deepEqual(stages, ['diff', 'review']);
  assert.equal(clock.now(), 10_000);
});

test('pollReview waits and retries when the host rate limits, then gives up', async () => {
  let calls = 0;
  const limited = () => { throw new ToolError('rate_limited', 'slow down'); };
  const clock = fakeClock();
  assert.equal(await pollReview({ reviewStatus: async () => (++calls < 3 ? limited() : { state: 'done', result: 'ok' }) }, 'j', clock), 'ok');
  assert.equal(clock.now(), 30_000);
  calls = 0;
  await assert.rejects(pollReview({ reviewStatus: async () => (calls++, limited()) }, 'j', fakeClock()), (e) => e.code === 'rate_limited');
  assert.equal(calls, 4);
});

test('pollReview turns an error state into a typed error', async () => {
  await assert.rejects(pollReview({ reviewStatus: async () => ({ state: 'error', error: { code: 'claude_failed', message: 'boom' } }) }, 'j', fakeClock()), (e) => e.code === 'claude_failed' && e.message === 'boom');
});

test('pollReview gives up after 12 minutes of running', async () => {
  let n = 0;
  const clock = fakeClock();
  await assert.rejects(pollReview({ reviewStatus: async () => (n += 1, { state: 'running', stage: 's' }) }, 'j', clock), (e) => e.code === 'review_timeout');
  assert.equal(n, 12 * 60 / 5 + 1);
});

test('pollReview rejects an unknown state instead of looping forever', async () => {
  await assert.rejects(pollReview({ reviewStatus: async () => ({ state: 'weird' }) }, 'j', fakeClock()), (e) => e.code === 'unexpected_status');
});

test('a bridge error during polling propagates with its code', async () => {
  const bridge = { reviewStatus: async () => { throw new ToolError('server_not_connected', 'gone'); } };
  await assert.rejects(pollReview(bridge, 'j', fakeClock()), (e) => isBridgeOffline(e));
});
