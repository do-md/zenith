import { useDebugValue, useSyncExternalStore } from "react";

import { readServerSnapshot } from "../core/serverSnapshot";

import { BaseStore } from "../core/BaseStore";

export function useStoreSelector<S extends BaseStore<any>, TReturn>(
  store: S,
  selector: (store: S) => TReturn,
): TReturn {
  // SSR can preserve ordinary pre-render initialization. Browser hydration cannot
  // infer an earlier value here: Provider or explicit bootstrap captures before updates.
  if (typeof window === "undefined") store.ensureServerSnapshot();
  const slice = useSyncExternalStore(
    store.subscribe,
    () => selector(store),
    () => readServerSnapshot(() => selector(store)),
  );
  useDebugValue(slice);
  return slice;
}
