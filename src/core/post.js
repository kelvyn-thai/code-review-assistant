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
const QUICK_ACTION_LINE = /^([\s\u200b-\u200f\u2060\ufeff]*)\//;
const CODE_SPAN = /(```[\s\S]*?```|(?<!\\)`[^`\n]*`)/;

// GitLab runs any note line starting with "/" as a quick action as the posting user,
// and notifies anyone named with "@". Entities render as the same characters.
export function neutralizeQuickActions(text) {
  return String(text)
    .split(LINE_BREAK)
    .map((line) => line.replace(QUICK_ACTION_LINE, '$1&#47;'))
    .join('\n')
    .split(CODE_SPAN)
    .map((part, i) => (i % 2 ? part : part.replaceAll('@', '&#64;')))
    .join('');
}

export function commentBody(finding, text = finding.comment) {
  const where = finding.inline === false ? ` \`${finding.file}:${finding.line}\`` : '';
  return neutralizeQuickActions(`**${finding.severity}**${where}\n\n${String(text).trim()}\n\n${fingerprintMarker(fingerprint(finding))}`);
}
