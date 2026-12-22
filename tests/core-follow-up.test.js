import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_FOLLOW_UP, FOLLOW_UP_MAX, renderFollowUp } from '../src/core/follow-up.js';
import { DEFAULT_CONFIG, normalizeConfig } from '../src/core/config.js';

test('the default message mentions the author, and every placeholder in a custom one is filled', () => {
  assert.equal(renderFollowUp(DEFAULT_FOLLOW_UP, 'dev-a'), "Hi @dev-a, I've left some feedback for your consideration. Kindly review it when you have a chance. Thank you for your contribution!");
  assert.equal(renderFollowUp('@{{author_username}} thanks {{author_username}} $& {{other}}', 'dev-a'), '@dev-a thanks dev-a $& {{other}}');
});

test('an author name that is not a GitLab username is never placed after an @', () => {
  for (const bad of ['x y', 'a\n/merge', '', undefined]) assert.equal(renderFollowUp('Hi @{{author_username}}!', bad), 'Hi @!');
});

test('config keeps follow-up on with the default message unless told otherwise, and rejects empty or oversized messages', () => {
  assert.deepEqual([DEFAULT_CONFIG.followUpEnabled, DEFAULT_CONFIG.followUpTemplate], [true, DEFAULT_FOLLOW_UP]);
  assert.equal(normalizeConfig({ followUpEnabled: false }).followUpEnabled, false);
  assert.equal(normalizeConfig({ followUpEnabled: 'no' }).followUpEnabled, true);
  assert.equal(normalizeConfig({ followUpTemplate: '  Thanks {{author_username}}  ' }).followUpTemplate, 'Thanks {{author_username}}');
  for (const bad of ['', '   ', 7, 'x'.repeat(FOLLOW_UP_MAX + 1)]) assert.equal(normalizeConfig({ followUpTemplate: bad }).followUpTemplate, DEFAULT_FOLLOW_UP);
});
