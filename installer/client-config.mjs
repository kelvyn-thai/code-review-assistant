import fs from 'node:fs';
import path from 'node:path';
import { CliError, EXIT, isPlain, redact, sha256, writeFileAtomic } from './util.mjs';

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

export function readClientConfig(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw new CliError(EXIT.REFUSED, `Cannot read ${file} (${e.code}). Nothing was changed.`);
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
    file, exists: true, data, text, bom,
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

export function entryDiff(oldEntry, newEntry) {
  const a = oldEntry === undefined ? [] : showEntry(oldEntry).split('\n');
  const b = newEntry === undefined ? [] : showEntry(newEntry).split('\n');
  return [...a.filter((l) => !b.includes(l)).map((l) => `- ${l}`), ...b.map((l) => (a.includes(l) ? `  ${l}` : `+ ${l}`))].join('\n');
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
  fs.mkdirSync(path.dirname(cfg.file), { recursive: true });
  let backup = null;
  if (cfg.exists) {
    backup = backupPathFor(cfg.file, now);
    fs.copyFileSync(cfg.file, backup, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(backup, cfg.mode);
  }
  writeFileAtomic(cfg.file, text, cfg.mode, io);
  pruneBackups(cfg.file);
  return backup;
}
