import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { entryHash } from '../installer/client-config.mjs';
import { REPO_ROOT, makePackage, sandbox } from './fixtures/installer/harness.mjs';

let pkg;
let pkg2;
const boxes = [];
before(async () => {
  pkg = await makePackage('1.0.0');
  pkg2 = await makePackage('1.1.0');
});
after(() => boxes.forEach((b) => b.cleanup()));
const box = (options) => {
  const b = sandbox(options);
  boxes.push(b);
  return b;
};
const walk = (d) => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])) : []);
const snapshot = (dir) => Object.fromEntries(walk(dir).map((f) => [f, lstatSync(f).isSymbolicLink() ? `-> ${readlinkSync(f)}` : readFileSync(f, 'utf8')]));
const FOREIGN_CONFIG = { mcpServers: { other: { command: 'x', args: ['y'] } }, globalShortcut: 'Ctrl+Space' };

const realBin = (file) => path.join(realpathSync(path.dirname(file)), path.basename(file));

test('fresh install copies the runtime, switches current, registers the bridge and records it', async () => {
  const sb = box();
  const r = await sb.run(pkg, ['install', '--yes']);
  assert.equal(r.code, 0, r.text);
  assert.equal(readlinkSync(sb.current()), path.join('versions', '1.0.0'));
  for (const f of ['bridge/server.mjs', 'src/core/config.js', 'installer/cra.mjs', 'manifest.json', 'version.json', 'LICENSE', 'package.json', 'index.html']) assert.equal(existsSync(sb.current(f)), true, f);
  const entry = sb.readClient().mcpServers['cra-bridge'];
  assert.deepEqual(entry, { command: process.execPath, args: [sb.current('bridge/server.mjs')], env: { CRA_CLAUDE_BIN: realBin(sb.env.claudeBin), CRA_GLAB_BIN: realBin(sb.env.glabBin), CRA_CONFIG_DIR: sb.configDir } });
  const record = sb.record();
  assert.equal(record.schemaVersion, 1);
  assert.equal(record.version, '1.0.0');
  assert.equal(record.entrySha256, entryHash(entry));
  assert.equal(record.installDir, sb.installDir);
  assert.equal(record.backup, null);
  assert.equal(statSync(path.join(sb.configDir, 'install.json')).mode & 0o777, 0o600);
  assert.equal(statSync(sb.configDir).mode & 0o777, 0o700);
  assert.match(r.out, /Restart Claude Desktop/);
  assert.match(r.out, /account your organization authorizes/);
});

test('the default config folder is not written into the entry', async () => {
  const sb = box();
  const defaultDir = path.join(sb.home, '.config', 'code-review-assistant');
  const r = await sb.run(pkg, ['install', '--yes'], { override: { 'config-dir': defaultDir } });
  assert.equal(r.code, 0, r.text);
  assert.equal(sb.readClient().mcpServers['cra-bridge'].env.CRA_CONFIG_DIR, undefined);
  assert.equal(existsSync(path.join(defaultDir, 'install.json')), true);
});

test('the artifact folder holds exactly the files to publish plus the setup guide', async () => {
  const sb = box();
  await sb.run(pkg, ['install', '--yes']);
  const files = walk(sb.current('artifact')).map((f) => path.relative(sb.current('artifact'), f)).sort();
  const expected = [...pkg.files.keys()].filter((n) => n === 'index.html' || n.startsWith('src/')).concat('ARTIFACT-SETUP.md').sort();
  assert.deepEqual(files, expected);
  assert.match(readFileSync(sb.current('artifact/ARTIFACT-SETUP.md'), 'utf8'), /PRIVATE Artifact/);
});

test('dry run prints the plan and changes nothing', async () => {
  const sb = box();
  sb.writeClient(FOREIGN_CONFIG);
  const before = snapshot(path.dirname(sb.clientConfig));
  const r = await sb.run(pkg, ['install', '--dry-run']);
  assert.equal(r.code, 0, r.text);
  assert.match(r.out, /Dry run: nothing was changed/);
  assert.match(r.out, /"cra-bridge"/);
  assert.match(r.out, /back up the current config first/);
  assert.deepEqual(snapshot(path.dirname(sb.clientConfig)), before);
  assert.equal(existsSync(sb.installDir), false);
  assert.equal(existsSync(path.join(sb.configDir, 'install.json')), false);
});

