import fs from 'node:fs';
import path from 'node:path';
import { CliError, EXIT } from './util.mjs';

export function readCapabilities(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'capabilities.json'), 'utf8'));
  } catch {
    throw new CliError(EXIT.REFUSED, `capabilities.json was not found in ${root}. Run this from a release package or an installed copy.`);
  }
}

export function artifactPrompt({ artifactDir, capabilities }) {
  return `You have Claude Artifact tools. Publish the Code Review Assistant page as a PRIVATE Artifact for me. Follow these steps exactly.

1. Read the files in ${artifactDir} . Publish index.html (the entry) and every file under its src/ folder as a new private Artifact titled "Code Review Assistant". Do not publish ARTIFACT-SETUP.md or anything else. Do not rebuild, rewrite or "improve" the files.

2. After the first publish, declare this complete capabilities object:

${JSON.stringify(capabilities, null, 2)}

   - The "server" value "Slack" must equal the display name of the Slack connector in MY account. If you cannot tell what it is called, ask me and wait. Change the value if mine differs.
   - The "host:cra-bridge" entry refers to my local MCP server "cra-bridge". It is UNVERIFIED that the Artifact reaches that server under this name. If the declaration is refused or the name does not match, report the exact error and stop. Do not invent a workaround.

3. Return the private link. Never share the Artifact, never make it public, never publish it to the web.

4. Tell me to open the link and click Allow on the connector consent prompt. You must not click Allow, approve consent, sign in, or enter any credential or token for me.

5. Do not claim the page works. Say what you published and declared, and say that I still need to open the page, open Settings and check that the bridge shows as connected.

If you have no Artifact publishing tool in this environment, stop and say so. Do not claim success.
`;
}

export function artifactSetupMarkdown({ artifactDir, capabilities }) {
  return `# Artifact setup (manual steps)

The installer put the bridge on this machine and registered it with Claude Desktop. Publishing the page and approving connectors cannot be done by a script. They need Claude with Artifact tools and your own click.

## What is automated, what is not

| Step | Who |
|---|---|
| Copy the bridge, register \`cra-bridge\` in the Claude Desktop config | the installer (done) |
| Restart Claude Desktop | you |
| Publish the page as a private Artifact and declare its capabilities | Claude, with Artifact tools, from the prompt below |
| Click Allow on the connector consent prompt | you |
| Connect the Slack connector in Claude | you |
| Check Settings in the page shows the bridge as connected | you |

## Steps

1. Quit and reopen Claude Desktop so it loads the bridge.
2. Open a Claude conversation that has Artifact tools and paste the prompt below.
3. Open the private link Claude returns and click Allow when asked.
4. Open Settings in the page. The bridge, GitLab and Claude status should show as connected.

This folder holds exactly the files to publish: \`index.html\` and \`src/\`.

## Prompt to paste

\`\`\`text
${artifactPrompt({ artifactDir, capabilities })}\`\`\`

Nothing here proves the page works. Whether an Artifact reaches the bridge as \`host:cra-bridge\` is UNVERIFIED until you try it.
`;
}

export function artifactGuide({ artifactDir }) {
  return [
    'Next steps (the installer cannot do these for you):',
    '  1. Quit and reopen Claude Desktop so it loads the bridge.',
    '  2. Connect the Slack connector in Claude if you have not yet.',
    `  3. Publish the page: run \`node ${path.join(path.dirname(artifactDir), 'installer', 'cra.mjs')} artifact-prompt\`, paste the output into Claude (with Artifact tools). It publishes a private Artifact from ${artifactDir}.`,
    '  4. Open the private link Claude returns and click Allow on the connector consent. Nobody can click this for you.',
    '  5. Open Settings in the page: the bridge should show as connected. Then run `doctor` again.',
    'Why: a script cannot publish Artifacts or grant connector consent. Until you do, nothing here proves the page works.'
  ].join('\n');
}
