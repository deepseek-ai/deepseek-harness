/** Bound writer processes and keep primary and cleanup errors available in CLI reports. */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/**
 * Run a recorder-owned command without a shell. Await exit on cancellation
 * before removing the npm project or the Session home.
 * @param command - executable to launch.
 * @param args - literal argument list.
 * @param options - complete environment, directory and timeout in milliseconds.
 * @param signal - CLI shutdown or a scripted interruption at a durable checkpoint.
 * @returns The captured streams for a zero exit status.
 */
export async function execute(
  command: string, args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeout: number; maxBuffer?: number },
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const task = run(command, args, { ...options, killSignal: 'SIGKILL' })
  const stop = () => { task.child.kill('SIGKILL') }
  signal.addEventListener('abort', stop, { once: true })
  try {
    return await task
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

/**
 * Retain a second failure when rolling back a partial allocation or checking a refused Session.
 * @param error - primary failure.
 * @param cleanup - operation required even when the primary operation failed.
 * @returns Always rejects, with both errors in order when cleanup fails.
 */
export async function failAfter(error: unknown, cleanup: () => Promise<void>): Promise<never> {
  try {
    await cleanup()
  } catch (secondary) {
    throw new AggregateError([error, secondary], 'Operation and cleanup both failed')
  }
  throw error
}

function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  if (error.name === 'SuppressedError' && 'suppressed' in error && 'error' in error) {
    return [describe(error.suppressed), describe(error.error)].join(' / ')
  }
  if (error instanceof AggregateError) return [error.message, ...error.errors.map(describe)].join(' / ')
  const result = [error.name]
  if ('code' in error && (typeof error.code === 'number' || typeof error.code === 'string')) result.push(String(error.code))
  if ('signal' in error && typeof error.signal === 'string') result.push(error.signal)
  result.push(error.message)
  if ('stderr' in error && typeof error.stderr === 'string' && !error.message.includes(error.stderr)) {
    result.push(error.stderr)
  } else if ('stdout' in error && typeof error.stdout === 'string' && error.stdout && 'code' in error
    && error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    result.push(error.stdout)
  }
  if (error.cause !== undefined) result.push(describe(error.cause))
  return result.join(' ')
}

/**
 * Keep the operation and the last diagnostic, redacting before truncation.
 * @param error - error or group of failures.
 * @param key - live API credential to remove when present.
 * @returns Diagnostic of at most 1,200 characters.
 */
export function detail(error: unknown, key?: string) {
  const message = describe(error)
  const safe = key ? message.replaceAll(key, '[redacted]') : message
  if (safe.length <= 1_200) return safe
  return safe.slice(0, 400) + ' … ' + safe.slice(-797)
}
