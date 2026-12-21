import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// The output folder is fixed (<app>/dist) so the recursive delete below can never reach anything else.
const dist = join(root, 'dist');
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
let commit = 'local';
try {
  const git = (args) => execSync(`git ${args}`, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  commit = git('rev-parse --short HEAD') + (git('status --porcelain -- .') ? '-dirty' : '');
} catch {
  commit = 'local';
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, 'src'), { recursive: true });

const walk = (dir) => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
for (const f of walk(join(root, 'src'))) {
  if (!f.endsWith('.js')) continue;
  const to = join(dist, 'src', relative(join(root, 'src'), f));
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, readFileSync(f)); // reads through a symlink, so the released file is a real file
}

const hash = createHash('sha256');
for (const f of walk(join(root, 'src')).sort()) hash.update(relative(root, f)).update(readFileSync(f));
const html = readFileSync(join(root, 'src/app/index.template.html'), 'utf8')
  .replaceAll('{{VERSION}}', version)
  .replaceAll('{{BUILD}}', `${commit}.${hash.digest('hex').slice(0, 8)}`);
writeFileSync(join(dist, 'index.html'), html);
console.log(`built ${version}+${commit} -> ${dist}`);
