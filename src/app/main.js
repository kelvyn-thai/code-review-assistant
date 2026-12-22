import { resolveRange } from '../core/date-range.js';
import { countOtherLinks, extractMrUrls } from '../core/mr-url.js';
import { DEFAULT_FOLLOW_UP } from '../core/follow-up.js';
import { PROFILES } from '../core/skills.js';
import { connectorCaller } from '../adapters/connector.js';
import { stateStore } from '../adapters/storage.js';
import { bridgeClient, isBridgeOffline, pollReview } from '../adapters/bridge.js';
import { slackClient, UNVERIFIED } from '../adapters/slack.js';
import { RANGE_PRESETS, UNASSIGNED, newSession, assigneesOf, filterByAssignee, mergeMrs, selectAll, postableIds, postSummary, editsFor, applyPostResults, followUpNote, followUpText, describeError, describePostError, describeSave, hasUnpostedWork, commentProblems, commentsText, countLabel, elapsedLabel, normalizePrefs, parseExcluded, mrLabel, ignoredLinksNote } from './state.js';
import { renderBanner, renderList, renderDetail, renderConfirm, renderAsk, renderSettings, updateCounts, openDialog, closeDialog, preserveFocus, focusOutcome, progressText, h } from './view.js';

const $ = (id) => document.getElementById(id);
const PROFILE_OPTIONS = Object.entries(PROFILES).map(([value, p]) => ({ value, label: p.label ?? value }));
const CHANNEL_NOTICE = {
  needs_reauth: 'Reconnect Slack in claude.ai Settings → Connectors, or paste merge request links below.',
  server_not_connected: 'Slack is not connected. Add it in claude.ai Settings → Connectors, or paste merge request links below.',
  not_in_manifest: 'Slack access was not allowed for this page. Paste merge request links below instead.',
  [UNVERIFIED]: 'Slack returned data in a shape this page does not recognise yet (unverified). Paste merge request links below instead.',
};

const app = {
  mrs: [], sessions: new Map(), selectedId: null, checked: new Set(), channels: [], profile: 'frontend', config: null,
  bridge: 'unknown', running: null, slack: 'unknown', prefs: normalizePrefs(null), ui: { skillsOpen: false, suggestionsOpen: false }, refs: {}, busy: false, account: null, configDir: '', runningChecked: false,
};
let bridge;
let slack;
let store = null;

const sessionOf = (id) => {
  if (!app.sessions.has(id)) app.sessions.set(id, newSession());
  return app.sessions.get(id);
};
const selectedMr = () => app.mrs.find((m) => m.id === app.selectedId) ?? null;
const say = (id, text) => { $(id).textContent = text; };

async function viaBridge(fn) {
  try {
    const out = await fn();
    if (app.bridge !== 'online') { app.bridge = 'online'; renderNotices(); }
    return out;
  } catch (e) {
    if (isBridgeOffline(e)) { app.bridge = 'offline'; renderNotices(); }
    throw e;
  }
}

function notices() {
  const list = [];
  if (app.bridge === 'offline') {
    list.push({ id: 'bridge', tone: 'warn', title: 'Bridge offline', message: 'Reviews run through a small local bridge on your machine, and this page cannot reach it.', steps: [
      { text: 'Add a local MCP server named cra-bridge in Claude Desktop that runs', code: 'node bridge/server.mjs' },
      { text: 'Restart Claude Desktop and open this page in the Claude app. Local servers are not reachable from a browser tab.' }], repo: true, retry: 'Check again' });
  }
  // Claude Desktop keeps running the bridge it started with, so an update only takes effect after a restart.
  const pageVersion = $('app-version').textContent.replace(/^v/, '');
  if (app.bridge !== 'offline' && app.bridgeVersion && pageVersion && app.bridgeVersion !== pageVersion) {
    list.push({ id: 'stale', tone: 'warn', title: 'Restart Claude Desktop', message: `The bridge still running is version ${app.bridgeVersion}, but this page is ${pageVersion}. Some actions, such as cancelling a review, will not work until you quit and reopen Claude Desktop.` });
  }
  if (app.slack !== 'ok' && app.slack !== 'unknown') list.push({ id: 'slack', tone: 'info', title: 'Slack unavailable', message: CHANNEL_NOTICE[app.slack] ?? 'Slack could not be read. Paste merge request links below instead.', retry: 'Try Slack again' });
  if (app.running) list.push({ id: 'running', tone: 'info', title: 'A review is already running', message: `${app.running.label}: ${progressText(app.running)} ${elapsedLabel(Date.now() - app.running.startedAt)} so far. This page did not start it, so its result will not appear here. Run the review again after it ends.`, retry: 'Cancel that review' });
  return list;
}
const renderNotices = () => renderBanner($('banner'), notices(), { onRetry: (id) => (id === 'bridge' ? checkBridge() : id === 'running' ? cancelJob(app.running.jobId) : loadChannels()) });

