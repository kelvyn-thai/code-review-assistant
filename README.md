# Code Review Assistant

Find GitLab merge requests that were shared in a Slack channel, review them with your own installed `review-codes-*` skills, tidy the comments, and post the ones you choose to GitLab. Nothing is posted, approved or merged without your explicit confirmation.

![Review draft](docs/screenshots/01-desktop-draft.png)

The screenshots use synthetic data.

## How it works

A Claude Artifact page is the interface. A small local bridge runs on your machine and does the work that a web page cannot do: it calls `glab` and starts headless Claude with your skills. Slack is read through your own claude.ai connector. See [docs/architecture.md](docs/architecture.md).

1. Paste merge request links and press **Add**, or pick a Slack channel and a date range and press **Find MRs**. The list shows ten merge requests a page; ticks and the open merge request are kept when you change page. The Slack search is in the sidebar, which collapses to a narrow rail.
2. Select a merge request. The page shows which review skills apply to its changed files, and why.
3. **Run review** reviews the real diff. Findings carry a severity, file and line, the issue, a recommendation and the code as evidence. Findings that are not on changed lines, or that repeat an existing MR comment, are dropped.
4. Edit, exclude or select comments. Each card shows the comment that would be posted; its issue, recommendation and evidence are under **Details**. Suggestions are collapsed by default. If the humanize step rewrote a comment, **Restore original** brings back the text the review wrote.
5. **Export Markdown** saves every finding, ticked or not, as one Markdown brief you can paste into Claude Code or Codex to fix them. It posts nothing. **Copy comments (n)** copies the ticked comments as Markdown (use **Select all** to copy every one), and **Post** sends them after a confirmation step. Inline comments are used when the line is in the diff, otherwise a merge request comment. Re-posting the same finding is blocked.
6. When every selected comment is posted, the merge request is recorded as **Reviewed** at that commit, and one follow-up reply goes to the Slack thread where its link was found, mentioning the author. The confirmation step shows the message first. Turn it off or change it in Settings.
7. The list shows **New** and **Updated** (new commits since your review) merge requests. Use **Show** to see Reviewed ones. The history is a file on your machine and survives restarts and updates.

## Requirements

- Node 20 or newer
- `glab` (the GitLab CLI) signed in to your GitLab host (`glab auth login`)
- Claude Code (`claude`) signed in to the Claude account you are allowed to use for the code you review
- Review skills: three come with the app (`skills/`). Add your own `review-codes-*` skills if you like, plus `humanizer` and `caveman` for comment polishing (optional; missing ones are reported). The bridge finds them in `~/.claude/skills` (or `$CLAUDE_CONFIG_DIR/skills`), `~/.agents/skills` and `~/.codex/skills` (the first folder wins on a name clash; a symlinked skill folder works, but symlinks nested inside a skill are not copied) and copies only the skills a run needs into that run's own folder
- A Claude plan that supports Artifacts, the Slack connector and local MCP servers in the Claude desktop app

The installer checks all of this for you. More in [docs/installer.md](docs/installer.md).

## Install

Open Claude (the desktop app with Claude Code, or Claude Code in a terminal), paste this, and answer its questions. It asks before it changes anything.

```text
Please install the Code Review Assistant for me. Get the latest release (not the main branch) from https://github.com/kelvyn-thai/code-review-assistant/releases and check its checksum. Then read the INSTALL.md inside the package and follow it.
Check what is missing on my computer and tell me in plain words how to get it.
Ask me before you change any existing settings.
Never show my sign-in details or tokens, never type them for me, and never click Allow for me.
Do not use sudo. Keep the Artifact private: never share it or make it public.
Guide me step by step through the sign-ins and the Artifact setup.
When setup is done, give me the private page link, ask me to open it, and check with me that Settings shows the bridge as connected.
At the end, give me a status report of what works and what I still need to do.
```

Everything else (manual steps, update, uninstall, unavoidable manual steps, developer setup, troubleshooting): [docs/installer.md](docs/installer.md).

Configuration is yours alone: the bridge keeps it in `~/.config/code-review-assistant/`, and the page keeps preferences in your own per-user Artifact storage. There are no organization defaults in this repository.

## Security model

