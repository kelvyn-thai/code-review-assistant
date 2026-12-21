import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { normalizeConfig } from '../src/core/config.js';

const MAX_DRAFTS = 20;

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
    const s = read('state.json', {});
    return { posted: s.posted || {}, drafts: s.drafts || {} };
  };

  return {
    dir,
    getConfig: () => normalizeConfig(read('config.json', {})),
    saveConfig(raw) {
      const config = normalizeConfig(raw);
      write('config.json', config);
      return config;
    },
    getDraft: (id) => state().drafts[id] || null,
    saveDraft(draft) {
      const s = state();
      s.drafts[draft.draftId] = draft;
      const keep = Object.values(s.drafts).sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_DRAFTS);
      s.drafts = Object.fromEntries(keep.map((d) => [d.draftId, d]));
      write('state.json', s);
    },
    isPosted: (mrId, fp) => Boolean(state().posted[`${mrId}#${fp}`]),
    markPosted(mrId, fp, info) {
      const s = state();
      s.posted[`${mrId}#${fp}`] = { ...info, at: Date.now() };
      write('state.json', s);
    },
  };
}
