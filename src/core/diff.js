const HUNK_HEADER = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

const stripPrefix = (p) => p.replace(/^"?[ab]\//, '').replace(/"$/, '');
const headerPath = (line, marker) => {
  const p = line.slice(marker.length).split('\t')[0].trim();
  return p === '/dev/null' ? null : stripPrefix(p);
};

function startFile() {
  return { path: null, oldPath: null, status: 'modified', added: 0, deleted: 0, addedLines: [], renamed: false };
}

function finishFile(file) {
  const path = file.path ?? file.oldPath;
  if (!path) return null;
  const status = file.renamed ? 'renamed' : file.status;
  return { path, oldPath: status === 'added' ? null : (file.oldPath ?? path), status, added: file.added, deleted: file.deleted, addedLines: file.addedLines };
}

export function parseUnifiedDiff(text) {
  const files = [];
  let file = null;
  let oldLeft = 0;
  let newLeft = 0;
  let newLine = 0;

  const close = () => {
    const done = file && finishFile(file);
    if (done) files.push(done);
    file = null;
  };

  for (const line of String(text ?? '').split('\n')) {
    if (oldLeft > 0 || newLeft > 0) {
      const mark = line[0];
      if (mark === '+') {
        file.added++;
        file.addedLines.push(newLine++);
        newLeft--;
        continue;
      }
      if (mark === '-') {
        file.deleted++;
        oldLeft--;
        continue;
      }
      if (mark === ' ' || line === '') {
        oldLeft--;
        newLeft--;
        newLine++;
        continue;
      }
      if (mark === '\\') continue;
    }
    if (line.startsWith('\\')) continue;
    if (line.startsWith('diff --git ')) {
      close();
      file = startFile();
      const paths = /^diff --git (.+) (.+)$/.exec(line);
      if (paths) {
        file.oldPath = stripPrefix(paths[1]);
        file.path = stripPrefix(paths[2]);
      }
    } else if (line.startsWith('--- ') && (!file || file.sawHunk)) {
      close();
      file = startFile();
      file.oldPath = headerPath(line, '--- ');
    } else if (file && line.startsWith('--- ')) {
      file.oldPath = headerPath(line, '--- ') ?? file.oldPath;
      if (line.endsWith('/dev/null')) file.status = 'added';
    } else if (file && line.startsWith('+++ ')) {
      const p = headerPath(line, '+++ ');
      if (p) file.path = p;
      else file.status = 'deleted';
      if (file.oldPath === null) file.status = 'added';
    } else if (file && line.startsWith('new file mode')) file.status = 'added';
    else if (file && line.startsWith('deleted file mode')) file.status = 'deleted';
    else if (file && line.startsWith('rename from ')) {
      file.renamed = true;
      file.oldPath = line.slice('rename from '.length);
    } else if (file && line.startsWith('rename to ')) file.path = line.slice('rename to '.length);
    else {
      const hunk = HUNK_HEADER.exec(line);
      if (hunk && file) {
        file.sawHunk = true;
        oldLeft = Number(hunk[1] ?? 1);
        newLine = Number(hunk[2]);
        newLeft = Number(hunk[3] ?? 1);
      }
    }
  }
  close();
  return files;
}

export function isAddedLine(files, path, line) {
  return files.some((f) => f.path === path && f.addedLines.includes(line));
}

const normalize = (s) => s.replace(/\s+/g, ' ').trim();

export const AMBIGUOUS = -2;

const WORD_CHAR = /[A-Za-z0-9_$]/;
const COMMENT_ONLY = /^(\/\/|\/\*|\*(\s|\/|$)|<!--)/;

// Evidence must not begin or end inside a longer identifier, so "return user" does not match "return userWithoutAuth".
function containsAtBoundary(line, wanted) {
  for (let at = line.indexOf(wanted); at !== -1; at = line.indexOf(wanted, at + 1)) {
    const before = line[at - 1];
    const after = line[at + wanted.length];
    if (WORD_CHAR.test(wanted[0]) && before && WORD_CHAR.test(before)) continue;
    if (WORD_CHAR.test(wanted.at(-1)) && after && WORD_CHAR.test(after)) continue;
    return true;
  }
  return false;
}

export function findEvidenceLine(fileText, evidence, accept = () => true, nearLine = Number.NaN) {
  const wanted = String(evidence ?? '').split('\n').map(normalize).filter(Boolean);
  if (!wanted.length) return -1;
  const quotesComment = COMMENT_ONLY.test(wanted[0]);
  const lines = String(fileText ?? '')
    .split('\n')
    .map((text, i) => ({ text: normalize(text), number: i + 1 }))
    .filter((l) => l.text);
  const spans = [];
  for (let i = 0; i + wanted.length <= lines.length; i++) {
    const start = lines[i].number;
    const window = lines.slice(i, i + wanted.length);
    if (!wanted.every((w, k) => containsAtBoundary(window[k].text, w))) continue;
    if (!quotesComment && window.some((l) => COMMENT_ONLY.test(l.text))) continue;
    if (accept(start)) spans.push({ start, end: window.at(-1).number });
  }
  if (spans.length <= 1) return spans.length ? spans[0].start : -1;
  return spans.find((s) => nearLine >= s.start && nearLine <= s.end)?.start ?? AMBIGUOUS;
}
