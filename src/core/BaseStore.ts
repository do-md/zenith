import { type StoreSnapshot, isReadingServerSnapshot } from "./serverSnapshot";
import { produce, applyPatches, Patch } from "immer";

export class BaseStore<T extends object> {
  // ===== Core State =====
  private _state: T;
  private _initialState: T;
  private _serverSnapshot?: StoreSnapshot<T>;
  private _snapshotChildren: BaseStore<any>[] = [];

  // ===== Subscribers =====
  private _listeners = new Set<(newState: T, prevState: T) => void>();

  constructor(initState: T) {
    this._state = initState;
    this._initialState = initState;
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
    },
  ) {
    const { patchCallback } = options || {};
    const prevState = this._state;
    const newState = produce(this._state, fn, patchCallback);
    this._state = newState;
    // 只在 state 实际变化时通知 listeners（Immer 空 recipe 返回同引用）
    if (newState !== prevState) {
      this._listeners.forEach((listener) => listener(newState, prevState));
    }
  }

  public applyPatches(patches: Patch[]) {
    const prevState = this._state;
    const newState = applyPatches(this._state, patches) as T;
    this._state = newState;
    this._listeners.forEach((listener) => listener(newState, prevState));
  }
}
