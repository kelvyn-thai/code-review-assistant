# Scope by stack

Pick rows that match what the project is and ships. Every unselected area is recorded N/A with a reason, not silently dropped.

| Project type | Add to the base review |
|---|---|
| Static page or browser-only app | Secrets in bundle and sourcemaps, third-party scripts and SRI, DOM XSS sinks (`innerHTML`, `eval`, `postMessage`), storage of tokens in `localStorage`, CSP, no remote code |
| React / Next.js / SSR web app | `NEXT_PUBLIC_*` and other client-exposed env, server actions and route handlers as public endpoints (authz per handler), `dangerouslySetInnerHTML`, cookie flags, CSRF on mutations, open redirects, image/remote-pattern config, middleware auth bypass, headers in config |
| BFF / API gateway | Authn at the edge, forwarded identity trust, SSRF in proxying, header and path forwarding, error leakage, rate limiting, CORS |
| Node, Python, Go, Java, .NET backend | Authn/authz per route, object-level access, input validation, ORM raw queries, command and template injection, deserialization, file handling, secrets loading, logging of sensitive data, debug modes |
| Multi-tenant system | Tenant id source of truth, query scoping, cache keys, background jobs, exports, cross-tenant object references |
| Library or SDK | Public API misuse, unsafe defaults, supply chain of its own deps, install scripts, published file list (`files`, `.npmignore`) excluding secrets and tests |
| CLI or desktop app | Shell and path injection, temp files, update channel integrity, credential storage |
| MCP server or agent tool | Tool permission scope, argument validation, prompt-injection paths from tool output, SSRF and file-read tools, token passthrough, auth on remote transports, secrets in tool config |
| Mobile app | Keystore use, deep links, WebView settings, certificate pinning decisions, secrets in the binary, backup flags |
| Container / Kubernetes / IaC | Base image and user, secrets in layers and env, exposed ports, privileged settings, RBAC, network policy, public buckets, Terraform state |
| CI/CD (GitHub Actions, GitLab CI, other) | Token permissions, `pull_request_target` and untrusted checkout, script injection through `${{ }}` of untrusted fields, unpinned third-party actions, secrets in logs and artifacts, self-hosted runners, release signing and provenance |
| Release artifact | Contents of `dist/`, zip, package tarball or image: secrets, sourcemaps, `.git`, test fixtures, internal URLs, debug builds |

## Always in scope

Secrets and sensitive data (tree, history, artifacts), dependency vulnerabilities and supply chain, authentication and authorization where the project has users or an API, logging of sensitive data, security-relevant configuration, CI/CD when present.

## Exposure changes severity

A public repository makes every secret ever committed a live exposure. An internet-facing service raises unauthenticated issues. An internal tool lowers some but not secrets. State the exposure assumed in the report.
