/** One managed helper process, with a readiness handshake and correlated JSON requests. */
import { randomUUID } from 'node:crypto'
import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess'
import type { z } from 'zod'
import { HelperError, messageSchema } from './protocol.ts'

type Message = z.infer<typeof messageSchema>
type Event = Extract<Message, { event: 'ended' | 'resized' }>

/**
 * The helper process as this Host reaches it: Desktop's own child over its pipes, or a companion the platform helper
 * started whose standard streams arrive over a socket.
 */
export type HelperProcess = Pick<SubprocessHandle, 'stdin' | 'stdout' | 'done' | 'terminate' | 'waitForExit'>

/** Owns the process through managed-range quiescence; stdin EOF requests cooperative capture shutdown. */
export class Helper {
  private readonly handle: HelperProcess
  private readonly pending = new Map<string, ReturnType<typeof Promise.withResolvers<Record<string, unknown>>>>()
  private readonly ready = Promise.withResolvers<undefined>()
  private buffer: Buffer = Buffer.alloc(0)
  private lookupSequence = 0
  private started = false
  private failed = false
  private closing: Promise<void> | undefined
  private readonly timer: ReturnType<typeof setTimeout>

  /** @param handle Started helper process. @param timeout Readiness, command and shutdown deadline.
   * @param event Validated capture notification. @param exited Terminal process notification.
   */
  constructor(handle: HelperProcess, private readonly timeout: number,
    private readonly event: (event: Event) => void, private readonly exited: () => void) {
    this.handle = handle
    this.timer = setTimeout(() => { this.fail(new HelperError('native-error', 'Application capture helper did not become ready.')) }, timeout)
    void this.ready.promise.catch((_error: unknown) => {
      // Requests observe readiness failures; exits before a request must not produce unhandled rejections.
    })
    this.handle.stdout?.on('data', (chunk: Buffer) => { this.read(chunk) })
    this.handle.stdout?.on('error', () => { this.fail(new HelperError('native-error', 'Application capture helper output failed.')) })
    this.handle.stdin?.on('error', () => { this.fail(new HelperError('native-error', 'Application capture helper input failed.')) })
    void this.handle.done.then(() => { this.fail(new HelperError('native-error', 'Application capture helper exited.')) },
      (error: unknown) => {
        const detail = error instanceof Error ? error.message : String(error)
        this.fail(new HelperError('native-error', `Application capture helper could not start: ${detail}`))
      })
  }

  private read(chunk: Buffer): void {
    if (this.failed) return
    const data = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk
    let start = 0
    while (start < data.length) {
      const newline = data.indexOf(10, start)
      if ((newline < 0 ? data.length : newline) - start > 64 * 1024) {
        this.fail(new HelperError('native-error', 'Application capture response is too large.'))
        return
      }
      if (newline < 0) break
      const line = data.toString('utf8', start, newline)
      start = newline + 1
      let message: Message
      try { message = messageSchema.parse(JSON.parse(line)) } catch (_error) {
        // Malformed output invalidates all pending operations, not only the current line.
        this.fail(new HelperError('native-error', 'Application capture helper sent an invalid response.'))
        return
      }
      if (!this.started) {
        if (!('event' in message) || message.event !== 'ready') { this.fail(new HelperError('native-error', 'Application capture helper handshake failed.'))
          return }
        this.started = true
        clearTimeout(this.timer)
        this.ready.resolve(undefined)
      } else if ('event' in message) {
        if (message.event === 'ready') { this.fail(new HelperError('native-error', 'Application capture helper repeated its handshake.'))
          return }
        this.event(message)
      } else {
        const request = this.pending.get(message.id)
        // Read-only lookups can finish after their caller cancels or reaches its deadline.
        if (!request && this.isIssuedLookup(message.id)) continue
        if (request === undefined) { this.fail(new HelperError('native-error', 'Application capture helper returned an unknown request.'))
          return }
        this.pending.delete(message.id)
        if (message.ok) request.resolve(message.result)
        else request.reject(new HelperError(message.error.code, message.error.message))
      }
    }
    this.buffer = data.subarray(start)
  }

  private isIssuedLookup(id: string): boolean {
    return /^lookup-[1-9]\d*$/u.test(id) && Number(id.slice(7)) <= this.lookupSequence
  }

  private fail(error: Error): void {
    if (this.failed) return
    this.failed = true
    clearTimeout(this.timer)
    this.ready.reject(error)
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear()
    this.exited()
    this.handle.terminate()
  }

  /** Send a command after readiness. A producer connection has its own native deadline before the helper response grace.
   * @param command - Command fields without the Host-owned request id.
   * @param signal Lifetime of a read-only window lookup.
   * @returns Parsed result object; its operation owner validates the fields.
   */
  async request(command: Record<string, unknown> & { connectTimeoutMs?: number }, signal?: AbortSignal): Promise<Record<string, unknown>> {
    signal?.throwIfAborted()
    const interrupted = Promise.withResolvers<never>()
    const abort = (): void => { interrupted.reject(signal?.reason) }
    signal?.addEventListener('abort', abort, { once: true })
    try {
      await Promise.race([this.ready.promise, interrupted.promise])
      signal?.throwIfAborted()
      return await this.send(command, interrupted.promise)
    } finally { signal?.removeEventListener('abort', abort) }
  }

  private async send(command: Record<string, unknown> & { connectTimeoutMs?: number },
    interrupted: Promise<never>): Promise<Record<string, unknown>> {
    if (this.failed || this.closing !== undefined) throw new HelperError('native-error', 'Application capture helper is closed.')
    const stdin = this.handle.stdin
    if (stdin === undefined) throw new HelperError('native-error', 'Application capture helper input is unavailable.')
    const lookup = command.op === 'resolveWindow'
    const id = lookup ? `lookup-${++this.lookupSequence}` : randomUUID()
    const pending = Promise.withResolvers<Record<string, unknown>>()
    this.pending.set(id, pending)
    stdin.write(JSON.stringify({ ...command, id }) + '\n', (error) => {
      if (error) this.fail(new HelperError('native-error', 'Application capture command failed.'))
    })
    const unresponsive = (): void => {
      const error = new HelperError('native-error', 'Application capture command timed out.')
      if (lookup) pending.reject(error)
      else this.fail(error)
    }
    // Each configured interval fits a Node timer, even when their sum exceeds its maximum delay.
    let timer = command.connectTimeoutMs === undefined
      ? setTimeout(unresponsive, this.timeout)
      : setTimeout(() => { timer = setTimeout(unresponsive, this.timeout) }, command.connectTimeoutMs)
    try { return await Promise.race([pending.promise, interrupted]) } finally {
      clearTimeout(timer)
      this.pending.delete(id)
    }
  }

  /** Close stdin, wait a bounded grace, then terminate and await the managed range.
   * @returns Completion after the process range is quiescent.
   */
  close(): Promise<void> {
    this.closing ??= this.shutdown()
    return this.closing
  }

  private async shutdown(): Promise<void> {
    this.handle.stdin?.end()
    const timer = setTimeout(() => { this.handle.terminate() }, this.timeout)
    try { await this.handle.waitForExit() } finally { clearTimeout(timer)
      this.fail(new HelperError('native-error', 'Application capture helper is closed.')) }
  }
}
