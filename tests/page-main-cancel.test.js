import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

class Node {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.handlers = {}; this.className = ''; this._text = null; this.value = ''; this.hidden = false; }
  setAttribute(k, v) { this.attrs[k] = v; }
  removeAttribute(k) { delete this.attrs[k]; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(ev, fn) { (this.handlers[ev] ??= []).push(fn); }
  append(...kids) { this.children.push(...kids); }
  replaceChildren(...kids) { this.children = kids; this._text = null; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text ?? this.children.map((c) => c.textContent).join(''); }
  find(pred, out = []) { if (pred(this)) out.push(this); this.children.forEach((c) => c.find?.(pred, out)); return out; }
  fire(ev) { (this.handlers[ev] ?? []).forEach((fn) => fn({ target: this, preventDefault() {} })); }
  showModal() { this.open = true; }
  close() { this.open = false; }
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
Object.assign(globalThis, { document, window: globalThis, location: { hash: '', search: '' } });
const until = async (fn, ms = 40000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await new Promise((r) => setTimeout(r, 20)); }
  assert.fail(`timed out waiting for: ${fn}`);
};
const el = (id) => document.getElementById(id);

test('Cancel review stops the queue, posts nothing and leaves no error behind', async () => {
  new Function('window', 'location', 'URLSearchParams', readFileSync(new URL('../demo/stub.js', import.meta.url), 'utf8'))(globalThis, globalThis.location, URLSearchParams);
  await import('../src/app/main.js');
  await until(() => el('channel').children.length > 1);
  el('channel-typed').value = 'team-reviews';
  el('range').value = '3d';
  el('find-form').fire('submit');
  await until(() => el('mr-list').find((n) => n.className === 'row' || n.className === 'row is-selected').length === 3);
  for (const box of el('mr-list').find((n) => n.tag === 'input' && n.className === 'row-check')) { box.checked = true; box.fire('change'); }
  assert.equal(el('count').textContent, '3 total · 3 shown · 3 selected');
  el('review-checked').fire('click');
  const cancel = () => el('detail').find((n) => n.tag === 'button' && n.textContent === 'Cancel review')[0];
  await until(() => cancel());
  cancel().fire('click');
  await until(() => el('review-checked').disabled === false && el('queue-msg').textContent !== '');
  assert.equal(globalThis.__calls.filter((c) => c.endsWith('review_start')).length, 1);
  assert.equal(globalThis.__calls.filter((c) => c.endsWith('review_cancel')).length, 1);
  assert.equal(globalThis.__calls.filter((c) => c.endsWith('post_draft')).length, 0);
  assert.match(el('queue-msg').textContent, /cancelled\. Nothing was posted\.$/);
  assert.equal(el('detail').textContent.includes('Review problem'), false);
});
