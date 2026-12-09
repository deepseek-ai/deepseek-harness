# OTel reporting

English | [中文](otel.zh.md)

The [OTel plugin](../../packages/telemetry/otel/README.md) registers `ctx.otel`, a shared factory for independent ordinary-event and Session-log channels and the owner of cached execution-environment snapshots. It owns transport, SDK batching, and local shell/sandbox probe caches. Business consumers inject the service, supply explicit transport/resource/scope options, and own each returned channel's shutdown.

UI feedback reaches the Session feedback services through their existing Remote APIs. Feedback recording authorizes the Session adapter's canonical-prefix capture and redaction before it reports through an OTel channel. Ordinary product consumers submit selected fields through the product adapter. The shared service has no automatic identity or capture policy: snapshot calls read local facts and start only their own bounded probes, while channels never share queues or requests.

The [product adapter](../../packages/host/product-telemetry-otel/README.md) and [Session adapter](../../packages/session/session-telemetry-otel/README.md) retain their deployment configuration and disposal deadlines. Consumers must not reuse a channel after shutdown. Mounting only the OTel service allocates no provider, transport, or probe.

## Execution environment snapshots

`snapshotExecutionEnvironment(session?)` returns the facts currently settled for an optional live Session and starts missing background probes without waiting. `settleExecutionEnvironment(session?, signal?)` starts the same probes and waits for the currently pending work up to `probeTimeoutMs`; the signal only releases that wait. Shell facts come from one bounded version invocation of the executable named by `ctx.shell.program`; sandbox mode comes from the Session-resolved policy, and runner facts come from a backend the sandbox provider already selected or can determine without probing. Missing services, unresolved probes, unavailable runners, and `danger-full-access` omit the affected members.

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

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [Session](session.md)

Source: [`packages/telemetry/otel/src/index.ts`](../../packages/telemetry/otel/src/index.ts)
<!-- END GENERATED cordis-surface -->