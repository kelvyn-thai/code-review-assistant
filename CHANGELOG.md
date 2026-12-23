# Changelog

## [1.9.1]

- Fix: the Slack follow-up is no longer skipped when the person who shared the link has a different name in Slack than the merge request author has in GitLab. The reply mentions the sender of the Slack message, by Slack user ID.
- The page no longer searches Slack users by the GitLab author's name.
- A link repeated in a reply inside a thread no longer changes who is mentioned: the earliest message decides.
- The follow-up is skipped, with the reason shown, when the sender of the Slack message is not known. Find the merge request from its Slack channel again to send it.

## [1.9.0]

- Skills that keep their rules in other files now review with those rules. Before, a skill that only pointed at a rule file, or at another skill, ran without them and nothing said so.
- **Review skills** shows, for each skill, the files it covered, what it checked with the result, its findings and why any were left out. A skill that fails or finds nothing stays visible.
- A review that runs out of time keeps the findings of the skills that finished and is labelled incomplete.
- Skills run side by side, and the bridge names the review model (`claude-sonnet-5-5`) instead of taking the default of the installed Claude CLI. Your Claude account needs access to that model.
- Skills are matched to the changed files they apply to. Test files get the general quality review only.
- The review can see the file list of a changed feature folder and its index, hook and action files.
- Comment cards, posting and Slack follow-ups are unchanged.

## [1.8.2]

- Project instructions (`CLAUDE.md`) gain a scope control rule and a definition of "ship".
- No change to the page, the bridge or the installer.

## [1.8.1]

- The bundled `review-codes-you-might-not-need-an-effect` skill now states its source licence (react.dev, CC BY 4.0).
- README no longer shows a stale version number; the UAT guide points to the Install section.
- Local agent and planning folders are ignored.
- No change to the page, the bridge or the installer.

## [1.8.0]

- The link box moved to the top of the merge request list, above the filters, where it is wide enough to read a pasted link. The Slack search stays in the sidebar.
- The sidebar collapses to a narrow rail. Below 1200px wide it opens over the page; below 900px the list and the review show one at a time, with **Back to list**.
- The merge request list is a compact inbox: two lines a row, ten rows a page, and its own scroll. Ticks and the open merge request are kept across pages. Branches, author and assignees moved to the review header, which has one link to GitLab.
- **Copy comments (n)** shows how many comments are ticked, is disabled at zero, copies them as Markdown and reads **✓ Copied** for two seconds or until the selection changes. A blocked clipboard is reported next to the button.
- **Copy all comments** is removed: use **Select all**, then **Copy comments**. **Export Markdown** is unchanged.
- Comment cards show the comment first; issue, recommendation and evidence are under **Details**. A collapsed card previews its comment. Long paths and code wrap inside the card; a long branch is shortened in the header with the full name on hover.
- **Select all**, **Copy comments** and **Post** sit in a bar that stays in view while the draft scrolls.
- No change to reviews, posting, Slack follow-ups, saved data or the bridge tools.

## [1.7.0]

- New three-pane layout. A left rail holds **Show**, the Slack channel and the box for pasted links; the merge request list is in the middle; the review panel is on the right.
- **Show** is now three buttons (Pending review, Reviewed, All), each with a count. The counts follow the Assignee filter.
- The bar with **Copy comments** and **Post** stays in view while the review draft scrolls.
- New green theme. Tag and text colours meet a 4.5:1 contrast ratio.
- Below 980px wide the panes stack into one page.
- No change to reviews, posting, Slack follow-ups or the bridge tools.

## [1.6.0]

- Review draft: **Copy all comments** and **Export Markdown** next to the Review draft heading. Both give one Markdown brief with every finding, ticked or not: the merge request, branches, author and reviewed commit, then severity, file, line, issue, recommendation, evidence and your latest comment text for each. It is written to be pasted into Claude Code or Codex to fix the findings.
- Exporting only reads the draft. It posts nothing, calls no tool and does not change the review status.
- The page declares the `downloads` capability to save the file; where a view cannot save files, only Copy all comments is shown.

## [1.5.0]

