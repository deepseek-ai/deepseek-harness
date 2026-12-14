/**
 * Deadline and output handling for one command, including asynchronous sandbox preparation.
 * @module @deepseek-ai/dsh-shell-local/local
 */

import type { SubprocessHandle, SubprocessOutputReader } from '@deepseek-ai/dsh-subprocess'
import { deadline, type Deadline } from '@deepseek-ai/dsh-timeout'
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
 * @returns the prepared handle, or a timed-out handle if preparation expires.
 *   Process settlement fixes the stop cause before the first result read.
 * @throws The caller's cancellation reason or the preparation failure before publication.
 */
export async function executeLocalCommand(
  spec: ShellExecSpec,
  argvOrPrepare: readonly string[] | ((signal: AbortSignal) => Promise<readonly string[]>),
  hooks: CommandHooks,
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
      running = hooks.spawn(argv, spawnSignal)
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
    ? collectedStreams(hooks.provider, running)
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
  function settle(stderr: string): void {
    cause = stopCause()
    timer?.[Symbol.dispose]()
    hooks.onProcessDone(proc, stderr, providerFailure !== undefined, providerFailure?.error)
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
      settle(collected.stderr.readFrom(0).text)
    }, (error: unknown) => {
      // Termination before target startup can reject a live handle without
      // exit facts. A synchronous throw produced no handle and stays a failure.
      if (running !== undefined && (proc.status === 'killed' || spawnSignal?.aborted === true)) {
        proc.status = 'killed'
        settle(collected.stderr.readFrom(0).text)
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
      settle(providerFailure.note)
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
  if (argv !== undefined) hooks.onStarted?.(proc)
  return proc
}