- The page never holds credentials. GitLab sign-in stays in `glab`.
- The bridge exposes a fixed set of tools. It has no shell tool and no approve or merge code path.
- Merge request text and code are treated as untrusted input. The risk that they steer the review model is **mitigated, not eliminated**: they are fenced in a per-run random tag, project settings, hooks and instruction files from the merge request are never loaded, tool use is limited, and every finding must be anchored to an added line with matching evidence. Model output is still untrusted. Every comment is shown to you and posts only after you confirm.
- The review model gets a stripped environment and read access to a temporary folder only. It runs in an empty, bridge-owned folder that holds a copy of only the skills selected for that run, with `--setting-sources project` and `disableAllHooks`. Your own permission rules, hooks and other skills are not loaded, and nothing from the merge request is read as configuration. `Read` is limited to the fetched changed files, so a steered model cannot read `~/.aws`, `~/.npmrc` or other repositories. Claude's built-in bundled skills (for example `simplify`) are still installed in every run; invoking one fails the job as `unexpected_skill`.
- The review runs under the Claude account the bridge sees. The page shows "Reviewing as <org> (<sign-in>)" before **Run review** and in Settings, and the bridge refuses to start (`claude_not_signed_in`) when Claude is signed out. There is no per-profile allowlist: you are responsible for using an account your organization authorizes for that code.
- `confirm: true` on `post_draft` is a tool parameter, not proof of a human click. The human gate is the page's confirmation dialog, and approving bridge tool calls is up to the host app (Claude Desktop).
- Posted comments carry a signed marker (HMAC with a key stored only in your config folder), so other people's notes cannot fake "already posted" and suppress a finding. A note that only looks similar (quotes the evidence, or sits near the line and shares the wording) hides a finding only when the signed-in `glab` user wrote it; otherwise the finding stays and is flagged "Someone may already have commented on this". Comments, including copied ones, have GitLab quick actions neutralised.
- Per-merge-request locking is in-process only: two bridge processes sharing one config folder are not coordinated.
- GitLab has no conditional write, so a push that lands between the head re-check and the POST can still get one comment anchored to the old head. The re-check narrows that window and cannot close it. If the head changes after posting, re-run the review.

## Commands

- `npm test`, `npm run build`
- `npm run demo` serves the page with a fake runtime and synthetic data
- `node scripts/package-release.mjs --validate-only`, `./scripts/scan-release.sh`, `npm run check:capabilities`
- `npm run build && npm run package:release` builds the install package (zip and `SHA256SUMS`) in `release-assets/`. From a git checkout only tracked files under `bridge/` and `installer/` are packaged, and a symlink there fails the build

## Status

Version: see `package.json`. Verified with automated tests and a fake-runtime demo in a real browser. The tests build the `claude` command line and prompt and run them against a fake `claude`; they do not prove that a real model resists prompt injection.

OBSERVED once on 2026-12-21 (manual run, not part of CI): the real `claude` CLI and a fake `glab` with synthetic data. A planted `CLAUDE.md` and `.claude/settings.json` in the merge request were skipped and never written to disk, a hook canary file was not created, a planted instruction in the description was not followed, and the finding was anchored to the right added line. Probes with the real CLI (synthetic content) showed that, with `--setting-sources project` in an empty folder, a skill copied to `.claude/skills/<name>` loads (including one that lives only in `~/.agents/skills`), a user skill that was not copied is "Unknown skill", `Read` of a file outside the repository folder is refused, and a project hook does not run under `disableAllHooks`. In the smoke the humanize run loaded `humanizer` and `caveman`, but the rewrite was discarded because it changed backticked identifiers, so the original comment was kept. No real merge request was reviewed or posted to. The live Artifact path (`host:cra-bridge`, the Slack tool shapes) still needs a person to run [docs/uat.md](docs/uat.md); until then it is unverified.

A push to this repository does not change a published Artifact. Update the Artifact in place with the files from `dist/`.

## Limits

- The Slack follow-up needs the thread the link was found in: a pasted link gets none. The author is matched to a Slack user by name: the person who shared the link when their name or email matches the GitLab author, otherwise a Slack user search that returns exactly one person. When that is not certain, nothing is sent and the page says so; there is no GitLab fallback. The reply of the Slack user search has an unverified shape.
- Turning the follow-up on later does not send it for commits reviewed while it was off.
- A merge request counts as Reviewed only after comments were posted. A review that finds nothing to post leaves it as New or Updated.
- If the Slack reply is sent but the bridge cannot record it, the page records it on retry without sending again; closing the page before that retry can lead to a second reply.
- Slack thread replies are not read, only channel messages. Reading stops after a fixed number of pages and the page says so. Messages without a timestamp are skipped when a date range is set, and a reply with no timestamps at all is reported as unverified so you can add links by hand.
- "Last N days" means calendar days counted from the start of the local day, not 24-hour windows.
- Only the changed files are fetched for context. Imports, callers and types around the change are not read.
- Findings must sit on changed lines. Merge-request-level findings about deleted or context lines are not supported, and comments about deleted code or missing files are not produced in v1.0.0.
- A failed comment is reported, never retried automatically. Reviews of one merge request at a time; a batch runs its checked merge requests in sequence, skips (and lists) any with no applicable review skill, and stops at the first error.
- Comments are posted as discussions on the merge request. GitLab quick actions in comment text (every line starting with `/`) are neutralised before posting, including inside fenced code, where the line then shows a literal `&#47;`. `@` mentions are neutralised outside code.
- Skills are chosen by a fixed table of applicability rules in the profile plus the extra skills you tick in Settings. A new `review-codes-*` skill is discovered and listed in Settings but never runs on its own: it needs an applicability rule in `src/core/skills.js`, or tick it under Extra review skills to run it on every review.
- Posting stops with `scan_incomplete` when a merge request has more existing discussions than the duplicate check can read; copy the comments and post them by hand.
- Changing the GitLab host in Settings clears the merge request list, drafts and plans.

Not affiliated with or endorsed by Anthropic, Slack or GitLab. Product names belong to their owners.

## Security reports

See [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE). Exception: `skills/review-codes-you-might-not-need-an-effect/` is adapted from react.dev documentation and is CC BY 4.0.
