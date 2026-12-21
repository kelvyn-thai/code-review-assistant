import test from 'node:test';
import assert from 'node:assert/strict';

class Node {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.handlers = {}; this.className = ''; this._text = null; this.value = ''; this.hidden = true; }
  setAttribute(k, v) { this.attrs[k] = v; }
  removeAttribute(k) { delete this.attrs[k]; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(ev, fn) { (this.handlers[ev] ??= []).push(fn); }
  append(...kids) { this.children.push(...kids); }
  replaceChildren(...kids) { this.children = kids; this._text = null; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text ?? this.children.map((c) => c.textContent).join(''); }
  showModal() {}
  close() {}
}
const byId = new Map();
const document = {
  createElement: (t) => new Node(t),
  createTextNode: (t) => ({ textContent: t }),
  getElementById: (id) => { if (!byId.has(id)) byId.set(id, new Node('el')); return byId.get(id); },
  querySelector: () => null,
  querySelectorAll: () => [],
  activeElement: null,
};
const el = (id) => document.getElementById(id);
const until = async (fn) => {
  const end = Date.now() + 5000;
  while (Date.now() < end) { if (fn()) return; await new Promise((r) => setTimeout(r, 10)); }
  assert.fail(`timed out waiting for: ${fn}`);
};

test('Install as an app appears only when the desktop runtime offers it, and reports a failed request', async () => {
  const requests = [];
  let fail = true;
  const desktop = { install: { state: async () => 'available', request: async () => { requests.push(1); if (fail) throw new Error('synthetic'); } } };
  Object.assign(globalThis, { document, window: globalThis, location: { hash: '', search: '' }, claude: { use: async (n) => (n === 'desktop' ? desktop : undefined) } });
  await import('../src/app/main.js');
  await until(() => el('install-btn').hidden === false);
  assert.equal(el('install-note').hidden, true);
  for (const fn of el('install-btn').handlers.click) await fn();
  assert.match(el('install-note').textContent, /Install failed/);
  assert.equal(el('install-note').hidden, false);
  fail = false;
  for (const fn of el('install-btn').handlers.click) await fn();
  assert.equal(requests.length, 2);
  assert.equal(el('install-note').hidden, true);
  assert.equal(el('install-btn').disabled, false);
});
