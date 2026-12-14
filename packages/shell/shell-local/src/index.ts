/**
 * Shared provider base for one-shot shell commands run through ctx.subprocess.
 * @module @deepseek-ai/dsh-shell-local
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { ShellExecutor } from '@deepseek-ai/dsh-shell'
import type { ShellExecRequest, ShellExecSpec, ShellExecution, ShellProcess } from '@deepseek-ai/dsh-shell'
import type { SubprocessCollect, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { clampTimeout, MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { executeLocalCommand } from './local.ts'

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

function assertPositiveFinite(provider: string, name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw /* plain-error: Preserve the provider configuration diagnostic. */ new Error(`${provider}: ${name} must be a positive finite number`)
  }
}

/**
 * Reject a resolved section this executor could not run with. The schema
 * expresses neither "positive and finite" nor the timer bound `graceMs` has to
 * fit, so a stored value that cannot be used fails at the next command.
 * @param provider - plugin name for diagnostics.
 * @param config - the live configuration, schema-valid by construction.
 * @throws Error naming the field that cannot be used.
 */
function assertServiceableShellConfig(provider: string, config: LocalShellConfig): void {
  assertPositiveFinite(provider, 'timeoutMs', config.timeoutMs.get())
  assertPositiveFinite(provider, 'maxTimeoutMs', config.maxTimeoutMs.get())
  assertPositiveFinite(provider, 'maxOutputBytes', config.maxOutputBytes.get())
  assertPositiveFinite(provider, 'maxSpillBytes', config.maxSpillBytes.get())
  assertPositiveFinite(provider, 'graceMs', config.graceMs.get())
  if (config.graceMs.get() > MAX_TIMER_DELAY_MS) {
    throw /* plain-error: Preserve the provider configuration diagnostic. */ new Error(`${provider}: graceMs must be no greater than ${MAX_TIMER_DELAY_MS}`)
  }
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
   * Resolve a request into a fully-specified spec: fill `workdir` from
   * `config.cwd` (else `process.cwd()`), and `timeoutMs` from
   * `config.timeoutMs`, capped at `config.maxTimeoutMs`. The tool layer calls
   * this before {@link execute}, so it receives explicit values and never
   * re-defaults.
   */
  resolve(request: ShellExecRequest): ShellExecSpec {
    assertServiceableShellConfig(this.provider, this.config)
    const timeoutMs = clampTimeout(
      request.timeoutMs,
      this.config.timeoutMs.get(),
      this.config.maxTimeoutMs.get(),
      `${this.provider}: request.timeoutMs`,
    )
    const stdoutMaxBytes = request.stdoutMaxBytes ?? this.config.maxOutputBytes.get()
    assertPositiveFinite(this.provider, 'request.stdoutMaxBytes', stdoutMaxBytes)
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
   * Execute an explicit argv with the lifecycle, environment, output,
   * deadline, and cancellation semantics of this executor. Subclasses use this
   * after replacing the public command's shell argv at an execution boundary.
   * @param spec - resolved execution settings and caller-owned command metadata.
   * @param argvOrPrepare - exact argv, or preparation using the execution cancellation signal.
   * @param onStarted - when supplied, installs provider facts synchronously after the
   *   spawn attempt, before settlement. Preparation expiry skips this hook.
   * @returns the live execution handle; spawn rejection settles the handle as
   *   killed while `result()` carries the same failure as its rejection.
   * @throws The caller's cancellation reason or a preparation failure before spawn.
   */
  protected executeArgv(
    spec: ShellExecSpec,
    argvOrPrepare: readonly string[] | ((signal: AbortSignal) => Promise<readonly string[]>),
    onStarted?: (process: ShellExecution) => void,
  ): Promise<ShellExecution> {
    return executeLocalCommand(spec, argvOrPrepare, {
      provider: this.provider,
      spawn: (argv, signal) => this.ctx.subprocess.spawn(this.spawnSpec(spec, argv, signal)),
      onStarted,
      onProcessDone: (proc, stderr, rejected, error) => { this.onProcessDone(proc, stderr, rejected, error) },
    })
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

export default LocalShellExecutor
