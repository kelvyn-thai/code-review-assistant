# Security

Report a vulnerability privately through GitHub's "Report a vulnerability" option on the repository's Security tab. Please do not open a public issue for it.

Areas that matter most for this project:

- Anything that lets a review run read files beyond the fetched merge request files, load your own skills, rules or hooks, or invoke a skill that was not selected.
- Anything that lets merge request text, code or comments change the review instructions, widen file or tool access, or reach credentials.
- Any way for the bridge to approve, merge or perform a GitLab write other than posting the stored, confirmed draft.
- Posted comment text that GitLab would treat as a command.

The bridge runs on your own machine with your own `glab` and Claude sign-ins. Review it before you run it.
