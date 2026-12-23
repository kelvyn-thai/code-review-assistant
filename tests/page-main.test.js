import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const EVIDENCE = JSON.parse(readFileSync(new URL('../release/manual-capability-evidence.json', import.meta.url), 'utf8'));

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
const until = async (fn, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await new Promise((r) => setTimeout(r, 20)); }
  assert.fail(`timed out waiting for: ${fn}`);
};
const el = (id) => document.getElementById(id);
const button = (root, text) => root.find((n) => n.tag === 'button' && n.textContent === text)[0];

test('the built page wiring runs find -> select -> review -> post against the demo runtime', async () => {
  new Function('window', 'location', 'URLSearchParams', readFileSync(new URL('../demo/stub.js', import.meta.url), 'utf8'))(globalThis, globalThis.location, URLSearchParams);
  await import('../src/app/main.js');
  await until(() => el('channel').children.length > 1);

  el('channel-typed').value = 'team-reviews';
  el('range').value = '3d';
  el('find-form').fire('submit');
  await until(() => el('mr-list').find((n) => n.className === 'row' || n.className === 'row is-selected').length === 3);
  assert.match(el('manual-msg').textContent, /3 new merge requests added/);

  el('manual').value = 'https://gitlab.example.com/acme/dashboard/-/blob/main/a.ts and https://example.com/x';
  el('manual-form').fire('submit');
  await until(() => el('manual-msg').textContent.includes('ignored'));
  assert.equal(el('manual-msg').textContent, 'No merge request links found. 2 links ignored (not merge requests).');
  el('manual').value = 'https://gitlab.example.com/acme/dashboard/-/merge_requests/1537 https://gitlab.example.com/acme/dashboard/-/blob/main/a.ts';
  el('manual-form').fire('submit');
  await until(() => el('manual-msg').textContent.includes('already in the list'));
  assert.match(el('manual-msg').textContent, /1 already in the list\. 1 link ignored \(not merge requests\)\.$/);

  el('mr-list').find((n) => n.tag === 'button' && n.className === 'row-main')[0].fire('click');
  await until(() => el('detail').textContent.includes('Review skills (2)'));
  assert.equal(el('manual-msg').textContent, '');

  button(el('detail'), 'Run review').fire('click');
  await until(() => el('detail').textContent.includes('Review draft'), 20000);
  const tick = (root, pred, on = true) => { const box = root.find((n) => n.tag === 'input' && pred(n))[0]; box.checked = on; box.fire('change'); };
  const all = (n) => n.attrs['data-focus'] === 'select-all';
  assert.match(el('detail').textContent, /0 of 3 comments selected/);
  assert.equal(button(el('detail'), 'Post 0 comments').disabled, true);

  // Export: every finding with nothing ticked, from the draft alone, and nothing else happens.
  const copied = [];
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async (t) => { copied.push(t); } } }, configurable: true });
  const callsBefore = globalThis.__calls.length;
  const chipBefore = el('mr-list').find((n) => n.className.startsWith('chip review-'))[0].textContent;
  assert.equal(el('detail').find((n) => n.tag === 'button' && /copy all/i.test(n.textContent)).length, 0);
  assert.equal(button(el('detail'), 'Copy comments (0)').disabled, true);
  button(el('detail'), 'Export Markdown').fire('click');
  await until(() => globalThis.__saved.length === 1);
  await until(() => el('detail').textContent.includes('Markdown file saved.'));
  assert.equal(globalThis.__saved[0].filename, 'review-acme-dashboard-1537.md');
  copied.push(globalThis.__saved[0].data);
  for (const part of ['# Code review findings: Exclude tooling from test discovery', 'gitlab.example.com/acme/dashboard!1537', '`a1b2c3d`', '## 1. Major: `src/config.ts:28`', '## 2. Minor: `src/hooks/useItems.ts:42`', '## 3. Suggestion: no specific file', '> Consider one shared `PAGE_LIMIT` constant.']) assert.ok(copied[0].includes(part), part);
  assert.equal(globalThis.__calls.length, callsBefore);
  assert.equal(el('mr-list').find((n) => n.className.startsWith('chip review-'))[0].textContent, chipBefore);
  assert.match(el('detail').textContent, /0 of 3 comments selected/);
  tick(el('detail'), all);
  assert.match(el('detail').textContent, /3 of 3 comments selected/);
  assert.equal(el('detail').find((n) => n.className === 'suggestions')[0].open, true);
  assert.equal(el('detail').find((n) => n.tag === 'input' && n.attrs['aria-label']?.startsWith('Include ')).every((b) => b.checked), true);
  tick(el('detail'), all, false);
  assert.match(el('detail').textContent, /0 of 3 comments selected/);
  for (const sev of ['Major', 'Minor']) tick(el('detail'), (n) => n.attrs['aria-label']?.startsWith(`Include ${sev}`));
  assert.match(el('detail').textContent, /2 of 3 comments selected/);
  assert.equal(el('detail').find((n) => all(n))[0].indeterminate, true);

  // Copy: only the two ticked comments, as Markdown, then the label says so until the selection changes.
  const copyBtn = () => el('detail').find((n) => n.attrs['data-focus'] === 'copy')[0];
  assert.deepEqual([copyBtn().textContent, copyBtn().disabled], ['Copy comments (2)', false]);
  copyBtn().fire('click');
  await until(() => copyBtn().textContent === '✓ Copied');
  assert.equal(copied[1], '## Review comments: Exclude tooling from test discovery\n\n' + el('detail').find((n) => n.tag === 'textarea' && n.attrs['data-focus']?.startsWith('comment-')).slice(0, 2).map((a, i) => `### ${['Major', 'Minor'][i]} · \`${['src/config.ts:28', 'src/hooks/useItems.ts:42'][i]}\`\n\n${a.value}`).join('\n\n'));
  assert.match(el('detail').textContent, /2 comments copied as Markdown\./);
  navigator.clipboard.writeText = async () => { throw new Error('denied'); };
  copyBtn().fire('click');
  await until(() => el('detail').textContent.includes('Copy was blocked here.'));
  assert.equal(copyBtn().textContent, 'Copy comments (2)');

  button(el('detail'), 'Post 2 comments').fire('click');
  assert.equal(el('confirm-dialog').open, true);
  assert.ok(el('confirm-dialog').textContent.includes("Then, if every comment is posted, 1 reply in the Slack thread that mentions Dana Reyes:Hi @Dana Reyes, I've left some friendly feedback on your MR."));
  button(el('confirm-dialog'), 'Post 2 comments').fire('click');
  await until(() => el('detail').textContent.includes('2 posted'));
  await until(() => el('detail').textContent.includes('Follow-up sent to the Slack thread.'));
  assert.match(el('detail').textContent, /Reviewed at this commit\. Slack follow-up: sent\./);
  // The reply went to the thread the link was found in, mentions the Slack sender (GitLab author dreyes97 has another name), and GitLab got no general note.
  assert.equal(globalThis.__slackSent.length, 1);
  assert.match(globalThis.__slackSent[0].thread_ts, /^\d+\.000100$/);
  assert.deepEqual([globalThis.__slackSent[0].channel_id, globalThis.__slackSent[0].message], ['C0123456789', "Hi <@U0DANA00001>, I've left some friendly feedback on your MR. Kindly review it when you have a chance. Thank you!"]);
  assert.equal(globalThis.__calls.includes('Slack/slack_search_users'), false);
  assert.match(el('detail').textContent, /✓ Posted/);
  assert.ok(globalThis.__calls.includes('host:cra-bridge/post_draft'));
  assert.equal(el('banner').textContent.includes('Slack unavailable'), false);

  // Review checked: a second click while the batch runs must not start a second review.
  const calls = (name) => globalThis.__calls.filter((c) => c === `host:cra-bridge/${name}`).length;
  const before = calls('review_start');
  const box = el('mr-list').find((n) => n.tag === 'input' && n.className === 'row-check')[1];
  box.checked = true;
  box.fire('change');
  assert.equal(el('review-checked').textContent, 'Review checked (1)');
  el('review-checked').fire('click');
  el('review-checked').fire('click');
  assert.equal(el('review-checked').disabled, true);
  await until(() => el('review-checked').disabled === false && el('detail').textContent.includes('Review draft'), 40000);
  assert.equal(calls('review_start') - before, 1);
  assert.equal(el('queue-msg').textContent, '');

  // Settings: open, save a host the bridge normalizes, and see the bridge's value in the field.
  el('settings-btn').fire('click');
  await until(() => el('settings-dialog').textContent.includes('Synthetic Org'));
  assert.match(el('settings-dialog').textContent, /Reviewing as Synthetic Org \(claude\.ai\)/);
  const host = el('settings-dialog').find((n) => n.attrs.id === 'set-host')[0];
  host.value = ' GitLab.Example.com/';
  el('settings-dialog').find((n) => n.tag === 'form')[0].fire('submit');
  await until(() => el('settings-msg').textContent.includes('Saved'));
  assert.equal(host.value, 'gitlab.example.com');

  // A different host invalidates every merge request, plan and draft that came from the old one.
  host.value = 'other.example.com';
  el('settings-dialog').find((n) => n.tag === 'form')[0].fire('submit');
  await until(() => el('settings-msg').textContent.includes('cleared'));
  assert.equal(host.value, 'other.example.com');
  assert.match(el('settings-msg').textContent, /The GitLab host changed, so the merge request list, drafts and plans were cleared/);
  assert.equal(el('mr-list').find((n) => n.className.startsWith('row')).length, 0);
  assert.match(el('detail').textContent, /Select a merge request/);
  assert.equal(el('review-checked').hidden, true);

  const uses = EVIDENCE['connector-passthrough'].uses.map((u) => u.replace(/^mcp:/, ''));
  for (const use of uses) assert.ok(globalThis.__calls.includes(use), `not exercised by this test: ${use}`);
});
