import fs from 'node:fs';
import path from 'node:path';

const dir = globalThis.FAKE_DIR;
const argv = process.argv.slice(2);
if (argv[0] === '--version') {
  process.stdout.write('fake-claude 1.0\n');
  process.exit(0);
}

if (argv[0] === 'auth') {
  fs.appendFileSync(path.join(dir, 'claude.log'), `${JSON.stringify({ argv, env: process.env, cwd: process.cwd(), prompt: '', files: [] })}\n`);
  let auth = { loggedIn: true, authMethod: 'claude.ai', orgName: 'Synthetic Org', email: 'person@example.com', orgId: 'org-synthetic-1', configDirectory: '/synthetic/home/.claude', storedLoginOrganizationUuid: 'uuid-synthetic-1' };
  try { auth = JSON.parse(fs.readFileSync(path.join(dir, 'claude-auth.json'), 'utf8')); } catch {}
  process.stdout.write(`${JSON.stringify(auth, null, 2)}\n`);
  process.exit(0);
}

const walk = (d, base = d) => !fs.existsSync(d) ? [] : fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name), base) : [path.relative(base, path.join(d, e.name))]));
let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;
fs.appendFileSync(path.join(dir, 'claude.log'), `${JSON.stringify({ argv, env: process.env, cwd: process.cwd(), prompt, files: walk(process.cwd()), repoFiles: walk(path.join(path.dirname(process.cwd()), 'repo')) })}\n`);

const script = JSON.parse(fs.readFileSync(path.join(dir, 'claude.json'), 'utf8')).find((r) => prompt.includes(r.when));
if (!script) {
  process.stderr.write('no scripted response');
  process.exit(1);
}
if (script.delayMs) await new Promise((r) => setTimeout(r, script.delayMs));

let structured = script.structured;
if (script.humanize) {
  const found = JSON.parse(prompt.match(/<(untrusted-[0-9a-f]+) kind="findings">\n([\s\S]*?)\n<\/\1>/)[2]);
  const text = (c) => {
    const plain = `${c.issue}\n\n${c.recommendation}`;
    return script.humanize === 'quickaction' ? `${plain}\n/approve` : script.humanize === 'strip' ? plain.replaceAll('`', '') : script.humanize === 'invent' ? `${plain} Also check \`madeUp\`.` : `Note: ${plain}`;
  };
  structured = { comments: script.humanize === 'merge'
    ? [{ ids: found.map((c) => c.id), severity: found.at(-1).severity, text: `Note: ${found[0].issue}` }]
    : found.map((c) => ({ ids: [c.id], severity: c.severity, text: text(c) })) };
}
const emit = (e) => process.stdout.write(`${JSON.stringify(e)}\n`);
emit({ type: 'system', subtype: 'init', model: 'fake' });
for (const skill of script.skills || []) emit({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill } }] } });
emit({ type: 'result', subtype: script.subtype || 'success', is_error: Boolean(script.isError), total_cost_usd: 0.01, structured_output: structured, ...script.result });
process.exit(script.exit || 0);
