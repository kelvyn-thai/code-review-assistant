import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createStore, SCHEMA_VERSION } from '../bridge/store.mjs';

describe('store signing key', () => {
  let dir;
  const keyFile = () => path.join(dir, 'signing.key');
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra-store-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('creates a 64-hex key readable only by the owner', () => {
    createStore(dir).signMarker('s', 'fp');
    assert.match(fs.readFileSync(keyFile(), 'utf8'), /^[0-9a-f]{64}$/);
    assert.equal(fs.statSync(keyFile()).mode & 0o777, 0o600);
  });

  it('regenerates an empty, short or non-hex key instead of signing with it', () => {
    for (const bad of ['', 'abc', 'zz'.repeat(32), 'ab'.repeat(31)]) {
      fs.writeFileSync(keyFile(), bad, { mode: 0o644 });
      const store = createStore(dir);
      const sig = store.signMarker('s', 'fp');
      const key = fs.readFileSync(keyFile(), 'utf8');
      assert.match(key, /^[0-9a-f]{64}$/, JSON.stringify(bad));
      assert.equal(fs.statSync(keyFile()).mode & 0o777, 0o600);
      assert.equal(store.verifyMarker('s', 'fp', sig), true);
    }
  });

  it('keeps a valid key and tightens its permissions on read', () => {
    fs.writeFileSync(keyFile(), 'ab'.repeat(32), { mode: 0o644 });
    createStore(dir).signMarker('s', 'fp');
    assert.equal(fs.readFileSync(keyFile(), 'utf8'), 'ab'.repeat(32));
    assert.equal(fs.statSync(keyFile()).mode & 0o777, 0o600);
  });
});

describe('store posted marks', () => {
  let dir;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra-store-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('migrates schema 1 by ignoring unscoped keys and writes schema 2 with host-scoped keys', () => {
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ schemaVersion: 1, posted: { 'acme/web!7#abcd': { mode: 'inline' }, 'abcd': {}, 'a|b#': {} }, drafts: {} }));
    const store = createStore(dir);
    assert.equal(SCHEMA_VERSION, 2);
    assert.equal(store.isPosted('acme/web!7', 'abcd'), false);
    assert.equal(store.isPosted('gitlab.example.com|acme/web!7', 'abcd'), false);
    store.markPosted('gitlab.example.com|acme/web!7', 'abcd', { mode: 'inline' });
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    assert.equal(saved.schemaVersion, 2);
    assert.deepEqual(Object.keys(saved.posted), ['gitlab.example.com|acme/web!7#abcd']);
  });

  it('does not share posted marks between hosts', () => {
    const store = createStore(dir);
    store.markPosted('one.example.com|acme/web!7', 'abcd', { mode: 'inline' });
    assert.equal(store.isPosted('one.example.com|acme/web!7', 'abcd'), true);
    assert.equal(store.isPosted('two.example.com|acme/web!7', 'abcd'), false);
  });
});

describe('store review history', () => {
  let dir;
  const KEY = 'tester|gitlab.example.com|42!7';
  const file = () => path.join(dir, 'reviews.json');
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra-store-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('keeps one entry per reviewed head, owner-only, and survives a new store and a damaged state file', () => {
    const store = createStore(dir);
    assert.equal(store.getReviews(KEY), null);
    store.markReviewed(KEY, 'aaaaaaa', { notify: 'pending' });
    store.markReviewed(KEY, 'bbbbbbb', { notify: 'off' });
    assert.deepEqual(Object.keys(store.getReviews(KEY)), ['aaaaaaa', 'bbbbbbb']);
    assert.equal(fs.statSync(file()).mode & 0o777, 0o600);
    fs.writeFileSync(path.join(dir, 'state.json'), '{broken');
    assert.throws(() => createStore(dir).checkState(), (e) => e.code === 'state_corrupt');
    assert.equal(createStore(dir).getReviews(KEY).aaaaaaa.notify, 'pending');
  });

  it('marks a recorded head as notified and refuses anything else, including inherited keys', () => {
    const store = createStore(dir);
    store.markReviewed(KEY, 'aaaaaaa', { notify: 'pending', slack: { channelId: 'C0123456789', threadTs: '1.1' } });
    assert.equal(store.markNotified(KEY, 'bbbbbbb'), false);
    assert.equal(store.markNotified('__proto__', 'constructor'), false);
    assert.equal(store.markNotified(KEY, 'toString'), false);
    assert.equal(store.markNotified(KEY, 'aaaaaaa'), true);
    const saved = store.getReviews(KEY).aaaaaaa;
    assert.deepEqual([saved.notify, saved.slack.threadTs, typeof saved.notifiedAt], ['sent', '1.1', 'number']);
  });

  it('moves a damaged history file aside instead of failing every call', () => {
    fs.writeFileSync(file(), '[1,2');
    const store = createStore(dir);
    assert.equal(store.getReviews(KEY), null);
    assert.equal(fs.readdirSync(dir).filter((n) => n.startsWith('reviews.json.corrupt-')).length, 1);
    store.markReviewed(KEY, 'aaaaaaa', { notify: 'pending' });
    assert.equal(store.getReviews(KEY).aaaaaaa.notify, 'pending');
  });
});
