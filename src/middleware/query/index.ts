import { isReadingServerSnapshot } from "../../core/serverSnapshot";
// Relative on purpose: importing the package by name made the middleware bundle
// inline a second (stale) copy of the store class from the previous build.
import { BaseStore as ZenithStore } from "../../core/BaseStore";

export enum FetcherState {
    Idle = "idle",
    Pending = "pending",
    Success = "success",
    Error = "error",
    Stale = "stale",
}

type MemoCacheEntry = {
    value: unknown;
    deps: unknown[];
};

export interface APIState<TData = unknown> {
    state: FetcherState;
    data: TData | undefined;
    error: unknown;
}

// QueryRef - 查询引用对象，携带类型信息和唯一标识
export interface QueryRef<TData = unknown> extends APIState<TData> {
    /** A request is in flight while `data` from an earlier request is still
     * shown — i.e. a background refresh, not a first load. `state` is `pending`
     * in both cases; first load = `state === "pending" && !isRefreshing`.
     * A `deps` change clears `data`, so it counts as a first load unless the
     * query sets `keepPreviousData`. */
    readonly isRefreshing: boolean;
    readonly __querySymbol: symbol;
    readonly __queryType?: TData; // 仅用于类型推断
}

// Modified cache structure: use store + propertyName as key
const queryCache = new WeakMap<object, Map<string, MemoCacheEntry>>();

// Symbol → Key 映射
const symbolToKeyMap = new WeakMap<object, Map<symbol, string>>();

// Symbol → 当前状态 映射
const symbolToStateMap = new WeakMap<object, Map<symbol, APIState>>();

class QueryStore extends ZenithStore<{ queryState: Record<string, APIState> }> {
    // 存储进行中的 fetch Promise，用于 ensure/refetch 返回
    private _pendingPromises = new Map<string, Promise<unknown>>();
    // 每个 key 的请求代次：被作废的请求返回后不得写入状态
    private _generations = new Map<string, number>();

    private _supersede(key: string): number {
        const generation = (this._generations.get(key) ?? 0) + 1;
        this._generations.set(key, generation);
        return generation;
    }

    constructor() {
        super({
            queryState: {},
        });
    }

    public fetcher<TData = unknown>(
        service: () => Promise<TData>,
        key: string,
    ): Promise<TData> | undefined {
        if (!this.state.queryState[key]) {
            this.produce((draft) => {
                draft.queryState[key] = {
                    state: FetcherState.Idle,
                    data: undefined,
                    error: undefined,
                };
            });
        }

        const currentState = this.state.queryState[key];

        // Idle 和 Stale 都可以触发 fetch
        if (
            currentState.state === FetcherState.Idle ||
            currentState.state === FetcherState.Stale
        ) {
            this.produce((draft) => {
                const queryState = draft.queryState[key];
                if (!queryState) {
                    draft.queryState[key] = {
                        state: FetcherState.Pending,
                        data: undefined,
                        error: undefined,
                    };
                } else {
                    // 保留 data（SWR 语义：Stale → Pending 时旧数据仍可展示）
                    queryState.state = FetcherState.Pending;
                    queryState.error = undefined;
                }
            });

            const generation = this._supersede(key);
            const isCurrent = () => this._generations.get(key) === generation;
            // 被作废的请求把等待者交给接替它的请求，而不是交出旧参数的结果
            const successor = () =>
                this._pendingPromises.get(key) as Promise<TData> | undefined;

            let request: Promise<TData>;
            try {
                request = service();
            } catch (err) {
                request = Promise.reject(err);
            }

            const promise: Promise<TData> = request.then(
                (res) => {
                    if (!isCurrent()) return successor() ?? res;
                    this._pendingPromises.delete(key);
                    this.produce((draft) => {
                        draft.queryState[key] = {
                            state: FetcherState.Success,
                            data: res,
                            error: undefined,
                        };
                    });
                    return res;
                },
                (err) => {
                    if (!isCurrent()) {
                        const next = successor();
                        if (next) return next;
                        throw err;
                    }
                    this._pendingPromises.delete(key);
                    this.produce((draft) => {
                        const queryState = draft.queryState[key];
                        if (!queryState) return;
                        queryState.state = FetcherState.Error;
                        queryState.error = err;
                        // data 保留，不清除
                    });
                    throw err;
                },
            );
            // 失败已写进 state.error。读取 / invalidate 自动发起的请求没有调用方接
            // 这个 Promise，这里标记为已处理，避免 unhandledRejection；
            // ensure / refetch 的调用方 await 返回的 promise 时仍会收到这次拒绝。
            promise.catch(() => {});

            this._pendingPromises.set(key, promise);
            return promise;
        }

        // 已有进行中的请求，返回其 Promise
        return this._pendingPromises.get(key) as Promise<TData> | undefined;
    }

