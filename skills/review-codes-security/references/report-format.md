# Report format

Lead with the verdict and what the reader must decide. Tone follows `$human-readable-response`. Secret values never appear: use type, location and scanner location fingerprint.

## Sections

1. **Executive summary**: verdict (PASS / PASS WITH WARNINGS / FAIL), release gate (CLEAR / BLOCKED), reason in a paragraph, counts by severity and by Confirmed vs Potential, exposure assumed, actions needed now (rotations first).
2. **Review scope**: project type and stack, repo and commit, areas in scope, N/A with reason, areas out of access.
3. **Findings**, ordered by severity, Confirmed before Potential.
4. **Automated verification results**: tool, version, command, outcome, hits validated vs dismissed with reason.
5. **Unverified items and limitations**: tools missing, areas not examined, environments not available, what PASS does not cover.
6. **Final verdict** with the rule that produced it.

## Finding block

```
S<n>  Severity: <Critical|High|Medium|Low|Info>   Status: <Confirmed|Potential>
Area: <secrets | dependency | authn/authz | injection | XSS | CSRF | SSRF | integration | data | config | CI/CD | artifact>
Location: <file:line | commit | artifact path>   (never the value)
Evidence: <the code path or probe result; for secrets: type and scanner location fingerprint, never a hash of the value>
Precondition (Potential only): <what must be true for it to be exploitable>
Impact: <what an attacker gains, in this project's exposure>
Recommendation: <smallest fix; for secrets: rotate first, then remove, then history decision for the owner>
```

## Example (synthetic)

```
Verdict: FAIL
S1  Severity: Critical   Status: Confirmed
Area: secrets
Location: git history commit 3f2a9c1, config/dev.env:4 (removed in a later commit)
Evidence: gitleaks rule "generic-api-key", scanner fingerprint "3f2a9c1:config/dev.env:generic-api-key:4"; value not shown
Impact: repository is going public, so the key is readable by anyone.
Recommendation: rotate the key now; then decide with the owner whether to rewrite history.

S2  Severity: Medium   Status: Potential
Area: SSRF
Location: src/proxy.ts:42
Evidence: url taken from query and fetched server-side without an allowlist
Precondition: the service can reach internal addresses from its network
Impact: internal metadata endpoints could be read
Recommendation: allowlist hosts; block link-local and private ranges
```
