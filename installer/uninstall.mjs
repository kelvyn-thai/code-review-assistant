import fs from 'node:fs';
import path from 'node:path';
import { backupPathFor, commitConfig, currentEntry, entryDiff, entryState, readClientConfig, SERVER_NAME, withEntry } from './client-config.mjs';
import { readRecord } from './install.mjs';
import { EXIT, confirm, declined } from './util.mjs';

const PURGE_FILES = ['config.json', 'state.json', 'signing.key'];

function purgeList(P) {
  let names = [];
  try {
    names = fs.readdirSync(P.configDir);
  } catch {}
  return names.filter((n) => PURGE_FILES.includes(n) || n.startsWith('state.json.corrupt-')).map((n) => path.join(P.configDir, n));
}

function installLeftovers(P) {
  let names = [];
  try {
    names = fs.readdirSync(P.installDir);
  } catch {}
  return names.filter((n) => n === 'versions' || n === 'current' || n.startsWith('.current-')).map((n) => path.join(P.installDir, n));
}

export async function runUninstall(ctx, flags, P) {
  const record = readRecord(P);
  const purge = flags.purge ? purgeList(P) : [];
  const leftovers = installLeftovers(P);
  if (!record && !leftovers.length && !purge.length) {
    ctx.out('Nothing is installed. Nothing to change.');
    return EXIT.OK;
  }

  const cfg = readClientConfig(P.clientConfig);
  const state = record ? entryState(cfg, null, record.entrySha256) : currentEntry(cfg) === undefined ? 'absent' : 'unrecorded';
  ctx.out('Plan: uninstall');
  if (state === 'ours') ctx.out(`  - remove only mcpServers["${SERVER_NAME}"] from ${P.clientConfig} (backup first: ${backupPathFor(cfg.file, ctx.now())})`);
  else if (state === 'foreign') ctx.out(`  - the "${SERVER_NAME}" entry in ${P.clientConfig} was changed since install; it is removed only if you confirm`);
  else if (state === 'unrecorded') ctx.out(`  - the "${SERVER_NAME}" entry in ${P.clientConfig} is not recorded as ours, so it is left alone`);
  for (const f of leftovers) ctx.out(`  - delete ${f}`);
  if (record) ctx.out(`  - delete the install record ${P.recordFile}`);
  ctx.out('  - leave your review config, state and signing key in place, and everything under ~/.claude*');
  if (purge.length) {
    ctx.out('Purge (--purge) also deletes these files:');
    for (const f of purge) ctx.out(`  - ${f}`);
  }
  if (flags['dry-run']) {
    ctx.out('Dry run: nothing was changed.');
    return EXIT.OK;
  }
  if (!(await confirm(ctx, flags, 'Uninstall?'))) throw declined();
  let removeEntry = state === 'ours';
  if (state === 'foreign') {
    ctx.out('Lines marked - are in your config now; lines marked + are what this installer wrote:');
    ctx.out(entryDiff(currentEntry(cfg), record.entry));
    removeEntry = await confirm(ctx, flags, `Remove the changed "${SERVER_NAME}" entry anyway?`);
    if (!removeEntry) ctx.out('Kept the changed entry. It will point at files that no longer exist; remove it by hand when you are done.');
  }
  if (purge.length && !(await confirm(ctx, flags, `Purge: permanently delete ${purge.length} file(s) of review config and state listed above?`))) throw declined();

  if (removeEntry) commitConfig(cfg, withEntry(cfg, null), { now: ctx.now() });
  for (const f of leftovers) fs.rmSync(f, { recursive: true, force: true });
  try {
    fs.rmdirSync(P.installDir);
  } catch {}
  fs.rmSync(P.recordFile, { force: true });
  for (const f of purge) fs.rmSync(f, { force: true });
  try {
    fs.rmdirSync(P.configDir);
  } catch {}
  ctx.out('Uninstalled. Restart Claude Desktop to unload the bridge.');
  if (!purge.length) ctx.out(`Kept: review config and state in ${P.configDir}. Use --purge to delete them.`);
  return EXIT.OK;
}
