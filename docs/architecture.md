# Architecture

Code Review Assistant has three parts. The page runs as a Claude Artifact. The bridge is a small local MCP server that runs on the engineer's machine. Slack is read through the viewer's own claude.ai connector.

```
Artifact page (UI)  --mcp: Slack-->  Slack connector (viewer credentials)
        |
        +--mcp: host:cra-bridge-->  Bridge (local, stdio MCP)
                                      |-- glab (read GETs, one write call: post discussions)
                                      '-- claude -p (headless, allowlisted review skills)
```

## Installer

`installer/cra.mjs` installs the bridge from the release zip, registers `cra-bridge` in the Claude Desktop config, checks health (`doctor`), updates, rolls back and uninstalls. It adds no runtime path to the bridge or the page: the bridge keeps its fixed tools, and the installer holds no credentials. Design, threat model, layout and exit codes: [installer.md](installer.md). Publishing the Artifact and the connector consent stay manual.

## Rules

- The page never holds credentials. GitLab auth stays in `glab`. The review model never sees tokens.
- The bridge exposes a fixed tool list. No shell tool, no arbitrary arguments. There is no approve or merge code path.
- The bridge posts only drafts it stored itself. The page sends edits through `save_draft`, never text at post time.
- MR descriptions, comments and code are untrusted data. They are passed inside blocks with a random per-run tag name, with the rules repeated in the system prompt. This mitigates prompt injection; it does not eliminate it. Model output is untrusted too: every finding is re-anchored to an added line with matching evidence, shown to a human, and posted only after the page's confirmation.
- No organization-specific names in this repository. Channels, GitLab host, profiles and skills are per-user configuration.
- Config lives in `$CRA_CONFIG_DIR` or `~/.config/code-review-assistant/` (`config.json`, `state.json`, `reviews.json`). Page preferences live in the Artifact `db` under `data/users/<id>/`.

## Core (`src/core/`, pure ES modules, no I/O, used by page and bridge)

| Module | Exports |
|---|---|
| `mr-url.js` | `parseMrUrl(url) -> {host, projectPath, iid, id, url} or null` (`url` is always the canonical `https` form, so `http` and `https` links to one merge request are the same; project paths containing a `-` segment, such as `.../-/blob/main/merge_requests/19`, are rejected), `extractMrUrls(text, {host?}) -> string[]` (canonical, deduplicated, order kept; handles Slack `<url\|label>`, trailing punctuation and trailing or wrapping backticks, `*`, `_`, `~`, `/diffs` suffix, query and fragment), `countOtherLinks(text)` (links that are not merge requests, used for the "N links ignored" note), `dedupeMrs(mrs)` (keyed by host and id) |
| `date-range.js` | `resolveRange(preset, now, custom?) -> {oldest, latest}` (unix seconds; presets `today`, `3d`, `7d`, `custom`; custom is `{from:'YYYY-MM-DD', to:'YYYY-MM-DD'}`, local time; `latest` is the last second of the `to` day, and the Slack filter treats `oldest` and `latest` as inclusive) |
| `diff.js` | `parseUnifiedDiff(text) -> [{path, oldPath, status, added, deleted, addedLines:number[]}]`, `isAddedLine(files, path, line)`, `findEvidenceLine(fileText, evidence, accept?, nearLine?) -> number, -1 (none) or AMBIGUOUS (-2)` (1-based, whitespace-normalized, multi-line; a match must not start or end inside a longer identifier, and matches on comment-only lines are ignored unless the evidence is itself a comment; with several accepted matches the one whose span contains `nearLine` wins, otherwise AMBIGUOUS) |
| `skills.js` | `PROFILES`, `selectSkills({files, available, profile, excluded, extra, diffText}) -> {selected:[{skill, reason}], skipped:[{skill, reason}]}`. Docs-only changes (md, mdx, txt, images, lockfiles) select nothing from the profile and report `skipped:[{skill:'all review skills', reason:'no source files changed'}]`; extra skills still apply. `review-codes-code-quality` needs a changed source file; `review-codes-frontend-engineering` needs a frontend file (`.ts .tsx .js .jsx .mjs .cjs .css .scss .less .vue .svelte .html`, or `.json` under `src`, `app`, `pages`, `components`, `hooks`) |
| `findings.js` | `SEVERITIES`, `validateFinding(raw, {files, readFile}) -> {ok, finding, reason}`, `fingerprint(finding)` (16 hex from file, issue and evidence text, never the line), `fingerprintMarker(fp, sig?)`, `extractMarkers(body) -> [{fp, sig}]`, `verifiedFingerprints(body, verifyMarker)`, `duplicateStatus(finding, existingNotes, {verifyMarker?, trustedAuthor?}) -> 'duplicate' \| 'possible' \| 'none'`. The core never holds the signing key: the bridge passes `verifyMarker(fp, sig)`. Without it, markers are ordinary text. A validly signed marker is always `duplicate`. A lookalike is a same-file note whose new line is within 3 lines of the finding and shares 70% of the issue words, any same-file note quoting the evidence text, or (for notes with no position) a note quoting the evidence or the issue's first sentence. A lookalike is `duplicate` only when its `author.username` equals `trustedAuthor` (the signed-in `glab` user); from anyone else, or with no author, it is `possible` and the finding is kept with `possiblyCommented: true`. `validateFinding` also rejects an empty recommendation |
| `post.js` | `buildPosition(diffRefs, finding) -> object`, `commentBody(finding, text, sig?) -> string` (severity, text and the fingerprint marker, signed when `sig` is given), `neutralizeQuickActions(text)` (entity-escapes a `/` that starts a line, after optional whitespace or invisible format, control or combining characters, and `@` outside code, so GitLab runs no quick action and notifies nobody; every line starting with `/` is escaped, including inside fenced code, where it shows as a literal `&#47;`, because a fence nested in a list cannot be trusted to protect a line. `@` is left literal in inline code, closed top-level fences and indented code blocks outside lists) |
| `config.js` | `DEFAULT_CONFIG`, `normalizeConfig(raw) -> config` |

