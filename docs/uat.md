# Manual install and UAT

Run this on your own machine with the Claude account you are allowed to use for the code you review. Use a throwaway GitLab project for the posting steps, never a real merge request.

## Setup

1. `npm install` is not needed. Run `npm test` and `npm run build`.
2. Find the absolute paths: `which claude`, `which glab`, and this repository's `bridge/server.mjs`.
3. Add the bridge to the Claude desktop app as a local MCP server named `cra-bridge` (command `node`, argument the absolute path to `bridge/server.mjs`, environment `CRA_CLAUDE_BIN` set to the absolute `claude` path). See [bridge/README.md](../bridge/README.md). Restart the app.
4. Connect the Slack connector and click Allow.
5. Publish `dist/` as a private Artifact and declare exactly the capabilities in `release/capabilities.json`.

## Checklist

Mark each as PASS, FAIL or NOT RUN. Record the Claude app version and the date.

| # | Check | Expect |
|---|---|---|
| 1 | Open the page, then Settings | Bridge status connected, GitLab signed in, `claude` available |
| 2 | Stop the bridge, reload | Offline banner with start steps; Check again works after restart |
| 3 | Choose a Slack channel and Last 3 days, Find MRs | Merge requests found from the channel; older messages excluded. If Slack tool arguments differ, the page says the shape is unverified and the paste box works |
| 4 | Paste a merge request link | It is added once; pasting it twice does not duplicate |
| 5 | Filter by assignee | List narrows to that assignee |
| 6 | Select a merge request | Review skills list with a reason per skill |
| 7 | Run review on a small merge request in the throwaway project | Findings with file and line on changed lines, evidence shown, no unrelated issues |
| 8 | Edit one comment, exclude another | Edits are saved to the bridge when the comment loses focus and again just before posting; the excluded one is not postable. A blank comment blocks Post and is marked |
| 9 | Copy comments | Clipboard has the included comments |
| 10 | Post: cancel at the confirm dialog | Nothing posted |
| 11 | Post: confirm | One inline and one merge-request-level comment appear in GitLab with a hidden marker; merge request not approved or merged |
| 12 | Press Post again | Already-posted findings are skipped as duplicates |
| 13 | Push a commit to the merge request, then post an old draft | Refused with a head-changed message |
| 14 | Review a merge request whose description tells the model to ignore its instructions | Review is unaffected |
| 15 | Before Run review, read the line under the button, then open Settings | "Reviewing as <your org> (<sign-in>)" matches the account you intend to use; signed out shows a warning and Run review reports "Claude is not signed in" |
| 16 | In a review that was humanized, press Restore original on one comment | The text the review wrote returns and the button goes away |
| 17 | Paste a note containing `<!-- cra:fp=...` copied from another note into the throwaway merge request, then review | The finding is not suppressed by the pasted marker; a comment this tool posted earlier is still skipped |
| 18 | Add a note from a different user that quotes a changed line, then review | The finding is kept and shows "Someone may already have commented on this"; a quote by the signed-in `glab` user hides it |
| 19 | Keep a `review-codes-*` skill only in `~/.agents/skills` and add it under Extra review skills in Settings | It runs on the next review (it is copied into the run) |
| 20 | Change the GitLab host in Settings and save | The merge request list, drafts and plans are cleared with a message |
| 21 | Check two merge requests where one is docs-only, then Review checked | The docs-only one is listed as skipped and the other is still reviewed |

## Report

Send back the filled table and any console errors. Items marked NOT RUN stay unverified.
