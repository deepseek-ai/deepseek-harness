/**
 * Desktop Host half of primary-window control: provides `ctx.desktopWindow` over the Electron child-process channel so
 * Host plugins can check focus or raise the Desktop window without referencing Electron.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { DesktopWindow } from '@deepseek-ai/dsh-app-boot'
import type {
  DesktopWindowHostMessage,
  DesktopWindowHostRequest,
  DesktopWindowMainReply,
} from './types.ts'

const DESKTOP_WINDOW_MESSAGE = 'desktop-window' satisfies DesktopWindowHostMessage['type']
const DESKTOP_WINDOW_TIMEOUT_MS = 5_000
const DESKTOP_WINDOW_FOCUS_TIMEOUT_MS = 2_000

interface Pending {
  resolve(value: unknown): void
  reject(error: Error): void
}

function parseMessage(message: unknown): DesktopWindowMainReply | 'other' | 'malformed' {
  if (typeof message !== 'object' || message === null || !('type' in message) || message.type !== DESKTOP_WINDOW_MESSAGE) {
    return 'other'
  }
  if (!('requestId' in message) || !Number.isSafeInteger(message.requestId)) return 'malformed'
  if ('error' in message && message.error !== undefined && typeof message.error !== 'string') return 'malformed'
  return message as DesktopWindowMainReply
}

/** Correlates Host window control requests with Electron Main replies over the parent IPC channel. */
export class DesktopWindowClient implements DesktopWindow {
  private nextRequestId = 1
  private readonly pending = new Map<number, Pending>()
  private closed = false

  /**
   * @param ctx - Desktop Host scope owning message listeners and request lifetimes.
   * @param now - Wall-clock timestamp source in milliseconds for focus expiry deadlines.
   */
  constructor(ctx: Context, private readonly now: () => number = Date.now) {
    const receive = (message: unknown): void => { this.receive(message) }
    const disconnect = (): void => { this.rejectAll() }
    ctx.effect(() => {
      process.on('message', receive)
      process.on('disconnect', disconnect)
      return () => {
        process.off('message', receive)
        process.off('disconnect', disconnect)
        this.rejectAll()
      }
    }, 'desktop-window.channel')
  }

  /** @inheritdoc */
  async isFocused(signal?: AbortSignal): Promise<boolean> {
    const value = await this.request({ op: 'is-focused' }, DESKTOP_WINDOW_TIMEOUT_MS, signal)
    if (typeof value !== 'boolean') {
      throw /* plain-error: Private Electron parent-child IPC reply validation; callers log and degrade gracefully. */ new Error(
        'Invalid Desktop window focus reply',
      )
    }
    return value
  }

  /** @inheritdoc */
  async focus(signal?: AbortSignal): Promise<void> {
    await this.request(
      { op: 'focus', expiresAt: this.now() + DESKTOP_WINDOW_FOCUS_TIMEOUT_MS },
      DESKTOP_WINDOW_FOCUS_TIMEOUT_MS,
      signal,
    )
  }

  private sendCancel(targetRequestId: number): void {
    if (this.closed || !process.connected || process.send === undefined) return
    const message: DesktopWindowHostMessage = {
      type: DESKTOP_WINDOW_MESSAGE,
      requestId: this.nextRequestId++,
      request: { op: 'cancel', targetRequestId },
    }
    process.send(message, (_error) => {
      // Best-effort cancellation; Main still enforces the focus expiresAt deadline if the channel broke.
    })
  }

  private rejectAll(): void {
    this.closed = true
    for (const pending of this.pending.values()) {
      pending.reject(
        /* plain-error: Private Electron parent-child IPC disconnect failure; not a model-facing tool error. */ new Error(
          'Desktop window control disconnected',
        ),
      )
    }
    this.pending.clear()
  }

  private receive(message: unknown): void {
    const parsed = parseMessage(message)
    if (parsed === 'other') return
    if (parsed === 'malformed') { this.rejectAll(); return }
    const pending = this.pending.get(parsed.requestId)
    if (pending === undefined) return
    if (parsed.error === undefined) pending.resolve(parsed.value)
    else {
      pending.reject(
        /* plain-error: Private Electron parent-child IPC error reply forwarded to internal callers. */ new Error(parsed.error),
      )
    }
  }

  private async request(request: DesktopWindowHostRequest, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted()
    if (this.closed) {
      throw /* plain-error: Private Electron parent-child IPC is closed; callers treat as unavailable. */ new Error(
        'Desktop window control disconnected',
      )
    }
    const requestId = this.nextRequestId++
    let timeout: ReturnType<typeof setTimeout> | undefined
    let onAbort: (() => void) | undefined
    try {
      return await new Promise<unknown>((resolve, reject) => {
        if (!process.connected || process.send === undefined) {
          reject(
            /* plain-error: Private Electron parent-child IPC is unavailable outside connected Desktop Host. */ new Error(
              'Desktop window control is unavailable',
            ),
          )
          return
        }
        this.pending.set(requestId, { resolve, reject })
        timeout = setTimeout(() => {
          if (request.op === 'focus') this.sendCancel(requestId)
          reject(
            /* plain-error: Private Electron parent-child IPC deadline exceeded; callers degrade quietly. */ new Error(
              'Desktop window request timed out',
            ),
          )
        }, timeoutMs)
        timeout.unref()
        if (signal !== undefined) {
          onAbort = () => {
            if (request.op === 'focus') this.sendCancel(requestId)
            const reason: unknown = signal.reason
            reject(
              reason instanceof Error
                ? reason
                : /* plain-error: Fallback when AbortSignal.reason is a non-Error value. */ new Error('Desktop window request aborted'),
            )
          }
          signal.addEventListener('abort', onAbort, { once: true })
        }
        const message: DesktopWindowHostMessage = { type: DESKTOP_WINDOW_MESSAGE, requestId, request }
        process.send(message, (error) => { if (error !== null) reject(error) })
      })
    } finally {
      clearTimeout(timeout)
      if (signal !== undefined && onAbort !== undefined) signal.removeEventListener('abort', onAbort)
      this.pending.delete(requestId)
    }
  }
}

/** Loader identity of the Desktop Host window control service. */
export const name = 'desktop-window'

/**
 * Register `ctx.desktopWindow` on the Desktop Host context.
 * @param ctx - Desktop Host scope.
 */
export function apply(ctx: Context): void {
  const client = new DesktopWindowClient(ctx)
  ctx.provide('desktopWindow', client)
}
