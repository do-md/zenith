import React, { Suspense, useEffect } from 'react';
import { BaseStore } from '../src/core/BaseStore';
import { memo } from '../src/core/memo';
import { useStoreSelector } from '../src/react/useStoreSelector';
import { withQuery } from '../src/middleware/query';

export class HydrationStore extends BaseStore<{ count: number }> {
  readonly qc = withQuery(this);
  readonly queries = this.qc.define({ list: { fetcher: async () => ['early-data'], enabled: () => typeof window !== 'undefined' } });
  constructor(count = 2) { super({ count }); }
  increment = () => this.produce(d => { d.count++; });
  read = () => this.state.count;
  @memo<HydrationStore>(s => [s.state.count, s.queries.list.data])
  get view() { return { count: this.read(), doubled: this.state.count * 2, data: this.queries.list.data ?? [] }; }
}

/** Server renders content; browser defers this boundary BEFORE its first selector runs. */
export function fixture(store: HydrationStore, gate?: { ready: boolean; promise: Promise<void> }, onFirstRead?: () => void, onValue?: (value: HydrationStore["view"]) => void) {
  function EarlyUpdate() {
    useEffect(() => {
      store.increment();
      void store.qc.ensure(store.queries.list);
    }, []);
    return <span id="shell">interactive shell</span>;
  }
  function Consumer() {
    if (gate && !gate.ready) throw gate.promise;
    onFirstRead?.();
    const value = useStoreSelector(store, s => s.view);
    onValue?.(value);
    const action = useStoreSelector(store, s => s.increment);
    return <button id="value" onClick={action}>{value.count}|{value.doubled}|{value.data.join(',')}</button>;
  }
  return <><EarlyUpdate /><Suspense fallback={<span>waiting</span>}><Consumer /></Suspense></>;
}
