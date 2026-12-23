// Demo runtime: fakes window.claude with SYNTHETIC data so the page runs in a plain browser.
// Scenarios via URL hash or query: #docs-only, #offline, #slack-missing, #slack-unverified, #head-changed, #follow-up-failure, #owner-unknown, #history, #old-bridge, #stale-head, #partial-failure, #review-error, #post-error.
// Never talks to a connector, to GitLab or to Claude.
(() => {
  const scenario = (location.hash.slice(1) || new URLSearchParams(location.search).get('scenario') || '').toLowerCase();
  const docs = new Map();
  const nowSec = Math.floor(Date.now() / 1000);
  const HOST = 'gitlab.example.com';
  const BASE = 'https://gitlab.example.com';
  const MRS = {
    1537: { projectPath: 'acme/dashboard', title: 'Exclude tooling from test discovery', author: 'dana.reyes', authorName: 'Dana Reyes', assignees: ['Sam Okoye'], sourceBranch: 'chore/exclude-tooling-tests', targetBranch: 'main' },
    1538: { projectPath: 'acme/dashboard', title: 'Refine CI configuration', author: 'Sam Okoye', assignees: ['Dana Reyes'], sourceBranch: 'ci/refine-pipeline', targetBranch: 'main' },
    624: { projectPath: 'acme/portal', title: 'Fix empty state', author: 'lee.tran', authorName: 'Lee Tran', assignees: ['Sam Okoye', 'Lee Tran'], sourceBranch: 'fix/empty-state', targetBranch: 'develop' },
    9999: { projectPath: 'acme/design-system-components-library', title: 'Refactor the extremely long named customer onboarding workflow validation module so that every optional field supports pagination', author: 'Alexandria-Montgomery Featherstone-Haugh', assignees: [], sourceBranch: 'feature/a-really-long-branch-name-that-keeps-going-and-going-for-layout-checks', targetBranch: 'main' },
  };
  let headSha = 'a1b2c3d';
  let polls = 0;
  let cancelled = false;
  let postCalls = 0;
  let slackSends = 0;
  // stale-head: the author pushed after the list was read, so the review runs on a newer commit than the row shows.
  const draftSha = () => (scenario === 'stale-head' ? 'b2c3d4e' : headSha);
  let draftMr = 'acme/dashboard!1537';
  // Review history as the bridge keeps it: merge request id -> head sha -> { notify, slack }.
  const history = scenario === 'history' ? { 'acme/dashboard!1538': { a1b2c3d: { notify: 'sent' } }, 'acme/portal!624': { '0ld5ha1': { notify: 'sent' } } } : {};
  const reviewOf = (id) => (history[id]?.[headSha] ? { key: id, status: 'reviewed', ...history[id][headSha] } : { status: history[id] ? 'updated' : 'new' });
  let config = { gitlabHost: HOST, defaultProfile: 'frontend', defaultRange: '3d', excludedSkills: [], extraSkills: [], maxDiffKb: 200, reviewBudgetUsd: 1, followUpEnabled: true, followUpTemplate: "Hi {{owner}}, I've left some friendly feedback on your MR. Kindly review it when you have a chance. Thank you!" };

  const channels = [
    { id: 'C0123456789', name: 'team-reviews' },
    { id: 'C0123456790', name: 'a-very-long-channel-name-used-to-check-select-width-on-small-screens' },
  ];
  const slackMessages = () => ({ messages: [
    { ts: `${nowSec - 3600}.000100`, user: 'U0DANA00001', user_name: 'Dana Reyes', text: `Please review <${BASE}/acme/dashboard/-/merge_requests/1537|!1537> when you can` },
    { ts: `${nowSec - 7200}.000200`, user: 'U0SAM000002', user_name: 'Sam Okoye', text: `Two more: ${BASE}/acme/dashboard/-/merge_requests/1538 and ${BASE}/acme/portal/-/merge_requests/624/diffs.` },
    { ts: `${nowSec - 86400 * 30}.000300`, user: 'U0LEE000003', user_name: 'Lee Tran', text: `Old one ${BASE}/acme/portal/-/merge_requests/1` },
  ] });

  const ok = (payload) => ({ payload, content: [{ type: 'text', text: JSON.stringify(payload) }] });
  const fail = (code, message) => ({ isError: true, content: [{ type: 'text', text: JSON.stringify({ code, message }) }] });
  const mrOf = (host, path, iid) => {
    // Any number under acme/bulk resolves, so a long list can be pasted to try paging.
    const known = MRS[iid] ?? (path === 'acme/bulk' ? { projectPath: path, title: `Synthetic merge request ${iid}`, author: 'sam.okoye', authorName: 'Sam Okoye', assignees: iid % 2 ? ['Dana Reyes'] : [], sourceBranch: `feature/change-${iid}`, targetBranch: 'main' } : null);
    return known && known.projectPath === path ? { id: `${path}!${iid}`, url: `${BASE}/${path}/-/merge_requests/${iid}`, host, iid, state: 'opened', draft: false, headSha, ...known, review: reviewOf(`${path}!${iid}`) } : null;
  };

  const findings = () => [
    { id: 'f1', severity: 'Major', file: 'src/config.ts', line: 28, inline: true, included: true, skill: 'review-codes-code-quality', issue: 'The tooling folder is still picked up by test discovery.', recommendation: 'Exclude it in the test config.', evidence: "include: ['**/*.test.ts', 'tools/**']", comment: 'This glob still matches `tools/`, so tooling scripts run as tests. Drop `tools/**` from `include` or add it to `exclude`.' },
    { id: 'f2', severity: 'Minor', file: 'src/hooks/useItems.ts', line: 42, inline: true, included: true, skill: 'review-codes-frontend-engineering', issue: 'Effect derives state.', recommendation: 'Compute during render.', evidence: 'useEffect(() => setVisible(items.filter(isVisible)), [items])', comment: 'This effect only derives `visible` from `items`. Compute it during render, or use `useMemo`, so the list does not render twice.', originalComment: 'Effect derives state from props. This causes an extra render. Compute `visible` from `items` during render instead, or use `useMemo`.' },
    { id: 'f3', severity: 'Suggestion', file: '', line: 0, inline: false, included: false, skill: 'review-codes-code-quality', issue: 'Name the constant.', recommendation: 'Extract it.', evidence: 'const LIMIT = 50 // repeated in three files', comment: 'Consider one shared `PAGE_LIMIT` constant. The value 50 appears in three files.' },
  ];

  const bridge = {
    bridge_status: () => ok({ version: document.getElementById('app-version')?.textContent.replace(/^v/, '') || '1.1.0', glabAuthenticated: true, gitlabHost: HOST, claudeAvailable: true, claudeAccount: { loggedIn: true, authMethod: 'claude.ai', orgName: 'Synthetic Org' }, configDir: 'default', config, ...(scenario === 'old-bridge' ? {} : { followUp: 'slack' }) }),
    get_config: () => ok(config),
    save_config: ({ config: next }) => {
      const host = String(next.gitlabHost ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
      if (host && host !== HOST && host !== 'other.example.com') return fail('host_not_signed_in', 'glab is not signed in to this host');
      config = { ...config, ...next, gitlabHost: host || HOST };
      return ok(config);
    },
    resolve_mrs: ({ urls }) => {
      const mrs = [];
      const errors = [];
      for (const url of urls) {
        const m = /^https:\/\/([^/]+)\/(.+?)\/-\/merge_requests\/(\d+)/.exec(url);
        const mr = m && m[1] === HOST ? mrOf(m[1], m[2], Number(m[3])) : null;
        if (mr) mrs.push(mr);
        else errors.push({ url, code: m && m[1] !== HOST ? 'wrong_host' : 'not_found' });
      }
      return ok({ mrs, errors });
    },
    discover_skills: () => ok({ review: [{ name: 'review-codes-code-quality', description: 'Quality review' }, { name: 'review-codes-security', description: 'Security review' }], humanize: [{ name: 'humanizer' }], missing: [] }),
    plan_review: ({ mrId }) => scenario === 'docs-only' && mrId === 'acme/dashboard!1537' ? ok({ mr: {}, files: [{ path: 'README.md', added: 2, deleted: 0, status: 'modified' }], selected: [], skipped: [{ skill: 'all review skills', reason: 'no source files changed' }] }) : ok({ mr: {}, files: [{ path: 'src/config.ts', added: 3, deleted: 1, status: 'modified' }], selected: [{ skill: 'review-codes-code-quality', reason: 'Always included' }, { skill: 'review-codes-frontend-engineering', reason: 'TypeScript and React files changed' }], skipped: [{ skill: 'review-codes-security', reason: 'No auth or input handling changes' }] }),
    review_start: ({ mrId }) => { draftMr = mrId; polls = 0; cancelled = false; return ok({ jobId: 'job-1' }); },
    review_status: ({ jobId } = {}) => {
      if (!jobId) return ok({ state: 'idle' });
      if (cancelled) return ok({ state: 'cancelled' });
      polls += 1;
      if (scenario === 'review-error') return ok({ state: 'error', stage: 'review', error: { code: 'claude_failed', message: 'The review model run failed' } });
      if (polls < 3) return ok({ state: 'running', stage: ['diff', 'review', 'humanize'][polls - 1] });
      return ok({ state: 'done', stage: 'done', result: { draftId: 'draft-1', headSha: draftSha(), findings: findings(), dropped: [{ reason: 'unrelated to the diff', count: 1 }], duplicatesSkipped: 1, skillsRun: ['review-codes-code-quality'], limitations: [], coverage: { skills: [
        { skill: 'review-codes-code-quality', files: ['src/config.ts'], loaded: ['SKILL.md'], missing: [], findings: 3, error: '', ms: 74000,
          checks: [{ file: 'src/config.ts', rule: 'Naming', outcome: 'PASS', note: 'Names follow the repository style.' }, { file: 'src/config.ts', rule: 'Glob patterns', outcome: 'FAIL', note: 'The glob also matches tooling.' }],
          excluded: [{ kind: 'validation', file: 'src/config.ts', line: 3, rule: 'Dead code', reason: 'unrelated to the diff' }] },
        { skill: 'review-codes-frontend-engineering', files: ['src/config.ts'], loaded: ['SKILL.md', 'references/architecture.md'], missing: [], findings: 0, error: '', ms: 52000,
          checks: [{ file: 'src/config.ts', rule: 'State ownership', outcome: 'NOT_APPLICABLE', note: 'The file holds configuration only.' }, { file: 'src/config.ts', rule: 'Module boundaries', outcome: 'NOT_VERIFIED', note: 'The importing module was not available.' }],
          excluded: [] },
      ] } } });
    },
    review_cancel: () => { cancelled = true; return ok({ state: 'cancelled' }); },
    save_draft: ({ draftId, edits }) => ok({ draftId, included: edits.filter((e) => e.included).length }),
    post_draft: ({ findingIds, slack: thread }) => {
      postCalls += 1;
      if (scenario === 'post-error' && postCalls === 1) return fail('internal', 'Unexpected bridge error');
      if (scenario === 'head-changed' && postCalls === 1) { headSha = 'e4f5a6b'; return fail('head_changed', 'The merge request head changed.'); }
      const results = findingIds.map((id, i) => {
        if (scenario === 'partial-failure' && postCalls === 1) return i === 0 ? { findingId: id, status: 'posted', mode: 'inline' } : i === 1 ? { findingId: id, status: 'failed', mode: 'inline', error: 'post_failed' } : { findingId: id, status: 'skipped_duplicate', mode: 'mr_note' };
        return { findingId: id, status: 'posted', mode: id === 'f3' ? 'mr_note' : 'inline' };
      });
      if (!results.every((r) => r.status !== 'failed')) return ok({ results, summary: `${results.length} processed`, review: null });
      const id = draftMr;
      const sha = draftSha();
      const notify = history[id]?.[sha]?.notify === 'sent' ? 'sent' : config.followUpEnabled ? 'pending' : 'off';
      history[id] = { ...history[id], [sha]: { notify, ...(thread ? { slack: thread } : {}) } };
      return ok({ results, summary: `${results.length} processed`, review: { key: id, status: 'reviewed', ...history[id][sha] } });
    },
    mark_notified: ({ reviewKey, headSha: sha }) => {
      if (!history[reviewKey]?.[sha]) return fail('unknown_review', 'No recorded review for that merge request commit');
      history[reviewKey][sha].notify = 'sent';
      return ok({ notify: 'sent' });
    },
  };

  const slack = {
    slack_list_user_channels: () => ok({ channels }),
    slack_read_channel: () => (scenario === 'slack-unverified' ? ok({ weird: 42 }) : ok(slackMessages())),
    slack_search_users: ({ query }) => ok({ results: scenario === 'owner-unknown' ? 'No users found.' : `${query} (U0FOUND0009)` }),
    slack_send_message: (input) => {
      slackSends += 1;
      if (scenario === 'follow-up-failure' && slackSends === 1) return fail('upstream_error', 'Slack did not accept the message');
      window.__slackSent.push(input);
      return ok({ ok: true });
    },
  };
  const servers = { 'host:cra-bridge': bridge, Slack: slack };
  const BRIDGE_WRITES = ['save_config', 'review_start', 'review_cancel', 'save_draft', 'post_draft', 'mark_notified'];
  const schemas = {
    slack_list_user_channels: { type: 'object', properties: { limit: { type: 'number' }, exclude_archived: { type: 'boolean' }, cursor: { type: 'string' } }, required: [] },
    slack_read_channel: { type: 'object', properties: { channel_id: { type: 'string' }, oldest: { type: 'string' }, latest: { type: 'string' }, limit: { type: 'number' }, cursor: { type: 'string' } }, required: ['channel_id'] },
  };

  window.__calls = [];
  window.__slackSent = [];
  const mcp = {
    listTools: async () => ({ servers: [...(scenario === 'slack-missing' ? [] : [{ server: 'Slack', authStatus: 'connected', tools: Object.keys(slack).map((name) => ({ name })) }]), ...(scenario === 'offline' ? [] : [{ server: 'host:cra-bridge', authStatus: 'connected', tools: Object.keys(bridge).map((name) => ({ name, annotations: { readOnlyHint: !BRIDGE_WRITES.includes(name) } })) }])] }),
    describeTool: async (server, name) => {
      if (!schemas[name]) throw Object.assign(new Error('no schema'), { code: 'bad_request' });
      return { name, description: 'Synthetic demo tool.', annotations: { readOnlyHint: true, destructiveHint: false }, inputSchema: schemas[name] };
    },
    callTool: async (server, tool, input) => {
      window.__calls.push(`${server}/${tool}`);
      if (server === 'host:cra-bridge' && scenario === 'offline') throw Object.assign(new Error('No local server named cra-bridge is running'), { code: 'server_not_connected' });
      if (server === 'Slack' && scenario === 'slack-missing') throw Object.assign(new Error('Slack is not connected'), { code: 'server_not_connected' });
      await new Promise((r) => setTimeout(r, 150));
      return servers[server][tool](input || {});
    },
  };
  const db = { doc: (p) => ({ get: async () => ({ exists: docs.has(p), data: () => docs.get(p) }), set: async (v) => docs.set(p, v), delete: async () => docs.delete(p) }) };
  window.__capabilityUses = [];
  window.__saved = [];
  const downloads = { save: async (file) => { window.__saved.push(file); return { status: 'saved' }; } };
  window.claude = { use: async (n) => (window.__capabilityUses.push(n), { mcp, db, downloads, user: { id: async () => 'demo-user' } }[n]) };
})();
