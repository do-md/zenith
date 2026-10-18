/** Synchronous read scope for SSR and hydration. Never captures the live store at hook mount. */
let serverSnapshotDepth = 0;

export function isReadingServerSnapshot(): boolean {
  return serverSnapshotDepth > 0;
}

export function readServerSnapshot<T>(read: () => T): T {
  serverSnapshotDepth++;
  try {
    return read();
  } finally {
    serverSnapshotDepth--;
  }
}
