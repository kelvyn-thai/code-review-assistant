import test from 'node:test';
import assert from 'node:assert/strict';
import { useDocument, preserveFocus, focusOutcome, stageLabel, renderList, renderDetail, renderConfirm, renderAsk, renderSettings, renderBanner, updateCounts, h } from '../src/app/view.js';
import { newSession, followUpText, notifyNotice, REPO_URL } from '../src/app/state.js';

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
  { id: 'f1', severity: 'Major', file: 'src/config.ts', line: 28, inline: true, issue: 'Glob matches tooling', recommendation: 'Exclude tools', comment: 'Fix <b>this</b>', evidence: 'ev1' },
  { id: 'f2', severity: 'Suggestion', file: '', line: 0, inline: false, issue: 'Name the constant', comment: 'Nit', evidence: 'ev2' },
];
const draftSession = () => {
  const s = newSession();
  s.phase = 'draft';
  s.draft = { draftId: 'd', headSha: 'h', findings, dropped: [{ reason: 'unrelated to the diff', count: 1 }], duplicatesSkipped: 0 };
  s.selected = new Set(['f1']);
  return s;
};
const noop = () => {};
const handlers = { onProfile: noop, onRun: noop, onToggle: noop, onEdit: noop, onCopy: noop, onPost: noop, onCheck: noop, onSelect: noop, onCancel: noop, onConfirm: noop, onRetry: noop };
const profiles = [{ value: 'frontend', label: 'Frontend' }];

test('list rows are two lines: title, project, author and review status; branches and assignees are in the review header', () => {
  const root = new Node('ul');
  const sessions = new Map([[mr.id, draftSession()]]);
  renderList(root, { mrs: [mr], visible: [mr], selectedId: mr.id, checked: new Set(), sessions }, handlers);
  const text = root.textContent;
  for (const part of ['Exclude tooling from test discovery', 'acme/dashboard !1537', 'Dana Reyes', 'Draft ready']) assert.ok(text.includes(part), part);
  for (const part of ['chore/x', 'Sam Okoye', 'Opened']) assert.equal(text.includes(part), false, part);
  const row = root.find((n) => n.tag === 'li')[0];
  assert.deepEqual([row.className, row.attrs['data-status'], row.find((n) => n.className === 'row-main')[0].attrs.title], ['row is-selected', 'draft_ready', mr.title]);
  const closed = new Node('ul');
  renderList(closed, { mrs: [mr], visible: [{ ...mr, state: 'merged', draft: true }], selectedId: null, checked: new Set(), sessions: new Map() }, handlers);
  assert.ok(closed.textContent.includes('Merged') && closed.textContent.includes('Draft'));

  const head = new Node('section');
  renderDetail(head, { mr, session: draftSession(), profiles, profile: 'frontend', ui: {} }, handlers);
  const top = head.find((n) => n.className === 'detail-head')[0];
  for (const part of ['!1537', 'acme/dashboard', 'chore/x', '→', 'main', 'Author', 'Dana Reyes', 'Assignees', 'Sam Okoye']) assert.ok(top.textContent.includes(part), part);
  renderDetail(head, { mr: { ...mr, assignees: [] }, session: draftSession(), profiles, profile: 'frontend', ui: {} }, handlers);
  assert.match(head.find((n) => n.className === 'detail-head')[0].textContent, /Assignees.*none/);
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
  for (const part of ['Review draft', '1 of 2 comments selected', 'Select all', 'Post 1 comment', 'Major', 'src/config.ts:28', 'Suggestions (1)', 'MR comment', 'Left out: 1 unrelated to the diff.', 'Nothing is posted until you confirm', 'Copy comments (1)', 'Run review again']) assert.ok(text.includes(part), part);
  const area = root.find((n) => n.tag === 'textarea')[0];
  assert.equal(area.value, 'Fix <b>this</b>');
  assert.equal(root.find((n) => n.tag === 'b').length, 0);
  assert.equal(refs.post.disabled, false);
  s.selected.clear();
  updateCounts(refs, s);
  assert.equal(refs.post.disabled, true);
  assert.equal(refs.ready.textContent, '0 of 2 comments selected');
});

test('the master checkbox is unchecked, indeterminate or checked to match the ticked comments', () => {
  const root = new Node('section');
  const s = draftSession();
  const asked = [];
  const refs = renderDetail(root, { mr, session: s, profiles, profile: 'frontend', ui: {} }, { ...handlers, onToggleAll: (on) => asked.push(on) });
  const state = () => [refs.all.checked, refs.all.indeterminate, refs.all.disabled, refs.post.disabled];
  assert.deepEqual(state(), [false, true, false, false]);
  s.selected = new Set(['f1', 'f2']);
  updateCounts(refs, s);
  assert.deepEqual(state(), [true, false, false, false]);
  assert.equal(refs.ready.textContent, '2 of 2 comments selected');
  s.selected.clear();
  updateCounts(refs, s);
  assert.deepEqual(state(), [false, false, false, true]);
  refs.all.checked = true;
  refs.all.handlers.change[0]({ target: refs.all });
  assert.deepEqual(asked, [true]);
  s.results.set('f1', { findingId: 'f1', status: 'posted' });
  s.results.set('f2', { findingId: 'f2', status: 'posted' });
  updateCounts(refs, s);
  assert.deepEqual([refs.all.disabled, refs.ready.textContent], [true, '0 of 0 comments selected']);
});

