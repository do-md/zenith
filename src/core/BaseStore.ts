import { type StoreSnapshot, isReadingServerSnapshot } from "./serverSnapshot";
import { produce, applyPatches } from "immer";
import type { Patch } from "immer";

const MAX_NOTIFY_ROUNDS = 100;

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