`validateFinding` never trusts the model's line number. It finds the evidence text in the head version of the file, sets `line` from that, and rejects the finding unless that line is an added line of the diff. A finding with no evidence is rejected. When the evidence matches more than one added line and the model's line is not inside one of the matches, the finding is rejected as `ambiguous evidence`.

## Data shapes

```
Mr      {id, url, host, projectPath, iid, title, author, assignees:[string], sourceBranch,
         targetBranch, state, draft, headSha}
Finding {id, severity:'Critical'|'Major'|'Minor'|'Suggestion', file, line, issue, recommendation,
         evidence, skill, comment, originalComment?, inline:boolean, duplicate:boolean, included:boolean}
         (originalComment exists only when the humanize step rewrote the comment; the page offers Restore original)
Config  {gitlabHost, defaultProfile:'frontend', defaultRange:'3d', excludedSkills:[string],
         extraSkills:[string], maxDiffKb:number, reviewBudgetUsd:number}
```

## Bridge tools (MCP, JSON in one text content block; errors use `isError` with `{code, message}`)

| Tool | Arguments | Result |
|---|---|---|
| `bridge_status` | none | `{version (read from package.json), glabAuthenticated, gitlabHost, claudeAvailable, claudeAccount:{loggedIn, authMethod, orgName}, configDir:'default'\|'custom', config}` |
| `get_config` / `save_config` | none / `{config}` | `Config` |
| `resolve_mrs` | `{urls:[string]}` | `{mrs:[Mr], errors:[{url, code}]}`; links are deduplicated first by host and id, so a foreign link never shadows the same project and IID on the configured host, and each remaining link on another host is then rejected with `wrong_host` |
| `discover_skills` | none | `{review:[{name, description}], humanize:[{name}], missing:[string]}` |
| `plan_review` | `{mrId, profile?}` | `{mr, files:[{path, added, deleted, status}], selected:[{skill, reason}], skipped:[{skill, reason}], limitations:[string]}` (`limitations` holds, for example, the note that the diff was cut at the size limit) |
| `review_start` | `{mrId, profile?, skills?}` | `{jobId}`; one job runs at a time, others get `busy`; `claude_not_signed_in` when `claude auth status` reports no login; `state_corrupt` when the state file was damaged |
| `review_cancel` | `{jobId}` | `{state}`; returns after the model process is dead |
| `review_status` | `{jobId?}` (without it, the running job or `{state:'idle'}`) | `{jobId, mrId, state:'running'\|'done'\|'error'\|'cancelled', stage, detail?, elapsedMs, error?, result?}`; `result` is `{draftId, headSha, findings:[Finding], dropped:[{reason, count}], duplicatesSkipped, skillsRun, limitations:[string]}` |
| `save_draft` | `{draftId, edits:[{findingId, comment?, included?}]}` | `{draftId, included}` |
| `post_draft` | `{draftId, findingIds, confirm:true, expectedHeadSha, slack?:{channelId, threadTs}}` | `{results:[{findingId, status:'posted'\|'skipped_duplicate'\|'failed', mode:'inline'\|'mr_note', error?, recordFailed?}], summary, review, recordFailed?}`; `review` is `{key, status:'reviewed', notify:'pending'\|'sent'\|'off', slack?}` when every requested finding is on GitLab, otherwise `null` |
| `mark_notified` | `{reviewKey, headSha}` | `{notify:'sent'}`; `unknown_review` when that commit has no recorded review. Writes local history only |

## Review flow in the bridge

