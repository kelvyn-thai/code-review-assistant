import { AMBIGUOUS, findEvidenceLine, isAddedLine } from './diff.js';

export const SEVERITIES = ['Critical', 'Major', 'Minor', 'Suggestion'];

const MARKER = /<!-- cra:fp=([0-9a-f]+)(?::([0-9a-f]+))? -->/g;
const NEAR_LINES = 3;
const MIN_KEY_SENTENCE = 20;
const OVERLAP_THRESHOLD = 0.7;
const MIN_EVIDENCE_CHARS = 8;

const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const words = (s) => new Set(String(s).toLowerCase().match(/[a-z0-9_]{3,}/g) ?? []);

function murmur32(text, seed, mul1, mul2) {
  let h = seed;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), mul1);
    h ^= h >>> 15;
  }
  h = Math.imul(h ^ (h >>> 16), mul2);
  h = Math.imul(h ^ (h >>> 13), mul1);
  return ((h ^ (h >>> 16)) >>> 0).toString(16).padStart(8, '0');
}

const hash = (text) => murmur32(text, 0x9747b28c, 0xcc9e2d51, 0x85ebca6b) + murmur32(text, 0x1b873593, 0x1b873593 | 1, 0xc2b2ae35);

export function fingerprint(finding) {
  return hash(`${squash(finding.file)}\n${squash(finding.issue).toLowerCase()}\n${squash(finding.evidence)}`);
}

// The signature is an HMAC made by the bridge, so notes written by other people cannot claim a finding was already posted.
export const fingerprintMarker = (fp, sig) => `<!-- cra:fp=${fp}${sig ? `:${sig}` : ''} -->`;

export function extractMarkers(body) {
  return [...String(body ?? '').matchAll(MARKER)].map((m) => ({ fp: m[1], sig: m[2] ?? '' }));
}

export const verifiedFingerprints = (body, verifyMarker) => extractMarkers(body).filter((m) => m.sig && verifyMarker(m.fp, m.sig)).map((m) => m.fp);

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
  if (!recommendation) return reject('Missing recommendation');
  if (!evidence) return reject('Missing evidence');
  if (evidence.replace(/\s/g, '').length < MIN_EVIDENCE_CHARS) return reject('Evidence too short');
  const content = readFile(file);
  if (typeof content !== 'string') return reject(`File not available: ${file}`);
  const near = Number.isInteger(raw.line) ? raw.line : Number.NaN;
  const line = findEvidenceLine(content, evidence, (n) => isAddedLine(files, file, n), near);
  if (line === AMBIGUOUS) return reject('ambiguous evidence');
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
    ...(squash(raw.rule) ? { rule: squash(raw.rule).slice(0, 200) } : {}),
    comment: String(raw.comment ?? '').trim() || `${issue}\n\n${recommendation}`,
    inline: true,
    duplicate: false,
    included: true,
  };
  return { ok: true, finding: { id: fingerprint(finding), ...finding }, reason: '' };
}

function noteParts(note) {
  if (typeof note === 'string') return { body: note, file: null, line: null, positioned: false, author: '' };
  const pos = note.position ?? {};
  const file = pos.new_path ?? pos.old_path ?? note.file ?? null;
  return { body: String(note.body ?? ''), file, line: Number.isInteger(pos.new_line) ? pos.new_line : null, positioned: Boolean(file), author: String(note.author?.username ?? '') };
}

// 'duplicate': a validly signed marker, or a lookalike written by the signed-in GitLab user (trustedAuthor).
// 'possible': a lookalike from anyone else. Other people can quote evidence to make a real finding vanish, so it is only flagged.
export function duplicateStatus(finding, existingNotes, { verifyMarker, trustedAuthor = '' } = {}) {
  const fp = fingerprint(finding);
  const issueWords = words(finding.issue);
  const evidence = squash(finding.evidence).toLowerCase();
  const keySentence = squash(String(finding.issue ?? '').split(/(?<=[.!?])\s/)[0]).toLowerCase();
  let possible = false;
  for (const note of existingNotes) {
    const { body, file, line, positioned, author } = noteParts(note);
    if (verifyMarker && verifiedFingerprints(body, verifyMarker).includes(fp)) return 'duplicate';
    const flat = squash(body).toLowerCase();
    const quotesEvidence = evidence.length >= MIN_EVIDENCE_CHARS && flat.includes(evidence);
    const quotesKeySentence = keySentence.length >= MIN_KEY_SENTENCE && flat.includes(keySentence);
    let similar;
    if (!positioned) similar = quotesEvidence || quotesKeySentence;
    else if (file !== finding.file) similar = false;
    else if (quotesEvidence) similar = true;
    else if (line == null || Math.abs(line - finding.line) > NEAR_LINES || !issueWords.size) similar = false;
    else {
      const bodyWords = words(body);
      similar = [...issueWords].filter((w) => bodyWords.has(w)).length / issueWords.size >= OVERLAP_THRESHOLD;
    }
    if (!similar) continue;
    if (trustedAuthor && author === trustedAuthor) return 'duplicate';
    possible = true;
  }
  return possible ? 'possible' : 'none';
}
