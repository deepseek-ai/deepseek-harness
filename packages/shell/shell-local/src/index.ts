/**
 * Shared provider base for one-shot shell commands run through ctx.subprocess.
 * @module @deepseek-ai/dsh-shell-local
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { HarnessError, errorMessage } from '@deepseek-ai/dsh-error'
import { ShellExecutor } from '@deepseek-ai/dsh-shell'
import type { CollectedOutput, ShellExecRequest, ShellExecSpec, ShellExecution, ShellProcess, ShellProcessRead, ShellRunResult } from '@deepseek-ai/dsh-shell'
import type { SubprocessCollect, SubprocessHandle, SubprocessOutputReader, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { clampTimeout, deadline, type Deadline, MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'

/** Default SIGTERM→SIGKILL grace period. */
const DEFAULT_GRACE_MS = 3_000

/** Default per-stream spill cap (the `maxSpillBytes` config). */
const DEFAULT_MAX_SPILL_BYTES = 64 * 1024 * 1024

/** Live command settings shared by the local Bash and PowerShell plugins. */
export const LocalShellConfigFields = {
  cwd: z.string().volatile(),
  timeoutMs: z.number().default(120_000).volatile(),
  maxTimeoutMs: z.number().default(600_000).volatile(),
  maxOutputBytes: z.number().default(64_000).volatile(),
  maxSpillBytes: z.number().default(DEFAULT_MAX_SPILL_BYTES).volatile(),
  graceMs: z.number().default(DEFAULT_GRACE_MS).volatile(),
}

/** Validated plugin configuration with live command budgets. */
export interface LocalShellConfig {
  /** Default working directory for commands (default: process.cwd()). */
  cwd: Volatile<string | undefined>
  /** Default foreground timeout in milliseconds. */
  timeoutMs: Volatile<number>
  /** Upper bound for per-call timeout overrides. */
  maxTimeoutMs: Volatile<number>
  /** Per-stream in-memory output cap; overflow spills to a temp file. */
  maxOutputBytes: Volatile<number>
  /** Per-stream spill-file cap; larger streams retain only their in-memory tail. */
  maxSpillBytes: Volatile<number>
  /** Grace period for kill escalation and inherited pipes; at most `MAX_TIMER_DELAY_MS`. */
  graceMs: Volatile<number>
}

/**
 * Correct the provider settings for `LOCAL_SHELL_INVALID_CONFIG` or the
 * per-command overrides for `LOCAL_SHELL_INVALID_REQUEST` before retrying.
 */
export type LocalShellErrorCode = 'LOCAL_SHELL_INVALID_CONFIG' | 'LOCAL_SHELL_INVALID_REQUEST'

/** Invalid command budgets prevent resolution before a process can start. */
export class LocalShellError extends HarnessError {
  override readonly code: LocalShellErrorCode

  /**
   * @param message - provider, field and constraint.
   * @param code - identifies which input needs correction.
   * @param options - preserves the original failure when a dependency rejects an input.
   */
  constructor(message: string, code: LocalShellErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'LocalShellError'
    this.code = code
  }
}

function assertPositiveFinite(provider: string, field: string, value: number, code: LocalShellErrorCode): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new LocalShellError(`${provider}: ${field} must be a positive finite number`, code)
  }
}

/** Live settings can change after the provider loads. Check them before applying request overrides. */
function assertServiceableShellConfig(provider: string, config: LocalShellConfig): void {
  for (const field of ['timeoutMs', 'maxTimeoutMs', 'maxOutputBytes', 'maxSpillBytes', 'graceMs'] as const) {
    assertPositiveFinite(provider, field, config[field].get(), 'LOCAL_SHELL_INVALID_CONFIG')
  }
  if (config.graceMs.get() > MAX_TIMER_DELAY_MS) {
    throw new LocalShellError(`${provider}: graceMs must be no greater than ${MAX_TIMER_DELAY_MS}`, 'LOCAL_SHELL_INVALID_CONFIG')
  }
}

/** Read the retained tail independently of the consuming output cursor. */
function finalOutput(reader: SubprocessOutputReader): CollectedOutput {
  const read = reader.readFrom(0)
  return {
    text: read.text,
    truncated: read.lossy,
    ...read.spillPath !== undefined ? { spillPath: read.spillPath } : {},
  }
}

