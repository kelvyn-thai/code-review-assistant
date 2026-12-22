import { ToolError } from './connector.js';

export const BRIDGE = 'host:cra-bridge';
export const POLL_INTERVAL_MS = 5000;
const RATE_LIMIT_WAITS_MS = [10_000, 20_000, 40_000];
export const POLL_CAP_MS = 12 * 60 * 1000;

const OFFLINE_CODES = new Set(['server_not_connected', 'capability_disabled', 'held_export', 'not_granted']);

export const isBridgeOffline = (e) => OFFLINE_CODES.has(e?.code);

export function bridgeClient(call) {
  return {
    status: () => call('host:cra-bridge', 'bridge_status', {}),
    getConfig: () => call('host:cra-bridge', 'get_config', {}),
    saveConfig: (config) => call('host:cra-bridge', 'save_config', { config }),
    resolveMrs: (urls) => call('host:cra-bridge', 'resolve_mrs', { urls }),
    discoverSkills: () => call('host:cra-bridge', 'discover_skills', {}),
    planReview: (mrId, profile) => call('host:cra-bridge', 'plan_review', profile ? { mrId, profile } : { mrId }),
    reviewStart: (mrId, profile, skills) => call('host:cra-bridge', 'review_start', { mrId, ...(profile ? { profile } : {}), ...(skills?.length ? { skills } : {}) }),
    reviewStatus: (jobId) => call('host:cra-bridge', 'review_status', jobId ? { jobId } : {}),
    reviewCancel: (jobId) => call('host:cra-bridge', 'review_cancel', { jobId }),
    saveDraft: (draftId, edits) => call('host:cra-bridge', 'save_draft', { draftId, edits }),
    postDraft: (draftId, findingIds, expectedHeadSha, slack) => call('host:cra-bridge', 'post_draft', { draftId, findingIds, confirm: true, expectedHeadSha, ...(slack ? { slack } : {}) }),
    markNotified: (reviewKey, headSha) => call('host:cra-bridge', 'mark_notified', { reviewKey, headSha }),
  };
}

const realSleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(new ToolError('cancelled', 'Review polling stopped')); }, { once: true });
});

export async function pollReview(bridge, jobId, { onStage, sleep = realSleep, now = Date.now, intervalMs = POLL_INTERVAL_MS, capMs = POLL_CAP_MS, signal } = {}) {
  const started = now();
  let limited = 0;
  for (;;) {
    let s;
    try {
      s = await bridge.reviewStatus(jobId);
      limited = 0;
    } catch (e) {
      if (e?.code !== 'rate_limited' || limited >= RATE_LIMIT_WAITS_MS.length) throw e;
      await sleep(RATE_LIMIT_WAITS_MS[limited++], signal);
      continue;
    }
    if (s?.state === 'done') return s.result;
    if (s?.state === 'error') throw new ToolError(s.error?.code ?? 'review_failed', typeof s.error === 'string' ? s.error : s.error?.message ?? 'Review failed');
    if (s?.state === 'cancelled') throw new ToolError('review_cancelled', 'Review cancelled');
    if (s?.state !== 'running') throw new ToolError('unexpected_status', 'The bridge returned an unknown review status');
    onStage?.(s.stage ?? 'running', s);
    if (now() - started >= capMs) throw new ToolError('review_timeout', 'The review is still running after 12 minutes');
    await sleep(intervalMs, signal);
  }
}
