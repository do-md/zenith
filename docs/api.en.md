# API Reference

## Core API

### ZenithStore

Base Store class that all state management classes should extend.

```typescript
class MyStore extends ZenithStore<State> {
  constructor(initialState: State, options?: StoreOptions);

  // Core methods (based on Immer)
  protected produce(
    fn: (draft: State) => void,
    options?: {
      patchCallback?: (patches: Patch[], inversePatches: Patch[]) => void;
      actionName?: string;
      disableRecord?: boolean; // with withHistory: do not record this write
    }
  ): void;

  batch<R>(fn: () => R): R; // several writes, one notification

  subscribe(listener: (newState: State, prevState: State) => void): () => void;

  applyPatches(patches: Patch[]): void;

  // Properties
  state: State; // Current state (read-only)
  initialState: State; // Initial state
}
```

**Parameters:**

- `initialState`: Initial state object
- `options`: Optional configuration
  - `enablePatch`: Enable Immer Patches (default `false`)

**Methods:**

- `produce()`: Update state using Immer (protected, only callable within Store)
  - `fn`: State update function
  - `options.patchCallback`: Patches callback (requires `enablePatch: true`)
  - `options.actionName`: Action name (for DevTools)
- `subscribe()`: Subscribe to state changes, returns unsubscribe function
- `applyPatches()`: Apply Immer Patches

---

### @memo Decorator

Create computed properties with auto-caching and stable references.

```typescript
@memo((self: Store) => [dependency1, dependency2, ...])
get computedProperty() {
  return expensiveComputation(...)
}
```

**Parameters:**

- `getDeps`: Dependency getter function, returns dependency array
  - Returns cached value when deps unchanged
  - Recomputes when deps change

**Features:**

- ✅ Auto-cache: Returns same reference when deps unchanged
- ✅ Chained derivation: Can depend on other @memo properties
- ✅ RefCount management: Auto cleanup when no components use it

**Example:**

```typescript
class TodoStore extends ZenithStore<State> {
  // Single dependency
  @memo((self) => [self.state.todos])
  get activeTodos() {
    return this.state.todos.filter((t) => !t.completed);
  }

  // Multiple dependencies
  @memo((self) => [self.state.todos, self.state.filter])
  get filteredTodos() {
    return this.state.todos.filter((t) => t.type === this.state.filter);
  }

  // Chained derivation
  @memo((self) => [self.filteredTodos])
  get sortedTodos() {
    return [...this.filteredTodos].sort((a, b) => a.order - b.order);
  }
}
```

---

## React API

### createReactStore

Create React Store, automatically generates Provider and Hooks.

```typescript
const { StoreProvider, useStore, useStoreApi } = createReactStore(StoreClass);
```

**Returns:**

- `StoreProvider`: Store Provider component
- `useStore`: Hook for subscribing to state
- `useStoreApi`: Hook for getting Store instance

**Example:**

```typescript
import { createReactStore } from "@do-md/zenith";

class CounterStore extends ZenithStore<{ count: number }> {
  increment() {
    this.produce((s) => {
      s.count++;
    });
  }
}

const { StoreProvider, useStore, useStoreApi } = createReactStore(CounterStore);

function Counter() {
  const count = useStore((s) => s.state.count);
  const store = useStoreApi();

  return <button onClick={() => store.increment()}>{count}</button>;
}

function App() {
  return (
    <StoreProvider initialProps={undefined}>
      <Counter />
    </StoreProvider>
  );
}
```

---

### useStoreSelector

Low-level Hook for subscribing to Store state slices.

```typescript
const value = useStoreSelector(store, selector);
```

**Parameters:**

- `store`: Store instance
- `selector`: Selector function

**Example:**

```typescript
function MyComponent() {
  const store = useContext(StoreContext);
  const count = useStoreSelector(store, (s) => s.state.count);

  return <div>{count}</div>;
}
```

---

## Middleware API

### withHistory

Add undo/redo capability (based on Immer Patches).

```typescript
import { withHistory } from "@do-md/zenith/middleware";

const history = withHistory(store, options);
```

**Options:**

```typescript
interface HistoryOptions {
  maxLength?: number; // Max history length (default 30)
  debounceTime?: number; // Debounce time in ms (default 100)
}
```

