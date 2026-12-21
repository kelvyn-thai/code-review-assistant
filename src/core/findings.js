import { findEvidenceLine, isAddedLine } from './diff.js';

export const SEVERITIES = ['Critical', 'Major', 'Minor', 'Suggestion'];

const MARKER = /<!-- cra:fp=([0-9a-f]+) -->/g;
const OVERLAP_THRESHOLD = 0.7;

const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const words = (s) => new Set(String(s).toLowerCase().match(/[a-z0-9_]{3,}/g) ?? []);

function hash(text) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return ((h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0'));
}

export function fingerprint(finding) {
  return hash(`${squash(finding.file)}\n${squash(finding.issue).toLowerCase()}`);
}

export const fingerprintMarker = (fp) => `<!-- cra:fp=${fp} -->`;

export function extractMarkers(body) {
  return [...String(body ?? '').matchAll(MARKER)].map((m) => m[1]);
}

const reject = (reason) => ({ ok: false, finding: null, reason });

export function validateFinding(raw, { files, readFile }) {
  if (!raw || typeof raw !== 'object') return reject('Finding is not an object');
  const severity = SEVERITIES.find((s) => s.toLowerCase() === squash(raw.severity).toLowerCase());
  if (!severity) return reject(`Unknown severity: ${raw.severity}`);
  const file = squash(raw.file);
  const issue = squash(raw.issue);
  const recommendation = squash(raw.recommendation);
  const evidence = String(raw.evidence ?? '').trim();
  if (!file) return reject('Missing file');
  if (!issue) return reject('Missing issue text');
  if (!evidence) return reject('Missing evidence');
  const content = readFile(file);
  if (typeof content !== 'string') return reject(`File not available: ${file}`);
  const line = findEvidenceLine(content, evidence, (n) => isAddedLine(files, file, n));
  if (line === -1) {
    return reject(findEvidenceLine(content, evidence) === -1 ? 'Evidence not found in file' : 'Evidence is not on an added line of the diff');
  }
  const finding = {
    severity,
    file,
    line,
    issue,
    recommendation,
    evidence,
    skill: squash(raw.skill),
    comment: String(raw.comment ?? '').trim() || [issue, recommendation].filter(Boolean).join('\n\n'),
    inline: true,
    duplicate: false,
    included: true,
  };
  return { ok: true, finding: { id: fingerprint(finding), ...finding }, reason: '' };
}

function noteParts(note) {
  if (typeof note === 'string') return { body: note, file: null };
  const pos = note.position ?? {};
  return { body: String(note.body ?? ''), file: pos.new_path ?? pos.old_path ?? note.file ?? null };
}

export function isDuplicate(finding, existingNotes) {
  const fp = fingerprint(finding);
  const issueWords = words(finding.issue);
  return existingNotes.some((note) => {
    const { body, file } = noteParts(note);
    if (extractMarkers(body).includes(fp)) return true;
    const sameFile = file ? file === finding.file : body.includes(finding.file);
    if (!sameFile || !issueWords.size) return false;
    const bodyWords = words(body);
    const shared = [...issueWords].filter((w) => bodyWords.has(w)).length;
    return shared / issueWords.size >= OVERLAP_THRESHOLD;
  });
}
