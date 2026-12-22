import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fingerprint, fingerprintMarker } from '../src/core/findings.js';
import { createPublisher } from '../bridge/publish.mjs';
import { assertSafeGlabArgv, defaultRoutes, gitlabMr, HEAD, HOOK_PATH, makeEnv, markerMac, MR_API, MR_URL, startServer } from './fixtures/bridge/harness.mjs';

const DISCUSSIONS = `${MR_API}/discussions`;
const mk = (issue, line) => {
  const f = { severity: 'Major', file: HOOK_PATH, line, issue, recommendation: 'Fix it.', evidence: 'x', skill: 'review-codes-code-quality', comment: `${issue} Please fix \`total\`.`, inline: true, duplicate: false, included: true };
  return { id: fingerprint(f), ...f };
};
const A = mk('Alpha problem', 4);
const B = mk('Bravo problem', 5);
const MR = { id: 'acme/web!7', url: MR_URL, host: 'gitlab.example.com', projectPath: 'acme/web', iid: 7, headSha: HEAD };
const postedKey = (fp, scope = `${MR.host}|${MR.id}`) => `${scope}#${fp}`;

function seed(env, findings = [A, B]) {
  fs.mkdirSync(env.configDir, { recursive: true, mode: 0o700 });
  const draft = { draftId: 'draft-1', mr: MR, diffRefs: { base_sha: 'b'.repeat(40), start_sha: 'c'.repeat(40), head_sha: HEAD }, headSha: HEAD, findings, createdAt: Date.now() };
  fs.writeFileSync(path.join(env.configDir, 'state.json'), JSON.stringify({ posted: {}, drafts: { 'draft-1': draft } }));
}
const post = (over = {}) => ({ draftId: 'draft-1', findingIds: [A.id], confirm: true, expectedHeadSha: HEAD, ...over });
const posts = (env) => env.glabLog().filter((l) => l.method === 'POST');
const signed = (fp) => fingerprintMarker(fp, markerMac(fp));
const postRoute = (extra = {}) => ({ method: 'POST', path: `${DISCUSSIONS}$`, out: { id: 'disc-1' }, ...extra });

