import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SEVERITIES,
  validateFinding,
  fingerprint,
  fingerprintMarker,
  extractMarkers,
  duplicateStatus,
  verifiedFingerprints,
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
  const text = 'duplicate();\nx\nduplicate();\n';
  const f = parseUnifiedDiff('--- a/d.ts\n+++ b/d.ts\n@@ -1,2 +1,3 @@\n duplicate();\n x\n+duplicate();\n');
  const r = validateFinding({ ...raw, file: 'd.ts', evidence: 'duplicate();' }, { files: f, readFile: () => text });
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

test('fingerprint is 16 hex characters and does not collide on many similar inputs', () => {
  const seen = new Set();
  const halves = new Set();
  for (let i = 0; i < 100_000; i++) {
    const fp = fingerprint({ file: `src/f${i % 97}.ts`, issue: `Problem number ${i}` });
    assert.match(fp, /^[0-9a-f]{16}$/);
    seen.add(fp);
    halves.add(fp.slice(0, 8));
  }
  assert.equal(seen.size, 100_000);
  assert.ok(halves.size > 99_000);
});

const ME = 'me';
const byMe = (n) => (typeof n === 'string' ? { body: n, author: { username: ME } } : { ...n, author: { username: ME } });
const isDuplicate = (f, notes, o) => duplicateStatus(f, notes.map(byMe), { trustedAuthor: ME, ...o }) === 'duplicate';

const SIG = 'c'.repeat(32);
const verify = (fp, sig) => sig === SIG;

test('marker round trip carries the signature', () => {
  const fp = fingerprint({ file: 'a.ts', issue: 'x' });
  const body = `**Major**\n\ntext\n\n${fingerprintMarker(fp, SIG)}`;
  assert.deepEqual(extractMarkers(body), [{ fp, sig: SIG }]);
  assert.deepEqual(extractMarkers(`${fingerprintMarker(fp)}`), [{ fp, sig: '' }]);
  assert.deepEqual(extractMarkers('nothing'), []);
  assert.deepEqual(extractMarkers(undefined), []);
  assert.deepEqual(verifiedFingerprints(body, verify), [fp]);
  assert.deepEqual(verifiedFingerprints(fingerprintMarker(fp), verify), []);
  assert.deepEqual(verifiedFingerprints(fingerprintMarker(fp, 'd'.repeat(32)), verify), []);
});

test('isDuplicate honors only validly signed markers', () => {
  const finding = { file: 'a.ts', line: 3, issue: 'Missing null check on user' };
  const fp = fingerprint(finding);
  assert.equal(isDuplicate(finding, [{ body: `x\n${fingerprintMarker(fp, SIG)}` }], { verifyMarker: verify }), true);
  assert.equal(isDuplicate(finding, [{ body: `x\n${fingerprintMarker(fp)}` }], { verifyMarker: verify }), false);
  assert.equal(isDuplicate(finding, [{ body: `x\n${fingerprintMarker(fp, 'd'.repeat(32))}` }], { verifyMarker: verify }), false);
  assert.equal(isDuplicate(finding, [{ body: `x\n${fingerprintMarker(fp, SIG)}` }]), false);
  assert.equal(isDuplicate(finding, [{ body: 'unrelated' }], { verifyMarker: verify }), false);
  assert.equal(isDuplicate(finding, []), false);
});

const dup = { file: 'a.ts', line: 10, issue: 'Missing null check on the user object before reading name. It can crash.', evidence: 'const n = user.name.trim();' };
const similar = 'You should add a missing null check on the user object before reading name here';

test('isDuplicate needs a nearby line for positioned notes', () => {
  const at = (new_line, new_path = 'a.ts', body = similar) => ({ body, position: { new_path, new_line } });
  assert.equal(isDuplicate(dup, [at(10)]), true);
  assert.equal(isDuplicate(dup, [at(13)]), true);
  assert.equal(isDuplicate(dup, [at(40)]), false);
  assert.equal(isDuplicate(dup, [{ body: similar, position: { new_path: 'a.ts' } }]), false);
  assert.equal(isDuplicate(dup, [at(10, 'b.ts')]), false);
  assert.equal(isDuplicate(dup, [at(10, 'a.ts', 'Looks fine, nice work')]), false);
});

test('isDuplicate accepts the evidence text in a same-file note even far from the line', () => {
  const note = { body: 'Careful: `const n = user.name.trim();` can throw', position: { new_path: 'a.ts', new_line: 80 } };
  assert.equal(isDuplicate(dup, [note]), true);
  assert.equal(isDuplicate(dup, [{ ...note, position: { new_path: 'b.ts', new_line: 80 } }]), false);
});