    public getPendingPromise(key: string): Promise<unknown> | undefined {
        return this._pendingPromises.get(key);
    }

    // invalidate 只标记为 Stale，不触发 fetch，不丢失 data。
    // 进行中的请求一并作废：它是按旧 deps / 写入前的数据发出的，结果不再可信。
    // dropData：deps 变了，手上的 data / error 属于另一组参数，一并清掉。
    public invalidate(key: string, dropData = false) {
        const queryState = this.state.queryState[key];
        if (!queryState) return;
        const current = queryState.state;
        if (current === FetcherState.Pending) {
            this._supersede(key);
            this._pendingPromises.delete(key);
        }
        const markStale =
            current === FetcherState.Success ||
            current === FetcherState.Error ||
            current === FetcherState.Pending;
        const clear =
            dropData &&
            (queryState.data !== undefined || queryState.error !== undefined);
        if (!markStale && !clear) return; // Idle / Stale 且无可清：保持不变
        this.produce((draft) => {
            const draftState = draft.queryState[key];
            if (markStale) draftState.state = FetcherState.Stale;
            if (clear) {
                draftState.data = undefined;
                draftState.error = undefined;
            }
        });
    }

    // retry: Error → 允许重新 fetch（标记为 Stale，由 fetcher 处理 Stale → Pending）
    public retry(key: string) {
        const queryState = this.state.queryState[key];
        if (!queryState || queryState.state !== FetcherState.Error) return;
        this.produce((draft) => {
            draft.queryState[key].state = FetcherState.Stale;
        });
    }

    public mutate<TData = unknown>(
        key: string,
        produceFn: (draft: TData) => TData | void,
    ) {
        if (this.state.queryState[key]?.data === undefined) return;
        this.produce((draft) => {
            const result = produceFn(draft.queryState[key].data as TData);
            if (result !== undefined) {
                draft.queryState[key].data = result as APIState["data"];
            }
        });
    }
}

// 从 QueryRef 中提取数据类型
type InferQueryData<T> = T extends QueryRef<infer TData> ? TData : unknown;

// 单个查询的配置
export interface QueryConfig<TData = unknown> {
    fetcher: () => Promise<TData>;
    enabled?: (self: unknown) => boolean;
    deps?: (self: unknown) => unknown[];
    /** When `deps` change, keep showing the previous deps' data until the new
     * request returns (`isRefreshing` is then true). Default false: the data
     * belongs to other parameters, so it is cleared and the query looks like a
     * first load. */
    keepPreviousData?: boolean;
}

// Query Definition Object - 查询定义集合的类型
type QueryDefinitions<T> = {
    [K in keyof T]: QueryConfig<T[K]>;
};

// Query Refs Object - 查询引用集合的类型
type QueryRefs<T> = {
    [K in keyof T]: QueryRef<T[K]>;
};

