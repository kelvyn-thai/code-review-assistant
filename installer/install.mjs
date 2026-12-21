import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { artifactGuide, artifactSetupMarkdown, readCapabilities } from './artifact.mjs';
import { backupPathFor, buildEntry, commitConfig, currentEntry, entryDiff, entryHash, entryState, normalizesFormatting, readClientConfig, showEntry, SERVER_NAME, withEntry } from './client-config.mjs';
import { clientConfigPath, ACCOUNT_REMINDER, prerequisiteChecks, printChecks } from './checks.mjs';
import { ARTIFACT_DIR, isArtifactSource, loadPackage, verifyManifest } from './package-files.mjs';
import { CliError, EXIT, SEMVER, compareVersions, confirm, declined, isPlain, rand, sha256, writeFileAtomic } from './util.mjs';

export function resolvePaths(ctx, flags) {
  const home = ctx.env.HOME || os.homedir();
  const defaultConfigDir = path.join(home, '.config', 'code-review-assistant');
  const installDir = path.resolve(flags['install-dir'] ?? path.join(home, '.local', 'share', 'code-review-assistant'));
  if (installDir === path.parse(installDir).root || installDir === path.resolve(home)) throw new CliError(EXIT.USAGE, `Refusing to use ${installDir} as the install folder. Pick a dedicated folder.`);
  const configDir = path.resolve(flags['config-dir'] ?? ctx.env.CRA_CONFIG_DIR ?? defaultConfigDir);
  return {
    home, installDir, defaultConfigDir, configDir,
    versionsDir: path.join(installDir, 'versions'),
    currentLink: path.join(installDir, 'current'),
    recordFile: path.join(configDir, 'install.json'),
    clientConfig: path.resolve(flags['client-config'] ?? clientConfigPath(ctx.platform, home)),
  };
}

export function adoptRecordPaths(P, flags) {
  let record = null;
  try {
    record = readRecord(P);
  } catch {}
  const abs = (v) => typeof v === 'string' && path.isAbsolute(v) ? path.resolve(v) : null;
  const installDir = flags['install-dir'] ? null : abs(record?.installDir);
  const clientConfig = flags['client-config'] ? null : abs(record?.clientConfig);
  const safe = installDir && installDir !== path.parse(installDir).root && installDir !== path.resolve(P.home);
  return {
    ...P,
    ...(safe ? { installDir, versionsDir: path.join(installDir, 'versions'), currentLink: path.join(installDir, 'current') } : {}),
    ...(clientConfig ? { clientConfig } : {}),
  };
}

