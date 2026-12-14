import { useDebugValue, useSyncExternalStore } from "react";

import { readServerSnapshot } from "../core/serverSnapshot";

import { BaseStore } from "../core/BaseStore";
import { isDev } from "../core/env";

const warnedSelectors = new Set<string>();

/** Dev only. A selector that builds a new object/array on every call makes
 * useSyncExternalStore re-render forever (React error #185) with a stack that
 * does not say which selector is at fault — name it here, before React gives up.
 */
export function warnIfUnstable<S>(selector: (store: S) => unknown, store: S, value: unknown) {
  if (Object.is(value, selector(store))) return;
  const source = selector.toString();
  if (warnedSelectors.has(source)) return;
  warnedSelectors.add(source);
  console.error(
    "[zenith] This selector returns a new reference on every call, which makes React " +
      "re-render in an infinite loop. Move the derivation into a `@memo` getter on the " +
      "store and select that getter instead.\n  selector: " +
      (source.length > 200 ? source.slice(0, 200) + "…" : source),
  );
}

export function useStoreSelector<S extends BaseStore<any>, TReturn>(
  store: S,
  selector: (store: S) => TReturn,
): TReturn {
  // SSR can preserve ordinary pre-render initialization. Browser hydration cannot
  // infer an earlier value here: Provider or explicit bootstrap captures before updates.
  if (typeof window === "undefined") store.ensureServerSnapshot();
  const slice = useSyncExternalStore(
    store.subscribe,
    () => {
      const value = selector(store);
      if (isDev) warnIfUnstable(selector, store, value);
      return value;
    },
    () => readServerSnapshot(() => selector(store)),
  );
  useDebugValue(slice);
  return slice;
}