test('a comment card collapses to its checkbox, severity and location, and keeps edits, ticks and its state across a redraw', () => {
  const root = new Node('section');
  const s = draftSession();
  s.draft = { ...s.draft, findings: findings.map((f) => ({ ...f })) };
  const ui = {};
  const draw = () => renderDetail(root, { mr, session: s, profiles, profile: 'frontend', ui }, { ...handlers, onEdit: (id, text) => { s.draft.findings.find((f) => f.id === id).comment = text; } });
  let refs = draw();
  const card = () => root.find((n) => n.className === 'finding')[0];
  const fold = () => card().find((n) => n.attrs['data-focus'] === 'fold-f1')[0];
  const body = () => card().find((n) => n.className === 'finding-body')[0];
  const area = () => card().find((n) => n.tag === 'textarea')[0];
  assert.deepEqual([fold().textContent, fold().attrs['aria-expanded'], Boolean(body().hidden)], ['Collapse', 'true', false]);
  for (const part of ['Fix <b>this</b>', 'Glob matches tooling', 'Exclude tools', 'ev1']) assert.ok(`${area().value}${body().textContent}`.includes(part), part);

  area().value = 'edited text';
  area().handlers.input[0]({ target: area() });
  fold().click();
  assert.deepEqual([fold().textContent, fold().attrs['aria-expanded'], body().hidden, fold().attrs['aria-label']], ['Expand', 'false', true, 'Expand Major: Glob matches tooling']);
  const head = card().find((n) => n.className === 'finding-head')[0];
  assert.equal(head.find((n) => n === body()).length, 0);
  assert.equal(head.find((n) => n.tag === 'input')[0].checked, true);
  assert.ok(head.textContent.includes('Major') && head.textContent.includes('src/config.ts:28'));

  refs = draw();
  assert.deepEqual([body().hidden, area().value, s.selected.has('f1')], [true, 'edited text', true]);
  fold().click();
  assert.deepEqual([body().hidden, area().value], [false, 'edited text']);

  fold().click();
  s.draft.findings[0].comment = '   ';
  updateCounts(refs, s);
  assert.deepEqual([body().hidden, refs.post.disabled], [false, true]);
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
  assert.equal(boxes.find((b) => b.attrs['aria-label'] === 'Include Suggestion: Name the constant').disabled, true);
});

