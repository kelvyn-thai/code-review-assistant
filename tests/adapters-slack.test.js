import test from 'node:test';
import assert from 'node:assert/strict';
import { parseChannels, parseMessages, mrUrlsFromMessages, slackClient, UNVERIFIED } from '../src/adapters/slack.js';
import { resolveRange } from '../src/core/date-range.js';

// Every payload below is SYNTHETIC. Real Slack connector payload shapes are UNVERIFIED.
const U1 = 'https://gitlab.example.com/acme/dashboard/-/merge_requests/1537';
const U2 = 'https://gitlab.example.com/acme/portal/-/merge_requests/624';

const LIST_PAGE_1 = '## My Channels (showing 2, more results available)\n\n### #alpha-team\n- **ID:** C0AAAAAAAAA\n- **Type:** Public Channel\n- **Topic:** x\n- **Archived:** No\n\n### #beta\n- **ID:** C0BBBBBBBBB\n- **Type:** Private Channel\n- **Archived:** No\n\n---\nPagination: More results available. Use cursor: "YWJj=="\n';
const LIST_PAGE_2 = '## My Channels (showing 1)\n\n### #gamma\n- **ID:** C0CCCCCCCCC\n- **Type:** Public Channel\n- **Archived:** No\n';

test('synthetic channel shapes: array of objects, wrapped array, id-name text, plain names', () => {
  assert.deepEqual(parseChannels([{ id: 'C0123456789', name: 'team-reviews' }]).channels, [{ id: 'C0123456789', name: 'team-reviews' }]);
  assert.deepEqual(parseChannels({ channels: [{ channel_id: 'C0123456789', channel_name: '#team-reviews' }] }).channels, [{ id: 'C0123456789', name: 'team-reviews' }]);
  assert.deepEqual(parseChannels({ results: 'Channels:\n#team-reviews (ID: C0123456789)\n#general (ID: C0123456790)' }).channels.map((c) => c.id), ['C0123456789', 'C0123456790']);
  assert.deepEqual(parseChannels(['team-reviews']).channels, [{ id: '', name: 'team-reviews' }]);
});

test('the markdown listing of slack_list_user_channels is parsed with its cursor', () => {
  const page = parseChannels({ result: LIST_PAGE_1 });
  assert.equal(page.state, 'ok');
  assert.deepEqual(page.channels, [{ id: 'C0AAAAAAAAA', name: 'alpha-team' }, { id: 'C0BBBBBBBBB', name: 'beta' }]);
  assert.equal(page.cursor, 'YWJj==');
  assert.equal(parseChannels({ result: LIST_PAGE_2 }).cursor, null);
});

test('unknown channel shapes are reported as unverified, not guessed', () => {
  assert.equal(parseChannels({ weird: 1 }).state, UNVERIFIED);
  assert.equal(parseChannels(42).state, UNVERIFIED);
  assert.equal(parseChannels({ results: 'nothing useful here' }).state, UNVERIFIED);
  assert.equal(parseChannels([]).state, 'ok');
});

test('synthetic message shapes: messages array, bare array, text result, nested attachments', () => {
  const a = parseMessages({ messages: [{ ts: '1700000000.0001', text: `see <${U1}|!1537>` }] });
  assert.equal(a.state, 'ok');
  assert.equal(a.messages[0].ts, 1700000000.0001);
  assert.equal(parseMessages([{ text: U1 }]).messages.length, 1);
  assert.equal(parseMessages({ results: `Message from a at 2026-01-01: ${U1}` }).messages[0].ts, null);
  assert.match(parseMessages({ messages: [{ attachments: [{ title_link: U2 }] }] }).messages[0].text, /624/);
});

test('a free-text transcript is server-filtered and its cursor is read from pagination_info', () => {
  const text = parseMessages({ messages: `Channel: #alpha-team (C0AAAAAAAAA)\n\nalice: ${U1}`, pagination_info: 'For the next page use cursor `YWJj==`' });
  assert.equal(text.state, 'ok');
  assert.deepEqual(text.messages, [{ ts: null, text: `Channel: #alpha-team (C0AAAAAAAAA)\n\nalice: ${U1}`, serverFiltered: true }]);
  assert.equal(text.cursor, 'YWJj==');
  assert.equal(parseMessages({ messages: 'x', pagination_info: 'Use cursor: "YWJj=="' }).cursor, 'YWJj==');
  assert.equal(parseMessages({ messages: 'x', pagination_info: 'There are no more messages available.' }).cursor, null);
  const bounded = mrUrlsFromMessages(text.messages, { oldest: 100, latest: 200 });
  assert.deepEqual(bounded.urls, [U1]);
  assert.equal(bounded.rangeApplied, true);
});

