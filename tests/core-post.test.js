import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPosition, commentBody } from '../src/core/post.js';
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
