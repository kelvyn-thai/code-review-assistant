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
Object.assign(globalThis, { document, window: globalThis, location: { hash: '#follow-up-failure', search: '' } });
const until = async (fn, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await new Promise((r) => setTimeout(r, 20)); }
  assert.fail(`timed out waiting for: ${fn}`);
};
const el = (id) => document.getElementById(id);
const button = (root, text) => root.find((n) => n.tag === 'button' && n.textContent === text)[0];

const slackCalls = (tool) => globalThis.__calls.filter((c) => c === `Slack/${tool}`).length;
const bridgeCalls = (tool) => globalThis.__calls.filter((c) => c === `host:cra-bridge/${tool}`).length;

test('a failed Slack follow-up leaves the review recorded, and the retry sends it once without posting to GitLab again', async () => {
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
  assert.ok(el('confirm-dialog').textContent.includes('1 reply in the Slack thread that mentions Dana Reyes:'));
  button(el('confirm-dialog'), 'Post 2 comments').fire('click');
  await until(() => el('detail').textContent.includes('Slack follow-up not sent.'));
  assert.match(el('detail').textContent, /2 posted, 0 skipped as duplicates, 0 failed\./);
  assert.match(el('detail').textContent, /Reviewed at this commit\. Slack follow-up: not sent\./);
  assert.match(el('detail').textContent, /review comments are not posted again\. Slack did not accept the message/);
  assert.equal(el('detail').textContent.includes('Posting problem'), false);
  assert.deepEqual([bridgeCalls('post_draft'), slackCalls('slack_send_message'), bridgeCalls('mark_notified'), globalThis.__slackSent.length], [1, 1, 0, 0]);

  // Retry: Slack only. Two fast clicks still send one reply.
  const retry = button(el('detail'), 'Send Slack follow-up');
  retry.fire('click');
  retry.fire('click');
  await until(() => el('detail').textContent.includes('Follow-up sent to the Slack thread.'));
  assert.deepEqual([bridgeCalls('post_draft'), slackCalls('slack_send_message'), bridgeCalls('mark_notified'), globalThis.__slackSent.length], [1, 2, 1, 1]);
  assert.match(globalThis.__slackSent[0].message, /^Hi <@U0DANA00001>, /);
  assert.match(el('detail').textContent, /Slack follow-up: sent\./);
  assert.equal(button(el('detail'), 'Send Slack follow-up'), undefined);

  // Posting the last comment on the same commit does not notify again.
  const last = el('detail').find((n) => n.tag === 'input' && /^Include Suggestion/.test(n.attrs['aria-label'] ?? ''))[0];
  last.checked = true;
  last.fire('change');
  button(el('detail'), 'Post 1 comment').fire('click');
  assert.equal(/Slack/.test(el('confirm-dialog').textContent), false);
  button(el('confirm-dialog'), 'Post 1 comment').fire('click');
  await until(() => bridgeCalls('post_draft') === 2 && el('detail').textContent.includes('1 posted'));
  assert.deepEqual([slackCalls('slack_send_message'), bridgeCalls('mark_notified')], [2, 1]);
});
