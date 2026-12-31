<!-- 英文源文件由 scripts/gen-cordis-catalog.ts 生成；本中文文件是通过双语配对维护的经评审对侧。
     更新时先运行 `pnpm run gen-cordis-catalog` 更新英文，再更新本文件并运行 `pnpm run verify-translation-pairing --write docs/cordis-api/fiber.md` 重新记录配对。 -->

# Fiber

[English](fiber.md) | 中文

fiber 是一个已加载的插件实例，包含其生命周期状态、经过校验的配置以及已注册的作用。`ctx.fiber` 是当前 fiber，`ctx.effect()` 会将调用委托给它。

### ctx.effect(execute, label?)

```ts cordis-catalog
/**
 * Register a cleanup-aware effect on this fiber.
 *
 * `execute` runs immediately; the disposers it produces are collected and
 * run (in reverse order) either when the returned disposer is called or
 * when the fiber unloads, whichever comes first. Calling the disposer twice
 * is a no-op. Throws `FiberError('NOT_LIVE')` if the fiber is
 * not live, and `TypeError` if `execute` returns an invalid shape.
 *
 * @param execute — the effect body; see {@link Effect} for accepted shapes.
 * @param label — effect label shown in `getEffects()` diagnostics.
 * @returns a disposer that tears the effect down and settles once done.
 */
effect(execute: () => SyncEffect, label?: string): Disposable<Promise<void>>
effect(execute: () => Effect, label?: string): AsyncDisposable<Promise<void>>
```

在此 fiber 上注册一个支持清理的作用。

`execute` 会立即运行；它产生的清理函数将被收集，并在调用返回的清理函数或卸载 fiber 时按相反顺序运行，以先发生者为准。重复调用清理函数不会产生任何效果。如果 fiber 未处于存活状态，则抛出 `FiberError('NOT_LIVE')`；如果结构无效，则抛出 `TypeError`，表示 `execute` 返回了不受支持的结果。

- `execute`：作用主体；可接受的结构见 `Effect`。
- `label`：在 `getEffects()` 诊断信息中显示的作用标签。

**返回**一个用于撤销该作用的清理函数，并在清理完成后结算。

[源码](../../vendor/cordis/src/fiber.ts)

### ctx.fiber

```ts cordis-catalog
/** The fiber (plugin runtime instance) that owns this context. */
fiber: Fiber
```

拥有此上下文的 fiber（插件运行时实例）。

[源码](../../vendor/cordis/src/fiber.ts)

## Fiber 类

单次插件应用的运行时实例。

fiber 会跟踪 `ctx.use()` 返回的插件上下文所对应的依赖状态、原始配置与有效配置、生命周期作用和清理操作。

fiber 是 thenable：await 它会等待其进入稳定状态，参见 Fiber.then。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.id

```ts cordis-catalog
/** Unique registry id preserved across restarts and disposal; 0 for the root fiber. */
public readonly id: number
```

注册表内的唯一 id，在重启和释放后保持不变；根 fiber 的 id 为 0。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.ctx

```ts cordis-catalog
/** The context this fiber's plugin runs in (extends the parent context). */
public readonly ctx: Context
```

此 fiber 的插件运行所在的上下文（扩展自父上下文）。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.dispose

```ts cordis-catalog
/** Dispose this fiber: unload the plugin, then settle once cleanup finished. */
public readonly dispose: () => Promise<void>
```

对此 fiber 执行 dispose（资源释放）：卸载插件，并在清理完成后结算。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.config

```ts cordis-catalog
/** Raw plugin input retained for the next activation. */
public config: any
```

为下次激活保留的原始插件输入。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.committed

```ts cordis-catalog
/** Required implementations retained through dependent teardown. */
public committed: Readonly<Dict<Impl>> | undefined
```

在依赖方清理完成前保留的所需服务实现。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.provisions

```ts cordis-catalog
/** Service implementations owned by this fiber, including isolated provisions. */
public readonly provisions: Set<Impl>
```

此 fiber 拥有的服务实现，包括隔离域中的服务。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.name

```ts cordis-catalog
/** The plugin's display name, inherited from the nearest named ancestor, else `'root'`. */
get name()
```

插件的显示名称，继承自最近的具名祖先；如果不存在，则为 `'root'`。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.uid

