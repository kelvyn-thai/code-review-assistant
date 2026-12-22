# State ownership and management (FR-004–006)

Decide ownership first, then the tool. RHF = form data. Zustand = shared workflow state. React Query = server state. Local state = component UI.

## FR-004 RHF is the single source of truth for form data

**Problem.** Form values live in RHF but related form data (documents, media IDs) lives in a separate store and is merged at submit.
**Rationale.** Two sources drift: dirty state, reset, validation and draft restore cover only one half.

```ts
// Bad
const documents = useOrderStore((s) => s.documents);
const saveDraft = () => saveOrder({ ...form.getValues(), documents });
```
```ts
// Good: documents is a form field (virtual field, no hidden input needed)
type OrderFormValues = { customerName: string; amount: number; documents: OrderDocument[] };
const { getValues, setValue } = useFormContext<OrderFormValues>();
const addDocument = (d: OrderDocument) =>
  setValue('documents', [...getValues('documents'), d], { shouldDirty: true });
const saveDraft = () => saveOrder(toDraftInput(getValues()));
```
**Exceptions.** Transient execution state (AbortController, upload progress) need not be in RHF.
**Questions.** Is every value the payload needs in the form? Does reset/dirty/restore cover it?
**Severity.** MAJOR when submit merges two sources and reset/draft can desync; MINOR for purely derived display data.

## FR-005 Separate form, workflow, server and local state

**Problem.** Shared workflow state sits in one component's `useState` (forcing setters through hooks), or everything is dumped into one Zustand store.
**Rationale.** Wrong owner means prop plumbing, stale copies and no reset lifecycle.

```ts
// Bad: all data in one store
const useOrderStore = create(() => ({ customerName: '', documents: [], contracts: [], submitted: false }));
```
```ts
// Good
// RHF: field values, documents, validation, dirty
// Zustand: shared workflow flags with an explicit reset
const useOrderFormStore = create((set) => ({
  submitted: false, limitReached: false,
  markSubmitted: () => set({ submitted: true }),
  reset: () => set({ submitted: false, limitReached: false }),
}));
// React Query: lookups, API responses, mutations
const { data: contracts } = useGetContracts();
// Local: dialog visibility, expanded sections, refs
```
**Exceptions.** Single-owner state stays `useState`; do not promote it to a store.
**Questions.** Who owns each value? Who starts and resets shared workflow state (StrictMode, remount, late async replies)?
**Severity.** MAJOR for shared state without reset lifecycle or data duplicated across owners; MINOR for one misplaced flag.

## FR-006 Do not duplicate server state

**Problem.** Query data is copied into Zustand/local state without a stated reason.
**Rationale.** The copy goes stale, adds an effect, and ignores cache invalidation.

```ts
// Bad
const { data } = useGetContracts();
useEffect(() => { setContractsInStore(data); }, [data]);
```
```ts
// Good: derive from the query
const useOrderFormOptions = () => {
  const { data: contracts = [] } = useGetContracts(useLookupState());
  const { data: currencies = [] } = useGetCurrencies();
  return { contracts, currencies };
};
```
**Exceptions.** An explicit snapshot (value as submitted, optimistic draft) with a named reason.
**Questions.** Is the copy synchronized by an effect? Are query keys, `staleTime`/`gcTime` and observer ownership checked? (Several observers of one key are not several requests by default; verify before claiming duplicate fetches.)
**Severity.** MAJOR when the copy is read as truth and can be stale in a business path; MINOR when derived once with no effect.