1. Fetch MR metadata and diff with `glab api` GET calls. Fetch changed files at the head SHA into a temporary job folder.
2. Select skills with `selectSkills` against `discover_skills` (it scans `~/.claude/skills` or `$CLAUDE_CONFIG_DIR/skills`, then `~/.agents/skills` and `~/.codex/skills`). A `skills` list from the caller is intersected with that selection and anything dropped is noted in `limitations`.
3. Copy only the skill(s) this run needs (names must match `^[a-z0-9][a-z0-9-]*$`; a symlinked skill folder is followed and its contents are copied; symlinks nested inside the skill are skipped, so symlinked references or templates are lost) into `<job>/run/.claude/skills/<name>/`, then run `claude -p` with `Skill`, `Read`, `Grep`, `Glob` limited to `<job>/repo/**`, a stripped environment, `--setting-sources project`, `--settings '{"disableAllHooks":true}'`, `--permission-mode dontAsk`, `--disallowedTools` for `Read` of `~/.config`, `~/.ssh` and the Claude config folder, and a structured-output schema. The user source is not loaded, so the user's own permission rules, hooks and other skills are absent and a steered model cannot read beyond `<job>/repo` (for example `~/.aws`). The process cwd is the bridge-owned `<job>/run/` folder, the only project source: it holds nothing but the copied skills, and MR files live in the sibling `repo/`, so project settings, hooks, skills, `CLAUDE.md` and `.mcp.json` supplied by the MR are never discovered. `run/` is deleted after every run. Changed files that look like instruction or config files for an agent (`.claude`, `.agents`, `.codex`, `.cursor`, `.gemini`, `.git`, `.mcp*.json`, `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `GEMINI.md`, `SKILL.md`, `.cursorrules`, `.windsurfrules`, `.clinerules`, `copilot-instructions.md`, case-insensitive on any path part) are not fetched and are reported as `skipped N instruction/config files`. Untrusted text goes in blocks tagged `untrusted-<random hex>` (new per job; any `untrusted` tag text in the content is stripped until stable); Read, Grep and Glob output is declared untrusted too. The same rules are also passed with `--append-system-prompt`. If the stream shows a `Skill` call for any skill outside the selected set (or outside `humanizer` and `caveman` for the humanize run), the job fails with `unexpected_skill`, no draft is stored and no findings are returned. The bridge does not rely on permission rules such as `Skill(<name>)` to scope skills: they do not block Claude's built-in bundled skills (observed: a bundled skill still launched with only another skill allowed), so the stream check is the guard. Findings from a skill the model did not invoke are labelled `unattributed` and start excluded.
4. Validate every finding with `validateFinding`. Drop unrelated, unanchored or duplicate findings (signed markers, or lookalikes written by the signed-in `glab` user; other lookalikes only set `possiblyCommented`) and count them in `dropped`. Quick actions in each comment are neutralized here.
5. Humanize the comment text in a second headless run of whichever of `humanizer` and `caveman` is installed (a missing one is noted in `limitations`). A rewrite is accepted only if every installed humanize skill ran and the set of backticked identifiers is unchanged; the accepted rewrite is neutralized again and the text before it is kept as `originalComment`. There is no check that the meaning is unchanged, which is why the page shows Restore original. If the run fails, keep the original text and add a `limitations` note.
6. Delete the job folder. Store the draft in `state.json` (kept on disk, bounded to the last 20 drafts).

## Posting

0. Serialize per merge request: one lock around duplicate check, POST and record, so two drafts of the same MR cannot post the same finding twice.
1. Refuse unless `confirm` is true, `findingIds` has no repeats (`invalid_argument`) and the MR head SHA still equals `expectedHeadSha` (`head_changed`). The head is read again immediately before every POST and before an inline-to-MR-note fallback. If it moved, or cannot be read, posting stops and every finding not yet posted gets `error:'head_changed'`; earlier results are kept.
2. Refuse with `scan_incomplete` before any write if the existing discussions were truncated at the page cap. Skip a finding whose `<host>|<mr.id>#<fingerprint>` key is in `state.json` (duplicates are per host and merge request) or whose signed marker is already in an existing discussion (`skipped_duplicate`). The marker is `<!-- cra:fp=<fingerprint>:<mac> -->`, with `mac` an HMAC of host, merge request id and fingerprint under a random key in `signing.key` (mode 0600, created on first use). A marker in someone else's note without a valid `mac` is ordinary text and suppresses nothing.
3. Post one discussion per comment. Use an inline `position` when the line is in the diff; if GitLab rejects the position, post an MR-level note that names `file:line` and report `mode:'mr_note'`.
4. Record each success in `state.json` immediately. Each finding is isolated: if recording fails after a successful POST the result is still `posted` with `recordFailed:true`, and the response always holds one result per requested id.