const visibleMrs = () => filterByAssignee(app.mrs, app.prefs.assignee);
const checkedVisible = () => {
  const visible = new Set(visibleMrs().map((m) => m.id));
  return [...app.checked].filter((id) => visible.has(id));
};
const syncReviewChecked = () => {
  const n = checkedVisible().length;
  $('count').textContent = countLabel(app.mrs.length, visibleMrs().length, n);
  $('review-checked').hidden = n === 0;
  $('review-checked').disabled = app.runningChecked;
  $('review-checked').textContent = `Review checked (${n})`;
};

const renderAll = () => preserveFocus($('detail'), drawAll);

function drawAll() {
  const visible = visibleMrs();
  renderList($('mr-list'), { mrs: app.mrs, visible, selectedId: app.selectedId, checked: app.checked, sessions: app.sessions }, listHandlers);
  syncReviewChecked();
  fillAssignees();
  drawDetail();
}

function drawDetail() {
  const mr = selectedMr();
  app.refs = renderDetail($('detail'), { mr, session: mr ? sessionOf(mr.id) : null, profiles: PROFILE_OPTIONS, profile: app.profile, ui: app.ui, extraSkills: app.config?.extraSkills ?? [], account: app.account, configDir: app.configDir }, detailHandlers);
}
const renderDetailPanel = () => preserveFocus($('detail'), drawDetail);

function fillAssignees() {
  const sel = $('assignee');
  const names = assigneesOf(app.mrs);
  const want = app.prefs.assignee;
  sel.replaceChildren(h('option', { value: 'all' }, 'All'), h('option', { value: UNASSIGNED }, 'Unassigned'), ...names.map((n) => h('option', { value: n, selected: n === want }, n)));
  if (want !== 'all' && want !== UNASSIGNED && !names.includes(want)) sel.append(h('option', { value: want, selected: true }, want));
  sel.value = want;
}

const savePrefs = () => store?.save(app.prefs).catch(() => {});

const listHandlers = {
  onCheck: (id, on) => { on ? app.checked.add(id) : app.checked.delete(id); syncReviewChecked(); },
  onSelect: (id) => { selectMr(id); document.getElementById('detail').scrollIntoView?.({ block: 'start' }); },
};

async function selectMr(id) {
  app.selectedId = id;
  app.ui.skillsOpen = false;
  say('manual-msg', '');
  renderAll();
  const s = sessionOf(id);
  if (!s.planned && s.phase === 'idle' && app.bridge !== 'offline') await planFor(id);
}

async function planFor(id) {
  const s = sessionOf(id);
  s.planned = null;
  s.planError = false;
  try {
    s.planned = await viaBridge(() => bridge.planReview(id, app.profile));
  } catch {
    s.planError = true;
  }
  if (app.selectedId === id) renderDetailPanel();
}

