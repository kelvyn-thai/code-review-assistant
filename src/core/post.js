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

export function commentBody(finding, text = finding.comment) {
  const where = finding.inline === false ? ` \`${finding.file}:${finding.line}\`` : '';
  return `**${finding.severity}**${where}\n\n${String(text).trim()}\n\n${fingerprintMarker(fingerprint(finding))}`;
}
