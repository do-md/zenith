import { BaseStore } from './BaseStore';

// Extract state type from store
export type ExtractState<S> = S extends BaseStore<any> ? S["state"] : never;

export interface WatchOptions {
    /** Also run the callback once at registration, with `prev` undefined. */
    immediate?: boolean;
}
/** @deprecated Use `WatchOptions`. */
export type EffectOptions = WatchOptions;

type Selector<S, T> = (store: S) => T;

function subscribeToValues<S extends BaseStore<any>>(
    store: S,
    read: () => unknown[],
    fire: (next: unknown[], prev: unknown[] | undefined) => void,
    options?: WatchOptions,
): () => void {
    let active = true;
    let values = read();

    // `read` always looks at the live store, not the state handed to the
    // listener: an earlier listener may already have written a newer one.
    const unsubscribe = store.subscribe(() => {
        if (!active) return;
        const next = read();
        if (next.every((value, i) => Object.is(value, values[i]))) return;
        const prev = values;
        // Record BEFORE running: a callback that writes to the store must not be
        // re-entered for the change it is handling, and one that throws must not
        // be re-run by every later, unrelated update.
        values = next;
        fire(next, prev);
    });

    if (options?.immediate) fire(values, undefined);

    return () => {
        active = false;
        unsubscribe();
    };
}

/**
 * Run `callback` when the selected value changes (Object.is) — the non-React
 * counterpart of `useStore`. Selectors receive the store, so they can depend on
 * state, getters and `@memo` values alike.
 *
 * ```ts
 * watch(store, s => s.selectedId, (id, prevId) => scene.highlight(id, prevId));
 * watch(store, [s => s.visibleLines, s => s.state.theme], ([lines, theme], prev) => { ... });
 * ```
 *
 * A single selector must return a stable reference for unchanged data (select a
 * `@memo` getter, not `s => s.list.filter(...)`); to watch several values pass
 * an array of selectors rather than building a tuple inside one selector.
 */
export function watch<S extends BaseStore<any>, T>(
    store: S,
    selector: Selector<S, T>,
    callback: (value: T, prev: T | undefined) => void,
    options?: WatchOptions,
): () => void;
export function watch<S extends BaseStore<any>, D extends readonly unknown[] | []>(
    store: S,
    selectors: { readonly [K in keyof D]: Selector<S, D[K]> },
    callback: (values: D, prev: D | undefined) => void,
    options?: WatchOptions,
): () => void;
export function watch(
    store: BaseStore<any>,
    selector: Selector<any, unknown> | readonly Selector<any, unknown>[],
    callback: (value: any, prev: any) => void,
    options?: WatchOptions,
): () => void {
    if (typeof selector === "function") {
        return subscribeToValues(
            store,
            () => [selector(store)],
            (next, prev) => callback(next[0], prev?.[0]),
            options,
        );
    }
    return subscribeToValues(
        store,
        () => selector.map((select) => select(store)),
        callback,
        options,
    );
}

/**
 * @deprecated Use `watch(store, selectors, callback)`: selectors come first,
 * receive the store, and the callback's values are fully typed.
 *
 * Kept working for existing callers; shares `watch`'s guarantees. Selectors get
 * `(state, store)`, the effect gets `(values, prevValues)` typed `any[]`.
 */
export function addEffect<S extends BaseStore<any>>(
    store: S,
    effect: (values: any[], prevValues: any[] | undefined) => void,
    selectors: ((state: ExtractState<S>, store: S) => any)[],
    options?: WatchOptions,
): () => void {
    return subscribeToValues(
        store,
        () => selectors.map((selector) => selector(store.state, store)),
        effect,
        options,
    );
}
