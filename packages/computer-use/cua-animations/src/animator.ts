/** The animator process as this Host runs it: a child process that reads instructions on standard input. */
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import type { AppCastOverlayData, AppCastTarget } from '@deepseek-ai/dsh-app-cast'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { CuaOperationInput } from '@deepseek-ai/dsh-cua'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { SubprocessHandle, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { z } from 'zod'
import { PointerSample, planPointer } from './pointer-motion.ts'
import { PointerCue } from './cue.ts'

const Cursor = z.object({
  event: z.literal('cursor'), watch: z.number().int().positive(),
  rect: z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() }).strict().nullish(),
  cursor: PointerCue.nullable(),
}).strict()
const Reply = z.union([Cursor, PointerSample, z.object({ id: z.number().int(), error: z.string().optional() }).strict()])

interface Watch {
  readonly owner: SessionId
  readonly window: string
  readonly document: string | undefined
  readonly changed: (overlay: AppCastOverlayData | undefined) => void
}

/**
 * One instruction to the animator. `owner` names whose drawings a later `clear` removes, and `window` is the
 * provider-issued window identifier.
 *
 * - `configure` switches whether the animator uses its static reduced-motion presentation (combining with the
 *   operating system's reduced-motion setting) and refreshes active overlays immediately.
 * - `point` moves the pointer of `window` to `pointer`. Before animated playback the animator sends its current
 *   pose and the Host sends a matching `play` plan. The animator answers at the gesture's dispatch time, at most
 *   `timeoutMs` after receiving the instruction. The Host stops an
 *   animator that has not answered after twice that time.
 * - `settle` reports that the owner's operation on `window` has finished: the pointer stays for its time, the border
 *   of `window` lights for its time, and each then fades out (or ends immediately under reduced motion).
 * - `clear` ends the owner's time on every border and pointer; each one that no other owner keeps fades out (or ends
 *   immediately under reduced motion).
 */
export type AnimatorMessage =
  | { method: 'watch'; watch: number; owner: SessionId; window: string; document: string | undefined }
  | { method: 'unwatch'; watch: number }
  | { method: 'configure'; reducedMotion: boolean }
  | { method: 'point'; owner: string; window: string; pointer: Omit<Extract<CuaOperationInput, { type: 'pointer' }>, 'type'>; timeoutMs: number }
  | { method: 'settle'; owner: string; window: string }
  | { method: 'clear'; owner: string }

interface Pending extends PromiseWithResolvers<void> {
  pointer?: Extract<AnimatorMessage, { method: 'point' }>['pointer']
}

interface Running {
  readonly handle: SubprocessHandle
  readonly stdin: NonNullable<SubprocessHandle['stdin']>
  readonly pending: Map<number, Pending>
  /** Settles after the process has exited. */
  readonly exited: Promise<void>
  /** Set once this Host stops the process, whose exit is then expected; settles after that exit. */
  stopping?: Promise<void>
}

/**
 * Where a build of this package leaves the animator for a platform.
 * @param packageRoot - Directory of this package.
 * @param platform - Platform the Host runs on.
 * @param arch - CPU architecture the Host runs on.
 * @returns The executable path. Inside a packaged Desktop it names the copy unpacked beside `app.asar`.
 */
export function animatorExecutable(packageRoot: string, platform: NodeJS.Platform, arch: string): string {
  return resolve(packageRoot, 'native/bin', `${platform}-${arch}`, platform === 'win32' ? 'dsh-cua-animator.exe' : 'dsh-cua-animator')
    .replace(/([\\/])app\.asar(?=[\\/])/u, '$1app.asar.unpacked')
}

