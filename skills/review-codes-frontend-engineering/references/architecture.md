# Component architecture and separation of concerns (FR-001–003)

Examples use a neutral "order" domain. Each rule: problem, rationale, bad, good, exceptions, questions, severity.

## FR-001 Avoid fat containers

**Problem.** A container owns validation, upload, payload mapping, API calls, error handling and navigation for several actions.
**Rationale.** The container becomes the only place to read or test any behavior; every change touches it; actions cannot be reused or tested alone.

```tsx
// Bad
const OrderFormContainer = () => {
  const form = useForm(); const router = useRouter();
  const save = useSaveDraft(); const submit = useSubmitOrder();
  const saveDraft = async () => { /* validate, upload, map, call, handle error, navigate */ };
  const submitOrder = async () => { /* 50 more lines */ };
  return <OrderForm onSaveDraft={saveDraft} onSubmit={submitOrder} />;
};
```
```tsx
// Good: container composes; actions live in dedicated hooks
const OrderFormContainer = () => {
  const form = useForm<OrderFormValues>();
  return (
    <FormProvider {...form}>
      <OrderForm /><OrderFormActions /><OrderSubmitDialog />
    </FormProvider>
  );
};
const OrderFormActions = () => {
  const saveDraft = useOrderFormSaveDraft();
  return <Button onClick={saveDraft}>Save as draft</Button>;
};
```
**Exceptions.** A small screen with one action and no reuse; extracting would only add files.
**Questions.** Can a business action be named and tested without rendering the container? Does the container do more than compose, initialize and coordinate?
**Severity.** MAJOR when several business actions are inlined and block testing/reuse; MINOR when one action is slightly long; SUGGESTION for small screens.

## FR-002 Avoid unnecessary prop drilling

**Problem.** Data and actions pass through intermediate components that only forward them, while the consumer could read the existing source of truth.
**Rationale.** Intermediate components couple to props they do not use; every new field edits every layer.

```tsx
// Bad
<OrderForm limitReached={limitReached} onSaveDraft={saveDraft} contracts={contracts} />
const OrderForm = (props) => <OrderFormFooter {...props} />;
```
```tsx
// Good
const OrderFormFooter = () => {
  const limitReached = useOrderFormStore((s) => s.limitReached);
  const saveDraft = useOrderFormSaveDraft();
  return <Button disabled={limitReached} onClick={saveDraft} />;
};
```
**Exceptions.** Direct parent→child props are valid. Do not create global state just to remove props. A cohesive direct prop list is not drilling.
**Questions.** Who only forwards this prop? Does an owner (form context, query, store) already exist for it?
**Severity.** MAJOR when 3+ layers forward or a duplicate state was invented to feed props; MINOR for one forwarding layer; never flag direct props.

## FR-003 Separate business logic from UI orchestration

**Problem.** A business hook depends on dialog refs or other concrete UI.
**Rationale.** The hook cannot be reused under another UI, and tests need component refs.

```tsx
// Bad
const useOrderSubmit = ({ successRef }) => async () => {
  await submitOrder.mutateAsync();
  successRef.current?.open();
};
```
```tsx
// Good: hook reports the result; the consumer decides the UI
const useOrderSubmit = (params?: SubmitOptions) => async () => {
  const result = await submitOrder.mutateAsync();
  params?.onSuccess?.(result);
};
const OrderSubmitDialog = () => {
  const ref = useRef<DialogRef>(null);
  const submit = useOrderSubmit({ onSuccess: () => ref.current?.open() });
};
```
**Exceptions.** A hook that is explicitly a UI hook (`useConfirmDialog`) may own refs.
**Questions.** Does the hook import or receive a ref, router or dialog? Could another screen reuse it with different UI?
**Severity.** MAJOR when business hooks take refs/router across features; MINOR for one local case.