```ts cordis-catalog
/**
 * `null` once permanent disposal starts, otherwise {@link Fiber.id}.
 * @deprecated Use `id` for identity and `isDisposed` for disposal.
 */
get uid(): number | null
```

一旦开始永久释放即为 `null`，否则等于 Fiber.id。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.inject

```ts cordis-catalog
/** Normalized service declarations. After `internal/plugin`, use {@link Fiber.setInject} to replace them. */
get inject()
```

规范化后的服务依赖声明。`internal/plugin` 通知结束后，请用 Fiber.setInject 替换声明。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.state

```ts cordis-catalog
/** Current lifecycle state; transitions emit `internal/status`. */
get state()
```

当前生命周期状态；状态转换会发出 `internal/status`。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.snapshot

```ts cordis-catalog
/**
 * Snapshot of the current lifecycle state of this fiber and its associated data.
 * A `PENDING` snapshot lists the unavailable required services in `inject`; `LOADING` and `UNLOADING`
 * carry the in-flight phase as `inertia` ({@link Fiber.inertia}); `ACTIVE` carries the instance of the
 * current execution of a class plugin as `value`; `FAILED` carries the failure as `reason`; `DISPOSED`
 * carries no data.
 */
get snapshot(): Fiber.Snapshot<T>
```

此 fiber 当前生命周期状态及其关联数据的快照。`PENDING` 快照在 `inject` 中列出不可用的必需服务；`LOADING` 和 `UNLOADING` 以 `inertia` 携带进行中的阶段（Fiber.inertia）；`ACTIVE` 以 `value` 携带 class 插件当前执行的实例；`FAILED` 以 `reason` 携带失败原因；`DISPOSED` 不携带数据。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.inertia

```ts cordis-catalog
/** The in-flight load/unload transition, if one is currently running. */
get inertia()
```

当前正在进行的加载或卸载转换；如果没有此类转换，则为 undefined。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.isLive

```ts cordis-catalog
/** Whether this fiber accepts new effects and tasks (LOADING or ACTIVE). */
get isLive()
```

此 fiber 是否接受新的作用和任务（LOADING 或 ACTIVE）。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.isReady

```ts cordis-catalog
/** Whether this fiber provides its services (ACTIVE). */
get isReady()
```

此 fiber 是否提供服务（ACTIVE）。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.isDisposed

```ts cordis-catalog
/** Set as soon as permanent disposal starts, even while the fiber is still live. */
get isDisposed()
```

一旦开始永久释放，此属性就为真，即使 fiber 仍处于存活状态。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.assertLive()

```ts cordis-catalog
/** Throw `FiberError('NOT_LIVE')` if this fiber is not live. */
assertLive(): void
```

如果此 fiber 未处于存活状态，则抛出 `FiberError('NOT_LIVE')`。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.assertActive()

```ts cordis-catalog
/**
 * Same as {@link Fiber.assertLive}.
 * @deprecated Use `assertLive()`.
 */
assertActive(): void
```

与 Fiber.assertLive 相同。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.settle()

```ts cordis-catalog
/**
 * Wait for all in-flight lifecycle phases to finish and return the settled snapshot.
 * A pending fiber settles without waiting for missing services. Unlike {@link Fiber.then},
 * the returned promise resolves to the snapshot in every settled state without rejecting.
 *
 * @returns the snapshot of this fiber once no lifecycle phase is in flight.
 */
async settle(): Promise<Fiber.Settled<T>>
```

等待所有进行中的生命周期阶段结束，并返回稳定状态的快照。等待依赖的 fiber 不会等待缺失的服务即进入稳定状态。与 Fiber.then 不同，返回的 promise 在任何稳定状态下都解析为快照，不会拒绝。

**返回**：此 fiber 不再有进行中的生命周期阶段时的快照。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.then(onFulfilled?, onRejected?)