/** Forward each known native warning once per process. Keep the last 64 KiB of all stderr for an unexpected exit. */
function observeDiagnostics(stderr: NonNullable<SubprocessHandle['stderr']>, report: (error: unknown) => void): () => string {
  const unseen = new Set([
    'NATIVE_TRACKING_SYMBOLS', 'NATIVE_TRACKING_SUBSCRIBE', 'NATIVE_TRACKING_SELECT', 'NATIVE_TRACKING_HOOK',
    'NATIVE_BORDER', 'NATIVE_BORDER_WINDOW', 'NATIVE_FEEDBACK_CAPTURE', 'NATIVE_FEEDBACK_POINTER',
    'NATIVE_FEEDBACK_BORDER', 'NATIVE_FEEDBACK_INPUT', 'CUA border',
  ])
  const tailBytes = 65_536
  const maxLine = 256
  let tail = Buffer.alloc(0)
  let partial = ''
  stderr.on('error', report).on('data', (chunk: Buffer) => {
    const drop = Math.max(0, tail.length + chunk.length - tailBytes)
    tail = Buffer.concat([tail.subarray(drop), chunk.subarray(-tailBytes)])
    // Native diagnostics are short ASCII lines. Bound unterminated platform output independently of the exit tail.
    const text = partial + chunk.toString('utf8')
    const complete = text.lastIndexOf('\n') + 1
    partial = text.slice(complete, complete + maxLine + 1)
    for (const line of text.slice(0, complete).split('\n')) {
      const separator = line.indexOf(': ')
      if (separator < 0 || line.length > maxLine || !unseen.delete(line.slice(0, separator))) continue
      report(new HarnessError(line.trimEnd(), 'CUA_ANIMATOR_DIAGNOSTIC'))
    }
  })
  return () => tail.toString('utf8')
}

/**
 * Starts the animator on the first instruction and again after it exits. Each instruction is one JSON line with a
 * numeric `id` on the animator's standard input. Cursor visibility notifications share stdout with its replies.
 */
export class Animator {
  private current: Running | undefined
  private readonly stops = new Set<Promise<void>>()
  private readonly lifetime = new AbortController()
  private sequence = 0
  private readonly watches = new Map<number, Watch>()

  /**
   * @param subprocess - Managed process owner of each animator.
   * @param executable - Animator executable.
   * @param graceMs - Termination grace of an animator process.
   * @param report - Receives native diagnostics, unexpected exits and failed stops.
   */
  constructor(private readonly subprocess: Pick<SubprocessRuntime, 'spawn'>, private readonly executable: string,
    private readonly graceMs: number, private readonly report: (error: unknown) => void) {}

  /**
   * Observe the latest pointer motion and placement. Watching alone never launches the animator.
   * @param target Session, target window and preview document.
   * @param changed Receives pointer and geometry changes, or undefined on loss, including animator exit.
   * @returns Disposer ending this watch without affecting other viewers.
   */
  watch(target: AppCastTarget, changed: Watch['changed']): () => void {
    const { sessionId: owner, windowId: window, documentId } = target
    const document = window === documentId ? undefined : documentId
    const watch = ++this.sequence
    this.watches.set(watch, { owner, window, document, changed })
    if (this.current) void this.request({ method: 'watch', watch, owner, window, document }).catch(this.report)
    return () => {
      if (this.watches.delete(watch) && this.current) void this.request({ method: 'unwatch', watch }).catch(this.report)
    }
  }

  private notify(watch: Watch, overlay: AppCastOverlayData | undefined): void {
    try { watch.changed(overlay) } catch (error) { this.report(error) }
  }

  private disconnected(running: Running): void {
    if (this.current !== running) return
    this.current = undefined
    for (const watch of this.watches.values()) this.notify(watch, undefined)
  }

  /** Whether an animator process is running. */
  get running(): boolean { return this.current !== undefined }

  /**
   * Send one instruction, starting the animator when none is running.
   * @param message - Instruction to send.
   * @returns Completion when the animator answers. Rejects when the animator cannot start, reports a failure, exits first,
   *   or is stopped as overdue.
   */
  async request(message: AnimatorMessage): Promise<void> {
    this.lifetime.signal.throwIfAborted()
    if (!this.current) {
      this.current = this.start()
      for (const [watch, { owner, window, document }] of this.watches) {
        void this.request({ method: 'watch', watch, owner, window, document }).catch(this.report)
      }
    }
    const running = this.current
    const id = ++this.sequence
    const reply: Pending = Promise.withResolvers()
    if (message.method === 'point') reply.pointer = message.pointer
    running.pending.set(id, reply)
    running.stdin.write(JSON.stringify({ id, ...message }) + '\n')
    if (message.method !== 'point') return reply.promise
    // An animator that is twice overdue is stopped, which rejects what it left unanswered.
    const overdue = setTimeout(() => { void this.stop(running) }, 2 * message.timeoutMs)
    return reply.promise.finally(() => { clearTimeout(overdue) })
  }

