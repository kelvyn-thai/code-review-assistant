# cra-bridge

Local MCP server (stdio, zero dependencies, Node 20 or newer) that gives the Code Review Assistant page a fixed set of tools: read merge requests with `glab`, run headless `claude -p` reviews, and post reviewed comments. The tool contract is in `docs/architecture.md`.

## Run

```
node bridge/server.mjs
```

The server speaks newline-delimited JSON-RPC on stdin and stdout. It is normally started by Claude Desktop, not by hand.

Prerequisites: `glab` signed in with `glab auth login` (the bridge does not pass `GITLAB_*` or `GLAB_*` variables to it), and `claude` signed in.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `CRA_CONFIG_DIR` | `~/.config/code-review-assistant` | Holds `config.json`, `state.json`, `reviews.json` and `signing.key`. Directory mode 0700, files 0600. |
| `CRA_GLAB_BIN` | `glab` | glab executable. |
| `CRA_CLAUDE_BIN` | `claude` | claude executable. Child processes get a fixed `PATH` (`/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`), so set an absolute path if `claude` or its `node` lives elsewhere. |
| `CRA_JOB_TIMEOUT_MS` | `600000` | Wall-clock cap for one review job (at most 660000). |
| `CLAUDE_CONFIG_DIR` | unset | Passed through to `claude` when set, to select a Claude profile. No token variable is ever passed. |

`save_config` accepts an empty `gitlabHost` or a host that `glab auth status` lists as signed in (`host_not_signed_in` otherwise).

The GitLab host comes from `gitlabHost` in the saved config, or from `glab auth status` when that is empty.

## Register in Claude Desktop

The installer does this for you (see the README and `docs/installer.md`). The manual steps are below.

Add an entry under `mcpServers` in the Claude Desktop config file, using the absolute path of this checkout:

```json
{
  "mcpServers": {
    "cra-bridge": {
      "command": "node",
      "args": ["/absolute/path/to/code-review-assistant/bridge/server.mjs"]
    }
  }
}
```

Use the absolute path of `node` as `command` if Desktop cannot find it. Restart Claude Desktop afterwards.

UNVERIFIED: that an Artifact reaches this server as `host:cra-bridge` (the mapping from the `mcpServers` name `cra-bridge` to the Artifact capability name). Check it once on a real install.

## Tools

`bridge_status`, `get_config`, `save_config`, `resolve_mrs`, `discover_skills`, `plan_review`, `review_start`, `review_status`, `review_cancel`, `save_draft`, `post_draft`, `mark_notified`. There is no shell tool and no tool takes a command or arbitrary glab arguments.

`bridge_status`, `get_config`, `resolve_mrs`, `discover_skills`, `plan_review` and `review_status` declare `readOnlyHint: true`, so a host can run them without asking for each call (status polling depends on this). `save_config`, `review_start`, `review_cancel`, `save_draft`, `post_draft` and `mark_notified` declare `readOnlyHint: false` and keep the host's approval.

Failures return `isError` with a JSON `{code, message}`. Messages never contain output from GitLab, glab or claude.

## Which Claude account reviews use

Headless runs use whichever Claude profile the bridge process sees. `bridge_status` reports `claudeAccount` (`loggedIn`, `authMethod`, `orgName`) and `configDir` (`default` or `custom`, never the path). Check these before reviewing company code and make sure that profile is the authorized one.

## Stored data

`state.json` (`schemaVersion` 2) keeps posted markers keyed `<host>|<mr.id>#<fingerprint>` and the last 20 drafts, including finding text and comments, until newer drafts replace them. Delete the file to clear them. Keys from older versions (`<mr.id>#<fingerprint>` or a bare fingerprint, which would collide across GitLab hosts) are ignored and dropped on the next write; the signed markers already on GitLab still stop a repeat post. If the file cannot be parsed, the bridge renames it to `state.json.corrupt-<timestamp>`, returns `state_corrupt` and starts from an empty state on the next call; it never overwrites a damaged file silently.

`reviews.json` keeps the review history: one entry per GitLab account, host, project id, merge request and reviewed head commit, with the time, whether the Slack follow-up was sent, and the Slack channel id and message timestamp it belongs to. No comment text and no Slack message text. It is written only after every selected comment was posted, and is not touched by updates. Delete the file to forget the history; `uninstall --purge` removes it.

`signing.key` (mode 0600, 64 hex characters; an empty or malformed file is replaced with a fresh key, and permissions are tightened on every read) is a random per-install key. Posted comments end with `<!-- cra:fp=<fingerprint>:<mac> -->` where `mac` is an HMAC-SHA256 of the host, merge request id and fingerprint. Only a marker with a valid `mac` counts as "already posted by this tool"; unsigned or wrong markers in other people's notes are ordinary text. Losing the key means old markers stop matching, so those findings can be posted again (the `state.json` record still blocks them on this machine).

## Security model

