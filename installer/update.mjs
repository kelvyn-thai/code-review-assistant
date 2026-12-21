import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readRecord, runInstall, runRollback } from './install.mjs';
import { extractStoredZip } from './zip.mjs';
import { CliError, EXIT, PACKAGE_NAME, compareVersions, confirm, declined, isPlain, sha256 } from './util.mjs';

const REPO = 'kelvyn-thai/code-review-assistant';
export const LATEST_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const DOWNLOAD_PREFIX = `https://github.com/${REPO}/releases/download/`;
const MAX_API_BYTES = 1024 * 1024;
const MAX_ASSET_BYTES = 48 * 1024 * 1024;
const MAX_SUMS_BYTES = 64 * 1024;
const MAX_REDIRECTS = 5;
const TAG = /^v\d+\.\d+\.\d+$/;

const ASSET_HOSTS = ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'];
const hostAllowed = (u, first) => u.href.startsWith(`https://${u.hostname}/`) && (first === 'api' ? u.hostname === 'api.github.com' : ASSET_HOSTS.includes(u.hostname));
const netError = (message) => new CliError(EXIT.NETWORK, `${message} Nothing was changed.`);

async function readCapped(res, max) {
  const declared = Number(res.headers.get('content-length'));
  if (declared > max) throw netError(`The download is larger than the ${max} byte limit.`);
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body) {
    total += chunk.length;
    if (total > max) throw netError(`The download is larger than the ${max} byte limit.`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function httpGet(ctx, url, { max, accept, kind }) {
  let u = new URL(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!hostAllowed(u, hop === 0 ? kind : 'asset')) throw netError(`Refusing to contact ${u.hostname}: only GitHub release hosts are allowed.`);
    let res;
    try {
      res = await ctx.fetch(u, { redirect: 'manual', headers: { 'User-Agent': 'code-review-assistant-installer', Accept: accept } });
    } catch {
      throw netError('Could not reach GitHub.');
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      u = new URL(res.headers.get('location') ?? '', u);
      continue;
    }
    if (!res.ok) throw netError(`GitHub answered with status ${res.status}.`);
    return readCapped(res, max);
  }
  throw netError('Too many redirects.');
}

export async function fetchLatest(ctx) {
  let release;
  try {
    release = JSON.parse((await httpGet(ctx, LATEST_URL, { max: MAX_API_BYTES, accept: 'application/vnd.github+json', kind: 'api' })).toString('utf8'));
  } catch (e) {
    if (e instanceof CliError) throw e;
    throw netError('GitHub returned an unreadable answer.');
  }
  if (!isPlain(release) || typeof release.tag_name !== 'string' || !TAG.test(release.tag_name) || !Array.isArray(release.assets)) throw netError('The latest release has an unexpected shape.');
  const tag = release.tag_name;
  const asset = (name) => {
    const a = release.assets.find((x) => isPlain(x) && x.name === name);
    if (!a || a.browser_download_url !== `${DOWNLOAD_PREFIX}${tag}/${name}` || !Number.isInteger(a.size) || a.size < 0 || a.size > MAX_ASSET_BYTES) throw netError(`The latest release has no usable ${name}.`);
    return { name, url: a.browser_download_url, size: a.size };
  };
  return { tag, version: tag.slice(1), zip: asset(`${PACKAGE_NAME}-${tag}.zip`), sums: asset('SHA256SUMS') };
}

export function checksumFor(sumsText, name) {
  for (const line of sumsText.split('\n')) {
    const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line.trim());
    if (m && m[2] === name) return m[1];
  }
  return null;
}

async function networkConsent(ctx, flags, what) {
  ctx.out(`This contacts GitHub (api.github.com, github.com, objects.githubusercontent.com and release-assets.githubusercontent.com) to ${what}. No account, token or personal data is sent.`);
  if (!(await confirm(ctx, flags, 'Continue?'))) throw declined();
}

function readLocal(file, max, label) {
  try {
    if (fs.statSync(file).size > max) throw new Error('big');
    return fs.readFileSync(file);
  } catch {
    throw new CliError(EXIT.USAGE, `Cannot read ${label} ${file} (missing or larger than ${max} bytes).`);
  }
}

export async function runUpdate(ctx, flags, P) {
  if (flags.rollback) return runRollback(ctx, flags, P);
  const record = readRecord(P);
  if (!record) throw new CliError(EXIT.REFUSED, 'Nothing is installed. Run install from a release package first.');
  let zip;
  let zipName;
  let sums;

  if (flags.from) {
    if (!flags.checksums || flags.check) throw new CliError(EXIT.USAGE, 'Offline update needs both --from <zip> and --checksums <SHA256SUMS> (and cannot be combined with --check).');
    zip = readLocal(flags.from, MAX_ASSET_BYTES, 'the zip');
    zipName = path.basename(flags.from);
    sums = readLocal(flags.checksums, MAX_SUMS_BYTES, 'the checksum file').toString('utf8');
  } else {
    await networkConsent(ctx, flags, flags.check ? 'look up the latest release' : 'look up and download the latest release');
    const latest = await fetchLatest(ctx);
    const relation = compareVersions(latest.version, record.version);
    ctx.out(`Installed: ${record.version}. Latest release: ${latest.version}.`);
    if (relation <= 0) {
      ctx.out('Already up to date.');
      return EXIT.OK;
    }
    if (flags.check) {
      ctx.out(`An update is available. It would download ${latest.zip.name} (${latest.zip.size} bytes) and ${latest.sums.name} (${latest.sums.size} bytes), verify the checksum, then ask before changing anything. Run: update`);
      return EXIT.OK;
    }
    ctx.out(`Will download ${latest.zip.name} (${latest.zip.size} bytes) and ${latest.sums.name} (${latest.sums.size} bytes) from the ${REPO} releases.`);
    if (flags['dry-run']) {
      ctx.out('Dry run: nothing was downloaded or changed.');
      return EXIT.OK;
    }
    if (!(await confirm(ctx, flags, 'Download?'))) throw declined();
    zipName = latest.zip.name;
    sums = (await httpGet(ctx, latest.sums.url, { max: MAX_SUMS_BYTES, accept: 'application/octet-stream', kind: 'asset' })).toString('utf8');
    zip = await httpGet(ctx, latest.zip.url, { max: MAX_ASSET_BYTES, accept: 'application/octet-stream', kind: 'asset' });
  }

  const expected = checksumFor(sums, zipName);
  if (!expected) throw new CliError(EXIT.INTEGRITY, `SHA256SUMS has no entry for ${zipName}. Refusing to install it.`);
  if (sha256(zip) !== expected) throw new CliError(EXIT.INTEGRITY, `Checksum mismatch for ${zipName}: the file is not the one that was published. Refusing to install it. Nothing was changed.`);
  ctx.out(`Checksum verified for ${zipName}.`);

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cra-update-'));
  try {
    const root = path.join(work, 'package');
    extractStoredZip(zip, root);
    return await runInstall(ctx, flags, P, root);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
