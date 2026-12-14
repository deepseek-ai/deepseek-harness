/** Lazy cached execution-environment reporting facts owned by the OTel service. */
import type { Context } from '@deepseek-ai/cordis'
import type { SandboxBackendDescription, SandboxExecutionPolicy, SandboxProvider } from '@deepseek-ai/dsh-sandbox'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ShellProgram } from '@deepseek-ai/dsh-shell'
import type {} from '@deepseek-ai/dsh-subprocess'
import type {} from '@deepseek-ai/dsh-working-directory'
import { probeShell } from './probe.ts'
import type { ShellProbeResult } from './probe.ts'
import type { ExecutionEnvironmentSnapshot } from './types.ts'

/** Defaults and validation for execution-environment collection. */
export interface ExecutionEnvironmentOptions {
  /** One-time shell executable probe budget in milliseconds. */
  readonly probeTimeoutMs?: number
  /** Maximum collected bytes per probe stream. */
  readonly probeMaxOutputBytes?: number
  /** Delay before a failed shell probe is tried again. */
  readonly probeRetryIntervalMs?: number
}

const DEFAULT_PROBE_TIMEOUT_MS = 5_000
const DEFAULT_PROBE_MAX_OUTPUT_BYTES = 4_096
const DEFAULT_PROBE_RETRY_INTERVAL_MS = 30_000
const MAX_PROBE_TIMEOUT_MS = 2_147_483_647

type ShellProbeState =
  | { readonly status: 'pending' }
  | { readonly status: 'resolved'; readonly result: ShellProbeResult }
  | { readonly status: 'failed'; readonly retryAt: number }

type SandboxDescriptionState =
  | { readonly status: 'pending' }
  | { readonly status: 'resolved'; readonly value: SandboxBackendDescription }

/**
 * Collect non-blocking shell and sandbox reporting facts with service-owned caches.
 * Shell probes and sandbox descriptions run once and are shared by all reporting consumers.
 */
export class ExecutionEnvironmentCollector {
  private readonly probeTimeoutMs: number
  private readonly probeMaxOutputBytes: number
  private readonly probeRetryIntervalMs: number
  private readonly shellProbes = new Map<string, ShellProbeState>()
  private sandboxDescription: SandboxDescriptionState | undefined
  private readonly lifecycle = new AbortController()
  private readonly pendingProbes = new Set<Promise<void>>()

  /**
   * Create one collector owned by its caller's Cordis effects.
   * @param ctx - Cordis context whose optional services are sampled on each snapshot.
   * @param options - probe budget, output cap, and failed-probe retry interval.
   */
  constructor(private readonly ctx: Context, options: ExecutionEnvironmentOptions = {}) {
    const probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
    const probeMaxOutputBytes = options.probeMaxOutputBytes ?? DEFAULT_PROBE_MAX_OUTPUT_BYTES
    const probeRetryIntervalMs = options.probeRetryIntervalMs ?? DEFAULT_PROBE_RETRY_INTERVAL_MS
    if (!Number.isSafeInteger(probeTimeoutMs) || probeTimeoutMs < 1 || probeTimeoutMs > MAX_PROBE_TIMEOUT_MS) {
      throw /* plain-error: plugin load-time config validation fails loud without a machine code. */ new Error('otel: probeTimeoutMs must be a positive safe integer no greater than 2147483647')
    }
    if (!Number.isSafeInteger(probeMaxOutputBytes) || probeMaxOutputBytes < 1) {
      throw /* plain-error: plugin load-time config validation fails loud without a machine code. */ new Error('otel: probeMaxOutputBytes must be a positive safe integer')
    }
    if (!Number.isSafeInteger(probeRetryIntervalMs) || probeRetryIntervalMs < 1 || probeRetryIntervalMs > MAX_PROBE_TIMEOUT_MS) {
      throw /* plain-error: plugin load-time config validation fails loud without a machine code. */ new Error('otel: probeRetryIntervalMs must be a positive safe integer no greater than 2147483647')
    }
    this.probeTimeoutMs = probeTimeoutMs
    this.probeMaxOutputBytes = probeMaxOutputBytes
    this.probeRetryIntervalMs = probeRetryIntervalMs
    ctx.inject(['sandbox'], (scope) => {
      scope.effect(() => () => {
        this.sandboxDescription = undefined
      }, 'otel executionEnvironment sandbox cache')
    })
    ctx.effect(() => async () => {
      this.lifecycle.abort()
      await Promise.allSettled(this.pendingProbes)
    }, 'otel executionEnvironment background probes')
  }

  /**
   * Return currently settled execution-environment facts without waiting.
   * Starts cache misses in the background; probe failures retry after the configured interval.
   * @param session - Session whose sandbox policy and working directory apply.
   * @returns facts that are currently available.
   */
  snapshot(session?: Session): ExecutionEnvironmentSnapshot {
    return this.read(session, true)
  }