const detailHandlers = {
  onProfile: (p) => { app.profile = p; if (app.selectedId) planFor(app.selectedId); },
  onRun: () => {
    const s = sessionOf(app.selectedId);
    if (!hasUnpostedWork(s)) return runReview(app.selectedId);
    return ask({ title: 'Run the review again?', text: 'This replaces the current draft, including your edits and any comments not yet posted. Comments already on GitLab stay there.', confirm: 'Run review again' }, () => runReview(app.selectedId));
  },
  onRetryPost: () => openConfirm(),
  onRestore: (fid) => {
    const f = sessionOf(app.selectedId).draft?.findings.find((x) => x.id === fid);
    if (!f?.originalComment) return;
    f.comment = f.originalComment;
    renderDetailPanel();
    detailHandlers.onCommit();
  },
  onToggle: (fid, on) => { const s = sessionOf(app.selectedId); on ? s.selected.add(fid) : s.selected.delete(fid); updateCounts(app.refs, s); },
  onToggleAll: (on) => {
    const s = sessionOf(app.selectedId);
    s.selected = selectAll(s, on);
    // Suggestions sit in a closed section: never tick comments the user cannot see.
    if (on) app.ui.suggestionsOpen = true;
    renderDetailPanel();
  },
  onEdit: (fid, text) => { const s = sessionOf(app.selectedId); const f = s.draft.findings.find((x) => x.id === fid); if (f) f.comment = text; updateCounts(app.refs, s); },
  onCommit: () => {
    const s = sessionOf(app.selectedId);
    if (s.draft && !s.posting && !commentProblems(s).length) viaBridge(() => bridge.saveDraft(s.draft.draftId, editsFor(s))).catch(() => {});
  },
  onCopy: async () => {
    try {
      await navigator.clipboard.writeText(commentsText(sessionOf(app.selectedId)));
      return 'Comments copied.';
    } catch {
      return 'Copy was blocked here. Select the comment text and copy it manually.';
    }
  },
  onPost: () => openConfirm(),
  onCancel: () => {
    const s = sessionOf(app.selectedId);
    s.stage = 'cancelling';
    s.detail = '';
    // Set on the click: the review can finish while the host is still asking to allow the cancel.
    app.stopQueue = true;
    renderDetailPanel();
    cancelJob(s.jobId);
  },
};

// Called straight from a click: the bridge marks cancel as a write, so the host asks first and needs that gesture.
async function cancelJob(jobId) {
  try {
    await viaBridge(() => bridge.reviewCancel(jobId));
    if (app.running?.jobId === jobId) { app.running = null; renderNotices(); }
  } catch (e) {
    // Declined or failed: the review is still running, so the button has to work again.
    app.stopQueue = false;
    for (const s of app.sessions.values()) if (s.jobId === jobId && s.stage === 'cancelling') s.stage = 'review';
    renderDetailPanel();
    say('queue-msg', `Could not cancel: ${describeError(e).message}`);
  }
}

async function findRunning() {
  try {
    const s = await viaBridge(() => bridge.reviewStatus());
    const mine = [...app.sessions.values()].some((x) => x.jobId === s?.jobId && x.phase === 'running');
    app.running = s?.state === 'running' && !mine ? { ...s, startedAt: Date.now() - s.elapsedMs, label: s.mrId } : null;
  } catch {
    app.running = null;
  }
  renderNotices();
}

function ask(copy, onYes) {
  const dialog = $('ask-dialog');
  renderAsk(dialog, copy, { onCancel: () => closeDialog(dialog), onConfirm: () => { closeDialog(dialog); onYes(); } });
  openDialog(dialog);
}

async function runReview(id) {
  const mr = app.mrs.find((m) => m.id === id);
  if (!mr) return;
  const s = sessionOf(id);
  if (s.phase === 'running') return;
  Object.assign(s, { phase: 'running', stage: 'starting', detail: '', jobId: null, startedAt: Date.now(), error: null, postError: null, followUpSent: false, draft: null, baseline: null, outcome: null, results: new Map(), selected: new Set() });
  say('manual-msg', '');
  renderAll();
  try {
    const { jobId } = await viaBridge(() => bridge.reviewStart(id, app.profile));
    s.jobId = jobId;
    if (app.running) { app.running = null; renderNotices(); }
    if (app.selectedId === id) renderDetailPanel();
    const result = await pollReview(bridge, jobId, { onStage: (stage, status) => {
      if (s.stage !== 'cancelling') Object.assign(s, { stage, detail: status.detail ?? '' });
      if (app.selectedId === id && app.refs.stage) app.refs.stage.textContent = progressText(s);
    } });
    s.draft = result;
    s.error = null;
    s.selected = new Set();
    s.baseline = new Map(result.findings.map((f) => [f.id, f.comment]));
    s.phase = 'draft';
  } catch (e) {
    s.phase = 'idle';
    if (e.code === 'review_cancelled') {
      say('queue-msg', `Review of ${mrLabel(mr)} cancelled. Nothing was posted.`);
      renderAll();
      return 'cancelled';
    }
    s.error = describeError(e);
    if (isBridgeOffline(e)) { app.bridge = 'offline'; renderNotices(); }
    if (e.code === 'busy') await findRunning();
  }
  renderAll();
  if (s.error && app.selectedId === id) focusOutcome($('detail'));
}

