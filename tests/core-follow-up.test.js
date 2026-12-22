import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_FOLLOW_UP, FOLLOW_UP_MAX, LEGACY_FOLLOW_UP, renderFollowUp, slackThread } from '../src/core/follow-up.js';
import { DEFAULT_CONFIG, normalizeConfig } from '../src/core/config.js';

test('the default message mentions the owner, and both the new and the 1.4.0 placeholder are filled', () => {
  assert.equal(renderFollowUp(DEFAULT_FOLLOW_UP, '<@U0123ABCD>'), "Hi <@U0123ABCD>, I've left some friendly feedback on your MR. Kindly review it when you have a chance. Thank you!");
  assert.equal(renderFollowUp('@{{author_username}} thanks {{author_username}} and {{owner}} $& {{other}}', '<@U1>'), '<@U1> thanks <@U1> and <@U1> $& {{other}}');
});

test('only a real Slack channel id and message timestamp make a thread', () => {
  assert.deepEqual(slackThread({ channelId: 'C0123456789', threadTs: '1700000000.000100', poster: { id: 'U1' } }), { channelId: 'C0123456789', threadTs: '1700000000.000100' });
  for (const bad of [null, {}, { channelId: 'C0123456789' }, { channelId: 'general', threadTs: '1.1' }, { channelId: 'C0123456789', threadTs: '1700000000' }, { channelId: 'C0123456789', threadTs: '1.1\n<!channel>' }]) assert.equal(slackThread(bad), null);
});

test('config keeps follow-up on with the default message unless told otherwise, and rejects empty or oversized messages', () => {
  assert.deepEqual([DEFAULT_CONFIG.followUpEnabled, DEFAULT_CONFIG.followUpTemplate], [true, DEFAULT_FOLLOW_UP]);
  assert.equal(normalizeConfig({ followUpEnabled: false }).followUpEnabled, false);
  assert.equal(normalizeConfig({ followUpEnabled: 'no' }).followUpEnabled, true);
  assert.equal(normalizeConfig({ followUpTemplate: '  Thanks {{author_username}}  ' }).followUpTemplate, 'Thanks {{author_username}}');
  for (const bad of ['', '   ', 7, 'x'.repeat(FOLLOW_UP_MAX + 1)]) assert.equal(normalizeConfig({ followUpTemplate: bad }).followUpTemplate, DEFAULT_FOLLOW_UP);
});

test('a config saved by 1.4.0 with the old default message moves to the new default; a custom message is kept', () => {
  assert.equal(normalizeConfig({ followUpTemplate: LEGACY_FOLLOW_UP }).followUpTemplate, DEFAULT_FOLLOW_UP);
  assert.equal(normalizeConfig({ followUpTemplate: `${LEGACY_FOLLOW_UP} :)` }).followUpTemplate, `${LEGACY_FOLLOW_UP} :)`);
});