**Returns:**

```typescript
{
  undo: () => void;              // Undo
  redo: () => void;              // Redo
  updateKeepRecord: (keep: boolean) => void;  // Control history merging
  produce: (fn, options) => void;  // Replaces original produce method
}
```

**Example:**

```typescript
class EditorStore extends ZenithStore<EditorState> {
  undo!: () => void;
  redo!: () => void;

  constructor() {
    super({ content: "" }, { enablePatch: true });

    const history = withHistory(this, {
      maxLength: 50,
      debounceTime: 100,
    });

    this.undo = history.undo;
    this.redo = history.redo;
  }

  insertText(text: string) {
    this.produce((state) => {
      state.content += text;
    });
  }
}
```

---

### devtools

Integrate with Redux DevTools.

```typescript
import { devtools } from "@do-md/zenith/middleware";

devtools(store, options);
```

**Options:**

```typescript
interface DevtoolsOptions {
  name?: string; // Store name
  enabled?: boolean; // Enable (default true)
  features?: {
    pause?: boolean;
    lock?: boolean;
    persist?: boolean;
    export?: boolean;
    import?: string;
    jump?: boolean;
    skip?: boolean;
    reorder?: boolean;
    dispatch?: boolean;
  };
}
```

**Example:**

```typescript
class MyStore extends ZenithStore<State> {
  constructor() {
    super(initialState);

    if (process.env.NODE_ENV === "development") {
      devtools(this, { name: "MyStore" });
    }
  }

  increment() {
    this.produce(
      (s) => {
        s.count++;
      },
      { actionName: "INCREMENT" }
    );
  }
}
```

---

## Utility Functions

### watch

React to state changes outside React (e.g. syncing a store into a three.js scene) — the non-React counterpart of `useStore`.

```typescript
import { watch } from "@do-md/zenith";

const stop = watch(store, selector, callback, options?);
```

**Parameters:**

- `store`: Store instance
- `selector`: `(store) => value`, or an array of such functions. It receives the store itself, so state, getters and `@memo` values are all selectable
- `callback(value, prev)`: Called when the selected value changes (`Object.is`); types are inferred from the selector. With an array, `value` / `prev` are the matching tuples; on the `immediate` call `prev` is `undefined`
- `options.immediate`: Also run once at registration (default `false`)

**Example:**

```typescript
// one value
watch(store, (s) => s.state.selectedId, (id, prevId) => scene.highlight(id, prevId));

// several values, one callback
const stop = watch(
  store,
  [(s) => s.visibleLines, (s) => s.state.theme],
  ([lines, theme], prev) => scene.sync(lines, theme, prev?.[0]),
  { immediate: true }
);

stop();
```

**Note:** a single selector must return the same reference for unchanged data — select a `@memo` getter, not `(s) => s.list.filter(...)`; to watch several values pass an array of selectors instead of building a tuple inside one.

**Guarantees:**

- New values are recorded before the callback runs: a callback that writes to the store is not re-entered, and one that throws is not re-triggered by later, unrelated updates.
- Selectors always read the store's latest state.
- A throwing callback neither stops the other listeners nor surfaces in the action that wrote the state — see below.

> `addEffect(store, effect, selectors)` is deprecated but still works, with the same guarantees; its selectors receive `(state, store)` and its values are typed `any[]`. Use `watch` in new code.

### Notification semantics and batch

- **No change, no notification**: a no-op `produce` or an empty `applyPatches` does not call listeners.
- **Listeners are isolated**: when one throws, the error goes to `onListenerError` (by default the global `reportError`, i.e. `window.onerror` and error monitoring; `console.error` where that API does not exist, such as Node; override it in a subclass), the rest still run, and the action caller is unaffected.
- **In order**: when a listener writes to the store during a notification, `store.state` updates at once but that change is announced after every listener has seen the current one — no re-entrancy, never "new state, then old state". 100 consecutive rounds of writes are treated as a loop and stopped.
- **`store.batch(fn)`**: all writes inside `fn` produce a single notification at the end, with the pre-batch state as `prevState`. Synchronous only (writes after an `await` notify on their own); nestable.

