# Architecture

Code Review Assistant has three parts. The page runs as a Claude Artifact. The bridge is a small local MCP server that runs on the engineer's machine. Slack is read through the viewer's own claude.ai connector.

```
Artifact page (UI)  --mcp: Slack-->  Slack connector (viewer credentials)
        |
        +--mcp: host:cra-bridge-->  Bridge (local, stdio MCP)
                                      |-- glab (read GETs, one write call: post discussions)
                                      '-- claude -p (headless, allowlisted review skills)
```

## Rules

- The page never holds credentials. GitLab auth stays in `glab`. The review model never sees tokens.
- The bridge exposes a fixed tool list. No shell tool, no arbitrary arguments. There is no approve or merge code path.
- The bridge posts only drafts it stored itself. The page sends edits through `save_draft`, never text at post time.
- MR descriptions, comments and code are untrusted data. They are passed inside `<untrusted>` blocks and never change instructions.
- No organization-specific names in this repository. Channels, GitLab host, profiles and skills are per-user configuration.
- Config lives in `$CRA_CONFIG_DIR` or `~/.config/code-review-assistant/` (`config.json`, `state.json`). Page preferences live in the Artifact `db` under `data/users/<id>/`.

## Core (`src/core/`, pure ES modules, no I/O, used by page and bridge)

| Module | Exports |
|---|---|
| `mr-url.js` | `parseMrUrl(url) -> {host, projectPath, iid, id, url} or null`, `extractMrUrls(text, {host?}) -> string[]` (canonical, deduplicated, order kept; handles Slack `<url\|label>`, trailing punctuation, `/diffs` suffix, query and fragment), `dedupeMrs(mrs)` (keyed by host and id) |
| `post.js` | `buildPosition`, `commentBody`, `neutralizeQuickActions(text)` (entity-escapes a leading `/` on every line and `@` outside code spans so GitLab runs no quick action and notifies nobody) |
| `date-range.js` | `resolveRange(preset, now, custom?) -> {oldest, latest}` (unix seconds; presets `today`, `3d`, `7d`, `custom`; custom is `{from:'YYYY-MM-DD', to:'YYYY-MM-DD'}`, local time; `latest` is the last second of the `to` day, and the Slack filter treats `oldest` and `latest` as inclusive) |
| `diff.js` | `parseUnifiedDiff(text) -> [{path, oldPath, status, added, deleted, addedLines:number[]}]`, `isAddedLine(files, path, line)`, `findEvidenceLine(fileText, evidence, accept?, nearLine?) -> number, -1 (none) or AMBIGUOUS (-2)` (1-based, whitespace-normalized, multi-line; with several accepted matches the one whose span contains `nearLine` wins, otherwise AMBIGUOUS) |
| `skills.js` | `PROFILES`, `selectSkills({files, available, profile, excluded, extra}) -> {selected:[{skill, reason}], skipped:[{skill, reason}]}`. Docs-only changes (md, mdx, txt, images, lockfiles) select nothing from the profile and report `skipped:[{skill:'all review skills', reason:'no source files changed'}]`; extra skills still apply. `review-codes-code-quality` needs a changed source file; `review-codes-frontend-engineering` needs a frontend file (`.ts .tsx .js .jsx .mjs .cjs .css .scss .less .vue .svelte .html`, or `.json` under `src`, `app`, `pages`, `components`, `hooks`) |
| `findings.js` | `SEVERITIES`, `validateFinding(raw, {files, readFile}) -> {ok, finding, reason}`, `fingerprint(finding)` (16 hex from file, issue and evidence text, never the line), `fingerprintMarker(fp)`, `extractMarkers(body)`, `isDuplicate(finding, existingNotes)` |
| `post.js` | `buildPosition(diffRefs, finding) -> object`, `commentBody(finding, text) -> string` (includes the fingerprint marker) |
| `config.js` | `DEFAULT_CONFIG`, `normalizeConfig(raw) -> config` |

`validateFinding` never trusts the model's line number. It finds the evidence text in the head version of the file, sets `line` from that, and rejects the finding unless that line is an added line of the diff. A finding with no evidence is rejected. When the evidence matches more than one added line and the model's line is not inside one of the matches, the finding is rejected as `ambiguous evidence`.

## Data shapes

```
Mr      {id, url, host, projectPath, iid, title, author, assignees:[string], sourceBranch,
         targetBranch, state, draft, headSha}
Finding {id, severity:'Critical'|'Major'|'Minor'|'Suggestion', file, line, issue, recommendation,
         evidence, skill, comment, inline:boolean, duplicate:boolean, included:boolean}
Config  {gitlabHost, defaultProfile:'frontend', defaultRange:'3d', excludedSkills:[string],
         extraSkills:[string], maxDiffKb:number, reviewBudgetUsd:number}
```

## Bridge tools (MCP, JSON in one text content block; errors use `isError` with `{code, message}`)

