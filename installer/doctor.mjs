import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ACCOUNT_REMINDER, prerequisiteChecks, printChecks, result } from './checks.mjs';
import { currentEntry, entryHash, entryState, readClientConfig } from './client-config.mjs';
import { desiredEntry, linkTarget, readRecord } from './install.mjs';
import { verifyManifest } from './package-files.mjs';
import { CliError, EXIT, clean, isPlain } from './util.mjs';

export const CONTRACT_TOOLS = ['bridge_status', 'get_config', 'save_config', 'resolve_mrs', 'discover_skills', 'plan_review', 'review_start', 'review_status', 'review_cancel', 'save_draft', 'post_draft', 'mark_notified'];

export function handshake({ command, args, env, timeoutMs = 30_000 }) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch {
      return reject(new Error('the bridge could not be started'));
    }
    const replies = new Map();
    let buffer = '';
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill('SIGKILL');
      fn(value);
    };
    const timer = setTimeout(() => finish(reject, new Error(`the bridge did not answer within ${timeoutMs / 1000} seconds`)), timeoutMs);
    child.on('error', () => finish(reject, new Error('the bridge could not be started')));
    child.on('close', () => finish(reject, new Error('the bridge exited before it answered')));
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        try {
          const msg = JSON.parse(buffer.slice(0, i));
          replies.set(msg.id, msg);
        } catch {}
        buffer = buffer.slice(i + 1);
      }
      if ([1, 2, 3].every((id) => replies.has(id))) finish(resolve, [1, 2, 3].map((id) => replies.get(id)));
    });
    const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'cra-doctor', version: '1' } } });
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/list' });
    send({ id: 3, method: 'tools/call', params: { name: 'bridge_status', arguments: {} } });
  });
}

function judgeHandshake(replies, version) {
  const [init, list, status] = replies;
  const names = (list.result?.tools ?? []).map((t) => t.name).sort();
  const missing = CONTRACT_TOOLS.filter((n) => !names.includes(n));
  const extra = names.filter((n) => !CONTRACT_TOOLS.includes(n));
  if (init.result?.serverInfo?.name !== 'cra-bridge' || missing.length || extra.length) {
    return [result('bridge', 'FAIL', 'Bridge handshake', `tool list differs from the contract${missing.length ? `; missing ${missing.join(', ')}` : ''}${extra.length ? `; unexpected ${extra.join(', ')}` : ''}`, 'Run install again, or update to a matching release.')];
  }
  const out = [result('bridge', 'PASS', 'Bridge handshake', `${names.length} tools, bridge version ${clean(init.result.serverInfo.version, 20)}${init.result.serverInfo.version === version ? '' : ` (installed record says ${version})`}`)];
  let data = null;
  try {
    data = JSON.parse(status.result.content[0].text);
  } catch {}
  if (!isPlain(data) || status.result?.isError) return [...out, result('bridge-status', 'WARN', 'bridge_status', 'the bridge answered but its status could not be read', 'Open the page Settings to see the bridge status.')];
  const acct = isPlain(data.claudeAccount) ? data.claudeAccount : {};
  out.push(data.claudeAvailable === true ? result('bridge-claude', acct.loggedIn ? 'PASS' : 'WARN', 'Claude as the bridge sees it', acct.loggedIn ? `signed in, organization "${clean(acct.orgName) || 'unknown'}", method ${clean(acct.authMethod) || 'unknown'}. ${ACCOUNT_REMINDER}` : 'available but signed out', acct.loggedIn ? '' : 'Run `claude auth login`.')
    : result('bridge-claude', 'WARN', 'Claude as the bridge sees it', 'the bridge could not run claude', 'The bridge runs claude with a fixed PATH (/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin). If claude or its node lives elsewhere, install it into one of those folders or re-run install so the absolute path is used.'));
  out.push(data.glabAuthenticated === true ? result('bridge-glab', 'PASS', 'glab as the bridge sees it', `signed in${data.gitlabHost ? ` to ${clean(data.gitlabHost, 100)}` : ''}`) : result('bridge-glab', 'WARN', 'glab as the bridge sees it', 'not signed in', 'Run `glab auth login` for your GitLab host.'));
  return out;
}

