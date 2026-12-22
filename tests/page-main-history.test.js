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
Object.assign(globalThis, { document, window: globalThis, location: { hash: '#history', search: '' } });
const until = async (fn, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await new Promise((r) => setTimeout(r, 20)); }
  assert.fail(`timed out waiting for: ${fn}`);
};
const el = (id) => document.getElementById(id);
const button = (root, text) => root.find((n) => n.tag === 'button' && n.textContent === text)[0];

const titles = () => el('mr-list').find((n) => n.className === 'row-title').map((n) => n.textContent.split(' ')[0]);
const chips = () => el('mr-list').find((n) => n.className.startsWith('chip history-')).map((n) => n.textContent);
const show = (mode) => { el('history').value = mode; el('history').fire('change'); };

test('the list opens on pending merge requests, and the filter reaches the reviewed ones without reviewing them twice', async () => {
  new Function('window', 'location', 'URLSearchParams', readFileSync(new URL('../demo/stub.js', import.meta.url), 'utf8'))(globalThis, globalThis.location, URLSearchParams);
  await import('../src/app/main.js');
  await until(() => el('channel').children.length > 1);
  el('channel-typed').value = 'team-reviews';
  el('range').value = '3d';
  el('find-form').fire('submit');
  await until(() => titles().length === 2);
  // 1538 is reviewed at its head; 624 was reviewed at an older commit; 1537 never.
  assert.deepEqual([titles(), chips()], [['Exclude', 'Fix'], ['○ New', '◒ Updated']]);
  assert.match(el('manual-msg').textContent, /3 new merge requests added\. 1 already reviewed: choose Show: Reviewed to see it\./);
  assert.match(el('count').textContent, /^3 total · 2 shown/);

  show('all');
  assert.deepEqual(chips().sort(), ['○ New', '◒ Updated', '● Reviewed'].sort());
  assert.equal(titles().length, 3);
  show('reviewed');
  // The open merge request stays listed next to the reviewed one.
  assert.deepEqual(titles().sort(), ['Exclude', 'Refine']);
  show('nonsense');
  assert.equal(titles().length, 2);

  // A batch run skips what is already reviewed at its current commit.
  show('reviewed');
  const row = el('mr-list').find((n) => n.className.startsWith('row') && n.textContent.includes('Refine CI'))[0];
  const box = row.find((n) => n.tag === 'input')[0];
  box.checked = true;
  box.fire('change');
  el('review-checked').fire('click');
  await until(() => el('review-checked').disabled === false);
  assert.equal(globalThis.__calls.includes('host:cra-bridge/review_start'), false);

  // Opening it shows the saved state and asks before a second review of the same commit.
  row.find((n) => n.tag === 'button')[0].fire('click');
  await until(() => el('detail').textContent.includes('Reviewed at this commit. Slack follow-up: sent.'));
  button(el('detail'), 'Run review').fire('click');
  assert.equal(el('ask-dialog').open, true);
  assert.match(el('ask-dialog').textContent, /already posted a review for this commit/);
  assert.equal(globalThis.__calls.includes('host:cra-bridge/review_start'), false);
});
