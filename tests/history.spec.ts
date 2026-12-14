import { describe, expect, it, vi } from 'vitest';
import { BaseStore } from '../src/core/BaseStore';
import { withHistory } from '../src/middleware/history';
import { withQuery } from '../src/middleware/query';

class Doc extends BaseStore<{ x: number; rev: number }> {
  history = withHistory(this, { maxLength: 30, debounceTime: 100 });
  qc = withQuery(this);
  queries = this.qc.define({ list: { fetcher: async () => ['a'], deps: () => [this.state.rev] } });
  constructor() { super({ x: 0, rev: 0 }); }
}

describe('withHistory', () => {
  it('undo / redo of a merged step notifies subscribers once', () => {
    const store = new Doc(); store.history.updateKeepRecord(true);
    for (let i = 1; i <= 50; i++) store.produce(d => { d.x = i; });   // one drag = one step
    const seen = vi.fn(); store.subscribe(seen);
    store.history.undo();
    expect(store.state.x).toBe(0);
    expect(seen).toHaveBeenCalledTimes(1);
    store.history.redo();
    expect(store.state.x).toBe(50);
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it('an edit right after undo is recorded as its own step, and redo cannot overwrite it', () => {
    const store = new Doc();
    store.produce(d => { d.x = 1; });
    store.history.undo();
    store.produce(d => { d.x = 5; });                 // immediately, no waiting
    store.history.redo();                             // the undone step is gone
    expect(store.state.x).toBe(5);
    store.history.undo();
    expect(store.state.x).toBe(0);
    store.history.redo();
    expect(store.state.x).toBe(5);
  });

  it('writes made by subscribers while a step is replayed are not recorded', () => {
    const store = new Doc();
    store.subscribe((next) => { if (next.rev !== next.x) store.produce(d => { d.rev = d.x; }); });
    store.produce(d => { d.x = 1; });
    store.history.undo();
    expect(store.state).toMatchObject({ x: 0, rev: 0 });
    store.history.redo();                             // still redoable: the reaction did not truncate history
    expect(store.state).toMatchObject({ x: 1, rev: 1 });
  });

  it('query state writes do not take an undo step', async () => {
    const store = new Doc();
    store.produce(d => { d.x = 1; });
    await new Promise(r => setTimeout(r, 250));      // close the merge window
    store.queries.list;                               // pending → success, in later ticks
    await store.qc.ensure(store.queries.list);
    await new Promise(r => setTimeout(r, 250));
    store.history.undo();                             // must undo x, not a query write
    expect(store.state.x).toBe(0);
    expect(store.queries.list.data).toEqual(['a']);
  });
});
