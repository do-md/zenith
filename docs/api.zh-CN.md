# API 参考

## 核心 API

### ZenithStore

基础 Store 类，所有状态管理类都应继承此类。

```typescript
class MyStore extends ZenithStore<State> {
  constructor(initialState: State, options?: StoreOptions);

  // 核心方法（基于 Immer）
  protected produce(
    fn: (draft: State) => void,
    options?: {
      patchCallback?: (patches: Patch[], inversePatches: Patch[]) => void;
      actionName?: string;
      disableRecord?: boolean; // 配合 withHistory：本次不记历史
    }
  ): void;

  batch<R>(fn: () => R): R; // 多次写入只通知一次

  subscribe(listener: (newState: State, prevState: State) => void): () => void;

  applyPatches(patches: Patch[]): void;

  // 属性
  state: State; // 当前状态（只读）
  initialState: State; // 初始状态
}
```

**参数说明：**

- `initialState`: 初始状态对象
- `options`: 可选配置项
  - `enablePatch`: 是否启用 Immer Patches（默认 `false`）

**方法说明：**

- `produce()`: 使用 Immer 更新状态（protected，只能在 Store 内部调用）
  - `fn`: 状态更新函数
  - `options.patchCallback`: Patches 回调（需要 `enablePatch: true`）
  - `options.actionName`: 操作名称（用于 DevTools）
- `subscribe()`: 订阅状态变化，返回取消订阅函数
- `applyPatches()`: 应用 Immer Patches

---

### @memo 装饰器

用于创建计算属性，自动缓存和稳定引用。

```typescript
@memo((self: Store) => [dependency1, dependency2, ...])
get computedProperty() {
  return expensiveComputation(...)
}
```

**参数说明：**

- `getDeps`: 依赖获取函数，返回依赖数组
  - 依赖未变化时，返回缓存值
  - 依赖变化时，重新计算

**特性：**

- ✅ 自动缓存：依赖不变时返回相同引用
- ✅ 链式派生：可以依赖其他 @memo 属性
- ✅ RefCount 管理：无组件使用时自动清理

**示例：**

```typescript
class TodoStore extends ZenithStore<State> {
  // 单依赖
  @memo((self) => [self.state.todos])
  get activeTodos() {
    return this.state.todos.filter((t) => !t.completed);
  }

  // 多依赖
  @memo((self) => [self.state.todos, self.state.filter])
  get filteredTodos() {
    return this.state.todos.filter((t) => t.type === this.state.filter);
  }

  // 链式派生
  @memo((self) => [self.filteredTodos])
  get sortedTodos() {
    return [...this.filteredTodos].sort((a, b) => a.order - b.order);
  }
}
```

---

## React API

### createReactStore

创建 React Store，自动生成 Provider 和 Hooks。

```typescript
const { StoreProvider, useStore, useStoreApi } = createReactStore(StoreClass);
```

**返回值：**

- `StoreProvider`: Store Provider 组件
- `useStore`: 订阅状态的 Hook
- `useStoreApi`: 获取 Store 实例的 Hook

**示例：**

```typescript
import { createReactStore } from "@do-md/zenith";

class CounterStore extends ZenithStore<{ count: number }> {
  increment() {
    this.produce((s) => {
      s.count++;
    });
  }
}

const { StoreProvider, useStore, useStoreApi } = createReactStore(CounterStore);

function Counter() {
  const count = useStore((s) => s.state.count);
  const store = useStoreApi();

  return <button onClick={() => store.increment()}>{count}</button>;
}

function App() {
  return (
    <StoreProvider initialProps={undefined}>
      <Counter />
    </StoreProvider>
  );
}
```

---

### useStoreSelector

底层 Hook，订阅 Store 状态切片。

```typescript
const value = useStoreSelector(store, selector);
```

**参数：**

- `store`: Store 实例
- `selector`: 选择器函数

**示例：**

```typescript
function MyComponent() {
  const store = useContext(StoreContext);
  const count = useStoreSelector(store, (s) => s.state.count);

  return <div>{count}</div>;
}
```

---

## Middleware API

### withHistory

添加撤销/重做能力（基于 Immer Patches）。

```typescript
import { withHistory } from "@do-md/zenith/middleware";

const history = withHistory(store, options);
```

**选项：**

```typescript
interface HistoryOptions {
  maxLength?: number; // 最大历史长度（默认 30）
  debounceTime?: number; // 防抖时间，ms（默认 100）
}
```

**返回值：**

```typescript
{
  undo: () => void;              // 撤销
  redo: () => void;              // 重做
  updateKeepRecord: (keep: boolean) => void;  // 控制历史合并
  produce: (fn, options) => void;  // 替代原 produce 方法
}
```

**示例：**