test('running install again with the same version changes nothing and says so', async () => {
  const sb = box();
  await sb.run(pkg, ['install', '--yes']);
  const before = { ...snapshot(path.dirname(sb.clientConfig)), ...snapshot(sb.installDir), ...snapshot(sb.configDir) };
  const r = await sb.run(pkg, ['install', '--yes']);
  assert.equal(r.code, 0, r.text);
  assert.match(r.out, /Already installed.*Nothing to change/);
  assert.deepEqual({ ...snapshot(path.dirname(sb.clientConfig)), ...snapshot(sb.installDir), ...snapshot(sb.configDir) }, before);
  assert.deepEqual(sb.backups(), []);
});

test('merging keeps foreign servers, other keys and the file formatting, and backs up the original', async () => {
  const sb = box();
  const original = `${JSON.stringify(FOREIGN_CONFIG, null, 2)}\n`;
  sb.writeClient(null, original);
  const r = await sb.run(pkg, ['install', '--yes']);
  assert.equal(r.code, 0, r.text);
  const merged = sb.readClient();
  assert.deepEqual(merged.mcpServers.other, FOREIGN_CONFIG.mcpServers.other);
  assert.equal(merged.globalShortcut, 'Ctrl+Space');
  assert.deepEqual(Object.keys(merged.mcpServers), ['other', 'cra-bridge']);
  assert.equal(readFileSync(sb.clientConfig, 'utf8'), `${JSON.stringify(merged, null, 2)}\n`);
  const [backup] = sb.backups();
  assert.equal(readFileSync(path.join(path.dirname(sb.clientConfig), backup), 'utf8'), original);
  assert.equal(sb.record().backup, path.join(path.dirname(sb.clientConfig), backup));
});

test('invalid JSON in the Desktop config is refused and nothing is written', async () => {
  const sb = box();
  sb.writeClient(null, '{"mcpServers": {"x": {"env": {"TOKEN": "keep-me"');
  const before = snapshot(path.dirname(sb.clientConfig));
  const r = await sb.run(pkg, ['install', '--yes']);
  assert.equal(r.code, 3);
  assert.match(r.err, /not valid JSON/);
  assert.doesNotMatch(r.text, /keep-me/);
  assert.deepEqual(snapshot(path.dirname(sb.clientConfig)), before);
  assert.equal(existsSync(sb.installDir), false);
});

test('a cra-bridge entry this installer did not write needs explicit confirmation', async () => {
  const sb = box();
  const token = ['gh', 'p_', '0123456789abcdefghij'].join('');
  const foreign = { command: 'node', args: ['/somewhere/else.mjs'], env: { SOME_TOKEN: token } };
  sb.writeClient({ mcpServers: { 'cra-bridge': foreign } });
  const before = snapshot(path.dirname(sb.clientConfig));

  const refused = await sb.run(pkg, ['install']);
  assert.equal(refused.code, 4);
  assert.match(refused.out, /REPLACE the existing/);
  assert.match(refused.out, /command "node", 1 argument\(s\), 1 environment variable\(s\); values are not shown/);
  assert.doesNotMatch(refused.text, new RegExp(`${token}|somewhere|else\\.mjs`));
  assert.deepEqual(snapshot(path.dirname(sb.clientConfig)), before);

  const declined = await sb.run(pkg, ['install'], { tty: true, answers: ['y', 'n'] });
  assert.equal(declined.code, 4);
  assert.equal(declined.asked.length, 2);
  assert.deepEqual(snapshot(path.dirname(sb.clientConfig)), before);

  const accepted = await sb.run(pkg, ['install'], { tty: true, answers: ['y', 'y'] });
  assert.equal(accepted.code, 0, accepted.text);
  assert.equal(sb.readClient().mcpServers['cra-bridge'].command, process.execPath);
  const [backup] = sb.backups();
  assert.match(readFileSync(path.join(path.dirname(sb.clientConfig), backup), 'utf8'), /else\.mjs/);
});

