import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPosition, commentBody, neutralizeQuickActions } from '../src/core/post.js';
import { fingerprint, extractMarkers } from '../src/core/findings.js';

const refs = { base_sha: 'b1', start_sha: 's1', head_sha: 'h1' };
const finding = { severity: 'Major', file: 'src/a.ts', line: 12, issue: 'Bad thing', comment: 'Fix the bad thing.', inline: true };

test('buildPosition makes a GitLab text position', () => {
  assert.deepEqual(buildPosition(refs, finding), {
    position_type: 'text',
    base_sha: 'b1',
    start_sha: 's1',
    head_sha: 'h1',
    old_path: 'src/a.ts',
    new_path: 'src/a.ts',
    new_line: 12,
  });
});

test('buildPosition uses oldPath for renames when present', () => {
  const p = buildPosition(refs, { ...finding, oldPath: 'src/old.ts' });
  assert.equal(p.old_path, 'src/old.ts');
  assert.equal(p.new_path, 'src/a.ts');
});

test('commentBody has severity prefix, text, marker and no file:line for inline', () => {
  const body = commentBody(finding, 'Edited text.');
  assert.ok(body.startsWith('**Major**'));
  assert.ok(body.includes('Edited text.'));
  assert.ok(!body.includes('src/a.ts'));
  assert.deepEqual(extractMarkers(body), [fingerprint(finding)]);
});

test('commentBody mentions file:line for mr-level notes', () => {
  const body = commentBody({ ...finding, inline: false }, 'Text.');
  assert.ok(body.includes('`src/a.ts:12`'));
  assert.deepEqual(extractMarkers(body), [fingerprint(finding)]);
});

test('commentBody falls back to the finding comment', () => {
  assert.ok(commentBody(finding).includes('Fix the bad thing.'));
});

const QUICK_ACTION = /^\s*\//m;

test('no line of a posted body can start a GitLab quick action', () => {
  const texts = [
    '/approve',
    'Fix this.\n/merge\nThanks',
    'Fix this.\r\n/close\r\nmore',
    'a\r/assign @someone',
    '   /approve',
    '\t/merge',
    'x\u2028/approve',
    'x\u200b/approve',
    'Evidence: `/merge` is called.\n  /rebase',
  ];
  for (const text of texts) {
    const body = commentBody(finding, text);
    for (const line of body.split(/\r\n|[\n\r\u2028\u2029\v\f\u0085]/)) assert.doesNotMatch(line, /^[\s\u200b-\u200f\u2060\ufeff]*\//, JSON.stringify(text));
    assert.doesNotMatch(body, QUICK_ACTION, JSON.stringify(text));
    assert.deepEqual(extractMarkers(body), [fingerprint(finding)]);
    assert.ok(body.endsWith(`<!-- cra:fp=${fingerprint(finding)} -->`));
  }
});

test('neutralized slash lines stay readable and slashes mid-line are untouched', () => {
  assert.equal(neutralizeQuickActions('  /approve now'), '  &#47;approve now');
  assert.equal(neutralizeQuickActions('see src/a/b.ts and /merge'), 'see src/a/b.ts and /merge');
  assert.equal(neutralizeQuickActions(neutralizeQuickActions('/close')), '&#47;close');
});

test('mentions are neutralized outside code spans only', () => {
  assert.equal(neutralizeQuickActions('ping @alice and @group/team'), 'ping &#64;alice and &#64;group/team');
  assert.equal(neutralizeQuickActions('use `@Input()` here, not @bob'), 'use `@Input()` here, not &#64;bob');
  assert.equal(neutralizeQuickActions('mail user@host'), 'mail user&#64;host');
});
