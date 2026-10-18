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
  it('uses constructor data even before the first selector read and restores live reads', () => {
    const s = new Counter(3);
    s.increment();
    const live = s.values;
    const initial = readServerSnapshot(() => {
      expect(s.read()).toBe(3);
      expect(s.doubled).toBe(6);
      expect(s.increment).toBe(s.increment);
      return s.values;
    });
    expect(initial).toEqual([6]);
    expect(readServerSnapshot(() => s.values)).toBe(initial);
    expect(s.values).toBe(live);
    expect(s.state.count).toBe(4);
    s.increment();
    expect(s.values).toEqual([10]);
    expect(readServerSnapshot(() => s.values)).toBe(initial);
  });

  it('restores nested scopes after errors without leaking across store instances', () => {
    const a = new Counter(1), b = new Counter(9);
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
    const initial = readServerSnapshot(() => refs.list);
    expect(calls).toBe(0);
    expect(initial.state).toBe('idle');
    await q.ensure(refs.list);
    expect(refs.list.data).toEqual(['loaded']);
    expect(readServerSnapshot(() => refs.list)).toBe(initial);
    expect(initial.data).toBeUndefined();
    expect(calls).toBe(1);
    expect(refs.list.data).toEqual(['loaded']);
  });
});