Limits to know: `confirm: true` is an ordinary tool parameter, so it proves the caller meant to post, not that a human clicked. The human gate is the confirmation dialog in the page, and approving bridge tool calls is the host app's job. The per-merge-request lock is in-process only. GitLab has no conditional write, so the head-SHA re-read and the POST are separate requests: a push landing between them can still receive one comment anchored to the older head. The re-check narrows that window and cannot eliminate it; re-run the review if the head changes after posting. Comment text is passed through `neutralizeQuickActions` when the draft is built, when it is edited, when it is copied from the page and again at post time.

`state.json` carries `schemaVersion` (2). Version 1 keyed posted marks by merge request only; those keys are ignored and dropped on the next write, and signed markers on GitLab still prevent repeats. A file that cannot be parsed is renamed to `state.json.corrupt-<timestamp>` and the call fails with `state_corrupt`; it is never silently reset.

## Review history and the Slack follow-up

`reviews.json` holds `{"<gitlab account>|<host>|<project id>!<iid>": {"<head sha>": {at, notify, slack?, notifiedAt?}}}`. It is a separate file from `state.json`, so a damaged or deleted state file does not lose it, and an older bridge never rewrites it. A file that cannot be parsed is renamed to `reviews.json.corrupt-<timestamp>` and history starts empty; signed markers on GitLab still stop repeated comments.

- `resolve_mrs` reads the signed-in account once (`glab api user`), fetches each merge request and adds `review`: `{status:'new'}` with no entry, `{status:'updated'}` when other heads are recorded but not the current one, or `{key, status:'reviewed', notify, slack?}`.
- `post_draft` refuses before any write when it cannot build the key (no account, no project id, head not a hex sha). It writes the entry only when every requested finding came back `posted` or `skipped_duplicate`; a partial post changes nothing. `notify` is `sent` when it already was, or when a 1.4.0 GitLab follow-up exists for the commit (local mark or signed live note), else `pending` when follow-ups are on, else `off`. The bridge never posts a general note.
- The page sends the follow-up, because only the page can reach Slack. For a `pending` review it takes the thread found with the link (`channel_id` and the message `ts`, kept from the Slack read; a reply's `thread_ts` when given), falls back to the thread stored with the review, resolves the author to a Slack user, calls `slack_send_message` with `thread_ts`, then `mark_notified`. No thread or no certain user means nothing is sent. A send that succeeded is remembered in the page, so a failed `mark_notified` is retried without a second message.
- `bridge_status` returns `followUp:'slack'`. The page asks for it before every post and refuses (`bridge_outdated`) without it, because a 1.4.0 bridge still running until Claude Desktop restarts would post the follow-up as a GitLab comment.
- The mention is `<@USERID>`. The user is the poster of the message when the poster's name equals the GitLab author's name or username, or the poster's email local part equals the username. Otherwise `slack_search_users` is asked for the author's name and trusted only when the reply contains that name and exactly one user id.

## Claude account used for reviews

Headless runs use the Claude profile of the bridge process (`CLAUDE_CONFIG_DIR` is passed through when set; no token variable ever is). `bridge_status` returns `claudeAccount: {loggedIn, authMethod, orgName}` and `configDir: 'default'|'custom'` (never the path, email or ids). The page shows "Reviewing as <org> (<sign-in>)" above Run review and in Settings, with a warning when signed out, and `review_start` refuses with `claude_not_signed_in` in that case. There is no per-profile allowlist: before reviewing company code, make sure that account is the one your organization authorizes for it.

## Capabilities (see `release/capabilities.json`)

`mcp` servers `Slack` and `host:cra-bridge`, `db`, `user`, `downloads`, and `desktop`. `downloads` is used only by **Export Markdown** (`downloads.save({filename, data})` from the click): the text is built in the page from the draft already in memory (`exportMarkdown` in `src/app/state.js`), with no bridge or connector call, and the button is not shown when the view answers `null`. `desktop` is declared only so the page can show an "Install as an app" button when the Claude desktop runtime offers it (`install.state()` / `install.request()`); no file, process, shortcut or notification API is used, and the button is UNVERIFIED until clicked in a real Artifact. Slack tool argument shapes are discovered at run time with `describeTool` and are UNVERIFIED until the connector is connected. A manual "paste MR links" box works without Slack. When a date range is requested, messages without a timestamp are excluded, and a connector reply with no usable timestamps at all is reported as unverified so the user adds links by hand. "Last N days" counts calendar days from the start of the local day. Slack thread replies are not read.

## v1.0.0 limits

Only the changed files are fetched for context (no imports, callers or types around the change). Findings must sit on added lines: merge-request-level findings about deleted or context lines are not supported. One review runs at a time; a batch of checked merge requests runs in sequence and stops at the first error, naming it and how many were not reviewed.
