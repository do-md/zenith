import { afterEach, describe, expect, it, vi } from 'vitest';
import { enablePatches } from 'immer';
import { BaseStore } from '../src/core/BaseStore';
import { addEffect, watch } from '../src/core/effect';
import { memo } from '../src/core/memo';

type S = { a: number; b: number; list: number[] };
class Store extends BaseStore<S> {
  constructor() { super({ a: 0, b: 0, list: [1, 2, 3] }); }
  setA = (a: number) => this.produce(d => { d.a = a; });
  setB = (b: number) => this.produce(d => { d.b = b; });
  @memo<Store>(s => [s.state.list])
  get evens() { return this.state.list.filter(n => n % 2 === 0); }
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('notification', () => {
  it('does not notify when nothing changed, for produce and applyPatches alike', () => {
    enablePatches();
    const store = new Store(); const seen = vi.fn(); store.subscribe(seen);
    store.produce(() => {});
    store.applyPatches([]);
    store.applyPatches([{ op: 'replace', path: ['a'], value: 0 }]);
    expect(seen).not.toHaveBeenCalled();
    store.applyPatches([{ op: 'replace', path: ['a'], value: 1 }]);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('isolates a throwing listener from the others and from the action caller', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = new Store(); const after = vi.fn();
    store.subscribe(() => { throw new Error('render failed'); });
    store.subscribe(after);
    expect(() => store.setA(1)).not.toThrow();
    expect(after).toHaveBeenCalledTimes(1);
    expect(errors).toHaveBeenCalledTimes(1);
  });

  it('reports listener errors to the global error channel when the platform has one', () => {
    const report = vi.fn(); vi.stubGlobal('reportError', report);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = new Store(); const failure = new Error('render failed');
    store.subscribe(() => { throw failure; });
    store.setA(1);
    expect(report).toHaveBeenCalledWith(failure);
    expect(logged).not.toHaveBeenCalled();
  });

  it('delivers states in order when a listener writes during notification', () => {
    const store = new Store(); const seenByLater: Array<[number, number]> = [];
    store.subscribe((next) => { if (next.a === 1 && next.b === 0) store.setB(1); });
    store.subscribe((next, prev) => { seenByLater.push([prev.b, next.b]); });
    store.setA(1);
    // Never "new then old": first the state that triggered the round, then the nested write.
    expect(seenByLater).toEqual([[0, 0], [0, 1]]);
  });

  it('stops a listener that writes on every notification instead of overflowing the stack', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = new Store();
    store.subscribe((next) => { store.setB(next.b + 1); });
    expect(() => store.setA(1)).not.toThrow();
    expect(String(errors.mock.calls[0][1])).toContain('writes to the store on every notification');
  });

  it('batch notifies once with the pre-batch state, also when nested or when it throws', () => {
    const store = new Store(); const seen = vi.fn(); store.subscribe(seen);
    store.batch(() => { store.setA(1); store.batch(() => store.setB(2)); store.setA(3); });
    expect(seen).toHaveBeenCalledTimes(1);
    expect(seen.mock.calls[0][0]).toMatchObject({ a: 3, b: 2 });
    expect(seen.mock.calls[0][1]).toMatchObject({ a: 0, b: 0 });
    expect(() => store.batch(() => { store.setA(9); throw new Error('x'); })).toThrow('x');
    expect(seen).toHaveBeenCalledTimes(2);
  });
});

describe('watch', () => {
  it('single selector: typed value and previous value, immediate, cleanup', () => {
    const store = new Store(); const calls: Array<[number, number | undefined]> = [];
    const stop = watch(store, s => s.state.a, (a, prev) => { calls.push([a, prev]); }, { immediate: true });
    store.setB(1);                                   // unrelated → no call
    store.setA(2);
    stop(); store.setA(3);
    expect(calls).toEqual([[0, undefined], [2, 0]]);
  });

  it('several selectors: one callback with a tuple; getters and @memo are selectable', () => {
    const store = new Store(); const calls: unknown[] = [];
    watch(store, [s => s.evens, s => s.state.a], ([evens, a], prev) => { calls.push([evens, a, prev?.[1]]); });
    store.setB(9);                                   // neither changes (memo stays stable)
    store.setA(1);
    store.produce(d => { d.list.push(4); });
    expect(calls).toEqual([[[2], 1, 0], [[2, 4], 1, 1]]);
  });

  it('is not re-entered by its own writes and is not re-run after throwing', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = new Store(); let runs = 0;
    watch(store, s => s.state.a, () => { runs++; store.setB(store.state.b + 1); throw new Error('engine'); });
    store.setA(1); store.setB(50);
    expect(runs).toBe(1);
  });
});

describe('addEffect (deprecated, still supported)', () => {
  it('is not re-entered when the effect itself writes to the store', () => {
    const store = new Store(); let runs = 0;
    addEffect(store, () => { runs++; store.setB(store.state.b + 1); }, [s => s.a]);
    store.setA(1);
    expect(runs).toBe(1);
    expect(store.state.b).toBe(1);
  });

  it('does not miss or repeat updates when an earlier effect writes the watched value', () => {
    const store = new Store(); const seen: number[] = [];
    addEffect(store, () => { store.setB(10); }, [s => s.a]);
    addEffect(store, ([b]) => { seen.push(b); }, [s => s.b]);
    store.setA(1);
    expect(seen).toEqual([10]);
    store.setB(11);
    expect(seen).toEqual([10, 11]);
  });

  it('a throwing effect is not re-run by unrelated updates and does not break others', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = new Store(); let runs = 0; const other = vi.fn();
    addEffect(store, () => { runs++; throw new Error('engine'); }, [s => s.a]);
    addEffect(store, other, [s => s.a]);
    expect(() => store.setA(1)).not.toThrow();
    store.setB(5);
    expect(runs).toBe(1);
    expect(other).toHaveBeenCalledTimes(1);
  });

  it('passes new and previous values; immediate runs once up front', () => {
    const store = new Store(); const calls: unknown[] = [];
    const stop = addEffect(store, (values, prev) => { calls.push([values, prev]); },
      [s => s.a, s => s.b], { immediate: true });
    store.setA(2);
    expect(calls).toEqual([[[0, 0], undefined], [[2, 0], [0, 0]]]);
    stop(); store.setA(3);
    expect(calls).toHaveLength(2);
  });

  it('selectors can read getters / @memo values through the store argument', () => {
    const store = new Store(); const seen: number[][] = [];
    addEffect(store, ([evens]) => { seen.push(evens); }, [(_state, s) => s.evens]);
    store.setA(1);                                   // list untouched → memo stable → no run
    store.produce(d => { d.list.push(4); });
    expect(seen).toEqual([[2, 4]]);
  });
});

describe('@memo', () => {
  it('also works as a TC39 standard getter decorator', () => {
    let computed = 0;
    const wrapped = memo<any>(s => [s.state.a])(
      function (this: any) { computed++; return { double: this.state.a * 2 }; },
      { kind: 'getter', name: 'double' } as any,
    );
    const store = new Store();
    const first = wrapped.call(store as any);
    expect(wrapped.call(store as any)).toBe(first);
    store.setA(4);
    expect(wrapped.call(store as any)).toEqual({ double: 8 });
    expect(computed).toBe(2);
  });
});
