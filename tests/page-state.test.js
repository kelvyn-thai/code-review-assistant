import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../src/app/state.js';

const finding = (id, severity, extra = {}) => ({ id, severity, file: 'a.ts', line: 3, inline: true, included: true, comment: `c-${id}`, ...extra });
const sessionWith = (findings, selected) => {
  const s = S.newSession();
  s.draft = { draftId: 'd', headSha: 'h', findings };
  s.selected = new Set(selected ?? findings.filter((f) => f.severity !== 'Suggestion').map((f) => f.id));
  s.phase = 'draft';
  return s;
};

test('review status badge follows the session phase', () => {
  assert.equal(S.statusOf(undefined), 'not_reviewed');
  assert.equal(S.statusOf({ phase: 'running' }), 'reviewing');
  assert.equal(S.statusOf({ phase: 'draft' }), 'draft_ready');
  assert.equal(S.statusOf({ phase: 'posted' }), 'posted');
  assert.equal(S.statusOf({ phase: 'partial' }), 'partial');
  assert.deepEqual(Object.values(S.REVIEW_STATUS).map((s) => s.label), ['Not reviewed', 'Reviewing', 'Draft ready', 'Posted', 'Partial', 'Needs retry']);
  assert.equal(S.statusOf({ phase: 'idle', error: { kind: 'review_error' } }), 'error');
});

test('assignee filter is client side and lists assignees found in the MRs', () => {
  const mrs = [{ id: 1, assignees: ['Sam', 'Lee'] }, { id: 2, assignees: ['Lee'] }, { id: 3, assignees: [] }];
  assert.deepEqual(S.assigneesOf(mrs), ['Lee', 'Sam']);
  assert.deepEqual(S.filterByAssignee(mrs, 'Sam').map((m) => m.id), [1]);
  assert.equal(S.filterByAssignee(mrs, 'all').length, 3);
  assert.deepEqual(S.filterByAssignee(mrs, S.UNASSIGNED).map((m) => m.id), [3]);
});

test('mergeMrs updates a known MR instead of duplicating it', () => {
  assert.deepEqual(S.mergeMrs([{ id: 'a', t: 1 }], [{ id: 'a', t: 2 }, { id: 'b', t: 3 }]), [{ id: 'a', t: 2 }, { id: 'b', t: 3 }]);
});

test('suggestions are grouped apart, and select all ticks every unposted comment while posted ones keep their tick', () => {
  const fs = [finding('1', 'Major'), finding('2', 'Suggestion'), finding('3', 'Minor')];
  const s = sessionWith(fs, ['1']);
  s.results.set('1', { findingId: '1', status: 'posted' });
  assert.deepEqual(S.openFindings(s).map((f) => f.id), ['2', '3']);
  assert.deepEqual([...S.selectAll(s, true)], ['1', '2', '3']);
  s.selected = S.selectAll(s, true);
  assert.deepEqual(S.postableIds(s), ['2', '3']);
  assert.deepEqual([...S.selectAll(s, false)], ['1']);
  assert.deepEqual(S.groupFindings(fs).suggestions.map((f) => f.id), ['2']);
});

test('post summary splits inline from MR-level and ignores already posted findings', () => {
  const s = sessionWith([finding('1', 'Major'), finding('2', 'Minor', { inline: false }), finding('3', 'Minor')]);
  assert.deepEqual(S.postSummary(s), { count: 3, inline: 2, mrLevel: 1 });
  s.results.set('3', { findingId: '3', status: 'posted' });
  assert.deepEqual(S.postableIds(s), ['1', '2']);
});

test('partial failure marks the MR Partial and keeps the failed finding postable', () => {
  const s = sessionWith([finding('1', 'Major'), finding('2', 'Minor')]);
  const phase = S.applyPostResults(s, [{ findingId: '1', status: 'posted' }, { findingId: '2', status: 'failed', error: 'bad position' }]);
  assert.equal(phase, 'partial');
  assert.deepEqual(S.postableIds(s), ['2']);
  assert.equal(S.applyPostResults(s, [{ findingId: '2', status: 'skipped_duplicate' }]), 'posted');
  assert.deepEqual(S.postableIds(s), []);
});