function openConfirm() {
  const mr = selectedMr();
  const s = sessionOf(mr.id);
  const dialog = $('confirm-dialog');
  const summary = postSummary(s);
  renderConfirm(dialog, { mr, summary, followUp: followUpText(app.config, mr, s) }, { onCancel: () => closeDialog(dialog), onConfirm: () => { closeDialog(dialog); postComments(mr.id); } });
  openDialog(dialog);
}

async function postComments(id) {
  const s = sessionOf(id);
  const ids = postableIds(s);
  if (!ids.length) return;
  s.posting = true;
  s.error = null;
  s.postError = null;
  say('manual-msg', '');
  updateCounts(app.refs, s);
  let step = 'save';
  try {
    await viaBridge(() => bridge.saveDraft(s.draft.draftId, editsFor(s)));
    step = 'post';
    const { results, followUp } = await viaBridge(() => bridge.postDraft(s.draft.draftId, ids, s.draft.headSha));
    applyPostResults(s, results);
    const note = followUpNote(s, followUp);
    const count = (st) => results.filter((r) => r.status === st).length;
    const failed = count('failed');
    const headMoved = results.some((r) => r.error === 'head_changed');
    if (headMoved) s.postError = describePostError({ code: 'head_changed' }, 'post');
    s.outcome = { tone: failed || followUp?.status === 'failed' ? 'warn' : 'ok', text: `${count('posted')} posted, ${count('skipped_duplicate')} skipped as duplicates, ${failed} failed.${failed && !headMoved ? ' Failed comments stay selected so you can retry them.' : ''}${note}` };
  } catch (e) {
    s.postError = describePostError(e, step);
  }
  s.posting = false;
  renderAll();
  if (app.selectedId === id) focusOutcome($('detail'));
}

async function resolveAndAdd(urls, label, ignored = 0) {
  if (!urls.length) { say('manual-msg', `No merge request links found.${ignoredLinksNote(ignored)}`); return; }
  say('manual-msg', `Resolving ${urls.length} ${urls.length === 1 ? 'link' : 'links'}…`);
  try {
    const { mrs = [], errors = [] } = await viaBridge(() => bridge.resolveMrs(urls));
    const known = new Set(app.mrs.map((m) => m.id));
    const added = mrs.filter((m) => !known.has(m.id)).length;
    app.mrs = mergeMrs(app.mrs, mrs);
    const bad = errors.map((e) => `${e.url} (${describeError({ code: e.code }).message})`);
    const already = mrs.length - added;
    say('manual-msg', `${label}${added ? `${added} new merge ${added === 1 ? 'request' : 'requests'} added.` : 'No new merge requests.'}${already ? ` ${already} already in the list.` : ''}${bad.length ? ` Skipped: ${bad.join('; ')}` : ''}${ignoredLinksNote(ignored)}`);
    if (!app.selectedId && mrs.length) app.selectedId = mrs[0].id;
    renderAll();
    if (app.selectedId && !sessionOf(app.selectedId).planned) planFor(app.selectedId);
  } catch (e) {
    say('manual-msg', isBridgeOffline(e) ? 'The bridge is offline, so links cannot be resolved yet.' : `Could not resolve links: ${describeError(e).message}`);
  }
}

async function findFromSlack(ev) {
  ev.preventDefault();
  const channel = $('channel-typed').value.trim() || $('channel').value;
  if (!channel) { say('manual-msg', 'Choose or type a Slack channel first.'); return; }
  if ($('range').value === 'custom' && (!$('from').value || !$('to').value)) { say('manual-msg', 'Enter both dates.'); return; }
  let range;
  try {
    range = resolveRange($('range').value, new Date(), { from: $('from').value, to: $('to').value });
  } catch (e) {
    say('manual-msg', e.message);
    return;
  }
  app.prefs = { ...app.prefs, channel, range: $('range').value };
  savePrefs();
  say('manual-msg', 'Reading Slack…');
  try {
    const found = await slack.readMrUrls({ channel, channels: app.channels, range });
    if (found.state !== 'ok') {
      const unresolved = found.state === 'channel_unresolved';
      if (!unresolved) app.slack = found.state;
      renderNotices();
      const slackDown = app.slack !== 'ok' && app.slack !== 'unknown';
      say('manual-msg', unresolved && !slackDown ? 'That channel was not found in the list. Pick it from the list or paste links below.' : slackDown ? (CHANNEL_NOTICE[app.slack] ?? 'Slack could not be read. Paste merge request links below instead.') : 'Slack could not be read. Paste links below instead.');
      return;
    }
    app.slack = 'ok';
    renderNotices();
    if (!found.urls.length) { say('manual-msg', 'No merge request links found in that channel for this date range.'); return; }
    const notes = [
      found.truncated ? `Read the newest ${found.messageCount} messages only. ` : '',
      found.undated ? `${found.undated} ${found.undated === 1 ? 'message' : 'messages'} had no date and ${found.undated === 1 ? 'was' : 'were'} skipped. ` : '',
    ].join('');
    await resolveAndAdd(found.urls, notes);
  } catch (e) {
    app.slack = e.code ?? 'error';
    renderNotices();
    say('manual-msg', 'Slack could not be read. Paste links below instead.');
  }
}

