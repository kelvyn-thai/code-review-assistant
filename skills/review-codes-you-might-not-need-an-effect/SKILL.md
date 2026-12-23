---
name: review-codes-you-might-not-need-an-effect
description: Reviews and refactors React useEffect usage — removes Effects that derive state, reset state, relay user actions, chain setState calls, or notify parents, and keeps Effects only for synchronizing with external systems. Use when code has a useEffect that calls setState, "action → setState → useEffect → more setState" cascades, a fire-and-forget request plus a listener effect, props mirrored into state, state reset on prop change, onChange fired from an effect, a POST or notification sent from an effect, manual browser-API subscriptions, or the user asks "do I need this useEffect", "remove useEffect", "effect cascade", "derived state", "you might not need an effect".
---

# You Might Not Need an Effect

## Invocation

- Canonical: `$review-codes-you-might-not-need-an-effect`
- Source: [react.dev — You Might Not Need an Effect](https://react.dev/learn/you-might-not-need-an-effect), condensed. Bad/good code: [references/examples.md](references/examples.md).
- License: adapted from "You Might Not Need an Effect", react.dev, by the React documentation authors, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); condensed and modified.
- Example: `Use $review-codes-you-might-not-need-an-effect to review the useEffects in this component. Preserve behavior and say which Effects stay.`
- Ask for the component and its callers if not available. Review-only requests do not authorize edits.

## Goal

An Effect synchronizes React with an **external system**. No external system, no Effect. Replace `action → setState → useEffect → more setState` with `action → do the work in the action`.

## Procedure

1. List every `useEffect` in scope. For each, ask **why does this code run?**
   - A value can be computed from props/state → compute during render.
   - The user did something → event handler (or one shared action function).
   - The component was displayed, or an external stream changed → Effect (keep).
2. Classify with the table below. Rewrite the first two kinds; keep and harden the third.
3. Before moving logic out of an Effect, list every path that relied on it (mount, restore, deep link, picker). Each path must call the same action, or behavior silently drops.
4. Report per Effect: removed / kept, the reason, and the new owner of the logic.

## Decision table

| Smell | Replace with | Example |
|---|---|---|
| `useEffect(() => setX(f(a, b)), [a, b])` | compute in render; `useMemo` only if measured slow | 1 |
| reset all state when an id prop changes | `key={id}` on the child | 2 |
| adjust one piece of state when a prop changes | store the id, derive the object; else set during render behind a `prev !== next` guard | 3 |
| effect reacts to state a handler just set (notify, POST, navigate) | shared function called from each handler | 4 |
| state → effect → state → effect chain | one handler computes all next state; derive the rest | 5 |
| fire request, then a second effect hydrates from the stored result | `await` in the same action, handle the result there | 6 |
| selection sets state, effect resets form / writes derived fields | one `selectX` action does every write | 7 |
| effect calls `onChange(state)` | call it in the same handler, or lift state up | 8 |
| child fetches, effect pushes data to parent | parent fetches, passes data down | 9 |
| hand-rolled `addEventListener` + `setState` | `useSyncExternalStore` | 10 |
| `[]` effect for one-time app init | module scope, or a guarded flag | 11 |

## Keep the Effect when

- Syncing a non-React system: DOM/widget API, timer, socket, subscription, analytics on display.
- Fetching keyed to current inputs (query, route, id) — add a stale guard or abort in cleanup; prefer the framework or existing data library when the repo has one.
- Mirroring a stream into external storage (form `watch` → session draft). Different bucket from derivation; say so in the report and leave it (Example 12).
- Next state depends on an external result at each step (dependent dropdowns that each fetch).

## Rewrite rules

- No `setState` in an Effect whose only job is computing from props or state.
- The handler that starts work finishes it. Never set a flag for an Effect to pick up later.
- Never silence `react-hooks/exhaustive-deps`, add a "ran once" ref, or mirror state into a ref to hide an Effect. Fix the design.
- Effects tolerate Strict Mode double-run and remount; clean up everything they start.
- Keep behavior identical: same triggers, same order, same number of writes. Refactor is not a feature change.

## Review checklist

- [ ] Every remaining Effect names its external system.
- [ ] No derived value stored in state; no `useEffect` + `setState` pair computing it.
- [ ] No Effect fires because a handler changed state.
- [ ] No state-to-state chain; each user action produces its writes in one place.
- [ ] No parent callback called from an Effect watching child state.
- [ ] Fetching Effects clean up stale responses.
- [ ] Every former trigger path (mount, restore, deep link, picker) still reaches the new action.
- [ ] Removed Effects listed with the reason; kept Effects listed with the reason.

## Related

- `$review-codes-react-hook-single-responsibility` — when the Effect you keep sits inside a hook that mixes bridge, domain writes, and UI.

## Adoption

Skills here are linked flat (`.claude/skills/<name>`), so `$review-codes-you-might-not-need-an-effect` resolves in Claude, Cursor and Codex hosts.
