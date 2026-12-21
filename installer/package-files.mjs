import fs from 'node:fs';
import path from 'node:path';
import { CliError, EXIT, PACKAGE_NAME, SEMVER, isPlain, readJsonFile, safeRel, sha256 } from './util.mjs';

export const ARTIFACT_DIR = 'artifact';
export const isArtifactSource = (rel) => rel === 'index.html' || rel.startsWith('src/');

function listAll(root, dir = '') {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    return e.isDirectory() ? listAll(root, rel) : [rel];
  });
}

export function verifyManifest(root, { strict = false } = {}) {
  const manifest = readJsonFile(path.join(root, 'manifest.json'));
  if (!isPlain(manifest) || manifest.schemaVersion !== 1 || !isPlain(manifest.files)) return { ok: false, manifest: null, problems: ['manifest.json is missing or unreadable'] };
  const problems = [];
  for (const [rel, digest] of Object.entries(manifest.files)) {
    if (!safeRel(rel) || !/^[0-9a-f]{64}$/.test(digest)) {
      problems.push(`bad manifest entry: ${String(rel).slice(0, 60)}`);
      continue;
    }
    const abs = path.join(root, rel);
    let st;
    try {
      st = fs.lstatSync(abs);
    } catch {
      problems.push(`missing: ${rel}`);
      continue;
    }
    if (!st.isFile()) problems.push(`not a regular file: ${rel}`);
    else if (sha256(fs.readFileSync(abs)) !== digest) problems.push(`modified: ${rel}`);
  }
  if (strict) {
    const artifactDir = path.join(root, ARTIFACT_DIR);
    const expected = Object.keys(manifest.files).filter(isArtifactSource);
    for (const rel of listAll(root)) {
      if (rel === 'manifest.json' || Object.hasOwn(manifest.files, rel)) continue;
      if (rel === `${ARTIFACT_DIR}/ARTIFACT-SETUP.md`) continue;
      const counterpart = rel.startsWith(`${ARTIFACT_DIR}/`) ? rel.slice(ARTIFACT_DIR.length + 1) : null;
      if (counterpart && Object.hasOwn(manifest.files, counterpart) && isArtifactSource(counterpart)) {
        if (sha256(fs.readFileSync(path.join(root, rel))) !== manifest.files[counterpart]) problems.push(`modified: ${rel}`);
      } else problems.push(`unexpected file: ${rel}`);
    }
    for (const rel of expected) if (!fs.existsSync(path.join(artifactDir, rel))) problems.push(`missing: ${ARTIFACT_DIR}/${rel}`);
    if (!fs.existsSync(path.join(artifactDir, 'ARTIFACT-SETUP.md'))) problems.push(`missing: ${ARTIFACT_DIR}/ARTIFACT-SETUP.md`);
  }
  return { ok: problems.length === 0, manifest, problems };
}

export function loadPackage(root) {
  if (!fs.existsSync(path.join(root, 'manifest.json'))) {
    throw new CliError(EXIT.REFUSED, `${root} is not a release package (manifest.json is missing). Download the release zip from the project's GitHub releases page and run the installer from the extracted folder. Developers can build one with: npm run build && npm run package:release`);
  }
  const check = verifyManifest(root);
  if (!check.ok) throw new CliError(EXIT.INTEGRITY, `The release package does not match its manifest (${check.problems.slice(0, 5).join('; ')}). Download it again and verify SHA256SUMS.`);
  const meta = readJsonFile(path.join(root, 'version.json'));
  if (!isPlain(meta) || meta.name !== PACKAGE_NAME || typeof meta.version !== 'string' || !SEMVER.test(meta.version) || meta.release !== `v${meta.version}`) {
    throw new CliError(EXIT.INTEGRITY, 'version.json in the release package is missing or inconsistent.');
  }
  for (const required of ['bridge/server.mjs', 'package.json', 'capabilities.json', 'index.html']) {
    if (!Object.hasOwn(check.manifest.files, required)) throw new CliError(EXIT.INTEGRITY, `The release package has no ${required}.`);
  }
  return { root, version: meta.version, manifest: check.manifest };
}