```ts cordis-catalog
/**
 * Wait until the fiber settles. An `ACTIVE` fiber calls `onFulfilled` with the class instance, or
 * `undefined` for other plugin shapes. A `FAILED` fiber calls `onRejected` with the original reason,
 * a `PENDING` fiber with a {@link FiberError} with code `PENDING`, and a `DISPOSED` fiber with a
 * {@link FiberError} with code `DISPOSED`.
 *
 * Unlike a `Promise`, `onFulfilled` receives a thenable instance as is without unwrapping it;
 * `await fiber` and {@link Fiber.then} without `onFulfilled` still unwrap it through `Promise` resolution.
 *
 * @param onFulfilled — called with the instance of an active fiber.
 * @param onRejected — called with the failure or the {@link FiberError} of an inactive fiber.
 * @returns a promise for the callback result.
 */
then<R1 = T, R2 = never>( onFulfilled?: ((value: T) => R1) | null, onRejected?: ((reason: unknown) => R2) | null, ): Promise<Awaited<R1 | R2>>
```

等待 fiber 进入稳定状态。`ACTIVE` 的 fiber 以 class 实例调用 `onFulfilled`，其他插件形式则传入 `undefined`。`FAILED` 的 fiber 以原始原因调用 `onRejected`，`PENDING` 的 fiber 传入代码为 `PENDING` 的 FiberError，`DISPOSED` 的 fiber 传入代码为 `DISPOSED` 的 FiberError。

与 `Promise` 不同，`onFulfilled` 会原样收到 thenable 实例而不展开它；`await fiber` 以及不带 `onFulfilled` 的 Fiber.then 仍会通过 `Promise` 解析展开它。

- `onFulfilled`：以已激活 fiber 的实例调用。
- `onRejected`：以失败原因或未激活 fiber 的 `FiberError` 调用。

**返回**：回调结果的 promise。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.await()

```ts cordis-catalog
/**
 * Wait for all in-flight lifecycle phases to finish and rethrow the failure of a failed fiber.
 * Resolves without a value for pending, active and disposed fibers.
 *
 * @returns a promise resolving once the fiber settled.
 * @throws the config-validation or plugin-startup value that failed this fiber, unchanged.
 * @deprecated Use {@link Fiber.settle} or `await fiber` instead.
 */
async await(): Promise<void>
```

等待所有进行中的生命周期阶段结束，并在 fiber 失败时重新抛出失败原因。对于等待依赖、已激活和已释放的 fiber，解析时不带值。

**返回**：fiber 进入稳定状态后解析的 promise。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.restart()

```ts cordis-catalog
/**
 * Dispose and immediately reload this plugin with its current config.
 *
 * @returns a promise resolving once the reload settled.
 * @throws {FiberError} `DISPOSED` when the fiber is already disposed.
 */
async restart()
```

dispose 此插件，并立即使用其当前配置重新加载。

**返回**一个在重新加载完成后兑现的 promise。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.rawConfig

```ts cordis-catalog
/** Raw input retained for the next activation, without evaluating expressions or validating it. */
get rawConfig(): unknown
```


保留供下次激活使用的原始输入，不执行表达式求值或验证。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.effectiveConfig

```ts cordis-catalog
/**
 * The object passed to plugin activation or the latest successful update that retained the instance.
 * Candidate resolution does not publish it; volatile updates retain its references.
 * Undefined before activation and readable after unload; callers requiring a live instance check `state`.
 */
get effectiveConfig(): unknown
```

传给插件激活过程或最近一次成功保留实例的更新的对象。候选配置求值不发布结果；volatile 更新保留其中的引用。激活前为 undefined，卸载后仍可读取；需要运行中实例的调用方还应检查 `state`。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.resolveConfig(config)

```ts cordis-catalog
/**
 * Evaluate and validate a candidate using this fiber's `internal/config` hooks and runtime schema.
 * Does not publish the result, replace raw input, or commit running volatile references.
 * Required injections must be available when a hook uses them.
 * @param config Raw candidate input.
 * @returns The candidate's resolved config, retaining the schema's result identity.
 * @throws {ValidationError} when the runtime schema rejects the candidate; hook errors propagate.
 */
resolveConfig(config: unknown): unknown
```


通过此 fiber 的 `internal/config` 钩子和运行时 schema 对候选值求值并验证。此操作不发布结果、不替换原始输入，也不提交运行中的 volatile 引用。钩子访问的注入服务必须已经可用。

- `config`：原始候选输入。

**返回**候选配置的解析结果，保留 schema 返回对象的身份。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.update(config, noSave?)

