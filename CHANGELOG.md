# Changelog

## [0.1.0]

First release.

- Find GitLab merge requests from a Slack channel or pasted links, with date range and assignee filters and deduplication.
- Select one merge request, see the review skills chosen for its changed files and why.
- Review the real diff with installed `review-codes-*` skills; findings are anchored to changed lines with code evidence, and duplicates of existing comments are dropped.
- Polish comments with `humanizer` and a light `caveman` pass; edit, exclude, copy.
- Post selected comments after confirmation: inline when possible, otherwise a merge request comment. Duplicate and changed-head protection. Never approves or merges.
- Local bridge (`bridge/`) with a fixed tool list and per-user configuration.
