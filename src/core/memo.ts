import { isReadingServerSnapshot } from "./serverSnapshot";
import { BaseStore } from "./BaseStore";

type MemoCacheEntry = {
  value: any;
  deps: any[];
};

// Modified cache structure: use store + propertyName as key
const memoCache = new WeakMap<object, Map<string, MemoCacheEntry>>();

const serverMemoCache = new WeakMap<object, Map<string, MemoCacheEntry>>();

export function createMemo<T extends BaseStore<any>>() {
  return (getDeps: (self: T) => any[]) => memo<T>(getDeps);
}

/**
 * Decorator to memoize getter values based on dependencies.
 *
 * It is recommended to use `createMemo` to create a typed memo decorator for your store,
 * which provides better type inference and cleaner usage.
 *
 * If you prefer to use `memo` directly, remember to provide the store type generic:
 *
 * ```ts
 * class MyStore {
 *   @memo<MyStore>((self) => [self.count])
 *   get double() { return self.count * 2; }
 * }
 * ```
 */
type MemoDecorator = {
  /** Legacy decorators (`experimentalDecorators: true`) */
  (target: any, propertyKey: string, descriptor: PropertyDescriptor): void;
  /** TC39 standard decorators */
  <This, V>(
    getter: (this: This) => V,
    context: ClassGetterDecoratorContext<This, V>,
  ): (this: This) => V;
};

export function memo<T extends BaseStore<any>>(
  getDeps: (self: T) => any[],
): MemoDecorator {
  const wrap = (originalGetter: () => any, propertyKey: string) =>
    function (this: any) {
      const store = this as T;
      const cache = isReadingServerSnapshot() ? serverMemoCache : memoCache;
      let storeMap = cache.get(store);
      if (!storeMap) {
        storeMap = new Map();
        cache.set(store, storeMap);
      }

      const deps = getDeps.call(store, store);
      const cacheEntry = storeMap.get(propertyKey);

      if (cacheEntry) {
        const depsChanged =
          deps.length !== cacheEntry.deps.length ||
          deps.some((dep, i) => dep !== cacheEntry.deps[i]);

        if (!depsChanged) return cacheEntry.value;
      }

      const value = originalGetter.call(store);
      storeMap.set(propertyKey, {
        value,
        deps: [...deps],
      });

      return value;
    };

  return function (
    target: any,
    keyOrContext: any,
    descriptor?: PropertyDescriptor,
  ): any {
    // TC39 standard decorator: (getter, context)
    if (keyOrContext && typeof keyOrContext === "object" && "kind" in keyOrContext) {
      if (keyOrContext.kind !== "getter") {
        throw new Error("@memo can only be used on getters");
      }
      return wrap(target, String(keyOrContext.name));
    }

    const originalGetter = descriptor?.get;
    if (!originalGetter) throw new Error("@memo can only be used on getters");
    descriptor!.get = wrap(originalGetter, keyOrContext);
  } as MemoDecorator;
}
