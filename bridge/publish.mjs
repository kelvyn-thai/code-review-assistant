import { commentBody, buildPosition } from '../src/core/post.js';
import { extractMarkers, fingerprint } from '../src/core/findings.js';
import { mrPath } from './glab.mjs';
import { BridgeError } from './proc.mjs';

export function createPublisher({ store, glab, mrs }) {
  const posting = new Set();

  async function post({ draftId, findingIds, confirm, expectedHeadSha }) {
    if (confirm !== true) throw new BridgeError('confirm_required', 'Posting requires confirm to be true');
    const draft = store.getDraft(draftId);
    if (!draft) throw new BridgeError('unknown_draft', 'No such draft');
    if (!Array.isArray(findingIds) || !findingIds.length) throw new BridgeError('invalid_argument', 'findingIds must list at least one finding');
    if (typeof expectedHeadSha !== 'string' || !expectedHeadSha) throw new BridgeError('invalid_argument', 'expectedHeadSha is required');
    if (posting.has(draftId)) throw new BridgeError('busy', 'This draft is already being posted');
    posting.add(draftId);
    try {
      const parsed = await mrs.lookup(draft.mr.url);
      const live = await mrs.fetchMr(parsed);
      if (live.mr.headSha !== expectedHeadSha || draft.headSha !== expectedHeadSha) throw new BridgeError('head_changed', 'The merge request has new commits since the review');

      const liveMarkers = new Set();
      try {
        const { items } = await glab.getAll(`${mrPath(parsed)}/discussions`, { host: parsed.host });
        for (const d of items) for (const n of d.notes || []) extractMarkers(n.body).forEach((m) => liveMarkers.add(m));
      } catch {
        throw new BridgeError('glab_failed', 'Existing discussions could not be read, so nothing was posted');
      }

      const results = [];
      for (const findingId of findingIds) {
        const finding = draft.findings.find((f) => f.id === findingId);
        if (!finding) { results.push({ findingId, status: 'failed', mode: 'inline', error: 'not_in_draft' }); continue; }
        const mode = finding.inline === false ? 'mr_note' : 'inline';
        if (!finding.included) { results.push({ findingId, status: 'failed', mode, error: 'not_included' }); continue; }
        const fp = fingerprint(finding);
        if (store.isPosted(fp) || liveMarkers.has(fp)) { results.push({ findingId, status: 'skipped_duplicate', mode }); continue; }

        const send = (payload) => glab.postDiscussion({ host: parsed.host, projectPath: parsed.projectPath, iid: parsed.iid, payload });
        let used = mode;
        let r = mode === 'inline'
          ? await send({ body: commentBody(finding, finding.comment), position: buildPosition(live.diffRefs, finding) })
          : null;
        if (!r || (!r.ok && r.rejected)) {
          used = 'mr_note';
          r = await send({ body: commentBody({ ...finding, inline: false }, finding.comment) });
        }
        if (r.ok) {
          store.markPosted(fp, { mrId: draft.mr.id, mode: used, discussionId: r.id });
          liveMarkers.add(fp);
          results.push({ findingId, status: 'posted', mode: used });
        } else {
          results.push({ findingId, status: 'failed', mode: used, error: 'post_failed' });
        }
      }
      const n = (s) => results.filter((r) => r.status === s).length;
      return { results, summary: `${n('posted')} posted, ${n('skipped_duplicate')} skipped as duplicates, ${n('failed')} failed` };
    } finally {
      posting.delete(draftId);
    }
  }

  return { post };
}