test('without a terminal and without --yes install refuses to change anything', async () => {
  const sb = box();
  const r = await sb.run(pkg, ['install']);
  assert.equal(r.code, 4);
  assert.match(r.err, /--yes/);
  assert.equal(existsSync(sb.installDir), false);
  assert.equal(existsSync(sb.clientConfig), false);
});

test('answering no at the prompt changes nothing', async () => {
  const sb = box();
  const r = await sb.run(pkg, ['install'], { tty: true, answers: ['n'] });
  assert.equal(r.code, 4);
  assert.equal(existsSync(sb.installDir), false);
});

test('prerequisite failures stop install before anything is written', async () => {
  const cases = [
    ['claude is missing', (sb) => rmSync(sb.env.claudeBin), {}, /Claude Code.*not found/],
    ['glab is missing', (sb) => rmSync(sb.env.glabBin), {}, /GitLab CLI.*not found/],
    ['node is too old', () => {}, { nodeVersion: '18.19.0' }, /too old/],
    ['the platform is unsupported', () => {}, { platform: 'win32' }, /not supported/],
  ];
  for (const [label, arrange, opt, pattern] of cases) {
    const sb = box();
    arrange(sb);
    const r = await sb.run(pkg, ['install', '--yes'], opt);
    assert.equal(r.code, 1, `${label}: ${r.text}`);
    assert.match(r.text, pattern, label);
    assert.equal(existsSync(sb.installDir), false, label);
    assert.equal(existsSync(sb.clientConfig), false, label);
  }
});

test('a missing prerequisite gets an install hint and nothing is run to install it', async () => {
  const sb = box();
  rmSync(sb.env.claudeBin);
  const r = await sb.run(pkg, ['install', '--yes']);
  assert.match(r.out, /fix: Install Claude Code following https:\/\/code\.claude\.com/);
  assert.doesNotMatch(r.text, /curl|sudo|brew install claude/);
});

test('signed-out claude and glab are warnings with a fix, not blockers', async () => {
  const sb = box();
  writeFileSync(path.join(sb.env.fake, 'claude-auth.json'), JSON.stringify({ loggedIn: false }));
  writeFileSync(path.join(sb.env.fake, 'auth.json'), JSON.stringify({ code: 1, text: 'You are not logged into any GitLab hosts.' }));
  const r = await sb.run(pkg, ['install', '--yes']);
  assert.equal(r.code, 0, r.text);
  assert.match(r.out, /\[WARN\] Claude sign-in: not signed in/);
  assert.match(r.out, /claude auth login/);
  assert.match(r.out, /\[WARN\] GitLab sign-in/);
  assert.match(r.out, /glab auth login/);
});

test('the account check shows only organization and method, with the reminder', async () => {
  const sb = box();
  const r = await sb.run(pkg, ['install', '--dry-run']);
  assert.match(r.out, /organization "Synthetic Org", sign-in method claude\.ai/);
  assert.match(r.out, /Use the account your organization authorizes/);
  assert.match(r.out, /hosts: gitlab\.example\.com/);
  assert.match(r.out, /7 review-codes-\* skills, humanizer found, caveman found/);
});