- Fixed: the follow-up message is no longer posted as a GitLab comment. After all selected review comments are posted, it is sent as a reply in the Slack thread where the merge request link was found, and it mentions the merge request author by their Slack user. Inline review comments on GitLab are unchanged.
- The default message is now "Hi @owner, I've left some friendly feedback on your MR. Kindly review it when you have a chance. Thank you!". Use `{{owner}}` in Settings for the mention; a saved `{{author_username}}` still works, and a saved copy of the old default becomes the new one.
- If Slack does not accept the reply, **Send Slack follow-up** sends it again without posting anything to GitLab. It is sent once per commit, and never falls back to a GitLab comment. A merge request added by pasting a link has no Slack thread, so it gets no follow-up.
- Review history is kept on your machine (`reviews.json` next to the bridge config), per GitLab account, host, project, merge request and head commit. Rows show New, Updated (new commits since your review) or Reviewed. A review counts only when every comment you selected was posted.
- The list shows New and Updated merge requests by default. **Show** switches between Pending review, Reviewed and All. Review checked skips merge requests already reviewed at their current commit, and Run review asks first.
- New bridge tool `mark_notified` (12 tools). The page now also uses the Slack tools `slack_search_users` and `slack_send_message`, so Claude asks for consent again.

## [1.4.0]

- Review draft: each comment can be collapsed to its checkbox, severity and location, and expanded again. Edits and ticks are kept.
- Review draft: comments now start unticked. Only the ones you tick are posted.
- Review draft: a Select all checkbox in the header, with a count such as "2 of 10 comments selected".
- After review comments are posted, one follow-up comment mentions the merge request author. It is sent once per commit. Turn it off or change the message in Settings; it is on by default, and the posting confirmation shows it.

## [1.3.1]

- When Claude's usage limit stops a review, the page says so and shows when the limit resets, instead of "Skill failed to run" for each skill. Findings from skills that already ran are kept.
- Other skill failures show an error code.
- The page tells you to restart Claude Desktop when it is still running an older bridge than the page, which is why Cancel review did nothing right after an update.

## [1.3.0]

- Date range has a Yesterday choice.
- The list header shows how many merge requests there are in total, shown and ticked.
- A running review shows its stage, the current skill and elapsed time, and can be cancelled; its model process is stopped. A reloaded page says which review is still running.
- Findings from different skills that describe one problem are merged, and comments are shorter. Issue, recommendation and evidence stay in the app.
- Progress is checked every 5 seconds, with retries when Claude limits calls. Bridge errors show as sentences instead of raw JSON.
- The page asks you to allow the new cancel tool once.

## [1.2.2]

- Fixed the approval dialog that reappeared every two seconds while a review ran: the bridge now tells Claude which tools only read (status, config, skills, merge request lookup, review plan, review progress). Starting a review, saving and posting still ask. Not yet confirmed in Claude Desktop.

## [1.2.1]

- Fixed "Slack could not be read": the page listed channels with a search call Slack rejects without search words. It now lists the channels you belong to, public and private.
- Fixed reading a channel: text replies are no longer rejected as unverified, and further pages are followed.
- The page asks you to allow the new Slack tool once.

## [1.2.0]

- Three review skills now ship with the app in `skills/` (code frontend engineering, security, unnecessary effects), so reviews work without installing any. Your own skill of the same name wins.
- The install prompt now also opens the page at the end.
- Fixed: the page reported that the Slack connector did not expose the expected arguments and never asked for consent. It now calls the connector directly. Channel search lists at most 20 channels (a channel ID always works) and reading stops after 500 messages.

## [1.1.0]

One-step onboarding.

- "Install as an app" button in the page header, shown only when the Claude desktop runtime offers it (new `desktop` capability; not yet verified in a real Artifact).