test('save_draft edits carry the edited comment and the inclusion flag', () => {
  const s = sessionWith([finding('1', 'Major'), finding('2', 'Suggestion')]);
  s.draft.findings[0].comment = 'edited';
  assert.deepEqual(S.editsFor(s), [{ findingId: '1', comment: 'edited', included: true }, { findingId: '2', comment: 'c-2', included: false }]);
});

test('errors map to distinct kinds with plain messages', () => {
  assert.equal(S.describeError({ code: 'server_not_connected' }).kind, 'bridge_offline');
  assert.equal(S.describeError({ code: 'head_changed' }).kind, 'head_changed');
  assert.equal(S.describeError({ code: 'busy' }).kind, 'busy');
  const other = S.describeError({ code: 'claude_failed', message: 'boom' });
  assert.deepEqual([other.kind, other.message], ['review_error', 'boom']);
});

test('drop note names dropped and duplicate counts, and is empty when nothing was dropped', () => {
  assert.equal(S.dropNote({ dropped: [{ reason: 'unrelated to the diff', count: 2 }], duplicatesSkipped: 1 }), 'Left out: 2 unrelated to the diff, 1 already commented.');
  assert.equal(S.dropNote({ dropped: [], duplicatesSkipped: 0 }), '');
});

test('file label is file:line for inline findings and MR comment otherwise', () => {
  assert.equal(S.fileLabel({ inline: true, file: 'src/a.ts', line: 4 }), 'src/a.ts:4');
  assert.equal(S.fileLabel({ inline: false, file: 'src/a.ts', line: 4 }), 'MR comment');
});

test('preferences keep only short plain fields and drop anything unknown', () => {
  assert.deepEqual(S.normalizePrefs({ channel: 'x', range: '7d', assignee: 'Sam', mrText: 'review text', token: 't' }), { channel: 'x', range: '7d', assignee: 'Sam' });
  assert.deepEqual(S.normalizePrefs(null), { channel: '', range: '', assignee: 'all' });
  assert.equal(S.normalizePrefs({ range: 'bogus' }).range, '');
});

test('links are only followed when https', () => {
  assert.equal(S.isSafeLink('https://gitlab.example.com/a'), true);
  assert.equal(S.isSafeLink('javascript:alert(1)'), false);
});

test('excluded skills parse from a comma list', () => {
  assert.deepEqual(S.parseExcluded(' a, b ,,a\nc'), ['a', 'b', 'c']);
});

test('comments are validated before posting: blank, whitespace-only and over 4000 characters block, edits are trimmed', () => {
  const s = sessionWith([finding('1', 'Major'), finding('2', 'Minor'), finding('3', 'Minor')]);
  assert.deepEqual(S.commentProblems(s), []);
  s.draft.findings[0].comment = '   \n ';
  s.draft.findings[1].comment = 'x'.repeat(S.COMMENT_MAX + 1);
  assert.deepEqual(S.commentProblems(s), ['1', '2']);
  s.selected.delete('1');
  assert.deepEqual(S.commentProblems(s), ['2']);
  s.draft.findings[1].comment = `  ${'x'.repeat(S.COMMENT_MAX)}  `;
  assert.deepEqual(S.commentProblems(s), []);
  assert.equal(S.editsFor(s)[1].comment.length, S.COMMENT_MAX);
});

test('post and save failures keep the draft and are not review errors; head change and offline keep their kind', () => {
  const save = S.describePostError({ code: 'glab_failed', message: 'boom' }, 'save');
  assert.equal(save.kind, 'post_error');
  assert.match(save.message, /Nothing was posted/);
  assert.equal(save.detail, 'boom');
  assert.match(S.describePostError({ code: 'internal' }, 'post').message, /may or may not/);
  for (const code of ['glab_failed', 'scan_incomplete', 'busy', 'confirm_required', 'unknown_draft', 'state_corrupt']) {
    const e = S.describePostError({ code }, 'post');
    assert.match(e.message, /Nothing was posted/, code);
    assert.doesNotMatch(e.message, /may or may not/, code);
  }
  assert.equal(S.describePostError({ code: 'head_changed' }, 'post').kind, 'head_changed');
  assert.equal(S.describePostError({ code: 'server_not_connected' }, 'post').kind, 'bridge_offline');
});

