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
const INLINE_CODE = /(```[^\n]*?```|(?<!\\)`[^`\n]*`)/;
const LIST_ITEM = /^ {0,3}([-*+]|\d+[.)])\s/;
const INDENTED = /^( {4,}|\t)\S/;

// Mentions inside code never notify anyone, so only code that is certainly code is left alone: closed top-level fences
// and indented blocks outside lists. A wrong guess only costs a literal "&#64;", never a notification.
function codeLines(lines) {
  const code = new Set();
  let open = null;
  let inList = false;
  let prevBlank = true;
  lines.forEach((line, i) => {
    const m = FENCE.exec(line);
    if (open !== null) {
      if (m && m[1][0] === open.mark && m[1].length >= open.len && line.trim() === m[1]) {
        for (let k = open.at; k <= i; k++) code.add(k);
        open = null;
      }
      return;
    }
    if (m) {
      open = { at: i, mark: m[1][0], len: m[1].length };
      return;
    }
    if (INDENTED.test(line) && !inList && (prevBlank || code.has(i - 1))) code.add(i);
    if (!line.trim()) {
      prevBlank = true;
      return;
    }
    prevBlank = false;
    if (!/^\s/.test(line)) inList = false;
    if (LIST_ITEM.test(line)) inList = true;
  });
  return code;
}

// GitLab runs any note line starting with "/" as a quick action as the posting user, wherever the line sits, so every
// such line is neutralized, fenced code included (shown as "&#47;"). "@" mentions are escaped outside code only.
export function neutralizeQuickActions(text) {
  const lines = String(text).split(LINE_BREAK);
  const code = codeLines(lines);
  return lines
    .map((line, i) => {
      const safe = line.replace(QUICK_ACTION_LINE, '$1&#47;');
      return code.has(i) ? safe : safe.split(INLINE_CODE).map((part, k) => (k % 2 ? part : part.replaceAll('@', '&#64;'))).join('');
    })
    .join('\n');
}

export function commentBody(finding, text = finding.comment, sig) {
  const where = finding.inline === false ? ` \`${finding.file}:${finding.line}\`` : '';
  return neutralizeQuickActions(`**${finding.severity}**${where}\n\n${String(text).trim()}\n\n${fingerprintMarker(fingerprint(finding), sig)}`);
}
