import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Minimal DOM double so the real page wiring (src/app/main.js) runs against the demo runtime stub.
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
  fire(ev, extra = {}) { (this.handlers[ev] ?? []).forEach((fn) => fn({ target: this, preventDefault() {}, ...extra })); }
  focus() { document.activeElement = this; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  contains(n) { return n === this || this.find((c) => c === n).length > 0; }
}
const byId = new Map();
const keys = [];
const document = {
  createElement: (t) => new Node(t),
  createTextNode: (t) => ({ textContent: t }),
  getElementById: (id) => { if (!byId.has(id)) byId.set(id, new Node('el')); return byId.get(id); },
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: (ev, fn) => { if (ev === 'keydown') keys.push(fn); },
  activeElement: null,
};
// A window narrower than 1200px and wider than 900px: the sidebar is a drawer, both panes show.
const stored = new Map();
const media = { '(max-width:1199px)': { matches: true, addEventListener() {} }, '(max-width:899px)': { matches: false, addEventListener() {} } };
Object.assign(globalThis, { document, window: globalThis, location: { hash: '', search: '' }, matchMedia: (q) => media[q], localStorage: { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v) } });
const until = async (fn, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await new Promise((r) => setTimeout(r, 20)); }
  assert.fail(`timed out waiting for: ${fn}`);
};
const el = (id) => document.getElementById(id);
const rows = () => el('mr-list').find((n) => n.className.startsWith('row') && n.tag === 'li');
const titles = () => rows().map((r) => r.find((n) => n.className === 'row-title')[0].textContent);

test('the inbox shows ten merge requests a page and keeps checks, the open merge request and keyboard focus across pages', async () => {
  new Function('window', 'location', 'URLSearchParams', readFileSync(new URL('../demo/stub.js', import.meta.url), 'utf8'))(globalThis, globalThis.location, URLSearchParams);
  await import('../src/app/main.js');
  await until(() => el('channel').children.length > 1);
  const add = async (from, n) => {
    el('manual').value = Array.from({ length: n }, (_, i) => `https://gitlab.example.com/acme/bulk/-/merge_requests/${from + i}`).join('\n');
    el('manual-form').fire('submit');
    await until(() => /added|already/.test(el('manual-msg').textContent));
  };

  // One merge request: no pager.
  await add(100, 1);
  assert.deepEqual([rows().length, el('pager').hidden, el('count').textContent], [1, true, '1 shown · 0 checked']);
  // Ten: still one page.
  await add(101, 9);
  assert.deepEqual([rows().length, el('pager').hidden], [10, true]);
  // Fifty: five pages of ten. Adding the same links again adds nothing.
  await add(110, 40);
  await add(100, 50);
  assert.match(el('manual-msg').textContent, /^No new merge requests\. 50 already in the list\./);
  assert.deepEqual([rows().length, el('pager').hidden, el('page-status').textContent, el('page-prev').disabled, el('page-next').disabled, el('count').textContent], [10, false, '1–10 of 50', true, false, '50 shown · 0 checked']);

  const firstPage = titles();
  const check = (i) => { const box = rows()[i].find((n) => n.className === 'row-check')[0]; box.checked = true; box.fire('change'); };
  check(1);
  check(2);
  const openId = rows()[0].find((n) => n.className === 'row-main')[0].attrs['data-focus'];
  assert.equal(rows()[0].className, 'row is-selected');

  // Keyboard: Next keeps focus, so pressing it again turns another page.
  el('page-next').focus();
  el('page-next').fire('click');
  el('page-next').fire('click');
  assert.deepEqual([el('page-status').textContent, document.activeElement === el('page-next'), el('mr-list').scrollTop], ['21–30 of 50', true, 0]);
  assert.equal(titles().some((t) => firstPage.includes(t)), false);
  check(0);
  assert.deepEqual([el('review-checked').textContent, el('count').textContent], ['Review checked (3)', '50 shown · 3 checked']);

  // The last page disables Next and hands focus to Previous.
  el('page-next').fire('click');
  el('page-next').fire('click');
  assert.deepEqual([el('page-status').textContent, el('page-next').disabled, document.activeElement === el('page-prev')], ['41–50 of 50', true, true]);
  for (let i = 0; i < 4; i += 1) el('page-prev').fire('click');
  assert.deepEqual([el('page-status').textContent, el('page-prev').disabled, document.activeElement === el('page-next')], ['1–10 of 50', true, true]);
  assert.deepEqual(rows().map((r) => Boolean(r.find((n) => n.className === 'row-check')[0].checked)), [false, true, true, false, false, false, false, false, false, false]);
  assert.equal(rows()[0].find((n) => n.className === 'row-main')[0].attrs['data-focus'], openId);
  assert.equal(rows()[0].className, 'row is-selected');

  // A filter that shortens the list goes back to its first page.
  el('page-next').fire('click');
  el('history-reviewed').fire('click');
  assert.deepEqual([el('pager').hidden, el('page-status').textContent], [true, '1–1 of 1']);
  el('history-all').fire('click');
  assert.equal(el('page-status').textContent, '1–10 of 50');
});