describe('post_draft', () => {
  let env;
  let server;
  beforeEach(async () => {
    env = makeEnv();
    seed(env);
    env.setRoutes([...defaultRoutes(), postRoute()]);
    server = await startServer(env);
  });
  afterEach(async () => {
    await server.stop();
    env.cleanup();
  });

  it('posts an inline discussion with a position built from diff refs and records it', async () => {
    const r = await server.ok('post_draft', post());
    assert.deepEqual(r.results, [{ findingId: A.id, status: 'posted', mode: 'inline' }]);
    assert.equal(r.summary, '1 posted, 0 skipped as duplicates, 0 failed');
    const [p] = posts(env);
    assert.deepEqual(p.argv.slice(0, 4), ['api', '--method', 'POST', '--hostname']);
    assert.ok(p.argv.includes('--input'));
    const body = JSON.parse(p.body);
    assert.deepEqual(body.position, { position_type: 'text', base_sha: 'b'.repeat(40), start_sha: 'c'.repeat(40), head_sha: HEAD, old_path: HOOK_PATH, new_path: HOOK_PATH, new_line: 4 });
    assert.ok(body.body.includes(signed(A.id)));
    assert.ok(body.body.includes('Alpha problem'));
    assert.equal(env.state().posted[postedKey(A.id)].mode, 'inline');
    assert.ok(!JSON.stringify(p.argv).includes('Alpha'));
  });

  it('falls back to an MR note when GitLab rejects the position', async () => {
    env.setRoutes([...defaultRoutes(), postRoute({ body: '"position"', fail: true, err: 'glab: 400 Bad Request' }), postRoute({ body: '^(?!.*"position")' })]);
    const r = await server.ok('post_draft', post());
    assert.deepEqual(r.results, [{ findingId: A.id, status: 'posted', mode: 'mr_note' }]);
    assert.equal(posts(env).length, 2);
    const note = JSON.parse(posts(env)[1].body);
    assert.equal(note.position, undefined);
    assert.ok(note.body.includes(`\`${HOOK_PATH}:4\``));
    assert.equal(env.state().posted[postedKey(A.id)].mode, 'mr_note');
  });

  it('does not retry a post that failed for another reason', async () => {
    env.setRoutes([...defaultRoutes(), postRoute({ fail: true, err: 'glab: 500 Internal Server Error private-detail' })]);
    const r = await server.ok('post_draft', post());
    assert.deepEqual(r.results, [{ findingId: A.id, status: 'failed', mode: 'inline', error: 'post_failed' }]);
    assert.equal(posts(env).length, 1);
    assert.ok(!JSON.stringify(r).includes('private-detail'));
    assert.equal(env.state().posted[postedKey(A.id)], undefined);
  });

  it('reports partial failure per comment and records the successes', async () => {
    env.setRoutes([...defaultRoutes(), postRoute({ body: 'Alpha', fail: true, err: '500' }), postRoute()]);
    const r = await server.ok('post_draft', post({ findingIds: [A.id, B.id] }));
    assert.deepEqual(r.results.map((x) => [x.findingId, x.status]), [[A.id, 'failed'], [B.id, 'posted']]);
    assert.equal(r.summary, '1 posted, 0 skipped as duplicates, 1 failed');
    assert.deepEqual(Object.keys(env.state().posted), [postedKey(B.id)]);
  });

  it('skips findings whose marker is already in a live discussion', async () => {
    env.setRoutes([...defaultRoutes().map((x) => (x.path.includes('discussions') ? { ...x, out: [{ notes: [{ body: `earlier ${signed(A.id)}` }] }] } : x)), postRoute()]);
    const r = await server.ok('post_draft', post({ findingIds: [A.id, B.id] }));
    assert.deepEqual(r.results.map((x) => x.status), ['skipped_duplicate', 'posted']);
    assert.equal(posts(env).length, 1);
  });

  it('ignores forged markers: unsigned, wrong signature or signed for another merge request', async () => {
    const forged = [fingerprintMarker(A.id), fingerprintMarker(A.id, 'f'.repeat(32)), fingerprintMarker(A.id, markerMac(A.id, 'gitlab.example.com|acme/web!99'))];
    env.setRoutes([...defaultRoutes().map((x) => (x.path.includes('discussions') ? { ...x, out: [{ notes: forged.map((body) => ({ body })) }] } : x)), postRoute()]);
    const r = await server.ok('post_draft', post());
    assert.deepEqual(r.results.map((x) => x.status), ['posted']);
  });

  it('refuses when the head moved', async () => {
    env.setRoutes([...defaultRoutes().map((x, i) => (i === 0 ? { ...x, out: gitlabMr({ diff_refs: { base_sha: 'b', start_sha: 'c', head_sha: 'd'.repeat(40) } }) } : x)), postRoute()]);
    const r = await server.call('post_draft', post());
    assert.equal(r.data.code, 'head_changed');
    assert.equal(posts(env).length, 0);
  });

  it('stops posting when the head moves between two posts and reports head_changed for the rest', async () => {
    const MOVED = 'd'.repeat(40);
    const seq = [gitlabMr(), gitlabMr(), gitlabMr({ diff_refs: { base_sha: 'b', start_sha: 'c', head_sha: MOVED } })];
    env.setRoutes([{ ...defaultRoutes()[0], out: undefined, seq }, ...defaultRoutes().slice(1), postRoute()]);
    const r = await server.ok('post_draft', post({ findingIds: [A.id, B.id] }));
    assert.deepEqual(r.results, [{ findingId: A.id, status: 'posted', mode: 'inline' }, { findingId: B.id, status: 'failed', mode: 'inline', error: 'head_changed' }]);
    assert.equal(r.summary, '1 posted, 0 skipped as duplicates, 1 failed');
    assert.equal(posts(env).length, 1);
    assert.deepEqual(Object.keys(env.state().posted), [postedKey(A.id)]);
  });

  it('re-reads the head again before the MR-note fallback', async () => {
    const MOVED = 'd'.repeat(40);
    const seq = [gitlabMr(), gitlabMr(), gitlabMr({ diff_refs: { base_sha: 'b', start_sha: 'c', head_sha: MOVED } })];
    env.setRoutes([{ ...defaultRoutes()[0], out: undefined, seq }, ...defaultRoutes().slice(1), postRoute({ body: '"position"', fail: true, err: 'glab: 400 Bad Request' }), postRoute({ body: '^(?!.*"position")' })]);
    const r = await server.ok('post_draft', post({ findingIds: [A.id, B.id] }));
    assert.deepEqual(r.results.map((x) => [x.findingId, x.status, x.error]), [[A.id, 'failed', 'head_changed'], [B.id, 'failed', 'head_changed']]);
    assert.equal(posts(env).length, 1);
    assert.ok(JSON.parse(posts(env)[0].body).position);
    assert.deepEqual(env.state().posted, {});
  });

  it('reads the head once before each post when it does not move', async () => {
    await server.ok('post_draft', post({ findingIds: [A.id, B.id] }));
    const mrReads = env.glabLog().filter((l) => !l.method || l.method === 'GET').filter((l) => l.argv.at(-1) === MR_API);
    assert.equal(mrReads.length, 3);
  });

  it('serializes posting per merge request across drafts', async () => {
    const state = env.state();
    state.drafts['draft-2'] = { ...state.drafts['draft-1'], draftId: 'draft-2' };
    fs.writeFileSync(path.join(env.configDir, 'state.json'), JSON.stringify(state));
    env.setRoutes([...defaultRoutes(), postRoute({ delayMs: 300 })]);
    const [one, two] = await Promise.all([server.ok('post_draft', post()), server.ok('post_draft', post({ draftId: 'draft-2' }))]);
    assert.equal(posts(env).length, 1);
    assert.deepEqual([one.results[0].status, two.results[0].status].sort(), ['posted', 'skipped_duplicate']);
  });

  it('still reports a finding as posted when recording it fails, and carries on', async () => {
    fs.mkdirSync(path.join(env.configDir, 'state.json.tmp'));
    const r = await server.ok('post_draft', post({ findingIds: [A.id, B.id] }));
    assert.deepEqual(r.results, [
      { findingId: A.id, status: 'posted', mode: 'inline', recordFailed: true },
      { findingId: B.id, status: 'posted', mode: 'inline', recordFailed: true },
    ]);
    assert.equal(posts(env).length, 2);
  });

  it('returns one result per requested id even when a post throws', async () => {
    env.setRoutes([...defaultRoutes(), postRoute({ body: 'Alpha', fail: true, err: '500' }), postRoute()]);
    const ids = [A.id, 'invented', B.id];
    const r = await server.ok('post_draft', post({ findingIds: ids }));
    assert.deepEqual(r.results.map((x) => x.findingId), ids);
  });

  it('refuses when expectedHeadSha differs from the live head', async () => {
    const r = await server.call('post_draft', post({ expectedHeadSha: 'e'.repeat(40) }));
    assert.equal(r.data.code, 'head_changed');
    assert.equal(posts(env).length, 0);
  });

  it('refuses unless confirm is literally true', async () => {
    for (const confirm of [false, 'true', 1, undefined]) {
      const r = await server.call('post_draft', post({ confirm }));
      assert.equal(r.data.code, 'confirm_required');
    }
    assert.equal(env.glabLog().length, 0);
  });

  it('never posts findings that are unknown, excluded or from an unknown draft', async () => {
    await server.ok('save_draft', { draftId: 'draft-1', edits: [{ findingId: B.id, included: false }] });
    const r = await server.ok('post_draft', post({ findingIds: [B.id, 'invented'] }));
    assert.deepEqual(r.results.map((x) => [x.status, x.error]), [['failed', 'not_included'], ['failed', 'not_in_draft']]);
    assert.equal(posts(env).length, 0);
    assert.equal((await server.call('post_draft', post({ draftId: 'nope' }))).data.code, 'unknown_draft');
  });

  it('posts the stored edited comment, not text sent at post time', async () => {
    const saved = await server.ok('save_draft', { draftId: 'draft-1', edits: [{ findingId: A.id, comment: 'Edited wording for `total`.' }] });
    assert.deepEqual(saved, { draftId: 'draft-1', included: 2 });
    const r = await server.call('post_draft', { ...post(), comment: 'Injected text' });
    assert.equal(r.isError, false);
    const body = JSON.parse(posts(env)[0].body).body;
    assert.ok(body.includes('Edited wording'));
    assert.ok(!body.includes('Injected'));
  });

  it('neutralizes quick actions and mentions in edited comments and again at post time', async () => {
    await server.ok('save_draft', { draftId: 'draft-1', edits: [{ findingId: A.id, comment: 'Looks wrong.\n/approve\n  /merge @alice' }] });
    assert.doesNotMatch(env.state().drafts['draft-1'].findings[0].comment, /^\s*\//m);
    assert.doesNotMatch(env.state().drafts['draft-1'].findings[0].comment, /@alice/);
    const state = env.state();
    state.drafts['draft-1'].findings[1].comment = '/close\n@bob';
    fs.writeFileSync(path.join(env.configDir, 'state.json'), JSON.stringify(state));
    await server.ok('post_draft', post({ findingIds: [A.id, B.id] }));
    assert.equal(posts(env).length, 2);
    for (const p of posts(env)) {
      const { body } = JSON.parse(p.body);
      assert.doesNotMatch(body, /^\s*\//m);
      assert.doesNotMatch(body, /@[a-z]/);
      assert.match(body, /<!-- cra:fp=[0-9a-f]{16}:[0-9a-f]{32} -->$/);
    }
  });

  it('validates save_draft edits', async () => {
    assert.equal((await server.call('save_draft', { draftId: 'draft-1', edits: [{ findingId: 'zzz', included: false }] })).data.code, 'unknown_finding');
    assert.equal((await server.call('save_draft', { draftId: 'draft-1', edits: [{ findingId: A.id, comment: 'x'.repeat(4001) }] })).data.code, 'comment_invalid');
    assert.equal((await server.call('save_draft', { draftId: 'nope', edits: [] })).data.code, 'unknown_draft');
    const ok = await server.ok('save_draft', { draftId: 'draft-1', edits: [{ findingId: A.id, comment: 'x'.repeat(4000), included: false }] });
    assert.equal(ok.included, 1);
    assert.equal(env.state().drafts['draft-1'].findings[0].included, false);
  });

  it('scopes duplicate detection to host and merge request and ignores unscoped or bare entries from schema version 1', async () => {
    const state = env.state();
    state.posted = { [postedKey(A.id, 'gitlab.example.com|acme/web!99')]: { mode: 'inline' }, [postedKey(A.id, 'other.example.com|acme/web!7')]: { mode: 'inline' }, [`acme/web!7#${A.id}`]: { mode: 'inline' }, [B.id]: { mode: 'inline' } };
    fs.writeFileSync(path.join(env.configDir, 'state.json'), JSON.stringify(state));
    const r = await server.ok('post_draft', post({ findingIds: [A.id, B.id] }));
    assert.deepEqual(r.results.map((x) => x.status), ['posted', 'posted']);
    assert.ok(env.state().posted[postedKey(A.id)]);
  });

  it('keeps posted marks per host: the same project path on another host is not a duplicate, and its own mark is', async () => {
    const state = env.state();
    state.posted = { [postedKey(A.id, 'other.example.com|acme/web!7')]: { mode: 'inline' } };
    fs.writeFileSync(path.join(env.configDir, 'state.json'), JSON.stringify(state));
    assert.deepEqual((await server.ok('post_draft', post())).results.map((x) => x.status), ['posted']);
    assert.deepEqual(Object.keys(env.state().posted).sort(), [postedKey(A.id), postedKey(A.id, 'other.example.com|acme/web!7')].sort());
    assert.equal(env.state().schemaVersion, 2);
    assert.deepEqual((await server.ok('post_draft', post())).results.map((x) => x.status), ['skipped_duplicate']);
  });

  it('refuses before any write when the existing-comment scan was truncated', async () => {
    const page = Array.from({ length: 100 }, () => ({ notes: [] }));
    env.setRoutes([...defaultRoutes().map((x) => (x.path.includes('discussions') ? { ...x, out: page } : x)), postRoute()]);
    const r = await server.call('post_draft', post());
    assert.equal(r.data.code, 'scan_incomplete');
    assert.equal(posts(env).length, 0);
    assert.equal(env.state().posted[postedKey(A.id)], undefined);
  });

  it('rejects repeated finding ids before any write', async () => {
    const r = await server.call('post_draft', post({ findingIds: [A.id, B.id, A.id] }));
    assert.equal(r.data.code, 'invalid_argument');
    assert.equal(posts(env).length, 0);
    assert.equal(env.glabLog().length, 0);
  });

  it('prevents a double post across server restarts', async () => {
    await server.ok('post_draft', post());
    await server.stop();
    server = await startServer(env);
    const again = await server.ok('post_draft', post());
    assert.deepEqual(again.results.map((x) => x.status), ['skipped_duplicate']);
    assert.equal(posts(env).length, 1);
  });

  it('only runs allowlisted glab calls: reads of the known paths and the single discussions POST', async () => {
    await server.ok('post_draft', post({ findingIds: [A.id, B.id] }));
    const log = env.glabLog();
    assert.ok(log.length > 0);
    for (const l of log) {
      assertSafeGlabArgv(l.argv);
      if (l.method === 'POST') assert.ok(l.argv.includes(`${MR_API}/discussions`), l.argv.join(' '));
    }
    assert.equal(log.filter((l) => l.method === 'POST').length, 2);
    assert.throws(() => assertSafeGlabArgv(['api', '--method', 'POST', `${MR_API}/approve`, '--input', '-', '--header', 'Content-Type: application/json']));
    assert.throws(() => assertSafeGlabArgv(['api', '--method', 'PUT', `${MR_API}/merge`]));
    assert.throws(() => assertSafeGlabArgv(['api', 'projects/acme%2Fweb/merge_requests/7/notes']));
  });

  it('moves a damaged state file aside and reports state_corrupt instead of resetting silently', async () => {
    fs.writeFileSync(path.join(env.configDir, 'state.json'), '{not json');
    const r = await server.call('post_draft', post());
    assert.equal(r.data.code, 'state_corrupt');
    const aside = fs.readdirSync(env.configDir).filter((n) => n.startsWith('state.json.corrupt-'));
    assert.equal(aside.length, 1);
    assert.equal(fs.readFileSync(path.join(env.configDir, aside[0]), 'utf8'), '{not json');
    assert.equal((await server.call('post_draft', post())).data.code, 'unknown_draft');
  });

  it('does not treat prototype keys as drafts', async () => {
    for (const draftId of ['constructor', '__proto__', 'toString']) {
      assert.equal((await server.call('post_draft', post({ draftId }))).data.code, 'unknown_draft', draftId);
      assert.equal((await server.call('save_draft', { draftId, edits: [] })).data.code, 'unknown_draft', draftId);
    }
  });

  it('keeps one signing key with owner-only permissions across restarts', async () => {
    fs.rmSync(path.join(env.configDir, 'signing.key'));
    await server.ok('post_draft', post());
    const file = path.join(env.configDir, 'signing.key');
    const key = fs.readFileSync(file, 'utf8');
    assert.match(key, /^[0-9a-f]{64}$/);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const marker = JSON.parse(posts(env)[0].body).body.match(/cra:fp=([0-9a-f]+):([0-9a-f]+)/);
    assert.equal(marker[2], markerMac(marker[1], undefined, key));
    await server.stop();
    server = await startServer(env);
    const again = await server.ok('post_draft', post());
    assert.deepEqual(again.results.map((x) => x.status), ['skipped_duplicate']);
    assert.equal(fs.readFileSync(file, 'utf8'), key);
  });
});

describe('post_draft follow-up message', () => {
  let env;
  let server;
  const FOLLOW_FP = `f0${HEAD}`;
  const start = async (config = {}, routes = [postRoute()]) => {
    env = makeEnv({ config: { gitlabHost: 'gitlab.example.com', ...config } });
    seed(env);
    env.setRoutes([...defaultRoutes(), ...routes]);
    server = await startServer(env);
  };
  const followUps = () => posts(env).map((p) => JSON.parse(p.body)).filter((b) => !b.body.startsWith('**'));
  afterEach(async () => {
    await server.stop();
    env.cleanup();
  });

  it('posts one general note mentioning the author GitLab reports, after the review comments', async () => {
    await start();
    const r = await server.ok('post_draft', post({ findingIds: [A.id, B.id] }));
    assert.deepEqual(r.followUp, { status: 'posted', author: 'dev-a' });
    assert.equal(posts(env).length, 3);
    const note = JSON.parse(posts(env)[2].body);
    assert.equal(note.position, undefined);
    assert.ok(note.body.startsWith("Hi @dev-a, I've left some feedback for your consideration. Kindly review it"));
    assert.ok(note.body.includes(signed(FOLLOW_FP)));
    assert.equal(env.state().posted[postedKey(FOLLOW_FP)].mode, 'follow_up');
    posts(env).forEach((p) => assertSafeGlabArgv(p.argv));
  });

  it('uses the message saved in settings', async () => {
    await start({ followUpTemplate: 'Thanks @{{author_username}}, see my notes.' });
    assert.equal((await server.ok('post_draft', post())).followUp.status, 'posted');
    assert.ok(followUps()[0].body.startsWith('Thanks @dev-a, see my notes.\n\n<!-- cra:fp='));
  });

  it('sends nothing when it is turned off, and nothing when no review comment was posted', async () => {
    await start({ followUpEnabled: false });
    assert.deepEqual((await server.ok('post_draft', post())).followUp, { status: 'disabled' });
    assert.equal(posts(env).length, 1);
    await server.stop();
    env.cleanup();

    await start({}, [postRoute({ fail: true, err: 'glab: 500 Internal Server Error' })]);
    const r = await server.ok('post_draft', post());
    assert.deepEqual([r.results[0].status, r.followUp], ['failed', { status: 'not_needed' }]);
    assert.equal(followUps().length, 0);
  });

  it('sends the follow-up once: later posts, retries and a restart do not repeat it', async () => {
    await start();
    assert.equal((await server.ok('post_draft', post())).followUp.status, 'posted');
    assert.deepEqual((await server.ok('post_draft', post({ findingIds: [A.id, B.id] }))).followUp, { status: 'already_sent' });
    await server.stop();
    server = await startServer(env);
    assert.deepEqual((await server.ok('post_draft', post({ findingIds: [A.id, B.id] }))).followUp, { status: 'already_sent' });
    assert.equal(followUps().length, 1);
  });

  it('does not repeat a follow-up that is on GitLab but missing from local state', async () => {
    await start();
    env.setRoutes([{ path: `^${MR_API}/discussions\\?`, out: [{ notes: [{ body: `Hi ${signed(FOLLOW_FP)}` }] }] }, ...defaultRoutes(), postRoute()]);
    assert.deepEqual((await server.ok('post_draft', post())).followUp, { status: 'already_sent' });
    assert.equal(followUps().length, 0);
  });

  it('reports a failed follow-up apart from the comments, never reposts them, and sends it with the next posted comment', async () => {
    await start({}, [postRoute({ body: '"position"' }), postRoute({ fail: true, err: 'glab: 500 Internal Server Error private-detail' })]);
    const first = await server.ok('post_draft', post());
    assert.deepEqual(first.results, [{ findingId: A.id, status: 'posted', mode: 'inline' }]);
    assert.deepEqual(first.followUp, { status: 'failed' });
    assert.ok(!JSON.stringify(first).includes('private-detail'));

    env.setRoutes([...defaultRoutes(), postRoute()]);
    // The failed attempt itself is in the log, so count from here.
    const tried = followUps().length;
    assert.deepEqual((await server.ok('post_draft', post())).followUp, { status: 'not_needed' });
    assert.equal(followUps().length, tried);
    const next = await server.ok('post_draft', post({ findingIds: [A.id, B.id] }));
    assert.deepEqual(next.results.map((r) => r.status), ['skipped_duplicate', 'posted']);
    assert.deepEqual(next.followUp, { status: 'posted', author: 'dev-a' });
    assert.equal(followUps().length, tried + 1);
  });

  it('fails the follow-up, not the comments, when GitLab reports no usable author', async () => {
    await start();
    env.setRoutes([{ path: `^${MR_API}$`, out: gitlabMr({ author: null }) }, ...defaultRoutes(), postRoute()]);
    const r = await server.ok('post_draft', post());
    assert.deepEqual([r.results[0].status, r.followUp], ['posted', { status: 'failed' }]);
    assert.equal(followUps().length, 0);
  });
});

describe('post_draft failure reporting', () => {
  const parsed = { host: MR.host, projectPath: MR.projectPath, iid: MR.iid };
  const publisher = (finding, postDiscussion) => {
    const store = { getDraft: () => ({ draftId: 'draft-1', mr: MR, headSha: HEAD, findings: [finding] }), verifyMarker: () => false, signMarker: () => 's'.repeat(32), isPosted: () => false, markPosted() {} };
    const glab = { getAll: async () => ({ items: [], truncated: false }), postDiscussion };
    const mrs = { lookup: async () => parsed, fetchMr: async () => ({ mr: { headSha: HEAD }, diffRefs: { base_sha: 'b', start_sha: 'c', head_sha: HEAD } }) };
    return createPublisher({ store, glab, mrs });
  };
  const run = (p) => p.post({ draftId: 'draft-1', findingIds: [A.id], confirm: true, expectedHeadSha: HEAD });

  it('reports the mode that was attempted when a send throws', async () => {
    const boom = async () => { throw new Error('boom'); };
    assert.deepEqual((await run(publisher(A, boom))).results, [{ findingId: A.id, status: 'failed', mode: 'inline', error: 'post_failed' }]);
    assert.deepEqual((await run(publisher({ ...A, inline: false }, boom))).results, [{ findingId: A.id, status: 'failed', mode: 'mr_note', error: 'post_failed' }]);
    let calls = 0;
    const rejectThenBoom = async () => { if (calls++ === 0) return { ok: false, rejected: true }; throw new Error('boom'); };
    assert.deepEqual((await run(publisher(A, rejectThenBoom))).results, [{ findingId: A.id, status: 'failed', mode: 'mr_note', error: 'post_failed' }]);
  });
});
