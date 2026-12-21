import { REVIEW_STATUS, groupFindings, fileLabel, isPosted, postableIds, dropNote, isSafeLink, statusOf } from './state.js';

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

const STATE_LABEL = { opened: 'Opened', merged: 'Merged', closed: 'Closed' };
const SEVERITY_MARK = { Critical: '!!', Major: '!', Minor: '–', Suggestion: '+' };

export const stageLabel = (stage) => {
  const s = String(stage || 'running').replace(/[_-]+/g, ' ').trim();
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}…`;
};

export function renderBanner(root, notices, handlers) {
  root.hidden = notices.length === 0;
  root.replaceChildren(...notices.map((n) => h('div', { class: `banner ${n.tone ?? 'info'}` },
    h('strong', { text: n.title }),
    h('p', { text: n.message }),
    n.steps ? h('ol', {}, n.steps.map((s) => h('li', {}, s.code ? [s.text, ' ', h('code', { text: s.code })] : s.text))) : null,
    n.readme ? h('p', {}, h('a', { href: 'README.md', target: '_blank', rel: 'noopener' }, 'Open the README')) : null,
    n.retry ? h('button', { type: 'button', class: 'btn', on: { click: () => handlers.onRetry(n.id) } }, n.retry) : null)));
}

export function renderList(root, { mrs, visible, selectedId, checked, sessions }, handlers) {
  const ul = root;
  if (!visible.length) {
    ul.replaceChildren(h('li', { class: 'empty' }, mrs.length ? 'No merge requests match this assignee filter.' : 'No merge requests yet. Find them in a Slack channel, or paste links in the box above.'));
    return;
  }
  ul.replaceChildren(...visible.map((mr) => {
    const status = REVIEW_STATUS[statusOf(sessions.get(mr.id))];
    const assignee = mr.assignees?.length ? mr.assignees.join(', ') : 'unassigned';
    return h('li', { class: `row${mr.id === selectedId ? ' is-selected' : ''}` },
      h('input', { type: 'checkbox', class: 'row-check', checked: checked.has(mr.id), 'aria-label': `Select !${mr.iid} ${mr.title} for review`, 'data-focus': `check-${mr.id}`, on: { change: (e) => handlers.onCheck(mr.id, e.target.checked) } }),
      h('button', { type: 'button', class: 'row-main', 'aria-current': mr.id === selectedId ? 'true' : null, 'data-focus': `row-${mr.id}`, on: { click: () => handlers.onSelect(mr.id) } },
        h('span', { class: 'row-title', text: mr.title }),
        h('span', { class: 'row-meta' }, h('span', { class: 'mono', text: `${mr.projectPath} !${mr.iid}` }), ` · ${mr.sourceBranch} → ${mr.targetBranch}`),
        h('span', { class: 'row-meta', text: `${mr.author || 'unknown author'} · ${assignee}` }),
        h('span', { class: 'row-chips' },
          chip(STATE_LABEL[mr.state] ?? mr.state ?? 'Unknown', `state-${mr.state}`),
          mr.draft ? chip('Draft', 'state-draft') : null,
          chip(`${status.mark} ${status.label}`, `review-${statusOf(sessions.get(mr.id))}`)),
      ));
  }));
}

function findingItem(f, session, handlers, readOnly) {
  const label = fileLabel(f);
  const result = session.results.get(f.id);
  const locked = readOnly || isPosted(session, f.id);
  const text = h('textarea', { class: 'comment', rows: 4, 'aria-label': `Comment for ${label}`, value: f.comment ?? '', readOnly: locked, on: { input: (e) => handlers.onEdit(f.id, e.target.value) } });
  return h('li', { class: 'finding' },
    h('div', { class: 'finding-head' },
      h('input', { type: 'checkbox', checked: session.selected.has(f.id), disabled: locked, 'aria-label': `Include comment on ${label}`, 'data-focus': `finding-${f.id}`, on: { change: (e) => handlers.onToggle(f.id, e.target.checked) } }),
      chip(`${SEVERITY_MARK[f.severity] ?? ''} ${f.severity}`.trim(), `sev-${String(f.severity).toLowerCase()}`),
      chip(label, 'loc mono'),
      f.duplicate ? chip('Possible duplicate', 'warn') : null,
      result ? resultChip(result) : null),
    text,
    h('details', { class: 'evidence' }, h('summary', { text: 'Evidence' }), h('pre', { text: f.evidence || 'No evidence text.' })),
  );
}

const resultChip = (r) => {
  if (r.status === 'posted') return chip(`✓ Posted${r.mode === 'mr_note' ? ' as MR comment' : ''}`, 'res-ok');
  if (r.status === 'skipped_duplicate') return chip('↷ Skipped, already commented', 'res-skip');
  return chip(`✕ Failed: ${r.error || 'unknown reason'}`, 'res-fail');
};

export function renderDetail(root, ctx, handlers) {
  const { mr, session, profiles, profile, ui } = ctx;
  const refs = {};
  if (!mr) {
    root.replaceChildren(h('div', { class: 'empty' }, 'Select a merge request to review it.'));
    return refs;
  }
  const running = session.phase === 'running';
  const hasDraft = ['draft', 'posted', 'partial'].includes(session.phase) && session.draft;
  const planned = session.planned;

  const head = h('div', { class: 'detail-head' },
    h('h2', {}, isSafeLink(mr.url) ? h('a', { href: mr.url, target: '_blank', rel: 'noopener noreferrer', text: mr.title }) : mr.title),
    h('div', { class: 'chips' }, chip(mr.sourceBranch, 'branch mono'), h('span', { 'aria-label': 'into', text: '→' }), chip(mr.targetBranch, 'branch mono'), chip(`${mr.projectPath} !${mr.iid}`, 'proj mono'), mr.draft ? chip('Draft', 'state-draft') : null));

  const profileSelect = h('select', { id: 'profile', disabled: running, on: { change: (e) => handlers.onProfile(e.target.value) } }, profiles.map((p) => h('option', { value: p.value, selected: p.value === profile }, p.label)));
  const skills = h('details', { class: 'skills', open: ui.skillsOpen, on: { toggle: (e) => { ui.skillsOpen = e.target.open; } } },
    h('summary', { text: `Review skills (${planned?.selected?.length ?? 0})` }),
    !planned ? h('p', { class: 'muted', text: session.planError ? 'Skills could not be planned. The review will choose them itself.' : 'Planning skills…' }) : [
      h('ul', { class: 'plain' }, planned.selected.map((s) => h('li', {}, h('strong', { class: 'mono', text: s.skill }), ` — ${s.reason}`))),
      planned.skipped?.length ? h('p', { class: 'muted' }, 'Skipped:') : null,
      planned.skipped?.length ? h('ul', { class: 'plain muted' }, planned.skipped.map((s) => h('li', {}, h('span', { class: 'mono', text: s.skill }), ` — ${s.reason}`))) : null,
    ]);

  refs.run = h('button', { type: 'button', class: 'btn primary', disabled: running, on: { click: handlers.onRun } }, running ? 'Reviewing…' : hasDraft ? 'Run review again' : 'Run review');
  const controls = h('div', { class: 'controls' }, h('div', { class: 'field' }, h('label', { for: 'profile', text: 'Review profile' }), profileSelect), refs.run);

  const progress = running ? h('p', { class: 'progress', role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), stageLabel(session.stage)) : null;
  const error = session.error ? h('div', { class: 'banner error', role: 'alert' },
    h('strong', { text: session.error.kind === 'head_changed' ? 'Merge request changed' : 'Review problem' }),
    h('p', { text: session.error.message }),
    session.error.detail ? h('p', { class: 'muted', text: session.error.detail }) : null,
    h('button', { type: 'button', class: 'btn', on: { click: handlers.onRun } }, session.error.kind === 'head_changed' ? 'Re-run review on the new commit' : 'Try again')) : null;

  root.replaceChildren(...[head, controls, skills, progress, error, hasDraft ? renderDraft(session, handlers, ui, refs) : null].filter(Boolean));
  if (hasDraft) updateCounts(refs, session);
  return refs;
}

function renderDraft(session, handlers, ui, refs) {
  const { main, suggestions } = groupFindings(session.draft.findings);
  const readOnly = session.phase === 'posted';
  const note = dropNote(session.draft);
  const limits = session.draft.limitations ?? [];
  refs.ready = h('span', { class: 'count', role: 'status' });
  refs.post = h('button', { type: 'button', class: 'btn primary', on: { click: handlers.onPost } });
  const outcome = session.outcome;
  return h('section', { class: 'draft', 'aria-labelledby': 'draft-h' },
    h('div', { class: 'draft-head' }, h('h3', { id: 'draft-h', text: 'Review draft' }), refs.ready),
    outcome ? h('p', { class: `banner ${outcome.tone}`, role: 'status', text: outcome.text }) : null,
    note ? h('p', { class: 'muted', text: note }) : null,
    limits.map((l) => h('p', { class: 'muted', text: l })),
    main.length ? h('ul', { class: 'findings' }, main.map((f) => findingItem(f, session, handlers, readOnly))) : h('p', { class: 'muted', text: session.draft.findings.length ? 'Only suggestions were found.' : 'No findings. Nothing to post.' }),
    suggestions.length ? h('details', { class: 'suggestions', open: ui.suggestionsOpen, on: { toggle: (e) => { ui.suggestionsOpen = e.target.open; } } },
      h('summary', { text: `Suggestions (${suggestions.length})` }),
      h('ul', { class: 'findings' }, suggestions.map((f) => findingItem(f, session, handlers, readOnly)))) : null,
    h('div', { class: 'footer-bar' },
      h('p', { class: 'muted', text: 'Confirm before posting. Nothing is posted until you confirm.' }),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', on: { click: handlers.onCopy } }, 'Copy comments'), refs.post)));
}

export function updateCounts(refs, session) {
  if (!refs.ready) return;
  const n = postableIds(session).length;
  refs.ready.textContent = `${n} ${n === 1 ? 'comment' : 'comments'} ready`;
  refs.post.textContent = `Post ${n} ${n === 1 ? 'comment' : 'comments'}`;
  refs.post.disabled = n === 0 || session.posting || Boolean(session.error);
}

export function renderConfirm(dialog, { mr, summary }, handlers) {
  const { count, inline, mrLevel } = summary;
  dialog.replaceChildren(
    h('h2', { id: 'confirm-h', text: 'Post comments to GitLab?' }),
    h('p', {}, `Post ${count} ${count === 1 ? 'comment' : 'comments'} to `, h('strong', { text: `${mr.projectPath} !${mr.iid}` }), ` “${mr.title}”.`),
    h('p', { text: `${inline} inline on code, ${mrLevel} as merge request comments.` }),
    h('p', { class: 'muted', text: 'This only adds comments. Nothing is approved or merged.' }),
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn', on: { click: handlers.onCancel } }, 'Cancel'),
      h('button', { type: 'button', class: 'btn primary', on: { click: handlers.onConfirm } }, `Post ${count} ${count === 1 ? 'comment' : 'comments'}`)));
}

export function renderSettings(dialog, { status, offline, config, profiles, ranges }, handlers) {
  const field = (id, label, control, help) => h('div', { class: 'field' }, h('label', { for: id, text: label }), control, help ? h('p', { class: 'muted small', text: help }) : null);
  const statusLine = offline ? h('p', { class: 'banner warn', text: 'Bridge offline. Start it on this machine, then reopen Settings.' }) : status ? h('ul', { class: 'plain' },
    h('li', { text: `Bridge version ${status.version}` }),
    h('li', { text: status.glabAuthenticated ? '✓ glab is signed in' : '✕ glab is not signed in: run glab auth login' }),
    h('li', { text: status.claudeAvailable ? '✓ Claude CLI found' : '✕ Claude CLI not found' })) : h('p', { class: 'muted', text: 'Checking bridge…' });
  const refs = {
    host: h('input', { id: 'set-host', type: 'text', value: config?.gitlabHost ?? '', autocomplete: 'off', placeholder: 'gitlab.example.com' }),
    profile: h('select', { id: 'set-profile' }, profiles.map((p) => h('option', { value: p.value, selected: p.value === (config?.defaultProfile ?? 'frontend') }, p.label))),
    range: h('select', { id: 'set-range' }, ranges.filter((r) => r.value !== 'custom').map((r) => h('option', { value: r.value, selected: r.value === (config?.defaultRange ?? '3d') }, r.label))),
    excluded: h('input', { id: 'set-excluded', type: 'text', value: (config?.excludedSkills ?? []).join(', '), autocomplete: 'off' }),
  };
  dialog.replaceChildren(
    h('h2', { id: 'settings-h', text: 'Settings' }),
    h('h3', { text: 'Bridge status' }), statusLine,
    h('form', { id: 'settings-form', on: { submit: (e) => { e.preventDefault(); handlers.onSave(refs); } } },
      field('set-host', 'GitLab host', refs.host, 'Only links on this host are accepted.'),
      field('set-profile', 'Default review profile', refs.profile),
      field('set-range', 'Default date range', refs.range),
      field('set-excluded', 'Excluded skills', refs.excluded, 'Comma separated skill names that never run.'),
      h('p', { id: 'settings-msg', class: 'muted', role: 'status' }),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', on: { click: handlers.onClose } }, 'Close'), h('button', { type: 'submit', class: 'btn primary', disabled: offline }, 'Save settings'))));
  return refs;
}

export const openDialog = (dialog) => (dialog.showModal ? dialog.showModal() : dialog.setAttribute('open', ''));
export const closeDialog = (dialog) => (dialog.close ? dialog.close() : dialog.removeAttribute('open'));
