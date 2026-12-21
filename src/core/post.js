import { fingerprint, fingerprintMarker } from './findings.js';

export function buildPosition(diffRefs, finding) {
  return {
    position_type: 'text',
    base_sha: diffRefs.base_sha,
    start_sha: diffRefs.start_sha,
    head_sha: diffRefs.head_sha,
    old_path: finding.oldPath ?? finding.file,
    new_path: finding.file,
    new_line: finding.line,
  };
}

const LINE_BREAK = /\r\n|[\n\r\u2028\u2029\v\f\u0085]/;
const QUICK_ACTION_LINE = /^([\s\p{Z}\p{Cf}\p{Cc}\p{Mn}]*)\//u;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const CODE_SPAN = /(```[\s\S]*?```|(?<!\\)`[^`\n]*`)/;

// GitLab does not run quick actions inside a closed fenced block; an unclosed fence is not trusted to protect anything.
function closedFenceLines(lines) {
  const inside = new Set();
  let open = null;
  lines.forEach((line, i) => {
    const m = FENCE.exec(line);
    if (open === null) {
      if (m) open = { at: i, mark: m[1][0], len: m[1].length };
    } else if (m && m[1][0] === open.mark && m[1].length >= open.len && line.trim() === m[1]) {
      for (let k = open.at; k <= i; k++) inside.add(k);
      open = null;
    }
  });
  return inside;
}

// GitLab runs any note line starting with "/" as a quick action as the posting user,
// and notifies anyone named with "@". Entities render as the same characters.
export function neutralizeQuickActions(text) {
  const lines = String(text).split(LINE_BREAK);
  const fenced = closedFenceLines(lines);
  return lines
    .map((line, i) => (fenced.has(i) ? line : line.replace(QUICK_ACTION_LINE, '$1&#47;')))
    .join('\n')
    .split(CODE_SPAN)
    .map((part, i) => (i % 2 ? part : part.replaceAll('@', '&#64;')))
    .join('');
}

export function commentBody(finding, text = finding.comment, sig) {
  const where = finding.inline === false ? ` \`${finding.file}:${finding.line}\`` : '';
  return neutralizeQuickActions(`**${finding.severity}**${where}\n\n${String(text).trim()}\n\n${fingerprintMarker(fingerprint(finding), sig)}`);
}
