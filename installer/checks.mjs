import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clean, findExecutable, runBin } from './util.mjs';

export const MIN_NODE = 20;
export const ACCOUNT_REMINDER = 'Reviews run under the Claude account shown above. Use the account your organization authorizes for the code you review.';
const SUPPORTED = ['darwin', 'linux'];
const ENV_KEYS = ['HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'CLAUDE_CONFIG_DIR'];

export const result = (id, status, title, detail = '', hint = '') => ({ id, status, title, detail, hint });

export function childEnv(ctx) {
  const env = { PATH: ctx.env.PATH ?? '' };
  for (const k of ENV_KEYS) if (ctx.env[k]) env[k] = ctx.env[k];
  return env;
}

export function clientConfigPath(platform, home) {
  return platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json') : path.join(home, '.config', 'Claude', 'claude_desktop_config.json');
}

export function skillSummary(home, env) {
  const roots = [path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'skills'), path.join(home, '.agents', 'skills'), path.join(home, '.codex', 'skills'), fileURLToPath(new URL('../skills', import.meta.url))];
  const names = new Set();
  for (const root of roots) {
    let dirs = [];
    try {
      dirs = fs.readdirSync(root);
    } catch {}
    for (const dir of dirs) if (/^(review-codes-|humanizer$|caveman$)/.test(dir) && fs.existsSync(path.join(root, dir, 'SKILL.md'))) names.add(dir);
  }
  return { review: [...names].filter((n) => n.startsWith('review-codes-')).length, humanizer: names.has('humanizer'), caveman: names.has('caveman') };
}

export async function prerequisiteChecks(ctx, P) {
  const checks = [];
  const env = childEnv(ctx);
  const found = { claude: null, glab: null };
  const supported = SUPPORTED.includes(ctx.platform);
  checks.push(supported ? result('os', 'PASS', 'Operating system', ctx.platform) : result('os', 'FAIL', 'Operating system', `${ctx.platform} is not supported`, 'Only macOS and Linux are supported. Windows is not.'));
  const nodeVersion = String(ctx.nodeVersion).replace(/^v/, '');
  checks.push(Number(/^(\d+)/.exec(nodeVersion)?.[1]) >= MIN_NODE ? result('node', 'PASS', 'Node.js', `v${nodeVersion}`) : result('node', 'FAIL', 'Node.js', `v${nodeVersion} is too old (need ${MIN_NODE} or newer)`, 'Install Node.js 20 or newer from https://nodejs.org/ and run this command again.'));

  found.claude = findExecutable('claude', env.PATH);
  if (!found.claude) {
    checks.push(result('claude', 'FAIL', 'Claude Code (claude)', 'not found on PATH', 'Install Claude Code following https://code.claude.com/docs and open a new terminal.'));
  } else {
    const v = await runBin(found.claude, ['--version'], { env });
    checks.push(v.code === 0 ? result('claude', 'PASS', 'Claude Code (claude)', `${found.claude} (${clean(v.stdout.split('\n')[0], 40)})`) : result('claude', 'FAIL', 'Claude Code (claude)', `${found.claude} did not run`, 'Reinstall Claude Code following https://code.claude.com/docs.'));
    const a = await runBin(found.claude, ['auth', 'status'], { env });
    let parsed = null;
    try {
      parsed = JSON.parse(a.stdout);
    } catch {}
    if (parsed?.loggedIn === true) checks.push(result('claude-auth', 'PASS', 'Claude sign-in', `organization "${clean(parsed.orgName) || 'unknown'}", sign-in method ${clean(parsed.authMethod) || 'unknown'}. ${ACCOUNT_REMINDER}`));
    else if (parsed) checks.push(result('claude-auth', 'WARN', 'Claude sign-in', 'not signed in', 'Run `claude auth login` with the account your organization authorizes. Reviews cannot start until you do.'));
    else checks.push(result('claude-auth', 'WARN', 'Claude sign-in', 'could not read the sign-in status', 'Run `claude auth status` yourself to see why.'));
  }

  found.glab = findExecutable('glab', env.PATH);
  if (!found.glab) {
    checks.push(result('glab', 'FAIL', 'GitLab CLI (glab)', 'not found on PATH', 'Install glab: macOS `brew install glab`, otherwise see https://gitlab.com/gitlab-org/cli#installation'));
  } else {
    checks.push(result('glab', 'PASS', 'GitLab CLI (glab)', found.glab));
    const a = await runBin(found.glab, ['auth', 'status'], { env });
    const out = `${a.stdout}\n${a.stderr}`;
    const hosts = [...new Set([...out.matchAll(/Logged in to (\S+)/g), ...out.matchAll(/^\s*([a-z0-9][a-z0-9.-]*\.[a-z]{2,})\s*$/gim)].map((m) => clean(m[1], 100).toLowerCase()))];
    checks.push(hosts.length ? result('glab-auth', 'PASS', 'GitLab sign-in', `hosts: ${hosts.join(', ')}`) : result('glab-auth', 'WARN', 'GitLab sign-in', 'no signed-in host found', 'Run `glab auth login` for your GitLab host.'));
  }

  const exists = fs.existsSync(P.clientConfig);
  const folder = fs.existsSync(path.dirname(P.clientConfig));
  if (exists) checks.push(result('client-config', 'PASS', 'Claude Desktop config', P.clientConfig));
  else if (folder) checks.push(result('client-config', 'PASS', 'Claude Desktop config', `${P.clientConfig} does not exist yet; the installer would create it`));
  else checks.push(result('client-config', 'WARN', 'Claude Desktop config', `${path.dirname(P.clientConfig)} does not exist`, 'Install and open Claude Desktop once. The installer can still create the file, but Desktop only reads it after a restart.'));

  const skills = skillSummary(P.home, ctx.env);
  const detail = `${skills.review} review-codes-* skills, humanizer ${skills.humanizer ? 'found' : 'missing'}, caveman ${skills.caveman ? 'found' : 'missing'}`;
  checks.push(skills.review ? result('skills', 'PASS', 'Review skills', detail) : result('skills', 'WARN', 'Review skills', detail, 'Reviews need at least one review-codes-* skill in ~/.claude/skills, ~/.agents/skills or ~/.codex/skills.'));
  return { checks, bins: found };
}

export function printChecks(ctx, checks) {
  for (const c of checks) {
    ctx.out(`[${c.status}] ${c.title}${c.detail ? `: ${c.detail}` : ''}`);
    if (c.status !== 'PASS' && c.hint) ctx.out(`       fix: ${c.hint}`);
  }
}
