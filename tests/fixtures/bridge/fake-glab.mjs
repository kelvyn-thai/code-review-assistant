import fs from 'node:fs';
import path from 'node:path';

const dir = globalThis.FAKE_DIR;
const argv = process.argv.slice(2);
const read = (name, fallback) => {
  try { return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch { return fallback; }
};
const log = (extra = {}) => fs.appendFileSync(path.join(dir, 'glab.log'), `${JSON.stringify({ argv, env: process.env, ...extra })}\n`);

if (argv[0] === 'auth') {
  log();
  const auth = read('auth.json', { code: 0, text: 'gitlab.example.com\n  Logged in to gitlab.example.com as tester' });
  process.stderr.write(auth.text);
  process.exit(auth.code);
}

let method = 'GET';
let input = null;
let apiPath = '';
for (let i = 1; i < argv.length; i++) {
  if (argv[i] === '--method') method = argv[++i];
  else if (argv[i] === '--input') input = fs.readFileSync(argv[++i], 'utf8');
  else if (argv[i] === '--hostname' || argv[i] === '--header') i++;
  else if (!argv[i].startsWith('--')) apiPath = argv[i];
}
log({ method, body: input });

const route = read('routes.json', []).find((r) => (r.method || 'GET') === method && new RegExp(r.path).test(apiPath) && (!r.body || new RegExp(r.body).test(input || '')));
if (!route || route.fail) {
  process.stderr.write(route?.err || 'glab: 404 Not Found (HTTP 404)');
  process.exit(1);
}
process.stdout.write(typeof route.out === 'string' ? route.out : JSON.stringify(route.out));
