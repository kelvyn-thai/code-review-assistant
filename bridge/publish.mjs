import { commentBody, buildPosition } from '../src/core/post.js';
import { fingerprint, verifiedFingerprints } from '../src/core/findings.js';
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

  async function post({ draftId, findingIds, confirm, expectedHeadSha }) {
    if (confirm !== true) throw new BridgeError('confirm_required', 'Posting requires confirm to be true');
    const draft = store.getDraft(draftId);
    if (!draft) throw new BridgeError('unknown_draft', 'No such draft');
    if (!Array.isArray(findingIds) || !findingIds.length) throw new BridgeError('invalid_argument', 'findingIds must list at least one finding');
    if (typeof expectedHeadSha !== 'string' || !expectedHeadSha) throw new BridgeError('invalid_argument', 'expectedHeadSha is required');
    if (posting.has(draftId)) throw new BridgeError('busy', 'This draft is already being posted');
    posting.add(draftId);
    try {
      return await withMrLock(draft.mr.id, () => postLocked({ draft, findingIds, expectedHeadSha }));
    } finally {
      posting.delete(draftId);
    }
  }

  async function postLocked({ draft, findingIds, expectedHeadSha }) {
    const parsed = await mrs.lookup(draft.mr.url);
    const live = await mrs.fetchMr(parsed);
    if (live.mr.headSha !== expectedHeadSha || draft.headSha !== expectedHeadSha) throw new BridgeError('head_changed', 'The merge request has new commits since the review');

    const scope = `${draft.mr.host}|${draft.mr.id}`;
    const verify = (fp, sig) => store.verifyMarker(scope, fp, sig);
    const liveMarkers = new Set();
    try {
      const { items } = await glab.getAll(`${mrPath(parsed)}/discussions`, { host: parsed.host });
      for (const d of items) for (const n of d.notes || []) verifiedFingerprints(n.body, verify).forEach((m) => liveMarkers.add(m));
    } catch {
      throw new BridgeError('glab_failed', 'Existing discussions could not be read, so nothing was posted');
    }

    const headMoved = async () => {
      try {
        return (await mrs.fetchMr(parsed)).mr.headSha !== expectedHeadSha;
      } catch {
        return true;
      }
    };
    const send = (payload) => glab.postDiscussion({ host: parsed.host, projectPath: parsed.projectPath, iid: parsed.iid, payload });
    let stopped = false;

    async function postOne(findingId) {
      const finding = draft.findings.find((f) => f.id === findingId);
      if (!finding) return { findingId, status: 'failed', mode: 'inline', error: 'not_in_draft' };
      const mode = finding.inline === false ? 'mr_note' : 'inline';
      if (stopped) return { findingId, status: 'failed', mode, error: 'head_changed' };
      if (!finding.included) return { findingId, status: 'failed', mode, error: 'not_included' };
      const fp = fingerprint(finding);
      if (store.isPosted(draft.mr.id, fp) || liveMarkers.has(fp)) return { findingId, status: 'skipped_duplicate', mode };

      const moved = async () => (stopped = await headMoved());
      if (await moved()) return { findingId, status: 'failed', mode, error: 'head_changed' };
      let used = mode;
      let r = mode === 'inline'
        ? await send({ body: commentBody(finding, finding.comment, store.signMarker(scope, fp)), position: buildPosition(live.diffRefs, finding) })
        : null;
      if (!r || (!r.ok && r.rejected)) {
        if (r && (await moved())) return { findingId, status: 'failed', mode, error: 'head_changed' };
        used = 'mr_note';
        r = await send({ body: commentBody({ ...finding, inline: false }, finding.comment, store.signMarker(scope, fp)) });
      }
      if (!r.ok) return { findingId, status: 'failed', mode: used, error: 'post_failed' };
      liveMarkers.add(fp);
      try {
        store.markPosted(draft.mr.id, fp, { mode: used, discussionId: r.id });
      } catch {
        return { findingId, status: 'posted', mode: used, recordFailed: true };
      }
      return { findingId, status: 'posted', mode: used };
    }

    const results = [];
    for (const findingId of findingIds) {
      try {
        results.push(await postOne(findingId));
      } catch {
        results.push({ findingId, status: 'failed', mode: 'inline', error: 'post_failed' });
      }
    }
    const n = (s) => results.filter((r) => r.status === s).length;
    return { results, summary: `${n('posted')} posted, ${n('skipped_duplicate')} skipped as duplicates, ${n('failed')} failed` };
  }

  return { post };
}
