# Validation and error handling (FR-012–013)

## FR-012 Avoid redundant validation across layers

**Problem.** Frontend, BFF and the downstream service each maintain the same business rules.
**Rationale.** Rules drift apart; the BFF becomes a second domain service.

```ts
// Bad: BFF re-implements downstream business rules
if (amount < 0) throw new Error('Invalid amount');
if (documents.length > 5) throw new Error('Too many documents');
```
```ts
// Good
// BFF: contract, authn/authz, trust boundary
const payload = validateRequestContract(request);
return orderService.createOrder(payload);
// Domain service: authoritative business rules
validateOrderBusinessRules(payload);
```

| Layer | Responsibility |
|---|---|
| Frontend | User feedback, form validation |
| BFF | Request contract, authentication, authorization, trust boundary |
| Domain service | Authoritative business rules |
| Database | Integrity constraints |

**Exceptions.** Security-boundary validation and UX validation may legitimately repeat. Related skill: `$review-codes-bff-redundant-validation`.
**Questions.** Which layer is authoritative for this rule? Is the copy for security/UX, or just habit? Who updates the copies when the rule changes?
**Severity.** MAJOR when copies already disagree or a changed rule needs edits in 3 layers; MINOR for harmless duplicates.

## FR-013 Centralize API error handling

**Problem.** Each component parses API errors, opens its own dialog and defines its own fallback message.
**Rationale.** Inconsistent messages, duplicated parsing, double dialogs when a global handler also fires.

```ts
// Bad (repeated in many components)
try { await saveDraft(); }
catch (e) { dialog.open({ title: 'Error', message: e.response?.data?.message }); }
```
```ts
// Good: domain exceptions local, the rest shared
try { await saveDraft(); }
catch (e) {
  if (classifyOrderError(e) === OrderError.DraftLimit) { markServerCapHit(); return; }
  handleApiError(e);
}
```
**Exceptions.** A flow that must show its own inline error.
**Questions.** Does a global handler already show a dialog for this? Could the user see the error twice or never? Does a new provider/dialog manager duplicate the shared handler?
**Severity.** MAJOR for duplicate or swallowed errors on a business path; MINOR for inconsistent fallback text.
