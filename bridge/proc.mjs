import { spawn } from 'node:child_process';

export class BridgeError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const ENV_KEYS = ['HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'CLAUDE_CONFIG_DIR'];
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

export function safeEnv() {
  const env = { PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin' };
  for (const k of ENV_KEYS) if (process.env[k]) env[k] = process.env[k];
  env.LANG ||= 'en_US.UTF-8';
  return env;
}

export function runProcess(bin, args, { input = '', cwd, timeoutMs = 60_000, maxBytes = MAX_OUTPUT_BYTES, signal } = {}) {
  return new Promise((resolve, reject) => {
    const out = { stdout: '', stderr: '' };
    const size = { stdout: 0, stderr: 0 };
    let timedOut = false;
    let settled = false;
    let child;
    try {
      child = spawn(bin, args, { env: safeEnv(), cwd, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    } catch {
      return resolve({ code: -1, ...out, timedOut, missing: true });
    }
    // Detached makes the child a group leader, so the negative pid reaches grandchildren too.
    const killGroup = () => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, timeoutMs);
    signal?.addEventListener('abort', killGroup, { once: true });
    if (signal?.aborted) killGroup();
    for (const name of ['stdout', 'stderr']) {
      child[name].on('data', (d) => {
        if (settled) return;
        size[name] += d.length;
        if (size[name] > maxBytes) {
          settled = true;
          clearTimeout(timer);
          killGroup();
          return reject(new BridgeError('output_too_large', 'The process produced too much output'));
        }
        out[name] += d;
      });
    }
    child.stdin.on('error', () => {});
    child.on('error', () => {
      clearTimeout(timer);
      if (!settled) resolve({ code: -1, ...out, timedOut, missing: true });
      settled = true;
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (!settled) resolve({ code, ...out, timedOut });
      settled = true;
    });
    child.stdin.end(input);
  });
}
