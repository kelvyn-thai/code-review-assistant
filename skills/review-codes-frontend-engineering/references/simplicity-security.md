# Simplicity, security and overengineering (FR-014–015)

## FR-014 Avoid speculative abstractions

**Problem.** A generic framework (factory, manager, strategy) solves one simple use case.
**Rationale.** More code to read and maintain with no current consumer; reuse should follow shared responsibility, not look-alike code.

```ts
// Bad
class OrderActionStrategyFactory { create(type: ActionType) { /* … */ } }
class OrderActionExecutionManager { /* … */ }
class OrderActionLifecycleManager { /* … */ }
```
```ts
// Good: plain hooks; extract only what is truly shared
const useOrderSaveDraft = () => { /* … */ };
const useOrderSubmit = () => { /* … */ };
const resolveOrderMediaIds = async (documents: OrderDocument[]) => { /* shared upload logic */ };
```
**Exceptions.** An abstraction with 2+ real consumers today, or a documented near-term requirement.
**Questions.** Who uses this today besides one caller? Does an existing util/hook already do it? Is the justification "might need later"?
**Severity.** MAJOR when the abstraction adds layers others must now learn; MINOR for a one-off wrapper; SUGGESTION to inline.

## FR-015 Do not introduce unrelated security mechanisms

**Problem.** HMAC identifiers, extra encryption, tokenization or migrations appear without a threat model or contract requirement.
**Rationale.** New crypto plus env vars, migrations and API changes carry cost and false assurance when no threat is defined. The inverse holds too: do not ignore a confirmed vulnerability because it is out of scope.

```ts
// Bad: unrequested keyed hash, new secret, migration, API contract change
const customerKey = createHmac('sha256', CUSTOMER_KEY_SECRET).update(identityNumber).digest('hex');
```
```ts
// Good: follow the existing contract (valid only if that contract requires it and it is already protected)
const customer = { identityNumber, identityType };
```
**Exceptions.** A stated requirement, threat model or compliance obligation. A confirmed vulnerability is always a finding.
**Questions.** Which threat or requirement does it address? Does it change an API contract or need a new secret/migration? Is there a confirmed vulnerability nearby that is being skipped?
**Severity.** BLOCKER for a confirmed vulnerability (secrets in client code, missing authz); MAJOR for an unrequested mechanism that changes contracts/infra; SUGGESTION for hardening ideas without a stated threat.
