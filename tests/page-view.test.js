import test from 'node:test';
import assert from 'node:assert/strict';
import { useDocument, renderList, renderDetail, renderConfirm, renderBanner, updateCounts, h } from '../src/app/view.js';
import { newSession, initialSelection } from '../src/app/state.js';

// Minimal DOM double: enough to run the real render functions without a browser or a new dependency.
class Node {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.handlers = {}; this.className = ''; this._text = null; }
  setAttribute(k, v) { this.attrs[k] = v; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(ev, fn) { (this.handlers[ev] ??= []).push(fn); }
  append(...kids) { this.children.push(...kids); }
  replaceChildren(...kids) { this.children = kids; this._text = null; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text ?? this.children.map((c) => c.textContent).join(''); }
  find(pred, out = []) { if (pred(this)) out.push(this); this.children.forEach((c) => c.find?.(pred, out)); return out; }
  click() { (this.handlers.click ?? []).forEach((fn) => fn({ target: this })); }
}
const fakeDoc = { createElement: (t) => new Node(t), createTextNode: (t) => ({ textContent: t }) };
useDocument(fakeDoc);

const mr = { id: 'acme/dashboard!1537', iid: 1537, projectPath: 'acme/dashboard', title: 'Exclude tooling from test discovery', author: 'Dana Reyes', assignees: ['Sam Okoye'], sourceBranch: 'chore/x', targetBranch: 'main', state: 'opened', draft: false, url: 'https://gitlab.example.com/acme/dashboard/-/merge_requests/1537' };
const findings = [
  { id: 'f1', severity: 'Major', file: 'src/config.ts', line: 28, inline: true, comment: 'Fix <b>this</b>', evidence: 'ev1' },
  { id: 'f2', severity: 'Suggestion', file: '', line: 0, inline: false, comment: 'Nit', evidence: 'ev2' },
];
const draftSession = () => {
  const s = newSession();
  s.phase = 'draft';
  s.draft = { draftId: 'd', headSha: 'h', findings, dropped: [{ reason: 'unrelated to the diff', count: 1 }], duplicatesSkipped: 0 };
  s.selected = initialSelection(findings);
  return s;
};
const noop = () => {};
const handlers = { onProfile: noop, onRun: noop, onToggle: noop, onEdit: noop, onCopy: noop, onPost: noop, onCheck: noop, onSelect: noop, onCancel: noop, onConfirm: noop, onRetry: noop };
const profiles = [{ value: 'frontend', label: 'Frontend' }];

test('list rows show title, project, branches, state and review status, with text for every status', () => {
  const root = new Node('ul');
  const sessions = new Map([[mr.id, draftSession()]]);
  renderList(root, { mrs: [mr], visible: [mr], selectedId: mr.id, checked: new Set(), sessions }, handlers);
  const text = root.textContent;
  for (const part of ['Exclude tooling from test discovery', 'acme/dashboard !1537', 'chore/x → main', 'Opened', 'Draft ready', 'Sam Okoye']) assert.ok(text.includes(part), part);
  assert.equal(root.find((n) => n.tag === 'input').length, 1);
  assert.ok(root.find((n) => n.attrs['aria-label']?.includes('Select !1537')).length);
});

test('clicking a row selects it and the checkbox is separate', () => {
  const root = new Node('ul');
  const picked = [];
  renderList(root, { mrs: [mr], visible: [mr], selectedId: null, checked: new Set(), sessions: new Map() }, { ...handlers, onSelect: (id) => picked.push(id) });
  root.find((n) => n.tag === 'button')[0].click();
  assert.deepEqual(picked, [mr.id]);
});

test('empty list explains what to do', () => {
  const root = new Node('ul');
  renderList(root, { mrs: [], visible: [], selectedId: null, checked: new Set(), sessions: new Map() }, handlers);
  assert.match(root.textContent, /No merge requests yet/);
});

