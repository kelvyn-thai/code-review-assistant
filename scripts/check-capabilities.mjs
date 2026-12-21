#!/usr/bin/env node
// Read-only capability gate. Compares what the code uses, the manifest declares and (optionally)
// what is deployed. Never writes, never calls the network or the live artifact.
// Exit: 0 pass or warnings only, 1 any FAIL, 2 usage error, 3 UNRESOLVED or REVALIDATE with no FAIL.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';

const VERSION = '0.1.0';
const USAGE = 'usage: check-capabilities.mjs <app-dir> [--manifest <file>] [--live <file>] [--record <file>] [--evidence <file>] [--current-contract <version>]';
const findings = [];
const add = (level, msg) => findings.push({ level, msg });

const opts = {};
const positional = [];
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 1) {
  if (!args[i].startsWith('--')) positional.push(args[i]);
  else if (['--manifest', '--live', '--record', '--evidence', '--current-contract'].includes(args[i]) && args[i + 1] !== undefined) opts[args[i].slice(2)] = args[++i];
  else { console.error(USAGE); process.exit(2); }
}
const appDir = positional[0];
if (positional.length !== 1 || !existsSync(appDir) || !statSync(appDir).isDirectory()) { console.error(USAGE); process.exit(2); }

const readJson = (file, label) => {
  try {
    return { value: JSON.parse(readFileSync(file, 'utf8')) };
  } catch (e) {
    add('FAIL', `${label}: cannot read ${file} as JSON (${e.code ?? e.message})`);
    return {};
  }
};

const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);

function normalize(decl, label) {
  const fail = (m) => add('FAIL', `${label}: ${m}`);
  if (!decl || typeof decl !== 'object' || Array.isArray(decl)) { fail('must be a JSON object of capabilities'); return null; }
  const norm = {};
  let ok = true;
  for (const name of Object.keys(decl).sort()) {
    const v = decl[name];
    if (!(v === true || (v && typeof v === 'object' && !Array.isArray(v)))) { fail(`capability "${name}" must be an object or true`); ok = false; continue; }
    if (name !== 'mcp' || v === true) { norm[name] = canon(v); continue; }
    const { servers: list, ...rest } = v;
    if (list !== undefined && !Array.isArray(list)) { fail('mcp.servers must be an array'); ok = false; continue; }
    const byName = new Map();
    for (const s of list ?? []) {
      if (!s || typeof s.server !== 'string' || !s.server || !Array.isArray(s.tools) || s.tools.some((t) => typeof t !== 'string' || !t)) { fail('each mcp server needs a non-empty "server" and a "tools" array of non-empty strings'); ok = false; continue; }
      byName.set(s.server, new Set([...(byName.get(s.server) ?? []), ...s.tools]));
    }
    norm.mcp = { ...canon(rest), servers: [...byName].sort(([a], [b]) => (a < b ? -1 : 1)).map(([server, t]) => ({ server, tools: [...t].sort() })) };
  }
  return ok ? norm : null;
}

const tokens = (norm) => {
  const out = new Set();
  for (const [name, v] of Object.entries(norm)) {
    if (name === 'mcp' && v !== true) {
      const { servers, ...rest } = v;
      out.add(`mcp ${JSON.stringify(rest)}`);
      for (const s of servers) { out.add(`mcp server "${s.server}"`); for (const t of s.tools) out.add(`mcp tool "${s.server}"/"${t}"`); }
    } else out.add(`${name} ${JSON.stringify(v)}`);
  }
  return out;
};

