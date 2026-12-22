import { checkProfile, MAX_COMMENT } from './review.mjs';
import { normalizeConfig } from '../src/core/config.js';
import { neutralizeQuickActions } from '../src/core/post.js';
import { selectSkills } from '../src/core/skills.js';
import { BridgeError } from './proc.mjs';

const obj = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const str = { type: 'string' };
const strs = { type: 'array', items: str };
// Hosts skip the per-call approval only for tools that declare readOnlyHint true. Never mark a tool that writes.
const READ = { readOnlyHint: true };
const WRITE = { readOnlyHint: false };

export function createTools({ version, store, glab, claude, mrs, review, publisher, discover }) {
  const tools = {
    bridge_status: {
      description: 'Bridge version, glab sign-in, GitLab host, claude availability, the claude account headless runs use, and config.', annotations: READ,
      inputSchema: obj(),
      run: async () => ({
        version, glabAuthenticated: await glab.authenticated(), gitlabHost: await glab.resolveHost(),
        claudeAvailable: await claude.available(), claudeAccount: await claude.account(),
        configDir: process.env.CLAUDE_CONFIG_DIR ? 'custom' : 'default', config: store.getConfig(),
        // The page refuses to post through a bridge without this: 1.4.0 would add the follow-up as a GitLab comment.
        followUp: 'slack',
      }),
    },
    get_config: { description: 'Read the saved configuration.', annotations: READ, inputSchema: obj(), run: async () => store.getConfig() },
    save_config: {
      description: 'Validate and save the configuration.', annotations: WRITE,
      inputSchema: obj({ config: { type: 'object' } }, ['config']),
      run: async ({ config }) => {
        if (!config || typeof config !== 'object') throw new BridgeError('invalid_argument', 'config is required');
        const { gitlabHost } = normalizeConfig(config);
        if (gitlabHost && !(await glab.signedInHosts()).includes(gitlabHost)) throw new BridgeError('host_not_signed_in', 'glab is not signed in to that GitLab host');
        return store.saveConfig(config);
      },
    },
    resolve_mrs: {
      description: 'Look up merge requests from GitLab URLs on the configured host.', annotations: READ,
      inputSchema: obj({ urls: strs }, ['urls']),
      run: ({ urls }) => mrs.resolve(urls),
    },
    discover_skills: { description: 'List installed review and humanize skills.', annotations: READ, inputSchema: obj(), run: async () => discover() },
    plan_review: {
      description: 'Show the changed files and which review skills would run.', annotations: READ,
      inputSchema: obj({ mrId: str, profile: str }, ['mrId']),
      run: async ({ mrId, profile }) => {
        const config = store.getConfig();
        if (profile !== undefined) checkProfile(profile);
        const parsed = await mrs.lookup(mrId);
        const { mr } = await mrs.fetchMr(parsed);
        const diff = await mrs.fetchDiff(parsed);
        const plan = selectSkills({ files: diff.files, available: discover().review, profile: profile || config.defaultProfile, excluded: config.excludedSkills, extra: config.extraSkills, diffText: diff.text });
        return {
          mr,
          files: diff.files.map(({ path, added, deleted, status }) => ({ path, added, deleted, status })),
          selected: plan.selected, skipped: plan.skipped,
          limitations: diff.truncated ? [`Diff was cut at ${diff.maxKb} KB; later files are not listed.`] : [],
        };
      },
    },
    review_start: {
      description: 'Start a background review of one merge request.', annotations: WRITE,
      inputSchema: obj({ mrId: str, profile: str, skills: strs }, ['mrId']),
      run: (args) => review.start(args),
    },
    review_status: {
      description: 'Poll a review job. Without jobId, the review running now.', annotations: READ,
      inputSchema: obj({ jobId: str }),
      run: async ({ jobId }) => review.status(jobId),
    },
    review_cancel: {
      description: 'Stop a running review and its model process.', annotations: WRITE,
      inputSchema: obj({ jobId: str }, ['jobId']),
      run: async ({ jobId }) => review.cancel(jobId),
    },
    save_draft: {
      description: 'Edit comment text or inclusion of findings in a stored draft.', annotations: WRITE,
      inputSchema: obj({ draftId: str, edits: { type: 'array', items: obj({ findingId: str, comment: str, included: { type: 'boolean' } }, ['findingId']) } }, ['draftId', 'edits']),
      run: async ({ draftId, edits }) => {
        const draft = store.getDraft(draftId);
        if (!draft) throw new BridgeError('unknown_draft', 'No such draft');
        if (!Array.isArray(edits)) throw new BridgeError('invalid_argument', 'edits must be an array');
        for (const e of edits) {
          if (!draft.findings.some((f) => f.id === e?.findingId)) throw new BridgeError('unknown_finding', 'An edit names a finding that is not in the draft');
          if (e.comment !== undefined && (typeof e.comment !== 'string' || !e.comment.trim() || e.comment.length > MAX_COMMENT)) throw new BridgeError('comment_invalid', `Comments must be 1 to ${MAX_COMMENT} characters`);
          if (e.included !== undefined && typeof e.included !== 'boolean') throw new BridgeError('invalid_argument', 'included must be a boolean');
        }
        for (const e of edits) {
          const f = draft.findings.find((x) => x.id === e.findingId);
          if (e.comment !== undefined) f.comment = neutralizeQuickActions(e.comment.trim());
          if (e.included !== undefined) f.included = e.included;
        }
        store.saveDraft(draft);
        return { draftId, included: draft.findings.filter((f) => f.included).length };
      },
    },
    post_draft: {
      description: 'Post selected, included findings of a stored draft to GitLab as review comments and, when all of them are posted, record the merge request as reviewed at this commit. Requires confirm true.', annotations: WRITE,
      inputSchema: obj({ draftId: str, findingIds: strs, confirm: { type: 'boolean' }, expectedHeadSha: str, slack: obj({ channelId: str, threadTs: str }) }, ['draftId', 'findingIds', 'confirm', 'expectedHeadSha']),
      run: (args) => publisher.post(args),
    },
    mark_notified: {
      description: 'Record that the Slack follow-up for a reviewed commit was sent. Only updates local history.', annotations: WRITE,
      inputSchema: obj({ reviewKey: str, headSha: str }, ['reviewKey', 'headSha']),
      run: async ({ reviewKey, headSha }) => {
        if (typeof reviewKey !== 'string' || typeof headSha !== 'string' || !store.markNotified(reviewKey, headSha)) throw new BridgeError('unknown_review', 'No recorded review for that merge request commit');
        return { notify: 'sent' };
      },
    },
  };
  return tools;
}
