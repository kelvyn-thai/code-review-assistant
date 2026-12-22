#!/bin/sh
# Release hygiene scan over tracked and untracked (non-ignored) text files. Exit 1 on any hit.
cd "$(dirname "$0")/.." || exit 2
if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "release scan requires git and a working tree" >&2
  exit 2
fi
fail=0
scan() { # name, pattern, [exclude-regex]
  raw=$(git grep -InIE -i --untracked --exclude-standard "$2" -- . ':!scripts/scan-release.sh')
  rc=$?
  if [ "$rc" -gt 1 ]; then echo "ERROR [$1]: git grep failed (exit $rc), so this scan proved nothing" >&2; fail=1; return; fi
  out=$(printf '%s' "$raw" | { if [ -n "$3" ]; then grep -vE "$3"; else cat; fi; })
  if [ -n "$out" ]; then echo "HIT [$1]"; echo "$out"; fail=1; else echo "clean [$1]"; fi
}
scan secrets '(api[_-]?key|secret|passw(or)?d|bearer |xox[abprs]-|ghp_|sk-[A-Za-z0-9]{10}|AKIA[0-9A-Z]{12}|BEGIN [A-Z ]*PRIVATE KEY)' '^skills/review-codes-(security|frontend-engineering)/'
# The bundled review skills talk about secrets by design; every other scan still covers them.
scan non-example-emails '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}' '@example\.com'
scan urls 'https?://' 'example\.com|127\.0\.0\.1|localhost|www\.w3\.org|nodejs\.org|git-scm\.com|support\.claude\.com|code\.claude\.com|github\.com|gitlab\.com/gitlab-org/cli|release-assets\.githubusercontent\.com|react\.dev'
scan real-uuids '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' '00000000-0000-0000-0000-00000000000'
# Organisation-specific terms stay out of the repo: one extended-regex alternation in .scan-denylist (git-ignored) or $SCAN_DENYLIST, e.g. name1|name2
deny=${SCAN_DENYLIST:-$(cat .scan-denylist 2>/dev/null)}
if [ -n "$deny" ]; then scan denylist "($deny)"; else echo "skipped [denylist] (no .scan-denylist)"; fi
exit $fail
