import { type StoreSnapshot, isReadingServerSnapshot } from "./serverSnapshot";
import { produce, applyPatches } from "immer";
import type { Patch } from "immer";

const MAX_NOTIFY_ROUNDS = 100;

export interface WatchOptions {
    /** Also run the callback once at registration, with `prev` undefined. */
    immediate?: boolean;
}

export class BaseStore<T extends object> {
    // ===== Core State =====
    private _state: T;
    private _initialState: T;
    private _serverSnapshot?: StoreSnapshot<T>;
    private _snapshotChildren: BaseStore<any>[] = [];

    // ===== Subscribers =====
    private _listeners = new Set<(newState: T, prevState: T) => void>();
    /** The state listeners were last told about; differs from _state while a
     * batch is open or while a notification round is still running. */
    private _notifiedState: T;
    private _notifying = false;
    private _batchDepth = 0;

    constructor(initState: T) {
        this._state = initState;
        this._initialState = initState;
        this._notifiedState = initState;
    }

    public get initialState() {
        return this._initialState;
    }

    public get state() {
        return isReadingServerSnapshot() && this._serverSnapshot
            ? this._serverSnapshot.state : this._state;
    }

    /** Capture AFTER construction/preloading, BEFORE hydration or background updates.
    * Capture once per root bootstrap; repeated calls intentionally start a new snapshot.
    * The immutable state references are retained, not arbitrary instance fields/closures.
    */
    public captureSnapshot(): StoreSnapshot<T> {
        return this._serverSnapshot = {
            state: this._state,
            children: this._snapshotChildren.map(child => child.captureSnapshot()),
        };
    }

    /** Restore the server's initial data before mounting a client root. No notifications:
    * this is bootstrap, not a live action. Middleware must be constructed on both ends
    * in the same order. Transport serialization is the host's responsibility.
    */
    public hydrateSnapshot(snapshot: StoreSnapshot<T>): void {
        if (snapshot.children.length !== this._snapshotChildren.length) {
            throw new Error("Zenith snapshot middleware layout differs between server and client");
        }
        this._state = snapshot.state;
        this._notifiedState = snapshot.state;
        this._snapshotChildren.forEach((child, i) => child.hydrateSnapshot(snapshot.children[i]));
        this.captureSnapshot();
    }

    /** @internal React SSR fallback; providers/bootstrap capture before a late hook. */
    public ensureServerSnapshot(): void {
        if (!this._serverSnapshot) this.captureSnapshot();
    }

    /** @internal Middleware contributes state without embedding its semantics in core. */
    public registerSnapshotChild(child: BaseStore<any>): void {
        this._snapshotChildren.push(child);
    }

    public subscribe = (listener: (newState: T, prevState: T) => void) => {
        this._listeners.add(listener);
        return () => {
            this._listeners.delete(listener);
        };
    };

    public produce(
        fn: (draft: T) => void,
        options?: {
            patchCallback?: (patches: Patch[], inversePatches: Patch[]) => void;
            actionName?: string;
            disableRecord?: boolean;
        },
    ) {
        const { patchCallback } = options || {};
        // Immer 空 recipe 返回同引用，_commit 据此跳过通知
        this._commit(produce(this._state, fn, patchCallback));
    }

    public applyPatches(patches: Patch[]) {
        this._commit(applyPatches(this._state, patches) as T);
    }

    /**
     * Run `callback` when the selected value changes (Object.is) — the non-React
     * counterpart of `useStore`. Selectors receive the store, so they can depend
     * on state, getters and `@memo` values alike. Returns the stop function.
     *
     * ```ts
     * store.watch(s => s.state.selectedId, (id, prevId) => scene.highlight(id, prevId));
     * store.watch([s => s.visibleLines, s => s.state.theme], ([lines, theme], prev) => { ... });
     * ```
     *
     * A single selector must return a stable reference for unchanged data (select
     * a `@memo` getter, not `s => s.list.filter(...)`); to watch several values
     * pass an array of selectors rather than building a tuple inside one.
     */
    public watch<V>(
        selector: (store: this) => V,
        callback: (value: V, prev: V | undefined) => void,
        options?: WatchOptions,
    ): () => void;
    public watch<D extends readonly unknown[] | []>(
        selectors: { readonly [K in keyof D]: (store: this) => D[K] },
        callback: (values: D, prev: D | undefined) => void,
        options?: WatchOptions,
    ): () => void;
    public watch(
        selector: ((store: this) => unknown) | readonly ((store: this) => unknown)[],
        callback: (value: any, prev: any) => void,
        options?: WatchOptions,
    ): () => void {
        const single = typeof selector === "function";
        // Always read the live store, not the state handed to the listener: an
        // earlier listener may already have written a newer one.
        const read = (): unknown[] =>
            single ? [selector(this)] : selector.map((select) => select(this));
        const fire = (next: unknown[], prev: unknown[] | undefined) =>
            single ? callback(next[0], prev?.[0]) : callback(next, prev);

        let active = true;
        let values = read();
        const unsubscribe = this.subscribe(() => {
            if (!active) return;
            const next = read();
            if (next.every((value, i) => Object.is(value, values[i]))) return;
            const prev = values;
            // Record BEFORE running: a callback that writes to the store must not
            // be re-entered for the change it is handling, and one that throws
            // must not be re-run by every later, unrelated update.
            values = next;
            fire(next, prev);
        });
        if (options?.immediate) fire(values, undefined);
        return () => {
            active = false;
            unsubscribe();
        };
    }

    /** Run several writes and notify listeners ONCE at the end, with the state
     * before the batch as `prevState`. Synchronous only: the batch ends when
     * `fn` returns, so writes after an `await` notify on their own. Nestable.
     */
    public batch<R>(fn: () => R): R {
        this._batchDepth++;
        try {
            return fn();
        } finally {
            if (--this._batchDepth === 0) this._flush();
        }
    }

    /** Called when a subscriber throws. One failing subscriber must not starve
     * the others or make the action that wrote the state look like it failed —
     * but the error must stay visible: it goes to the platform's global error
     * channel (`reportError` → `window.onerror`, error monitoring), or to
     * `console.error` where there is none (Node). Override to route it elsewhere.
     */
    protected onListenerError(error: unknown): void {
        const report = (globalThis as { reportError?: (e: unknown) => void }).reportError;
        if (typeof report === "function") report.call(globalThis, error);
        else console.error("[zenith] store listener threw:", error);
    }

    private _commit(newState: T) {
        this._state = newState;
        this._flush();
    }

    /** Listeners always see states in order. A write made BY a listener updates
     * `state` at once but is announced in a following round, after every
     * listener has seen the current one — never re-entrantly, never out of order.
     */
    private _flush() {
        if (this._notifying || this._batchDepth > 0) return;
        this._notifying = true;
        try {
            let rounds = 0;
            while (this._state !== this._notifiedState) {
                const prevState = this._notifiedState;
                const newState = (this._notifiedState = this._state);
                if (++rounds > MAX_NOTIFY_ROUNDS) {
                    this.onListenerError(new Error(
                        `Zenith: a listener writes to the store on every notification (stopped after ${MAX_NOTIFY_ROUNDS} rounds)`,
                    ));
                    break;
                }
                this._listeners.forEach((listener) => {
                    try {
                        listener(newState, prevState);
                    } catch (error) {
                        this.onListenerError(error);
                    }
                });
            }
        } finally {
            this._notifying = false;
        }
    }
}
