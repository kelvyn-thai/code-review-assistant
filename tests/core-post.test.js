import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPosition, commentBody, neutralizeQuickActions } from '../src/core/post.js';
import { fingerprint, extractMarkers, fingerprintMarker } from '../src/core/findings.js';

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
  assert.deepEqual(extractMarkers(body), [{ fp: fingerprint(finding), sig: '' }]);
  assert.deepEqual(extractMarkers(commentBody(finding, 'x', 'a'.repeat(32))), [{ fp: fingerprint(finding), sig: 'a'.repeat(32) }]);
});

test('commentBody mentions file:line for mr-level notes', () => {
  const body = commentBody({ ...finding, inline: false }, 'Text.');
  assert.ok(body.includes('`src/a.ts:12`'));
  assert.deepEqual(extractMarkers(body), [{ fp: fingerprint(finding), sig: '' }]);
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
    'x\u200b\u00ad/approve',
    'x\u202e/merge',
    'x\u0301/close',
    'x\u00a0/approve',
    'x\u2007\u200b /approve',
    'Evidence: `/merge` is called.\n  /rebase',
  ];
  for (const text of texts) {
    const body = commentBody(finding, text);
    for (const line of body.split(/\r\n|[\n\r\u2028\u2029\v\f\u0085]/)) assert.doesNotMatch(line, /^[\s\p{Z}\p{Cf}\p{Cc}\p{Mn}]*\//u, JSON.stringify(text));
    assert.doesNotMatch(body, QUICK_ACTION, JSON.stringify(text));
    assert.deepEqual(extractMarkers(body), [{ fp: fingerprint(finding), sig: '' }]);
    assert.ok(body.endsWith(fingerprintMarker(fingerprint(finding))));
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

test('quick-action lines are neutralized everywhere, including inside fences, which is cosmetic', () => {
  const text = 'Use this:\n```js\n/* c */\n// TODO\n```\n/approve\n~~~\n/* d */\n~~~';
  assert.equal(neutralizeQuickActions(text), 'Use this:\n```js\n&#47;* c */\n&#47;/ TODO\n```\n&#47;approve\n~~~\n&#47;* d */\n~~~');
  assert.equal(neutralizeQuickActions('```\n/approve'), '```\n&#47;approve');
  assert.equal(neutralizeQuickActions('```\n/approve\n~~~'), '```\n&#47;approve\n~~~');
});

test('fences nested in lists or blockquote-like indentation cannot hide a quick action', () => {
  const nested = [
    '- item\n  ```\n  /approve\n  ```',
    '1. step\n    ```\n    /merge\n    ```\n',
    '* a\n\n      ```\n/close\n      ```',
    '- x\n  ~~~\n  /rebase\n  ~~~',
    '    ```\n/approve\n    ```',
    '```\n```\n/approve',
  ];
  for (const text of nested) {
    for (const line of neutralizeQuickActions(text).split('\n')) assert.doesNotMatch(line, /^[\s\p{Z}\p{Cf}\p{Cc}\p{Mn}]*\//u, JSON.stringify(text));
  }
  assert.equal(neutralizeQuickActions('- item\n  ```\n  /approve\n  ```'), '- item\n  ```\n  &#47;approve\n  ```');
});

test('mentions stay literal inside closed fences of either kind and inside indented code, not in lists or open fences', () => {
  assert.equal(neutralizeQuickActions('```\n@alice\n```'), '```\n@alice\n```');
  assert.equal(neutralizeQuickActions('~~~ts\nconst a = "@scope/pkg";\n~~~'), '~~~ts\nconst a = "@scope/pkg";\n~~~');
  assert.equal(neutralizeQuickActions('Text\n\n    @Input() name\n\nping @bob'), 'Text\n\n    @Input() name\n\nping &#64;bob');
  assert.equal(neutralizeQuickActions('- item\n\n    @carol continues the item'), '- item\n\n    &#64;carol continues the item');
  assert.equal(neutralizeQuickActions('```\n@alice'), '```\n&#64;alice');
  assert.equal(neutralizeQuickActions('see `@a` and @b'), 'see `@a` and &#64;b');
  assert.equal(neutralizeQuickActions('x\n    @notcode'), 'x\n    &#64;notcode');
});
