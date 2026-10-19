import React from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BaseStore } from '../src/core/BaseStore';
import { memo } from '../src/core/memo';
import { useStoreSelector } from '../src/react/useStoreSelector';
import { createReactStore } from '../src/react/createStore';
import { withQuery } from '../src/middleware/query';

class Counter extends BaseStore<{ count: number }> {
  constructor(count = 2) { super({ count }); }
  read = () => this.state.count;
  increment = () => this.produce(d => { d.count++; });
  @memo<Counter>(s => [s.state.count])
  get view() { return { count: this.read() }; }
}
function Value({ store }: { store: Counter }) {
  const value = useStoreSelector(store, s => s.view);
  const read = useStoreSelector(store, s => s.read());
  return <span>{value.count}:{read}</span>;
}
const text = (html: string) => html.replaceAll('<!-- -->', '');

describe('actual React SSR initialization contract', () => {
  it('keeps separate seeded instances and live memo/action identities', () => {
    const a = new Counter(2), b = new Counter(10);
    a.increment(); b.increment();
    const liveMemo = a.view, action = a.increment;
    expect(text(renderToString(<><Value store={a} /><Value store={b} /></>))).toBe('<span>3:3</span><span>11:11</span>');
    expect(a.view).toBe(liveMemo);
    expect(a.increment).toBe(action);
    action();
    expect(a.view.count).toBe(4);
    expect(b.view.count).toBe(11);
  });

  it('preserves legal subclass AND post-construction initialization', () => {
    class Initialized extends Counter {
      constructor() { super(2); this.produce(d => { d.count = 7; }); }
    }
    const store = new Initialized();
    store.produce(d => { d.count = 9; });
    expect(store.state.count).toBe(9);
    expect(text(renderToString(<Value store={store} />))).toBe('<span>9:9</span>');
    expect(store.state.count).toBe(9);
  });

  it('does not snapshot mutable fields outside state', () => {
    class Fields extends Counter { label = 'created'; }
    const store = new Fields(); store.label = 'after-init';
    function Field() { return <span>{useStoreSelector(store, s => s.label)}</span>; }
    expect(renderToString(<Field />)).toBe('<span>after-init</span>');
    // Such fields must match separately between server and client; no promise to serialize them.
  });

  it('captures the complete derived constructor via provider', () => {
    class Provided extends BaseStore<{ count: number }> {
      constructor(props: { count: number }) { super({ count: props.count }); this.produce(d => { d.count++; }); }
    }
    const { StoreProvider, useStore } = createReactStore(Provided);
    function Child() { return <span>{useStore(s => s.state.count)}</span>; }
    expect(renderToString(<StoreProvider initialProps={{ count: 5 }}><Child /></StoreProvider>)).toBe('<span>6</span>');
  });

  it('renders preloaded withQuery data without starting another request', async () => {
    const store = new Counter();
    let calls = 0;
    const qc = withQuery(store);
    const refs = qc.define({ value: { fetcher: async () => { calls++; return 'server-loaded'; }, enabled: () => false } });
    await qc.ensure(refs.value);
    expect(refs.value.data).toBe('server-loaded');
    function Query() { return <span>{useStoreSelector(store, () => refs.value.data ?? 'idle')}</span>; }
    expect(renderToString(<Query />)).toBe('<span>server-loaded</span>');
    expect(refs.value.data).toBe('server-loaded');
    expect(calls).toBe(1);
  });
  it('accepts an external preloaded store and a transported seed on a different instance', async () => {
    class Loaded extends Counter {
      qc = withQuery(this);
      queries = this.qc.define({ a: { fetcher: async () => ['a'] }, b: { fetcher: async () => ['b'] } });
    }
    const a = new Loaded(); a.produce(d => { d.count = 8; });
    await a.qc.ensure(a.queries.a); await a.qc.ensure(a.queries.b);
    const seed = JSON.parse(JSON.stringify(a.captureSnapshot()));
    const b = new Loaded(20);
    const { StoreProvider, useStore } = createReactStore(Loaded);
    function Child() { return <span>{useStore(s => s.state.count)}:{useStore(s => s.queries.a.data)?.join()}:{useStore(s => s.queries.b.data)?.join()}</span>; }
    expect(text(renderToString(<StoreProvider store={b} snapshot={seed}><Child /></StoreProvider>))).toBe('<span>8:a:b</span>');
    expect(b.state.count).toBe(8);
    expect(a.state.count).toBe(8);
  });

});
