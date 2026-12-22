import fs from 'node:fs';
import path from 'node:path';
import { assertLossless, backupPathFor, commitConfig, currentEntry, entryState, foreignSummary, readClientConfig, SERVER_NAME, withEntry } from './client-config.mjs';
import { MARKER, installDirState, prune, readRecord } from './install.mjs';
import { CliError, EXIT, confirm, declined } from './util.mjs';

const PURGE_FILES = ['config.json', 'state.json', 'reviews.json', 'signing.key'];

function purgeList(P) {
  let names = [];
  try {
    names = fs.readdirSync(P.configDir);
  } catch {}
  return names.filter((n) => PURGE_FILES.includes(n) || n.startsWith('state.json.corrupt-') || n.startsWith('reviews.json.corrupt-')).map((n) => path.join(P.configDir, n));
}

const isLink = (file) => {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
};

function installLinks(P) {
  let names = [];
  try {
    names = fs.readdirSync(P.installDir);
  } catch {}
  return names.filter((n) => n === 'current' || n.startsWith('.current-')).map((n) => path.join(P.installDir, n)).filter(isLink);
}

export async function runUninstall(ctx, flags, P) {
  const record = readRecord(P);
  const purge = flags.purge ? purgeList(P) : [];
  const dirState = installDirState(P, record);
  if (dirState === 'foreign') {
    throw new CliError(EXIT.REFUSED, `Refusing to uninstall from ${P.installDir}: it was not created by this installer (no ${MARKER} file and no install record for it). Nothing was deleted.`);
  }
  const ours = dirState === 'ours';
  const links = ours ? installLinks(P) : [];
  if (!record && !ours && !purge.length) {
    ctx.out('Nothing is installed. Nothing to change.');
    return EXIT.OK;
  }

  const cfg = readClientConfig(P.clientConfig);
  const state = record ? entryState(cfg, null, record.entrySha256) : currentEntry(cfg) === undefined ? 'absent' : 'unrecorded';
  if (state === 'ours' || state === 'foreign') assertLossless(cfg);
  ctx.out('Plan: uninstall');
  if (state === 'ours') ctx.out(`  - remove only mcpServers["${SERVER_NAME}"] from ${P.clientConfig} (backup first: ${backupPathFor(cfg.file, ctx.now())})`);
  else if (state === 'foreign') ctx.out(`  - the "${SERVER_NAME}" entry in ${P.clientConfig} was changed since install (now: ${foreignSummary(currentEntry(cfg))}); it is removed only if you confirm (with --yes this needs --replace-existing)`);
  else if (state === 'unrecorded') ctx.out(`  - the "${SERVER_NAME}" entry in ${P.clientConfig} is not recorded as ours, so it is left alone`);
  for (const f of links) ctx.out(`  - delete the link ${f}`);
  if (ours) ctx.out(`  - delete the installed versions in ${P.versionsDir}, then ${P.installDir} if nothing else is in it`);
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
  if (flags.yes && state === 'foreign' && !flags['replace-existing']) throw new CliError(EXIT.REFUSED, `--yes does not cover removing a "${SERVER_NAME}" entry that was changed since install. Check the entry in ${P.clientConfig}, then add --replace-existing to remove it. Nothing was changed.`);
  if (flags.yes && purge.length && !flags['confirm-purge']) throw new CliError(EXIT.REFUSED, '--yes does not cover --purge, which permanently deletes the review config, history and signing key listed above. Add --confirm-purge to delete them. Nothing was changed.');
  if (!(await confirm(ctx, flags, 'Uninstall?'))) throw declined();
  let removeEntry = state === 'ours';
  if (state === 'foreign') {
    removeEntry = flags['replace-existing'] || await confirm(ctx, {}, `Remove the changed "${SERVER_NAME}" entry anyway?`);
    if (!removeEntry) ctx.out('Kept the changed entry. It will point at files that no longer exist; remove it by hand when you are done.');
  }
  if (purge.length && !flags['confirm-purge'] && !(await confirm(ctx, {}, `Purge: permanently delete ${purge.length} file(s) of review config and state listed above?`))) throw declined();

  if (removeEntry) commitConfig(cfg, withEntry(cfg, null), { now: ctx.now() });
  if (ours) {
    for (const f of links) fs.rmSync(f, { force: true });
    prune(P);
    fs.rmSync(path.join(P.installDir, MARKER), { force: true });
    for (const dir of [P.versionsDir, P.installDir]) {
      try {
        fs.rmdirSync(dir);
      } catch {}
    }
  }
  fs.rmSync(P.recordFile, { force: true });
  for (const f of purge) fs.rmSync(f, { force: true });
  try {
    fs.rmdirSync(P.configDir);
  } catch {}
  ctx.out('Uninstalled. Restart Claude Desktop to unload the bridge.');
  if (!purge.length) ctx.out(`Kept: review config and state in ${P.configDir}. Use --purge to delete them.`);
  return EXIT.OK;
}