test('running state shows progress and disables the run button; error state offers a re-run on head change', () => {
  const root = new Node('section');
  const s = newSession();
  s.phase = 'running';
  s.stage = 'review';
  const refs = renderDetail(root, { mr, session: s, profiles, profile: 'frontend', ui: {} }, handlers);
  assert.match(root.textContent, /Running review skills…/);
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

test('the confirmation shows the Slack reply with the owner name, and leaves it out when off, already sent or without a thread', () => {
  const dialog = new Node('dialog');
  const found = { ...mr, author: 'dana.reyes', authorName: 'Dana Reyes', slack: { channelId: 'C0123456789', threadTs: '1700000100.000100', poster: { id: 'U0DANA00001', name: 'Dana Reyes' } } };
  const on = { followUpEnabled: true, followUpTemplate: 'Thanks {{owner}}' };
  const text = followUpText(on, found);
  assert.equal(text, 'Thanks @Dana Reyes');
  assert.equal(followUpText({ ...on, followUpTemplate: 'Thanks @{{author_username}}' }, found), 'Thanks @Dana Reyes');
  renderConfirm(dialog, { mr: found, summary: { count: 3, inline: 2, mrLevel: 1 }, followUp: text }, handlers);
  assert.ok(dialog.textContent.includes('Then, if every comment is posted, 1 reply in the Slack thread that mentions Dana Reyes:Thanks @Dana Reyes'));
  assert.equal(dialog.children.includes(null), false);

  assert.equal(followUpText({ ...on, followUpEnabled: false }, found), '');
  assert.equal(followUpText(on, { ...found, review: { status: 'reviewed', notify: 'sent' } }), '');
  assert.equal(followUpText(on, { ...found, slack: null }), '');
  // A stored thread without the message found now has no known sender, so no reply is promised.
  assert.equal(followUpText(on, { ...found, slack: null, review: { status: 'updated', slack: found.slack } }), '');
  renderConfirm(dialog, { mr: found, summary: { count: 3, inline: 2, mrLevel: 1 }, followUp: '' }, handlers);
  assert.equal(/Slack|follow-up/.test(dialog.textContent), false);
  assert.equal(dialog.children.includes(null), false);
});

test('every Slack follow-up outcome has its own sentence, and none of them offers a GitLab comment instead', () => {
  assert.deepEqual(notifyNotice('sent'), { status: 'sent', tone: 'ok', text: 'Follow-up sent to the Slack thread.' });
  for (const status of ['no_thread', 'owner_not_found', 'failed', 'unrecorded']) assert.ok(notifyNotice(status).text.length > 20, status);
  assert.match(notifyNotice('failed', 'Slack said no.').text, /review comments are not posted again\. Slack said no\.$/);
  assert.match(notifyNotice('unrecorded').text, /not sent again/);
  assert.equal(notifyNotice('nope'), null);
});

test('a row shows the saved history until this page starts working on the merge request', () => {
  const root = new Node('ul');
  const rows = [{ ...mr, id: 'a' }, { ...mr, id: 'b', review: { status: 'updated' } }, { ...mr, id: 'c', review: { status: 'reviewed', notify: 'sent' } }, { ...mr, id: 'd', review: { status: 'reviewed' } }];
  renderList(root, { mrs: rows, visible: rows, selectedId: null, checked: new Set(), sessions: new Map([['d', draftSession()]]) }, handlers);
  const chips = root.find((n) => /^chip (history|review)-/.test(n.className)).map((n) => [n.className, n.textContent]);
  assert.deepEqual(chips, [['chip history-new', '○ New'], ['chip history-updated', '◒ Updated'], ['chip history-reviewed', '● Reviewed'], ['chip review-draft_ready', '◑ Draft ready']]);
  renderList(root, { mrs: rows, visible: [], selectedId: null, checked: new Set(), sessions: new Map() }, handlers);
  assert.match(root.textContent, /No merge requests match these filters/);
});

test('a reviewed merge request says so, and offers to send the Slack reply only while it is still owed and possible', () => {
  const root = new Node('section');
  let sent = 0;
  const draw = (review, extra = {}, session = newSession()) => renderDetail(root, { mr: { ...mr, review }, session, profiles, profile: 'frontend', ui: {}, canNotify: true, ...extra }, { ...handlers, onNotify: () => { sent += 1; } });
  const send = () => root.find((n) => n.tag === 'button' && /Slack follow-up|Sending/.test(n.textContent))[0];

  draw({ status: 'reviewed', notify: 'pending' });
  assert.match(root.textContent, /Reviewed at this commit\. Slack follow-up: not sent\./);
  send().click();
  assert.equal(sent, 1);
  draw({ status: 'reviewed', notify: 'pending' }, {}, { ...newSession(), notifying: true });
  assert.deepEqual([send().textContent, send().disabled], ['Sending…', true]);

  draw({ status: 'reviewed', notify: 'sent' });
  assert.match(root.textContent, /Slack follow-up: sent\./);
  assert.equal(send(), undefined);
  draw({ status: 'reviewed', notify: 'off' });
  assert.equal(send(), undefined);
  draw({ status: 'reviewed', notify: 'pending' }, { canNotify: false });
  assert.equal(send(), undefined);

  draw({ status: 'updated' }, {}, { ...newSession(), notice: notifyNotice('owner_not_found') });
  assert.equal(root.textContent.includes('Reviewed at this commit'), false);
  assert.match(root.textContent, /or its sender, could not be identified/);
});

test('settings can turn the follow-up off and edit its message', () => {
  const settings = new Node('dialog');
  const refs = renderSettings(settings, { status: null, offline: false, config: { followUpEnabled: false, followUpTemplate: 'Thanks @{{author_username}}' }, profiles, ranges: [{ value: '3d', label: 'Last 3 days' }] }, handlers);
  assert.deepEqual([Boolean(refs.followUp.checked), refs.template.value], [false, 'Thanks @{{author_username}}']);
  assert.ok(settings.textContent.includes('{{owner}}'));
  assert.match(settings.textContent, /never as a GitLab comment/);
  const fresh = renderSettings(settings, { status: null, offline: false, config: {}, profiles, ranges: [{ value: '3d', label: 'Last 3 days' }] }, handlers);
  assert.deepEqual([fresh.followUp.checked, fresh.template.value.startsWith('Hi {{owner}}, ')], [true, true]);
});

test('bridge offline banner shows start steps and a README link', () => {
  const root = new Node('div');
  renderBanner(root, [{ id: 'bridge', title: 'Bridge offline', message: 'm', steps: [{ text: 'Run', code: 'node bridge/server.mjs' }], repo: true, retry: 'Check again' }], handlers);
  assert.match(root.textContent, /node bridge\/server\.mjs/);
  assert.equal(root.find((n) => n.tag === 'a')[0].attrs.href, REPO_URL);
  assert.doesNotMatch(root.textContent, /README/);
  renderBanner(root, [], handlers);
  assert.equal(root.hidden, true);
});

test('h never uses markup parsing: no innerHTML is touched', () => {
  const el = h('p', { text: '<img src=x onerror=alert(1)>' });
  assert.equal(el.textContent, '<img src=x onerror=alert(1)>');
  assert.equal(el.innerHTML, undefined);
});

const detailOf = (session, ui = {}) => {
  const root = new Node('section');
  const refs = renderDetail(root, { mr, session, profiles, profile: 'frontend', ui }, handlers);
  return { root, refs };
};

test('each finding shows labeled issue, recommendation and evidence, and the header has one link to the merge request', () => {
  const { root } = detailOf(draftSession());
  for (const part of ['Issue: Glob matches tooling', 'Recommendation: Exclude tools', 'Evidence:']) assert.ok(root.textContent.includes(part), part);
  const links = root.find((n) => n.tag === 'a' && n.attrs.href === mr.url);
  assert.deepEqual(links.map((n) => [n.textContent, n.attrs.target, n.attrs.rel]), [[mr.title, '_blank', 'noopener noreferrer']]);
  const unsafe = new Node('section');
  renderDetail(unsafe, { mr: { ...mr, url: 'javascript:alert(1)' }, session: draftSession(), profiles, profile: 'frontend', ui: {} }, handlers);
  assert.equal(unsafe.find((n) => n.tag === 'a').length, 0);
  assert.doesNotMatch(root.textContent, /Possible duplicate/);
});

test('issue, recommendation and evidence sit in a Details disclosure per finding, closed by default', () => {
  const { root } = detailOf(draftSession());
  assert.deepEqual(root.find((n) => n.tag === 'details' && n.className === 'more').map((n) => [Boolean(n.open), n.children[0].textContent]), [[false, 'Details'], [false, 'Details']]);
  assert.equal(root.find((n) => n.tag === 'div' && n.className === 'evidence').length, 2);
  assert.equal(root.find((n) => n.tag === 'details').filter((n) => n.className === 'suggestions').length, 1);
  assert.equal(root.find((n) => n.tag === 'details' && n.className === 'suggestions')[0].open, undefined);
  for (const part of ['Evidence:', 'ev1', 'ev2']) assert.ok(root.textContent.includes(part), part);
});

test('checkbox and textarea are named by severity and issue, not by "MR comment"', () => {
  const { root } = detailOf(draftSession());
  const labels = root.find((n) => n.attrs['aria-label']).map((n) => n.attrs['aria-label']);
  assert.ok(labels.includes('Include Major: Glob matches tooling'));
  assert.ok(labels.includes('Comment for Suggestion: Name the constant'));
  assert.ok(!labels.some((l) => l.includes('on MR comment')));
});

test('a blank selected comment blocks Post, is marked and unblocks once fixed; the limit stays visible', () => {
  const s = draftSession();
  const { root, refs } = detailOf(s);
  assert.match(root.textContent, /15 of 4000 characters/);
  s.draft.findings[0].comment = '  ';
  updateCounts(refs, s);
  assert.equal(refs.post.disabled, true);
  assert.match(root.textContent, /cannot be empty/);
  assert.equal(root.find((n) => n.tag === 'textarea')[0].attrs['aria-invalid'], 'true');
  s.draft.findings[0].comment = 'ok';
  updateCounts(refs, s);
  assert.equal(refs.post.disabled, false);
});

test('a post failure shows a posting message with Retry post, keeps Post enabled and never offers Try again', () => {
  const s = draftSession();
  s.postError = { kind: 'post_error', step: 'post', message: 'Posting did not finish.', detail: 'boom' };
  const calls = [];
  const root = new Node('section');
  const refs = renderDetail(root, { mr, session: s, profiles, profile: 'frontend', ui: {} }, { ...handlers, onRetryPost: () => calls.push('retry') });
  assert.match(root.textContent, /Posting problem/);
  assert.doesNotMatch(root.textContent, /Review problem|Try again/);
  assert.equal(refs.post.disabled, false);
  root.find((n) => n.tag === 'button' && n.textContent === 'Retry post')[0].click();
  assert.deepEqual(calls, ['retry']);
  s.postError = { kind: 'head_changed', message: 'new commits' };
  const again = detailOf(s);
  assert.match(again.root.textContent, /Re-run review on the new commit/);
  assert.equal(again.refs.post.disabled, true);
});

test('the list shows Needs retry after a review error', () => {
  const root = new Node('ul');
  const s = newSession();
  s.error = { kind: 'review_error', message: 'x' };
  renderList(root, { mrs: [mr], visible: [mr], selectedId: null, checked: new Set(), sessions: new Map([[mr.id, s]]) }, handlers);
  assert.match(root.textContent, /Needs retry/);
});

test('the ask dialog names the action and the settings dialog offers extra skills and reset', () => {
  const dialog = new Node('dialog');
  renderAsk(dialog, { title: 'Run the review again?', text: 'Replaces the draft.', confirm: 'Run review again' }, handlers);
  for (const part of ['Run the review again?', 'Replaces the draft.', 'Cancel', 'Run review again']) assert.ok(dialog.textContent.includes(part), part);
  const settings = new Node('dialog');
  const refs = renderSettings(settings, { status: null, offline: false, config: { extraSkills: ['b'] }, profiles, ranges: [{ value: '3d', label: 'Last 3 days' }], reviewSkills: [{ name: 'a' }, { name: 'b' }], canReset: true }, handlers);
  assert.deepEqual(refs.extras.map((c) => [c.value, Boolean(c.checked)]), [['a', false], ['b', true]]);
  assert.ok(settings.textContent.includes('Reset my preferences'));
});

test('Run review is disabled with the reason shown when no review skill applies to the change', () => {
  const s = newSession();
  s.planned = { selected: [], skipped: [{ skill: 'all review skills', reason: 'no source files changed' }] };
  const root = new Node('div');
  const refs = renderDetail(root, { mr, session: s, profiles, profile: 'frontend', ui: {} }, handlers);
  assert.equal(refs.run.attrs.disabled ?? refs.run.disabled, true);
  assert.match(root.textContent, /no source files changed/);
});

test('the reason Run review is disabled sits next to the button and is linked with aria-describedby', () => {
  const s = newSession();
  s.planned = { selected: [], skipped: [{ skill: 'all review skills', reason: 'no source files changed' }] };
  const root = new Node('div');
  const refs = renderDetail(root, { mr, session: s, profiles, profile: 'frontend', ui: {} }, handlers);
  const note = root.find((n) => n.attrs.id === 'run-reason')[0];
  assert.match(note.textContent, /Run review is unavailable: no source files changed/);
  assert.equal(refs.run.attrs['aria-describedby'], 'run-reason');
  const body = root.find((n) => n.className === 'detail-body')[0];
  const idx = body.children.indexOf(note);
  assert.ok(idx > 0 && body.children[idx - 1].className === 'controls');
});

test('the review panel says which Claude account will see the code, or warns that it is signed out', () => {
  const root = new Node('div');
  renderDetail(root, { mr, session: newSession(), profiles, profile: 'frontend', ui: {}, account: { loggedIn: true, orgName: 'Synthetic Org', authMethod: 'claude.ai' }, configDir: 'custom' }, handlers);
  assert.match(root.find((n) => n.attrs.id === 'claude-account')[0].textContent, /Reviewing as Synthetic Org \(claude\.ai\), custom Claude config folder/);
  renderDetail(root, { mr, session: newSession(), profiles, profile: 'frontend', ui: {}, account: { loggedIn: false } }, handlers);
  assert.match(root.find((n) => n.attrs.id === 'claude-account')[0].textContent, /not signed in/);
  assert.equal(root.find((n) => n.className === 'banner warn').length, 1);
  renderDetail(root, { mr, session: newSession(), profiles, profile: 'frontend', ui: {} }, handlers);
  assert.equal(root.find((n) => n.attrs.id === 'claude-account').length, 0);
});

test('settings list the Claude account and config folder', () => {
  const settings = new Node('dialog');
  renderSettings(settings, { status: { version: '1.1.0', glabAuthenticated: true, claudeAvailable: true, claudeAccount: { loggedIn: true, orgName: 'Synthetic Org', authMethod: 'claude.ai' }, configDir: 'default' }, offline: false, config: {}, profiles, ranges: [{ value: '3d', label: 'Last 3 days' }], reviewSkills: [], canReset: true }, handlers);
  assert.match(settings.find((n) => n.attrs.id === 'settings-account')[0].textContent, /Synthetic Org \(claude\.ai\), default Claude config folder/);
  assert.equal(settings.find((n) => n.attrs.id === 'prefs-msg')[0].attrs.role, 'status');
});

test('a humanized comment offers Restore original, which calls back with the finding id', () => {
  const s = draftSession();
  s.draft.findings[0].originalComment = 'Original wording';
  const picked = [];
  const root = new Node('section');
  renderDetail(root, { mr, session: s, profiles, profile: 'frontend', ui: {} }, { ...handlers, onRestore: (id) => picked.push(id) });
  const btn = root.find((n) => n.tag === 'button' && n.textContent === 'Restore original');
  assert.equal(btn.length, 1);
  btn[0].click();
  assert.deepEqual(picked, ['f1']);
  s.draft.findings[0].comment = 'Original wording';
  const again = new Node('section');
  renderDetail(again, { mr, session: s, profiles, profile: 'frontend', ui: {} }, handlers);
  assert.equal(again.find((n) => n.textContent === 'Restore original').length, 0);
});

test('Copy comments is off with nothing ticked, counts the ticked comments, and shows Copied until the selection changes', async () => {
  const root = new Node('section');
  const s = draftSession();
  s.selected.clear();
  let result = { ok: true, text: '1 comment copied as Markdown.' };
  const refs = renderDetail(root, { mr, session: s, profiles, profile: 'frontend', ui: {} }, { ...handlers, onCopy: async () => result });
  assert.equal(refs.copyMsg.attrs.role, 'status');
  assert.deepEqual([refs.copy.textContent, refs.copy.disabled], ['Copy comments (0)', true]);
  s.selected.add('f1');
  updateCounts(refs, s);
  assert.deepEqual([refs.copy.textContent, refs.copy.disabled], ['Copy comments (1)', false]);

  await refs.copy.handlers.click[0]();
  assert.deepEqual([refs.copy.textContent, refs.copy.className, refs.copyMsg.textContent], ['✓ Copied', 'btn is-done', '1 comment copied as Markdown.']);
  s.selected.add('f2');
  updateCounts(refs, s);
  assert.deepEqual([refs.copy.textContent, refs.copy.className, refs.copyMsg.textContent], ['Copy comments (2)', 'btn', '']);

  // A refused clipboard leaves the label alone and says what to do instead.
  result = { ok: false, text: 'Copy was blocked here. Select the comment text and copy it by hand.' };
  await refs.copy.handlers.click[0]();
  assert.deepEqual([refs.copy.textContent, refs.copyMsg.className, refs.copyMsg.textContent], ['Copy comments (2)', 'bar-msg small invalid', result.text]);
  s.selected.clear();
  updateCounts(refs, s);
  assert.deepEqual([refs.copy.disabled, refs.copyMsg.textContent], [true, '']);
});

test('Copied goes back to the count after a short delay', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const root = new Node('section');
  const refs = renderDetail(root, { mr, session: draftSession(), profiles, profile: 'frontend', ui: {} }, { ...handlers, onCopy: async () => ({ ok: true, text: 'done' }) });
  await refs.copy.handlers.click[0]();
  assert.equal(refs.copy.textContent, '✓ Copied');
  t.mock.timers.tick(1999);
  assert.equal(refs.copy.textContent, '✓ Copied');
  t.mock.timers.tick(1);
  assert.deepEqual([refs.copy.textContent, refs.copyMsg.textContent], ['Copy comments (1)', '']);
});

test('the action bar is pinned outside the scrolling draft and holds Select all, Copy and Post; Export Markdown is the only heading action', async () => {
  const root = new Node('section');
  const ran = [];
  const on = { ...handlers, onExport: async () => (ran.push('export'), 'Markdown file saved.') };
  const refs = renderDetail(root, { mr, session: draftSession(), profiles, profile: 'frontend', ui: {}, canSave: true }, on);
  assert.deepEqual(root.children.map((n) => n.className), ['detail-head', 'detail-body', 'footer-bar']);
  const bar = root.children[2];
  assert.deepEqual(bar.find((n) => n.tag === 'button').map((n) => n.attrs['data-focus']), ['copy', 'post']);
  assert.equal(bar.find((n) => n.attrs['data-focus'] === 'select-all').length, 1);
  assert.ok(bar.textContent.includes('1 of 2 comments selected'));
  const headButtons = () => root.find((n) => n.className === 'draft-head')[0].find((n) => n.tag === 'button');
  assert.deepEqual(headButtons().map((n) => n.textContent), ['Export Markdown']);
  assert.equal(refs.exportMsg.attrs.role, 'status');
  await headButtons()[0].handlers.click[0]();
  assert.deepEqual([ran, refs.exportMsg.textContent], [['export'], 'Markdown file saved.']);
  assert.equal(root.find((n) => n.tag === 'button' && /copy all/i.test(n.textContent)).length, 0);

  // No way to save a file in this view: the export is not offered.
  renderDetail(root, { mr, session: draftSession(), profiles, profile: 'frontend', ui: {} }, on);
  assert.deepEqual(headButtons(), []);

  const empty = draftSession();
  empty.draft = { ...empty.draft, findings: [] };
  renderDetail(root, { mr, session: empty, profiles, profile: 'frontend', ui: {}, canSave: true }, on);
  assert.deepEqual(headButtons().map((n) => n.disabled), [true]);
});

test('a card keeps the comment in view and its issue, recommendation and evidence closed until opened; a collapsed card previews the comment', () => {
  const root = new Node('section');
  const s = draftSession();
  s.draft = { ...s.draft, findings: [{ ...findings[0], severity: 'Critical', comment: 'Line one.\n\nLine two.' }] };
  const ui = {};
  const draw = () => renderDetail(root, { mr, session: s, profiles, profile: 'frontend', ui }, handlers);
  draw();
  const card = () => root.find((n) => n.className === 'finding')[0];
  const more = () => card().find((n) => n.tag === 'details' && n.className === 'more')[0];
  assert.deepEqual([card().attrs['data-sev'], card().attrs['data-on'], Boolean(more().open)], ['critical', 'true', false]);
  assert.ok(more().textContent.includes('Issue: Glob matches tooling'));
  more().open = true;
  more().handlers.toggle[0]({ target: more() });
  draw();
  assert.equal(more().open, true);
  const preview = () => card().find((n) => n.className === 'preview small muted')[0];
  assert.equal(preview().hidden, true);
  card().find((n) => n.attrs['data-focus'] === 'fold-f1')[0].click();
  assert.deepEqual([preview().hidden, preview().textContent], [false, 'Line one. Line two.']);
  s.selected.clear();
  updateCounts(draw(), s);
  assert.equal(card().attrs['data-on'], 'false');
});

test('the review body keeps its scroll position across a redraw and starts at the top for another merge request', () => {
  const root = new Node('section');
  const ui = {};
  const body = () => root.find((n) => n.className === 'detail-body')[0];
  renderDetail(root, { mr, session: draftSession(), profiles, profile: 'frontend', ui }, handlers);
  body().scrollTop = 240;
  renderDetail(root, { mr, session: draftSession(), profiles, profile: 'frontend', ui }, handlers);
  assert.equal(body().scrollTop, 240);
  renderDetail(root, { mr: { ...mr, id: 'other!1' }, session: draftSession(), profiles, profile: 'frontend', ui }, handlers);
  assert.equal(body().scrollTop, undefined);
});

test('failed comments show readable text, not the raw code', () => {
  const s = draftSession();
  s.results.set('f1', { findingId: 'f1', status: 'failed', error: 'head_changed' });
  const { root } = detailOf(s);
  assert.match(root.textContent, /Failed: the merge request has new commits/);
  assert.doesNotMatch(root.textContent, /Failed: head_changed/);
});

test('focus returns to the same control, or to the progress region, after a re-render but is never stolen', () => {
  const calls = [];
  const mk = (attrs, connected) => ({ attrs, isConnected: connected, getAttribute: (k) => attrs[k] ?? null, focus() { calls.push(attrs['data-focus'] ?? attrs.name); } });
  const body = {};
  const panel = { contains: (el) => el.inside === true, querySelector: (sel) => (sel === '[data-focus-fallback]' ? mk({ name: 'progress' }, true) : null), focus() { calls.push('panel'); } };
  const prev = fakeDoc.activeElement;
  const prevQuery = fakeDoc.querySelector;
  fakeDoc.body = body;
  try {
    const run = { ...mk({ 'data-focus': 'run' }, false), inside: true };
    fakeDoc.activeElement = run;
    fakeDoc.querySelector = () => ({ disabled: false, focus: () => calls.push('run-again') });
    preserveFocus(panel, () => {});
    assert.deepEqual(calls.splice(0), ['run-again']);
    fakeDoc.querySelector = () => ({ disabled: true, focus: () => calls.push('disabled') });
    preserveFocus(panel, () => {});
    assert.deepEqual(calls.splice(0), ['progress']);
    fakeDoc.activeElement = { ...mk({}, false), inside: true };
    preserveFocus(panel, () => {});
    assert.deepEqual(calls.splice(0), ['progress']);
    fakeDoc.activeElement = body;
    preserveFocus(panel, () => {});
    fakeDoc.activeElement = { ...mk({}, false), inside: false };
    preserveFocus(panel, () => {});
    fakeDoc.activeElement = { ...mk({ 'data-focus': 'x' }, true), inside: true };
    preserveFocus(panel, () => {});
    assert.deepEqual(calls, []);
  } finally {
    fakeDoc.activeElement = prev;
    fakeDoc.querySelector = prevQuery;
    delete fakeDoc.body;
  }
});

test('stage labels cover every real bridge stage and fall back readably', () => {
  assert.equal(stageLabel('diff'), 'Reading the merge request…');
  assert.equal(stageLabel('review'), 'Running review skills…');
  assert.equal(stageLabel('validate'), 'Checking findings against the diff…');
  assert.equal(stageLabel('humanize'), 'Merging findings and writing comments…');
  assert.equal(stageLabel('starting'), 'Starting…');
  assert.equal(stageLabel(''), 'Running…');
  assert.equal(stageLabel('some_new-stage'), 'Some new stage…');
});

test('a finding that someone may have already commented on says so', () => {
  const s = draftSession();
  s.draft = { ...s.draft, findings: [{ ...findings[0], possiblyCommented: true }, findings[1]] };
  const { root } = detailOf(s);
  assert.equal((root.textContent.match(/Someone may already have commented on this/g) || []).length, 1);
});

test('the post outcome, a post error and a review error are focusable targets for focusOutcome', () => {
  const s = draftSession();
  s.outcome = { tone: 'ok', text: '1 posted, 0 skipped as duplicates, 0 failed.' };
  const marked = (root) => root.find((n) => n.attrs['data-outcome'] !== undefined);
  let root = detailOf(s).root;
  assert.equal(marked(root).length, 1);
  assert.equal(marked(root)[0].attrs.tabindex, '-1');
  assert.equal(marked(root)[0].attrs.role, 'status');
  s.postError = { kind: 'post_error', step: 'post', message: 'x', detail: '' };
  root = detailOf(s).root;
  assert.equal(marked(root)[0].attrs.role, 'alert');
  const failed = newSession();
  failed.error = { kind: 'review_error', message: 'bad', detail: '' };
  root = detailOf(failed).root;
  assert.equal(marked(root)[0].attrs.role, 'alert');
  assert.equal(marked(root)[0].attrs.tabindex, '-1');
});

test('focusOutcome moves focus to the result when focus was lost or inside the panel, never from elsewhere', () => {
  const calls = [];
  const target = { focus: () => calls.push('outcome') };
  const panel = { contains: (el) => el.inside === true, querySelector: (sel) => (sel === '[data-outcome]' ? target : null) };
  const body = {};
  const prev = fakeDoc.activeElement;
  fakeDoc.body = body;
  try {
    fakeDoc.activeElement = body;
    focusOutcome(panel);
    fakeDoc.activeElement = { inside: true };
    focusOutcome(panel);
    assert.deepEqual(calls.splice(0), ['outcome', 'outcome']);
    fakeDoc.activeElement = { inside: false };
    focusOutcome(panel);
    assert.deepEqual(calls, []);
    focusOutcome({ contains: () => false, querySelector: () => null });
  } finally {
    fakeDoc.activeElement = prev;
    delete fakeDoc.body;
  }
});

const coverageDraft = () => {
  const s = draftSession();
  s.planned = { selected: [{ skill: 'review-codes-a', reason: 'src/config.ts is a source file.' }], skipped: [{ skill: 'review-codes-z', reason: 'not installed' }] };
  s.draft.coverage = { skills: [
    { skill: 'review-codes-a', files: ['src/config.ts'], loaded: ['SKILL.md', 'rules/a.md'], missing: ['rules/gone.md'], findings: 2, error: '',
      checks: [{ file: 'src/config.ts', rule: 'Effect chains', outcome: 'FAIL', note: 'One Effect <b>feeds</b> another.' }, { file: 'src/config.ts', rule: 'Derived state', outcome: 'PASS', note: '' }, { file: 'src/config.ts', rule: '', outcome: 'NOT_VERIFIED', note: 'no outcome returned' }],
      excluded: [{ kind: 'validation', file: 'src/config.ts', line: 9, rule: 'Cleanup', reason: 'Evidence is not on an added line of the diff' }, { kind: 'rewrite', kept: true, file: 'src/config.ts', line: 28, rule: '', reason: 'Rewrite rejected, original text kept' }] },
    { skill: 'review-codes-b', files: ['src/config.ts'], loaded: ['SKILL.md'], missing: [], findings: 0, error: '', checks: [{ file: 'src/config.ts', rule: 'Folder layout', outcome: 'PASS', note: 'Flat.' }], excluded: [] },
    { skill: 'review-codes-c', files: ['src/config.ts'], loaded: [], missing: [], findings: 0, error: 'claude_failed', ms: 65_000, checks: [{ file: 'src/config.ts', rule: '', outcome: 'ERROR', note: 'claude_failed' }], excluded: [] },
  ] };
  return s;
};

test('review skills show a coverage row per skill, also for a skill with no findings or one that failed', () => {
  const root = new Node('div');
  renderDetail(root, { mr, session: coverageDraft(), profiles, profile: 'frontend', ui: {} }, handlers);
  const text = root.textContent;
  assert.match(text, /review-codes-a1 file · 3 checks: 1 passed, 1 failed, 1 unverified · 2 findings, 1 left out/);
  assert.match(text, /review-codes-b1 file · 1 check: 1 passed, 0 failed, 0 unverified · 0 findings, 0 left out/);
  assert.match(text, /review-codes-cError \(claude_failed\) · 1m 05s/);
  assert.doesNotMatch(text, /Incomplete review/);
  assert.match(text, /src\/config\.ts is a source file\./);
  assert.match(text, /Rules loaded: SKILL\.md, rules\/a\.md/);
  assert.match(text, /Rule files not loaded: rules\/gone\.md/);
  assert.match(text, /Failed Effect chains — One Effect <b>feeds<\/b> another\./, 'notes are text, never markup');
  assert.match(text, /Not verified — no outcome returned/);
  assert.match(text, /src\/config\.ts:9 Cleanup — Evidence is not on an added line of the diff/);
  assert.match(text, /review-codes-z — not installed/);
});

test('an incomplete review says so above the draft', () => {
  const s = coverageDraft();
  s.draft.incomplete = true;
  const root = new Node('div');
  renderDetail(root, { mr, session: s, profiles, profile: 'frontend', ui: {} }, handlers);
  assert.match(root.textContent, /Incomplete review: some skills did not finish/);
});

test('a coverage row stays open across a redraw', () => {
  const root = new Node('div');
  const ui = {};
  const s = coverageDraft();
  const rows = () => {
    renderDetail(root, { mr, session: s, profiles, profile: 'frontend', ui }, handlers);
    return root.find((n) => n.className === 'coverage');
  };
  const [first] = rows();
  assert.ok(!first.open);
  first.open = true;
  first.handlers.toggle.forEach((fn) => fn({ target: first }));
  assert.deepEqual(rows().map((r) => Boolean(r.open)), [true, false, false]);
});

test('a draft without coverage keeps the plain skill list', () => {
  const s = draftSession();
  s.planned = { selected: [{ skill: 'review-codes-a', reason: 'src/config.ts is a source file.' }], skipped: [] };
  const root = new Node('div');
  renderDetail(root, { mr, session: s, profiles, profile: 'frontend', ui: {} }, handlers);
  assert.match(root.textContent, /review-codes-a — src\/config\.ts is a source file\./);
  assert.doesNotMatch(root.textContent, /Rules loaded/);
});
