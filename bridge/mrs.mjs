import { dedupeMrs, parseMrUrl } from '../src/core/mr-url.js';
import { parseUnifiedDiff } from '../src/core/diff.js';
import { slackThread } from '../src/core/follow-up.js';
import { BridgeError } from './proc.mjs';
import { mrPath } from './glab.mjs';

const toUnified = (c) => {
  const body = c.diff?.endsWith('\n') || !c.diff ? c.diff || '' : `${c.diff}\n`;
  return `diff --git a/${c.old_path} b/${c.new_path}\n--- ${c.new_file ? '/dev/null' : `a/${c.old_path}`}\n+++ ${c.deleted_file ? '/dev/null' : `b/${c.new_path}`}\n${body}`;
};

export function createMrs({ glab, store }) {
  const known = new Map();

  async function host() {
    const h = await glab.resolveHost();
    if (!h) throw new BridgeError('no_host', 'No GitLab host is configured and glab is not signed in');
    return h;
  }

  async function lookup(mrId) {
    if (typeof mrId !== 'string' || !mrId) throw new BridgeError('invalid_argument', 'mrId is required');
    const allowed = await host();
    const m = mrId.match(/^(.+)!(\d+)$/);
    const parsed = known.get(mrId) || parseMrUrl(mrId) || (m && parseMrUrl(['https:', '', allowed, m[1], '-', 'merge_requests', m[2]].join('/')));
    if (!parsed) throw new BridgeError('unknown_mr', 'That merge request id is not recognized');
    if (parsed.host !== allowed) throw new BridgeError('wrong_host', 'That merge request is not on the configured GitLab host');
    return parsed;
  }

  async function fetchMr(parsed) {
    const j = await glab.get(mrPath(parsed), { host: parsed.host });
    const diffRefs = j.diff_refs || {};
    const mr = {
      id: parsed.id, url: parsed.url, host: parsed.host, projectPath: parsed.projectPath, iid: parsed.iid,
      projectId: Number.isInteger(j.project_id) ? j.project_id : null,
      title: String(j.title ?? ''), author: j.author?.username ?? '', authorName: String(j.author?.name ?? ''), assignees: (j.assignees || []).map((a) => a.username),
      sourceBranch: j.source_branch ?? '', targetBranch: j.target_branch ?? '', state: j.state ?? '',
      draft: Boolean(j.draft ?? j.work_in_progress), headSha: diffRefs.head_sha || j.sha || '',
    };
    return { mr, diffRefs: { base_sha: diffRefs.base_sha, start_sha: diffRefs.start_sha, head_sha: mr.headSha }, description: String(j.description ?? '') };
  }

  // History is kept per signed-in GitLab account, host, project id and merge request, then per head commit.
  const reviewKey = (account, mr) => (account && mr.projectId != null ? `${account}|${mr.host}|${mr.projectId}!${mr.iid}` : null);

  function reviewOf(account, mr) {
    const key = reviewKey(account, mr);
    const shas = key ? store.getReviews(key) : null;
    if (!shas) return { status: 'new' };
    if (!Object.hasOwn(shas, mr.headSha)) return { status: 'updated' };
    // A hand-edited entry may hold anything; it still counts as reviewed.
    const { notify, slack } = shas[mr.headSha] ?? {};
    return { key, status: 'reviewed', notify, ...(slackThread(slack) ? { slack: slackThread(slack) } : {}) };
  }

  async function resolve(urls) {
    if (!Array.isArray(urls)) throw new BridgeError('invalid_argument', 'urls must be an array');
    const errors = [];
    const parsed = [];
    for (const url of urls) {
      const p = typeof url === 'string' ? parseMrUrl(url) : null;
      if (p) parsed.push(p);
      else errors.push({ url: String(url), code: 'invalid_url' });
    }
    if (!parsed.length) return { mrs: [], errors };
    const allowed = await host();
    const onHost = [];
    for (const p of dedupeMrs(parsed)) {
      if (p.host === allowed) onHost.push(p);
      else errors.push({ url: p.url, code: 'wrong_host' });
    }
    const mrs = [];
    const account = onHost.length ? await glab.currentUser(allowed) : '';
    for (const p of onHost) {
      try {
        const { mr } = await fetchMr(p);
        mrs.push({ ...mr, review: reviewOf(account, mr) });
        known.set(p.id, p);
      } catch (e) {
        errors.push({ url: p.url, code: e.code || 'glab_failed' });
      }
    }
    return { mrs, errors };
  }

  async function fetchDiff(parsed) {
    const maxBytes = store.getConfig().maxDiffKb * 1024;
    const { items, truncated } = await glab.getAll(`${mrPath(parsed)}/diffs`, { host: parsed.host, maxBytes });
    const text = items.map(toUnified).join('');
    return { text, files: parseUnifiedDiff(text), truncated, maxKb: maxBytes / 1024 };
  }

  return { lookup, fetchMr, fetchDiff, resolve, host, reviewKey };
}
