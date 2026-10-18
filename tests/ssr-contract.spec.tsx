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

describe('actual React SSR contract and limitations', () => {
  it('keeps separate seeded instances and live memo/action identities', () => {
    const a = new Counter(2), b = new Counter(10);
    a.increment(); b.increment();
    const liveMemo = a.view, action = a.increment;
    expect(text(renderToString(<><Value store={a} /><Value store={b} /></>))).toBe('<span>2:2</span><span>10:10</span>');
    expect(a.view).toBe(liveMemo);
    expect(a.increment).toBe(action);
    action();
    expect(a.view.count).toBe(4);
    expect(b.view.count).toBe(11);
  });

  it('documents that legal subclass/post-construction initialization is NOT rendered by this policy', () => {
    class Initialized extends Counter {
      constructor() { super(2); this.produce(d => { d.count = 7; }); }
    }
    const store = new Initialized();
    store.produce(d => { d.count = 9; });
    expect(store.state.count).toBe(9);
    expect(text(renderToString(<Value store={store} />))).toBe('<span>2:2</span>');
    expect(store.state.count).toBe(9);
  });

  it('does not snapshot mutable fields outside state', () => {
    class Fields extends Counter { label = 'created'; }
    const store = new Fields(); store.label = 'after-init';
    function Field() { return <span>{useStoreSelector(store, s => s.label)}</span>; }
    expect(renderToString(<Field />)).toBe('<span>after-init</span>');
    // Such fields must match separately between server and client; no promise to serialize them.
  });

  it('applies constructor props via provider while not adopting later mutations as SSR seed', () => {
    class Provided extends BaseStore<{ count: number }> {
      constructor(props: { count: number }) { super({ count: props.count }); this.produce(d => { d.count++; }); }
    }
    const { StoreProvider, useStore } = createReactStore(Provided);
    function Child() { return <span>{useStore(s => s.state.count)}</span>; }
    expect(renderToString(<StoreProvider initialProps={{ count: 5 }}><Child /></StoreProvider>)).toBe('<span>5</span>');
  });

  it('documents that preloaded withQuery results are currently client data, not SSR data', async () => {
    const store = new Counter();
    let calls = 0;
    const qc = withQuery(store);
    const refs = qc.define({ value: { fetcher: async () => { calls++; return 'server-loaded'; } } });
    await qc.ensure(refs.value);
    expect(refs.value.data).toBe('server-loaded');
    function Query() { return <span>{useStoreSelector(store, () => refs.value.data ?? 'idle')}</span>; }
    expect(renderToString(<Query />)).toBe('<span>idle</span>');
    expect(refs.value.data).toBe('server-loaded');
    expect(calls).toBe(1);
  });
});
