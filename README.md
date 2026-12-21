# Code Review Assistant

Find GitLab merge requests that were shared in a Slack channel, review them with your own installed `review-codes-*` skills, tidy the comments, and post the ones you choose to GitLab. Nothing is posted, approved or merged without your explicit confirmation.

![Review draft](docs/screenshots/01-desktop-draft.png)

The screenshots use synthetic data.

## How it works

A Claude Artifact page is the interface. A small local bridge runs on your machine and does the work that a web page cannot do: it calls `glab` and starts headless Claude with your skills. Slack is read through your own claude.ai connector. See [docs/architecture.md](docs/architecture.md).

1. Pick a Slack channel, a date range and an assignee, then press **Find MRs**. Or paste merge request links.
2. Select a merge request. The page shows which review skills apply to its changed files, and why.
3. **Run review** reviews the real diff. Findings carry a severity, file and line, the issue, a recommendation and the code as evidence. Findings that are not on changed lines, or that repeat an existing MR comment, are dropped.
4. Edit, exclude or select comments. Suggestions are collapsed by default.
5. **Copy comments**, or **Post** after a confirmation step. Inline comments are used when the line is in the diff, otherwise a merge request comment. Re-posting the same finding is blocked.

## Requirements

- Node 20 or newer
- `glab` (the GitLab CLI) signed in to your GitLab host (`glab auth login`)
- Claude Code (`claude`) signed in to the Claude account you are allowed to use for the code you review
- The `review-codes-*` skills you want to use, plus `humanizer` and `caveman` for comment polishing (all optional; missing ones are reported)
- A Claude plan that supports Artifacts, the Slack connector and local MCP servers in the Claude desktop app

## Install

1. Clone this repository and run `npm test`.
2. Register the bridge as a local MCP server named `cra-bridge` in the Claude desktop app. The steps and environment variables are in [bridge/README.md](bridge/README.md).
3. Connect the Slack connector in Claude and approve it.
4. Publish `dist/` as an Artifact (`npm run build` first) and declare the capabilities listed in `release/capabilities.json`. Details: [docs/uat.md](docs/uat.md).
5. Open **Settings** in the page and check that the bridge shows as connected.

Configuration is yours alone: the bridge keeps it in `~/.config/code-review-assistant/`, and the page keeps preferences in your own per-user Artifact storage. There are no organization defaults in this repository.

## Security model

- The page never holds credentials. GitLab sign-in stays in `glab`.
- The bridge exposes a fixed set of tools. It has no shell tool and no approve or merge code path.
- Merge request text and code are treated as untrusted input and cannot change review instructions.
- The review model gets a stripped environment and read access to a temporary folder only.
- The bridge posts only the draft it stored, after `confirm` and a check that the merge request has not changed.

## Commands

- `npm test`, `npm run build`
- `npm run demo` serves the page with a fake runtime and synthetic data
- `node scripts/package-release.mjs --validate-only`, `./scripts/scan-release.sh`, `npm run check:capabilities`

## Status

Version 0.1.0. Verified with automated tests and a fake-runtime demo in a real browser. The bridge was started once against a real `glab` and `claude` for a read-only status check; no real merge request was reviewed or posted to. The live Artifact path (`host:cra-bridge`, the Slack tool shapes) still needs a person to run [docs/uat.md](docs/uat.md); until then it is unverified.

A push to this repository does not change a published Artifact. Update the Artifact in place with the files from `dist/`.

## Limits

- Slack thread replies are not read, only channel messages. Reading stops after a fixed number of pages and the page says so.
- Findings must sit on changed lines. Comments about deleted code or missing files are not produced in v0.1.0.
- Comments are posted as discussions on the merge request. GitLab quick actions in comment text (lines starting with `/`) are neutralised before posting.

Not affiliated with or endorsed by Anthropic, Slack or GitLab. Product names belong to their owners.

## Security reports

See [SECURITY.md](SECURITY.md).

## License

No license has been chosen yet.
