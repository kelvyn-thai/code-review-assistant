import { spawn } from 'node:child_process';

export class BridgeError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const ENV_KEYS = ['HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG'];

export function safeEnv() {
  const env = { PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin' };
  for (const k of ENV_KEYS) if (process.env[k]) env[k] = process.env[k];
  env.LANG ||= 'en_US.UTF-8';
  return env;
}

export function runProcess(bin, args, { input = '', cwd, timeoutMs = 60_000 } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let child;
    try {
      child = spawn(bin, args, { env: safeEnv(), cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch {
      return resolve({ code: -1, stdout, stderr, timedOut, missing: true });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.stdin.on('error', () => {});
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr, timedOut, missing: true });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
    child.stdin.end(input);
  });
}