  private start(): Running {
    const handle = this.subprocess.spawn({ argv: [this.executable], cwd: dirname(this.executable), graceMs: this.graceMs,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' } })
    assert(handle.stdin && handle.stdout && handle.stderr, 'The animator requires piped standard streams')
    const stderrTail = observeDiagnostics(handle.stderr, this.report)
    const pending = new Map<number, Pending>()
    const gone = (): void => {
      this.disconnected(running)
      for (const reply of pending.values()) reply.reject(new HarnessError('The animator exited.', 'CUA_ANIMATOR_EXITED'))
      pending.clear()
    }
    const exited = handle.done.then((outcome) => {
      if (!running.stopping && (outcome.exitCode !== 0 || outcome.signal !== null)) {
        this.report(new HarnessError(`The animator exited (${String(outcome.exitCode)}, ${String(outcome.signal)}): `
          + stderrTail(), 'CUA_ANIMATOR_EXITED'))
      }
    }, this.report).finally(gone)
    const running: Running = { handle, stdin: handle.stdin, pending, exited }
    // A write to an animator that has exited fails; its exit already rejects what was pending.
    handle.stdin.on('error', () => {})
    const answered = (line: string): void => {
      let reply: z.infer<typeof Reply>
      try { reply = Reply.parse(JSON.parse(line)) } catch (_error) {
        // An unreadable answer leaves every pending instruction without one; stopping the animator rejects them.
        void this.stop(running)
        return
      }
      if ('event' in reply && reply.event === 'sample') {
        const request = pending.get(reply.id)
        if (!request?.pointer || this.current !== running) return
        const plan = planPointer(request.pointer, reply)
        delete request.pointer
        running.stdin.write(JSON.stringify({ method: 'play', id: reply.id, plan }) + '\n')
        return
      }
      if ('event' in reply) {
        const watch = this.watches.get(reply.watch)
        if (this.current === running && watch) {
          if (reply.cursor === null) this.notify(watch, undefined)
          else this.notify(watch, { data: reply.cursor, ...reply.rect && { rect: reply.rect } })
        }
        return
      }
      const waiting = pending.get(reply.id)
      if (!waiting) return
      pending.delete(reply.id)
      if (reply.error === undefined) waiting.resolve()
      else waiting.reject(new HarnessError(reply.error, 'CUA_ANIMATOR_FAILED'))
    }
    // A chunk may end inside an answer; the rest of that line arrives with a later chunk.
    let partial = ''
    handle.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      const text = partial + chunk
      const complete = text.lastIndexOf('\n') + 1
      partial = text.slice(complete)
      text.slice(0, complete).split('\n').slice(0, -1).forEach(answered)
    })
    return running
  }

  /** Reject what the animator left unanswered, end its input, terminate it and wait for its exit. */
  private stop(running: Running): Promise<void> {
    if (running.stopping) return running.stopping
    const stopping = (async () => {
      this.disconnected(running)
      for (const reply of running.pending.values()) reply.reject(new HarnessError('The animator exited.', 'CUA_ANIMATOR_EXITED'))
      running.pending.clear()
      running.stdin.destroy()
      running.handle.terminate()
      await running.exited
      await running.handle.waitForExit()
    })().catch(this.report).finally(() => { this.stops.delete(stopping) })
    running.stopping = stopping
    this.stops.add(stopping)
    return stopping
  }

  /**
   * Reject later instructions and stop the animator.
   * @returns Completion after the animator process has exited.
   */
  async dispose(): Promise<void> {
    this.lifetime.abort()
    if (this.current) void this.stop(this.current)
    await Promise.all(this.stops)
  }
}