// Heuristic code scan (regex over whole files, so calls may span lines). It reads *.js, *.mjs, *.cjs, *.jsx, *.ts, *.tsx and *.html
// anywhere in the app except the skipped folders (dist/ only for files that differ from their source), never follows symlinks, skips comment-only lines, and cannot prove that
// every capability use was found. See references/capabilities.md.
// node_modules and .git are skipped at any depth; the other folders only when they sit directly in the app folder.
const SKIPPED_ANYWHERE = new Set(['node_modules', '.git']);
const SKIPPED_AT_TOP = new Set(['.next', 'out', 'coverage', 'release-assets', '.artifact', 'tests', 'test', '__tests__', 'demo', 'scripts']);
const walk = (dir, top = true) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isSymbolicLink() ? [] : e.isDirectory() ? (SKIPPED_ANYWHERE.has(e.name) || (top && SKIPPED_AT_TOP.has(e.name)) ? [] : walk(join(dir, e.name), false)) : e.isFile() ? [join(dir, e.name)] : []));
// dist/ ships in the release, so it is scanned too, except files that are byte-for-byte copies of a source file that is itself scanned.
const candidates = walk(appDir).filter((f) => ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.html'].includes(extname(f)));
const distRel = (f) => relative(join(appDir, 'dist'), f);
const scannedSources = new Set(candidates.filter((f) => distRel(f).startsWith('..')));
const isPlainCopy = (f) => { const s = join(appDir, distRel(f)); return !distRel(f).startsWith('..') && scannedSources.has(s) && readFileSync(s).equals(readFileSync(f)); };
const files = candidates.filter((f) => !isPlainCopy(f));
const literal = (arg) => /^(['"`])([^'"`$\\]*)\1$/.exec(arg.trim())?.[2] ?? null;
const useRe = /\bclaude\s*\??\.\s*use\s*\??\.?\s*\(\s*([^,)]*)/g;
const callRe = /(?:(?<![\w$.])call|\bcallTool)\s*\(\s*([^,()]+?)\s*,\s*([^,()]+?)\s*[,)]/g;
const aliasRe = /(?:const|let|var)\s+(?!claude\b)[A-Za-z_$][\w$]*\s*=\s*(?:window\s*\.\s*)?claude\s*(?:[;,)]|$)|\{[^}]*\buse\b[^}]*\}\s*=\s*(?:window\s*\.\s*)?claude\b/gm;
const used = new Map();
const pairs = [];
const strings = new Set();
const pending = [];
for (const file of files) {
  const rel = relative(appDir, file);
  const lines = readFileSync(file, 'utf8').split('\n');
  const code = lines.map((l) => (/^\s*(\/\/|\*|\/\*)/.test(l) ? '' : l)).join('\n');
  const at = (index) => { const n = code.slice(0, index).split('\n').length; return { where: `${rel}:${n}`, line: lines[n - 1] }; };
  const unresolved = (index, why) => {
    const { where, line } = at(index);
    const d = /capability-check:\s*manual(?:\s+([\w.-]+))?/.exec(line);
    pending.push({ where, why, directive: Boolean(d), id: d?.[1] });
  };
  for (const m of code.matchAll(/(['"`])([\w.-]+)\1/g)) strings.add(m[2]);
  for (const m of code.matchAll(useRe)) {
    const name = literal(m[1]);
    if (name === null) unresolved(m.index, `capability name is not a string literal (${m[1].trim() || 'empty'})`);
    else if (!used.has(name)) used.set(name, at(m.index).where);
  }
  for (const m of code.matchAll(aliasRe)) unresolved(m.index, 'the claude runtime is assigned to another name, so its uses cannot be checked');
  for (const m of code.matchAll(callRe)) {
    const [server, tool] = [literal(m[1]), literal(m[2])];
    if (server === null || tool === null) unresolved(m.index, `connector call with a non-literal server or tool (${m[1].trim()}, ${m[2].trim()})`);
    else pairs.push({ server, tool, where: at(m.index).where });
  }
}

// Manual verification: a "capability-check: manual <id>" directive is only a pointer. It stays UNRESOLVED
// until release/manual-capability-evidence.json records who verified it, how, when and what it uses.
const evidenceFile = opts.evidence ?? join(appDir, 'release/manual-capability-evidence.json');
const evidence = {};
if (existsSync(evidenceFile)) {
  const { value } = readJson(evidenceFile, 'manual evidence');
  if (value !== undefined) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) add('FAIL', 'manual evidence: must be a JSON object keyed by evidence id');
    else {
      for (const [id, e] of Object.entries(value)) {
        const text = (k) => typeof e?.[k] === 'string' && e[k].trim() !== '';
        const usesOk = Array.isArray(e?.uses) && e.uses.length > 0 && e.uses.every((u) => typeof u === 'string' && (/^[A-Za-z0-9_-]+$/.test(u) || /^mcp:[^/]+\/.+$/.test(u)));
        if (!['by', 'method', 'evidence'].every(text) || !/^\d{4}-\d{2}-\d{2}$/.test(e.verified ?? '') || !usesOk || (e.contract !== undefined && typeof e.contract !== 'string')) add('FAIL', `manual evidence "${id}": needs by, method, evidence, verified (YYYY-MM-DD), uses (non-empty array of "<capability>" or "mcp:<server>/<tool>") and an optional contract`);
        else evidence[id] = e;
      }
    }
  }
}
const referenced = new Set();
let manual = 0;
for (const u of pending) {
  if (!u.directive) add('UNRESOLVED', `${u.where}: ${u.why}`);
  else if (!u.id) add('UNRESOLVED', `${u.where}: ${u.why} (the manual directive needs an evidence id)`);
  else if (!evidence[u.id]) add('UNRESOLVED', `${u.where}: ${u.why} (no recorded evidence for "${u.id}")`);
  else { referenced.add(u.id); manual += 1; add('MANUAL', `${u.where}: ${u.why} (evidence "${u.id}", ${evidence[u.id].verified}, ${evidence[u.id].by})`); }
}
for (const id of Object.keys(evidence)) {
  if (!referenced.has(id)) { add('WARN', `manual evidence "${id}" is not referenced by any capability-check directive`); continue; }
  for (const u of evidence[id].uses) {
    const where = `manual evidence "${id}"`;
    const m = /^mcp:([^/]+)\/(.+)$/.exec(u);
    if (m) { if (!used.has('mcp')) used.set('mcp', where); pairs.push({ server: m[1], tool: m[2], where }); } else if (!used.has(u)) used.set(u, where);
  }
}

const manifestFile = opts.manifest ?? join(appDir, 'release/capabilities.json');
let manifest = null;
let hash = null;
if (existsSync(manifestFile)) {
  const { value } = readJson(manifestFile, 'manifest');
  if (value !== undefined) manifest = normalize(value, 'manifest');
} else if (used.size === 0) add('INFO', 'no manifest and no capability used: nothing to declare');
else add('FAIL', `no manifest at ${relative(appDir, manifestFile) || manifestFile}, but the code uses: ${[...used].map(([n, w]) => `${n} (${w})`).join(', ')}`);

if (manifest) {
  hash = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
  for (const [name, where] of used) if (!(name in manifest)) add('FAIL', `capability "${name}" is used (${where}) but not declared`);
  for (const name of Object.keys(manifest)) if (!used.has(name)) add('WARN', `capability "${name}" is declared but never used in the code`);
  const declared = new Map((manifest.mcp?.servers ?? []).map((s) => [s.server, new Set(s.tools)]));
  for (const { server, tool, where } of pairs) {
    if (!declared.has(server)) add('FAIL', `connector "${server}" is used (${where}) but not declared`);
    else if (!declared.get(server).has(tool)) add('FAIL', `tool "${tool}" on "${server}" is used (${where}) but not declared`);
  }
  for (const [server, tools] of declared) for (const tool of tools) if (!strings.has(tool)) add('WARN', `tool "${tool}" on "${server}" is declared but never referenced in the code`);
}

let live;
if (opts.live) {
  const { value } = readJson(opts.live, 'live declaration');
  if (value !== undefined) {
    if (!value || typeof value !== 'object' || value.capabilities === undefined) add('FAIL', 'live declaration: no "capabilities" object (is this the read_declaration output?)');
    else {
      live = value;
      const liveNorm = normalize(value.capabilities, 'live declaration');
      if (liveNorm && manifest) {
        const [a, b] = [tokens(manifest), tokens(liveNorm)];
        for (const t of a) if (!b.has(t)) add('FAIL', `in the manifest but not deployed: ${t}`);
        for (const t of b) if (!a.has(t)) add('FAIL', `deployed but not in the manifest: ${t}`);
      } else if (liveNorm && !manifest) add('FAIL', 'cannot compare the deployed declaration: the manifest is missing or invalid');
    }
  }
}

const recordFile = opts.record ?? join(appDir, '.artifact/deployment.json');
const record = existsSync(recordFile) ? readJson(recordFile, 'deployment record').value : undefined;
const [current, validated, deployed] = [opts['current-contract'], record?.validatedContract, live?.contract];
const revalidate = (m) => add('REVALIDATE', `runtime contract changed: ${m}. Re-probe each used capability and re-run the gate`);
const noContractYet = deployed === '0.0.0'; // a new artifact has no contract until its first declare, which stamps the current one
if (noContractYet) add('INFO', 'the artifact has no runtime contract yet; declaring capabilities stamps the current one');
if (current && deployed && !noContractYet && deployed !== current) revalidate(`deployed on ${deployed}, current is ${current}`);
if (current && validated && validated !== current) revalidate(`last validated on ${validated}, current is ${current}`);
if (deployed && !noContractYet && validated && validated !== deployed) revalidate(`deployed on ${deployed}, last validated on ${validated}`);
for (const [id, e] of Object.entries(evidence)) if (referenced.has(id) && e.contract && current && e.contract !== current) revalidate(`manual evidence "${id}" was recorded on ${e.contract}, current is ${current}`);
if (live && !current) add('INFO', 'contract not compared: pass --current-contract <version from describe_capabilities>');
if (record?.declarationHash && hash && record.declarationHash !== hash) add('INFO', 'the manifest differs from the declaration hash in the deployment record');

console.log(`check-capabilities ${VERSION}: heuristic scan, not proof that every capability use was found`);
for (const f of findings) console.log(`${f.level.padEnd(10)} ${f.msg}`);
console.log(`used: ${[...used.keys()].sort().join(', ') || 'none'}`);
if (hash) console.log(`manifest-hash: ${hash}`);
const has = (...l) => findings.some((f) => l.includes(f.level));
const result = has('FAIL') ? 'FAIL' : has('UNRESOLVED', 'REVALIDATE') ? 'MANUAL VERIFICATION REQUIRED' : 'PASS';
if (manual) console.log(`manual: ${manual} reference(s) rest on recorded evidence that this script cannot verify; review it at the release checkpoint`);
console.log(`RESULT: ${result}${result === 'PASS' ? ' (heuristic scan; see references/capabilities.md for what it cannot detect)' : ''}`);
process.exit(has('FAIL') ? 1 : has('UNRESOLVED', 'REVALIDATE') ? 3 : 0);