/** The collect-mode readers the executor itself requested (present by construction). */
function collectedStreams(provider: string, handle: SubprocessHandle): { stdout: SubprocessOutputReader; stderr: SubprocessOutputReader } {
  const { stdout, stderr } = handle.collected
  /* v8 ignore start -- collect dispositions expose both readers by the seam contract; defensive. */
  if (stdout === undefined || stderr === undefined) {
    throw /* plain-error: A requested collection reader must exist. */ new Error(`${provider}: subprocess implementation dropped a requested collect stream`)
  }
  /* v8 ignore stop */
  return { stdout, stderr }
}

/**
 * Runs a fresh command through ctx.subprocess. Providers choose argv and
 * terminal settings. The command deadline includes asynchronous confinement.
 * Subclasses attach sandbox facts before the handle reports completion.
 */
export abstract class LocalShellExecutor<C extends LocalShellConfig> extends ShellExecutor {
  static inject = ['subprocess']

  constructor(
    ctx: Context,
    readonly config: C,
    private readonly provider: string,
    private readonly environment: Readonly<Record<string, string>>,
  ) {
    super(ctx)
  }

  /**
   * @param spec - the resolved command before confinement.
   * @returns the executable followed by its arguments.
   */
  protected abstract argv(spec: ShellExecSpec): readonly string[]

  /**
   * Apply the configured budgets and working directory without starting a process.
   * @param request - command and per-call overrides. An omitted workdir uses
   *   the configured cwd or the current process directory.
   * @returns the resolved spec with the timeout capped at `maxTimeoutMs`.
   * @throws LocalShellError for an invalid live budget or request override.
   */
  resolve(request: ShellExecRequest): ShellExecSpec {
    assertServiceableShellConfig(this.provider, this.config)
    const defaultTimeout = this.config.timeoutMs.get()
    const maxTimeout = this.config.maxTimeoutMs.get()
    let timeoutMs: number
    try {
      timeoutMs = clampTimeout(request.timeoutMs, defaultTimeout, maxTimeout, `${this.provider}: request.timeoutMs`)
    } catch (cause) {
      throw new LocalShellError(errorMessage(cause), 'LOCAL_SHELL_INVALID_REQUEST', { cause })
    }
    const stdoutMaxBytes = request.stdoutMaxBytes ?? this.config.maxOutputBytes.get()
    assertPositiveFinite(this.provider, 'request.stdoutMaxBytes', stdoutMaxBytes, 'LOCAL_SHELL_INVALID_REQUEST')
    return {
      command: request.command,
      workdir: request.workdir ?? this.config.cwd.get() ?? process.cwd(),
      timeoutMs,
      onExpiry: request.onExpiry ?? 'kill',
      stdoutMaxBytes,
      ...request.signal ? { signal: request.signal } : {},
      // Carry stdin/ordinary env/trusted dshEnv through verbatim — optional,
      // no config default. The subprocess service owns the scrub and merge order.
      ...request.stdin !== undefined ? { stdin: request.stdin } : {},
      ...request.env !== undefined ? { env: request.env } : {},
      ...request.dshEnv !== undefined ? { dshEnv: request.dshEnv } : {},
      // Carry a sandbox policy through verbatim: this executor never
      // confines, so the field is inert here (the seam contract) — a
      // sandboxing subclass overrides resolve() to stamp its default instead.
      sandboxPolicy: request.sandboxPolicy,
    }
  }

  /** Map one resolved shell spec and explicit argv onto a fully-specified subprocess spawn. */
  private spawnSpec(
    spec: ShellExecSpec,
    argv: readonly string[],
    signal: AbortSignal | undefined,
  ): SubprocessSpawnSpec {
    const collect = (maxBytes: number): SubprocessCollect =>
      ({ maxBytes, spill: { maxBytes: this.config.maxSpillBytes.get() } })
    return {
      argv,
      cwd: spec.workdir,
      stdio: {
        stdin: spec.stdin !== undefined ? { data: spec.stdin } : 'ignore',
        stdout: collect(spec.stdoutMaxBytes),
        stderr: collect(this.config.maxOutputBytes.get()),
      },
      graceMs: this.config.graceMs.get(),
      signal,
      // One explicit env map for the seam, layered so the trusted dshEnv
      // snapshot beats both the caller's env and the terminal overrides; the
      // subprocess service merges the whole map after its ambient scrub.
      env: { ...this.environment, ...spec.env, ...spec.dshEnv },
    }
  }

