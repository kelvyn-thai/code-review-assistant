import { extractMrUrls } from '../core/mr-url.js';

export const SLACK = 'Slack';
const MAX_PAGES = 5;
const CHANNEL_ID = /^[CGD][A-Z0-9]{8,}$/;

export const UNVERIFIED = 'unverified_shape';
export const ARGS_UNKNOWN = 'args_unknown';

const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const asText = (v) => (typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v));

export const propertyNames = (schema) => Object.keys(asObject(schema?.properties) ?? {});

export function pickArg(schema, candidates) {
  const names = propertyNames(schema);
  return candidates.find((c) => names.includes(c)) ?? null;
}

export const requiredNames = (schema) => (Array.isArray(schema?.required) ? schema.required : []);

const firstArray = (payload, keys) => {
  if (Array.isArray(payload)) return payload;
  const o = asObject(payload);
  if (!o) return null;
  for (const k of keys) if (Array.isArray(o[k])) return o[k];
  return null;
};

const parseChannelText = (text) => {
  const out = [];
  const seen = new Set();
  for (const m of text.matchAll(/#?([\w.-]{1,80})[^\n\w]{0,12}\(?\b(?:ID:?\s*)?([CGD][A-Z0-9]{8,})\b\)?/g)) {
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
    if (channels.length || list.length === 0) return { state: 'ok', channels };
    return { state: UNVERIFIED, channels: [] };
  }
  const o = asObject(payload);
  const text = typeof payload === 'string' ? payload : typeof o?.results === 'string' ? o.results : null;
  if (text) {
    const channels = parseChannelText(text);
    if (channels.length) return { state: 'ok', channels };
  }
  return { state: UNVERIFIED, channels: [] };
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

export function parseMessages(payload) {
  const list = firstArray(payload, ['messages', 'results', 'items', 'data']);
  if (list && list.every((m) => asObject(m))) {
    return { state: 'ok', messages: list.map((m) => ({ ts: toSeconds(m.ts ?? m.timestamp ?? m.date ?? m.time), text: messageText(m) })), cursor: nextCursor(payload) };
  }
  const o = asObject(payload);
  const text = typeof payload === 'string' ? payload : ['results', 'text', 'messages'].map((k) => o?.[k]).find((v) => typeof v === 'string');
  if (typeof text === 'string') return { state: 'ok', messages: [{ ts: null, text }], cursor: nextCursor(payload) };
  return { state: UNVERIFIED, messages: [], cursor: null };
}

export function mrUrlsFromMessages(messages, { oldest, latest } = {}) {
  const bounded = oldest != null || latest != null;
  const inRange = messages.filter((m) => (m.ts == null ? !bounded : (oldest == null || m.ts >= oldest) && (latest == null || m.ts <= latest)));
  return { urls: extractMrUrls(inRange.map((m) => m.text).join('\n')), rangeApplied: messages.every((m) => m.ts != null) };
}

export function slackClient(call, mcp) {
  const schemas = new Map();
  const schemaOf = (tool) => {
    if (!schemas.has(tool)) schemas.set(tool, Promise.resolve(mcp.describeTool(SLACK, tool)).then((d) => d?.inputSchema ?? null, () => null));
    return schemas.get(tool);
  };

  const listChannels = async (query = '') => {
    const schema = await schemaOf('slack_search_channels');
    const queryArg = pickArg(schema, ['query', 'q', 'search', 'text', 'name']);
    const limitArg = pickArg(schema, ['limit', 'count', 'max_results']);
    if (!schema || requiredNames(schema).some((n) => n !== queryArg && n !== limitArg)) return { state: ARGS_UNKNOWN, channels: [] };
    const input = { ...(queryArg ? { [queryArg]: query } : {}), ...(limitArg ? { [limitArg]: 100 } : {}) };
    return parseChannels(await call('Slack', 'slack_search_channels', input));
  };

  const readMrUrls = async ({ channel, channels = [], range }) => {
    const schema = await schemaOf('slack_read_channel');
    const idArg = pickArg(schema, ['channel_id', 'channelId']);
    const channelArg = idArg ?? pickArg(schema, ['channel', 'channel_name']);
    if (!schema || !channelArg) return { state: ARGS_UNKNOWN, urls: [] };
    const typed = channel.trim().replace(/^#/, '');
    const match = channels.find((c) => c.id === typed || c.name === typed);
    const value = idArg ? (CHANNEL_ID.test(typed) ? typed : match?.id) : typed;
    if (!value) return { state: 'channel_unresolved', urls: [] };
    const oldestArg = pickArg(schema, ['oldest', 'oldest_ts', 'after', 'start']);
    const latestArg = pickArg(schema, ['latest', 'latest_ts', 'before', 'end']);
    const limitArg = pickArg(schema, ['limit', 'count', 'max_results']);
    const cursorArg = pickArg(schema, ['cursor', 'next_cursor', 'page_token']);
    const base = { [channelArg]: value, ...(oldestArg ? { [oldestArg]: String(range.oldest) } : {}), ...(latestArg ? { [latestArg]: String(range.latest) } : {}), ...(limitArg ? { [limitArg]: 200 } : {}) };

    const messages = [];
    let cursor = null;
    let truncated = false;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const parsed = parseMessages(await call('Slack', 'slack_read_channel', cursor && cursorArg ? { ...base, [cursorArg]: cursor } : base));
      if (parsed.state !== 'ok') return { state: UNVERIFIED, urls: [] };
      messages.push(...parsed.messages);
      cursor = parsed.cursor;
      if (!cursor || !cursorArg) break;
      truncated = page === MAX_PAGES - 1;
    }
    const bounded = range?.oldest != null || range?.latest != null;
    if (bounded && messages.length && messages.every((m) => m.ts == null)) return { state: UNVERIFIED, urls: [] };
    const { urls, rangeApplied } = mrUrlsFromMessages(messages, range);
    return { state: 'ok', urls, rangeApplied, messageCount: messages.length, truncated, undated: messages.filter((m) => m.ts == null).length };
  };

  return { listChannels, readMrUrls };
}
