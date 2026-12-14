import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseStore } from '../src/core/BaseStore';
import { withQuery, FetcherState } from '../src/middleware/query';

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void };
const deferred = <T,>(): Deferred<T> => {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const flush = () => new Promise(r => setTimeout(r, 0));

class Project extends BaseStore<{ id: number }> {
  requests: Array<{ id: number } & Deferred<string>> = [];
  qc = withQuery(this);
  queries = this.qc.define({
    detail: {
      fetcher: () => { const d = deferred<string>(); this.requests.push({ id: this.state.id, ...d }); return d.promise; },
      deps: () => [this.state.id],
    },
  });
  constructor(id = 1) { super({ id }); }
  setId = (id: number) => this.produce(d => { d.id = id; });
  get detail() { return this.queries.detail; }
}

afterEach(() => { vi.restoreAllMocks(); });

describe('withQuery deps switching', () => {
  it('re-requests for the new deps while the old request is in flight; the late old result is dropped', async () => {
    const store = new Project(2);
    expect(store.detail.state).toBe(FetcherState.Pending);
    store.setId(3);
    expect(store.detail.state).toBe(FetcherState.Pending);
    expect(store.requests.map(r => r.id)).toEqual([2, 3]);
    store.requests[1].resolve('three'); await flush();
    store.requests[0].resolve('two'); await flush();          // old one arrives last
    expect(store.detail).toMatchObject({ state: 'success', data: 'three' });
    expect(store.requests).toHaveLength(2);
  });

  it('old request arriving first, or failing, never reaches state', async () => {
    const store = new Project(2); store.detail; store.setId(3); store.detail;
    store.requests[0].resolve('two'); await flush();
    expect(store.detail).toMatchObject({ state: 'pending', data: undefined });
    store.requests[1].resolve('three'); await flush();
    expect(store.detail.data).toBe('three');

    const failing = new Project(2); failing.detail; failing.setId(3); failing.detail;
    failing.requests[0].reject(new Error('old')); await flush();
    expect(failing.detail).toMatchObject({ state: 'pending', error: undefined });
  });

  it('rapid switching and switching back end on the last deps', async () => {
    const store = new Project(1); store.detail;
    for (const id of [2, 3, 1]) { store.setId(id); store.detail; }
    expect(store.requests.map(r => r.id)).toEqual([1, 2, 3, 1]);
    store.requests.slice(0, 3).forEach((r, i) => r.resolve('stale' + i)); await flush();
    expect(store.detail.state).toBe('pending');
    store.requests[3].resolve('one'); await flush();
    expect(store.detail).toMatchObject({ state: 'success', data: 'one' });
  });

  it('subscribers that read the query during a deps change do not recurse', async () => {
    const store = new Project(1); let reads = 0;
    store.subscribe(() => { reads++; store.detail; });
    store.detail; store.setId(2);
    expect(() => store.detail).not.toThrow();
    expect(reads).toBeLessThan(10);
    expect(store.requests.map(r => r.id)).toEqual([1, 2]);
  });

  it('ensure honours a deps change nobody has read yet, and hands old waiters the new result', async () => {
    const store = new Project(1);
    const first = store.qc.ensure(store.queries.detail);
    store.requests[0].resolve('one');
    expect(await first).toBe('one');
    store.setId(2);
    const second = store.qc.ensure(store.queries.detail);      // no read in between
    expect(store.requests.map(r => r.id)).toEqual([1, 2]);
    store.setId(3);
    const third = store.qc.ensure(store.queries.detail);
    store.requests[1].resolve('two'); store.requests[2].resolve('three');
    expect(await second).toBe('three');
    expect(await third).toBe('three');
  });
});

describe('withQuery requests', () => {
  it('a failed automatic request sets error state without an unhandled rejection', async () => {
    const unhandled = vi.fn(); process.on('unhandledRejection', unhandled);
    const store = new Project(1); store.detail;
    store.requests[0].reject(new Error('boom'));
    await flush(); await flush();
    process.off('unhandledRejection', unhandled);
    expect(store.detail.state).toBe('error');
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('ensure / refetch still reject for the caller, and ensure retries after an error', async () => {
    const store = new Project(1);
    const p = store.qc.ensure(store.queries.detail);
    store.requests[0].reject(new Error('boom'));
    await expect(p).rejects.toThrow('boom');
    const retry = store.qc.ensure(store.queries.detail);
    store.requests[1].resolve('ok');
    expect(await retry).toBe('ok');
    const again = store.qc.refetch(store.queries.detail)!;
    store.requests[2].reject(new Error('again'));
    await expect(again).rejects.toThrow('again');
  });

  it('refetch after a write supersedes the in-flight request instead of reusing it', async () => {
    const store = new Project(1); store.detail;
    const fresh = store.qc.refetch(store.queries.detail)!;
    expect(store.requests).toHaveLength(2);
    store.requests[0].resolve('before-write'); await flush();
    expect(store.detail.state).toBe('pending');
    store.requests[1].resolve('after-write');
    expect(await fresh).toBe('after-write');
    expect(store.detail.data).toBe('after-write');
  });

  it('isRefreshing separates a background refresh from the first load', async () => {
    const store = new Project(1);
    expect(store.detail).toMatchObject({ state: 'pending', isRefreshing: false });
    store.requests[0].resolve('one'); await flush();
    expect(store.detail).toMatchObject({ state: 'success', isRefreshing: false });
    store.qc.invalidate(store.queries.detail);
    expect(store.detail).toMatchObject({ state: 'pending', data: 'one', isRefreshing: true });
    store.requests[1].resolve('one!'); await flush();
    expect(store.detail).toMatchObject({ state: 'success', data: 'one!', isRefreshing: false });
  });

  it('a deps change clears the previous deps\' data; keepPreviousData opts out', async () => {
    const store = new Project(1); store.detail;
    store.requests[0].resolve('one'); await flush();
    store.setId(2);
    expect(store.detail).toMatchObject({ state: 'pending', data: undefined, isRefreshing: false });

    class Kept extends BaseStore<{ id: number }> {
      resolvers: Array<(v: string) => void> = [];
      qc = withQuery(this);
      queries = this.qc.define({ detail: {
        fetcher: () => new Promise<string>(r => { this.resolvers.push(r); }),
        deps: () => [this.state.id], keepPreviousData: true,
      } });
      constructor() { super({ id: 1 }); }
    }
    const kept = new Kept(); kept.queries.detail;
    kept.resolvers[0]('one'); await flush();
    kept.produce(d => { d.id = 2; });
    expect(kept.queries.detail).toMatchObject({ state: 'pending', data: 'one', isRefreshing: true });
    kept.resolvers[1]('two'); await flush();
    expect(kept.queries.detail).toMatchObject({ state: 'success', data: 'two', isRefreshing: false });
  });

  it('mutate may return a replacement value', async () => {
    const store = new Project(1); store.detail;
    store.requests[0].resolve('one'); await flush();
    store.qc.mutate(store.queries.detail, () => 'replaced');
    expect(store.detail.data).toBe('replaced');
  });
});