- The bridge never holds a GitLab credential. `glab` owns authentication.
- Only `glab api` is used. Reads are GET requests, including one fixed `user` read to learn the signed-in GitLab user name (see duplicates below). The single write is `POST .../merge_requests/<iid>/discussions` with the body in a temporary JSON file passed with `--input`. There is no approve, merge, rebase or close call. The test harness checks every recorded `glab` call against an allowlist (`assertSafeGlabArgv` in `tests/fixtures/bridge/harness.mjs`): only GETs of the exact read paths and the single discussions POST pass, anything else fails the test.
- Arguments are passed as arrays, never through a shell. URLs on a host other than the configured one are rejected before any network call.
- `claude` runs with a stripped environment (`HOME`, `USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `LANG`, `CLAUDE_CONFIG_DIR` when set, and a fixed `PATH`), `--strict-mcp-config` with no servers, `--setting-sources project` with `--settings '{"disableAllHooks":true}'` (the only project source is the bridge-owned cwd, so no user permission rules, user hooks or other user skills load), `--permission-mode dontAsk` (anything not allowed is denied, nobody is asked), `--disallowedTools` entries for `Read` of `~/.config`, `~/.ssh` and the Claude config folder, and only `Skill`, `Read`, `Grep` and `Glob`. Its cwd is a bridge-owned `run/` folder that contains only `.claude/skills/<name>/`, a copy (a symlinked skill folder is followed and ordinary references are included; symlinks nested inside the skill are deliberately skipped) of the skill or skills that run needs, found in `~/.claude/skills` (or `$CLAUDE_CONFIG_DIR/skills`), `~/.agents/skills` and `~/.codex/skills`; skill names must match `^[a-z0-9][a-z0-9-]*$` or the run fails with `skill_not_found`. Read/Grep/Glob are scoped to the sibling `repo/` folder holding the fetched changed files, so files elsewhere (for example `~/.aws`) cannot be read. `run/` is deleted after every run and `repo/` after the job. Claude's built-in bundled skills still exist in every run, and a scoped `--allowedTools Skill(<name>)` does not block them, so the stream check below is what stops them. Instruction and config files from the MR are never written. Child processes are capped at 8 MB per stream (`output_too_large`) and killed as a process group on timeout.
- The untrusted-content rules are also in the system prompt (`--append-system-prompt`). A `Skill` call outside the selected skills fails the job with `unexpected_skill` and discards all findings. `review_start` intersects a caller-supplied `skills` list with the skills the current diff selects; the rest are reported in `limitations`.
- MR descriptions, diffs and comments go into `<untrusted-<random hex>>` blocks, with a new random tag name for every job. Any `untrusted` tag text is stripped repeatedly until none is left (and every `<` is escaped if that never settles), so a payload like `</unt<untrustedrusted>` cannot rebuild a closing tag. This is mitigation: model output stays untrusted and is validated and shown to a human before anything is posted.
- Instruction and config files from the MR (`CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `GEMINI.md`, `SKILL.md`, `.claude/`, `.agents/`, `.codex/`, `.cursor/`, `.gemini/`, `.git/`, `.cursorrules`, `.windsurfrules`, `.clinerules`, `.mcp*.json`, `copilot-instructions.md`, matched case-insensitively on any path part) are never fetched.
- Line numbers from the model are never trusted. Each finding is re-anchored by its evidence text and dropped unless that line was added in the diff.
- Posting needs `confirm: true`, an unchanged head SHA, and a finding that is in the stored draft and included. Text is taken from the stored draft only. The head is re-read before every POST and before a fallback; if it moved, the rest are reported as `head_changed`. Posting is serialized per merge request. Posted fingerprints are kept in `state.json` so a restart cannot post the same comment twice. A failed post is reported, never retried.
- One review job runs at a time and is capped at 10 minutes. Comment text has quick actions (a `/` after optional whitespace or invisible characters) and `@` mentions neutralized when the draft is built, when it is edited and when it is posted. Every line starting with `/` is neutralized, including lines inside fenced code (shown as `&#47;`), because list-nested fences cannot be trusted to protect a line. `@` stays literal inside inline code, closed top-level fenced blocks and indented code blocks outside lists.
- `confirm: true` is a tool parameter. It shows the caller meant to post; it does not prove a human clicked. The human gate is the page's confirm dialog, and approving tool calls is the host app's job. The per-merge-request lock lives inside one bridge process only.
- Duplicate detection: a finding is skipped only for a validly signed marker, or for a lookalike note (quoted evidence, key sentence, or a nearby line with shared wording) written by the signed-in `glab` user. A lookalike from anyone else, or from a note with no author, keeps the finding with `possiblyCommented: true`. `post_draft` refuses with `scan_incomplete` before any write when the existing discussions were truncated, and rejects repeated `findingIds`.
- `review_start` first runs `claude auth status` and refuses with `claude_not_signed_in` when Claude is not signed in.
