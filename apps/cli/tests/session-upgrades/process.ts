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
  const { timeout, ...settings } = options
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeout)])
  const task = run(command, args, { ...settings, killSignal: 'SIGKILL' })
  const stop = () => { task.child.kill('SIGKILL') }
  deadline.addEventListener('abort', stop, { once: true })
  try {
    return await task
  } catch (error) {
    if (signal.aborted) throw new Error(`Cancelled ${command}`, { cause: signal.reason })
    if (deadline.aborted) throw new Error(`Timed out running ${command} after ${timeout} ms`, { cause: error })
    throw error
  } finally {
    deadline.removeEventListener('abort', stop)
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
  }
  if ('stdout' in error && typeof error.stdout === 'string' && error.stdout && 'code' in error
    && error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    result.push('Captured stdout before buffer limit:', error.stdout)
  }
  if (error.cause !== undefined) result.push(describe(error.cause))
  return result.join(' ')
}

/**
 * Keep the operation and the last diagnostic, redacting before truncation.
 * @param error - error or group of failures.
 * @param key - live API credential to remove when present.
 * @param baseURL - explicit live endpoint to redact even when a request fails.
 * @returns Diagnostic of at most 1,200 characters.
 */
export function detail(error: unknown, key?: string, baseURL?: string) {
  const message = describe(error)
  let safe = message
  if (key) safe = safe.replaceAll(key, '[redacted]')
  if (baseURL && URL.canParse(baseURL)) {
    const host = new URL(baseURL).hostname
    safe = safe.replaceAll(baseURL, '[endpoint]')
    if (host) safe = safe.replaceAll(host, '[host]')
  }
  if (safe.length <= 1_200) return safe
  return safe.slice(0, 400).replace(/\p{Surrogate}$/u, '') + ' … ' + safe.slice(-797).replace(/^\p{Surrogate}/u, '')
}
