import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { normalizeConfig } from '../src/core/config.js';
import { BridgeError } from './proc.mjs';

const MAX_DRAFTS = 20;
export const SCHEMA_VERSION = 1;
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
    return { schemaVersion: SCHEMA_VERSION, posted: plain(s.posted), drafts: plain(s.drafts) };
  };
  const key = () => {
    const file = path.join(dir, 'signing.key');
    try {
      return readFileSync(file, 'utf8').trim();
    } catch {
      const fresh = randomBytes(32).toString('hex');
      writeFileSync(file, fresh, { mode: 0o600 });
      chmodSync(file, 0o600);
      return fresh;
    }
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
    isPosted: (mrId, fp) => Object.hasOwn(state().posted, `${mrId}#${fp}`),
    markPosted(mrId, fp, info) {
      const s = state();
      s.posted[`${mrId}#${fp}`] = { ...info, at: Date.now() };
      write('state.json', s);
    },
  };
}