test('both range bounds are inclusive, so a custom range keeps its whole last day', () => {
  const range = resolveRange('custom', new Date(2026, 11, 21), { from: '2026-12-01', to: '2026-12-03' });
  const at = (ts) => mrUrlsFromMessages([{ ts, text: U1 }], range).urls.length;
  assert.equal(at(range.oldest - 1), 0);
  assert.equal(at(range.oldest), 1);
  assert.equal(at(range.latest), 1);
  assert.equal(at(range.latest + 1), 0);
  assert.equal(new Date(range.latest * 1000).getDate(), 3);
});

test('an unknown message shape is unverified', () => {
  assert.equal(parseMessages({ weird: 42 }).state, UNVERIFIED);
  assert.equal(parseMessages(null).state, UNVERIFIED);
});

test('MR links are extracted from message text and restricted by the date range', () => {
  const messages = [{ ts: 100, text: U1 }, { ts: 5000, text: U2 }];
  assert.deepEqual(mrUrlsFromMessages(messages, { oldest: 0, latest: 1000 }).urls, [U1]);
  assert.equal(mrUrlsFromMessages(messages, { oldest: 0, latest: 1000 }).rangeApplied, true);
  const untimed = mrUrlsFromMessages([{ ts: null, text: `${U1} ${U2}` }], { oldest: 0, latest: 1 });
  assert.deepEqual(untimed.urls, []);
  assert.equal(untimed.rangeApplied, false);
  assert.equal(mrUrlsFromMessages([{ ts: null, text: U1 }], {}).urls.length, 1);
});

const fake = ({ read, list = { channels: [{ id: 'C0123456789', name: 'team-reviews' }, { id: 'C0123456790', name: 'general' }] } } = {}) => {
  const calls = [];
  const call = async (server, tool, input) => {
    calls.push([tool, input]);
    const reply = tool === 'slack_list_user_channels' ? list : read;
    return typeof reply === 'function' ? reply(input) : reply;
  };
  return { calls, client: slackClient(call) };
};

test('Slack is called directly with the known arguments, and a typed channel name resolves to its id', async () => {
  const { calls, client } = fake({ read: { messages: [{ ts: '150', text: U1 }] } });
  const channels = (await client.listChannels()).channels;
  const res = await client.readMrUrls({ channel: '#team-reviews', channels, range: { oldest: 100, latest: 200 } });
  assert.equal(res.state, 'ok');
  assert.deepEqual(res.urls, [U1]);
  assert.deepEqual(calls[0], ['slack_list_user_channels', { limit: 200, exclude_archived: true }]);
  assert.deepEqual(calls[1][1], { channel_id: 'C0123456789', oldest: '100', latest: '200', limit: 100, response_format: 'detailed' });
  assert.deepEqual((await client.listChannels('team')).channels.map((c) => c.name), ['team-reviews']);
  assert.deepEqual(calls[2], ['slack_list_user_channels', { limit: 200, exclude_archived: true }]);
});

test('channel pages are followed by cursor and capped', async () => {
  const paged = fake({ list: (input) => (input.cursor ? { result: LIST_PAGE_2 } : { result: LIST_PAGE_1 }) });
  const res = await paged.client.listChannels();
  assert.deepEqual(res.channels.map((c) => c.id), ['C0AAAAAAAAA', 'C0BBBBBBBBB', 'C0CCCCCCCCC']);
  assert.deepEqual(paged.calls.map((c) => c[1]), [{ limit: 200, exclude_archived: true }, { limit: 200, exclude_archived: true, cursor: 'YWJj==' }]);
  assert.deepEqual((await paged.client.listChannels('bet')).channels.map((c) => c.name), ['beta']);

  const endless = fake({ list: { result: LIST_PAGE_1 } });
  await endless.client.listChannels();
  assert.equal(endless.calls.length, 5);
});

test('an unrecognised channel listing is reported as unverified', async () => {
  const { client } = fake({ list: { weird: 1 } });
  assert.equal((await client.listChannels()).state, UNVERIFIED);
});

