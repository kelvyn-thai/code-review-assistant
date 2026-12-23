import { DEFAULT_FOLLOW_UP, FOLLOW_UP_MAX } from '../core/follow-up.js';
import { REVIEW_STATUS, HISTORY_STATUS, historyOf, ownerName, REPO_URL, COMMENT_MAX, groupFindings, fileLabel, findingName, elapsedLabel, commentProblem, commentProblems, isPosted, openFindings, failureText, accountLine, postableIds, dropNote, coverageCounts, isSafeLink, statusOf, selectedFindings } from './state.js';

let doc = globalThis.document;
export const useDocument = (d) => { doc = d; };

const BOOLEAN_PROPS = new Set(['checked', 'disabled', 'hidden', 'open', 'readOnly', 'value', 'selected']);

export function h(tag, props = {}, ...kids) {
  const el = doc.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (BOOLEAN_PROPS.has(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  const add = (kid) => {
    if (kid == null || kid === false) return;
    if (Array.isArray(kid)) kid.forEach(add);
    else el.append(typeof kid === 'string' || typeof kid === 'number' ? doc.createTextNode(String(kid)) : kid);
  };
  kids.forEach(add);
  return el;
}

const chip = (text, cls, title) => h('span', { class: `chip ${cls}`, title }, text);

const OUTCOME_LABEL = { PASS: 'Passed', FAIL: 'Failed', NOT_APPLICABLE: 'Not applicable', NOT_VERIFIED: 'Not verified', ERROR: 'Error' };
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// One selected skill: what it was given, what it checked in each file, and what happened to its findings.
function coverageRow(c, reason, ui) {
  const n = coverageCounts(c);
  const summary = c.error
    ? `Error (${c.error})${c.ms ? ` · ${elapsedLabel(c.ms)}` : ''}`
    : `${count(n.files, 'file')} · ${count(n.checks, 'check')}: ${n.passed} passed, ${n.failed} failed, ${n.unverified} unverified${n.notApplicable ? `, ${n.notApplicable} not applicable` : ''} · ${count(n.findings, 'finding')}, ${n.excluded} left out${c.ms ? ` · ${elapsedLabel(c.ms)}` : ''}`;
  return h('details', { class: 'coverage', open: ui.coverageOpen.has(c.skill), on: { toggle: (e) => ui.coverageOpen[e.target.open ? 'add' : 'delete'](c.skill) } },
    h('summary', {}, h('strong', { class: 'mono', text: c.skill }), h('span', { class: `small ${c.error ? 'invalid' : 'muted'}`, text: summary })),
    reason ? h('p', { class: 'muted small', text: reason }) : null,
    h('p', { class: 'small', text: `Rules loaded: ${c.loaded.join(', ') || 'none'}` }),
    c.missing.length ? h('p', { class: 'small invalid', text: `Rule files not loaded: ${c.missing.join(', ')}` }) : null,
    c.files.map((file) => [
      h('p', { class: 'mono small', text: file }),
      h('ul', { class: 'plain small' }, c.checks.filter((x) => x.file === file).map((x) => h('li', {}, h('strong', { text: OUTCOME_LABEL[x.outcome] ?? x.outcome }), x.rule ? ` ${x.rule}` : '', x.note ? ` — ${x.note}` : ''))),
    ]),
    c.excluded.length ? [
      h('p', { class: 'small', text: 'Findings left out or kept as written:' }),
      h('ul', { class: 'plain small' }, c.excluded.map((e) => h('li', {}, h('span', { class: 'mono', text: e.line ? `${e.file}:${e.line}` : e.file }), e.rule ? ` ${e.rule}` : '', ` — ${e.reason}`))),
    ] : null);
}

const STATE_LABEL = { opened: 'Opened', merged: 'Merged', closed: 'Closed' };
const SEVERITY_MARK = { Critical: '!!', Major: '!', Minor: '–', Suggestion: '+' };

const STAGE_LABEL = { starting: 'Starting', diff: 'Reading the merge request', review: 'Running review skills', validate: 'Checking findings against the diff', humanize: 'Merging findings and writing comments', cancelling: 'Cancelling' };

export const stageLabel = (stage) => {
  const known = STAGE_LABEL[stage];
  if (known) return `${known}…`;
  const s = String(stage || 'running').replace(/[_-]+/g, ' ').trim();
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}…`;
};

export const progressText = (session) => `${stageLabel(session.stage)}${session.detail ? ` ${session.detail}` : ''}`;

export function renderBanner(root, notices, handlers) {
  root.hidden = notices.length === 0;
  root.replaceChildren(...notices.map((n) => h('div', { class: `banner ${n.tone ?? 'info'}` },
    h('strong', { text: n.title }),
    h('p', { text: n.message }),
    n.steps ? h('ol', {}, n.steps.map((s) => h('li', {}, s.code ? [s.text, ' ', h('code', { text: s.code })] : s.text))) : null,
    n.repo ? h('p', {}, h('a', { href: REPO_URL, target: '_blank', rel: 'noopener noreferrer' }, 'Setup steps in the repository')) : null,
    n.retry ? h('button', { type: 'button', class: 'btn', on: { click: () => handlers.onRetry(n.id) } }, n.retry) : null)));
}

export function renderList(root, { mrs, visible, selectedId, checked, sessions }, handlers) {
  const ul = root;
  if (!visible.length) {
    ul.replaceChildren(h('li', { class: 'empty' }, mrs.length ? 'No merge requests match these filters. Change Show or Assignee to see the rest.' : 'No merge requests yet. Find them in a Slack channel, or paste links in the Add merge request links box.'));
    return;
  }
  ul.replaceChildren(...visible.map((mr) => {
    // What this page is doing with the merge request wins; otherwise the row shows the saved history.
    const live = statusOf(sessions.get(mr.id));
    const [status, cls] = live === 'not_reviewed' ? [HISTORY_STATUS[historyOf(mr)], `history-${historyOf(mr)}`] : [REVIEW_STATUS[live], `review-${live}`];
    // Two lines only: branches and people are in the review header.
    return h('li', { class: `row${mr.id === selectedId ? ' is-selected' : ''}`, 'data-status': live === 'not_reviewed' ? historyOf(mr) : live },
      h('input', { type: 'checkbox', class: 'row-check', checked: checked.has(mr.id), 'aria-label': `Select !${mr.iid} ${mr.title} for review`, 'data-focus': `check-${mr.id}`, on: { change: (e) => handlers.onCheck(mr.id, e.target.checked) } }),
      h('button', { type: 'button', class: 'row-main', title: mr.title, 'aria-current': mr.id === selectedId ? 'true' : null, 'data-focus': `row-${mr.id}`, on: { click: () => handlers.onSelect(mr.id) } },
        h('span', { class: 'row-title', text: mr.title }),
        h('span', { class: 'row-meta' },
          h('span', { class: 'row-where' }, h('span', { class: 'mono', text: `${mr.projectPath} !${mr.iid}` }), ` · ${mr.author || 'unknown author'}`),
          mr.state && mr.state !== 'opened' ? chip(STATE_LABEL[mr.state] ?? mr.state, `state-${mr.state}`) : null,
          mr.draft ? chip('Draft', 'state-draft') : null,
          chip(`${status.mark} ${status.label}`, cls))));
  }));
}

function findingItem(f, session, handlers, ui, refs) {
  const label = fileLabel(f);
  const name = findingName(f);
  const result = session.results.get(f.id);
  const locked = isPosted(session, f.id);
  const noteId = `note-${f.id}`;
  const note = h('p', { class: 'field-note small', id: noteId });
  const text = h('textarea', { class: 'comment', rows: 3, 'data-focus': `comment-${f.id}`, 'aria-label': `Comment for ${name}`, 'aria-describedby': noteId, value: f.comment ?? '', readOnly: locked, on: { input: (e) => handlers.onEdit(f.id, e.target.value), change: () => handlers.onCommit?.() } });
  const body = h('div', { class: 'finding-body', hidden: ui.collapsed.has(f.id) });
  // A collapsed card still says what the comment is about.
  const preview = h('p', { class: 'preview small muted' });
  const fold = h('button', { type: 'button', class: 'btn small', 'data-focus': `fold-${f.id}`, on: { click: () => setFolded(!body.hidden) } });
  const setFolded = (on) => {
    body.hidden = on;
    preview.hidden = !on;
    preview.textContent = on ? String(f.comment ?? '').replace(/\s+/g, ' ').trim() : '';
    fold.textContent = on ? 'Expand' : 'Collapse';
    fold.setAttribute('aria-label', `${fold.textContent} ${name}`);
    fold.setAttribute('aria-expanded', String(!on));
    if (on) ui.collapsed.add(f.id); else ui.collapsed.delete(f.id);
  };
  setFolded(ui.collapsed.has(f.id));
  refs.marks.push(() => {
    item.setAttribute('data-on', String(session.selected.has(f.id)));
    const problem = session.selected.has(f.id) && !locked ? commentProblem(f.comment) : '';
    // A problem blocks posting, so it must not stay hidden inside a collapsed card.
    if (problem && body.hidden) setFolded(false);
    const len = (f.comment ?? '').trim().length;
    note.textContent = problem || `${len} of ${COMMENT_MAX} characters`;
    note.className = `field-note small${problem ? ' invalid' : ''}`;
    if (problem) text.setAttribute('aria-invalid', 'true'); else text.removeAttribute?.('aria-invalid');
  });
  const item = h('li', { class: 'finding', 'data-sev': String(f.severity).toLowerCase() },
    h('div', { class: 'finding-head' },
      h('input', { type: 'checkbox', checked: session.selected.has(f.id), disabled: locked, 'aria-label': `Include ${name}`, 'data-focus': `finding-${f.id}`, on: { change: (e) => handlers.onToggle(f.id, e.target.checked) } }),
      chip(`${SEVERITY_MARK[f.severity] ?? ''} ${f.severity}`.trim(), `sev-${String(f.severity).toLowerCase()}`),
      chip(label, 'loc mono'),
      result ? resultChip(result) : null,
      fold),
    preview,
    body);
  body.append(...[
    text,
    note,
    f.possiblyCommented ? h('p', { class: 'field-note small', text: 'Someone may already have commented on this. Check the merge request before posting.' }) : null,
    f.originalComment && f.originalComment !== f.comment && !locked
      ? h('button', { type: 'button', class: 'btn small', 'data-focus': `restore-${f.id}`, 'aria-label': `Restore original text for ${name}`, on: { click: () => handlers.onRestore?.(f.id) } }, 'Restore original')
      : null,
    // The comment is what gets posted; what backs it up stays closed until asked for.
    h('details', { class: 'more', open: ui.details.has(f.id), on: { toggle: (e) => { if (e.target.open) ui.details.add(f.id); else ui.details.delete(f.id); } } }, h('summary', { text: 'Details' }), h('div', { class: 'evidence' },
      h('p', {}, h('strong', { text: 'Issue: ' }), f.issue || 'Not provided.'),
      h('p', {}, h('strong', { text: 'Recommendation: ' }), f.recommendation || 'Not provided.'),
      h('p', { class: 'small' }, h('strong', { text: 'Evidence:' })),
      h('pre', { text: f.evidence || 'No evidence text.' }),
      f.related?.length ? h('p', { class: 'small muted', text: `Merged with ${f.related.length} similar ${f.related.length === 1 ? 'finding' : 'findings'}:` }) : null,
      f.related?.length ? h('ul', { class: 'plain small muted' }, f.related.map((r) => h('li', {}, `${r.severity}, line ${r.line}, ${r.skill || 'unknown skill'}: ${r.issue} ${r.recommendation}`))) : null)),
  ].filter(Boolean));
  return item;
}

const resultChip = (r) => {
  if (r.status === 'posted') return chip(`✓ Posted${r.mode === 'mr_note' ? ' as MR comment' : ''}`, 'res-ok');
  if (r.status === 'skipped_duplicate') return chip('↷ Skipped, already commented', 'res-skip');
  return chip(`✕ Failed: ${failureText(r.error)}`, 'res-fail');
};

export function renderDetail(root, ctx, handlers) {
  const { mr, session, profiles, profile, ui, extraSkills = [], account = null, configDir = '' } = ctx;
  const refs = {};
  if (!mr) {
    ui.detailFor = null;
    root.replaceChildren(h('div', { class: 'empty' }, 'Select a merge request to review it.'));
    return refs;
  }
  const running = session.phase === 'running';
  const hasDraft = ['draft', 'posted', 'partial'].includes(session.phase) && session.draft;
  const planned = session.planned;
  // Present once a review has run; a draft saved by an older bridge has none and keeps the plain list.
  const coverage = hasDraft && Array.isArray(session.draft.coverage?.skills) ? session.draft.coverage : null;
  ui.coverageOpen ??= new Set();

  const part = (text, cls = '') => h('span', { class: `trunc ${cls}`.trim(), title: text, text });
  const people = mr.assignees?.length ? mr.assignees.join(', ') : 'none';
  const head = h('div', { class: 'detail-head' },
    h('button', { type: 'button', class: 'btn small back', 'data-focus': 'back', on: { click: () => handlers.onBack?.() } }, 'Back to list'),
    h('div', { class: 'titles' },
      h('h2', { title: mr.title }, isSafeLink(mr.url) ? h('a', { href: mr.url, target: '_blank', rel: 'noopener noreferrer', text: mr.title }) : mr.title),
      h('p', { class: 'detail-meta small' }, h('span', { class: 'keep mono', text: `!${mr.iid}` }), part(mr.projectPath, 'mono'), part(mr.sourceBranch, 'mono'), h('span', { class: 'keep', 'aria-label': 'into', text: '→' }), part(mr.targetBranch, 'mono'),
        mr.state && mr.state !== 'opened' ? chip(STATE_LABEL[mr.state] ?? mr.state, `keep state-${mr.state}`) : null, mr.draft ? chip('Draft', 'keep state-draft') : null),
      h('p', { class: 'detail-meta small' }, h('span', { class: 'keep', text: 'Author' }), part(mr.author || 'unknown', 'who'), h('span', { class: 'keep', text: '· Assignees' }), part(people, 'who'))));

  const profileSelect = h('select', { id: 'profile', disabled: running, on: { change: (e) => handlers.onProfile(e.target.value) } }, profiles.map((p) => h('option', { value: p.value, selected: p.value === profile }, p.label)));
  const skills = h('details', { class: 'skills', open: ui.skillsOpen, on: { toggle: (e) => { ui.skillsOpen = e.target.open; } } },
    h('summary', { text: `Review skills (${coverage?.skills.length ?? planned?.selected?.length ?? 0})` }),
    coverage ? coverage.skills.map((c) => coverageRow(c, planned?.selected?.find((s) => s.skill === c.skill)?.reason, ui)) : null,
    !planned ? !coverage && h('p', { class: 'muted', text: session.planError ? 'Skills could not be planned. The review will choose them itself.' : 'Planning skills…' }) : [
      coverage ? null : h('ul', { class: 'plain' }, planned.selected.map((s) => h('li', {}, h('strong', { class: 'mono', text: s.skill }), ` — ${s.reason}`, extraSkills.includes(s.skill) ? ' (added by you)' : ''))),
      planned.skipped?.length ? h('p', { class: 'muted' }, 'Skipped:') : null,
      planned.skipped?.length ? h('ul', { class: 'plain muted' }, planned.skipped.map((s) => h('li', {}, h('span', { class: 'mono', text: s.skill }), ` — ${s.reason}`))) : null,
    ]);

  const nothingToReview = !!planned && planned.selected.length === 0;
  const reason = nothingToReview ? (planned.skipped?.map((s) => s.reason).filter(Boolean).join('; ') || 'No installed review skill applies to this change.') : '';
  const who = accountLine(account, configDir);
  refs.run = h('button', { type: 'button', class: 'btn primary', 'data-focus': 'run', 'aria-describedby': nothingToReview ? 'run-reason' : null, disabled: running || nothingToReview, on: { click: handlers.onRun } }, running ? 'Reviewing…' : hasDraft ? 'Run review again' : 'Run review');
  const controls = h('div', { class: 'controls' }, h('div', { class: 'field' }, h('label', { for: 'profile', text: 'Review profile' }), profileSelect), refs.run);
  const runNote = reason ? h('p', { id: 'run-reason', class: 'muted small', text: `Run review is unavailable: ${reason}` }) : null;
  const account_ = who ? h('p', { class: who.ok ? 'muted small' : 'banner warn', id: 'claude-account', text: who.text }) : null;

  refs.stage = h('span', { text: progressText(session) });
  refs.elapsed = h('span', { class: 'muted small', 'aria-hidden': 'true', text: session.startedAt ? elapsedLabel(Date.now() - session.startedAt) : '' });
  const progress = running ? h('div', { class: 'progress' },
    h('span', { class: 'spinner', 'aria-hidden': 'true' }),
    h('span', { role: 'status', tabindex: '-1', 'data-focus-fallback': '' }, refs.stage),
    refs.elapsed,
    session.jobId ? h('button', { type: 'button', class: 'btn', 'data-focus': 'cancel', disabled: session.stage === 'cancelling', on: { click: handlers.onCancel } }, 'Cancel review') : null) : null;
  const error = session.error ? h('div', { class: 'banner error', role: 'alert', tabindex: '-1', 'data-focus-fallback': '', 'data-outcome': '' },
    h('strong', { text: session.error.kind === 'head_changed' ? 'Merge request changed' : 'Review problem' }),
    h('p', { text: session.error.message }),
    session.error.detail ? h('p', { class: 'muted', text: session.error.detail }) : null,
    h('button', { type: 'button', class: 'btn', on: { click: handlers.onRun } }, session.error.kind === 'head_changed' ? 'Re-run review on the new commit' : 'Try again')) : null;

  const pe = session.postError;
  const postError = pe ? h('div', { class: 'banner error', role: 'alert', tabindex: '-1', 'data-outcome': '' },
    h('strong', { text: pe.kind === 'head_changed' ? 'Merge request changed' : pe.kind === 'post_error' ? (pe.step === 'save' ? 'Saving problem' : 'Posting problem') : 'Could not reach the bridge' }),
    h('p', { text: pe.message }),
    pe.detail ? h('p', { class: 'muted', text: pe.detail }) : null,
    pe.kind === 'head_changed'
      ? h('button', { type: 'button', class: 'btn', on: { click: handlers.onRun } }, 'Re-run review on the new commit')
      : h('button', { type: 'button', class: 'btn', on: { click: handlers.onRetryPost } }, 'Retry post')) : null;

  // Saved history for this commit, with the one action it can need: sending the Slack reply that did not go out.
  const reviewed = historyOf(mr) === 'reviewed';
  const notice = session.notice;
  const history = reviewed || notice ? h('div', { class: 'history' },
    reviewed ? h('p', { class: 'muted small', id: 'history-line', text: `Reviewed at this commit. Slack follow-up: ${{ sent: 'sent', pending: 'not sent', off: 'off' }[mr.review.notify] ?? 'not sent'}.` }) : null,
    notice ? h('p', { class: `banner ${notice.tone}`, role: 'status', text: notice.text }) : null,
    reviewed && mr.review.notify === 'pending' && ctx.canNotify ? h('button', { type: 'button', class: 'btn', 'data-focus': 'notify', disabled: session.notifying, on: { click: handlers.onNotify } }, session.notifying ? 'Sending…' : 'Send Slack follow-up') : null) : null;

  const body = h('div', { class: 'detail-body' }, [controls, runNote, account_, skills, history, progress, error, postError, hasDraft ? renderDraft(session, handlers, ui, refs, ctx.canSave) : null]);
  // The scrolling part is rebuilt on every draw: keep its position unless another merge request was opened.
  const top = ui.detailFor === mr.id ? [...(root.children ?? [])].find((c) => c.className === 'detail-body')?.scrollTop : 0;
  ui.detailFor = mr.id;
  root.replaceChildren(...[head, body, hasDraft ? refs.bar : null].filter(Boolean));
  if (top) body.scrollTop = top;
  if (hasDraft) updateCounts(refs, session);
  return refs;
}

function renderDraft(session, handlers, ui, refs, canSave) {
  const { main, suggestions } = groupFindings(session.draft.findings);
  refs.marks = [];
  ui.collapsed ??= new Set();
  ui.details ??= new Set();
  refs.all = h('input', { type: 'checkbox', 'data-focus': 'select-all', on: { change: (e) => handlers.onToggleAll?.(e.target.checked) } });
  const note = dropNote(session.draft);
  const limits = session.draft.limitations ?? [];
  refs.ready = h('span', { class: 'count', role: 'status' });
  refs.post = h('button', { type: 'button', class: 'btn primary', 'data-focus': 'post', on: { click: handlers.onPost } });
  refs.copyMsg = h('span', { class: 'bar-msg small muted', role: 'status' });
  refs.copy = h('button', { type: 'button', class: 'btn', 'data-focus': 'copy', on: { click: async () => {
    const r = await handlers.onCopy?.();
    if (!r) return;
    // Also ends an earlier Copied: a refused copy must not keep saying it worked.
    updateCounts(refs, session);
    refs.copyMsg.textContent = r.text;
    refs.copyMsg.className = `bar-msg small ${r.ok ? 'muted' : 'invalid'}`;
    if (!r.ok) return;
    refs.copy.textContent = '✓ Copied';
    refs.copy.className = 'btn is-done';
    refs.copyTimer = setTimeout(() => updateCounts(refs, session), COPIED_MS);
    refs.copyTimer.unref?.();
  } } });
  // The export takes every finding as it stands, ticked or not. It only reads the draft.
  refs.exportMsg = h('span', { class: 'muted small', role: 'status' });
  const exportBtn = (key, label, run) => h('button', { type: 'button', class: 'btn small', 'data-focus': key, disabled: !session.draft.findings.length, on: { click: async () => { refs.exportMsg.textContent = (await run?.()) ?? ''; } } }, label);
  const outcome = session.outcome;
  // Pinned under the scrolling draft, so selecting, copying and posting never scroll away.
  refs.bar = h('div', { class: 'footer-bar' },
    h('label', { class: 'select-all' }, refs.all, ' Select all'), refs.ready,
    refs.copyMsg,
    h('span', { class: 'bar-msg small muted', title: 'Nothing is posted until you confirm.', text: 'Nothing is posted until you confirm.' }),
    h('div', { class: 'actions' }, refs.copy, refs.post));
  return h('section', { class: 'draft', 'aria-labelledby': 'draft-h' },
    h('div', { class: 'draft-head' }, h('h3', { id: 'draft-h', tabindex: '-1', 'data-focus-fallback': '', text: 'Review draft' }),
      canSave ? h('span', { class: 'export' }, refs.exportMsg, exportBtn('export-md', 'Export Markdown', handlers.onExport)) : null),
    outcome ? h('p', { class: `banner ${outcome.tone}`, role: 'status', tabindex: '-1', 'data-outcome': '', text: outcome.text }) : null,
    note ? h('p', { class: 'muted', text: note }) : null,
    session.draft.incomplete ? h('p', { class: 'banner warn', role: 'status', text: 'Incomplete review: some skills did not finish. Open Review skills to see which.' }) : null,
    limits.map((l) => h('p', { class: 'muted', text: l })),
    main.length ? h('ul', { class: 'findings' }, main.map((f) => findingItem(f, session, handlers, ui, refs))) : h('p', { class: 'muted', text: session.draft.findings.length ? 'Only suggestions were found.' : 'No findings. Nothing to post.' }),
    suggestions.length ? h('details', { class: 'suggestions', open: ui.suggestionsOpen, on: { toggle: (e) => { ui.suggestionsOpen = e.target.open; } } },
      h('summary', { text: `Suggestions (${suggestions.length})` }),
      h('ul', { class: 'findings' }, suggestions.map((f) => findingItem(f, session, handlers, ui, refs)))) : null);
}

const COPIED_MS = 2000;

export function updateCounts(refs, session) {
  if (!refs.ready) return;
  refs.marks.forEach((fn) => fn());
  const n = postableIds(session).length;
  const open = openFindings(session).length;
  refs.all.checked = open > 0 && n === open;
  refs.all.indeterminate = n > 0 && n < open;
  refs.all.disabled = open === 0;
  refs.ready.textContent = `${n} of ${open} ${open === 1 ? 'comment' : 'comments'} selected`;
  // Any change to the selection or the text ends the copied state: the clipboard no longer matches.
  clearTimeout(refs.copyTimer);
  const picked = selectedFindings(session).length;
  refs.copy.textContent = `Copy comments (${picked})`;
  refs.copy.className = 'btn';
  refs.copy.disabled = picked === 0;
  refs.copyMsg.textContent = '';
  refs.post.textContent = `Post ${n} ${n === 1 ? 'comment' : 'comments'}`;
  refs.post.disabled = n === 0 || session.posting || Boolean(session.error) || session.postError?.kind === 'head_changed' || commentProblems(session).length > 0;
}

export function renderConfirm(dialog, { mr, summary, followUp = '' }, handlers) {
  const { count, inline, mrLevel } = summary;
  dialog.replaceChildren(...[
    h('h2', { id: 'confirm-h', text: 'Post comments to GitLab?' }),
    h('p', {}, `Post ${count} ${count === 1 ? 'comment' : 'comments'} to `, h('strong', { text: `${mr.projectPath} !${mr.iid}` }), ` “${mr.title}”.`),
    h('p', { text: `${inline} inline on code, ${mrLevel} as merge request comments.` }),
    followUp ? h('p', { text: `Then, if every comment is posted, 1 reply in the Slack thread that mentions ${ownerName(mr)}:` }) : null,
    followUp ? h('blockquote', { class: 'follow-up', text: followUp }) : null,
    h('p', { class: 'muted', text: 'This only adds comments. Nothing is approved or merged.' }),
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn', on: { click: handlers.onCancel } }, 'Cancel'),
      h('button', { type: 'button', class: 'btn primary', on: { click: handlers.onConfirm } }, `Post ${count} ${count === 1 ? 'comment' : 'comments'}`)),
  ].filter(Boolean));
}

export function renderAsk(dialog, { title, text, confirm }, handlers) {
  dialog.replaceChildren(
    h('h2', { id: 'ask-h', text: title }),
    h('p', { text }),
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn', on: { click: handlers.onCancel } }, 'Cancel'),
      h('button', { type: 'button', class: 'btn primary', on: { click: handlers.onConfirm } }, confirm)));
}

export function renderSettings(dialog, { status, offline, config, profiles, ranges, reviewSkills = [], canReset = false }, handlers) {
  const field = (id, label, control, help) => h('div', { class: 'field' }, h('label', { for: id, text: label }), control, help ? h('p', { class: 'muted small', text: help }) : null);
  const statusLine = offline ? h('p', { class: 'banner warn', text: 'Bridge offline. Start it on this machine, then reopen Settings.' }) : status ? h('ul', { class: 'plain' },
    h('li', { text: `Bridge version ${status.version}` }),
    h('li', { text: status.glabAuthenticated ? '✓ glab is signed in' : '✕ glab is not signed in: run glab auth login' }),
    h('li', { text: status.claudeAvailable ? '✓ Claude CLI found' : '✕ Claude CLI not found' }),
    (() => {
      const who = accountLine(status.claudeAccount, status.configDir);
      return who ? h('li', { id: 'settings-account', text: `${who.ok ? '✓' : '✕'} ${who.text}${who.ok ? ' Code from the merge request is sent to this account.' : ''}` }) : null;
    })()) : h('p', { class: 'muted', text: 'Checking bridge…' });
  const refs = {
    host: h('input', { id: 'set-host', type: 'text', value: config?.gitlabHost ?? '', autocomplete: 'off', placeholder: 'gitlab.example.com' }),
    profile: h('select', { id: 'set-profile' }, profiles.map((p) => h('option', { value: p.value, selected: p.value === (config?.defaultProfile ?? 'frontend') }, p.label))),
    range: h('select', { id: 'set-range' }, ranges.filter((r) => r.value !== 'custom').map((r) => h('option', { value: r.value, selected: r.value === (config?.defaultRange ?? '3d') }, r.label))),
    excluded: h('input', { id: 'set-excluded', type: 'text', value: (config?.excludedSkills ?? []).join(', '), autocomplete: 'off' }),
    extras: reviewSkills.map((k) => h('input', { type: 'checkbox', value: k.name, checked: (config?.extraSkills ?? []).includes(k.name), 'aria-label': `Always add ${k.name}` })),
    followUp: h('input', { id: 'set-follow-up', type: 'checkbox', checked: config?.followUpEnabled !== false }),
    template: h('textarea', { id: 'set-template', class: 'comment', rows: 3, maxlength: FOLLOW_UP_MAX, value: config?.followUpTemplate || DEFAULT_FOLLOW_UP }),
  };
  dialog.replaceChildren(
    h('h2', { id: 'settings-h', text: 'Settings' }),
    h('h3', { text: 'Bridge status' }), statusLine,
    h('form', { id: 'settings-form', on: { submit: (e) => { e.preventDefault(); handlers.onSave(refs); } } },
      field('set-host', 'GitLab host', refs.host, 'Only links on this host are accepted.'),
      field('set-profile', 'Default review profile', refs.profile),
      field('set-range', 'Default date range', refs.range),
      field('set-excluded', 'Excluded skills', refs.excluded, 'Comma separated skill names that never run.'),
      h('fieldset', { class: 'extras' }, h('legend', { text: 'Extra review skills' }),
        reviewSkills.length ? h('ul', { class: 'plain nolist' }, reviewSkills.map((k, i) => h('li', {}, h('label', { class: 'check' }, refs.extras[i], ` ${k.name}`)))) : h('p', { class: 'muted small', text: offline ? 'Reopen Settings when the bridge is online.' : 'No review skills found on this machine.' }),
        h('p', { class: 'muted small', text: 'Ticked skills run on every review, in addition to the ones the page picks.' })),
      h('fieldset', { class: 'extras' }, h('legend', { text: 'Follow-up message' }),
        h('label', { class: 'check' }, refs.followUp, ' After posting review comments, reply in the Slack thread the merge request was shared in and mention whoever shared it'),
        field('set-template', 'Message', refs.template, 'Use {{owner}} for the Slack mention of whoever shared the link. It is sent to Slack only, never as a GitLab comment. Leave it empty to go back to the default message.')),
      h('p', { id: 'settings-msg', class: 'muted', role: 'status' }),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', on: { click: handlers.onClose } }, 'Close'), h('button', { type: 'submit', class: 'btn primary', disabled: offline }, 'Save settings'))),
    h('h3', { text: 'Preferences' }),
    h('p', { class: 'muted small', text: 'Your remembered channel, date range and assignee filter.' }),
    h('button', { type: 'button', class: 'btn', disabled: !canReset, on: { click: handlers.onReset } }, 'Reset my preferences'),
    h('p', { id: 'prefs-msg', class: 'muted small', role: 'status' }));
  return refs;
}

// Re-rendering replaces controls, which drops keyboard focus to <body>. Put it back on the same control, or on the
// region that took its place, but only when focus was inside the panel or on a keyed control, so typing is never interrupted.
export function preserveFocus(panel, render) {
  const active = doc.activeElement;
  const key = active?.getAttribute?.('data-focus');
  const inside = Boolean(active && active !== doc.body && (key || panel.contains?.(active)));
  render();
  if (!inside || active.isConnected === true) return;
  const same = key && doc.querySelector(`[data-focus="${key}"]`);
  if (same && !same.disabled) return same.focus();
  (panel.querySelector?.('[data-focus-fallback]') ?? panel).focus?.();
}

// A disabled or replaced control leaves focus on <body>; after a post or a failed review, move it to the result, unless the user went elsewhere.
export function focusOutcome(panel) {
  const active = doc.activeElement;
  if (active && active !== doc.body && !panel.contains?.(active)) return;
  panel.querySelector?.('[data-outcome]')?.focus?.();
}

export const openDialog = (dialog) => (dialog.showModal ? dialog.showModal() : dialog.setAttribute('open', ''));
export const closeDialog = (dialog) => (dialog.close ? dialog.close() : dialog.removeAttribute('open'));