test('no credential, token or email reaches any output, record or config file', async () => {
  const sb = box();
  const token = ['gh', 'p_', 'ABCDEFGHIJKLMNOP123456'].join('');
  const slack = ['xox', 'b-1111-2222-abcdefgh'].join('');
  const email = 'real.person@example.com';
  writeFileSync(path.join(sb.env.fake, 'claude-auth.json'), JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', orgName: `${email}'s Organization`, email, accessToken: token, refresh: slack }));
  writeFileSync(path.join(sb.env.fake, 'auth.json'), JSON.stringify({ code: 0, text: `gitlab.example.com\n  Logged in to gitlab.example.com as tester\n  Token: ${token}\n  contact ${email}` }));
  const outputs = [];
  for (const argv of [['install', '--dry-run'], ['install', '--yes'], ['doctor'], ['status'], ['artifact-prompt'], ['update', '--rollback', '--dry-run']]) outputs.push((await sb.run(pkg, argv, { env: { ANTHROPIC_AUTH_TOKEN: token, GITLAB_TOKEN: token } })).text);
  const files = [...walk(sb.configDir), ...walk(sb.installDir), ...walk(path.dirname(sb.clientConfig))].filter((f) => !lstatSync(f).isSymbolicLink() && (!f.includes(`${path.sep}versions${path.sep}`) || f.endsWith('ARTIFACT-SETUP.md')));
  for (const text of [...outputs, ...files.map((f) => readFileSync(f, 'utf8'))]) assert.doesNotMatch(text, new RegExp(`${token}|${slack}|real\\.person`));
});

test('running the installer from a source checkout is refused: it is not a release package', async () => {
  const sb = box();
  const r = await sb.run({ dir: REPO_ROOT }, ['install', '--yes']);
  assert.equal(r.code, 3);
  assert.match(r.err, /not a release package/);
  assert.equal(existsSync(sb.installDir), false);
});

test('a newer version installs beside the old one, switches current and keeps the config entry', async () => {
  const sb = box();
  await sb.run(pkg, ['install', '--yes']);
  const configBefore = readFileSync(sb.clientConfig, 'utf8');
  const r = await sb.run(pkg2, ['install', '--yes']);
  assert.equal(r.code, 0, r.text);
  assert.match(r.out, /upgrade 1\.0\.0 -> 1\.1\.0/);
  assert.equal(readlinkSync(sb.current()), path.join('versions', '1.1.0'));
  assert.deepEqual(readdirSync(path.join(sb.installDir, 'versions')).sort(), ['1.0.0', '1.1.0']);
  assert.equal(sb.record().previousVersion, '1.0.0');
  assert.equal(readFileSync(sb.clientConfig, 'utf8'), configBefore);
  assert.deepEqual(sb.backups(), []);
});

test('an older package never replaces a newer install', async () => {
  const sb = box();
  await sb.run(pkg2, ['install', '--yes']);
  const r = await sb.run(pkg, ['install', '--yes']);
  assert.equal(r.code, 3);
  assert.match(r.err, /update --rollback/);
  assert.equal(readlinkSync(sb.current()), path.join('versions', '1.1.0'));
});

test('re-running install repairs a modified install of the same version', async () => {
  const sb = box();
  await sb.run(pkg, ['install', '--yes']);
  const file = sb.current('bridge/mcp.mjs');
  writeFileSync(file, '// tampered\n');
  const r = await sb.run(pkg, ['install', '--yes']);
  assert.equal(r.code, 0, r.text);
  assert.equal(readFileSync(file, 'utf8'), pkg.files.get('bridge/mcp.mjs').toString());
});

test('a failure while writing the config rolls back the link and the record', async (t) => {
  if (process.getuid?.() === 0) return t.skip('root ignores directory permissions');
  const sb = box();
  sb.writeClient(FOREIGN_CONFIG);
  const dir = path.dirname(sb.clientConfig);
  chmodSync(dir, 0o500);
  try {
    const r = await sb.run(pkg, ['install', '--yes']);
    assert.equal(r.code, 70);
    assert.throws(() => lstatSync(sb.current()), { code: 'ENOENT' });
    assert.equal(existsSync(path.join(sb.configDir, 'install.json')), false);
    assert.deepEqual(JSON.parse(readFileSync(sb.clientConfig, 'utf8')), FOREIGN_CONFIG);
  } finally {
    chmodSync(dir, 0o700);
  }
});

test('status reports the installed version and entry state', async () => {
  const sb = box();
  assert.match((await sb.run(pkg, ['status'])).out, /Not installed/);
  await sb.run(pkg, ['install', '--yes']);
  const r = await sb.run(pkg, ['status']);
  assert.match(r.out, /Installed version: 1\.0\.0/);
  assert.match(r.out, /entry present and unchanged since install/);
});

test('uninstall removes only our entry and the install folder, and keeps user config and other servers', async () => {
  const sb = box();
  sb.writeClient(FOREIGN_CONFIG);
  const claudeDir = path.join(sb.home, '.claude');
  const canary = path.join(claudeDir, 'canary.txt');
  mkdirSync(claudeDir, { recursive: true });
  writeFileSync(canary, 'keep');
  await sb.run(pkg, ['install', '--yes']);
  const homeBefore = snapshot(sb.home);
  const r = await sb.run(pkg, ['uninstall', '--yes']);
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(sb.readClient(), FOREIGN_CONFIG);
  assert.equal(existsSync(sb.installDir), false);
  assert.equal(existsSync(path.join(sb.configDir, 'install.json')), false);
  for (const f of ['config.json', 'signing.key']) assert.equal(existsSync(path.join(sb.configDir, f)), true, f);
  assert.deepEqual(snapshot(sb.home), homeBefore);
  assert.equal(readFileSync(canary, 'utf8'), 'keep');
  assert.equal(sb.backups().length, 2);
});

test('commands other than install follow the folders recorded at install time when no flag is given', async () => {
  const sb = box();
  await sb.run(pkg, ['install', '--yes']);
  const rest = { override: { 'install-dir': null, 'client-config': null } };
  assert.match((await sb.run(pkg, ['status'], rest)).out, new RegExp(`Install folder: ${sb.installDir}`));
  assert.equal((await sb.run(pkg, ['doctor'], rest)).code, 0);
  assert.equal((await sb.run(pkg, ['uninstall', '--yes'], rest)).code, 0);
  assert.equal(existsSync(sb.installDir), false);
  assert.equal(sb.readClient().mcpServers['cra-bridge'], undefined);
});

test('uninstall is idempotent when nothing is installed', async () => {
  const sb = box();
  const r = await sb.run(pkg, ['uninstall', '--yes']);
  assert.equal(r.code, 0);
  assert.match(r.out, /Nothing is installed/);
  await sb.run(pkg, ['install', '--yes']);
  assert.equal((await sb.run(pkg, ['uninstall', '--yes'])).code, 0);
  const again = await sb.run(pkg, ['uninstall', '--yes']);
  assert.equal(again.code, 0);
  assert.match(again.out, /Nothing is installed/);
});

test('uninstall dry run and an unconfirmed run change nothing', async () => {
  const sb = box();
  await sb.run(pkg, ['install', '--yes']);
  const before = { ...snapshot(sb.installDir), ...snapshot(sb.configDir), ...snapshot(path.dirname(sb.clientConfig)) };
  assert.equal((await sb.run(pkg, ['uninstall', '--dry-run'])).code, 0);
  assert.equal((await sb.run(pkg, ['uninstall'])).code, 4);
  assert.equal((await sb.run(pkg, ['uninstall'], { tty: true, answers: ['n'] })).code, 4);
  assert.deepEqual({ ...snapshot(sb.installDir), ...snapshot(sb.configDir), ...snapshot(path.dirname(sb.clientConfig)) }, before);
});

test('an entry changed since install is only removed after a separate confirmation', async () => {
  const sb = box();
  await sb.run(pkg, ['install', '--yes']);
  const config = sb.readClient();
  config.mcpServers['cra-bridge'].args.push('--my-flag');
  sb.writeClient(config);
  const kept = await sb.run(pkg, ['uninstall'], { tty: true, answers: ['y', 'n'] });
  assert.equal(kept.code, 0, kept.text);
  assert.match(kept.out, /changed since install \(now: command "node", 2 argument\(s\)/);
  assert.doesNotMatch(kept.text, /--my-flag/);
  assert.equal(sb.readClient().mcpServers['cra-bridge'].args.includes('--my-flag'), true);
  assert.equal(existsSync(sb.installDir), false);

  const sb2 = box();
  await sb2.run(pkg, ['install', '--yes']);
  const config2 = sb2.readClient();
  config2.mcpServers['cra-bridge'].args.push('--my-flag');
  sb2.writeClient(config2);
  const removed = await sb2.run(pkg, ['uninstall'], { tty: true, answers: ['y', 'y'] });
  assert.equal(removed.code, 0, removed.text);
  assert.equal(sb2.readClient().mcpServers['cra-bridge'], undefined);
});

test('purge lists the files, asks again, and deletes only review config and state', async () => {
  const sb = box();
  writeFileSync(path.join(sb.configDir, 'state.json'), '{}');
  await sb.run(pkg, ['install', '--yes']);
  const refused = await sb.run(pkg, ['uninstall', '--purge']);
  assert.equal(refused.code, 4);
  assert.equal(existsSync(path.join(sb.configDir, 'signing.key')), true);
  const declined = await sb.run(pkg, ['uninstall', '--purge'], { tty: true, answers: ['y', 'n'] });
  assert.equal(declined.code, 4);
  assert.match(declined.out, /signing\.key/);
  assert.equal(existsSync(path.join(sb.configDir, 'signing.key')), true);
  assert.equal(existsSync(sb.installDir), true);
  const done = await sb.run(pkg, ['uninstall', '--purge'], { tty: true, answers: ['y', 'y'] });
  assert.equal(done.code, 0, done.text);
  assert.equal(existsSync(sb.configDir), false);
  assert.equal(existsSync(sb.installDir), false);
});

test('install works on top of what an earlier uninstall or failure left behind', async () => {
  const sb = box();
  mkdirSync(path.join(sb.installDir, 'versions', '1.0.0', 'bridge'), { recursive: true });
  writeFileSync(path.join(sb.installDir, 'versions', '1.0.0', 'bridge', 'server.mjs'), 'stale');
  mkdirSync(path.join(sb.installDir, 'versions', '.staging-1.0.0-dead'), { recursive: true });
  symlinkSync('versions/0.9.0', sb.current());
  writeFileSync(path.join(sb.installDir, '.code-review-assistant'), '');
  sb.writeClient({ mcpServers: { 'cra-bridge': { command: 'gone' }, other: { command: 'x' } } });
  const r = await sb.run(pkg, ['install', '--yes', '--replace-existing']);
  assert.equal(r.code, 0, r.text);
  assert.equal(readFileSync(sb.current('bridge/server.mjs'), 'utf8'), pkg.files.get('bridge/server.mjs').toString());
  assert.deepEqual(readdirSync(path.join(sb.installDir, 'versions')), ['1.0.0']);
  assert.equal(sb.readClient().mcpServers.other.command, 'x');
});

test('artifact-prompt is paste-ready: private, the declared capabilities, no consent or credentials by Claude', async () => {
  const sb = box();
  const before = await sb.run(pkg, ['artifact-prompt']);
  assert.equal(before.code, 0);
  assert.equal(before.err, '');
  await sb.run(pkg, ['install', '--yes']);
  const r = await sb.run(pkg, ['artifact-prompt']);
  assert.equal(r.err, '');
  assert.match(r.out, /PRIVATE Artifact/);
  assert.match(r.out, new RegExp(sb.current('artifact').replaceAll('/', '\\/')));
  assert.match(r.out, /Never share the Artifact, never make it public/);
  assert.match(r.out, /must not click Allow/);
  assert.match(r.out, /UNVERIFIED/);
  assert.match(r.out, /display name of the Slack connector in MY account/);
  const declared = JSON.parse(/(\{\n {2}"db"[\s\S]*?\n\})\n\n {3}- The "server"/.exec(r.out)[1]);
  assert.deepEqual(declared, JSON.parse(pkg.files.get('capabilities.json')));
  assert.equal(declared.mcp.servers.some((s) => s.server === 'host:cra-bridge' && s.tools.length === 11), true);
  assert.match(readFileSync(sb.current('artifact/ARTIFACT-SETUP.md'), 'utf8'), /Click Allow on the connector consent prompt \| you/);
});

test('flags: unknown flags and commands are usage errors, help and version work', async () => {
  const sb = box();
  assert.equal((await sb.run(pkg, ['install', '--bogus'])).code, 2);
  assert.equal((await sb.run(pkg, ['bogus'])).code, 2);
  assert.equal((await sb.run(pkg, [], { noPaths: true })).code, 2);
  const help = await sb.run(pkg, ['--help'], { noPaths: true });
  assert.equal(help.code, 0);
  assert.match(help.out, /Exit codes/);
  assert.equal((await sb.run(pkg, ['--version'], { noPaths: true })).out, '1.0.0');
});
