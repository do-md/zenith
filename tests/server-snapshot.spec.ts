import { describe, expect, it } from 'vitest';
import { BaseStore } from '../src/core/BaseStore';
import { memo } from '../src/core/memo';
import { isReadingServerSnapshot, readServerSnapshot } from '../src/core/serverSnapshot';
import { withQuery } from '../src/middleware/query';

class Counter extends BaseStore<{ count: number }> {
  constructor(count = 0) { super({ count }); }
  increment = () => this.produce(d => { d.count++; });
  read = () => this.state.count;
  get doubled() { return this.state.count * 2; }
  @memo<Counter>(s => [s.state.count])
  get values() { return [this.doubled]; }
}

describe('SSR read scope', () => {
  it('captures prepared data before the first delayed selector and restores live reads', () => {
    const s = new Counter(3);
    s.increment();
    s.captureSnapshot();
    s.increment();
    const live = s.values;
    const initial = readServerSnapshot(() => {
      expect(s.read()).toBe(4);
      expect(s.doubled).toBe(8);
      expect(s.increment).toBe(s.increment);
      return s.values;
    });
    expect(initial).toEqual([8]);
    expect(readServerSnapshot(() => s.values)).toBe(initial);
    expect(s.values).toBe(live);
    expect(s.state.count).toBe(5);
    s.increment();
    expect(s.values).toEqual([12]);
    expect(readServerSnapshot(() => s.values)).toBe(initial);
  });

  it('restores nested scopes after errors without leaking across store instances', () => {
    const a = new Counter(1), b = new Counter(9);
    a.captureSnapshot(); b.captureSnapshot();
    a.increment(); b.increment();
    expect(() => readServerSnapshot(() => {
      expect(a.read()).toBe(1);
      readServerSnapshot(() => expect(b.read()).toBe(9));
      throw new Error('selector');
    })).toThrow('selector');
    expect(isReadingServerSnapshot()).toBe(false);
    expect(a.read()).toBe(2); expect(b.read()).toBe(10);
  });

  it('keeps withQuery initial reads pure and stable after data arrives', async () => {
    const s = new Counter();
    let calls = 0;
    const q = withQuery(s);
    const refs = q.define({ list: { fetcher: async () => { calls++; return ['loaded']; } } });
    s.captureSnapshot();
    const initial = readServerSnapshot(() => refs.list);
    expect(calls).toBe(0);
    expect(initial.state).toBe('pending');   // enabled, nothing fetched: what the client will show
    await q.ensure(refs.list);
    expect(refs.list.data).toEqual(['loaded']);
    expect(readServerSnapshot(() => refs.list)).toBe(initial);
    expect(initial.data).toBeUndefined();
    expect(calls).toBe(1);
    expect(refs.list.data).toEqual(['loaded']);
    const seed = JSON.parse(JSON.stringify(s.captureSnapshot()));
    const client = new Counter(90); const cq = withQuery(client);
    const cr = cq.define({ list: { fetcher: async () => ['wrong'] } });
    client.hydrateSnapshot(seed);
    expect(readServerSnapshot(() => cr.list.data)).toEqual(['loaded']);
  });
  it('reads a disabled, unfetched query as idle and never runs deps or fetcher', () => {
    const s = new Counter(); let touched = 0;
    const q = withQuery(s);
    const refs = q.define({
      off: { fetcher: async () => { touched++; return 1; }, enabled: () => false, deps: () => { touched++; return []; } },
      on: { fetcher: async () => { touched++; return 1; }, deps: () => { touched++; return []; } },
    });
    s.captureSnapshot();
    expect(readServerSnapshot(() => refs.off.state)).toBe('idle');
    expect(readServerSnapshot(() => refs.on)).toMatchObject({ state: 'pending', data: undefined, isRefreshing: false });
    expect(readServerSnapshot(() => refs.on)).toBe(readServerSnapshot(() => refs.on));
    expect(touched).toBe(0);
  });
  it('keeps distinct idle query refs and notifies after restoring a preloaded version', async () => {
    const source = new Counter(); const sq = withQuery(source);
    const sr = sq.define({ a: { fetcher: async () => ['seed'] }, b: { fetcher: async () => ['b'] } });
    source.captureSnapshot();
    expect(readServerSnapshot(() => sr.a.__querySymbol)).not.toBe(readServerSnapshot(() => sr.b.__querySymbol));
    await sq.ensure(sr.a);
    sq.mutate(sr.a, data => { data.push('server'); }); // transported host version 3
    const client = new Counter(); const cq = withQuery(client);
    let finish!: (value: string[]) => void;
    const cr = cq.define({ a: { fetcher: () => new Promise<string[]>(resolve => { finish = resolve; }) }, b: { fetcher: async () => ['b'] } });
    const pending = cq.ensure(cr.a); // client counter 2
    client.hydrateSnapshot(JSON.parse(JSON.stringify(source.captureSnapshot())));
    let notifications = 0; client.subscribe(() => { notifications++; });
    finish(['live']); await pending; // previous counter+1 would equal transported 3
    expect(notifications).toBe(1);
    expect(cr.a.data).toEqual(['live']);
    expect(readServerSnapshot(() => cr.a.data)).toEqual(['seed', 'server']);
  });

  it('retains restored disabled query data in both hydration and live reads without fetching', async () => {
    const a = new Counter(); const aq = withQuery(a);
    const ar = aq.define({ value: { fetcher: async () => ['prepared'], enabled: () => false } });
    await aq.ensure(ar.value);
    const b = new Counter(); const bq = withQuery(b); let calls = 0;
    const br = bq.define({ value: { fetcher: async () => { calls++; return ['wrong']; }, enabled: () => false } });
    b.hydrateSnapshot(JSON.parse(JSON.stringify(a.captureSnapshot())));
    const prepared = readServerSnapshot(() => br.value.data);
    expect(prepared).toEqual(['prepared']);
    expect(br.value.data).toBe(prepared);
    const ref = br.value; expect(br.value).toBe(ref);
    let notifications = 0; b.subscribe(() => { notifications++; });
    bq.mutate(br.value, data => { data.push('live'); });
    expect(br.value.data).toEqual(['prepared', 'live']);
    expect(readServerSnapshot(() => br.value.data)).toBe(prepared);
    expect(notifications).toBe(1); expect(calls).toBe(0);
  });

});