```ts cordis-catalog
/**
 * Resolve a candidate, retain its raw config and apply it through the update waterfall.
 * @param config Raw config; pending fibers defer resolution until activation.
 * @param noSave Suppress the persistence notification when true.
 * @returns The awaited update/restart result, or undefined when a synchronous listener handles it.
 * @throws {ValidationError} when an active fiber's candidate is invalid.
 */
update(config: any, noSave = false): Awaitable<void>
```

求值候选配置，保留原始输入，并通过更新 waterfall 应用结果。

- `config` — 原始配置；pending fiber 将求值推迟到激活时。
- `noSave` — 为 true 时不发出持久化通知。

**返回** 可等待的更新或重启结果；同步监听器处理更新时为 undefined。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.setInject(inject)

```ts cordis-catalog
/**
 * Replace this fiber's required services. Removing dependencies keeps the execution
 * if the remaining bindings are unchanged. New or changed bindings require a reload.
 * A failed fiber stays failed. Use {@link Fiber.settle} to wait for the transition.
 *
 * @param inject — the complete replacement declaration, including interception metadata.
 * @throws {FiberError} `DISPOSED` once disposal starts.
 */
setInject(inject: Inject): void
```

替换此 fiber 的服务依赖声明。移除依赖时，只要其余服务仍绑定到原来的实现，就会保留当前执行。新增绑定或更换实现需要重新加载。已失败的 fiber 会保持失败状态。用 Fiber.settle 等待状态转换完成。

- `inject` — 完整的新依赖声明，包括拦截元数据。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.effect(execute, label?)

```ts cordis-catalog
/**
 * Register a cleanup-aware effect on this fiber.
 *
 * `execute` runs immediately; the disposers it produces are collected and
 * run (in reverse order) either when the returned disposer is called or
 * when the fiber unloads, whichever comes first. Calling the disposer twice
 * is a no-op. Throws `FiberError('NOT_LIVE')` if the fiber is
 * not live, and `TypeError` if `execute` returns an invalid shape.
 *
 * @param execute — the effect body; see {@link Effect} for accepted shapes.
 * @param label — effect label shown in `getEffects()` diagnostics.
 * @returns a disposer that tears the effect down and settles once done.
 */
effect(execute: () => SyncEffect, label?: string): Disposable<Promise<void>>
effect(execute: () => Effect, label?: string): AsyncDisposable<Promise<void>>
```

在此 fiber 上注册一个支持清理的作用。

`execute` 会立即运行；它产生的清理函数将被收集，并在调用返回的清理函数或卸载 fiber 时按相反顺序运行，以先发生者为准。重复调用清理函数不会产生任何效果。如果 fiber 未处于存活状态，则抛出 `FiberError('NOT_LIVE')`；如果结构无效，则抛出 `TypeError`，表示 `execute` 返回了不受支持的结果。

- `execute`：作用主体；可接受的结构见 `Effect`。
- `label`：在 `getEffects()` 诊断信息中显示的作用标签。

**返回**一个用于撤销该作用的清理函数，并在清理完成后结算。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.getEffects()

```ts cordis-catalog
/**
 * Return metadata for currently registered effects.
 *
 * @returns one {@link EffectMeta} tree per labeled live effect.
 */
getEffects()
```

返回当前已注册作用的元数据。

**返回**：每个带标签的活动作用对应一棵 `EffectMeta` 树。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.signal

```ts cordis-catalog
/**
 * Abort signal for the current execution of this fiber, or an already-aborted signal when not live.
 *
 * It aborts synchronously when the fiber starts unloading.
 * Abort listeners must not change the fiber's state.
 */
get signal(): AbortSignal
```

此 fiber 当前执行的中止信号；不在存活状态时返回已中止的信号。

它会在 fiber 开始卸载时同步中止。中止监听器不得改变 fiber 的状态。

[源码](../../vendor/cordis/src/fiber.ts)

### fiber.task(callback)

```ts cordis-catalog
/**
 * Run `callback` as an active task on this fiber, delaying effect disposal during unloading until the task settles.
 *
 * @param callback — the task body, invoked immediately.
 * @returns a promise for the task's result.
 * @throws {FiberError} `NOT_LIVE` when the fiber is not live.
 */
task<T>(callback: () => Awaitable<T>): Promise<T>
```

