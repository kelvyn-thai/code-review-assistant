# Install this Artifact app with Claude

This archive is a prebuilt release. Do not rebuild, rewrite, or regenerate the application.

1. Verify the ZIP against the separately downloaded `SHA256SUMS`. Extract it and confirm `version.json` `release` matches the release tag.
2. Publish `index.html` and every file under `src/` as a new **private** Claude Artifact, with `index.html` as the entry. Do not publish this file, `version.json` or `capabilities.json` as app files.
3. Declare the complete object from `capabilities.json` after the first publish. Each `server` must equal the connector's display name in your account; change it if yours differs.
4. Return the private link. Do not share it or make it public.
5. Ask the user to open it and approve connector access. Claude must not approve consent or enter credentials for the user.

If this environment has no Artifact publishing tool, stop and say so. Do not claim success.