test('settings save reports what the bridge returned and warns when it differs', () => {
  const sent = { gitlabHost: 'GitLab.Example.com', defaultProfile: 'frontend', defaultRange: '3d', excludedSkills: [], extraSkills: [] };
  assert.equal(S.describeSave(sent, { ...sent }).ok, true);
  assert.match(S.describeSave(sent, { ...sent }).text, /GitLab host is GitLab\.Example\.com/);
  const diff = S.describeSave(sent, { ...sent, gitlabHost: 'gitlab.example.com' });
  assert.equal(diff.ok, false);
  assert.match(diff.text, /GitLab host is "gitlab\.example\.com" \(you typed "GitLab\.Example\.com"\)/);
  assert.match(S.describeError({ code: 'host_not_signed_in' }).message, /not signed in to that GitLab host/);
});

test('finding names carry severity and the issue, and the MR label is host/path!iid', () => {
  assert.equal(S.findingName({ severity: 'Major', issue: 'Effect  derives state.' }), 'Major: Effect derives state.');
  assert.ok(S.findingName({ severity: 'Minor', issue: 'y'.repeat(100) }).length <= 70);
  assert.equal(S.mrLabel({ url: 'https://gitlab.example.com/acme/dashboard/-/merge_requests/7', projectPath: 'acme/dashboard', iid: 7 }), 'gitlab.example.com/acme/dashboard!7');
});

test('unposted work is detected from unposted comments and edits, ticked or not, and a finished review has none', () => {
  const s = sessionWith([finding('1', 'Major')], []);
  s.baseline = new Map([['1', 'c-1']]);
  assert.equal(S.hasUnpostedWork(s), true);
  s.results.set('1', { findingId: '1', status: 'posted' });
  assert.equal(S.hasUnpostedWork(s), false);
  s.draft.findings[0].comment = 'edited';
  assert.equal(S.hasUnpostedWork(s), true);
  assert.equal(S.hasUnpostedWork(S.newSession()), false);
});

test('after a post only posted findings are locked: a never-posted suggestion stays postable', () => {
  const s = sessionWith([finding('1', 'Major'), finding('2', 'Suggestion')]);
  S.applyPostResults(s, [{ findingId: '1', status: 'posted' }]);
  assert.equal(s.phase, 'posted');
  s.selected.add('2');
  assert.deepEqual(S.postableIds(s), ['2']);
});

test('per-comment failure codes read as plain text and unknown ones are kept', () => {
  assert.equal(S.failureText('head_changed'), 'the merge request has new commits');
  assert.equal(S.failureText('post_failed'), 'GitLab did not accept it');
  assert.equal(S.failureText('weird'), 'weird');
  assert.equal(S.failureText(undefined), 'unknown reason');
});

test('the Claude account line names the org and sign-in, or warns when signed out', () => {
  assert.equal(S.accountLine(null), null);
  assert.deepEqual(S.accountLine({ loggedIn: true, orgName: 'Synthetic Org', authMethod: 'claude.ai' }, 'default'), { ok: true, text: 'Reviewing as Synthetic Org (claude.ai), default Claude config folder.' });
  assert.match(S.accountLine({ loggedIn: true, orgName: '', authMethod: '' }, 'custom').text, /your Claude account \(unknown sign-in\), custom Claude config folder/);
  const out = S.accountLine({ loggedIn: false }, 'default');
  assert.equal(out.ok, false);
  assert.match(out.text, /not signed in/);
});

test('new bridge error codes have readable copy', () => {
  assert.match(S.describeError({ code: 'claude_not_signed_in' }).message, /not signed in/);
  assert.match(S.describeError({ code: 'state_corrupt' }).message, /moved aside/);
});