test('detail draft shows count, severity, location chips, collapsed suggestions, and escapes comment text', () => {
  const root = new Node('section');
  const s = draftSession();
  const refs = renderDetail(root, { mr, session: s, profiles, profile: 'frontend', ui: {} }, handlers);
  const text = root.textContent;
  for (const part of ['Review draft', '1 comment ready', 'Post 1 comment', 'Major', 'src/config.ts:28', 'Suggestions (1)', 'MR comment', 'Left out: 1 unrelated to the diff.', 'Confirm before posting', 'Copy comments', 'Run review again']) assert.ok(text.includes(part), part);
  const area = root.find((n) => n.tag === 'textarea')[0];
  assert.equal(area.value, 'Fix <b>this</b>');
  assert.equal(root.find((n) => n.tag === 'b').length, 0);
  assert.equal(refs.post.disabled, false);
  s.selected.clear();
  updateCounts(refs, s);
  assert.equal(refs.post.disabled, true);
  assert.equal(refs.ready.textContent, '0 comments ready');
});

test('posted findings are locked and show per-comment results', () => {
  const root = new Node('section');
  const s = draftSession();
  s.results.set('f1', { findingId: 'f1', status: 'failed', error: 'bad position' });
  s.results.set('f2', { findingId: 'f2', status: 'posted', mode: 'mr_note' });
  s.selected.add('f2');
  renderDetail(root, { mr, session: s, profiles, profile: 'frontend', ui: {} }, handlers);
  assert.match(root.textContent, /Failed: bad position/);
  assert.match(root.textContent, /Posted as MR comment/);
  const boxes = root.find((n) => n.tag === 'input');
  assert.equal(boxes.find((b) => b.attrs['aria-label'].includes('MR comment')).disabled, true);
});

test('running state shows progress and disables the run button; error state offers a re-run on head change', () => {
  const root = new Node('section');
  const s = newSession();
  s.phase = 'running';
  s.stage = 'running_skills';
  const refs = renderDetail(root, { mr, session: s, profiles, profile: 'frontend', ui: {} }, handlers);
  assert.match(root.textContent, /Running skills…/);
  assert.equal(refs.run.disabled, true);
  const e = newSession();
  e.error = { kind: 'head_changed', message: 'new commits' };
  renderDetail(root, { mr, session: e, profiles, profile: 'frontend', ui: {} }, handlers);
  assert.match(root.textContent, /Re-run review on the new commit/);
});

test('with no MR selected the detail panel prompts for a selection', () => {
  const root = new Node('section');
  renderDetail(root, { mr: null, session: null, profiles, profile: 'frontend', ui: {} }, handlers);
  assert.match(root.textContent, /Select a merge request/);
});

test('confirm dialog names the MR, the count and split, and says nothing is approved or merged', () => {
  const dialog = new Node('dialog');
  renderConfirm(dialog, { mr, summary: { count: 3, inline: 2, mrLevel: 1 } }, handlers);
  for (const part of ['acme/dashboard !1537', 'Exclude tooling', '2 inline on code, 1 as merge request comments', 'Nothing is approved or merged', 'Post 3 comments', 'Cancel']) assert.ok(dialog.textContent.includes(part), part);
});

test('bridge offline banner shows start steps and a README link', () => {
  const root = new Node('div');
  renderBanner(root, [{ id: 'bridge', title: 'Bridge offline', message: 'm', steps: [{ text: 'Run', code: 'node bridge/server.mjs' }], readme: true, retry: 'Check again' }], handlers);
  assert.match(root.textContent, /node bridge\/server\.mjs/);
  assert.equal(root.find((n) => n.tag === 'a')[0].attrs.href, 'README.md');
  renderBanner(root, [], handlers);
  assert.equal(root.hidden, true);
});

test('h never uses markup parsing: no innerHTML is touched', () => {
  const el = h('p', { text: '<img src=x onerror=alert(1)>' });
  assert.equal(el.textContent, '<img src=x onerror=alert(1)>');
  assert.equal(el.innerHTML, undefined);
});
