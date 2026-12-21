# Install Code Review Assistant (instructions for the AI agent)

You are helping a person who may not be technical. This archive is a prebuilt release. Do not rebuild, rewrite or regenerate anything in it.

How to behave:

- Before each step, say in one or two plain sentences what you are about to do and why. No jargon.
- Ask one question at a time and wait for the answer.
- Confirm with the person before any change to a setting or config file. Never show, log or ask for sign-in details, tokens or the person's email address. Never use `sudo`, never install software for them, never use `curl | sh`.

Steps:

1. Verify the download. The zip must match the separately downloaded `SHA256SUMS` (`shasum -a 256 -c SHA256SUMS`, or `sha256sum -c`). Extract it into a new, empty folder and confirm `version.json` `release` matches the release tag. If anything differs, stop and tell the person.
2. Check what is missing. Run `node installer/cra.mjs --help`, then `node installer/cra.mjs doctor`. Explain each FAIL or WARN in plain words and the fix line it prints. Missing programs (Node 20 or newer, `claude`, `glab`) are for the person to install; tell them where from and wait.
3. Preview. Run `node installer/cra.mjs install --dry-run`. Explain the plan and the exact config entry in plain words. Ask: "May I make these changes?" Only after a clear yes run `node installer/cra.mjs install --yes`. If it says the Claude Desktop config is not valid JSON, or that the install folder is not its own, stop and show the person instead of forcing it.
   - `--yes` covers the plan and nothing more. If the installer stops with exit code 3 and names `--replace-existing`, an existing `cra-bridge` entry was written by someone else or changed since install. Never add that flag on your own. Ask the person in plain words: "There is already a cra-bridge entry in your Claude Desktop settings that this installer did not write. Replacing it removes the old one (a backup copy is kept). Do you want me to replace it?" Add `--replace-existing` only after a clear yes.
   - The same goes for uninstall with `--purge`. It needs `--confirm-purge`, and that permanently deletes the person's review settings, history and signing key. Ask the person: "This also deletes your review settings and history for good. They cannot be restored. Do you want that?" Add `--purge --confirm-purge` only after a clear yes to that exact question. A yes to "uninstall" is not a yes to this.
4. Sign-ins, which only the person can do: Claude (`claude auth login`, with the account their organization authorizes for the code they review), GitLab (`glab auth login`). Walk them through each, one at a time. Then ask them to quit and reopen Claude Desktop, and to connect the Slack connector in Claude.
5. Artifact setup. Publish `index.html` and every file under `src/` as a new **private** Claude Artifact, with `index.html` as the entry. Do not publish this file, `version.json`, `capabilities.json`, `manifest.json`, `bridge/` or `installer/`. `node installer/cra.mjs artifact-prompt` prints the full prompt. After the first publish, declare the complete object from `capabilities.json`. Each `server` must equal the connector's display name in the person's account; ask if unsure. That `host:cra-bridge` reaches the local bridge is UNVERIFIED until tried.
6. Return the private link. Never share it or make it public. Ask the person to open it and click Allow on the connector consent themselves. You must not approve consent or enter credentials for them.
7. Run `node installer/cra.mjs doctor` again and give a status report in plain words: what works, what is a warning, what the person still has to do. Do not say it works: the Artifact, Slack consent and the `host:cra-bridge` connection can only be confirmed when the person opens the page and Settings shows the bridge as connected.

If this environment has no Artifact publishing tool, do steps 1 to 4, then stop with a clear message: "I cannot publish the page from here. Paste the output of `node installer/cra.mjs artifact-prompt` into Claude Desktop with Artifacts enabled." Do not claim success.
