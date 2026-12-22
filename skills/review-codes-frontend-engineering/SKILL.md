---
name: review-codes-frontend-engineering
description: Independent architecture and engineering review of React/Next.js/TypeScript frontend work (React Hook Form, Zustand, TanStack Query, BFF) against 16 reusable principles — state ownership, UI/business-logic coupling, side-effect timing, retry/cancel/concurrency safety, validation layering, error handling, resource cleanup, over-engineering. Works on a technical design (solution/implementation plan) and on an implementation diff. Use when reviewing a frontend technical design or ticket plan, reviewing a frontend MR or diff, or the user says "frontend code review", "fe technical design review", "frontend engineering review", "review state ownership", "review my architecture", "is this design right". Passing tsc, lint and tests does not prove the architecture is right. Also triggers on "frontend-code-review", "fe-technical-design-review".
---

# Frontend Engineering Review

Judges whether the design is **appropriate**, not only whether it matches an approved plan or compiles. Rules are engineering preferences with exceptions, never absolute law.

## Invocation

- Canonical: `$review-codes-frontend-engineering` (Codex/shared); `/review-codes-frontend-engineering` (Claude, Cursor)
- Aliases: `frontend-code-review`, `fe-technical-design-review`, `frontend engineering review`
- Example: `Use $review-codes-frontend-engineering in design mode on solution/implementation/tickets/F2.md.` / `…in code mode on origin/main..HEAD.`
- Review-only: report findings, never edit implementation code unless the user asks. Implemented fixes return through `$pre-submit-quality-gate`.

## Modes

- **Design mode** — input is a technical design or ticket plan. No code exists: judge the proposed state owners, hooks, lifecycle and API orchestration; cite plan file and section as the location.
- **Code mode** — input is a diff or module. Read the changed files **and** the code they call and are called by; cite `file:line`.

## Procedure

1. Scope: list the changed/proposed units (containers, hooks, stores, mutations, BFF handlers). Missing input → ask once.
2. Trace each piece of data and each side effect end to end: owner, producer, who only forwards it, when it fires, what happens on retry, cancel, double click and partial failure.
3. Reuse check: does the repo already have the hook, store, util, query or component? Grep before accepting a new one.
4. Load only the reference for the categories the unit touches (table below), not the rest.
5. Report. A rule that does not apply or is satisfied produces no finding — never manufacture findings to fill the checklist.

## Rule index

| IDs | Category | Load |
|---|---|---|
| FR-001–003 | Component architecture, separation of concerns | [architecture.md](references/architecture.md) |
| FR-004–006 | State ownership and management | [state.md](references/state.md) |
| FR-007–008 | Business hooks and API orchestration | [hooks-api.md](references/hooks-api.md) |
| FR-009–011, 016 | Side effects and resource lifecycle | [lifecycle.md](references/lifecycle.md) |
| FR-012–013 | Validation and error handling | [validation-errors.md](references/validation-errors.md) |
| FR-014–015 | Simplicity, security, over-engineering | [simplicity-security.md](references/simplicity-security.md) |

Adding a rule after a new review: [references/evolving-rules.md](references/evolving-rules.md).

## Severity

- **BLOCKER** — security, data corruption, or a critical business defect.
- **MAJOR** — confirmed architectural, lifecycle or maintainability problem with material consequences.
- **MINOR** — localized improvement, limited impact.
- **SUGGESTION** — context-dependent alternative or preference.

Label each finding **confirmed** (traced in code/plan), **unverified risk** (plausible; name the check that settles it) or **preference**. Only confirmed findings may be MAJOR or BLOCKER. Rule files give per-rule severity guidance. Prefer the minimal correction over a broad refactor.

## Finding format

`[SEVERITY] FR-0xx <title> — <confirmed|unverified|preference>`
- Location: `file:line` (code) or plan file + section (design)
- Observed: what the code/plan does
- Problem: the concrete defect against the rule
- Impact: what breaks, for whom, when
- Fix: the smallest correction

## Do not

- Treat green tsc/lint/tests, or an approved plan, as proof of sound architecture.
- Apply a rule against its listed exceptions, or demand an abstraction for a single call site.
- Skip a confirmed vulnerability because it sits outside the feature's scope.
- Edit implementation code during a review-only request.

## Report

Verdict (pass / pass with findings / blocking), findings by severity, rules checked and found clean, unverified risks with the check for each, and any candidate new rule.