将 `callback` 作为此 fiber 上的活动任务运行；卸载时，effect 的清理会延迟到任务结算之后。

- `callback`：任务主体，会立即调用。

**返回**：任务结果的 promise。

[源码](../../vendor/cordis/src/fiber.ts)

## Effect

`ctx.effect()` 和插件启动所接受的作用主体结果。

可以是单个清理函数、兑现为清理函数的 promise，或生成多个清理函数的（可能为异步的）可迭代对象。生成器作用会在每个清理函数产生时将其注册。

```ts cordis-catalog
/**
 * Effect body result accepted by `ctx.effect()` and plugin startup.
 *
 * Either a single disposer, a promise of one, or a (possibly async) iterable
 * yielding several — generator effects register each yielded disposer as it
 * is produced.
 */
type Effect<T = any> =
  | SyncEffect<T>
  | AsyncEffect<T>
```

[源码](../../vendor/cordis/src/fiber.ts)

## Disposable

作用返回的函数，用于在资源释放期间释放资源。

拥有该函数的 fiber 卸载时，清理函数会按注册的相反顺序运行；清理函数可以是异步的，此时卸载过程会等待其完成。

```ts cordis-catalog
/**
 * Function returned by an effect to release resources during disposal.
 *
 * Disposers run in reverse registration order when the owning fiber unloads;
 * they may be async, in which case unloading awaits them.
 */
type Disposable<T = any> = () => T
```

[源码](../../vendor/cordis/src/fiber.ts)

## EffectMeta

用于在诊断信息中公开嵌套作用标签的树节点。

```ts cordis-catalog
/** Tree node used to expose nested effect labels for diagnostics. */
interface EffectMeta {
  /** Human-readable effect label, e.g. `ctx.on("event")` or `ctx.provide("name")`. */
  label: string
  /** Metadata of nested effects registered while this effect ran. */
  children: EffectMeta[]
}
```

[源码](../../vendor/cordis/src/fiber.ts)

## FiberError

该操作无法在 fiber 的当前生命周期状态下完成。

```ts cordis-catalog
/** An operation cannot complete in the fiber's current lifecycle state. */
class FiberError extends Error {
  /** Test whether `error` is a `FiberError`, including across separate copies of Cordis. */
  static readonly is = defineError(this.prototype, 'FiberError')

  /**
   * @param code — the stable error code.
   * @param message — optional human-readable override.
   * @param inject — missing injections when the fiber settled in {@link FiberState.PENDING}.
   */
  constructor(
    public code: FiberError.Code,
    message = FiberError.messages[code],
    readonly inject?: readonly string[],
  )
}

/** Fiber error code definitions. */
namespace FiberError {
  export type Code = keyof typeof messages

  export const messages = {
    NOT_LIVE: 'fiber is not live',
    DISPOSED: 'fiber has been disposed',
    PENDING: 'fiber is pending',
  }
}
```

[源码](../../vendor/cordis/src/fiber.ts)

## ValidationError

插件配置未通过 standard-schema 校验时抛出的错误。

```ts cordis-catalog
/** Error raised when plugin configuration fails standard-schema validation. */
class ValidationError extends TypeError {
  name = 'ValidationError'

  /**
   * Build the aggregated message from schema issues.
   *
   * @param issues — the standard-schema issues, one message line each.
   */
  constructor(public issues: readonly StandardSchemaV1.Issue[])

  /**
   * Test whether a value is a config `ValidationError`, including one from another copy of Cordis.
   *
   * @param error — the value to test.
   * @returns `true` if `error` carries the global validation-error brand.
   */
  static is(error: unknown): error is ValidationError

  /**
   * Convert an issue path to plain property keys.
   *
   * @param path — the standard-schema issue path; segments may be `{ key }` objects.
   * @returns the property keys, or an empty array when the issue has no path.
   */
  static normalizePath(path: StandardSchemaV1.Issue['path'] = [])

  /**
   * Format an issue path as a dotted string.
   *
   * @param path — the standard-schema issue path.
   * @returns the keys joined with `.`.
   */
  static formatPath(path: StandardSchemaV1.Issue['path'])
}
```

[源码](../../vendor/cordis/src/fiber.ts)