test('pages are followed by cursor and capped', async () => {
  let n = 0;
  const { calls, client } = fake({ read: () => (n += 1, { messages: [{ ts: '150', text: n === 1 ? U1 : U2 }], next_cursor: n < 3 ? `c${n}` : '' }) });
  const res = await client.readMrUrls({ channel: 'C0123456789', range: { oldest: 100, latest: 200 } });
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[1][1].cursor, 'c1');
  assert.equal(res.urls.length, 2);
});

test('a free-text read is paged by pagination_info and keeps its range applied', async () => {
  let n = 0;
  const { calls, client } = fake({
    read: () => (n += 1, n === 1
      ? { messages: `Channel: #alpha-team (C0AAAAAAAAA)\n\nalice: please review ${U1}`, pagination_info: 'For the next page use cursor `YWJj==`' }
      : { messages: `Channel: #alpha-team (C0AAAAAAAAA)\n\nbob: ${U2}`, pagination_info: 'There are no more messages available.' }),
  });
  const res = await client.readMrUrls({ channel: 'C0AAAAAAAAA', range: { oldest: 100, latest: 200 } });
  assert.equal(res.state, 'ok');
  assert.deepEqual(res.urls, [U1, U2]);
  assert.equal(res.rangeApplied, true);
  assert.deepEqual([res.undated, res.truncated, res.messageCount], [0, false, 2]);
  assert.equal(calls.length, 2);
  assert.equal(calls[1][1].cursor, 'YWJj==');
});

test('an unrecognised read payload yields an explicit unverified state', async () => {
  const { client } = fake({ read: { weird: 42 } });
  assert.equal((await client.readMrUrls({ channel: 'C0123456789', range: {} })).state, UNVERIFIED);
});

test('undated messages are excluded when a range is requested, but a text reply is still usable', async () => {
  const mixed = fake({ read: { messages: [{ ts: '150', text: U1 }, { text: U2 }] } });
  const res = await mixed.client.readMrUrls({ channel: 'C0123456789', range: { oldest: 100, latest: 200 } });
  assert.deepEqual(res.urls, [U1]);
  assert.equal(res.undated, 1);
  assert.equal(res.rangeApplied, false);
  const plain = fake({ read: `Message from a at 2026-01-01: ${U1}` });
  const text = await plain.client.readMrUrls({ channel: 'C0123456789', range: { oldest: 100, latest: 200 } });
  assert.deepEqual([text.state, text.rangeApplied, text.undated], ['ok', true, 0]);
  assert.deepEqual(text.urls, [U1]);
});

test('a typed name that matches no known channel is reported, not sent', async () => {
  const { calls, client } = fake({ read: {} });
  assert.equal((await client.readMrUrls({ channel: 'nope', channels: [], range: {} })).state, 'channel_unresolved');
  assert.equal(calls.length, 0);
});

test('reading reports when the page cap was hit and how many messages had no date', async () => {
  const { client } = fake({ read: { messages: [{ ts: '150', text: U1 }, { text: U2 }], next_cursor: 'more' } });
  const res = await client.readMrUrls({ channel: 'C0123456789', range: { oldest: 100, latest: 200 } });
  assert.equal(res.truncated, true);
  assert.equal(res.undated, 5);
  assert.equal(res.messageCount, 10);
  const once = fake({ read: { messages: [{ ts: '150', text: U1 }] } });
  const done = await once.client.readMrUrls({ channel: 'C0123456789', range: { oldest: 100, latest: 200 } });
  assert.deepEqual([done.truncated, done.undated], [false, 0]);
});

// SYNTHETIC, in the detailed transcript layout the Daily Report Assistant reads from the same connector.
const TRANSCRIPT = [
  '=== Message from Dana Reyes <dana.reyes@example.com> (U0DANA00001) at 2026-12-21 09:00:00 +07 ===',
  'Message TS: 1700000200.000200',
  `> please review ${U1}`,
  '',
  '=== Message from Sam Okoye (U0SAM000002) at 2026-12-20 09:00:00 +07 ===',
  'Message TS: 1700000100.000100',
  `> ${U1} again, and <${U2}|!624>`,
].join('\n');