export function withQuery<T extends object>(store: ZenithStore<T>) {
    const queryStore = new QueryStore();
    store.registerSnapshotChild(queryStore);

    // 初始化 Symbol 映射
    let keyMap = symbolToKeyMap.get(store);
    if (!keyMap) {
        keyMap = new Map();
        symbolToKeyMap.set(store, keyMap);
    }

    let stateMap = symbolToStateMap.get(store);
    if (!stateMap) {
        stateMap = new Map();
        symbolToStateMap.set(store, stateMap);
    }

    const idleState: APIState = {
        state: FetcherState.Idle,
        data: undefined,
        error: undefined,
    };

    // queryStore 变化时通知宿主 store 的 subscribers
    // 使用 __queryVersion 使 state 引用实际变化，避免空 produce 的无效通知
    let queryVersion = 0;
    queryStore.subscribe(() => {
        // A transported bootstrap may already have a higher version. Never reuse
        // it for the next update, or Immer would suppress the host notification.
        queryVersion = Math.max(queryVersion, (store.state as any).__queryVersion ?? 0) + 1;
        // 请求状态不是用户编辑：与 withHistory 同用时不占撤销步骤
        store.produce((draft: any) => {
            draft.__queryVersion = queryVersion;
        }, { disableRecord: true });
    });

    const toRef = (state: APIState, querySymbol: symbol): QueryRef => ({
        ...state,
        isRefreshing:
            state.state === FetcherState.Pending && state.data !== undefined,
        __querySymbol: querySymbol,
    });

    // deps 变化 → 作废（含进行中的请求）。先记下新 deps 再通知，
    // 否则通知里的读取会再次判定「deps 变了」而递归。
    const syncDeps = (key: string, config: QueryConfig<any>) => {
        let cacheMap = queryCache.get(store);
        if (!cacheMap) {
            cacheMap = new Map();
            queryCache.set(store, cacheMap);
        }
        const depsValue = (config.deps ?? (() => [])).call(store, store);
        const cacheEntry = cacheMap.get(key);
        cacheMap.set(key, { value: null, deps: depsValue });
        if (
            cacheEntry &&
            (depsValue.length !== cacheEntry.deps.length ||
                depsValue.some((dep, i) => !Object.is(dep, cacheEntry.deps[i])))
        ) {
            queryStore.invalidate(key, !config.keepPreviousData);
        }
    };

    // 保存 definitions 的引用，以便在 invalidate 时可以访问
    let definitionsRef: QueryDefinitions<any> | null = null;

    // define - 定义查询集合，返回 Proxy 包装的 QueryRefs
    const define = <TQueries extends Record<string, unknown>>(
        definitions: QueryDefinitions<TQueries>,
    ): QueryRefs<TQueries> => {
        // 保存 definitions 引用
        definitionsRef = definitions;
        // 创建查询引用对象
        const queryRefs: Record<string, QueryRef> = {};

        // 为每个查询创建 Symbol 和映射
        for (const key in definitions) {
            const querySymbol = Symbol(key);
            keyMap!.set(querySymbol, key);

            // 初始化为 idle 状态
            queryRefs[key] = toRef(idleState, querySymbol);
        }

        // Disabled means no automatic fetching, not discarding preloaded/restored
        // data. Keep the live ref in sync even before its first enabled read.
        const liveRef = (key: string): QueryRef => {
            const state = queryStore.state.queryState[key] ?? idleState;
            const ref = queryRefs[key];
            if (ref.state !== state.state || ref.data !== state.data || ref.error !== state.error) {
                queryRefs[key] = toRef(state, ref.__querySymbol);
            }
            return queryRefs[key];
        };

        // Cache immutable snapshot query states separately from mutable live refs.
        const serverRefs = new Map<string, WeakMap<APIState, QueryRef>>();
        const serverPendingRefs = new Map<string, WeakMap<APIState, QueryRef>>();

        // 使用 Proxy 拦截属性访问，实现懒加载
        return new Proxy(queryRefs, {
            get(target, prop: string) {
                if (typeof prop !== "string" || !(prop in definitions)) {
                    return target[prop];
                }

                // Pure SSR/hydration reads: never run deps/fetcher or touch the live
                // ref cache. PRELOADED data is preserved. An enabled query with
                // nothing fetched yet reads as `pending` — that is what it will be
                // the moment the client reads it live, so the server renders the
                // loading UI instead of an empty "idle" one. `enabled` is a pure
                // function of the store (here: of its snapshot), so calling it is safe.
                if (isReadingServerSnapshot()) {
                    const state = queryStore.state.queryState[prop] ?? idleState;
                    const willFetch =
                        (state.state === FetcherState.Idle ||
                            state.state === FetcherState.Stale) &&
                        (definitions[prop].enabled ?? (() => true)).call(store, store);
                    const cache = willFetch ? serverPendingRefs : serverRefs;
                    let refs = cache.get(prop);
                    if (!refs) cache.set(prop, refs = new WeakMap());
                    let ref = refs.get(state);
                    if (!ref) {
                        ref = toRef(
                            willFetch ? { ...state, state: FetcherState.Pending } : state,
                            target[prop].__querySymbol,
                        );
                        refs.set(state, ref);
                    }
                    return ref;
                }

                const config = definitions[prop];
                const { fetcher, enabled = () => true } = config;
                const key = prop;

                // 检查是否启用
                if (!enabled.call(store, store)) {
                    return liveRef(prop);
                }

                syncDeps(key, config);

                // 无记录/Idle（首次）或 Stale（deps 变化/外部 invalidate）都需要 fetch
                const currentQueryState =
                    queryStore.state.queryState[key]?.state;
                if (
                    currentQueryState === undefined ||
                    currentQueryState === FetcherState.Idle ||
                    currentQueryState === FetcherState.Stale
                ) {
                    queryStore.fetcher(fetcher, key);
                }

                return liveRef(prop);
            },
        }) as QueryRefs<TQueries>;
    };

    // 从 QueryRef 中提取 key
    const getKeyFromRef = <TData>(queryRef: QueryRef<TData>): string => {
        const key = keyMap!.get(queryRef.__querySymbol);
        if (!key) {
            throw new Error("Invalid QueryRef: Symbol not found in mapping");
        }
        return key;
    };

    return {
        define,
        // invalidate: 标记为 Stale + 立即触发 refetch（保持向后兼容）
        // 与旧版行为一致，但底层用 Stale 代替 Idle，避免 re-entrancy
        invalidate: <TData>(queryRef: QueryRef<TData>) => {
            const key = getKeyFromRef(queryRef);
            queryStore.invalidate(key);

            if (definitionsRef && key in definitionsRef) {
                const config = definitionsRef[key];
                const { fetcher, enabled = () => true } = config;

                if (enabled.call(store, store)) {
                    queryStore.fetcher(fetcher, key);
                }
            }
        },
        // stale: 只标记为 Stale，不立即 fetch，下次 Proxy 访问时自动 refetch
        stale: <TData>(queryRef: QueryRef<TData>) => {
            const key = getKeyFromRef(queryRef);
            queryStore.invalidate(key);
        },
        // refetch: 标记为 Stale + 立即触发 fetch，返回 Promise（可 await）
        refetch: <TData>(queryRef: QueryRef<TData>): Promise<TData> | undefined => {
            const key = getKeyFromRef(queryRef);
            queryStore.invalidate(key);

            if (definitionsRef && key in definitionsRef) {
                const config = definitionsRef[key];
                const { fetcher, enabled = () => true } = config;

                if (enabled.call(store, store)) {
                    return queryStore.fetcher(fetcher, key);
                }
            }
            return undefined;
        },
        // ensure: 如果已有 Success 数据直接返回，否则触发 fetch 并等待
        ensure: <TData>(queryRef: QueryRef<TData>): Promise<TData> => {
            const key = getKeyFromRef(queryRef);
            const config = definitionsRef?.[key];
            // deps 变了但还没人读过这个 query 时，不能把旧参数的数据当结果返回
            if (config) syncDeps(key, config);
            // 上次失败：ensure 表示「我要数据」，重新请求
            queryStore.retry(key);
            const currentState = queryStore.state.queryState[key];

            // 已有成功数据，直接返回
            if (currentState?.state === FetcherState.Success && currentState.data !== undefined) {
                return Promise.resolve(currentState.data as TData);
            }

            // 已有进行中的请求，等待它完成
            const pendingPromise = queryStore.getPendingPromise(key);
            if (pendingPromise) {
                return pendingPromise as Promise<TData>;
            }

            // 触发新的 fetch
            if (definitionsRef && key in definitionsRef) {
                const config = definitionsRef[key];
                const { fetcher } = config;
                const promise = queryStore.fetcher(fetcher, key);
                if (promise) {
                    return promise;
                }
            }

            return Promise.reject(new Error(`Cannot ensure query "${key}": no fetcher defined`));
        },
        // retry: Error 状态下重试（标记为 Stale，下次访问或 refetch 时触发 fetch）
        retry: <TData>(queryRef: QueryRef<TData>) => {
            const key = getKeyFromRef(queryRef);
            queryStore.retry(key);
        },
        mutate: <TData>(
            queryRef: QueryRef<TData>,
            produceFn: (draft: TData) => TData | void,
        ) => {
            const key = getKeyFromRef(queryRef);
            queryStore.mutate<TData>(key, produceFn);
        },
    };
}
