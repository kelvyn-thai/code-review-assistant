import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BridgeError, runProcess } from './proc.mjs';

const PAGE_SIZE = 100;
export const MAX_PAGES = 50;
const API_PATH = /^projects\/[A-Za-z0-9._~%!*'()-]+(\/[A-Za-z0-9._~%!*'()?=&,:@+-]+)*$/;
const DOT_SEGMENT = /(^|\/)(\.|%2e){1,2}(\/|\?|$)/i;
const enc = encodeURIComponent;

export const projectApi = ({ projectPath }) => `projects/${enc(projectPath)}`;
export const mrPath = (p) => `${projectApi(p)}/merge_requests/${p.iid}`;

function classify(r) {
  const out = `${r.stderr}\n${r.stdout}`;
  if (r.missing) return new BridgeError('glab_missing', 'glab could not be started');
  if (r.timedOut) return new BridgeError('glab_timeout', 'glab timed out');
  if (/\b40[13]\b/.test(out)) return new BridgeError('glab_auth', 'glab is not authorized for this request');
  if (/\b404\b/.test(out)) return new BridgeError('not_found', 'GitLab could not find the requested item');
  return new BridgeError('glab_failed', 'glab request failed');
}

export function createGlab({ bin = process.env.CRA_GLAB_BIN || 'glab', getHost }) {
  const hostArgs = (host) => (host ? ['--hostname', host] : []);

  async function signedInHosts() {
    const r = await runProcess(bin, ['auth', 'status']);
    const out = `${r.stdout}\n${r.stderr}`;
    const hosts = [...out.matchAll(/Logged in to (\S+)/g), ...out.matchAll(/^\s*([a-z0-9][a-z0-9.-]*\.[a-z]{2,})\s*$/gim)].map((m) => m[1].toLowerCase());
    return [...new Set(hosts)];
  }

  async function resolveHost() {
    const configured = getHost();
    if (configured) return configured;
    return (await signedInHosts())[0] || '';
  }

  async function get(apiPath, { host, raw = false } = {}) {
    if (typeof apiPath !== 'string' || !API_PATH.test(apiPath) || DOT_SEGMENT.test(apiPath)) throw new BridgeError('internal', 'Unexpected bridge error');
    const r = await runProcess(bin, ['api', ...hostArgs(host), apiPath]);
    if (r.code !== 0) throw classify(r);
    if (raw) return r.stdout;
    try {
      return JSON.parse(r.stdout);
    } catch {
      throw new BridgeError('glab_failed', 'glab returned an unreadable response');
    }
  }

  async function getAll(apiPath, { host, maxBytes = Infinity } = {}) {
    const sep = apiPath.includes('?') ? '&' : '?';
    const items = [];
    let bytes = 0;
    for (let page = 1; page <= MAX_PAGES; page++) {
      const batch = await get(`${apiPath}${sep}per_page=${PAGE_SIZE}&page=${page}`, { host });
      for (const item of batch) {
        bytes += JSON.stringify(item).length;
        if (bytes > maxBytes) return { items, truncated: true };
        items.push(item);
      }
      if (batch.length < PAGE_SIZE) return { items, truncated: false };
    }
    return { items, truncated: true };
  }

  // Fixed path: the signed-in user's name decides whose notes may suppress a finding as a duplicate.
  const users = new Map();
  async function currentUser(host) {
    if (!users.has(host)) {
      const r = await runProcess(bin, ['api', ...hostArgs(host), 'user']);
      let name = '';
      try {
        name = r.code === 0 ? String(JSON.parse(r.stdout).username ?? '') : '';
      } catch {}
      if (!name) return '';
      users.set(host, name);
    }
    return users.get(host);
  }

  // The only write call the bridge can make.
  async function postDiscussion({ host, projectPath, iid, payload }) {
    const dir = mkdtempSync(path.join(tmpdir(), 'cra-post-'));
    try {
      const file = path.join(dir, 'body.json');
      writeFileSync(file, JSON.stringify(payload), { mode: 0o600 });
      const r = await runProcess(bin, ['api', '--method', 'POST', ...hostArgs(host), `${mrPath({ projectPath, iid })}/discussions`, '--input', file, '--header', 'Content-Type: application/json']);
      if (r.code === 0) {
        let id = '';
        try {
          id = String(JSON.parse(r.stdout).id ?? '');
        } catch {}
        return { ok: true, id };
      }
      return { ok: false, rejected: /\b(400|422)\b/.test(`${r.stderr}\n${r.stdout}`) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async function authenticated() {
    const r = await runProcess(bin, ['auth', 'status']);
    return r.code === 0;
  }

  return { resolveHost, signedInHosts, get, getAll, currentUser, postDiscussion, authenticated };
}