test('the sidebar starts as a rail below 1200px, opens as a drawer that blocks the panes behind it, and Escape closes it', () => {
  const shell = el('shell');
  const toggle = el('nav-toggle');
  assert.deepEqual([shell.attrs['data-nav'], toggle.attrs['aria-expanded'], toggle.attrs['aria-label']], ['mini', 'false', 'Expand sidebar']);
  toggle.fire('click');
  assert.deepEqual([shell.attrs['data-nav'], toggle.attrs['aria-expanded'], toggle.attrs['aria-label'], el('inbox').inert, el('detail').inert], ['open', 'true', 'Collapse sidebar', true, true]);
  // A drawer is never remembered: only the wide-window choice is.
  assert.equal(stored.size, 0);
  keys.forEach((fn) => fn({ key: 'Escape', target: toggle }));
  assert.deepEqual([shell.attrs['data-nav'], el('inbox').inert, document.activeElement === toggle], ['mini', false, true]);

  // The rail's Slack button opens the sidebar on the channel field, and what was typed there is kept.
  el('channel-typed').value = 'typed';
  el('rail-slack').fire('click');
  assert.deepEqual([shell.attrs['data-nav'], document.activeElement === el('channel'), el('channel-typed').value], ['open', true, 'typed']);
  el('scrim').fire('click');
  assert.equal(shell.attrs['data-nav'], 'mini');

  // Escape inside a dialog belongs to the dialog.
  toggle.fire('click');
  keys.forEach((fn) => fn({ key: 'Escape', target: { closest: (sel) => (sel === 'dialog' ? {} : null) } }));
  assert.equal(shell.attrs['data-nav'], 'open');

  // On a wide window the choice is remembered.
  media['(max-width:1199px)'].matches = false;
  toggle.fire('click');
  toggle.fire('click');
  assert.deepEqual([shell.attrs['data-nav'], stored.get('cra.nav'), el('inbox').inert], ['open', 'open', false]);
  toggle.fire('click');
  assert.equal(stored.get('cra.nav'), 'mini');
});

test('opening a row shows the review pane, and Back to list returns to the inbox', () => {
  media['(max-width:899px)'].matches = true;
  const shell = el('shell');
  rows()[3].find((n) => n.className === 'row-main')[0].fire('click');
  assert.deepEqual([shell.attrs['data-pane'], document.activeElement === el('detail')], ['detail', true]);
  el('detail').find((n) => n.attrs['data-focus'] === 'back')[0].fire('click');
  assert.deepEqual([shell.attrs['data-pane'], document.activeElement === el('list-h')], ['list', true]);

  // With the review open, anything that changes the list brings the list back: its result would otherwise be off screen.
  const open = () => rows()[3].find((n) => n.className === 'row-main')[0].fire('click');
  open();
  el('history-all').fire('click');
  assert.equal(shell.attrs['data-pane'], 'list');
  open();
  media['(max-width:1199px)'].matches = true;
  el('nav-toggle').fire('click');
  el('channel-typed').value = '';
  el('channel').value = '';
  el('find-form').fire('submit');
  assert.deepEqual([el('find-msg').textContent, shell.attrs['data-pane'], shell.attrs['data-nav']], ['Choose or type a Slack channel first.', 'detail', 'open']);
  el('channel-typed').value = 'team-reviews';
  el('find-form').fire('submit');
  assert.deepEqual([el('find-msg').textContent, shell.attrs['data-pane'], shell.attrs['data-nav'], el('inbox').inert], ['', 'list', 'mini', false]);
});

test('a changed GitLab host clears the list and returns to it instead of an empty review pane', async () => {
  rows()[0].find((n) => n.className === 'row-main')[0].fire('click');
  assert.equal(el('shell').attrs['data-pane'], 'detail');
  el('settings-btn').fire('click');
  await until(() => el('settings-dialog').textContent.includes('Synthetic Org'));
  el('settings-dialog').find((n) => n.attrs.id === 'set-host')[0].value = 'other.example.com';
  el('settings-dialog').find((n) => n.tag === 'form')[0].fire('submit');
  await until(() => el('settings-msg').textContent.includes('cleared'));
  assert.deepEqual([el('shell').attrs['data-pane'], rows().length], ['list', 0]);
});