  async execute(spec: ShellExecSpec): Promise<ShellExecution> {
    return this.executeArgv(spec, this.argv(spec))
  }

  /**
   * Prepare and run one command under the same signal. Confinement may
   * replace the arguments before spawn. Settlement fixes the stop cause
   * before callers read the result.
   * @param spec - resolved execution settings and caller-owned command metadata.
   * @param argvOrPrepare - exact argv, or preparation using the execution cancellation signal.
   * @param onStarted - when supplied, installs provider facts synchronously after the
   *   spawn attempt, before settlement. Preparation expiry skips this hook.
   * @returns the prepared handle or a timed-out handle if preparation expires.
   *   Spawn failures settle the handle as killed and reject `result()`.
   * @throws The caller's cancellation reason or a preparation failure before spawn.
   */
  protected async executeArgv(
    spec: ShellExecSpec,
    argvOrPrepare: readonly string[] | ((signal: AbortSignal) => Promise<readonly string[]>),
    onStarted?: (process: ShellExecution) => void,
  ): Promise<ShellExecution> {
    let timer: Deadline | undefined
    let spawnSignal = spec.signal
    if (spec.onExpiry === 'kill') {
      timer = deadline(undefined, spec.timeoutMs, 'BASH_TIMEOUT')
      if (spawnSignal) spawnSignal = AbortSignal.any([spawnSignal, timer.signal])
      else spawnSignal = timer.signal
    }

    // A caller can use the same timeout code. Only the reason from this timer
    // identifies a local timeout, even if both signals fire before the child exits.
    function stopCause(): 'timeout' | 'abort' | undefined {
      if (!spawnSignal?.aborted) return undefined
      if (timer?.signal.aborted && timer.signal.reason === spawnSignal.reason) return 'timeout'
      return 'abort'
    }

    let argv: readonly string[] | undefined
    if (typeof argvOrPrepare === 'function') {
      const signal = spawnSignal ?? new AbortController().signal
      const cancelled = Promise.withResolvers<never>()
      const abort = (): void => { cancelled.reject(signal.reason) }
      signal.addEventListener('abort', abort, { once: true })
      try {
        argv = await Promise.race([
          Promise.resolve().then(() => { signal.throwIfAborted(); return argvOrPrepare(signal) }),
          cancelled.promise,
        ])
        signal.throwIfAborted()
      } catch (error) {
        if (stopCause() !== 'timeout') {
          timer?.[Symbol.dispose]()
          throw error
        }
        argv = undefined
      } finally { signal.removeEventListener('abort', abort) }
    } else { argv = argvOrPrepare }

    let running: SubprocessHandle | undefined
    let spawned: SubprocessHandle['done']
    if (argv === undefined) {
      spawned = Promise.resolve({ exitCode: null, signal: null })
    } else {
      try {
        running = this.ctx.subprocess.spawn(this.spawnSpec(spec, argv, spawnSignal))
        spawned = running.done
      } catch (error) {
        // Synchronous spawn failures use the same result and stderr paths as rejections.
        // eslint-disable-next-line prefer-promise-reject-errors
        spawned = Promise.reject(error)
      }
    }
    const emptyReader: SubprocessOutputReader = {
      readFrom: () => ({ text: '', lossy: false, nextOffset: 0 }),
    }
    const collected = running !== undefined
      ? collectedStreams(this.provider, running)
      : { stdout: emptyReader, stderr: emptyReader }

    // Observers can reread a provider failure by byte offset. A consuming
    // read appends the note once, after any unread stderr.
    let providerFailure: { error: unknown; note: string } | undefined
    let providerFailureReported = false
    const consumeProviderFailure = (): string => {
      if (providerFailure === undefined || providerFailureReported) return ''
      providerFailureReported = true
      return providerFailure.note
    }
    const observedStderr: SubprocessOutputReader = {
      readFrom: (fromByte) => {
        if (providerFailure === undefined) return collected.stderr.readFrom(fromByte)
        const note = Buffer.from(providerFailure.note, 'utf8')
        return { text: note.subarray(Math.min(fromByte, note.length)).toString('utf8'), nextOffset: note.length, lossy: false }
      },
    }

    // The caller may abort after done but before the first result() read.
    let cause: ReturnType<typeof stopCause>
    const settle = (): void => {
      cause = stopCause()
      timer?.[Symbol.dispose]()
      const stderr = providerFailure?.note ?? collected.stderr.readFrom(0).text
      this.onProcessDone(proc, stderr, providerFailure !== undefined, providerFailure?.error)
    }

    let stdoutOffset = 0
    let stderrOffset = 0
    let resultPromise: Promise<ShellRunResult> | undefined
    const proc: ShellExecution = {
      status: 'running',
      exitCode: null,
      signal: null,
      observed: { stdout: collected.stdout, stderr: observedStderr },
      done: spawned.then((outcome) => {
        // Any signal termination is killed, including a command signaling itself.
        if (proc.status === 'running') {
          proc.status = spawnSignal?.aborted === true || outcome.signal !== null ? 'killed' : 'completed'
        }
        proc.exitCode = outcome.exitCode
        proc.signal = outcome.signal
        settle()
      }, (error: unknown) => {
        // Termination before target startup can reject a live handle without
        // exit facts. A synchronous throw produced no handle and stays a failure.
        if (running !== undefined && (proc.status === 'killed' || spawnSignal?.aborted === true)) {
          proc.status = 'killed'
          settle()
          return
        }
        // Provider failures settle the handle as killed and surface on stderr for every reader.
        proc.status = 'killed'
        let detail = 'unprintable provider failure'
        try {
          detail = String(error)
        } catch (_unprintableRejection) {
          // A rejection value whose coercion throws keeps the fallback detail, so ShellProcess.done still settles.
        }
        providerFailure = { error, note: `subprocess failed before reporting an outcome: ${detail}` }
        settle()
      }),
      readOutput: (): ShellProcessRead => {
        const out = collected.stdout.readFrom(stdoutOffset)
        const err = collected.stderr.readFrom(stderrOffset)
        stdoutOffset = out.nextOffset
        stderrOffset = err.nextOffset

        const providerFailure = consumeProviderFailure()
        const failureSeparator = err.text.length > 0 && !err.text.endsWith('\n') ? '\n' : ''
        const errText = err.text
          + (providerFailure.length > 0 ? `${failureSeparator}${providerFailure}` : '')
        // Single newline between sections: stdout chunks usually end with one
        // already; add it only when missing.
        const separator = out.text.length > 0 && !out.text.endsWith('\n') ? '\n' : ''
        const delta = out.text
          + (errText.length > 0 ? `${separator}[stderr]\n${errText}` : '')
        return {
          delta,
          lossy: out.lossy || err.lossy,
          ...out.spillPath !== undefined ? { stdoutSpillPath: out.spillPath } : {},
          ...err.spillPath !== undefined ? { stderrSpillPath: err.spillPath } : {},
        }
      },
      kill: (): boolean => {
        if (proc.status !== 'running') return false
        proc.status = 'killed'
        running?.terminate()
        return true
      },
      result: (): Promise<ShellRunResult> => {
        resultPromise ??= proc.done.then(() => {
          if (providerFailure !== undefined) throw providerFailure.error
          return {
            exitCode: proc.exitCode,
            signal: proc.signal,
            timedOut: cause === 'timeout',
            aborted: cause === 'abort',
            timeoutMs: spec.timeoutMs,
            stdout: finalOutput(collected.stdout),
            stderr: finalOutput(collected.stderr),
          }
        })
        return resultPromise
      },
    }
    if (argv !== undefined) onStarted?.(proc)
    return proc
  }

  /**
   * Settlement hook for subclasses that attach execution facts to a process.
   * Called after exit facts or provider-failure output are stamped and before
   * {@link ShellProcess.done} resolves. The base implementation is intentionally
   * empty.
   * @param _proc - the settled process handle.
   * @param _stderr - the process's retained stderr tail used by subclasses for settlement classification.
   * @param _providerRejected - whether the subprocess promise rejected without a direct outcome.
   * @param _providerError - the provider rejection reason, which may itself be undefined.
   */
  protected onProcessDone(_proc: ShellProcess, _stderr: string, _providerRejected: boolean, _providerError?: unknown): void {}
}
