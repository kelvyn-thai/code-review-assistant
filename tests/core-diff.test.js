import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseUnifiedDiff, isAddedLine, findEvidenceLine, AMBIGUOUS } from '../src/core/diff.js';

const diff = `diff --git a/src/a.ts b/src/a.ts
index 111..222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,4 @@
 one
+two
 three
 four
@@ -10,3 +11,3 @@
 ten
-eleven
+eleven!
 twelve
diff --git a/src/new.ts b/src/new.ts
new file mode 100644
--- /dev/null
+++ b/src/new.ts
@@ -0,0 +1,2 @@
+export const a = 1;
+export const b = 2;
\\ No newline at end of file
diff --git a/src/gone.ts b/src/gone.ts
deleted file mode 100644
--- a/src/gone.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-x
-y
diff --git a/src/old.ts b/src/renamed.ts
similarity index 80%
rename from src/old.ts
rename to src/renamed.ts
--- a/src/old.ts
+++ b/src/renamed.ts
@@ -1,2 +1,3 @@
 keep
+added
 end
`;

test('parses statuses, counts and added line numbers', () => {
  const files = parseUnifiedDiff(diff);
  assert.deepEqual(files, [
    { path: 'src/a.ts', oldPath: 'src/a.ts', status: 'modified', added: 2, deleted: 1, addedLines: [2, 12] },
    { path: 'src/new.ts', oldPath: null, status: 'added', added: 2, deleted: 0, addedLines: [1, 2] },
    { path: 'src/gone.ts', oldPath: 'src/gone.ts', status: 'deleted', added: 0, deleted: 2, addedLines: [] },
    { path: 'src/renamed.ts', oldPath: 'src/old.ts', status: 'renamed', added: 1, deleted: 0, addedLines: [2] },
  ]);
});

test('a removed line that looks like a header does not end the hunk', () => {
  const files = parseUnifiedDiff(`diff --git a/f.txt b/f.txt
--- a/f.txt
+++ b/f.txt
@@ -1,2 +1,2 @@
 a
--- b
+c
`);
  assert.equal(files.length, 1);
  assert.deepEqual(files[0].addedLines, [2]);
  assert.equal(files[0].deleted, 1);
});

test('handles a diff without git headers and empty input', () => {
  const files = parseUnifiedDiff('--- a/x.js\n+++ b/x.js\n@@ -1 +1,2 @@\n a\n+b\n');
  assert.deepEqual(files.map((f) => [f.path, f.addedLines]), [['x.js', [2]]]);
  assert.deepEqual(parseUnifiedDiff(''), []);
});

test('binary files are listed with no lines', () => {
  const files = parseUnifiedDiff('diff --git a/i.png b/i.png\nindex 1..2 100644\nBinary files a/i.png and b/i.png differ\n');
  assert.equal(files[0].path, 'i.png');
  assert.deepEqual(files[0].addedLines, []);
});

test('isAddedLine', () => {
  const files = parseUnifiedDiff(diff);
  assert.equal(isAddedLine(files, 'src/a.ts', 12), true);
  assert.equal(isAddedLine(files, 'src/a.ts', 1), false);
  assert.equal(isAddedLine(files, 'src/missing.ts', 2), false);
});

const text = `function a() {
  const  x =   compute(
    one,
    two,
  );
  return x;
}
`;

test('findEvidenceLine finds single and multi-line evidence, whitespace-normalized', () => {
  assert.equal(findEvidenceLine(text, 'return x;'), 6);
  assert.equal(findEvidenceLine(text, 'const x = compute('), 2);
  assert.equal(findEvidenceLine(text, 'const x = compute(\n one,\n   two,'), 2);
  assert.equal(findEvidenceLine('a\n\n  b\n', 'a\nb'), 1);
});

test('findEvidenceLine returns -1 when missing or empty', () => {
  assert.equal(findEvidenceLine(text, 'nothing like this'), -1);
  assert.equal(findEvidenceLine(text, '   '), -1);
  assert.equal(findEvidenceLine(text, 'one,\nthree,'), -1);
});

test('findEvidenceLine honors an optional line filter', () => {
  const t = 'dup\nmid\ndup\n';
  assert.equal(findEvidenceLine(t, 'dup', (n) => n === 3), 3);
  assert.equal(findEvidenceLine(t, 'dup', (n) => n === 1), 1);
});

test('findEvidenceLine reports repeated evidence as ambiguous unless the hint lies inside one match', () => {
  const t = 'dup\nmid\ndup\nmid\ndup\n';
  assert.equal(findEvidenceLine(t, 'dup'), AMBIGUOUS);
  assert.equal(findEvidenceLine(t, 'dup', () => true, 4), AMBIGUOUS);
  assert.equal(findEvidenceLine(t, 'dup', () => true, 99), AMBIGUOUS);
  assert.equal(findEvidenceLine(t, 'dup', () => true, 3), 3);
  assert.equal(findEvidenceLine(t, 'dup', (n) => n !== 5, 99), AMBIGUOUS);
  assert.equal(findEvidenceLine(t, 'dup', (n) => n !== 5 && n !== 1, 99), 3);
});

test('findEvidenceLine accepts a hint on any line of a multi-line match', () => {
  const t = 'x\nfoo(\n  a,\n  b,\n)\nx\nfoo(\n  a,\n  b,\n)\n';
  assert.equal(findEvidenceLine(t, 'foo(\na,\nb,'), AMBIGUOUS);
  assert.equal(findEvidenceLine(t, 'foo(\na,\nb,', () => true, 9), 7);
  assert.equal(findEvidenceLine(t, 'foo(\na,\nb,', () => true, 10), AMBIGUOUS);
});

test('findEvidenceLine does not match inside a longer identifier', () => {
  const t = 'return userWithoutAuthorization;\nreturn user;\nconst xuser = 1;\n';
  assert.equal(findEvidenceLine(t, 'return user'), 2);
  assert.equal(findEvidenceLine('return userWithoutAuthorization;\n', 'return user'), -1);
  assert.equal(findEvidenceLine('const xuser = 1;\n', 'user = 1'), -1);
  assert.equal(findEvidenceLine('const user = 1;\n', 'user = 1'), 1);
  assert.equal(findEvidenceLine('foo.bar(x);\n', '.bar('), 1);
  assert.equal(findEvidenceLine('foobar(x);\n', 'bar(x)'), -1);
  assert.equal(findEvidenceLine('a$user();\n', 'user()'), -1);
  assert.equal(findEvidenceLine('return userWithoutAuthorization; return user;\n', 'return user'), 1);
});

test('findEvidenceLine ignores comment-only lines unless the evidence is itself a comment', () => {
  const t = '// return user.token;\n/* return user.token; */\n * return user.token;\n<!-- return user.token; -->\nreturn user.token;\n';
  assert.equal(findEvidenceLine(t, 'return user.token;'), 5);
  assert.equal(findEvidenceLine('// return user.token;\n', 'return user.token;'), -1);
  assert.equal(findEvidenceLine('// TODO remove user.token\n', '// TODO remove user.token'), 1);
  assert.equal(findEvidenceLine('const a = 1; // return user.token;\n', 'return user.token;'), 1);
  assert.equal(findEvidenceLine('x\n// foo(\n// a)\nfoo(\na)\n', 'foo(\na)'), 4);
});