```typescript
class EditorStore extends ZenithStore<EditorState> {
  undo!: () => void;
  redo!: () => void;

  constructor() {
    super({ content: "" }, { enablePatch: true });

    const history = withHistory(this, {
      maxLength: 50,
      debounceTime: 100,
    });

    // 暴露方法
    this.undo = history.undo;
    this.redo = history.redo;
  }

  insertText(text: string) {
    this.produce((state) => {
      state.content += text;
    });
  }
}
```

**高级用法：精确控制历史粒度**

```typescript
class CanvasStore extends ZenithStore<State> {
  private history: ReturnType<typeof withHistory>;

  constructor() {
    super(initialState, { enablePatch: true });
    this.history = withHistory(this);
  }

  startDrag() {
    this.history.updateKeepRecord(true); // 开始合并
  }

  onDrag(position: Position) {
    this.produce((s) => {
      s.position = position;
    });
    // 多次更新合并为一个历史单元
  }

  endDrag() {
    this.history.updateKeepRecord(false); // 结束合并
  }
}
```

---

### devtools

集成 Redux DevTools。

```typescript
import { devtools } from "@do-md/zenith/middleware";

devtools(store, options);
```

**选项：**

```typescript
interface DevtoolsOptions {
  name?: string; // Store 名称
  enabled?: boolean; // 是否启用（默认 true）
  features?: {
    pause?: boolean;
    lock?: boolean;
    persist?: boolean;
    export?: boolean;
    import?: string;
    jump?: boolean;
    skip?: boolean;
    reorder?: boolean;
    dispatch?: boolean;
  };
}
```

**示例：**

```typescript
class MyStore extends ZenithStore<State> {
  constructor() {
    super(initialState);

    // 只在开发环境启用
    if (process.env.NODE_ENV === "development") {
      devtools(this, { name: "MyStore" });
    }
  }

  increment() {
    this.produce(
      (s) => {
        s.count++;
      },
      { actionName: "INCREMENT" }
    ); // 在 DevTools 中显示
  }
}
```

---

## 工具函数

### watch

在 React 之外响应状态变化（如把 store 同步到 three.js 场景），是 `useStore` 的非 React 对应物。

```typescript
import { watch } from "@do-md/zenith";

const stop = watch(store, selector, callback, options?);
```

**参数：**

- `store`: Store 实例
- `selector`: `(store) => value`，或这样的函数组成的数组。参数是 store 本身，state、getter、`@memo` 派生值都能选
- `callback(value, prev)`: 选中的值变化（`Object.is`）时调用，类型由 selector 推导。传数组时 `value` / `prev` 是对应的元组；`immediate` 的那次调用 `prev` 为 `undefined`
- `options.immediate`: 注册时立即执行一次（默认 `false`）

**示例：**

```typescript
// 单个值
watch(store, (s) => s.state.selectedId, (id, prevId) => scene.highlight(id, prevId));

// 多个值，一个回调
const stop = watch(
  store,
  [(s) => s.visibleLines, (s) => s.state.theme],
  ([lines, theme], prev) => scene.sync(lines, theme, prev?.[0]),
  { immediate: true }
);

stop();
```

**注意：** 单个 selector 对未变化的数据必须返回同一个引用——选 `@memo` getter，不要写 `(s) => s.list.filter(...)`；要监听多个值就传 selector 数组，不要在一个 selector 里拼元组。

**行为保证：**

- 先记录新值、再执行回调：回调里写 store 不会重入自身；回调抛错后也不会被之后无关的更新反复触发。
- selector 读取的总是 store 的最新状态。
- 回调抛错不会中断其他监听，也不会抛给调用 action 的代码，见下方「通知语义」。

> `addEffect(store, effect, selectors)` 已弃用，仍可用，行为保证与 `watch` 相同；它的 selector 参数是 `(state, store)`，回调的值类型是 `any[]`。新代码请用 `watch`。

### 通知语义与 batch

- **状态没变不通知**：`produce` 空操作、`applyPatches` 空补丁都不会触发监听。
- **监听互相隔离**：某个监听抛错时，错误交给 `onListenerError`（默认调用全局 `reportError`，即进入 `window.onerror` 和错误监控；没有该 API 的环境如 Node 则 `console.error`；可在子类里覆盖），其余监听照常执行，action 调用方不受影响。
- **按顺序送达**：监听在通知过程中又写了 store 时，`store.state` 立即更新，但这次变更排到本轮所有监听执行完之后再通知，不会重入，也不会出现「先收到新状态、后收到旧状态」。连续 100 轮仍在写会被判定为死循环并中止。
- **`store.batch(fn)`**：`fn` 里的多次写入只在结束时通知一次，`prevState` 是 batch 开始前的状态。只对同步代码有效（`await` 之后的写入各自通知），可嵌套。

