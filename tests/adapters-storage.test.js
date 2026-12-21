import test from 'node:test';
import assert from 'node:assert/strict';
import { stateStore } from '../src/adapters/storage.js';

const fakeDb = () => {
  const docs = new Map();
  return { docs, db: { doc: (p) => ({ get: async () => ({ exists: docs.has(p), data: () => docs.get(p) }), set: async (v) => docs.set(p, v), delete: async () => docs.delete(p) }) } };
};

test('stateStore keeps each user under their own path and can reset', async () => {
  const { docs, db } = fakeDb();
  const a = stateStore({ db, userId: 'u-a' });
  const b = stateStore({ db, userId: 'u-b' });
  assert.equal(await a.load(), null);
  await a.save({ channel: 'team-reviews' });
  assert.deepEqual(await a.load(), { channel: 'team-reviews' });
  assert.equal(await b.load(), null);
  assert.deepEqual([...docs.keys()], ['data/users/u-a/state']);
  await a.reset();
  assert.equal(await a.load(), null);
});
