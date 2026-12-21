import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMrUrl, extractMrUrls, countOtherLinks, dedupeMrs } from '../src/core/mr-url.js';

const base = 'https://gitlab.example.com/acme/web/-/merge_requests/42';

test('parseMrUrl parses a plain MR url', () => {
  assert.deepEqual(parseMrUrl(base), {
    host: 'gitlab.example.com',
    projectPath: 'acme/web',
    iid: 42,
    id: 'acme/web!42',
    url: base,
  });
});

test('parseMrUrl handles nested groups, suffixes, query and fragment', () => {
  const r = parseMrUrl('https://gitlab.example.com/acme/platform/web/app/-/merge_requests/7/diffs?view=inline#note_1');
  assert.equal(r.projectPath, 'acme/platform/web/app');
  assert.equal(r.iid, 7);
  assert.equal(r.url, 'https://gitlab.example.com/acme/platform/web/app/-/merge_requests/7');
  assert.equal(parseMrUrl(base + '/commits').iid, 42);
});

test('parseMrUrl returns null for non-MR or invalid input', () => {
  assert.equal(parseMrUrl('https://gitlab.example.com/acme/web/-/issues/42'), null);
  assert.equal(parseMrUrl('https://gitlab.example.com/acme/web'), null);
  assert.equal(parseMrUrl('https://gitlab.example.com/acme/web/-/merge_requests/new'), null);
  assert.equal(parseMrUrl('not a url'), null);
  assert.equal(parseMrUrl(undefined), null);
});

test('extractMrUrls handles Slack link form', () => {
  assert.deepEqual(extractMrUrls(`please look <${base}|acme/web!42> thanks`), [base]);
  assert.deepEqual(extractMrUrls(`<${base}>`), [base]);
});

test('extractMrUrls strips trailing punctuation', () => {
  for (const tail of [')', ',', '.', ');', '.)', '!', '?']) {
    assert.deepEqual(extractMrUrls(`see (${base}${tail}`), [base], tail);
  }
});

test('extractMrUrls canonicalizes suffix, query, fragment and dedupes keeping order', () => {
  const other = 'https://gitlab.example.com/acme/web/-/merge_requests/5';
  const text = `${base}/diffs and ${other} then ${base}?x=1 and ${base}#frag`;
  assert.deepEqual(extractMrUrls(text), [base, other]);
});

test('extractMrUrls strips Slack and markdown formatting around a link', () => {
  for (const wrap of ['`', '*', '_', '~']) {
    assert.deepEqual(extractMrUrls(`look ${wrap}${base}${wrap} now`), [base], wrap);
    assert.deepEqual(extractMrUrls(`(${wrap}${base}${wrap}).`), [base], wrap);
  }
  assert.deepEqual(extractMrUrls(`*_${base}_*,`), [base]);
});

test('http and https links to the same merge request are one canonical https link', () => {
  const plain = base.replace('https:', 'http:');
  assert.deepEqual(extractMrUrls(`${plain} ${base}`), [base]);
  assert.deepEqual(extractMrUrls(plain), [base]);
  assert.equal(parseMrUrl(plain).url, base);
  assert.deepEqual(dedupeMrs([parseMrUrl(plain), parseMrUrl(base)]).length, 1);
});

test('project paths with a "-" segment are not merge requests', () => {
  assert.equal(parseMrUrl('https://gitlab.example.com/acme/web/-/blob/main/merge_requests/19'), null);
  assert.deepEqual(extractMrUrls('https://gitlab.example.com/acme/web/-/tree/x/-/merge_requests/19'), []);
  assert.equal(parseMrUrl('https://gitlab.example.com/acme/web/merge_requests/19').iid, 19);
});

test('extractMrUrls ignores issues and other urls', () => {
  const text = 'https://gitlab.example.com/acme/web/-/issues/3 https://example.com/page https://gitlab.example.com/acme/web/-/pipelines/9';
  assert.deepEqual(extractMrUrls(text), []);
});

test('extractMrUrls filters by host', () => {
  const foreign = 'https://gitlab.other.example.com/acme/web/-/merge_requests/1';
  assert.deepEqual(extractMrUrls(`${base} ${foreign}`, { host: 'gitlab.example.com' }), [base]);
  assert.deepEqual(extractMrUrls(`${base} ${foreign}`), [base, foreign]);
});

test('extractMrUrls tolerates empty input', () => {
  assert.deepEqual(extractMrUrls(''), []);
  assert.deepEqual(extractMrUrls(null), []);
});

test('dedupeMrs keeps first occurrence by id', () => {
  const a = { id: 'acme/web!1', title: 'a' };
  const b = { id: 'acme/web!2' };
  assert.deepEqual(dedupeMrs([a, b, { id: 'acme/web!1', title: 'dup' }]), [a, b]);
});

test('extractMrUrls decodes HTML entities before scanning', () => {
  assert.deepEqual(extractMrUrls(`see &lt;${base}&gt; and ${base}?a=1&amp;b=2&gt;`), [base]);
  assert.deepEqual(extractMrUrls(`${base}&gt;`), [base]);
});

test('dedupeMrs keys on host as well as id', () => {
  const a = { id: 'acme/web!7', host: 'gitlab.other.example.com' };
  const b = { id: 'acme/web!7', host: 'gitlab.example.com' };
  assert.deepEqual(dedupeMrs([a, b, { ...a }]), [a, b]);
});

test('countOtherLinks counts links that are not merge requests', () => {
  const blob = 'https://gitlab.example.com/acme/web/-/blob/main/src/a.ts';
  assert.equal(countOtherLinks(`${base} ${blob} https://example.com/docs.`), 2);
  assert.equal(countOtherLinks(`${base} ${base}`), 0);
  assert.equal(countOtherLinks('no links'), 0);
  assert.equal(countOtherLinks(null), 0);
});
