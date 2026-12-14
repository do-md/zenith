# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [3.0.0] - 2026-12-14

Correctness release. Several long-standing behaviours were wrong and are fixed
rather than preserved, so **read "Upgrading" before updating an app** — most
apps need no code change, but each item names something to look at.

### Upgrading — what to check in your app

1. **Queries with `deps`: data is cleared when deps change.** Previously the old
   deps' data stayed in `data` while the new request ran (and, if a request was
   already in flight, stayed forever). Now `data` is `undefined` until the new
   request returns. Check screens that switch a parameter (id, filter, page):
   they will show their loading state instead of the previous content. To keep
   the old content visible, set `keepPreviousData: true` on that query and use
   `isRefreshing` to show a refresh indicator.
2. **`invalidate` / `refetch` / `stale` start a new request even if one is in
   flight.** Previously they were ignored / reused the in-flight request. Check
   any place that calls them repeatedly or from a subscriber/effect that reacts
   to the query's own state — it will now send a request each time.
3. **SSR: an enabled query that was not preloaded renders as `pending`, not
   `idle`.** Check server-rendered output and any `state === "idle"` branch:
   `idle` now only means "disabled". `enabled` is evaluated during server /
   hydration reads, so it must be a pure function of the store.
4. **Errors thrown by subscribers no longer reach the action that wrote the
   state.** They are reported through the global `reportError` (so they show up
   in `window.onerror` / error monitoring) or `console.error` in Node. Check
   code or tests that relied on `store.someAction()` throwing because a
   subscriber threw; override `onListenerError` to customise.
5. **A subscriber that writes to the store is no longer notified re-entrantly.**
   The write is visible in `store.state` immediately, but listeners hear about
   it after the current round. Check subscribers that assumed nested,
   synchronous delivery. A subscriber that writes on every notification is
   stopped after 100 rounds and reported instead of overflowing the stack.
6. **`withHistory`: edits right after undo/redo are recorded.** The time window
   that silently dropped writes for `debounceTime` ms after undo/redo is gone.
   Check code that writes to the store in reaction to an undo/redo
   asynchronously (a React effect, a timer): that write is now a history step
   and clears the redo stack — pass `{ disableRecord: true }` if it is not a
   user edit. Synchronous reactions inside subscribers are still not recorded.
7. **`withHistory`: undo/redo notify once per step** instead of once per
   recorded patch group. Check subscribers that counted on intermediate states.
8. **`withHistory` + `withQuery` on one store:** query state changes no longer
   take an undo step.
9. **`applyPatches` no longer notifies when nothing changed** (matches `produce`).
10. **`addEffect` is removed; use the `store.watch` method.** Every
    `addEffect` call must be rewritten — selectors come first and receive the
    store (not the state), the callback receives `(value, prev)`:

    ```ts
    // before
    addEffect(store, () => sync(store.state.items), [(state) => state.items]);
    // after
    store.watch((s) => s.state.items, (items, prevItems) => sync(items));
    // several values
    store.watch([(s) => s.state.a, (s) => s.someGetter], ([a, g], prev) => { ... });
    ```

    Behaviour differences to check: the callback no longer re-enters itself
    when it writes to the store, and after it throws it is not re-run by
    unrelated updates. `watch` is now a method name on every store — rename
    any method of your own called `watch`.
11. **Tests running in Node:** nothing changes for reads — a query read still
    fetches. Tests that asserted `idle` for an enabled query under
    `readServerSnapshot`/SSR must expect `pending`.

### Removed
- `addEffect` (replaced by `store.watch`)

### Added
- `store.watch(selector | selectors[], callback, { immediate })` — typed,
  selectors receive the store (state, getters, `@memo` values), callback
  receives `(value, prev)`
- `store.batch(fn)` — several synchronous writes, one notification
- `withQuery`: `isRefreshing` on query refs; `keepPreviousData` query option
- `StoreProvider` accepts an existing `store` and a server `snapshot`;
  `captureSnapshot()` / `hydrateSnapshot()` for SSR data transfer
- `@memo` also works as a TC39 standard decorator
- `produce` options type includes `disableRecord`; `mutate` recipes may return a
  replacement value
- `onListenerError` hook on the store
- Dev-only error when a `useStore` selector returns a new reference on every
  call (the cause of React error #185), naming the selector
- Test suites for notification, `watch`, `withQuery`, `withHistory`
  (`npm test`)

### Fixed
- `withQuery`: switching deps while a request was in flight left the old deps'
  data as `success` and never re-requested
- `withQuery`: unhandled promise rejection when an automatically started
  request failed (`ensure` / `refetch` promises still reject)
- `withQuery`: `ensure` returned the previous deps' data when nobody had read
  the query since the change, and rejected with "no fetcher defined" after an
  error; callers awaiting a superseded request now receive its successor's result
- `withQuery`: reads during a deps change could recurse
- `withQuery`: server render and hydration no longer start requests through
  hook reads; disabled queries keep restored data
- `withHistory`: an edit made shortly after undo could be merged into the step
  that had just been undone
- One throwing subscriber prevented the remaining subscribers from running
- SSR / delayed hydration read a consistent initial store snapshot
- Build: `dist/middleware` inlined a second, stale copy of the store class;
  both entry points now share one

### Known limitations
- `withHistory`: writes made with `disableRecord` must not insert into or remove
  from arrays that recorded steps also touch — patches address items by index,
  so a later undo would modify the wrong item. Key such collections by id.
- State containing `Map` / `Set` requires Immer's `enableMapSet()`.

## [2.0.3] - 2026-03-23

### Added
- `FetcherState.Stale` status for stale-while-revalidate semantics
- `stale(ref)` — mark query as stale without immediate fetch; refetches on next proxy access
- `refetch(ref)` — mark stale and fetch immediately, returns `Promise`
- `ensure(ref)` — resolve with cached data or wait for fetch (test-friendly)
- `retry(ref)` — retry from `Error` state

### Changed
- `invalidate` now transitions to `Stale` instead of `Idle`, preserving existing data during refetch
- `produce` skips listener notification when Immer returns the same reference (no-op recipe)

### Fixed
- Re-entrancy loop when `invalidate` triggers synchronous proxy access chain
- Data cleared to `undefined` on fetch error — now preserves last successful data

### Migration

No breaking changes. `invalidate(ref)` behavior is backward-compatible.

For finer control, new APIs are available:

```typescript
queryClient.stale(ref);                    // lazy invalidation
const data = await queryClient.refetch(ref); // eager refetch
const data = await queryClient.ensure(ref);  // ensure data available
queryClient.retry(ref);                    // retry after error
```

## [2.0.2] - 2026-03-20

Initial release.