- `installer/cra.mjs` (`install`, `doctor`, `update`, `uninstall`, `status`, `artifact-prompt`; zero dependencies, macOS and Linux). It checks prerequisites and sign-ins, copies the bridge into a versioned folder behind a `current` link, merges only `mcpServers["cra-bridge"]` into the Claude Desktop config (backup, atomic write, confirmation for an entry it did not write), and prints the manual Artifact steps. `--dry-run` previews every command; without a terminal it needs `--yes`.
- `doctor` verifies installed files against `manifest.json`, the config entry, and a real bridge handshake (initialize, tools/list, `bridge_status`). It never fetches GitLab or Slack data.
- `update` checks the latest GitHub release only after consent, verifies the SHA-256 exactly, reads the zip with a strict stored-zip reader (no absolute paths, `..`, symlinks, duplicates or oversize entries), keeps the previous version for `update --rollback` and prunes the rest. `update --from <zip> --checksums <SHA256SUMS>` works offline.
- `uninstall` removes only our entry and install folder; `--purge` is a separate confirmation for review config, state and signing key.
- The release zip is now a full install package: `bridge/`, `installer/`, `package.json` and a `manifest.json` with a SHA-256 per file, besides the page, `capabilities.json`, `INSTALL.md`, `LICENSE` and `version.json`. `scripts/scan-release.sh` also allows the official glab install page and GitHub's release asset host.
- Installer hardening after review: install refuses a non-empty folder it did not create (marker file `.code-review-assistant`), and pruning and uninstall delete only its own version folders, link and marker; home, links to it and its ancestors are refused as install or config folder; `--yes` no longer covers replacing a foreign `cra-bridge` entry or `--purge` (new `--replace-existing` and `--confirm-purge`); a foreign entry is shown as command name and counts only; the Desktop config is re-read before the write, a symlinked config keeps its link, backups are mode 0600, and a config with a number that cannot be re-saved exactly is refused; doctor never runs a command from `install.json`; update redirects are limited to three exact hosts; the zip reader rejects symlink bits from any host and DEL or bidi characters in names; packaging ships only git-tracked files and refuses symlinks under `bridge/` and `installer/`.
- README: Quick install with a copy-and-paste AI prompt, a no-AI path and the unavoidable manual steps. New `docs/installer.md`.

## [1.0.0]

First release.

- Find GitLab merge requests from a Slack channel or pasted links, with date range and assignee filters and deduplication.
- Select one merge request, see the review skills chosen for its changed files and why.
- Review the real diff with installed `review-codes-*` skills; findings are anchored to changed lines with code evidence, and duplicates of existing comments are dropped.
- Polish comments with `humanizer` and a light `caveman` pass; edit, exclude, copy.
- Post selected comments after confirmation: inline when possible, otherwise a merge request comment. Duplicate and changed-head protection. Never approves or merges.
- Local bridge (`bridge/`) with a fixed tool list and per-user configuration.

Hardening and fixes before release:

- Headless `claude` runs in a bridge-owned empty folder holding a copy of only the skills that run needs, with `--setting-sources project` plus `disableAllHooks`, `--permission-mode dontAsk` and denied reads of `~/.config`, `~/.ssh` and the Claude config folder. Your own permission rules, hooks and other skills no longer load, so a steered model cannot read outside the fetched files or invoke an unrelated skill. Untrusted text is fenced in a per-run random tag, stripped until stable. More agent instruction files are never fetched.
- Posted-comment markers are HMAC-signed with a per-install key, so forged markers in other people's notes no longer hide findings. Duplicate detection also requires a nearby line or quoted evidence, and a lookalike note only hides a finding when the signed-in GitLab user wrote it; other lookalikes keep the finding and flag it (`possiblyCommented`). The signing key must be 64 hex characters or is regenerated.
- Quick actions are neutralized when the draft is built and when copied, including after invisible characters and inside fenced code (a `/` line there shows as `&#47;`, because list-nested fences cannot be trusted). `@` stays literal in closed fences and indented code.
- The page shows which Claude account will review and the bridge refuses when signed out (`claude_not_signed_in`). Damaged state files are moved aside (`state_corrupt`). The bridge version comes from `package.json`.
- Skill discovery scans `~/.claude/skills` (or `$CLAUDE_CONFIG_DIR/skills`), `~/.agents/skills` and `~/.codex/skills`; the chosen skills are copied into the run, so any of them can load (verified with the real CLI). Skill names must match `^[a-z0-9][a-z0-9-]*$`.
- Evidence must match on identifier boundaries and not on comment-only lines; findings need a recommendation; `review_start` only runs caller-supplied skills that the current diff selects.
- Posted marks are scoped by GitLab host (state schema 2; old keys are ignored). Posting refuses with `scan_incomplete` when existing discussions were truncated, rejects repeated finding ids, and reports the mode actually attempted when a send fails.
- Page: changing the GitLab host clears the list, drafts and plans; Review checked skips merge requests with no applicable skill instead of sending an empty skills list; focus moves to the result after posting or a failed review; real stage names are shown; non-merge-request links in the manual box are counted as ignored.
- Humanize runs whichever of `humanizer` and `caveman` is installed, keeps the original text and offers Restore original.
- Slack: undated messages no longer bypass a date range. Links: `http` and `https` are one link, markdown and Slack formatting around a link is stripped, `-/blob/.../merge_requests/N` is not a merge request.
- Page: Review checked cannot start a review twice and respects the assignee filter; evidence is visible for every finding; focus is kept after re-rendering; Retry post asks for confirmation again; clearer error and status text.
