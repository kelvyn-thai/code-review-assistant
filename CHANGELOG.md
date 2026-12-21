# Changelog

## [0.1.0]

First release.

- Find GitLab merge requests from a Slack channel or pasted links, with date range and assignee filters and deduplication.
- Select one merge request, see the review skills chosen for its changed files and why.
- Review the real diff with installed `review-codes-*` skills; findings are anchored to changed lines with code evidence, and duplicates of existing comments are dropped.
- Polish comments with `humanizer` and a light `caveman` pass; edit, exclude, copy.
- Post selected comments after confirmation: inline when possible, otherwise a merge request comment. Duplicate and changed-head protection. Never approves or merges.
- Local bridge (`bridge/`) with a fixed tool list and per-user configuration.

Hardening and fixes before release:

- Headless `claude` runs with `--setting-sources user` plus `disableAllHooks` (project-only could not see user skills), `--permission-mode dontAsk` and denied reads of `~/.config`, `~/.ssh` and the Claude config folder. Untrusted text is fenced in a per-run random tag, stripped until stable. More agent instruction files are never fetched.
- Posted-comment markers are HMAC-signed with a per-install key, so forged markers in other people's notes no longer hide findings. Duplicate detection also requires a nearby line or quoted evidence.
- Quick actions are neutralized when the draft is built and when copied, including after invisible characters; fenced code is left intact.
- The page shows which Claude account will review and the bridge refuses when signed out (`claude_not_signed_in`). Damaged state files are moved aside (`state_corrupt`). The bridge version comes from `package.json`.
- Skill discovery only counts skills in the Claude skills folder, because a headless run cannot load skills that only live in `~/.agents` or `~/.codex` (found in the live smoke: `caveman` was listed but "Unknown skill" at run time).
- Humanize runs whichever of `humanizer` and `caveman` is installed, keeps the original text and offers Restore original.
- Slack: undated messages no longer bypass a date range. Links: `http` and `https` are one link, markdown and Slack formatting around a link is stripped, `-/blob/.../merge_requests/N` is not a merge request.
- Page: Review checked cannot start a review twice and respects the assignee filter; evidence is visible for every finding; focus is kept after re-rendering; Retry post asks for confirmation again; clearer error and status text.
