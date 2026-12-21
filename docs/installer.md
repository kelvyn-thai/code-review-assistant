# Installer design

`installer/cra.mjs` puts the local bridge on a machine and registers it with Claude Desktop. It is plain Node 20 ES modules with no dependencies, ships inside the release zip, and runs on macOS and Linux. Windows is refused with a message.

## What it automates and what it cannot

| Automated | Cannot be automated |
|---|---|
| Prerequisite and sign-in checks, copying the bridge, the `cra-bridge` entry in the Claude Desktop config, health check, update, rollback, uninstall | Signing in to Claude and glab, restarting Claude Desktop, publishing the Artifact, clicking Allow on the connector consent, connecting Slack |

Publishing an Artifact needs Claude with Artifact tools. Connector consent is a click that only the user can make. The installer prints a numbered guide, writes `current/artifact/` (exactly `index.html`, `src/` and `ARTIFACT-SETUP.md`) and `artifact-prompt` prints a paste-ready prompt. Nothing here claims the page works: that `host:cra-bridge` is the name an Artifact sees for the local server is UNVERIFIED until tried on a real install.

## Install without an AI agent

On macOS or Linux, in a terminal:

1. Download `code-review-assistant-<tag>.zip` and `SHA256SUMS` from the [latest release](https://github.com/kelvyn-thai/code-review-assistant/releases) into one folder.
2. Check them: `shasum -a 256 -c SHA256SUMS` (Linux: `sha256sum -c SHA256SUMS`). It must print `OK`.
3. Unzip into a new empty folder and `cd` into it.
4. `node installer/cra.mjs doctor`, fix every FAIL it shows, then `node installer/cra.mjs install --dry-run` to read the plan, then `node installer/cra.mjs install` and answer `y`.
5. Restart Claude Desktop, then follow the numbered steps the installer prints, or run `node installer/cra.mjs artifact-prompt` and paste the output into Claude.

## Unavoidable manual steps

A script cannot do these, so the installer guides you and then stops:

- Sign in to Claude (`claude auth login`) and to GitLab (`glab auth login`). Use the Claude account your organization authorizes for the code you review.
- Restart Claude Desktop so it loads the bridge.
- Publish the page as a private Artifact (Claude with Artifact tools does it from the prompt) and click **Allow** on the connector consent yourself.
- Connect the Slack connector in Claude.
- Try it once on a throwaway GitLab project ([docs/uat.md](docs/uat.md)). Nothing proves that the Artifact reaches the bridge as `host:cra-bridge` until you do.

## Update and uninstall quick reference

- `node installer/cra.mjs update --check` looks up the latest release (it asks before contacting GitHub). `update` downloads it, verifies its SHA-256 and installs it beside the old version; `update --rollback` switches back. Offline: `update --from <zip> --checksums <SHA256SUMS>`.
- `node installer/cra.mjs uninstall` removes only the `cra-bridge` entry and the install folder. Your review config, history and signing key stay unless you add `--purge`.
- `doctor` re-checks everything at any time; `status` shows what is installed.

Install folder `~/.local/share/code-review-assistant`, config folder `~/.config/code-review-assistant`; override with `--install-dir` and `--config-dir`. Every command has `--dry-run`. Design, threat model and exit codes: [docs/installer.md](docs/installer.md).

## Developer install (from a clone)

1. Clone this repository and run `npm test`.
2. Register the bridge as a local MCP server named `cra-bridge` in the Claude desktop app. The steps and environment variables are in [bridge/README.md](bridge/README.md).
3. Connect the Slack connector in Claude and approve it.
4. Publish `dist/` as an Artifact (`npm run build` first) and declare the capabilities listed in `release/capabilities.json`. Details: [docs/uat.md](docs/uat.md).
5. Open **Settings** in the page and check that the bridge shows as connected.

Configuration is yours alone: the bridge keeps it in `~/.config/code-review-assistant/`, and the page keeps preferences in your own per-user Artifact storage. There are no organization defaults in this repository.

## Troubleshooting

Run `node installer/cra.mjs doctor` and follow the `fix:` line under each FAIL or WARN. Exit code 3 means the installer refused to touch something unsafe (for example invalid JSON in the Desktop config); nothing was changed.

## Commands

| Command | Does |
|---|---|
| `install` | Checks, shows a plan, asks, then installs. Same version again changes nothing. |
| `doctor` | Read-only checks (below). Exit 1 on any FAIL. |
| `update [--check] [--rollback] [--from ZIP --checksums SUMS]` | Latest release (network after consent) or offline zip. |
| `uninstall [--purge]` | Removes our entry, install folder and record. |
| `status` | Installed version, link and entry state. |
| `artifact-prompt` | Prints the Artifact setup prompt, nothing else. |

Flags: `--yes` (accept the plan; required without a terminal), `--dry-run`, `--client-config`, `--install-dir`, `--config-dir`, `--help`, `--version`.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Done, or nothing to do |
| 1 | A check or prerequisite failed (doctor FAIL, missing `claude` or `glab`, old Node, unsupported OS) |
| 2 | Usage error |
| 3 | Refused to touch unsafe state: invalid Desktop config JSON, not a release package, older version than installed, nothing to roll back to |
| 4 | Confirmation needed (no terminal and no `--yes`) or declined |
| 5 | Integrity failure: checksum mismatch, manifest mismatch, unsafe zip |
| 6 | Network failure or unexpected GitHub answer |
| 70 | Unexpected error |

## File layout

```
<install-dir>/                      default ~/.local/share/code-review-assistant
  current -> versions/<version>     switched atomically (new symlink, then rename)
  versions/<version>/               bridge/, src/, installer/, index.html, package.json,
                                    version.json, manifest.json, capabilities.json, INSTALL.md, LICENSE,
                                    artifact/ (index.html, src/, ARTIFACT-SETUP.md)
<config-dir>/                       default ~/.config/code-review-assistant (mode 0700)
  install.json                      mode 0600: schemaVersion, version, previousVersion, paths, installedAt,
                                    backup path, the entry written and its sha256
  config.json, state.json, signing.key   owned by the bridge, never touched except by uninstall --purge
<Claude Desktop config>             macOS ~/Library/Application Support/Claude/claude_desktop_config.json
                                    Linux ~/.config/Claude/claude_desktop_config.json
  claude_desktop_config.json.cra-backup-<timestamp>   last 5 kept
```

The bridge reads its version from `package.json`, so that file ships in the package. `manifest.json` lists a sha256 for every other shipped file.

The Desktop entry is `{command: <absolute node>, args: [<install-dir>/current/bridge/server.mjs], env: {CRA_CLAUDE_BIN, CRA_GLAB_BIN, CRA_CONFIG_DIR only when it is not the default}}`. The bridge starts its children with a fixed `PATH`, so `claude` and `glab` are resolved to absolute paths at install time (searched in `PATH` only, without a shell, relative `PATH` entries skipped). To use another binary, put it first in `PATH` and run install again. The entry holds paths only.

## Install flow

1. Verify the package against its own `manifest.json` (not a release package: exit 3).
2. Prerequisites (below). FAIL stops, WARN continues.
3. Read the Desktop config; invalid JSON stops (exit 3, content never echoed).
4. Compute the plan from actual state: files, `current` link, config entry, record. Nothing to change: say so and stop.
5. Show the plan, the exact entry, the backup path, and for an entry we did not write a diff (environment values hidden). `--dry-run` stops here.
6. Confirm. A foreign entry needs the confirmation to name it; `--yes` answers it too.
7. Stage into `versions/.staging-*`, verify against the manifest, rename into place. Switch `current`. Write `install.json`. Back up the config, then write it atomically (temp file in the same folder, fsync, rename).
8. If step 7 fails after the link switched, the link and the record are restored. Leftover `.staging-*` folders are pruned on the next success.

Merging parses JSON, sets only `mcpServers["cra-bridge"]` and writes it back with the file's own indent, line ending and final newline. Other keys and servers are kept as data. Trade-off: this is a re-serialization, not a text splice, so unusual formatting inside the file (a compact array on one line) is normalized; the plan says so, and the backup holds the original bytes.

## Doctor

Prerequisites: OS, Node 20 or newer, `claude` found and `claude auth status` (only organization name and sign-in method are shown, with a reminder to use the account your organization authorizes), `glab` found and `glab auth status` (host names only), the Desktop config location, a count of `review-codes-*`, `humanizer` and `caveman` skills (directory listing only).

Installed: the `current` link, every installed file against `manifest.json` (changed, missing, extra files and the `artifact/` copies), the Desktop entry (present, unchanged since install, server file exists), and a handshake: the installed `bridge/server.mjs` is started with the recorded environment and a minimal one (`PATH`, `HOME`, `LANG`), sent `initialize`, `tools/list` and `bridge_status`, and must expose exactly the ten contract tools. `bridge_status` runs `glab auth status`, `claude --version` and `claude auth status`; no GitLab or Slack data is fetched and no write call is made. Because the bridge uses a fixed `PATH`, the handshake also shows whether `claude` works for the bridge.

Always a WARN: Artifact and Slack consent cannot be checked from here. Open the page and read Settings.

## Update, rollback, prune

`update --check` and `update` contact only `https://api.github.com/repos/kelvyn-thai/code-review-assistant/releases/latest` and the asset URLs it returns, after consent, with `fetch`, no token and no cookies. Each asset URL must equal `https://github.com/kelvyn-thai/code-review-assistant/releases/download/<tag>/<name>` for the expected names. Redirects are followed by hand, at most 5, and every hop must be `https` on `github.com` or a `githubusercontent.com` subdomain, with no credentials in the URL and no port. Sizes are capped (48 MiB zip, 1 MiB API answer, 64 KiB checksum file).

The zip's SHA-256 must equal the `SHA256SUMS` line for its exact file name. Then the stored-zip reader checks every entry before anything is written, and the package's `manifest.json` must match its files. Then the normal install flow runs from the extracted folder. The old version stays for `update --rollback`; versions other than the current and the previous one are deleted. A same-version zip changes nothing; an older one is refused.

`update --rollback` verifies the previous version's files, switches `current`, and swaps `version` and `previousVersion` in the record, so a second rollback goes forward again. The Desktop entry does not change, because it points at `current`.

## Uninstall

Removes only `mcpServers["cra-bridge"]` (backup first). If its hash differs from the record, it shows the difference and asks separately; declined means the entry stays. With no record, an existing entry is left alone. Then it deletes `versions/`, `current` and the record, and the install folder if it is empty. Only those names are deleted, never the whole folder. `--purge` lists and asks again before deleting `config.json`, `state.json`, `state.json.corrupt-*` and `signing.key`. Nothing under `~/.claude*` is read for deletion or touched. Config backups next to the Desktop config are left.

## Threat model

| Threat | Mitigation | Residual |
|---|---|---|
| Config tampering: a bad installer run corrupts or overwrites the Desktop config or another server | Parse and refuse invalid JSON; change one key; backup before write; atomic rename; foreign entry needs confirmation; the record's hash tells ours from theirs | A user who answers yes can replace their own entry. `--yes` also confirms a foreign replacement (the diff and backup are still produced) |
| Zip-slip and archive tricks | Strict reader: stored entries only, central directory and local headers must agree, CRC checked, no absolute, `..`, backslash, dot or empty segments, no symlinks or special files, no duplicates (case-insensitive), no file inside a file, caps on entry count, entry size and total size, extraction into a new folder with `wx` | Compressed or zip64 archives are refused, not read |
| Checksum bypass | SHA-256 compared exactly against the line for the zip's name; no entry, no install; manifest checked again after extraction | The checksum file comes from the same GitHub release, so it protects against corruption and a swapped asset, not against a compromised release. Verify the tag out of band if that matters |
| Credential leakage | Output is built from whitelisted fields (organization name, sign-in method, host names); raw `claude`/`glab` output is never printed; child processes get no `GITLAB_*`, `GLAB_*` or Anthropic variables; no credentials are written to `install.json` or the config; a final filter hides emails and token-shaped strings; update sends no token | The organization name shown can contain an email-like string for personal accounts; it is masked by the filter |
| Confirmation bypass | No terminal and no `--yes` refuses; `--dry-run` never writes; purge has its own prompt | An AI agent that runs `--yes` without asking defeats the human gate. The README prompt tells it to ask first; the installer cannot verify that |
| Tampered install | `doctor` re-hashes every installed file and flags extra ones | A modification that also rewrites `manifest.json` is not detected: the manifest is not signed |
| Bridge boundaries | The installer does not change the bridge: fixed tools, no shell tool, no approve or merge, the review model never gets tokens | None added |

## Idempotency and recovery

Run the same command twice and the second run reports nothing to change. State is decided from the files on disk, not from the record alone, so a deleted entry, a missing link or a damaged version folder is repaired by running `install` again. A crash mid-run leaves either the old state or a `.staging-*` folder or `*.cra-tmp-*` file that the next run ignores or prunes. Install on top of an uninstalled leftover works.

## Tests

`tests/installer-*.test.js` run the installer in-process against temporary folders, with fake `claude` and `glab` programs and an injected context (platform, Node version, terminal, answers, `fetch`). No real home folder, Desktop config or network is touched. `tests/installer-cleanroom.test.js` builds the real release zip, extracts it into an empty folder, runs the CLI as a separate process with a temporary home, and checks the installed bridge answers `tools/list`. CI runs it on Linux and macOS.

Not covered: a real Claude Desktop restart, the real `host:cra-bridge` mapping, a real GitHub download, a real `claude` and `glab`.
