import test from 'node:test';
import assert from 'node:assert/strict';
import { parseChannels, parseMessages, mrUrlsFromMessages, slackClient, UNVERIFIED } from '../src/adapters/slack.js';
import { resolveRange } from '../src/core/date-range.js';

// Every payload below is SYNTHETIC. Real Slack connector payload shapes are UNVERIFIED.
const U1 = 'https://gitlab.example.com/acme/dashboard/-/merge_requests/1537';
const U2 = 'https://gitlab.example.com/acme/portal/-/merge_requests/624';

test('synthetic channel shapes: array of objects, wrapped array, id-name text, plain names', () => {
  assert.deepEqual(parseChannels([{ id: 'C0123456789', name: 'team-reviews' }]).channels, [{ id: 'C0123456789', name: 'team-reviews' }]);
  assert.deepEqual(parseChannels({ channels: [{ channel_id: 'C0123456789', channel_name: '#team-reviews' }] }).channels, [{ id: 'C0123456789', name: 'team-reviews' }]);
  assert.deepEqual(parseChannels({ results: 'Channels:\n#team-reviews (ID: C0123456789)\n#general (ID: C0123456790)' }).channels.map((c) => c.id), ['C0123456789', 'C0123456790']);
  assert.deepEqual(parseChannels(['team-reviews']).channels, [{ id: '', name: 'team-reviews' }]);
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

const fake = ({ read, search = { channels: [{ id: 'C0123456789', name: 'team-reviews' }] } } = {}) => {
  const calls = [];
  const call = async (server, tool, input) => {
    calls.push([tool, input]);
    return tool === 'slack_search_channels' ? search : typeof read === 'function' ? read(input) : read;
  };
  return { calls, client: slackClient(call) };
};

test('Slack is called directly with the known arguments, and a typed channel name resolves to its id', async () => {
  const { calls, client } = fake({ read: { messages: [{ ts: '150', text: U1 }] } });
  const channels = (await client.listChannels()).channels;
  const res = await client.readMrUrls({ channel: '#team-reviews', channels, range: { oldest: 100, latest: 200 } });
  assert.equal(res.state, 'ok');
  assert.deepEqual(res.urls, [U1]);
  assert.deepEqual(calls[0], ['slack_search_channels', { limit: 20 }]);
  assert.deepEqual(calls[1][1], { channel_id: 'C0123456789', oldest: '100', latest: '200', limit: 100 });
  await client.listChannels('team');
  assert.deepEqual(calls[2][1], { keywords: ['team'], limit: 20 });
});

test('pages are followed by cursor and capped', async () => {
  let n = 0;
  const { calls, client } = fake({ read: () => (n += 1, { messages: [{ ts: '150', text: n === 1 ? U1 : U2 }], next_cursor: n < 3 ? `c${n}` : '' }) });
  const res = await client.readMrUrls({ channel: 'C0123456789', range: { oldest: 100, latest: 200 } });
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[1][1].cursor, 'c1');
  assert.equal(res.urls.length, 2);
});

test('an unrecognised read payload yields an explicit unverified state', async () => {
  const { client } = fake({ read: { weird: 42 } });
  assert.equal((await client.readMrUrls({ channel: 'C0123456789', range: {} })).state, UNVERIFIED);
});

test('undated messages are excluded when a range is requested, and an all-undated reply is unverified', async () => {
  const mixed = fake({ read: { messages: [{ ts: '150', text: U1 }, { text: U2 }] } });
  const res = await mixed.client.readMrUrls({ channel: 'C0123456789', range: { oldest: 100, latest: 200 } });
  assert.deepEqual(res.urls, [U1]);
  assert.equal(res.undated, 1);
  const plain = fake({ read: `Message from a at 2026-01-01: ${U1}` });
  assert.equal((await plain.client.readMrUrls({ channel: 'C0123456789', range: { oldest: 100, latest: 200 } })).state, UNVERIFIED);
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
