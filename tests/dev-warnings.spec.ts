import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseStore } from '../src/core/BaseStore';
import { warnIfUnstable } from '../src/react/useStoreSelector';

afterEach(() => { vi.restoreAllMocks(); });

// The check runs inside the client getSnapshot; exercised directly here because the
// suite has no DOM (renderToString only calls getServerSnapshot).
describe('dev warnings', () => {
  it('names a selector that returns a new reference on every call, once', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = new BaseStore({ list: [1, 2, 3] });
    const stable = (s: typeof store) => s.state.list;
    warnIfUnstable(stable, store, stable(store));
    expect(errors).not.toHaveBeenCalled();
    const unstable = (s: typeof store) => s.state.list.filter(n => n > 1);
    warnIfUnstable(unstable, store, unstable(store));
    warnIfUnstable(unstable, store, unstable(store));
    expect(errors).toHaveBeenCalledTimes(1);
    expect(String(errors.mock.calls[0][0])).toContain('filter');
  });
});
