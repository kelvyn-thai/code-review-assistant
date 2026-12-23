import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HUMANIZE = ['humanizer', 'caveman'];
export const SKILL_NAME = /^[a-z0-9][a-z0-9-]*$/;

function frontmatter(file) {
  const m = readFileSync(file, 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const field = (k) => (m?.[1].match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1]?.trim().replace(/^["']|["']$/g, '') || '';
  return { name: field('name'), description: field('description') };
}

// Skills are copied into each run, so any folder the user keeps skills in can supply them. The first folder wins on a name clash.
function skillRoots() {
  const home = process.env.HOME || homedir();
  return [path.join(process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'skills'), path.join(home, '.agents', 'skills'), path.join(home, '.codex', 'skills'), fileURLToPath(new URL('../skills', import.meta.url))];
}

function* scan() {
  const seen = new Set();
  for (const root of skillRoots()) {
    if (!existsSync(root)) continue;
    for (const dir of readdirSync(root)) {
      if (!/^(review-codes-|humanizer$|caveman$)/.test(dir)) continue;
      const file = path.join(root, dir, 'SKILL.md');
      if (!existsSync(file)) continue;
      const { name, description } = frontmatter(file);
      const skill = name || dir;
      if (seen.has(skill)) continue;
      seen.add(skill);
      yield { skill, description, dir: path.join(root, dir) };
    }
  }
}

export function discoverSkills() {
  const review = [];
  const humanize = new Set();
  for (const { skill, description } of scan()) {
    if (HUMANIZE.includes(skill)) humanize.add(skill);
    else if (skill.startsWith('review-codes-')) review.push({ name: skill, description: description.slice(0, 200) });
  }
  return {
    review: review.sort((a, b) => a.name.localeCompare(b.name)),
    humanize: HUMANIZE.filter((n) => humanize.has(n)).map((name) => ({ name })),
    missing: HUMANIZE.filter((n) => !humanize.has(n)),
  };
}

export function locateSkill(name) {
  if (typeof name !== 'string' || !SKILL_NAME.test(name)) return null;
  for (const s of scan()) if (s.skill === name) return s.dir;
  return null;
}

const PACK_DEPTH = 3;
const PACK_BYTES = 200 * 1024;
// Markdown link targets and bare paths that contain a slash and end in .md or .txt. URLs are not files.
const REFERENCE = /(?<![\w:/.~-])((?:~|\.{1,2})?\/?[\w@.-]+(?:\/[\w@.-]+)+\.(?:md|txt))(?![\w/])/g;
const real = (p) => {
  try { return realpathSync(p); } catch { return null; }
};

// A skill's SKILL.md may only point at its rules, in its own folder or in another skill folder. The run sandbox cannot read
// outside its own folder, so the bridge reads those files and puts their text in the prompt.
export function loadSkillPack(name) {
  const dir = locateSkill(name);
  const entry = dir && real(path.join(dir, 'SKILL.md'));
  if (!entry) return null;
  // The skill's own folder counts too: it may be a symlink to a folder outside the skill roots.
  const roots = [...skillRoots(), dir].map(real).filter(Boolean);
  const home = process.env.HOME || homedir();
  const files = [];
  const missing = [];
  const seen = new Set([entry]);
  let bytes = 0;
  const visit = (file, depth) => {
    const text = readFileSync(file, 'utf8');
    if (file !== entry) files.push({ path: file, text });
    if (depth >= PACK_DEPTH) return;
    // [label](target): only the target is a path.
    const body = text.replace(/\[[^\]]*\]\(([^)\s]+)[^)]*\)/g, ' $1 ').replace(/\w+:\/\/\S+/g, ' ');
    for (const [, ref] of body.matchAll(REFERENCE)) {
      const abs = path.resolve(path.dirname(file), ref.startsWith('~/') ? path.join(home, ref.slice(2)) : ref);
      const target = real(abs);
      if (target && seen.has(target)) continue;
      const inside = target && roots.some((r) => target.startsWith(r + path.sep));
      const size = inside && statSync(target).isFile() ? statSync(target).size : -1;
      if (size < 0 || bytes + size > PACK_BYTES) {
        // Prose often names files of the project under review. Only a path that clearly points into the skill counts as missing.
        const explicit = /^(~|\.{0,2})\//.test(ref) || existsSync(path.join(path.dirname(file), ref.split('/')[0]));
        const shown = path.isAbsolute(ref) || ref.startsWith('~') ? path.join(path.basename(path.dirname(ref)), path.basename(ref)) : ref;
        if (explicit && !missing.includes(shown)) missing.push(shown);
        continue;
      }
      seen.add(target);
      bytes += size;
      visit(target, depth + 1);
    }
  };
  visit(entry, 0);
  return { files, missing };
}