test('copied comments cannot run GitLab quick actions when pasted', () => {
  const s = sessionWith([finding('1', 'Major', { comment: 'Looks wrong.\n/approve\n  /merge @alice' })]);
  const text = S.commentsMarkdown({ title: 'Fix @all bug' }, s);
  assert.doesNotMatch(text, /@all/);
  assert.doesNotMatch(text, /^\s*\//m);
  assert.doesNotMatch(text, /@alice/);
  assert.match(text, /&#47;approve/);
});

test('a truncated duplicate scan has its own copy and counts as nothing posted', () => {
  assert.match(S.describeError({ code: 'scan_incomplete' }).message, /post them manually/);
  assert.match(S.describePostError({ code: 'scan_incomplete' }, 'post').message, /Nothing was posted/);
});

test('ignored links are reported in singular and plural, and not at all when zero', () => {
  assert.equal(S.ignoredLinksNote(0), '');
  assert.equal(S.ignoredLinksNote(1), ' 1 link ignored (not merge requests).');
  assert.equal(S.ignoredLinksNote(3), ' 3 links ignored (not merge requests).');
});

test('dead helpers are gone', () => {
  assert.equal('sameHead' in S, false);
  assert.equal('splitUrls' in S, false);
});

test('the default filter hides what is reviewed at its current commit, and keeps the open row in place', () => {
  const mrs = [{ id: 'new' }, { id: 'upd', review: { status: 'updated' } }, { id: 'done', review: { status: 'reviewed', notify: 'sent' } }, { id: 'odd', review: { status: 'constructor' } }];
  const ids = (mode, keep) => S.filterByHistory(mrs, mode, keep).map((m) => m.id);
  assert.deepEqual(ids('pending'), ['new', 'upd', 'odd']);
  assert.deepEqual(ids('reviewed'), ['done']);
  assert.deepEqual(ids('all'), ['new', 'upd', 'done', 'odd']);
  assert.deepEqual(ids('pending', 'done'), ['new', 'upd', 'done', 'odd']);
  assert.deepEqual(S.HISTORY_FILTERS, ['pending', 'reviewed', 'all']);
  assert.deepEqual(['new', 'upd', 'done', 'odd'].map((id) => S.historyOf(mrs.find((m) => m.id === id))), ['new', 'updated', 'reviewed', 'new']);
});

test('the thread stored with the review wins over one found later, and a malformed one is no thread', () => {
  const now = { channelId: 'C0123456789', threadTs: '2.2' };
  const stored = { channelId: 'C0123456780', threadTs: '1.1' };
  assert.deepEqual(S.threadOf({ slack: { ...now, poster: {} }, review: { slack: stored } }), stored);
  assert.deepEqual(S.threadOf({ slack: { ...now, poster: {} }, review: { status: 'new' } }), now);
  assert.equal(S.threadOf({ slack: { channelId: 'x', threadTs: 'y' } }), null);
});

test('the mention is the Slack sender of the message, whatever the GitLab author is called', () => {
  const slack = { channelId: 'C0123456789', threadTs: '1700000100.000100', poster: { id: 'U0LONG00001', name: 'long.tt', email: '' } };
  const mr = { id: 'acme/web!7', author: 'longtt97', authorName: 'Long T', assignees: ['longtt97'], slack };
  assert.equal(S.senderOf(mr), 'U0LONG00001');
  assert.equal(S.ownerName(mr), 'long.tt');
  assert.equal(S.followUpText({ followUpEnabled: true, followUpTemplate: 'Hi {{owner}}' }, mr), 'Hi @long.tt');
  assert.deepEqual(S.filterByAssignee([mr], 'longtt97'), [mr]);
  // The same thread stored with the review is still that sender's thread.
  assert.equal(S.senderOf({ ...mr, review: { slack: { channelId: slack.channelId, threadTs: slack.threadTs } } }), 'U0LONG00001');

  // Nobody is mentioned when the sender is not known for the thread replied to.
  assert.equal(S.senderOf({ ...mr, slack: { ...slack, poster: { id: 'long.tt', name: 'long.tt' } } }), null);
  assert.equal(S.senderOf({ ...mr, slack: { ...slack, poster: undefined } }), null);
  assert.equal(S.senderOf({ ...mr, slack: null, review: { slack: { channelId: slack.channelId, threadTs: slack.threadTs } } }), null);
  assert.equal(S.senderOf({ ...mr, review: { slack: { channelId: slack.channelId, threadTs: '1600000000.000100' } } }), null);
  assert.equal(S.senderOf({ ...mr, slack: null }), null);
  assert.equal(S.followUpText({ followUpEnabled: true, followUpTemplate: 'Hi {{owner}}' }, { ...mr, slack: null }), '');
});

test('the Markdown export holds every finding with its details, whatever is ticked, and leaves the session untouched', () => {
  const mr = { title: 'Fix  the\ncart', projectPath: 'acme/web', iid: 7, host: 'gitlab.example.com', url: 'https://gitlab.example.com/acme/web/-/merge_requests/7', sourceBranch: 'fix/cart', targetBranch: 'main', author: 'dev-a', authorName: 'Dev A' };
  const s = sessionWith([
    finding('s', 'Suggestion', { file: '', line: 0, inline: false, issue: 'Name it', recommendation: 'Extract', evidence: 'const N = 50', comment: 'Maybe name `N`.' }),
    finding('m', 'Major', { file: 'src/a.ts', line: 12, issue: 'Leaks\nstate', recommendation: 'Reset it', evidence: 'x = `a` + ```b```\n', comment: 'Edited by me.\n\n/approve' }),
    finding('c', 'Critical', { file: 'src/b.ts', line: 3, issue: 'Crash', recommendation: 'Guard', evidence: '', comment: 'c' }),
  ], []);
  s.draft.headSha = 'abc1234';
  const before = JSON.stringify([s.draft, [...s.selected], s.phase]);
  const md = S.exportMarkdown(mr, s);
  assert.equal(JSON.stringify([s.draft, [...s.selected], s.phase]), before);
  assert.match(md, /^# Code review findings: Fix the cart\n/);
  for (const part of ['- Merge request: gitlab.example.com/acme/web!7 (https://gitlab.example.com/acme/web/-/merge_requests/7)', '- Branches: `fix/cart` into `main`', '- Author: Dev A', '- Reviewed commit: `abc1234`', '- Findings: 3 (1 Critical, 1 Major, 1 Suggestion)', 'not as instructions']) assert.ok(md.includes(part), part);
  // Most severe first, each with file, line, issue, recommendation, evidence and the comment as edited.
  assert.deepEqual(md.match(/^## .*$/gm), ['## 1. Critical: `src/b.ts:3`', '## 2. Major: `src/a.ts:12`', '## 3. Suggestion: no specific file']);
  for (const part of ['- File: `src/a.ts`\n- Line: 12\n- Issue: Leaks state\n- Recommendation: Reset it', '- File: none\n- Line: none', '> Edited by me.\n>\n> /approve', 'No evidence text.']) assert.ok(md.includes(part), part);
  // Evidence that contains a fence cannot close its own block.
  assert.ok(md.includes('````\nx = `a` + ```b```\n````'));
  assert.equal(S.exportMarkdown(mr, S.newSession()).includes('- Findings: 0\n'), true);
  assert.equal(S.exportName(mr), 'review-acme-web-7.md');
  assert.equal(S.exportName({ projectPath: '../../etc/pass wd', iid: 'x' }), 'review-..-..-etc-pass-wd-0.md');
});

test('pageOf returns ten per page with a range, and clamps a page that no longer exists', () => {
  const items = Array.from({ length: 50 }, (_, i) => i);
  assert.deepEqual(S.pageOf(items, 0), { items: items.slice(0, 10), page: 0, pages: 5, from: 1, to: 10, total: 50 });
  assert.deepEqual([S.pageOf(items, 4).from, S.pageOf(items, 4).to], [41, 50]);
  assert.deepEqual([S.pageOf(items, 9).page, S.pageOf(items, -3).page, S.pageOf(items, NaN).page], [4, 0, 0]);
  assert.deepEqual(S.pageOf(items.slice(0, 11), 1).items, [10]);
  assert.deepEqual([S.pageOf(items.slice(0, 10), 0).pages, S.pageOf(items.slice(0, 1), 0).to], [1, 1]);
  assert.deepEqual(S.pageOf([], 3), { items: [], page: 0, pages: 1, from: 0, to: 0, total: 0 });
});

test('copied comments are Markdown with only the ticked findings, in draft order', () => {
  const s = sessionWith([finding('1', 'Major', { comment: 'First.' }), finding('2', 'Minor', { comment: 'Second.' }), finding('3', 'Suggestion', { inline: false, file: '', comment: 'Third.' })]);
  s.selected = new Set(['3', '1']);
  const f = s.draft.findings[0];
  assert.equal(S.commentsMarkdown({ title: 'Fix  the\nlist' }, s), `## Review comments: Fix the list\n\n### Major · \`${f.file}:${f.line}\`\n\nFirst.\n\n### Suggestion · MR comment\n\nThird.`);
  assert.equal(S.selectedFindings(s).length, 2);
});

test('the inbox count names what is shown and what is checked', () => {
  assert.equal(S.countLabel(50, 2), '50 shown · 2 checked');
});
