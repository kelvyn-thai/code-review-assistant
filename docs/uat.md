# Manual install and UAT

Run this on your own machine with the Claude account you are allowed to use for the code you review. Use a throwaway GitLab project for the posting steps, never a real merge request.

## Setup

Quickest: follow Install in the README (`node installer/cra.mjs doctor`, then `install`). The manual route below is the developer path.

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
| 9 | With nothing ticked, look at Copy comments; tick two comments and press it | Disabled and reads `Copy comments (0)`; then `Copy comments (2)`, the clipboard has those two comments as Markdown, and the button reads `✓ Copied` for about two seconds or until the selection changes |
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
| 22 | On a real machine: `node installer/cra.mjs doctor` from the extracted release, then `install --dry-run`, then `install` | Prerequisites listed with PASS/WARN/FAIL; the plan names the exact config entry and backup; only `cra-bridge` is added; other servers in the Desktop config are unchanged |
| 23 | Restart Claude Desktop, then `node ~/.local/share/code-review-assistant/current/installer/cra.mjs doctor` | Handshake PASS with 12 tools; installed files match the manifest; Artifact and Slack consent shown as "cannot be checked from here" |
| 24 | Publish the page with `artifact-prompt`, click Allow, open Settings | Bridge shows connected. Record whether the Artifact reached the bridge as `host:cra-bridge` (UNVERIFIED until this passes) |
| 25 | `update --check`, then `update` against a real release | Asks before contacting GitHub; shows file names and sizes; verifies the checksum; keeps the previous version. `update --rollback` returns to it |
| 26 | `uninstall`, then `doctor` | Only the `cra-bridge` entry is removed; backup exists; review config and state remain; `doctor` says not installed |
| 27 | Pick Yesterday, then Find MRs; tick two rows | Only links posted yesterday are listed; the header reads total, shown and selected |
| 28 | Run a review and watch it | Stage, current skill and a counting clock; no approval dialog while it polls |
| 29 | Press Cancel review mid-run, allow it, then `ps axo pid,command \| grep "[c]laude -p"` | "Cancelled. Nothing was posted."; no model process and no `cra-job-*` folder left |
| 30 | Review an MR that two skills flag for one problem | One comment, short; merged detail shown only in the app; GitLab gets the comment alone |
| 31 | Find an MR from Slack, post all selected comments, confirm | Confirm dialog shows the Slack reply; afterwards one reply in that Slack thread mentions whoever shared the link in Slack, also when the GitLab author has another name; no general comment on the GitLab MR; row reads Reviewed |
| 32 | Reload the page and Find MRs again | The reviewed MR is hidden under Pending review and listed under Show: Reviewed with "Slack follow-up: sent"; no second Slack reply |
| 33 | Push a commit to that MR, Find MRs again | Row reads Updated and is back under Pending review |
| 34 | Decline the Slack send when Claude asks, then press Send Slack follow-up and allow it | First: "Slack follow-up not sent", GitLab comments not repeated. Second: one reply in the thread |
| 35 | Paste an MR link (not found through Slack) and post | No Slack reply, the page says there is no thread, nothing extra on GitLab |
| 36 | With a draft open and nothing ticked, press Export Markdown | The saved `.md` file holds every finding with MR details, file, line, issue, recommendation, evidence and the edited comment; nothing is posted and the row status does not change |
| 37 | Paste 50 merge request links and press Add | Ten rows a page with `1–10 of 50`; Previous is disabled on the first page and Next on the last; the list scrolls without moving the review pane |
| 38 | Tick rows on two pages and open a merge request, then change page and come back | `Review checked (n)` counts ticks on every page; the ticks and the open merge request are unchanged |
| 39 | Collapse the sidebar, reload, then use the rail's Slack button | A 48px rail with Slack, the three Show counts and Settings; still collapsed after reload on a wide window; the link box stays in view above the list; Slack opens the sidebar with focus in the channel field |
| 40 | Narrow the window below 1200px, open the sidebar, press Escape | The sidebar opens over the panes, and Tab cannot reach the list or the review behind it; Escape closes it and focus returns to its button |
| 41 | Narrow the window below 900px, open a merge request, press Back to list | One pane at a time; Back returns to the list on the same page with ticks kept |
| 42 | Open a merge request with a long title, branch, file path and comment at 768, 900, 1200 and 1440px | No horizontal scroll and nothing clipped; the header shows branches, author and assignees; Select all, Copy and Post stay in view while the draft scrolls |

## Report

Send back the filled table and any console errors. Items marked NOT RUN stay unverified.
