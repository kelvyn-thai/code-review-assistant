# Evolving the rule set

After every review that surfaces an architectural issue, decide whether it is a **reusable engineering principle** before adding it.

## Promote a finding only if

1. It is not already covered by FR-001–016 (extend that rule's exceptions or example instead).
2. It would apply to other features, not only this one's data model or naming.
3. It has a clear rationale, a bad/good pair, and a real exception.
4. The user confirmed it, or it repeats across two or more reviews.

Single-feature facts (a cache value, a store name, a domain term) stay out. Examples must be generic.

## How to add

1. Pick the category file in `references/`; add the next free ID (`FR-017`, …) in the same shape as its neighbors: problem, rationale, bad, good, exceptions, questions, severity.
2. Add the ID to the rule index in `SKILL.md` (and the category row if new).
3. Update the Rule index only; keep `SKILL.md` under 100 lines.
4. Report the new rule in the review's "candidate new rule" line so the user can confirm it.