export async function runDoctor(ctx, flags, P) {
  const { checks, bins } = await prerequisiteChecks(ctx, P);
  let record = null;
  try {
    record = readRecord(P);
  } catch (e) {
    checks.push(result('record', 'FAIL', 'Install record', e.message));
  }
  if (!record && !checks.some((c) => c.id === 'record')) {
    checks.push(result('install', 'WARN', 'Installation', 'not installed yet', `Run: node ${path.join(path.dirname(new URL(import.meta.url).pathname), 'cra.mjs')} install`));
  } else if (record) {
    const versionDir = path.join(P.versionsDir, record.version);
    const target = linkTarget(P);
    checks.push(target === path.join('versions', record.version) && fs.existsSync(path.join(P.currentLink, 'bridge', 'server.mjs'))
      ? result('version', 'PASS', 'Installed version', `${record.version} (current -> ${target})`)
      : result('version', 'FAIL', 'Installed version', `record says ${record.version} but "current" is ${target ?? 'missing'}`, 'Run install again from the release package to repair it.'));
    const files = verifyManifest(versionDir, { strict: true });
    checks.push(files.ok ? result('manifest', 'PASS', 'Installed files', `${Object.keys(files.manifest.files).length} files match manifest.json sha256`)
      : result('manifest', 'FAIL', 'Installed files', `${files.problems.length} problem(s): ${files.problems.slice(0, 5).join('; ')}`, 'Files were changed or damaged. Run install again from the release package.'));
    try {
      const cfg = readClientConfig(P.clientConfig);
      const state = entryState(cfg, null, record.entrySha256);
      const entry = currentEntry(cfg);
      if (state === 'absent') checks.push(result('entry', 'FAIL', 'Claude Desktop config entry', `mcpServers["cra-bridge"] is missing from ${P.clientConfig}`, 'Run install again, then restart Claude Desktop.'));
      else {
        const server = Array.isArray(entry?.args) ? entry.args[0] : undefined;
        const exists = typeof server === 'string' && fs.existsSync(server);
        const note = state === 'ours' ? 'unchanged since install' : 'changed since install (not by this installer)';
        checks.push(exists ? result('entry', state === 'ours' ? 'PASS' : 'WARN', 'Claude Desktop config entry', `present, ${note}, points to ${server}`, state === 'ours' ? '' : 'Run install to restore it, or keep your edit.')
          : result('entry', 'FAIL', 'Claude Desktop config entry', `${note}; its server path does not exist`, 'Run install again, then restart Claude Desktop.'));
      }
    } catch (e) {
      if (!(e instanceof CliError)) throw e;
      checks.push(result('entry', 'FAIL', 'Claude Desktop config entry', e.message));
    }
    if (files.ok) {
      // install.json is only a file on disk: the handshake never runs a command read from it, it rebuilds the entry install would write.
      const entry = desiredEntry(ctx, P, bins);
      if (entryHash(entry) !== record.entrySha256) checks.push(result('entry-paths', 'WARN', 'Recorded entry', 'node, claude or glab is now found at a different path than at install time; the handshake below uses the paths found now', 'Run install again to refresh the Claude Desktop entry.'));
      try {
        const replies = await handshake({
          command: entry.command, args: entry.args,
          env: { PATH: ctx.env.PATH ?? '', HOME: P.home, LANG: ctx.env.LANG ?? 'en_US.UTF-8', ...(ctx.env.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: ctx.env.CLAUDE_CONFIG_DIR } : {}), ...Object.fromEntries(Object.entries(entry.env).filter(([, v]) => v)), CRA_CONFIG_DIR: P.configDir },
          timeoutMs: ctx.handshakeTimeoutMs,
        });
        checks.push(...judgeHandshake(replies, record.version));
      } catch (e) {
        checks.push(result('bridge', 'FAIL', 'Bridge handshake', e.message, 'Run the bridge by hand to see why: node <install folder>/current/bridge/server.mjs'));
      }
    } else checks.push(result('bridge', 'WARN', 'Bridge handshake', 'skipped because the installed files failed verification'));
  }
  checks.push(result('artifact', 'WARN', 'Artifact and Slack consent', 'cannot be checked from here', 'Open the published page and look at Settings: it shows the bridge status. Slack connection and the consent click happen inside Claude.'));
  ctx.out('Code Review Assistant doctor (checks only: no GitLab or Slack data is fetched and nothing is installed or edited; on an installed copy the bridge is started once and, as on every start, sets its config folder to owner-only access)');
  printChecks(ctx, checks);
  const failed = checks.filter((c) => c.status === 'FAIL').length;
  const warned = checks.filter((c) => c.status === 'WARN').length;
  ctx.out(`${failed ? 'FAILED' : 'OK'}: ${failed} failed, ${warned} warning(s).`);
  return failed ? EXIT.CHECK_FAILED : EXIT.OK;
}
