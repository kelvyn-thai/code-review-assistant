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
Object.assign(globalThis, { document, window: globalThis, location: { hash: '#post-error', search: '' } });
const until = async (fn, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await new Promise((r) => setTimeout(r, 20)); }
  assert.fail(`timed out waiting for: ${fn}`);
};
const el = (id) => document.getElementById(id);
const button = (root, text) => root.find((n) => n.tag === 'button' && n.textContent === text)[0];

test('Retry post asks for confirmation again instead of posting straight away', async () => {
  new Function('window', 'location', 'URLSearchParams', readFileSync(new URL('../demo/stub.js', import.meta.url), 'utf8'))(globalThis, globalThis.location, URLSearchParams);
  await import('../src/app/main.js');
  await until(() => el('channel').children.length > 1);
  el('channel-typed').value = 'team-reviews';
  el('range').value = '3d';
  el('find-form').fire('submit');
  await until(() => el('mr-list').find((n) => n.className.startsWith('row')).length >= 3);
  el('mr-list').find((n) => n.tag === 'button' && n.className === 'row-main')[0].fire('click');
  await until(() => el('detail').textContent.includes('Review skills (2)'));
  button(el('detail'), 'Run review').fire('click');
  await until(() => el('detail').textContent.includes('Review draft'), 20000);

  for (const box of el('detail').find((n) => n.tag === 'input' && /^Include (Major|Minor)/.test(n.attrs['aria-label'] ?? ''))) { box.checked = true; box.fire('change'); }
  button(el('detail'), 'Post 2 comments').fire('click');
  button(el('confirm-dialog'), 'Post 2 comments').fire('click');
  await until(() => el('detail').textContent.includes('Posting problem'));
  assert.match(el('detail').textContent, /may or may not be on GitLab/);
  const posts = () => globalThis.__calls.filter((c) => c.endsWith('post_draft')).length;
  assert.equal(posts(), 1);

  el('confirm-dialog').open = false;
  button(el('detail'), 'Retry post').fire('click');
  assert.equal(el('confirm-dialog').open, true);
  assert.equal(posts(), 1);
  button(el('confirm-dialog'), 'Post 2 comments').fire('click');
  await until(() => el('detail').textContent.includes('2 posted'));
  assert.equal(posts(), 2);
});