async function loadChannels() {
  try {
    const res = await slack.listChannels('');
    app.slack = res.state;
    if (res.state === 'ok') {
      app.channels = res.channels;
      const sel = $('channel');
      sel.replaceChildren(h('option', { value: '' }, 'Choose a channel…'), ...res.channels.map((c) => h('option', { value: c.id || c.name, selected: c.name === app.prefs.channel || c.id === app.prefs.channel }, `#${c.name || c.id}`)));
    }
  } catch (e) {
    app.slack = e.code ?? 'error';
  }
  if (app.prefs.channel && $('channel').value !== app.prefs.channel) $('channel-typed').value = app.prefs.channel;
  renderNotices();
}

function rememberAccount(status) {
  app.account = status?.claudeAccount ?? null;
  app.configDir = status?.configDir ?? '';
  app.bridgeVersion = status?.version ?? '';
}

async function checkBridge() {
  try {
    rememberAccount(await viaBridge(() => bridge.status()));
    app.config = await bridge.getConfig();
    if (!app.prefs.range && app.config?.defaultRange) setRange(app.config.defaultRange);
    app.profile = app.config?.defaultProfile ?? app.profile;
    renderAll();
    await findRunning();
  } catch {
    renderNotices();
  }
}

function setRange(value) {
  say('manual-msg', '');
  $('range').value = value;
  document.querySelectorAll('[data-custom]').forEach((el) => { el.hidden = value !== 'custom'; });
}

async function openSettings() {
  const dialog = $('settings-dialog');
  let reviewSkills = [];
  const draw = (extra) => renderSettings(dialog, { status: null, offline: false, config: app.config, profiles: PROFILE_OPTIONS, ranges: RANGE_PRESETS, reviewSkills, canReset: Boolean(store), ...extra }, {
    onClose: () => closeDialog(dialog),
    onReset: () => ask({ title: 'Reset your preferences?', text: 'This forgets your remembered Slack channel, date range and assignee filter. Settings kept by the bridge are not touched.', confirm: 'Reset preferences' }, async () => {
      try {
        await store.reset();
        app.prefs = normalizePrefs(null);
        renderAll();
        $('prefs-msg').textContent = 'Preferences reset.';
      } catch {
        $('prefs-msg').textContent = 'Preferences could not be reset. Try again.';
      }
    }),
    onSave: async (refs) => {
      const next = { ...app.config, gitlabHost: refs.host.value.trim(), defaultProfile: refs.profile.value, defaultRange: refs.range.value, excludedSkills: parseExcluded(refs.excluded.value), followUpEnabled: refs.followUp.checked, followUpTemplate: refs.template.value.trim() || DEFAULT_FOLLOW_UP };
      if (reviewSkills.length) next.extraSkills = refs.extras.filter((c) => c.checked).map((c) => c.value);
      const before = app.config?.gitlabHost ?? '';
      try {
        app.config = await viaBridge(() => bridge.saveConfig(next));
        app.profile = app.config.defaultProfile;
        refs.host.value = app.config.gitlabHost;
        const cleared = before !== app.config.gitlabHost && app.mrs.length > 0;
        if (cleared) {
          Object.assign(app, { mrs: [], sessions: new Map(), selectedId: null, checked: new Set() });
          renderAll();
        }
        $('settings-msg').textContent = `${describeSave(next, app.config).text}${cleared ? ' The GitLab host changed, so the merge request list, drafts and plans were cleared. Find merge requests again.' : ''}`;
      } catch (e) {
        $('settings-msg').textContent = `Not saved: ${describeError(e).message}`;
      }
    },
  });
  draw({});
  openDialog(dialog);
  try {
    const status = await viaBridge(() => bridge.status());
    rememberAccount(status);
    app.config = await bridge.getConfig();
    reviewSkills = (await bridge.discoverSkills().catch(() => null))?.review ?? [];
    draw({ status });
  } catch {
    draw({ offline: true });
  }
}

