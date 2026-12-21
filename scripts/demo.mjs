import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const port = Number(process.argv[2] ?? 4173);
execFileSync(process.execPath, [join(root, 'scripts/build.mjs')], { stdio: 'inherit' });

const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.md': 'text/plain' };
const roots = { '/demo/': join(root, 'demo') };
createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const mount = Object.keys(roots).find((p) => path.startsWith(p));
  if (path === '/README.md') return res.writeHead(200, { 'content-type': types['.md'] }).end(readFileSync(join(root, 'README.md')));
  const base = mount ? roots[mount] : dist;
  const file = normalize(join(base, mount ? path.slice(mount.length) : path === '/' ? 'index.html' : path));
  if (!file.startsWith(base) || !existsSync(file)) return res.writeHead(404).end('not found');
  let body = readFileSync(file);
  if (file.endsWith('index.html')) body = Buffer.from(String(body).replace('<script type="module" src="src/app/main.js">', '<script src="/demo/stub.js"></script><script type="module" src="src/app/main.js">'));
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(body);
}).listen(port, '127.0.0.1', () => console.log(`demo (synthetic data, no network) on http://127.0.0.1:${port}/`));
