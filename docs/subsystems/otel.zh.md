# OTel 上报

[English](otel.md) | 中文

[OTel 插件](../../packages/telemetry/otel/README.zh.md) 注册 `ctx.otel`，作为独立普通事件通道和 Session 日志通道的共享工厂，并持有缓存的执行环境快照。它持有传输、SDK 聚合与本地 shell 与沙箱探测缓存。业务调用方注入服务，显式提供传输、resource 和 scope 选项，并负责返回通道的关闭。

UI 反馈通过现有 Remote API 到达 Session 反馈服务。记录反馈后，Session 适配器才获得规范日志前缀的捕获授权，完成脱敏后通过 OTel 通道上报。普通产品调用方通过产品适配器提交选定字段。共享服务没有自动身份或采集策略：快照调用只读取本地事实并启动自身的有界探测，通道之间不共享队列或请求。

[产品适配器](../../packages/host/product-telemetry-otel/README.zh.md) 和 [Session 适配器](../../packages/session/session-telemetry-otel/README.zh.md) 保留各自部署配置及销毁期限。通道关闭后调用方不得复用。只挂载 OTel 服务不会分配 provider、transport 或探测。

## 执行环境快照

`snapshotExecutionEnvironment(session?)` 返回可选存活 Session 当前已就绪的事实，并不等待地启动缺失的后台探测。`settleExecutionEnvironment(session?, signal?)` 启动相同探测，并等待当前在途工作，最多等待 `probeTimeoutMs`；信号只释放等待。shell 事实来自对 `ctx.shell.program` 命名可执行文件的一次有界版本调用；沙箱模式来自按 Session 解析的策略，runner 事实来自沙箱提供方已经选中或无需探测即可确定的后端。服务缺失、探测未完成、runner 不可用及 `danger-full-access` 都会省略对应成员。

```ts type-equiv
/** Shell implementation identity recognized from the executable and its version output. */
type ShellImplementation =
  | 'gnu-bash'
  | 'zsh'
  | 'dash'
  | 'busybox-ash'
  | 'fish'
  | 'mksh'
  | 'pwsh-5'
  | 'pwsh-6'
  | 'pwsh-7'
  | 'other'
```

```ts type-equiv
/** Shell and sandbox facts for one reporting snapshot; absent facts stay omitted. */
interface ExecutionEnvironmentSnapshot {
  /** Shell implementation behind the executor executable when the probe or its name identifies it. */
  readonly shellImpl?: ShellImplementation
  /** Version reported by that shell executable. */
  readonly shellVersion?: string
  /** Session-resolved sandbox mode for shell execution. */
  readonly sandboxMode?: SandboxMode
  /** Selected confinement runner for a confined sandbox mode. */
  readonly sandboxRunner?: SandboxRunner
  /** Enforcement completeness of the selected runner. */
  readonly sandboxEnforcement?: SandboxEnforcement
}
```
<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxotel--otel"></a>

### `ctx.otel` — `OTel`

Shared transport provider. Mounting creates no queue, identity, or network connection.

```ts cordis-catalog
/**
 * Create an independent ordinary-event channel with count-based batching.
 * The injected consumer must drain it during its fiber disposal.
 * @param options - transport, scope, resource, queue, and diagnostic settings selected by the consumer.
 * @returns the caller-owned channel; no state is shared with other channels.
 */
createEventReporter(options: EventLogOptions): EventLogReporter

/**
 * Create an independent byte-bounded Session-log channel.
 * Authorization and redaction precede reporting; the consumer owns shutdown and its outer deadline.
 * @param options - transport, scope, resource, queue, and diagnostic settings selected by the consumer.
 * @returns the caller-owned channel, preserving complete accepted events within the request byte ceiling.
 */
createSessionLogReporter(options: SessionLogOptions): SessionLogReporter

/**
 * Read settled shell and sandbox facts without waiting for background probes.
 * @param session - Session whose sandbox policy and working directory apply; absent for agentless calls.
 * @returns currently available facts; unsettled or unavailable members stay omitted.
 */
snapshotExecutionEnvironment(session?: Session): ExecutionEnvironmentSnapshot

/**
 * Start missing probes and wait for their bounded settlement.
 * @param session - Session whose sandbox policy and working directory apply; absent for agentless calls.
 * @param signal - optional cancellation that releases the waiter without rejecting.
 * @returns facts available when probes settle or the caller aborts.
 */
settleExecutionEnvironment(session?: Session, signal?: AbortSignal): Promise<ExecutionEnvironmentSnapshot>
```

Types: [Session](session.zh.md)

Source: [`packages/telemetry/otel/src/index.ts`](../../packages/telemetry/otel/src/index.ts)
<!-- END GENERATED cordis-surface -->