import test from 'node:test';
import assert from 'node:assert/strict';
import { connectorCaller, payloadOf, ToolError } from '../src/adapters/connector.js';

test('payloadOf reads a payload, a JSON text block, or plain text', () => {
  assert.deepEqual(payloadOf({ payload: { a: 1 } }), { a: 1 });
  assert.deepEqual(payloadOf({ payload: '{"a":1}' }), { a: 1 });
  assert.deepEqual(payloadOf({ content: [{ type: 'text', text: '{"a":2}' }] }), { a: 2 });
  assert.equal(payloadOf({ content: [{ type: 'text', text: 'plain' }] }), 'plain');
});

test('payloadOf returns every text block when a result has several', () => {
  const result = { payload: { first: true }, content: [{ type: 'text', text: '{"id":1}' }, { type: 'text', text: '{"id":2}' }] };
  assert.deepEqual(payloadOf(result), [{ id: 1 }, { id: 2 }]);
  assert.equal(payloadOf({ content: [] }), undefined);
});

test('an isError result becomes a ToolError carrying the bridge code and message', async () => {
  const call = connectorCaller({ callTool: async () => ({ isError: true, content: [{ type: 'text', text: '{"code":"head_changed","message":"moved"}' }] }) });
  await assert.rejects(call('host:cra-bridge', 'post_draft', {}), (e) => e instanceof ToolError && e.code === 'head_changed' && e.message === 'moved');
});

test('an isError result without a code falls back to tool_error and never echoes the raw text', async () => {
  const call = connectorCaller({ callTool: async () => ({ isError: true, content: [{ type: 'text', text: 'private user text' }] }) });
  await assert.rejects(call('S', 't', {}), (e) => e.code === 'tool_error' && !e.message.includes('private'));
});

test('runtime rejections keep their code and retryable flag', async () => {
  const call = connectorCaller({ callTool: async () => { throw Object.assign(new Error('gone'), { code: 'server_not_connected', retryable: false }); } });
  await assert.rejects(call('host:cra-bridge', 'bridge_status', {}), (e) => e.code === 'server_not_connected');
  const flaky = connectorCaller({ callTool: async () => { throw Object.assign(new Error('x'), { code: 'server_unavailable', retryable: true }); } });
  await assert.rejects(flaky('S', 't'), (e) => e.retryable === true);
});

test('connectorCaller passes server, tool and input through', async () => {
  const seen = [];
  const call = connectorCaller({ callTool: async (...a) => (seen.push(a), { payload: { ok: true } }) });
  assert.deepEqual(await call('S', 't', { x: 1 }), { ok: true });
  assert.deepEqual(seen, [['S', 't', { x: 1 }]]);
});
