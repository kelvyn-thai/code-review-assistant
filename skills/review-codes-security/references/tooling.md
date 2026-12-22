# Tooling

Prefer what is already installed or what the project's CI uses. Check `--help` for the installed version, since flags change. Install nothing, and send no repository content to a hosted service, without the user's approval. Sending only the dependency list to public advisory databases (`npm audit`, `osv-scanner`) is allowed; sending source is not. Record tool, version, command and outcome in the report. A missing tool is a limitation with a manual fallback, not a skipped area.

## Secrets

| Task | Command (adjust to version) | Safety |
|---|---|---|
| Git history, all refs | first `git rev-parse --is-shallow-repository` must print `false` (else `git fetch --unshallow`, or mark history Unverified); then `gitleaks git --redact --no-banner -v .` | `--redact` hides values in output; a shallow clone gives a false clean |
| Working tree | `gitleaks dir --redact --no-banner -v .` | same |
| Release artifacts | unpack the zip or package into a scratch dir, then `gitleaks dir --redact` on it; `docker save` then scan layers | scratch dir outside the repo, deleted after |
| Manual fallback (no scanner) | `git grep -lIE --untracked --no-exclude-standard '<key-prefix regex>'` and `git log --all -S'<prefix>' --format=%h --name-only` | file names and commit ids only; never `-n`, `-p` or `-o`, which print the value |

Add `--report-format json --report-path <scratch>` only if the file is kept out of the repo and never quoted. Tool-specific allowlists and baselines hide findings: report their use.

## Dependencies

| Ecosystem | Command |
|---|---|
| npm / pnpm / Yarn | `npm audit --omit=dev`, `pnpm audit --prod`, `yarn npm audit --environment production` |
| Multi-ecosystem | `osv-scanner scan source -r .` (older versions: `osv-scanner -r .`) |
| Python | `pip-audit` |
| Rust / Go | `cargo audit`, `govulncheck ./...` |
| Containers and IaC | `trivy fs --scanners vuln,secret,misconfig .`, `trivy image <ref>` |

Judge each advisory by whether the vulnerable code is reachable and exposed here; "audit reports N" is not a finding count. Check lockfile committed, integrity hashes present, no `git+`/URL/`latest` dependencies, install scripts of new or odd packages, and registry config (`.npmrc`, `pip.conf`) for tokens.

## Code and config

`semgrep scan --metrics=off --config <ruleset>` with a local or pinned ruleset (avoid `--config auto` unless the user accepts the rule fetch). Language linters with security rules (bandit, gosec, eslint-plugin-security) when the project has them. For workflows: `actionlint`, `zizmor .github/workflows`. Headers and cookies: inspect framework config; probe a local or authorized dev server with `curl -sI` only.

## Not allowed

Active scanners (ZAP active scan, sqlmap, nikto, nmap beyond localhost), credential stuffing, exploit frameworks, and anything against production or third-party hosts.
