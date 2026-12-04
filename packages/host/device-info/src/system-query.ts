/** Bounded, cancellable queries of fixed operating-system metadata commands. */
import { execFile, type ChildProcess, type ExecFileOptionsWithStringEncoding } from 'node:child_process'
import type { DeviceInfoMissingReason, SystemCollectOptions } from './result-types.ts'

/** Successful stdout or an isolated query failure. */
export type QueryResult = { kind: 'value'; stdout: string } | { kind: 'missing'; reason: DeviceInfoMissingReason }

/**
 * Execute fixed argv without a shell; failures omit only dependent metadata.
 * @param command - operating-system executable, never event-supplied text.
 * @param args - fixed metadata query arguments.
 * @param options - output/time limits and owner lifetime.
 * @returns stdout or a fixed failure reason, after the child closes.
 */
export async function querySystem(command: string, args: readonly string[], options: SystemCollectOptions): Promise<QueryResult> {
  const captured = Promise.withResolvers<QueryResult>()
  const execution: ExecFileOptionsWithStringEncoding = {
    encoding: 'utf8', windowsHide: true, signal: options.signal, killSignal: 'SIGKILL',
    timeout: options.timeoutMillis, maxBuffer: options.maxOutputBytes,
  }
  let child: ChildProcess
  try {
    child = execFile(command, [...args], execution, (failure, stdout) => {
      if (!failure) {
        captured.resolve({ kind: 'value', stdout })
      } else {
        let reason: DeviceInfoMissingReason = 'query-failed'
        if (failure.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') reason = 'output-limit'
        else if (failure.killed && !options.signal.aborted) reason = 'timeout'
        captured.resolve({ kind: 'missing', reason })
      }
    })
  } catch (_error) {
    // Synchronous OS spawn failures create no child; other queries remain owned.
    return { kind: 'missing', reason: 'query-failed' }
  }
  // execFile can report abort before stdio closes; disposal owns both settlements.
  await new Promise<void>((resolve) => { child.once('close', () => { resolve() }) })
  return captured.promise
}
