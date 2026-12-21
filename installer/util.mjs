import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const EXIT = { OK: 0, CHECK_FAILED: 1, USAGE: 2, REFUSED: 3, CONSENT: 4, INTEGRITY: 5, NETWORK: 6, INTERNAL: 70 };
export const PACKAGE_NAME = 'code-review-assistant';
export const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export class CliError extends Error {
  constructor(code, message) {
    super(message);
    this.exitCode = code;
  }
}

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');
export const rand = () => randomBytes(4).toString('hex');
export const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const TOKEN = /\b(?:gh[pousr]_|glpat-|xox[a-z]-|sk-ant-|sk-)[A-Za-z0-9_-]{8,}/g;
export const redact = (text) => String(text).replace(EMAIL, '[email hidden]').replace(TOKEN, '[token hidden]');
export const clean = (value, max = 80) => redact(String(value ?? '')).replace(/[^\x20-\x7e]/g, '').slice(0, max);

export function compareVersions(a, b) {
  const [x, y] = [SEMVER.exec(a), SEMVER.exec(b)];
  for (let i = 1; i <= 3; i += 1) if (Number(x[i]) !== Number(y[i])) return Number(x[i]) < Number(y[i]) ? -1 : 1;
  if (x[4] === y[4]) return 0;
  if (!x[4]) return 1;
  if (!y[4]) return -1;
  return x[4] < y[4] ? -1 : 1;
}

export function safeRel(rel) {
  return typeof rel === 'string' && rel !== '' && !/[\\\0]/.test(rel) && !rel.startsWith('/') && !/^[A-Za-z]:/.test(rel) && rel.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

export function findExecutable(name, pathEnv = '') {
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const file = path.join(dir, name);
    try {
      if (fs.statSync(file).isFile()) {
        fs.accessSync(file, fs.constants.X_OK);
        // Version managers put a per-shell symlinked folder on PATH that disappears later; the folder's real path is stable, while the file itself stays unresolved so a package manager's own link (updated on upgrade) is kept.
        return path.join(fs.realpathSync(dir), name);
      }
    } catch {}
  }
  return null;
}

export function runBin(bin, args, { env, timeoutMs = 15_000 } = {}) {
  return new Promise((resolve) => {
    execFile(bin, args, { env, timeout: timeoutMs, maxBuffer: 1 << 20, encoding: 'utf8' }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : -1) : 0, stdout: stdout ?? '', stderr: stderr ?? '', missing: error?.code === 'ENOENT' });
    });
  });
}

export function writeFileAtomic(file, data, mode = 0o600, io = fs) {
  const tmp = `${file}.cra-tmp-${process.pid}-${rand()}`;
  try {
    const fd = io.openSync(tmp, 'wx', mode);
    try {
      io.fchmodSync(fd, mode);
      io.writeSync(fd, data);
      io.fsyncSync(fd);
    } finally {
      io.closeSync(fd);
    }
    io.renameSync(tmp, file);
  } catch (e) {
    try {
      io.rmSync(tmp, { force: true });
    } catch {}
    throw e;
  }
}

export const readJsonFile = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

export async function confirm(ctx, flags, question) {
  if (flags.yes) return true;
  if (!ctx.isTTY) throw new CliError(EXIT.CONSENT, 'Not confirmed: this is not an interactive terminal. Review the plan above, then run again with --yes to accept it, or with --dry-run to preview only. Nothing was changed.');
  const answer = (await ctx.ask(`${question} [y/N] `)).trim().toLowerCase();
  return answer === 'y' || answer === 'yes';
}

export const declined = () => new CliError(EXIT.CONSENT, 'Declined. Nothing was changed.');
