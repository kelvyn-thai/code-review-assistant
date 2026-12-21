import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createGlab } from '../bridge/glab.mjs';

const glab = createGlab({ bin: '/nonexistent/glab-for-test', getHost: () => '' });
const code = (p) => glab.get(p).then(() => 'ok', (e) => e.code);

describe('glab.get path validation', () => {
  it('accepts every path shape the bridge builds', async () => {
    const files = encodeURIComponent('src/(group)/[id]/page-2.tsx');
    for (const p of [
      'projects/acme%2Fweb/merge_requests/7',
      'projects/acme%2Fweb/merge_requests/7/diffs?per_page=100&page=2',
      `projects/acme%2Fweb/repository/files/${files}/raw?ref=${'a'.repeat(40)}`,
    ]) assert.equal(await code(p), 'glab_missing', p);
  });

  it('rejects anything else', async () => {
    for (const p of ['user', 'projects/', 'projects/a b', 'projects/a\nb', 'projects/a/../../user', 'projects/a/%2e%2e/x', 'projects/a;rm', 'projects/a$(x)', 'projects/a|b', '/projects/a', '--hostname', 'projects/a#frag', 'projects/a\\b']) {
      assert.equal(await code(p), 'internal', JSON.stringify(p));
    }
  });
});

describe('glab.currentUser', () => {
  it('uses its own fixed path and returns an empty name when glab fails', async () => {
    assert.equal(await glab.currentUser('gitlab.example.com'), '');
    assert.equal(await code('user'), 'internal');
  });
});