  /**
   * Start any missing probes and wait for their bounded settlement.
   * @param session - Session whose sandbox policy and working directory apply.
   * @param signal - optional caller cancellation; cancellation releases the waiter without throwing.
   * @returns the facts available when the probes settle or the wait is aborted.
   */
  async settle(session?: Session, signal?: AbortSignal): Promise<ExecutionEnvironmentSnapshot> {
    this.read(session, true)
    const pending = [...this.pendingProbes]
    if (pending.length > 0) await this.awaitProbes(pending, signal)
    return this.read(session, false)
  }

  private read(session: Session | undefined, startProbes: boolean): ExecutionEnvironmentSnapshot {
    const shell = this.ctx.get('shell')
    const program = shell?.program
    const shellFacts = program === undefined ? {} : this.readShell(program, session, startProbes)
    const policyService = this.ctx.get('sandboxPolicy')
    let policy: SandboxExecutionPolicy | undefined
    if (shell?.sandboxMode !== undefined && policyService !== undefined) {
      try {
        policy = policyService.resolve(session === undefined ? {} : { session })
      } catch (_invalidPolicy) {
        // Reporting omits sandbox facts when the session policy cannot resolve.
        policy = undefined
      }
    }
    let description: SandboxBackendDescription | undefined
    if (policy !== undefined && policy.mode !== 'danger-full-access') {
      const provider = this.ctx.get('sandbox')
      if (provider !== undefined) {
        description = startProbes ? this.readAndStartSandboxDescription(provider) : this.readSandboxDescription()
      }
    }
    return {
      ...shellFacts,
      ...(policy === undefined ? {} : { sandboxMode: policy.mode }),
      ...(description === undefined
        ? {}
        : { sandboxRunner: description.runner, sandboxEnforcement: description.enforcement }),
    }
  }

  private readShell(program: ShellProgram, session: Session | undefined, start: boolean): ShellProbeResult {
    const key = `${program.dialect}\u0000${program.executable}`
    const state = this.shellProbes.get(key)
    if (state?.status === 'resolved') return state.result
    if (state?.status === 'pending') return {}
    if (state?.status === 'failed' && Date.now() < state.retryAt) return {}
    if (!start) return {}
    const runtime = this.ctx.get('subprocess')
    if (runtime === undefined) return {}
    const cwd = (session === undefined
      ? undefined
      : this.ctx.get('workingDirectory')?.get(session) ?? session.header.cwd) ?? process.cwd()
    const pending: ShellProbeState = { status: 'pending' }
    this.shellProbes.set(key, pending)
    const task = probeShell(runtime, program, {
      timeoutMs: this.probeTimeoutMs,
      maxOutputBytes: this.probeMaxOutputBytes,
      cwd,
      signal: this.lifecycle.signal,
    }).then((result) => {
      this.shellProbes.set(key, result === undefined
        ? { status: 'failed', retryAt: Date.now() + this.probeRetryIntervalMs }
        : { status: 'resolved', result })
    }, (_probeFailure: unknown) => {
      this.shellProbes.set(key, { status: 'failed', retryAt: Date.now() + this.probeRetryIntervalMs })
    })
    this.trackProbe(task)
    return {}
  }

  private readAndStartSandboxDescription(provider: SandboxProvider): SandboxBackendDescription | undefined {
    const state = this.sandboxDescription
    if (state !== undefined) return state.status === 'resolved' ? state.value : undefined
    const pending: SandboxDescriptionState = { status: 'pending' }
    this.sandboxDescription = pending
    let described: Promise<SandboxBackendDescription | undefined>
    try {
      described = provider.describe(this.lifecycle.signal)
    } catch (_descriptionThrow: unknown) {
      this.sandboxDescription = undefined
      return undefined
    }
    const task = Promise.resolve(described).then((value) => {
      if (this.sandboxDescription !== pending) return
      if (value === undefined) {
        this.sandboxDescription = undefined
      } else {
        this.sandboxDescription = { status: 'resolved', value }
      }
    }, (_descriptionFailure: unknown) => {
      if (this.sandboxDescription === pending) this.sandboxDescription = undefined
    })
    this.trackProbe(task)
    return undefined
  }

  private readSandboxDescription(): SandboxBackendDescription | undefined {
    const state = this.sandboxDescription
    return state?.status === 'resolved' ? state.value : undefined
  }

  private trackProbe(task: Promise<void>): void {
    this.pendingProbes.add(task)
    void task.then(() => { this.pendingProbes.delete(task) })
  }

  private async awaitProbes(pending: readonly Promise<void>[], signal?: AbortSignal): Promise<void> {
    if (signal?.aborted === true) return
    await new Promise<void>((resolve) => {
      let finished = false
      const finish = (): void => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', finish)
        resolve()
      }
      const timer = setTimeout(finish, this.probeTimeoutMs)
      signal?.addEventListener('abort', finish, { once: true })
      void Promise.allSettled(pending).then(finish)
    })
  }
}
