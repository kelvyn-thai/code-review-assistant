import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const HUMANIZE = ['humanizer', 'caveman'];

function frontmatter(file) {
  const m = readFileSync(file, 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const field = (k) => (m?.[1].match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1]?.trim().replace(/^["']|["']$/g, '') || '';
  return { name: field('name'), description: field('description') };
}

export function discoverSkills() {
  const home = process.env.HOME || homedir();
  const review = new Map();
  const humanize = new Set();
  // Only the Claude config folder counts: a headless run with the user source cannot load skills that live elsewhere (e.g. ~/.agents) unless they are linked in.
  for (const root of [path.join(process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'skills')]) {
    if (!existsSync(root)) continue;
    for (const dir of readdirSync(root)) {
      if (!/^(review-codes-|humanizer$|caveman$)/.test(dir)) continue;
      const file = path.join(root, dir, 'SKILL.md');
      if (!existsSync(file)) continue;
      const { name, description } = frontmatter(file);
      const skill = name || dir;
      if (HUMANIZE.includes(skill)) humanize.add(skill);
      else if (skill.startsWith('review-codes-') && !review.has(skill)) review.set(skill, { name: skill, description: description.slice(0, 200) });
    }
  }
  return {
    review: [...review.values()].sort((a, b) => a.name.localeCompare(b.name)),
    humanize: HUMANIZE.filter((n) => humanize.has(n)).map((name) => ({ name })),
    missing: HUMANIZE.filter((n) => !humanize.has(n)),
  };
}
