import { DEFAULT_FOLLOW_UP, FOLLOW_UP_MAX, LEGACY_FOLLOW_UP } from './follow-up.js';
import { PROFILES } from './skills.js';

const RANGES = ['today', 'yesterday', '3d', '7d'];
const HOSTNAME = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d+)?$/;

export const DEFAULT_CONFIG = Object.freeze({
  gitlabHost: '',
  defaultProfile: 'frontend',
  defaultRange: '3d',
  excludedSkills: Object.freeze([]),
  extraSkills: Object.freeze([]),
  maxDiffKb: 200,
  reviewBudgetUsd: 1,
  followUpEnabled: true,
  followUpTemplate: DEFAULT_FOLLOW_UP,
});

function template(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text && text.length <= FOLLOW_UP_MAX && text !== LEGACY_FOLLOW_UP ? text : DEFAULT_FOLLOW_UP;
}

const clamp = (value, min, max, fallback) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

function skillList(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((s) => typeof s === 'string').map((s) => s.trim()).filter(Boolean))];
}

function host(value) {
  if (typeof value !== 'string') return '';
  const cleaned = value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  return HOSTNAME.test(cleaned) ? cleaned : '';
}

export function normalizeConfig(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    gitlabHost: host(r.gitlabHost),
    defaultProfile: Object.hasOwn(PROFILES, r.defaultProfile) ? r.defaultProfile : DEFAULT_CONFIG.defaultProfile,
    defaultRange: RANGES.includes(r.defaultRange) ? r.defaultRange : DEFAULT_CONFIG.defaultRange,
    excludedSkills: skillList(r.excludedSkills),
    extraSkills: skillList(r.extraSkills),
    maxDiffKb: clamp(r.maxDiffKb, 10, 2000, DEFAULT_CONFIG.maxDiffKb),
    reviewBudgetUsd: clamp(r.reviewBudgetUsd, 0.1, 20, DEFAULT_CONFIG.reviewBudgetUsd),
    followUpEnabled: r.followUpEnabled !== false,
    followUpTemplate: template(r.followUpTemplate),
  };
}
