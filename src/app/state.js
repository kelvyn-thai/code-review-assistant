export const REVIEW_STATUS = {
  not_reviewed: { label: 'Not reviewed', mark: '○' },
  reviewing: { label: 'Reviewing', mark: '◔' },
  draft_ready: { label: 'Draft ready', mark: '◑' },
  posted: { label: 'Posted', mark: '●' },
  partial: { label: 'Partial', mark: '◐' },
};

export const SEVERITY_ORDER = ['Critical', 'Major', 'Minor', 'Suggestion'];
export const RANGE_PRESETS = [
  { value: 'today', label: 'Today' },
  { value: '3d', label: 'Last 3 days' },
  { value: '7d', label: 'Last 7 days' },
  { value: 'custom', label: 'Custom' },
];

export const newSession = () => ({ phase: 'idle', stage: '', draft: null, selected: new Set(), results: new Map(), error: null, planned: null, outcome: null });

export const statusOf = (session) => {
  switch (session?.phase) {
    case 'running': return 'reviewing';
    case 'draft': return 'draft_ready';
    case 'posted': return 'posted';
    case 'partial': return 'partial';
    default: return 'not_reviewed';
  }
};

export const assigneesOf = (mrs) => [...new Set(mrs.flatMap((m) => m.assignees ?? []).filter(Boolean))].sort((a, b) => a.localeCompare(b));

export const filterByAssignee = (mrs, assignee) => (!assignee || assignee === 'all' ? mrs : mrs.filter((m) => (m.assignees ?? []).includes(assignee)));

export const mergeMrs = (current, incoming) => {
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()];
};

export const groupFindings = (findings) => ({
  main: findings.filter((f) => f.severity !== 'Suggestion'),
  suggestions: findings.filter((f) => f.severity === 'Suggestion'),
});

export const initialSelection = (findings) => new Set(findings.filter((f) => f.included !== false && f.severity !== 'Suggestion').map((f) => f.id));

export const isPosted = (session, id) => session.results.get(id)?.status === 'posted' || session.results.get(id)?.status === 'skipped_duplicate';

export const postableIds = (session) => (session.draft?.findings ?? []).filter((f) => session.selected.has(f.id) && !isPosted(session, f.id)).map((f) => f.id);

export function postSummary(session) {
  const ids = new Set(postableIds(session));
  const picked = (session.draft?.findings ?? []).filter((f) => ids.has(f.id));
  const inline = picked.filter((f) => f.inline).length;
  return { count: picked.length, inline, mrLevel: picked.length - inline };
}

export const editsFor = (session) => (session.draft?.findings ?? []).map((f) => ({ findingId: f.id, comment: f.comment, included: session.selected.has(f.id) }));

export function applyPostResults(session, results) {
  for (const r of results) session.results.set(r.findingId, r);
  const targets = (session.draft?.findings ?? []).filter((f) => session.selected.has(f.id));
  const done = targets.filter((f) => isPosted(session, f.id)).length;
  session.phase = done === targets.length && targets.length > 0 ? 'posted' : 'partial';
  return session.phase;
}

export const sameHead = (mr, headSha) => !mr?.headSha || !headSha || mr.headSha === headSha;

const ERROR_COPY = {
  server_not_connected: ['bridge_offline', 'The local bridge is not running.'],
  capability_disabled: ['bridge_offline', 'This view cannot reach the local bridge.'],
  held_export: ['bridge_offline', 'This view cannot reach the local bridge.'],
  not_granted: ['bridge_offline', 'This view cannot reach the local bridge.'],
  head_changed: ['head_changed', 'The merge request has new commits since this review ran.'],
  busy: ['busy', 'The bridge is already running another review. Try again when it finishes.'],
  wrong_host: ['wrong_host', 'This link points to a different GitLab host than the one configured in Settings.'],
  not_found: ['not_found', 'Merge request not found, or glab cannot read it.'],
  review_timeout: ['review_error', 'The review took longer than 12 minutes. It may still be running in the bridge.'],
  needs_reauth: ['reauth', 'Reconnect the connector in claude.ai Settings, then retry.'],
  approval_required: ['approval', 'Approve the connector call when Claude asks, then retry.'],
  cancelled: ['approval', 'The call was declined or cancelled.'],
};

export function describeError(e) {
  const code = e?.code ?? 'error';
  const known = ERROR_COPY[code];
  if (known) return { kind: known[0], code, message: known[1], detail: e?.message ?? '' };
  return { kind: 'review_error', code, message: e?.message || 'Something went wrong.', detail: '' };
}

export const dropNote = (draft) => {
  const parts = (draft?.dropped ?? []).filter((d) => d.count > 0).map((d) => `${d.count} ${d.reason}`);
  if (draft?.duplicatesSkipped) parts.push(`${draft.duplicatesSkipped} already commented`);
  return parts.length ? `Left out: ${parts.join(', ')}.` : '';
};

export const isSafeLink = (url) => typeof url === 'string' && /^https:\/\//.test(url);

export const fileLabel = (f) => (f.inline && f.file ? `${f.file}:${f.line}` : 'MR comment');

export const commentsText = (session) => (session.draft?.findings ?? []).filter((f) => session.selected.has(f.id)).map((f) => `${f.inline ? `${f.file}:${f.line}\n` : ''}${f.comment}`).join('\n\n---\n\n');

export function normalizePrefs(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const str = (v, max = 120) => (typeof v === 'string' ? v.slice(0, max) : '');
  return {
    channel: str(r.channel),
    range: RANGE_PRESETS.some((p) => p.value === r.range) ? r.range : '',
    assignee: str(r.assignee) || 'all',
  };
}

export const splitUrls = (text) => text.split(/\s+/).filter(Boolean);

export const parseExcluded = (text) => [...new Set(text.split(/[,\n]/).map((s) => s.trim()).filter(Boolean))];