```typescript
moveAll(dx: number) {
  this.batch(() => {
    this.moveNodes(dx);   // each calls produce
    this.moveEdges(dx);
  });                      // subscribers are notified once
}
```

### withQuery behaviour

- **Deps change**: an in-flight request is superseded at once (its result, success or failure, is never written) and a new one starts for the new deps. The old `data` belongs to other parameters and is cleared by default (the query looks like a first load); set `keepPreviousData: true` on the query to keep showing it until the new data arrives.
- **`refetch` / `invalidate` / `stale`** also supersede an in-flight request, so "refresh after a write" never reuses a request sent before the write.
- **`isRefreshing`**: `state` is `pending` for both a first load and a background refresh; `isRefreshing` is `true` when a request is in flight and earlier data is still available. First load = `state === "pending" && !isRefreshing`.
- **Failures**: a failed automatic request only shows up as `state: "error"` / `error`, with no unhandled promise rejection; promises returned by `ensure` / `refetch` still reject.
- **`ensure`** checks deps first, and re-requests after a previous failure.
- **SSR**: reading a query on the server through `useStore` / `useStoreSelector` does not fetch; it reads the snapshot: preloaded queries have their data; enabled but not preloaded ones read `pending` (what the client is about to show, so the server renders the loading state); disabled ones read `idle`. To render data on the server, `await ensure(ref)` and hand `captureSnapshot()` to the client's `StoreProvider snapshot`.
- **With withHistory**: query state writes are not recorded and take no undo step.

### Map / Set and decorators

- Call Immer's `enableMapSet()` once at app start before putting a `Map` / `Set` in state; writes throw otherwise.
- `@memo` works with both legacy decorators (`experimentalDecorators: true`) and TC39 standard decorators.

---

## TypeScript Types

### ExtractState

Extract Store's State type.

```typescript
import { ExtractState } from "@do-md/zenith";

type MyState = ExtractState<typeof MyStore>;
```

---

## Configuration Options

### StoreOptions

Configuration options for Store constructor.

```typescript
interface StoreOptions {
  enablePatch?: boolean; // Enable Immer Patches (default false)
}
```

**Use Cases:**

- `enablePatch: true`: Must be enabled when using Middleware (like withHistory, devtools)

---

## Best Practices

### 1. Computed Property Dependencies

```typescript
// ✅ Good: Clear dependencies
@memo((self) => [self.state.todos, self.state.filter])
get filteredTodos() { ... }

// ❌ Bad: Missing dependencies
@memo((self) => [self.state.todos])  // Forgot filter
get filteredTodos() {
  return this.state.todos.filter(t => t.type === this.state.filter)
}
```

### 2. Chained Derivation

```typescript
// ✅ Good: Chained derivation, optimal performance
@memo((self) => [self.state.data])
get filtered() { return this.state.data.filter(...) }

@memo((self) => [self.filtered])
get sorted() { return [...this.filtered].sort(...) }
```

### 3. Middleware Composition

```typescript
class MyStore extends ZenithStore<State> {
  constructor() {
    super(initialState, { enablePatch: true });

    const history = withHistory(this);
    devtools(this, { name: "MyStore" });

    this.undo = history.undo;
    this.redo = history.redo;
    this.query = query.query;
  }
}
```

---

## Migration Guide

### From Zustand

```typescript
// Zustand
const useStore = create((set) => ({
  count: 0,
  increment: () => set((state) => ({ count: state.count + 1 })),
}));

// Zenith
class CounterStore extends ZenithStore<{ count: number }> {
  increment() {
    this.produce((s) => {
      s.count++;
    });
  }
}
const { useStore } = createReactStore(CounterStore);
```

### From MobX

```typescript
// MobX
class TodoStore {
  @observable todos = [];

  @computed get activeTodos() {
    return this.todos.filter((t) => !t.completed);
  }

  @action addTodo(text) {
    this.todos.push({ text, completed: false });
  }
}

// Zenith
class TodoStore extends ZenithStore<{ todos: Todo[] }> {
  @memo((self) => [self.state.todos])
  get activeTodos() {
    return this.state.todos.filter((t) => !t.completed);
  }

  addTodo(text: string) {
    this.produce((s) => {
      s.todos.push({ text, completed: false });
    });
  }
}
```
