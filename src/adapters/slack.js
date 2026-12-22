import { extractMrUrls } from '../core/mr-url.js';
import { SLACK_CHANNEL as CHANNEL_ID, SLACK_TS, SLACK_USER, slackThread } from '../core/follow-up.js';

const MAX_PAGES = 5;

export const UNVERIFIED = 'unverified_shape';

const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const asText = (v) => (typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v));

const firstArray = (payload, keys) => {
  if (Array.isArray(payload)) return payload;
  const o = asObject(payload);
  if (!o) return null;
  for (const k of keys) if (Array.isArray(o[k])) return o[k];
  return null;
};

const firstString = (payload, keys) => {
  if (typeof payload === 'string') return payload;
  const o = asObject(payload);
  if (!o) return null;
  for (const k of keys) if (typeof o[k] === 'string') return o[k];
  return null;
};

// Cursors come back inside prose, quoted with backticks or double quotes.
const CURSOR_TEXT = /cursor[^`"\n]{0,24}[`"]([^`"\n]+)[`"]/i;
const textCursor = (text) => (typeof text === 'string' ? text.match(CURSOR_TEXT)?.[1] ?? null : null);

const parseChannelText = (text) => {
  const out = [];
  const seen = new Set();
  for (const m of text.matchAll(/#?([\w.-]{1,80})[^\w]{0,12}(?:ID:?[^\w\n]{0,8})?\(?\b([CGD][A-Z0-9]{8,})\b\)?/g)) {
    if (!seen.has(m[2])) {
      seen.add(m[2]);
      out.push({ id: m[2], name: m[1] });
    }
  }
  return out;
};

export function parseChannels(payload) {
  const list = firstArray(payload, ['channels', 'results', 'items', 'data']);
  if (list) {
    const channels = list
      .map((c) => (typeof c === 'string' ? { id: '', name: c.replace(/^#/, '') } : { id: asText(c?.id ?? c?.channel_id ?? ''), name: asText(c?.name ?? c?.channel_name ?? c?.name_normalized ?? '').replace(/^#/, '') }))
      .filter((c) => c.id || c.name);
    if (channels.length || list.length === 0) return { state: 'ok', channels, cursor: nextCursor(payload) };
    return { state: UNVERIFIED, channels: [], cursor: null };
  }
  const text = firstString(payload, ['result', 'results', 'channels', 'text']);
  if (text) {
    const channels = parseChannelText(text);
    if (channels.length) return { state: 'ok', channels, cursor: nextCursor(payload) ?? textCursor(text) };
  }
  return { state: UNVERIFIED, channels: [], cursor: null };
}

export const toSeconds = (v) => {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : /^\d+(\.\d+)?$/.test(String(v)) ? Number(v) : NaN;
  if (Number.isFinite(n)) return n > 1e12 ? n / 1000 : n;
  const t = Date.parse(String(v));
  return Number.isNaN(t) ? null : t / 1000;
};

const nextCursor = (payload) => {
  const o = asObject(payload);
  const c = o?.next_cursor ?? o?.nextCursor ?? o?.response_metadata?.next_cursor ?? o?.cursor;
  return typeof c === 'string' && c ? c : null;
};

const messageText = (m) => [m?.text, m?.message, m?.body, m?.permalink, ...(Array.isArray(m?.attachments) ? m.attachments.map((a) => `${a?.title_link ?? ''} ${a?.text ?? ''}`) : [])].map(asText).join('\n');

// A free-text transcript carries no per-message timestamps, but the server has
// already applied oldest/latest, so the range counts as applied.
const undated = (m) => m.ts == null && m.serverFiltered !== true;

// The detailed transcript: one "=== Message from Name <email> (U…) at … ===" header per message, then a "Message TS:" line.
const HEAD = /^=== Message from (.+?)(?: <([^<>\s]+@[^<>\s]+)>)? \(([A-Z][A-Z0-9]{2,})\) at .* ===\s*$/;

// One entry per message that carries its own timestamp, so a link can be traced to its thread. Null when the text has none.
function transcriptMessages(text) {
  const blocks = [];
  for (const line of text.split('\n')) {
    const m = line.match(HEAD);
    if (m) blocks.push({ poster: { name: m[1].trim(), email: (m[2] ?? '').toLowerCase(), id: m[3] }, lines: [] });
    else if (blocks.length) blocks[blocks.length - 1].lines.push(line);
  }
  const out = blocks.map((b) => ({ ts: null, text: b.lines.join('\n'), serverFiltered: true, threadTs: b.lines.find((l) => l.startsWith('Message TS: '))?.slice(12).trim() ?? '', poster: b.poster }));
  return out.length && out.every((m) => SLACK_TS.test(m.threadTs)) ? out : null;
}

export function parseMessages(payload) {
  const list = firstArray(payload, ['messages', 'results', 'items', 'data']);
  if (list && list.every((m) => asObject(m))) {
    return { state: 'ok', messages: list.map((m) => ({ ts: toSeconds(m.ts ?? m.timestamp ?? m.date ?? m.time), text: messageText(m), threadTs: [m.thread_ts, m.ts].find((t) => typeof t === 'string') ?? '', poster: { id: asText(m.user ?? m.user_id), name: asText(m.user_name ?? m.username), email: '' } })), cursor: nextCursor(payload) };
  }
  const o = asObject(payload);
  const text = firstString(payload, ['results', 'text', 'messages']);
  if (typeof text === 'string') return { state: 'ok', messages: transcriptMessages(text) ?? [{ ts: null, text, serverFiltered: true }], cursor: nextCursor(payload) ?? textCursor(asText(o?.pagination_info)) };
  return { state: UNVERIFIED, messages: [], cursor: null };
}

export function mrUrlsFromMessages(messages, { oldest, latest } = {}) {
  const bounded = oldest != null || latest != null;
  const inRange = messages.filter((m) => (m.serverFiltered === true ? true : m.ts == null ? !bounded : (oldest == null || m.ts >= oldest) && (latest == null || m.ts <= latest)));
  // A link shared more than once belongs to the thread of its earliest message.
  const sources = new Map();
  for (const m of inRange) {
    if (!SLACK_TS.test(m.threadTs ?? '')) continue;
    for (const url of extractMrUrls(m.text)) if (!sources.has(url) || Number(m.threadTs) < Number(sources.get(url).threadTs)) sources.set(url, { threadTs: m.threadTs, poster: m.poster });
  }
  return { urls: extractMrUrls(inRange.map((m) => m.text).join('\n')), sources, rangeApplied: messages.every((m) => !undated(m)) };
}

export function slackClient(call) {
  // slack_search_channels rejects a call with no keywords/natural_language_query,
  // so the unfiltered listing comes from slack_list_user_channels and a typed
  // query filters it by name.
  const listChannels = async (query = '') => {
    const base = { limit: 200, exclude_archived: true };
    const channels = [];
    let cursor = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const parsed = parseChannels(await call('Slack', 'slack_list_user_channels', cursor ? { ...base, cursor } : base));
      if (parsed.state !== 'ok') return { state: parsed.state, channels: [] };
      channels.push(...parsed.channels);
      cursor = parsed.cursor;
      if (!cursor) break;
    }
    const q = query.trim().replace(/^#/, '').toLowerCase();
    return { state: 'ok', channels: q ? channels.filter((c) => c.name.toLowerCase().includes(q)) : channels };
  };

  const readMrUrls = async ({ channel, channels = [], range }) => {
    const typed = channel.trim().replace(/^#/, '');
    const match = channels.find((c) => c.id === typed || c.name === typed);
    const value = CHANNEL_ID.test(typed) ? typed : match?.id;
    if (!value) return { state: 'channel_unresolved', urls: [] };
    const base = { channel_id: value, oldest: String(range.oldest), latest: String(range.latest), limit: 100, response_format: 'detailed' };

    const messages = [];
    let cursor = null;
    let truncated = false;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const parsed = parseMessages(await call('Slack', 'slack_read_channel', cursor ? { ...base, cursor } : base));
      if (parsed.state !== 'ok') return { state: UNVERIFIED, urls: [] };
      messages.push(...parsed.messages);
      cursor = parsed.cursor;
      if (!cursor) break;
      truncated = page === MAX_PAGES - 1;
    }
    const bounded = range?.oldest != null || range?.latest != null;
    if (bounded && messages.length && messages.every(undated)) return { state: UNVERIFIED, urls: [] };
    const { urls, sources, rangeApplied } = mrUrlsFromMessages(messages, range);
    for (const s of sources.values()) s.channelId = value;
    return { state: 'ok', urls, sources, rangeApplied, messageCount: messages.length, truncated, undated: messages.filter(undated).length };
  };

  // The Slack user to mention: whoever shared the link when that is the author, otherwise a single search match. Null when unsure.
  const findOwner = async ({ poster, author, authorName }) => {
    const same = (a, b) => Boolean(a) && Boolean(b) && a.trim().toLowerCase() === b.trim().toLowerCase();
    if (SLACK_USER.test(poster?.id ?? '') && (same(poster.name, authorName) || same(poster.name, author) || same(poster.email?.split('@')[0], author))) return poster.id;
    const query = authorName || author;
    if (!query) return null;
    // The shape of this reply is unverified, so it is only trusted when it names the author and exactly one user id.
    const text = asText(await call('Slack', 'slack_search_users', { query }));
    const ids = new Set((text.match(/\b[UW][A-Z0-9]{8,}\b/g) ?? []).filter((id) => /\d/.test(id)));
    return ids.size === 1 && text.toLowerCase().includes(query.toLowerCase()) ? [...ids][0] : null;
  };

  const sendReply = (thread, message) => {
    const t = slackThread(thread);
    if (!t) throw new Error('not a Slack thread');
    return call('Slack', 'slack_send_message', { channel_id: t.channelId, thread_ts: t.threadTs, message });
  };

  return { listChannels, readMrUrls, findOwner, sendReply };
}