| Tool | Arguments | Result |
|---|---|---|
| `bridge_status` | none | `{version, glabAuthenticated, gitlabHost, claudeAvailable, config}` |
| `get_config` / `save_config` | none / `{config}` | `Config` |
| `resolve_mrs` | `{urls:[string]}` | `{mrs:[Mr], errors:[{url, code}]}`; URLs on another host are rejected with `wrong_host` before deduplication, so a foreign link never shadows the same project and IID on the configured host |
| `discover_skills` | none | `{review:[{name, description}], humanize:[{name}], missing:[string]}` |
| `plan_review` | `{mrId, profile?}` | `{mr, files:[{path, added, deleted, status}], selected:[{skill, reason}], skipped:[{skill, reason}]}` |
| `review_start` | `{mrId, profile?, skills?}` | `{jobId}`; one job runs at a time, others get `busy` |
| `review_status` | `{jobId}` | `{state:'running'\|'done'\|'error', stage, error?, result?}`; `result` is `{draftId, headSha, findings:[Finding], dropped:[{reason, count}], duplicatesSkipped, skillsRun, limitations:[string]}` |
| `save_draft` | `{draftId, edits:[{findingId, comment?, included?}]}` | `{draftId, included}` |
| `post_draft` | `{draftId, findingIds, confirm:true, expectedHeadSha}` | `{results:[{findingId, status:'posted'\|'skipped_duplicate'\|'failed', mode:'inline'\|'mr_note', error?, recordFailed?}], summary}` |

## Review flow in the bridge

1. Fetch MR metadata and diff with `glab api` GET calls. Fetch changed files at the head SHA into a temporary job folder.
2. Select skills with `selectSkills` against `discover_skills`.
3. Run `claude -p` with `Skill`, `Read`, `Grep`, `Glob` limited to `<job>/repo/**`, a stripped environment, `--setting-sources project` and a structured-output schema. The process cwd is an empty `<job>/run/` folder, so project settings, hooks, skills, `CLAUDE.md` and `.mcp.json` supplied by the MR are never discovered. Changed files under `.claude`, `.mcp.json`, `CLAUDE.md`, `AGENTS.md`, `.codex`, `.cursor` or `.git` are not fetched and are reported as `skipped N instruction/config files`. Untrusted text goes in `<untrusted>` blocks; Read, Grep and Glob output is declared untrusted too. The same rules are also passed with `--append-system-prompt`. If the stream shows a `Skill` call for any skill outside the selected set (or outside `humanizer` and `caveman` for the humanize run), the job fails with `unexpected_skill`, no draft is stored and no findings are returned. The bridge does not rely on permission rules such as `Skill(<name>)` to scope skills: a headless `claude -p` run with `--allowedTools "Skill(caveman)"` still ran `humanizer`. Findings from a skill the model did not invoke are labelled `unattributed` and start excluded.
4. Validate every finding with `validateFinding`. Drop unrelated, unanchored or duplicate findings and count them in `dropped`.
5. Humanize the comment text in a second headless run (`humanizer`, then a light `caveman` pass). Keep identifiers in backticks unchanged. If it fails, keep the original text and add a `limitations` note.
6. Delete the job folder. Store the draft in `state.json` (kept on disk, bounded to the last 20 drafts).

## Posting

0. Serialize per merge request: one lock around duplicate check, POST and record, so two drafts of the same MR cannot post the same finding twice.
1. Refuse unless `confirm` is true and the MR head SHA still equals `expectedHeadSha` (`head_changed`). The head is read again immediately before every POST and before an inline-to-MR-note fallback. If it moved, or cannot be read, posting stops and every finding not yet posted gets `error:'head_changed'`; earlier results are kept.
2. Skip a finding whose `<mr.id>#<fingerprint>` key is in `state.json` (duplicates are per merge request) or whose marker is already in an existing discussion (`skipped_duplicate`).
3. Post one discussion per comment. Use an inline `position` when the line is in the diff; if GitLab rejects the position, post an MR-level note that names `file:line` and report `mode:'mr_note'`.
4. Record each success in `state.json` immediately. Each finding is isolated: if recording fails after a successful POST the result is still `posted` with `recordFailed:true`, and the response always holds one result per requested id.

Limits to know: `confirm: true` is an ordinary tool parameter, so it proves the caller meant to post, not that a human clicked; the page is responsible for asking. The head-SHA re-read and the POST are still separate requests, so a push landing between them can still receive one comment anchored to the older head. Comment text is passed through `neutralizeQuickActions` when a draft is edited and again at post time.

## Claude account used for reviews

Headless runs use the Claude profile of the bridge process (`CLAUDE_CONFIG_DIR` is passed through when set; no token variable ever is). `bridge_status` returns `claudeAccount: {loggedIn, authMethod, orgName}` and `configDir: 'default'|'custom'` (never the path, email or ids). Before reviewing company code, make sure that account is the one your organization authorizes for it.

## Capabilities (see `release/capabilities.json`)

`mcp` servers `Slack` and `host:cra-bridge`, `db`, `user`. Slack tool argument shapes are discovered at run time with `describeTool` and are UNVERIFIED until the connector is connected. A manual "paste MR links" box works without Slack.
