import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SEVERITIES,
  validateFinding,
  fingerprint,
  fingerprintMarker,
  extractMarkers,
  isDuplicate,
} from '../src/core/findings.js';
import { parseUnifiedDiff } from '../src/core/diff.js';

const head = `import a from 'a';
export function load() {
  const data = JSON.parse(input);
  return data;
}
`;
const files = parseUnifiedDiff(`diff --git a/src/load.ts b/src/load.ts
--- a/src/load.ts
+++ b/src/load.ts
@@ -1,3 +1,5 @@
 import a from 'a';
 export function load() {
+  const data = JSON.parse(input);
+  return data;
 }
`);
const readFile = (p) => (p === 'src/load.ts' ? head : null);
const raw = {
  severity: 'Major',
  file: 'src/load.ts',
  line: 99,
  issue: '  JSON.parse can throw on bad input  ',
  recommendation: ' Wrap it in try/catch. ',
  evidence: ' const data = JSON.parse(input); ',
  skill: 'review-codes-code-quality',
};

test('SEVERITIES order', () => {
  assert.deepEqual(SEVERITIES, ['Critical', 'Major', 'Minor', 'Suggestion']);
});

test('validateFinding resolves the line from evidence and trims fields', () => {
  const r = validateFinding(raw, { files, readFile });
  assert.equal(r.ok, true);
  assert.equal(r.finding.line, 3);
  assert.equal(r.finding.issue, 'JSON.parse can throw on bad input');
  assert.equal(r.finding.recommendation, 'Wrap it in try/catch.');
  assert.equal(r.finding.evidence, 'const data = JSON.parse(input);');
  assert.equal(r.finding.id, fingerprint(r.finding));
  assert.equal(r.finding.inline, true);
  assert.equal(r.finding.duplicate, false);
  assert.equal(r.finding.included, true);
  assert.ok(r.finding.comment.includes('JSON.parse can throw'));
});

test('validateFinding keeps a provided comment', () => {
  const r = validateFinding({ ...raw, comment: ' custom text ' }, { files, readFile });
  assert.equal(r.finding.comment, 'custom text');
});

test('validateFinding ignores the model line number', () => {
  const a = validateFinding({ ...raw, line: 1 }, { files, readFile });
  const b = validateFinding({ ...raw, line: 500 }, { files, readFile });
  assert.equal(a.finding.line, b.finding.line);
  assert.equal(a.finding.id, b.finding.id);
});

test('validateFinding rejects empty evidence', () => {
  for (const evidence of ['', '   ', undefined]) {
    const r = validateFinding({ ...raw, evidence }, { files, readFile });
    assert.equal(r.ok, false);
    assert.match(r.reason, /evidence/i);
  }
});

test('validateFinding rejects evidence that is not in the file', () => {
  const r = validateFinding({ ...raw, evidence: 'does not exist' }, { files, readFile });
  assert.equal(r.ok, false);
  assert.match(r.reason, /not found/i);
});

test('validateFinding rejects a line that is not an added line', () => {
  const r = validateFinding({ ...raw, evidence: "import a from 'a';" }, { files, readFile });
  assert.equal(r.ok, false);
  assert.match(r.reason, /added line/i);
});

test('validateFinding prefers the added occurrence when evidence repeats', () => {
  const text = 'dup\nx\ndup\n';
  const f = parseUnifiedDiff('--- a/d.ts\n+++ b/d.ts\n@@ -1,2 +1,3 @@\n dup\n x\n+dup\n');
  const r = validateFinding({ ...raw, file: 'd.ts', evidence: 'dup' }, { files: f, readFile: () => text });
  assert.equal(r.ok, true);
  assert.equal(r.finding.line, 3);
});

test('validateFinding rejects unknown severity, missing issue, missing file content', () => {
  assert.match(validateFinding({ ...raw, severity: 'Blocker' }, { files, readFile }).reason, /severity/i);
  assert.match(validateFinding({ ...raw, issue: ' ' }, { files, readFile }).reason, /issue/i);
  assert.match(validateFinding({ ...raw, file: 'src/other.ts' }, { files, readFile }).reason, /file/i);
  assert.equal(validateFinding(null, { files, readFile }).ok, false);
});

test('validateFinding accepts severity case-insensitively and normalizes it', () => {
  assert.equal(validateFinding({ ...raw, severity: 'major' }, { files, readFile }).finding.severity, 'Major');
});

test('fingerprint ignores line, whitespace and case in issue text', () => {
  const a = fingerprint({ file: 'a.ts', line: 1, issue: 'Missing  null check' });
  const b = fingerprint({ file: 'a.ts', line: 80, issue: ' missing null\ncheck ' });
  assert.equal(a, b);
  assert.notEqual(a, fingerprint({ file: 'b.ts', issue: 'Missing null check' }));
  assert.notEqual(a, fingerprint({ file: 'a.ts', issue: 'Something else' }));
  assert.match(a, /^[0-9a-f]{12,}$/);
});

test('marker round trip', () => {
  const fp = fingerprint({ file: 'a.ts', issue: 'x' });
  const body = `**Major**\n\ntext\n\n${fingerprintMarker(fp)}`;
  assert.deepEqual(extractMarkers(body), [fp]);
  assert.deepEqual(extractMarkers('nothing'), []);
  assert.deepEqual(extractMarkers(undefined), []);
});

test('isDuplicate by marker', () => {
  const finding = { file: 'a.ts', line: 3, issue: 'Missing null check on user' };
  const note = { body: `x\n${fingerprintMarker(fingerprint(finding))}` };
  assert.equal(isDuplicate(finding, [note]), true);
  assert.equal(isDuplicate(finding, [{ body: 'unrelated' }]), false);
  assert.equal(isDuplicate(finding, []), false);
});

test('isDuplicate by same file and high word overlap', () => {
  const finding = { file: 'a.ts', line: 3, issue: 'Missing null check on the user object before reading name' };
  const similar = { body: 'You should add a missing null check on the user object before reading name here', position: { new_path: 'a.ts' } };
  assert.equal(isDuplicate(finding, [similar]), true);
  assert.equal(isDuplicate(finding, [{ ...similar, position: { new_path: 'b.ts' } }]), false);
  assert.equal(isDuplicate(finding, [{ body: 'Looks fine, nice work', position: { new_path: 'a.ts' } }]), false);
});

test('isDuplicate matches MR-level notes that mention the file and accepts plain strings', () => {
  const finding = { file: 'a.ts', line: 3, issue: 'Missing null check on the user object before reading name' };
  assert.equal(isDuplicate(finding, ['**Major** `a.ts:3`\n\nMissing null check on the user object before reading name']), true);
  assert.equal(isDuplicate(finding, ['Missing null check on the user object before reading name']), false);
});
