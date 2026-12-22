# Examples — bad / good

Numbers match the decision table in [SKILL.md](../SKILL.md). Names are generic; map them to the repo's own.

```
BAD:  action → setState → useEffect → more setState → more effects
GOOD: action → do the work in the action (await / one shared function)
```

## 1. Derived value stored in state

Bad:

```ts
const [fullName, setFullName] = useState('');
useEffect(() => { setFullName(first + ' ' + last); }, [first, last]);
```

Good (extra render and drift gone; wrap in `useMemo` only if the calculation is measured slow, ~1 ms or more):

```ts
const fullName = first + ' ' + last;
const visible = useMemo(() => filterTodos(todos, filter), [todos, filter]); // expensive case
```

## 2. Reset all state when an id changes

Bad: `useEffect(() => { setComment(''); }, [userId]);`

Good: the parent passes a `key`; React remounts the child with fresh state.

```tsx
export default function ProfilePage({ userId }: Props) {
  return <Profile userId={userId} key={userId} />;
}
```

## 3. Adjust some state when a prop changes

Bad: `useEffect(() => { setSelection(null); }, [items]);`

Best: store the id, derive the object.

```ts
const [selectedId, setSelectedId] = useState<string | null>(null);
const selection = items.find(i => i.id === selectedId) ?? null;
```

Fallback (same component's state only, guard prevents a loop):

```ts
const [prevItems, setPrevItems] = useState(items);
if (items !== prevItems) { setPrevItems(items); setSelection(null); }
```

## 4. Handler logic moved into an Effect

Bad: also fires on page load when the cart is persisted.

```ts
useEffect(() => { if (product.isInCart) showNotification(`Added ${product.name}`); }, [product]);
```

Good: one function, called by each handler. Same rule for POST: submit → handler; "form was displayed" analytics → Effect.

```ts
function buyProduct() { addToCart(product); showNotification(`Added ${product.name}`); }
const handleBuyClick = () => buyProduct();
const handleCheckoutClick = () => { buyProduct(); navigateTo('/checkout'); };
function handleSubmit(e: FormEvent) { e.preventDefault(); post('/api/register', { first, last }); }
```

## 5. Chain of Effects

Bad: three renders, rigid, replays trigger the chain.

```ts
useEffect(() => { if (card?.gold) setGold(c => c + 1); }, [card]);
useEffect(() => { if (gold > 3) { setRound(r => r + 1); setGold(0); } }, [gold]);
useEffect(() => { if (round > 5) setIsOver(true); }, [round]);
```

Good: derive `isOver`; one handler computes next state (state is a snapshot, so compute `nextRound` by hand).

```ts
const isOver = round > 5;
function handlePlaceCard(next: Card) {
  setCard(next);
  if (!next.gold) return;
  if (gold < 3) return setGold(gold + 1);
  setGold(0); setRound(round + 1);
}
```

## 6. Fire-and-forget request, then listen in another Effect

Bad:

```ts
useEffect(() => { loadItems({ page: 1, pageSize: MAX }); }, []);
useEffect(() => {
  if (!items?.length || !itemId) return;
  /* hydrate selection from items */
}, [itemId, items, isConfirm, isDirty, isValid]); // reruns on unrelated changes
```

Good: await, handle in the same action.

```ts
const list = await loadItems({ page: 1, pageSize: MAX });
if (!list.length) return;
const hydrate = resolveInitialSelection({ itemId, items: list, draft });
if (hydrate.type === 'none') return;            // wait for restore
selectItem(hydrate.type === 'new'
  ? { type: 'new', draft: hydrate.draft }
  : { type: 'item', item: hydrate.item });
```

The initial `loadItems` call stays in a mount Effect (or the data library) because it runs on display; only the result handling moves.

## 7. State change cascades into effects

Bad: selection sets state, effects reset the form and re-submit, the same flag is set twice.

```ts
setSelected(item);
useEffect(() => {
  if (selected.id) {
    resetFormFrom(selected);             // + requiredIds
    setShouldSave(false);
    submit(false);
    setShouldSave(hasOnlyBasicInfo(selected)); // twice
  }
}, [selected.id]);
useEffect(() => { setValue('requiredIds', product.requiredIds); }, [product, setValue]);
```

Good: one action owns every write; each runs once; every caller (restore, picker, load) uses it.

```ts
const selectItem = (target: Target) => {
  if (target.type === 'new') {
    setSelected(emptyItem);
    reset({ ...defaultForm, requiredIds: product.requiredIds });
    return;
  }
  setSelected(target.item);
  reset({ ...target.item, requiredIds: product.requiredIds }); // here, not an effect
  setShouldSave(hasOnlyBasicInfo(target.item));                // once
  setIsCreate(false);
  void trigger().then(ok => ok && setModalVisible(true));
};
selectItem({ type: 'item', item });
```

## 8. Notify parent from an Effect

Bad: `useEffect(() => { onChange(isOn); }, [isOn, onChange]);`

Good (same event, one batched render), or fully controlled (no local state):

```ts
function updateToggle(next: boolean) { setIsOn(next); onChange(next); }
function Toggle({ isOn, onChange }: Props) { return <button onClick={() => onChange(!isOn)} />; }
```

## 9. Child pushes fetched data to parent

Bad: `useEffect(() => { if (data) onFetched(data); }, [onFetched, data]);` inside `Child`.

Good: parent owns the fetch — `const data = useSomeAPI(); return <Child data={data} />;`

## 10. Manual external subscription

Bad: `useState` + `useEffect` with `addEventListener` / `removeEventListener` and an initial `updateState()`.

Good: keep `subscribe` module-level so its identity is stable.

```ts
function subscribe(cb: () => void) {
  window.addEventListener('online', cb); window.addEventListener('offline', cb);
  return () => { window.removeEventListener('online', cb); window.removeEventListener('offline', cb); };
}
const useOnlineStatus = () => useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
```

## 11. One-time app init

Bad: `useEffect(() => { loadFromStorage(); checkToken(); }, []);` — runs twice in dev.

Good: module scope in the entry file (`if (typeof window !== 'undefined') { checkToken(); }`) or a module-level `didInit` guard.

## 12. Keep — fetch with stale guard, and stream-to-storage

Fetch keyed to inputs stays an Effect; add cleanup (see also `$review-codes-react-hook-single-responsibility` Example 8):

```ts
useEffect(() => {
  let ignore = false;
  fetchResults(query, page).then(json => { if (!ignore) setResults(json); });
  return () => { ignore = true; };
}, [query, page]);
```

Stream to external storage stays an Effect — it syncs React form state with session storage, not state with state:

```ts
useEffect(() => {
  const sub = watch(values => sessionStorage.setItem(DRAFT_KEY, JSON.stringify(values)));
  return () => sub.unsubscribe();
}, [watch]);
```
