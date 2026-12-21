import fs from 'node:fs';
import path from 'node:path';
import { CliError, EXIT, clean, isPlain, redact, sha256, writeFileAtomic } from './util.mjs';

export const SERVER_NAME = 'cra-bridge';
export const KEEP_BACKUPS = 5;
const SHOWN_ENV = /^(CRA_[A-Z_]+|CLAUDE_CONFIG_DIR)$/;

const canon = (v) => (Array.isArray(v) ? v.map(canon) : isPlain(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
export const entryHash = (entry) => sha256(JSON.stringify(canon(entry)));

export function buildEntry({ node, serverPath, claudeBin, glabBin, configDir }) {
  const env = { CRA_CLAUDE_BIN: claudeBin, CRA_GLAB_BIN: glabBin };
  if (configDir) env.CRA_CONFIG_DIR = configDir;
  return { command: node, args: [serverPath], env };
}

// A number JSON.parse cannot hold exactly would be silently changed by re-saving the file.
// shortcut: catches unsafe integers and overflow only, not decimals with more digits than a double keeps; upgrade to a source-preserving parser if that ever matters.
function lossyNumber(body) {
  const literals = body.replace(/"(?:[^"\\]|\\.)*"/g, '""').match(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g) ?? [];
  return literals.some((n) => !Number.isFinite(Number(n)) || (/^-?\d+$/.test(n) && !Number.isSafeInteger(Number(n))));
}

export function assertLossless(cfg) {
  if (cfg.lossy) throw new CliError(EXIT.REFUSED, `${cfg.file} contains a number too large to be re-saved exactly, so it was not touched. Edit the "${SERVER_NAME}" entry by hand, or write that number as text.`);
}

export function readClientConfig(given) {
  let file = given;
  let text;
  try {
    // A linked config (dotfiles setups) is edited at its target, so the link survives the atomic rename.
    if (fs.lstatSync(given).isSymbolicLink()) file = fs.realpathSync(given);
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    let dangling = false;
    try {
      dangling = fs.lstatSync(given).isSymbolicLink();
    } catch {}
    if (e.code !== 'ENOENT' || dangling) throw new CliError(EXIT.REFUSED, dangling ? `${given} is a link to a file that does not exist, so it was not touched.` : `Cannot read ${given} (${e.code}). Nothing was changed.`);
    return { file, exists: false, data: {}, indent: '  ', eol: '\n', finalNewline: true, bom: false, mode: 0o600, text: '' };
  }
  const bom = text.startsWith('\uFEFF');
  const body = bom ? text.slice(1) : text;
  let data = {};
  if (body.trim() !== '') {
    try {
      data = JSON.parse(body);
    } catch {
      throw new CliError(EXIT.REFUSED, `${file} is not valid JSON, so it was not touched. Fix it (or move it aside), then run the installer again.`);
    }
  }
  if (!isPlain(data)) throw new CliError(EXIT.REFUSED, `${file} does not contain a JSON object, so it was not touched.`);
  if (Object.hasOwn(data, 'mcpServers') && !isPlain(data.mcpServers)) throw new CliError(EXIT.REFUSED, `"mcpServers" in ${file} is not an object, so the file was not touched.`);
  return {
    file, exists: true, data, text, bom, lossy: lossyNumber(body),
    indent: /^([ \t]+)"/m.exec(body)?.[1] ?? '  ',
    eol: body.includes('\r\n') ? '\r\n' : '\n',
    finalNewline: body === '' || /\n$/.test(body),
    mode: fs.statSync(file).mode & 0o777,
  };
}

export function render(cfg, data = cfg.data) {
  const body = JSON.stringify(data, null, cfg.indent).replaceAll('\n', cfg.eol) + (cfg.finalNewline ? cfg.eol : '');
  return (cfg.bom ? '\uFEFF' : '') + body;
}

export const normalizesFormatting = (cfg) => cfg.exists && cfg.text.trim() !== '' && render(cfg) !== cfg.text;

export const currentEntry = (cfg) => (Object.hasOwn(cfg.data.mcpServers ?? {}, SERVER_NAME) ? cfg.data.mcpServers[SERVER_NAME] : undefined);

export function entryState(cfg, desired, recordedSha) {
  const cur = currentEntry(cfg);
  if (cur === undefined) return 'absent';
  const digest = entryHash(cur);
  if (desired && digest === entryHash(desired)) return 'identical';
  return recordedSha && digest === recordedSha ? 'ours' : 'foreign';
}

export function withEntry(cfg, entry) {
  assertLossless(cfg);
  const data = structuredClone(cfg.data);
  if (entry) {
    data.mcpServers ??= {};
    data.mcpServers[SERVER_NAME] = entry;
  } else delete data.mcpServers?.[SERVER_NAME];
  return render(cfg, data);
}

export function showEntry(entry) {
  const safe = structuredClone(entry);
  if (isPlain(safe?.env)) for (const k of Object.keys(safe.env)) if (!SHOWN_ENV.test(k)) safe.env[k] = '<hidden>';
  return redact(JSON.stringify(safe, null, 2));
}

// An entry someone else wrote can carry credentials in its arguments or environment, so only its shape is shown.
export function foreignSummary(entry) {
  const command = typeof entry?.command === 'string' ? clean(path.basename(entry.command), 60) : '';
  const count = (v) => (Array.isArray(v) ? v.length : isPlain(v) ? Object.keys(v).length : 0);
  return `command "${command || 'unknown'}", ${count(entry?.args)} argument(s), ${count(entry?.env)} environment variable(s); values are not shown`;
}

const BACKUP = '.cra-backup-';

export function pruneBackups(file, keep = KEEP_BACKUPS) {
  const dir = path.dirname(file);
  const prefix = path.basename(file) + BACKUP;
  const names = fs.readdirSync(dir).filter((n) => n.startsWith(prefix)).sort();
  for (const n of names.slice(0, Math.max(0, names.length - keep))) fs.rmSync(path.join(dir, n), { force: true });
}

export function backupPathFor(file, now) {
  const base = `${file}${BACKUP}${now.toISOString().replace(/[-:.]/g, '')}`;
  let backup = base;
  for (let n = 1; fs.existsSync(backup); n += 1) backup = `${base}-${n}`;
  return backup;
}

export function commitConfig(cfg, text, { now = new Date(), io = fs } = {}) {
  let onDisk = null;
  try {
    onDisk = fs.readFileSync(cfg.file, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  // The plan was confirmed against cfg.text; another program (Claude Desktop itself) may have saved the file since.
  if (onDisk !== (cfg.exists ? cfg.text : null)) throw new CliError(EXIT.REFUSED, `${cfg.file} changed while this command was running, so it was not written. Run the command again to see a fresh plan.`);
  fs.mkdirSync(path.dirname(cfg.file), { recursive: true });
  let backup = null;
  if (cfg.exists) {
    backup = backupPathFor(cfg.file, now);
    fs.copyFileSync(cfg.file, backup, fs.constants.COPYFILE_EXCL);
    // The config can hold other servers' credentials, so a copy is never more readable than owner-only.
    fs.chmodSync(backup, 0o600);
  }
  writeFileAtomic(cfg.file, text, cfg.mode, io);
  pruneBackups(cfg.file);
  return backup;
}
