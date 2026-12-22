# Side effects and resource lifecycle (FR-009–011, FR-016)

Always ask for each effect: what user intent triggers it, what happens on cancel, retry, double click and partial failure.

## FR-009 Execute side effects only when necessary

**Problem.** A side effect (upload) fires on selection, before the user saves or submits.
**Rationale.** Cancel leaves orphan server resources; effect timing no longer matches business intent.

```ts
// Bad
const onFileSelected = async (file: File) => {
  const r = await uploadMedia.mutateAsync(file);
  addDocument(r.mediaId);
};
```
```ts
// Good: keep locally; upload at the lifecycle stage that needs it
const onFileSelected = (file: File) => {
  validateFile(file);
  addDocument({ id: crypto.randomUUID(), source: 'local', file });
};
const saveDraft = async () => {
  const mediaIds = await resolveMediaIds(getValues().documents);
  await saveDraftOrder.mutateAsync({ ...toDraftInput(getValues()), mediaIds });
};
```
**Exceptions.** Immediate upload is fine when the business requires it or the backend has a temporary-media lifecycle with cleanup.
**Questions.** What if the user cancels? What cleans up orphans? Is retry and partial failure handled?
**Severity.** MAJOR when it orphans resources or writes data the user never confirmed; BLOCKER if it persists or exposes data without consent; MINOR when harmless and cleaned up.

## FR-010 Make retry safe and reuse existing resources

**Problem.** Every save or retry re-uploads all documents, including ones already holding media IDs.
**Rationale.** Duplicate resources, wasted bandwidth, partial-failure retries repeat successful side effects.

```ts
// Bad
const mediaIds = await Promise.all(documents.map((d) => uploadMedia(d.file)));
```
```ts
// Good: remote documents are reused; uploaded ones are recorded
type OrderDocument =
  | { id: string; source: 'local'; file: File }
  | { id: string; source: 'remote'; mediaId: string };
for (const d of documents) {
  if (d.source === 'remote') { mediaIds.push(d.mediaId); continue; }
  const mediaId = await uploadMedia(d.file);
  replaceDocument(d.id, { id: d.id, source: 'remote', mediaId });
  mediaIds.push(mediaId);
}
```
**Exceptions.** Frontend reuse does not replace backend idempotency or orphan cleanup; both are still needed.
**Questions.** Create vs edit flow? What state remains after the 3rd of 5 uploads fails and the user retries?
**Severity.** MAJOR (confirmed duplicate creation on retry); BLOCKER if duplicates corrupt data or double-charge; MINOR for wasted bandwidth only.

## FR-011 Prevent concurrent business operations

**Problem.** Save Draft and Submit use two mutation instances with separate `isPending`, so both can run at once on one resource.
**Rationale.** Disabling buttons is UI protection only; races produce overwritten or double-submitted data.

```tsx
// Bad: each button watches only its own mutation
<Button disabled={saveDraftMutation.isPending}>Save draft</Button>
<Button disabled={submitMutation.isPending}>Submit</Button>
```
```ts
// Good: one shared guard, enforced at execution
type OrderOperation = 'idle' | 'saving-draft' | 'submitting';
const tryStart = (op: OrderOperation) => {
  if (get().operation !== 'idle') return false;
  set({ operation: op }); return true;
};
const saveDraft = async () => {
  if (!tryStart('saving-draft')) return;
  try { await executeSaveDraft(); } finally { finish(); }
};
```
**Exceptions.** Operations on independent resources. Backend consistency is still required.
**Questions.** Can the user trigger A while B is in flight (including keyboard, double click)? Is the guard in the handler, not only the button?
**Severity.** MAJOR confirmed race on one resource; BLOCKER if it can corrupt or double-submit business data; MINOR if effects are idempotent.

## FR-016 Review resource lifecycle and cleanup

**Problem.** Resources are created with no cleanup owner.
**Rationale.** Leaks (blob memory, listeners, timers, subscriptions) accumulate across mounts and navigation.

```ts
// Bad
const previewUrl = URL.createObjectURL(file);
setDocument({ file, previewUrl }); // never revoked
```
```ts
// Good: one hook owns create + cleanup; the component never touches the raw API
function useObjectUrl(file?: Blob | null) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!file) return setUrl(undefined);
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next); // unmount, file change, StrictMode remount
  }, [file]);
  return url;
}
const previewUrl = useObjectUrl(document.file);
```
Same shape for other resources: extract a hook that returns the value and cleans up on unmount (`useEventListener`, `useInterval`, `useAbortController`, `useSubscription`). Inline `useEffect` + cleanup in a component is acceptable only for a one-off; repeated or storing the URL in shared state (`setDocument({ file, previewUrl })`) is a finding.
**Exceptions.** Process-lifetime singletons.
**Questions.** Who owns cleanup for each Object URL, listener, timer, subscription, AbortController, temporary server resource? Does it survive StrictMode double mount?
**Severity.** MAJOR for per-interaction leaks in long-lived screens; MINOR for bounded/one-off; BLOCKER only if it leaks sensitive data.
