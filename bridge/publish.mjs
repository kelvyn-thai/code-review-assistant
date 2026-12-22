import { commentBody, buildPosition } from '../src/core/post.js';
import { fingerprint, verifiedFingerprints } from '../src/core/findings.js';
import { slackThread } from '../src/core/follow-up.js';
import { mrPath } from './glab.mjs';
import { BridgeError } from './proc.mjs';

export function createPublisher({ store, glab, mrs }) {
  const posting = new Set();
  const mrTails = new Map();

  async function withMrLock(mrId, fn) {
    const run = (mrTails.get(mrId) ?? Promise.resolve()).then(fn);
    const tail = run.catch(() => {});
    mrTails.set(mrId, tail);
    try {
      return await run;
    } finally {
      if (mrTails.get(mrId) === tail) mrTails.delete(mrId);
    }
  }

  async function post({ draftId, findingIds, confirm, expectedHeadSha, slack }) {
    if (confirm !== true) throw new BridgeError('confirm_required', 'Posting requires confirm to be true');
    const draft = store.getDraft(draftId);
    if (!draft) throw new BridgeError('unknown_draft', 'No such draft');
    if (!Array.isArray(findingIds) || !findingIds.length) throw new BridgeError('invalid_argument', 'findingIds must list at least one finding');
    if (new Set(findingIds).size !== findingIds.length) throw new BridgeError('invalid_argument', 'findingIds must not repeat a finding');
    if (typeof expectedHeadSha !== 'string' || !expectedHeadSha) throw new BridgeError('invalid_argument', 'expectedHeadSha is required');
    if (posting.has(draftId)) throw new BridgeError('busy', 'This draft is already being posted');
    posting.add(draftId);
    try {
      return await withMrLock(draft.mr.id, () => postLocked({ draft, findingIds, expectedHeadSha, slack }));
    } finally {
      posting.delete(draftId);
    }
  }

  async function postLocked({ draft, findingIds, expectedHeadSha, slack }) {
    const parsed = await mrs.lookup(draft.mr.url);
    const live = await mrs.fetchMr(parsed);
    if (live.mr.headSha !== expectedHeadSha || draft.headSha !== expectedHeadSha) throw new BridgeError('head_changed', 'The merge request has new commits since the review');
    // Without a history key the review could not be recorded, and the same work could be sent twice.
    const reviewKey = /^[0-9a-f]{7,64}$/.test(expectedHeadSha) ? mrs.reviewKey(await glab.currentUser(parsed.host), live.mr) : null;
    if (!reviewKey) throw new BridgeError('glab_failed', 'The signed-in GitLab account or the merge request commit could not be read, so nothing was posted');

    const scope = `${draft.mr.host}|${draft.mr.id}`;
    const verify = (fp, sig) => store.verifyMarker(scope, fp, sig);
    const liveMarkers = new Set();
    let scanIncomplete = false;
    try {
      const { items, truncated } = await glab.getAll(`${mrPath(parsed)}/discussions`, { host: parsed.host });
      if (truncated) scanIncomplete = true;
      for (const d of items) for (const n of d.notes || []) verifiedFingerprints(n.body, verify).forEach((m) => liveMarkers.add(m));
    } catch {
      throw new BridgeError('glab_failed', 'Existing discussions could not be read, so nothing was posted');
    }
    if (scanIncomplete) throw new BridgeError('scan_incomplete', 'Too many existing comments to check for duplicates, so nothing was posted');

    const headMoved = async () => {
      try {
        return (await mrs.fetchMr(parsed)).mr.headSha !== expectedHeadSha;
      } catch {
        return true;
      }
    };
    const send = (payload) => glab.postDiscussion({ host: parsed.host, projectPath: parsed.projectPath, iid: parsed.iid, payload });
    let stopped = false;

    async function postOne(findingId, attempt) {
      const finding = draft.findings.find((f) => f.id === findingId);
      if (!finding) return { findingId, status: 'failed', mode: 'inline', error: 'not_in_draft' };
      const mode = finding.inline === false ? 'mr_note' : 'inline';
      attempt.mode = mode;
      if (stopped) return { findingId, status: 'failed', mode, error: 'head_changed' };
      if (!finding.included) return { findingId, status: 'failed', mode, error: 'not_included' };
      const fp = fingerprint(finding);
      if (store.isPosted(scope, fp) || liveMarkers.has(fp)) return { findingId, status: 'skipped_duplicate', mode };

      const moved = async () => (stopped = await headMoved());
      if (await moved()) return { findingId, status: 'failed', mode, error: 'head_changed' };
      let used = mode;
      let r = mode === 'inline'
        ? await send({ body: commentBody(finding, finding.comment, store.signMarker(scope, fp)), position: buildPosition(live.diffRefs, finding) })
        : null;
      if (!r || (!r.ok && r.rejected)) {
        if (r && (await moved())) return { findingId, status: 'failed', mode, error: 'head_changed' };
        used = 'mr_note';
        attempt.mode = used;
        r = await send({ body: commentBody({ ...finding, inline: false }, finding.comment, store.signMarker(scope, fp)) });
      }
      if (!r.ok) return { findingId, status: 'failed', mode: used, error: 'post_failed' };
      liveMarkers.add(fp);
      try {
        store.markPosted(scope, fp, { mode: used, discussionId: r.id });
      } catch {
        return { findingId, status: 'posted', mode: used, recordFailed: true };
      }
      return { findingId, status: 'posted', mode: used };
    }

    const results = [];
    for (const findingId of findingIds) {
      const attempt = { mode: 'inline' };
      try {
        results.push(await postOne(findingId, attempt));
      } catch {
        results.push({ findingId, status: 'failed', mode: attempt.mode, error: 'post_failed' });
      }
    }
    const n = (s) => results.filter((r) => r.status === s).length;
    const summary = `${n('posted')} posted, ${n('skipped_duplicate')} skipped as duplicates, ${n('failed')} failed`;
    // Reviewed means every comment asked for is on GitLab. A partial post leaves the history untouched.
    if (!results.every((r) => r.status === 'posted' || r.status === 'skipped_duplicate')) return { results, summary, review: null };
    try {
      const fp = `f0${expectedHeadSha}`;
      const before = store.getReviews(reviewKey);
      const prior = before && Object.hasOwn(before, expectedHeadSha) ? before[expectedHeadSha] : null;
      // 1.4.0 posted the follow-up as a GitLab comment; a commit that got one is not notified again.
      const sent = prior?.notify === 'sent' || store.isPosted(scope, fp) || liveMarkers.has(fp);
      const notify = sent ? 'sent' : store.getConfig().followUpEnabled ? 'pending' : 'off';
      const thread = slackThread(slack) ?? slackThread(prior?.slack);
      store.markReviewed(reviewKey, expectedHeadSha, { notify, ...(thread ? { slack: thread } : {}) });
      return { results, summary, review: { key: reviewKey, status: 'reviewed', notify, ...(thread ? { slack: thread } : {}) } };
    } catch {
      return { results, summary, review: null, recordFailed: true };
    }
  }

  return { post };
}
