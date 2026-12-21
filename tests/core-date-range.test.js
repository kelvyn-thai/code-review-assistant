import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveRange } from '../src/core/date-range.js';

const now = new Date(2026, 11, 21, 15, 30, 0);
const local = (y, m, d) => new Date(y, m - 1, d).getTime() / 1000;
const nowSec = Math.floor(now.getTime() / 1000);

test('today starts at local midnight and ends now', () => {
  assert.deepEqual(resolveRange('today', now), { oldest: local(2026, 12, 21), latest: nowSec });
});

test('3d and 7d include today as a day', () => {
  assert.deepEqual(resolveRange('3d', now), { oldest: local(2026, 12, 19), latest: nowSec });
  assert.deepEqual(resolveRange('7d', now), { oldest: local(2026, 12, 15), latest: nowSec });
});

test('accepts a timestamp for now', () => {
  assert.equal(resolveRange('today', now.getTime()).latest, nowSec);
});

test('custom range ends on the last second of the end day', () => {
  const r = resolveRange('custom', now, { from: '2026-12-01', to: '2026-12-03' });
  assert.deepEqual(r, { oldest: local(2026, 12, 1), latest: local(2026, 12, 4) - 1 });
});

test('custom single day spans its first to its last second', () => {
  const r = resolveRange('custom', now, { from: '2026-12-31', to: '2026-12-31' });
  assert.deepEqual(r, { oldest: local(2026, 12, 31), latest: local(2027, 1, 1) - 1 });
});

test('presets and custom ranges share an inclusive latest bound', () => {
  const custom = resolveRange('custom', now, { from: '2026-12-21', to: '2026-12-21' });
  assert.ok(custom.latest >= resolveRange('today', now).latest);
  assert.equal(custom.latest - custom.oldest, 86_399);
});

test('invalid input throws a clear error', () => {
  assert.throws(() => resolveRange('30d', now), /Unknown range preset/);
  assert.throws(() => resolveRange('custom', now), /custom range/i);
  assert.throws(() => resolveRange('custom', now, { from: '2026-13-01', to: '2026-12-01' }), /valid date/i);
  assert.throws(() => resolveRange('custom', now, { from: '12/01/2026', to: '2026-12-02' }), /YYYY-MM-DD/);
  assert.throws(() => resolveRange('custom', now, { from: '2026-02-30', to: '2026-03-02' }), /valid date/i);
  assert.throws(() => resolveRange('custom', now, { from: '2026-12-05', to: '2026-12-01' }), /before/i);
  assert.throws(() => resolveRange('today', 'yesterday'), /now/i);
});