```typescript
moveAll(dx: number) {
  this.batch(() => {
    this.moveNodes(dx);   // 各自调用 produce
    this.moveEdges(dx);
  });                      // 订阅者只收到一次通知
}
```

### withQuery 行为说明

- **deps 变化**：进行中的旧请求立即作废（结果无论成功失败都不再写入），并按新 deps 重新请求。旧 `data` 属于另一组参数，默认清空（表现为首次加载）；想在新数据返回前继续展示旧数据，给该 query 设 `keepPreviousData: true`。
- **`refetch` / `invalidate` / `stale`**：同样会作废进行中的请求，所以「写入后刷新」不会复用写入前发出的请求。
- **`isRefreshing`**：`state` 在首次加载和后台刷新时都是 `pending`；`isRefreshing` 为 `true` 表示正在请求且手上还有旧数据。首次加载 = `state === "pending" && !isRefreshing`。
- **失败**：自动发起的请求失败只体现在 `state: "error"` / `error` 上，不产生未处理的 Promise 拒绝；`ensure` / `refetch` 返回的 Promise 照常 reject。
- **`ensure`**：会先核对 deps；上次失败时会重新请求。
- **服务端渲染**：通过 `useStore` / `useStoreSelector` 在服务端读取 query 不会发请求，读到的是快照里的状态：已预取的有数据；启用但未预取的为 `pending`（与客户端接下来的状态一致，服务端渲染出的是加载态）；未启用的为 `idle`。要服务端出数据，先 `await ensure(ref)` 再把 `captureSnapshot()` 的结果交给客户端的 `StoreProvider snapshot`。
- **与 withHistory 同用**：请求状态的写入不进历史，不占撤销步骤。

### Map / Set 与装饰器

- state 里放 `Map` / `Set` 前，需在应用入口调用一次 Immer 的 `enableMapSet()`，否则写入时报错。
- `@memo` 同时支持旧式装饰器（`experimentalDecorators: true`）和 TC39 标准装饰器。

---

## TypeScript 类型

### ExtractState

提取 Store 的 State 类型。

```typescript
import { ExtractState } from "@do-md/zenith";

type MyState = ExtractState<typeof MyStore>;
```

---

## 配置选项

### StoreOptions

Store 构造函数的配置选项。

```typescript
interface StoreOptions {
  enablePatch?: boolean; // 启用 Immer Patches（默认 false）
}
```

**使用场景：**

- `enablePatch: true`: 需要使用 Middleware（如 withHistory、devtools）时必须启用

---

## 最佳实践

### 1. 计算属性的依赖声明

```typescript
// ✅ 好：依赖明确
@memo((self) => [self.state.todos, self.state.filter])
get filteredTodos() { ... }

// ❌ 差：遗漏依赖
@memo((self) => [self.state.todos])  // 忘记 filter
get filteredTodos() {
  return this.state.todos.filter(t => t.type === this.state.filter)
}
```

### 2. 链式派生

```typescript
// ✅ 好：链式派生，性能最优
@memo((self) => [self.state.data])
get filtered() { return this.state.data.filter(...) }

@memo((self) => [self.filtered])
get sorted() { return [...this.filtered].sort(...) }

// ⚠️ 可以但不推荐：重复计算
@memo((self) => [self.state.data])
get sorted() {
  return this.state.data.filter(...).sort(...)
}
```

### 3. Middleware 组合

```typescript
class MyStore extends ZenithStore<State> {
  constructor() {
    super(initialState, { enablePatch: true }); // 必须启用

    // 可以组合多个 middleware
    const history = withHistory(this);
    const query = withQuery(this);
    devtools(this, { name: "MyStore" });

    // 暴露需要的能力
    this.undo = history.undo;
    this.redo = history.redo;
    this.query = query.query;
  }
}
```

---

## 迁移指南

### 从 Zustand 迁移

```typescript
// Zustand
const useStore = create((set) => ({
  count: 0,
  increment: () => set((state) => ({ count: state.count + 1 })),
}));

// Zenith
class CounterStore extends ZenithStore<{ count: number }> {
  increment() {
    this.produce((s) => {
      s.count++;
    });
  }
}
const { useStore } = createReactStore(CounterStore);
```

### 从 MobX 迁移

```typescript
// MobX
class TodoStore {
  @observable todos = [];

  @computed get activeTodos() {
    return this.todos.filter((t) => !t.completed);
  }

  @action addTodo(text) {
    this.todos.push({ text, completed: false });
  }
}

// Zenith
class TodoStore extends ZenithStore<{ todos: Todo[] }> {
  @memo((self) => [self.state.todos])
  get activeTodos() {
    return this.state.todos.filter((t) => !t.completed);
  }

  addTodo(text: string) {
    this.produce((s) => {
      s.todos.push({ text, completed: false });
    });
  }
}
```
