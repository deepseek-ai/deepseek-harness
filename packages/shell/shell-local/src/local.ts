/**
 * Deadline and output handling for one command, including asynchronous sandbox preparation.
 * @module @deepseek-ai/dsh-shell-local/local
 */

import type { SubprocessHandle, SubprocessOutputReader } from '@deepseek-ai/dsh-subprocess'
import { deadline, timeoutOf } from '@deepseek-ai/dsh-timeout'
import type { CollectedOutput, ShellExecSpec, ShellExecution, ShellProcess, ShellProcessRead, ShellRunResult } from '@deepseek-ai/dsh-shell'

/** Project a settled collect-mode reader into the final CollectedOutput shape. */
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

/** Provider hooks for a single process, retained until its handle settles. */
interface CommandHooks {
  provider: string
  spawn(argv: readonly string[], signal: AbortSignal | undefined): SubprocessHandle
  onStarted: ((proc: ShellExecution) => void) | undefined
  onProcessDone(proc: ShellProcess, stderr: string, rejected: boolean, error?: unknown): void
}

/**
 * Apply the same deadline and cancellation signal to preparation and process execution.
 * @param spec - resolved command settings.
 * @param argvOrPrepare - exact arguments or cancellable preparation under the command deadline.
 * @param hooks - provider spawn and settlement operations.
 * @returns the handle after preparation, with provider failures reported through its result.
 */
export async function executeLocalCommand(
  spec: ShellExecSpec,
  argvOrPrepare: readonly string[] | ((signal: AbortSignal) => Promise<readonly string[]>),
  hooks: CommandHooks,
): Promise<ShellExecution> {
  // Deadline wiring by expiry policy. Each arm supplies the spawn signal,
  // the result projection's first-cause classification, and the disarm the
  // settlement continuation runs. `ShellExpiryPolicy` has exactly these two
  // members, so the `else` arm is `'none'`.
  let spawnSignal: AbortSignal | undefined
  let classify: () => { timedOut: boolean; aborted: boolean }
  let disarm = (): void => {}
  if (spec.onExpiry === 'kill') {
    // One fused deadline combines timeout and upstream cancellation; only
    // this executor's timeout reason counts as timedOut, outer deadlines as aborts.
    const d = deadline(spec.signal, spec.timeoutMs, 'BASH_TIMEOUT')
    spawnSignal = d.signal
    classify = () => {
      const timedOut = timeoutOf(d.signal, 'BASH_TIMEOUT') !== undefined
      return { timedOut, aborted: d.signal.aborted && !timedOut }
    }
    disarm = () => { d[Symbol.dispose]() }
  } else {
    // No deadline: callers stop the process through kill() or spec.signal.
    spawnSignal = spec.signal
    classify = () => ({ timedOut: false, aborted: spec.signal?.aborted === true })
  }

  let argv: readonly string[] = []
  let preparationTimedOut = false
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
      if (!classify().timedOut) {
        disarm()
        throw error
      }
      preparationTimedOut = true
    } finally { signal.removeEventListener('abort', abort) }
  } else { argv = argvOrPrepare }

  // A synchronous spawn throw (pre-aborted signal, alternative subprocess
  // implementations) is contained into the same settled-killed shape as an
  // asynchronous spawn rejection, so execute() itself never throws for a
  // spawn problem and result() carries the failure uniformly.
  let running: SubprocessHandle | undefined
  let syncSpawnError: { error: unknown } | undefined
  try {
    if (!preparationTimedOut) {
      running = hooks.spawn(argv, spawnSignal)
    }
  } catch (error) {
    syncSpawnError = { error }
  }
  const emptyReader: SubprocessOutputReader = {
    readFrom: () => ({ text: '', lossy: false, nextOffset: 0 }),
  }
  const collected = running !== undefined
    ? collectedStreams(hooks.provider, running)
    : { stdout: emptyReader, stderr: emptyReader }
  const spawnThrow = (): unknown => (syncSpawnError as { error: unknown }).error
  let spawned: SubprocessHandle['done']
  if (preparationTimedOut) spawned = Promise.resolve({ exitCode: null, signal: null })
  else if (running !== undefined) spawned = running.done
  else {
    // Keep the original throw even when the provider threw a non-Error value.
    // eslint-disable-next-line prefer-promise-reject-errors
    spawned = Promise.reject(spawnThrow())
  }

  // A provider rejection produces no process output, so the subprocess
  // service has nothing to buffer: once the provider rejected, its
  // stage-neutral note is the whole stderr stream for every reader. The
  // observed reader serves it at offset 0, the consuming read folds it in
  // exactly once, and the retained error is the result() projection's
  // rejection.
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
      hooks.onProcessDone(proc, collected.stderr.readFrom(0).text, false)
      disarm()
    }, (error: unknown) => {
      // A live handle whose rejection follows this execution's own
      // termination — kill() or the spawn signal's abort — reports its
      // terminal outcome: a provider that terminated the range before the
      // target started has no exit to report and rejects with the
      // cancellation reason instead. The result projection classifies it
      // from the deadline wiring; nothing is a provider failure. A
      // synchronous spawn throw never produced a handle and stays a failure.
      if (running !== undefined && (proc.status === 'killed' || spawnSignal?.aborted === true)) {
        proc.status = 'killed'
        hooks.onProcessDone(proc, collected.stderr.readFrom(0).text, false)
        disarm()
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
      hooks.onProcessDone(proc, providerFailure.note, true, error)
      disarm()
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
        // Infrastructure-failure parity with the historical foreground path:
        // a spawn that never produced a process rejects the projection.
        if (providerFailure !== undefined) throw providerFailure.error
        return {
          exitCode: proc.exitCode,
          signal: proc.signal,
          ...classify(),
          timeoutMs: spec.timeoutMs,
          stdout: finalOutput(collected.stdout),
          stderr: finalOutput(collected.stderr),
        }
      })
      return resultPromise
    },
  }
  if (!preparationTimedOut) hooks.onStarted?.(proc)
  return proc
}
