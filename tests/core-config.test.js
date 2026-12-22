import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG, normalizeConfig } from '../src/core/config.js';

test('defaults for empty or invalid input', () => {
  for (const raw of [undefined, null, {}, 'x', 5, []]) {
    assert.deepEqual(normalizeConfig(raw), DEFAULT_CONFIG);
  }
  assert.equal(DEFAULT_CONFIG.defaultProfile, 'frontend');
  assert.equal(DEFAULT_CONFIG.defaultRange, '3d');
});

test('returns a fresh copy', () => {
  const c = normalizeConfig({});
  c.excludedSkills.push('x');
  assert.deepEqual(DEFAULT_CONFIG.excludedSkills, []);
});

test('keeps valid values and drops unknown keys', () => {
  const c = normalizeConfig({
    gitlabHost: 'gitlab.example.com',
    defaultProfile: 'frontend',
    defaultRange: '7d',
    excludedSkills: ['review-codes-security'],
    extraSkills: ['review-codes-comments'],
    maxDiffKb: 300,
    reviewBudgetUsd: 2.5,
    followUpEnabled: false,
    followUpTemplate: 'Thanks @{{author_username}}',
    surprise: true,
  });
  assert.deepEqual(c, {
    gitlabHost: 'gitlab.example.com',
    defaultProfile: 'frontend',
    defaultRange: '7d',
    excludedSkills: ['review-codes-security'],
    extraSkills: ['review-codes-comments'],
    maxDiffKb: 300,
    reviewBudgetUsd: 2.5,
    followUpEnabled: false,
    followUpTemplate: 'Thanks @{{author_username}}',
  });
});

test('bad range and profile fall back to defaults', () => {
  const c = normalizeConfig({ defaultRange: '90d', defaultProfile: 'backend' });
  assert.equal(c.defaultRange, DEFAULT_CONFIG.defaultRange);
  assert.equal(c.defaultProfile, DEFAULT_CONFIG.defaultProfile);
  assert.equal(normalizeConfig({ defaultRange: 'custom' }).defaultRange, DEFAULT_CONFIG.defaultRange);
});

test('prototype keys are not profiles', () => {
  for (const defaultProfile of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) assert.equal(normalizeConfig({ defaultProfile }).defaultProfile, DEFAULT_CONFIG.defaultProfile, defaultProfile);
});

test('numbers are clamped and non-numbers fall back', () => {
  assert.equal(normalizeConfig({ maxDiffKb: 1 }).maxDiffKb, 10);
  assert.equal(normalizeConfig({ maxDiffKb: 999999 }).maxDiffKb, 2000);
  assert.equal(normalizeConfig({ maxDiffKb: 'abc' }).maxDiffKb, DEFAULT_CONFIG.maxDiffKb);
  assert.equal(normalizeConfig({ maxDiffKb: NaN }).maxDiffKb, DEFAULT_CONFIG.maxDiffKb);
  assert.equal(normalizeConfig({ reviewBudgetUsd: -4 }).reviewBudgetUsd, 0.1);
  assert.equal(normalizeConfig({ reviewBudgetUsd: 1000 }).reviewBudgetUsd, 20);
});

test('host is normalized, invalid host becomes empty', () => {
  assert.equal(normalizeConfig({ gitlabHost: ' https://GitLab.Example.com/ ' }).gitlabHost, 'gitlab.example.com');
  assert.equal(normalizeConfig({ gitlabHost: 'not a host!' }).gitlabHost, '');
  assert.equal(normalizeConfig({ gitlabHost: 5 }).gitlabHost, '');
});

test('skill lists are trimmed, deduped and string-only', () => {
  const c = normalizeConfig({ excludedSkills: [' a ', 'a', '', 3, 'b'], extraSkills: 'nope' });
  assert.deepEqual(c.excludedSkills, ['a', 'b']);
  assert.deepEqual(c.extraSkills, []);
});
