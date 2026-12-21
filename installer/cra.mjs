#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { artifactPrompt, readCapabilities } from './artifact.mjs';
import { runDoctor } from './doctor.mjs';
import { adoptRecordPaths, readRecord, resolvePaths, runInstall, runStatus } from './install.mjs';
import { runUninstall } from './uninstall.mjs';
import { runUpdate } from './update.mjs';
import { CliError, EXIT, readJsonFile, redact } from './util.mjs';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COMMANDS = ['install', 'doctor', 'update', 'uninstall', 'status', 'artifact-prompt'];
const VALUE_FLAGS = ['client-config', 'install-dir', 'config-dir', 'from', 'checksums'];
const BOOL_FLAGS = ['yes', 'dry-run', 'check', 'rollback', 'purge', 'confirm-purge', 'replace-existing', 'help', 'version'];

export const USAGE = `Code Review Assistant installer (macOS and Linux, Node 20 or newer, no dependencies)

Usage: node installer/cra.mjs <command> [flags]

Commands
  install           Copy the bridge into a versioned folder and register it with Claude Desktop
  doctor            Check prerequisites, sign-ins, installed files and the bridge (installs and edits nothing)
  update            Update from the latest GitHub release, or offline with --from and --checksums
                      --check     only look up the latest version
                      --rollback  switch back to the previous version
  uninstall         Remove the bridge entry, the install folder and the install record
                      --purge     also delete review config, state and signing key
                                  (with --yes this also needs --confirm-purge)
  status            Show what is installed
  artifact-prompt   Print the prompt that has Claude publish the page as a private Artifact

Flags
  --yes               Accept the plan without asking (required when there is no terminal)
  --replace-existing  Also replace or remove a "cra-bridge" entry this installer did not
                      write or that was changed since install (--yes alone refuses, exit 3)
  --confirm-purge     Also accept the permanent deletion that --purge lists
  --dry-run           Show exactly what would change and change nothing
  --client-config P   Claude Desktop config file to edit (default depends on the OS)
  --install-dir P     Install folder (default ~/.local/share/code-review-assistant)
  --config-dir P      Review config folder (default ~/.config/code-review-assistant)
  --from ZIP --checksums SHA256SUMS   Offline update
  --help, --version

Exit codes
  0 success or nothing to do     1 a check or prerequisite failed   2 usage error
  3 refused to touch unsafe state (invalid config JSON, downgrade, not a release package,
    a folder that is not ours, or --yes without --replace-existing / --confirm-purge)
  4 confirmation needed or declined   5 integrity failure (checksum, manifest, unsafe zip)
  6 network failure   70 unexpected error
`;

export function parseArgs(argv) {
  const flags = {};
  let command = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-y') flags.yes = true;
    else if (arg === '-h') flags.help = true;
    else if (arg.startsWith('--')) {
      const [name, inline] = arg.slice(2).split(/=(.*)/s);
      if (BOOL_FLAGS.includes(name) && inline === undefined) flags[name] = true;
      else if (VALUE_FLAGS.includes(name)) {
        const value = inline ?? argv[++i];
        if (!value || value.startsWith('--')) throw new CliError(EXIT.USAGE, `--${name} needs a value.`);
        flags[name] = value;
      } else throw new CliError(EXIT.USAGE, `Unknown flag ${arg}. Try --help.`);
    } else if (command === null) command = arg;
    else throw new CliError(EXIT.USAGE, `Unexpected argument ${arg}. Try --help.`);
  }
  return { command, flags };
}

export function defaultContext() {
  return {
    env: process.env, platform: process.platform, nodeVersion: process.versions.node, execPath: process.execPath,
    out: (line) => process.stdout.write(`${line}\n`), err: (line) => process.stderr.write(`${line}\n`),
    isTTY: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    ask: (question) => new Promise((resolve) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      rl.question(question, (answer) => {
        rl.close();
        resolve(answer);
      });
    }),
    fetch: globalThis.fetch, now: () => new Date(),
  };
}

export async function main(argv, base = defaultContext()) {
  const ctx = { ...base, out: (line) => base.out(redact(line)), err: (line) => base.err(redact(line)) };
  try {
    const { command, flags } = parseArgs(argv);
    if (flags.version) {
      const meta = readJsonFile(path.join(PKG_ROOT, 'version.json')) ?? readJsonFile(path.join(PKG_ROOT, 'package.json'));
      ctx.out(meta?.version ?? 'unknown');
      return EXIT.OK;
    }
    if (flags.help || !command) {
      ctx.out(USAGE);
      return flags.help ? EXIT.OK : EXIT.USAGE;
    }
    if (!COMMANDS.includes(command)) throw new CliError(EXIT.USAGE, `Unknown command "${command}". Try --help.`);
    const resolved = resolvePaths(ctx, flags);
    const P = command === 'install' ? resolved : adoptRecordPaths(resolved, flags);
    if (command === 'install') {
      if (ctx.platform !== 'darwin' && ctx.platform !== 'linux') throw new CliError(EXIT.CHECK_FAILED, `${ctx.platform} is not supported. This installer works on macOS and Linux only.`);
      return await runInstall(ctx, flags, P, PKG_ROOT);
    }
    if (command === 'doctor') return await runDoctor(ctx, flags, P);
    if (command === 'update') return await runUpdate(ctx, flags, P);
    if (command === 'uninstall') return await runUninstall(ctx, flags, P);
    if (command === 'status') return runStatus(ctx, P);
    const installed = readRecord(P) && fs.existsSync(path.join(P.currentLink, 'index.html'));
    const root = installed ? P.currentLink : PKG_ROOT;
    ctx.out(artifactPrompt({ artifactDir: path.join(root, installed ? 'artifact' : '.'), capabilities: readCapabilities(root) }).trimEnd());
    return EXIT.OK;
  } catch (e) {
    if (e instanceof CliError) {
      ctx.err(`Error: ${e.message}`);
      return e.exitCode;
    }
    ctx.err(`Unexpected error: ${e?.message ?? e}. Run doctor to check the state.`);
    return EXIT.INTERNAL;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