async function runChecked() {
  if (app.runningChecked) return;
  app.runningChecked = true;
  app.stopQueue = false;
  syncReviewChecked();
  say('queue-msg', '');
  const queue = checkedVisible();
  const noSkills = [];
  try {
    for (const [i, id] of queue.entries()) {
      const mr = app.mrs.find((m) => m.id === id);
      const s = sessionOf(id);
      if (!mr || s.phase === 'running' || s.phase === 'posted' || hasUnpostedWork(s)) continue;
      app.selectedId = id;
      if (!s.planned) await planFor(id);
      if (s.planned && !s.planned.selected.length) {
        noSkills.push(mrLabel(mr));
        renderAll();
        continue;
      }
      if (await runReview(id) === 'cancelled' || app.stopQueue) return;
      if (s.error) {
        const left = queue.slice(i + 1).filter((x) => sessionOf(x).phase === 'idle').length;
        say('queue-msg', `Queue stopped at ${mrLabel(mr)}: ${s.error.message.replace(/\.$/, '')}; ${left} not reviewed.`);
        return;
      }
    }
    if (noSkills.length) say('queue-msg', `Skipped ${noSkills.length} with no applicable review skill: ${noSkills.join(', ')}.`);
  } finally {
    app.runningChecked = false;
    syncReviewChecked();
  }
}

async function offerInstall(claude) {
  try {
    const desktop = await claude?.use?.('desktop');
    if (!desktop?.install) return;
    const state = await desktop.install.state();
    const note = $('install-note');
    const btn = $('install-btn');
    if (state === 'installed') {
      note.textContent = 'Installed app';
      note.hidden = false;
    } else if (state === 'available') {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        note.hidden = true;
        try {
          await desktop.install.request();
        } catch {
          note.textContent = 'Install failed. Try again from the Claude desktop app.';
          note.hidden = false;
        }
        btn.disabled = false;
      });
      btn.hidden = false;
    }
  } catch {}
}

async function start() {
  const claude = window.claude;
  offerInstall(claude);
  const mcp = await claude?.use?.('mcp');
  const db = await claude?.use?.('db');
  const user = await claude?.use?.('user');
  renderAll();
  if (!mcp) {
    renderBanner($('banner'), [{ tone: 'warn', title: 'Claude runtime not available', message: 'This page needs the Claude app or claude.ai with connector access. Open it from there.' }], {});
    return;
  }
  const call = connectorCaller(mcp);
  bridge = bridgeClient(call);
  slack = slackClient(call);
  if (db && user) {
    store = stateStore({ db, userId: await user.id() });
    app.prefs = normalizePrefs(await store.load().catch(() => null));
    if (app.prefs.range) setRange(app.prefs.range);
  }

  $('range').addEventListener('change', (e) => setRange(e.target.value));
  for (const id of ['from', 'to']) $(id).addEventListener('change', () => say('manual-msg', ''));
  $('assignee').addEventListener('change', (e) => {
    app.prefs = { ...app.prefs, assignee: e.target.value };
    savePrefs();
    const visible = visibleMrs();
    if (app.selectedId && !visible.some((m) => m.id === app.selectedId)) {
      if (visible.length) { selectMr(visible[0].id); return; }
      app.selectedId = null;
    }
    renderAll();
  });
  $('find-form').addEventListener('submit', findFromSlack);
  $('manual-form').addEventListener('submit', (e) => { e.preventDefault(); const text = $('manual').value; resolveAndAdd(extractMrUrls(text), '', countOtherLinks(text)); });
  $('settings-btn').addEventListener('click', openSettings);
  $('review-checked').addEventListener('click', runChecked);

  setInterval(() => {
    const s = app.selectedId ? app.sessions.get(app.selectedId) : null;
    if (s?.phase === 'running' && app.refs.elapsed) app.refs.elapsed.textContent = elapsedLabel(Date.now() - s.startedAt);
  }, 1000)?.unref?.();
  renderAll();
  await Promise.all([checkBridge(), loadChannels()]);
}

start().catch((e) => say('manual-msg', `Could not start: ${e.message}`));
