import { enablePatches } from "immer";
import type { Patch } from "immer";
import { BaseStore } from "../../core/BaseStore";

interface History {
    patches: Patch[][];
    inversePatches: Patch[][];
}

interface HistoryOptions {
    maxLength: number;
    debounceTime: number;
}

interface HistoryState {
    list: History[];
    cursor: number;
    last?: History;
    preventPatches: boolean;
    keepRecord: boolean;
}

export function withHistory<T extends object>(store: BaseStore<T>, options: HistoryOptions = {
    maxLength: 30,
    debounceTime: 100
}) {
    enablePatches();
    const originalProduce = store.produce.bind(store);
    const historyState: HistoryState = {
        list: [],
        cursor: 0,
        last: undefined,
        preventPatches: false,
        keepRecord: false,
    };

    const clearLastChange = debounce(() => {
        historyState.last = undefined;
    }, options.debounceTime + 100);

    const updateKeepRecord = (keepRecord: boolean) => {
        historyState.keepRecord = keepRecord;
    }

    const recordHistory = (patches: Patch[], inversePatches: Patch[]) => {
        const { maxLength } = options;
        const state = historyState;

        if (!state.last) {
            while (state.cursor < state.list.length - 1) {
                state.list.pop();
            }
            if (state.list.length > maxLength) {
                state.list.shift();
            }
            state.last = {
                patches: [patches],
                inversePatches: [inversePatches],
            };
            state.list.push(state.last);
            state.cursor = state.list.length - 1;
        } else {
            state.last.patches.push(patches);
            state.last.inversePatches.unshift(inversePatches);
        }

        if (!state.keepRecord) {
            clearLastChange();
        }
    }

    // 一步历史合并成一次 applyPatches：订阅者只被通知一次。
    // 只屏蔽这次回放同步引发的写入（订阅者对撤销/重做的即时反应）——
    // 不用时间窗：回放之后用户的新编辑必须进历史，否则重做会把它覆盖掉。
    const applyStep = (patches: Patch[]) => {
        const state = historyState;
        state.preventPatches = true;
        try {
            store.applyPatches(patches);
        } finally {
            state.preventPatches = false;
        }
        // 回放后的下一次编辑是新的一步，不能并进刚被撤销/重做的那一步
        state.last = undefined;
    };

    const undo = () => {
        const state = historyState;

        if (state.cursor < 0) return;
        const history = state.list[state.cursor];

        if (history) {
            applyStep(history.inversePatches.flat());
            state.cursor -= 1;
        }
    }

    const redo = () => {
        const state = historyState;

        const history = state.list[state.cursor + 1];
        if (history) {
            applyStep(history.patches.flat());
            state.cursor += 1;
        }
    }

    const produce = (
        fn: (draft: T) => void,
        options?: {
            disableRecord?: boolean;
            patchCallback?: (patches: Patch[], inversePatches: Patch[]) => void;
            actionName?: string;
        }
    ) => {
        originalProduce(fn, {
            actionName: options?.actionName,
            patchCallback: (patches, inversePatches) => {
                const { preventPatches } = historyState;
                if (!preventPatches && !options?.disableRecord) {
                    recordHistory(patches, inversePatches);
                }
                options?.patchCallback?.(patches, inversePatches);
            }
        });
    }

    store.produce = produce;

    return {
        undo,
        redo,
        updateKeepRecord,
    }
}

function debounce<T extends (...args: any[]) => any>(
    fn: T,
    ms: number,
    immediate = false
): (...args: Parameters<T>) => void {
    let timer: ReturnType<typeof setTimeout> | undefined = undefined;

    return function (this: any, ...args: Parameters<T>) {
        const context = this;
        const callNow = immediate && !timer;

        clearTimeout(timer);

        timer = setTimeout(() => {
            timer = undefined;
            if (!immediate) {
                fn.apply(context, args);
            }
        }, ms);

        if (callNow) {
            fn.apply(context, args);
        }
    };
}