# Business hooks and API orchestration (FR-007–008)

## FR-007 Design independent business hooks

**Problem.** A hook still makes the caller supply most of its dependencies although they already exist in contexts or stores.
**Rationale.** Callers must understand the hook's internals; every call site repeats the wiring.

```ts
// Bad
const saveDraft = useOrderSaveDraft({ getValues, documents, plan, draftId, contracts, router, setSubmitted, saveMutation });
```
```ts
// Good
const useOrderSaveDraft = (params?: OrderActionOptions) => {
  const { getValues } = useFormContext<OrderFormValues>();
  const draftId = useOrderDraftId();
  const options = useOrderFormOptions();
  const markSubmitted = useOrderFormStore((s) => s.markSubmitted);
  // orchestration
};
```
**Exceptions.** A generic hook meant for several domains may take explicit inputs. Shared mutation lifecycles across consumers need a concurrency guard (see FR-011).
**Questions.** Can a caller use the hook with only optional callbacks? Which parameters could the hook read itself?
**Severity.** MAJOR when many call sites repeat large wiring; MINOR for one site; SUGGESTION when only 1–2 params could be internalized.

## FR-008 Provide consistent optional callback contracts

**Problem.** Sibling hooks have different interfaces, hardcode success behavior, or require unneeded callbacks.
**Rationale.** Inconsistent contracts make hooks unpredictable, duplicate error handling and hide default behavior.

```ts
// Bad
useSaveDraft({ router });
useSubmit({ successDialogRef, onFailed, onFiled });
```
```ts
// Good: one contract, callbacks optional
type OrderActionOptions<T> = { onSuccess?: (r: T) => void; onFailed?: (e: unknown) => void };
useOrderSaveDraft({ onSuccess: navigateToDrafts });
useOrderSubmit({ onSuccess: openSuccessDialog });
// inside the hook:
if (typeof params?.onSuccess === 'function') params.onSuccess(result);
```
**Exceptions.** A callback that is a true dependency may be required.
**Questions.** Is the default behavior (error handling, no callback) defined? Does a UI callback run inside the API `try/catch`, so a UI error is misreported as an API failure?
**Severity.** MAJOR when UI callbacks sit in the API catch scope or errors are handled twice; MINOR for naming/optional-ness inconsistencies.
