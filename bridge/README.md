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
| `CRA_CONFIG_DIR` | `~/.config/code-review-assistant` | Holds `config.json` and `state.json`. Directory mode 0700, files 0600. |
| `CRA_GLAB_BIN` | `glab` | glab executable. |
| `CRA_CLAUDE_BIN` | `claude` | claude executable. Child processes get a fixed `PATH` (`/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`), so set an absolute path if `claude` or its `node` lives elsewhere. |
| `CRA_JOB_TIMEOUT_MS` | `600000` | Wall-clock cap for one review job (at most 660000). |
| `CLAUDE_CONFIG_DIR` | unset | Passed through to `claude` when set, to select a Claude profile. No token variable is ever passed. |

`save_config` accepts an empty `gitlabHost` or a host that `glab auth status` lists as signed in (`host_not_signed_in` otherwise).

The GitLab host comes from `gitlabHost` in the saved config, or from `glab auth status` when that is empty.

## Register in Claude Desktop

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

`bridge_status`, `get_config`, `save_config`, `resolve_mrs`, `discover_skills`, `plan_review`, `review_start`, `review_status`, `save_draft`, `post_draft`. There is no shell tool and no tool takes a command or arbitrary glab arguments.

Failures return `isError` with a JSON `{code, message}`. Messages never contain output from GitLab, glab or claude.

## Which Claude account reviews use

Headless runs use whichever Claude profile the bridge process sees. `bridge_status` reports `claudeAccount` (`loggedIn`, `authMethod`, `orgName`) and `configDir` (`default` or `custom`, never the path). Check these before reviewing company code and make sure that profile is the authorized one.

## Stored data

`state.json` keeps posted markers keyed `<mr.id>#<fingerprint>` and the last 20 drafts, including finding text and comments, until newer drafts replace them. Delete the file to clear them. Entries from older versions keyed by a bare fingerprint are ignored.

## Security model

- The bridge never holds a GitLab credential. `glab` owns authentication.
- Only `glab api` is used. Reads are GET requests. The single write is `POST .../merge_requests/<iid>/discussions` with the body in a temporary JSON file passed with `--input`. There is no approve, merge, rebase or close call. A test fails if any other argument pattern appears.
- Arguments are passed as arrays, never through a shell. URLs on a host other than the configured one are rejected before any network call.
- `claude` runs with a stripped environment (`HOME`, `USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `LANG`, `CLAUDE_CONFIG_DIR` when set, and a fixed `PATH`), `--strict-mcp-config` with no servers, `--setting-sources project`, only `Skill`, `Read`, `Grep` and `Glob`. Its cwd is an empty `run/` folder; Read/Grep/Glob are scoped to the sibling `repo/` folder holding the fetched changed files, and both are deleted afterwards. Instruction and config files from the MR are never written. Child processes are capped at 8 MB per stream (`output_too_large`) and killed as a process group on timeout.
- The untrusted-content rules are also in the system prompt (`--append-system-prompt`). A `Skill` call outside the selected skills fails the job with `unexpected_skill` and discards all findings.
- MR descriptions, diffs and comments go into `<untrusted>` blocks. Any literal `untrusted` tag in that text is removed first.
- Line numbers from the model are never trusted. Each finding is re-anchored by its evidence text and dropped unless that line was added in the diff.
- Posting needs `confirm: true`, an unchanged head SHA, and a finding that is in the stored draft and included. Text is taken from the stored draft only. The head is re-read before every POST and before a fallback; if it moved, the rest are reported as `head_changed`. Posting is serialized per merge request. Posted fingerprints are kept in `state.json` so a restart cannot post the same comment twice. A failed post is reported, never retried.
- One review job runs at a time and is capped at 10 minutes. Comment text has leading `/` and `@` mentions neutralized when edited and when posted.