test('isDuplicate matches general notes only on the evidence text or the key sentence', () => {
  assert.equal(isDuplicate(dup, ['**Major** `a.ts:3`\n\n' + similar]), false);
  assert.equal(isDuplicate(dup, [similar]), false);
  assert.equal(isDuplicate(dup, ['see const n = user.name.trim(); in a.ts']), true);
  assert.equal(isDuplicate(dup, ['Missing null check on the user object before reading name.']), true);
  assert.equal(isDuplicate(dup, [{ body: 'Missing null check on the user object before reading name. Please fix' }]), true);
  assert.equal(isDuplicate({ ...dup, evidence: 'x', issue: 'Short.' }, ['x Short.']), false);
});

test('lookalike notes by other people only mark a finding as possibly commented', () => {
  const quoted = 'Careful: `const n = user.name.trim();` can throw';
  const status = (notes, o = { trustedAuthor: ME }) => duplicateStatus(dup, notes, o);
  assert.equal(status([{ body: quoted, author: { username: ME } }]), 'duplicate');
  assert.equal(status([{ body: quoted, author: { username: 'someone-else' } }]), 'possible');
  assert.equal(status([{ body: quoted }]), 'possible');
  assert.equal(status([quoted]), 'possible');
  assert.equal(status([{ body: quoted, author: { username: ME } }], {}), 'possible');
  assert.equal(status([{ body: quoted, author: {} }], { trustedAuthor: '' }), 'possible');
  assert.equal(status([{ body: 'unrelated', author: { username: 'x' } }]), 'none');
  assert.equal(status([{ body: similar, position: { new_path: 'a.ts', new_line: 11 }, author: { username: 'x' } }]), 'possible');
  assert.equal(status([{ body: quoted, author: { username: 'x' } }, { body: quoted, author: { username: ME } }]), 'duplicate');
  const fp = fingerprint(dup);
  assert.equal(status([{ body: `x\n${fingerprintMarker(fp, SIG)}`, author: { username: 'x' } }], { trustedAuthor: ME, verifyMarker: verify }), 'duplicate');
});

test('validateFinding rejects an empty recommendation', () => {
  for (const recommendation of ['', '   ', undefined]) {
    const r = validateFinding({ ...raw, recommendation }, { files, readFile });
    assert.equal(r.ok, false);
    assert.match(r.reason, /recommendation/i);
  }
});

test('fingerprint separates same file and issue with different evidence, not different lines', () => {
  const base = { file: 'a.ts', issue: 'Missing null check' };
  const one = fingerprint({ ...base, line: 3, evidence: 'const a = user.name;' });
  assert.notEqual(one, fingerprint({ ...base, line: 3, evidence: 'const b = user.email;' }));
  assert.equal(one, fingerprint({ ...base, line: 90, evidence: '  const a =   user.name; ' }));
});

test('validateFinding rejects evidence shorter than 8 non-space characters', () => {
  const text = 'a\n}\n  }\nconst x = 1;\n';
  const f = parseUnifiedDiff('--- a/s.ts\n+++ b/s.ts\n@@ -0,0 +1,4 @@\n+a\n+}\n+  }\n+const x = 1;\n');
  for (const evidence of ['}', '  } ', 'a b c d']) {
    const r = validateFinding({ ...raw, file: 's.ts', evidence }, { files: f, readFile: () => text });
    assert.equal(r.ok, false, evidence);
    assert.match(r.reason, /evidence too short/i);
  }
  assert.equal(validateFinding({ ...raw, file: 's.ts', evidence: 'const x = 1;' }, { files: f, readFile: () => text }).ok, true);
});

test('validateFinding uses repeated evidence only when the reported line is inside one match', () => {
  const lines = Array.from({ length: 30 }, (_, i) => (i === 2 || i === 25 ? 'return fetchAll();' : `const v${i} = ${i};`));
  const text = `${lines.join('\n')}\n`;
  const f = parseUnifiedDiff(`--- a/r.ts\n+++ b/r.ts\n@@ -0,0 +1,30 @@\n${lines.map((l) => `+${l}`).join('\n')}\n`);
  const at = (line) => validateFinding({ ...raw, file: 'r.ts', evidence: 'return fetchAll();', line }, { files: f, readFile: () => text });
  assert.equal(at(26).finding.line, 26);
  assert.equal(at(3).finding.line, 3);
  for (const line of [4, 99, undefined]) {
    const r = at(line);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'ambiguous evidence');
  }
});

test('validateFinding ignores unaccepted repeats when judging ambiguity', () => {
  const text = 'return fetchAll();\nconst a = 1;\nreturn fetchAll();\n';
  const f = parseUnifiedDiff('--- a/r.ts\n+++ b/r.ts\n@@ -1,3 +1,3 @@\n return fetchAll();\n const a = 1;\n+return fetchAll();\n');
  const r = validateFinding({ ...raw, file: 'r.ts', evidence: 'return fetchAll();', line: 99 }, { files: f, readFile: () => text });
  assert.equal(r.finding.line, 3);
});