test('a detailed transcript is split per message, and each link keeps the channel, thread and poster of its earliest message', async () => {
  const parsed = parseMessages({ messages: TRANSCRIPT });
  assert.deepEqual(parsed.messages.map((m) => [m.threadTs, m.poster.id, m.serverFiltered]), [['1700000200.000200', 'U0DANA00001', true], ['1700000100.000100', 'U0SAM000002', true]]);
  const { client } = fake({ read: { messages: TRANSCRIPT } });
  const res = await client.readMrUrls({ channel: 'C0123456789', range: { oldest: 100, latest: 200 } });
  assert.deepEqual(res.urls, [U1, U2]);
  assert.deepEqual(res.sources.get(U1), { channelId: 'C0123456789', threadTs: '1700000100.000100', poster: { name: 'Sam Okoye', email: '', id: 'U0SAM000002' } });
  assert.equal(res.sources.get(U2).threadTs, '1700000100.000100');
  assert.equal(res.rangeApplied, true);
});

test('object messages keep their thread, a reply keeps its parent thread, and text without timestamps has no thread', () => {
  const objects = parseMessages({ messages: [{ ts: '150.000001', thread_ts: '140.000001', user: 'U0DANA00001', text: U1 }, { ts: '160.000001', text: U2 }] });
  const { sources } = mrUrlsFromMessages(objects.messages, {});
  assert.deepEqual([sources.get(U1).threadTs, sources.get(U2).threadTs], ['140.000001', '160.000001']);
  assert.equal(mrUrlsFromMessages(parseMessages({ messages: `alice: ${U1}` }).messages, {}).sources.size, 0);
  // A numeric ts has already lost its trailing zeros, so it cannot name a thread.
  assert.equal(mrUrlsFromMessages(parseMessages({ messages: [{ ts: 1700000000.0001, text: U1 }] }).messages, {}).sources.size, 0);
  // One header without a usable timestamp means the layout is not the known one, so nothing is guessed.
  assert.equal(parseMessages({ messages: `${TRANSCRIPT}\n=== Message from X (U0XXXXXXXX1) at now ===\n> ${U2}` }).messages.length, 1);
});

const owner = (reply, input) => {
  const calls = [];
  const client = slackClient(async (server, tool, args) => { calls.push([server, tool, args]); return typeof reply === 'function' ? reply() : reply; });
  return client.findOwner(input).then((id) => ({ id, calls }));
};

test('the owner is the poster when the names match, else exactly one search hit that names the author, else nobody', async () => {
  const dana = { id: 'U0DANA00001', name: 'Dana Reyes', email: 'dana.reyes@example.com' };
  assert.deepEqual(await owner(null, { poster: dana, author: 'dreyes', authorName: 'dana reyes' }), { id: 'U0DANA00001', calls: [] });
  assert.equal((await owner(null, { poster: { ...dana, name: 'D.' }, author: 'dana.reyes', authorName: '' })).id, 'U0DANA00001');

  const searched = await owner({ results: 'Lee Tran (U0LEE000003) lee@example.com' }, { poster: dana, author: 'lee.tran', authorName: 'Lee Tran' });
  assert.equal(searched.id, 'U0LEE000003');
  assert.deepEqual(searched.calls, [['Slack', 'slack_search_users', { query: 'Lee Tran' }]]);

  const lee = { poster: null, author: 'lee.tran', authorName: 'Lee Tran' };
  assert.equal((await owner({ results: 'Lee Tran (U0LEE000003), Lee Tran (U0LEE000004)' }, lee)).id, null);
  assert.equal((await owner({ results: 'Leigh Trang (U0LEE000003)' }, lee)).id, null);
  assert.equal((await owner({ results: 'Lee Tran UNDEFINED WORKSPACE' }, lee)).id, null);
  assert.equal((await owner('No users found.', lee)).id, null);
  assert.deepEqual(await owner(null, { poster: null, author: '', authorName: '' }), { id: null, calls: [] });
});

test('the reply goes to the thread with the known arguments, and a non-Slack thread is never sent', async () => {
  const calls = [];
  const client = slackClient(async (...args) => { calls.push(args); return { ok: true }; });
  await client.sendReply({ channelId: 'C0123456789', threadTs: '1700000100.000100', poster: {} }, 'Hi <@U0DANA00001>');
  assert.deepEqual(calls, [['Slack', 'slack_send_message', { channel_id: 'C0123456789', thread_ts: '1700000100.000100', message: 'Hi <@U0DANA00001>' }]]);
  assert.throws(() => client.sendReply({ channelId: 'general', threadTs: 'x' }, 'Hi'));
  assert.equal(calls.length, 1);
});