export function readRecord(P) {
  let text;
  try {
    text = fs.readFileSync(P.recordFile, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw new CliError(EXIT.REFUSED, `Cannot read ${P.recordFile} (${e.code}).`);
  }
  let record = null;
  try {
    record = JSON.parse(text);
  } catch {}
  if (!isPlain(record) || record.schemaVersion !== 1 || typeof record.version !== 'string' || !SEMVER.test(record.version) || !isPlain(record.entry)) {
    throw new CliError(EXIT.REFUSED, `${P.recordFile} is damaged. Move it aside and run install again; your Claude Desktop config was not touched.`);
  }
  return record;
}

export function writeRecord(P, record) {
  fs.mkdirSync(P.configDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(P.configDir, 0o700);
  writeFileAtomic(P.recordFile, `${JSON.stringify(record, null, 2)}\n`, 0o600);
}

export const linkTarget = (P) => {
  try {
    return fs.readlinkSync(P.currentLink);
  } catch {
    return null;
  }
};

export function switchCurrent(P, version) {
  const tmp = path.join(P.installDir, `.current-${rand()}`);
  try {
    fs.symlinkSync(path.join('versions', version), tmp);
    fs.renameSync(tmp, P.currentLink);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

function restoreCurrent(P, previous) {
  try {
    if (previous) switchCurrent(P, path.basename(previous));
    else fs.rmSync(P.currentLink, { force: true });
  } catch {}
}

function writeInto(root, rel, data) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data, { mode: 0o644 });
}

function stage(P, pkg) {
  fs.mkdirSync(P.versionsDir, { recursive: true });
  const tmp = path.join(P.versionsDir, `.staging-${pkg.version}-${rand()}`);
  try {
    const capabilities = readCapabilities(pkg.root);
    for (const [rel, digest] of Object.entries(pkg.manifest.files)) {
      const data = fs.readFileSync(path.join(pkg.root, rel));
      if (sha256(data) !== digest) throw new CliError(EXIT.INTEGRITY, `${rel} changed while it was being installed.`);
      writeInto(tmp, rel, data);
      if (isArtifactSource(rel)) writeInto(tmp, `${ARTIFACT_DIR}/${rel}`, data);
    }
    writeInto(tmp, 'manifest.json', fs.readFileSync(path.join(pkg.root, 'manifest.json')));
    writeInto(tmp, `${ARTIFACT_DIR}/ARTIFACT-SETUP.md`, artifactSetupMarkdown({ artifactDir: path.join(P.currentLink, ARTIFACT_DIR), capabilities }));
    const check = verifyManifest(tmp, { strict: true });
    if (!check.ok) throw new CliError(EXIT.INTEGRITY, `The staged copy does not match its manifest (${check.problems.slice(0, 3).join('; ')}).`);
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
  return tmp;
}

function place(P, version, tmp) {
  const dir = path.join(P.versionsDir, version);
  const old = `${tmp}.old`;
  if (fs.existsSync(dir)) fs.renameSync(dir, old);
  fs.renameSync(tmp, dir);
  fs.rmSync(old, { recursive: true, force: true });
}

export function prune(P, keep) {
  let names = [];
  try {
    names = fs.readdirSync(P.versionsDir);
  } catch {}
  for (const n of names) if (!keep.includes(n)) fs.rmSync(path.join(P.versionsDir, n), { recursive: true, force: true });
}

const sameFile = (a, b) => {
  try {
    return fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch {
    return false;
  }
};

export async function runInstall(ctx, flags, P, pkgRoot) {
  const pkg = loadPackage(pkgRoot);
  const { checks, bins } = await prerequisiteChecks(ctx, P);
  printChecks(ctx, checks);
  if (checks.some((c) => c.status === 'FAIL')) throw new CliError(EXIT.CHECK_FAILED, 'Prerequisites are missing. Fix the items marked FAIL, then run again. Nothing was changed.');

  const record = readRecord(P);
  if (record && compareVersions(pkg.version, record.version) < 0) {
    throw new CliError(EXIT.REFUSED, `Version ${record.version} is installed and this package is ${pkg.version}. To go back to the previous version use: update --rollback`);
  }
  let linkKind = null;
  try {
    linkKind = fs.lstatSync(P.currentLink).isSymbolicLink() ? 'link' : 'other';
  } catch {}
  if (linkKind === 'other') throw new CliError(EXIT.REFUSED, `${P.currentLink} exists and is not a link made by this installer. Move it aside and run again.`);

  const desired = buildEntry({
    node: ctx.execPath, serverPath: path.join(P.currentLink, 'bridge', 'server.mjs'), claudeBin: bins.claude, glabBin: bins.glab,
    configDir: P.configDir === P.defaultConfigDir ? undefined : P.configDir,
  });
  const desiredSha = entryHash(desired);
  const cfg = readClientConfig(P.clientConfig);
  const state = entryState(cfg, desired, record?.entrySha256);
  const versionDir = path.join(P.versionsDir, pkg.version);
  const filesOk = fs.existsSync(versionDir) && verifyManifest(versionDir, { strict: true }).ok && sameFile(path.join(versionDir, 'manifest.json'), path.join(pkgRoot, 'manifest.json'));
  const linkOk = linkTarget(P) === path.join('versions', pkg.version);
  const recordOk = Boolean(record) && record.version === pkg.version && record.entrySha256 === desiredSha && record.installDir === P.installDir && record.clientConfig === P.clientConfig && record.configDir === P.configDir;

  const now = ctx.now();
  const backupPlan = cfg.exists && state !== 'identical' ? backupPathFor(cfg.file, now) : null;
  const changes = [];
  if (!filesOk) changes.push(`copy ${Object.keys(pkg.manifest.files).length + 1} files into ${versionDir} (staged, then renamed into place)`);
  if (!linkOk) changes.push(`point ${P.currentLink} at versions/${pkg.version}`);
  if (state === 'absent') changes.push(`add mcpServers["${SERVER_NAME}"] to ${P.clientConfig}${cfg.exists ? '' : ' (the file does not exist and will be created)'}`);
  if (state === 'ours') changes.push(`update mcpServers["${SERVER_NAME}"] in ${P.clientConfig}`);
  if (state === 'foreign') changes.push(`REPLACE the existing mcpServers["${SERVER_NAME}"] in ${P.clientConfig}, which this installer did not write`);
  if (!recordOk) changes.push(`write the install record ${P.recordFile}`);

  if (!changes.length) {
    ctx.out(`Already installed: version ${pkg.version} at ${versionDir}. Nothing to change.`);
    return EXIT.OK;
  }
  ctx.out('');
  ctx.out(`Plan: ${record && record.version !== pkg.version ? `upgrade ${record.version} -> ${pkg.version}` : `install ${pkg.version}`}`);
  for (const c of changes) ctx.out(`  - ${c}`);
  if (backupPlan) ctx.out(`  - back up the current config first: ${backupPlan} (the last 5 backups are kept)`);
  if (state !== 'identical') {
    ctx.out(`Entry to write under mcpServers["${SERVER_NAME}"] (paths only, no credentials):`);
    ctx.out(showEntry(desired));
    if (state === 'foreign') {
      ctx.out('The existing entry differs from the one this installer wrote. Difference (- existing, + new):');
      ctx.out(entryDiff(currentEntry(cfg), desired));
    }
    if (normalizesFormatting(cfg)) ctx.out(`Note: the file will be re-saved with its ${cfg.indent === '\t' ? 'tab' : `${cfg.indent.length}-space`} indent; all other content is kept and the backup keeps the original text.`);
  }
  if (flags['dry-run']) {
    ctx.out('Dry run: nothing was changed.');
    return EXIT.OK;
  }
  if (!(await confirm(ctx, flags, 'Apply this plan?'))) throw declined();
  if (state === 'foreign' && !flags.yes && !(await confirm(ctx, flags, `Replace the existing "${SERVER_NAME}" entry shown above?`))) throw declined();

  const previousLink = linkTarget(P);
  const previousRecord = fs.existsSync(P.recordFile) ? fs.readFileSync(P.recordFile) : null;
  if (!filesOk) place(P, pkg.version, stage(P, pkg));
  if (!linkOk) switchCurrent(P, pkg.version);
  const backup = backupPlan ?? record?.backup ?? null;
  try {
    writeRecord(P, {
      schemaVersion: 1, version: pkg.version,
      previousVersion: record && record.version !== pkg.version ? record.version : record?.previousVersion ?? null,
      installDir: P.installDir, configDir: P.configDir, clientConfig: P.clientConfig,
      installedAt: now.toISOString(), backup, entry: desired, entrySha256: desiredSha,
    });
    if (state !== 'identical') commitConfig(cfg, withEntry(cfg, desired), { now });
  } catch (e) {
    if (!linkOk) restoreCurrent(P, previousLink);
    try {
      if (previousRecord) fs.writeFileSync(P.recordFile, previousRecord, { mode: 0o600 });
      else fs.rmSync(P.recordFile, { force: true });
    } catch {}
    throw e;
  }
  const kept = [pkg.version];
  if (record && record.version !== pkg.version) kept.push(record.version);
  else if (record?.previousVersion) kept.push(record.previousVersion);
  prune(P, kept);

  ctx.out('');
  ctx.out(`Installed ${pkg.version}. Restart Claude Desktop so it loads the bridge (this installer cannot do that for you).`);
  if (backup) ctx.out(`Config backup: ${backup}`);
  ctx.out(ACCOUNT_REMINDER);
  ctx.out('');
  ctx.out(artifactGuide({ artifactDir: path.join(P.currentLink, ARTIFACT_DIR) }));
  ctx.out(`Then check everything with: node ${path.join(P.currentLink, 'installer', 'cra.mjs')} doctor`);
  return EXIT.OK;
}

export async function runRollback(ctx, flags, P) {
  const record = readRecord(P);
  if (!record) throw new CliError(EXIT.REFUSED, 'Nothing is installed, so there is nothing to roll back.');
  const prev = record.previousVersion;
  const dir = prev && path.join(P.versionsDir, prev);
  if (!prev || !fs.existsSync(dir)) throw new CliError(EXIT.REFUSED, 'There is no previous version kept on this machine.');
  const check = verifyManifest(dir, { strict: true });
  if (!check.ok) throw new CliError(EXIT.INTEGRITY, `The previous version ${prev} is damaged (${check.problems.slice(0, 3).join('; ')}); not switching to it.`);
  ctx.out(`Plan: roll back ${record.version} -> ${prev} (point ${P.currentLink} at versions/${prev}; the Claude Desktop config is not changed).`);
  if (flags['dry-run']) {
    ctx.out('Dry run: nothing was changed.');
    return EXIT.OK;
  }
  if (!(await confirm(ctx, flags, 'Roll back?'))) throw declined();
  const previousLink = linkTarget(P);
  switchCurrent(P, prev);
  try {
    writeRecord(P, { ...record, version: prev, previousVersion: record.version });
  } catch (e) {
    restoreCurrent(P, previousLink);
    throw e;
  }
  ctx.out(`Rolled back to ${prev}. Restart Claude Desktop to load it.`);
  return EXIT.OK;
}

export function runStatus(ctx, P) {
  const record = readRecord(P);
  if (!record) {
    ctx.out('Not installed (no install record found).');
    return EXIT.OK;
  }
  const cfg = readClientConfig(P.clientConfig);
  const state = entryState(cfg, null, record.entrySha256);
  ctx.out(`Installed version: ${record.version}${record.previousVersion ? ` (previous kept: ${record.previousVersion})` : ''}`);
  ctx.out(`Install folder: ${record.installDir}`);
  ctx.out(`Current link: ${linkTarget(P) ?? 'missing'}`);
  ctx.out(`Claude Desktop config: ${record.clientConfig} - entry ${state === 'ours' ? 'present and unchanged since install' : state === 'absent' ? 'missing' : 'present but changed since install'}`);
  ctx.out(`Installed at: ${record.installedAt}`);
  return EXIT.OK;
}
