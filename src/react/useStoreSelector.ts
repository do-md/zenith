import { useDebugValue, useSyncExternalStore } from "react";

import { readServerSnapshot } from "../core/serverSnapshot";

import { BaseStore } from "../core/BaseStore";

export function useStoreSelector<S extends BaseStore<any>, TReturn>(
  store: S,
  selector: (store: S) => TReturn,
): TReturn {
  const slice = useSyncExternalStore(
    store.subscribe,
    () => selector(store),
    () => readServerSnapshot(() => selector(store)),
  );
  useDebugValue(slice);
  return slice;
}
