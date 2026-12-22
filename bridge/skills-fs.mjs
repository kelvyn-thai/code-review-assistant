import { existsSync, readdirSync, readFileSync } from 'node:fs';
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
