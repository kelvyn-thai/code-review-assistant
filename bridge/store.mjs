import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { normalizeConfig } from '../src/core/config.js';
import { BridgeError } from './proc.mjs';

const MAX_DRAFTS = 20;
export const SCHEMA_VERSION = 2;
const SCOPED_KEY = /^[^|#]+\|[^#]+#[0-9a-f]+$/;
const plain = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

export function createStore(dir = process.env.CRA_CONFIG_DIR || path.join(homedir(), '.config', 'code-review-assistant')) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);

  const read = (name, fallback) => {
    try {
      return JSON.parse(readFileSync(path.join(dir, name), 'utf8'));
    } catch {
      return fallback;
    }
  };
  const write = (name, value) => {
    const tmp = path.join(dir, `${name}.tmp`);
    writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
    renameSync(tmp, path.join(dir, name));
  };
  const state = () => {
    const file = path.join(dir, 'state.json');
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return { schemaVersion: SCHEMA_VERSION, posted: {}, drafts: {} };
      throw new BridgeError('state_corrupt', 'The bridge state file could not be read');
    }
    let s;
    try {
      s = JSON.parse(text);
    } catch {
      s = null;
    }
    if (!s || typeof s !== 'object' || Array.isArray(s)) {
      renameSync(file, `${file}.corrupt-${Date.now()}`);
      throw new BridgeError('state_corrupt', 'The bridge state file was damaged and has been moved aside. Retry to start from an empty state.');
    }
    // Version 1 keyed posted comments by merge request alone, which would collide across GitLab hosts; those keys are ignored.
    const posted = Object.fromEntries(Object.entries(plain(s.posted)).filter(([k]) => SCOPED_KEY.test(k)));
    return { schemaVersion: SCHEMA_VERSION, posted, drafts: plain(s.drafts) };
  };
  const key = () => {
    const file = path.join(dir, 'signing.key');
    try {
      const stored = readFileSync(file, 'utf8').trim();
      if (/^[0-9a-f]{64}$/.test(stored)) {
        chmodSync(file, 0o600);
        return stored;
      }
      rmSync(file);
    } catch {}
    const fresh = randomBytes(32).toString('hex');
    writeFileSync(file, fresh, { mode: 0o600, flag: 'wx' });
    chmodSync(file, 0o600);
    return fresh;
  };
  // Review history has its own file, so a damaged or reset state.json never takes it along.
  const reviews = () => {
    const file = path.join(dir, 'reviews.json');
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return {};
      throw new BridgeError('state_corrupt', 'The review history file could not be read');
    }
    try {
      const r = JSON.parse(text);
      if (r && typeof r === 'object' && !Array.isArray(r)) return r;
    } catch {}
    renameSync(file, `${file}.corrupt-${Date.now()}`);
    return {};
  };
  const mac = (scope, fp) => createHmac('sha256', key()).update(`${scope}\n${fp}`).digest('hex').slice(0, 32);

  return {
    dir,
    getConfig: () => normalizeConfig(read('config.json', {})),
    saveConfig(raw) {
      const config = normalizeConfig(raw);
      write('config.json', config);
      return config;
    },
    checkState: () => { state(); },
    signMarker: mac,
    verifyMarker(scope, fp, given) {
      if (typeof given !== 'string' || given.length !== 32) return false;
      return timingSafeEqual(Buffer.from(mac(scope, fp)), Buffer.from(given));
    },
    getDraft: (id) => (Object.hasOwn(state().drafts, id) ? state().drafts[id] : null),
    saveDraft(draft) {
      const s = state();
      s.drafts[draft.draftId] = draft;
      const keep = Object.values(s.drafts).sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_DRAFTS);
      s.drafts = Object.fromEntries(keep.map((d) => [d.draftId, d]));
      write('state.json', s);
    },
    isPosted: (scope, fp) => Object.hasOwn(state().posted, `${scope}#${fp}`),
    // One entry per reviewed head commit of a merge request, or null when it was never reviewed.
    getReviews(key) {
      const r = reviews();
      return Object.hasOwn(r, key) ? plain(r[key]) : null;
    },
    markReviewed(key, sha, info) {
      const r = reviews();
      r[key] = { ...(Object.hasOwn(r, key) ? plain(r[key]) : {}), [sha]: { ...info, at: Date.now() } };
      write('reviews.json', r);
    },
    markNotified(key, sha) {
      const r = reviews();
      if (!Object.hasOwn(r, key) || !Object.hasOwn(plain(r[key]), sha)) return false;
      r[key][sha] = { ...r[key][sha], notify: 'sent', notifiedAt: Date.now() };
      write('reviews.json', r);
      return true;
    },
    markPosted(scope, fp, info) {
      const s = state();
      s.posted[`${scope}#${fp}`] = { ...info, at: Date.now() };
      write('state.json', s);
    },
  };
}
