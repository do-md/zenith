/** Data captured after initialization, shared by SSR and browser hydration.
 * Children are registered middleware stores, in deterministic construction order.
 * Transfer only data your host can serialize; functions/Promises are not encoded.
 */
export interface StoreSnapshot<T extends object = any> {
  state: T;
  children: StoreSnapshot[];
}

let serverSnapshotDepth = 0;
export function isReadingServerSnapshot(): boolean { return serverSnapshotDepth > 0; }

/** Synchronous selectors only. Always restore the live view, including on errors. */
export function readServerSnapshot<T>(read: () => T): T {
  serverSnapshotDepth++;
  try { return read(); } finally { serverSnapshotDepth--; }
}
