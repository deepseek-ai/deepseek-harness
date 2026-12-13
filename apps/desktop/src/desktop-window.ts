/**
 * Main's endpoint for the `desktop-window` control exchange on each Desktop Host child-process channel. Host messages
 * are untrusted and validated before touching Electron window APIs.
 */
import { z } from 'zod'
import type { DesktopHostChannel, DesktopHostChild } from './host-process.ts'
import type {
  DesktopWindowHostMessage,
  DesktopWindowHostRequest,
  DesktopWindowMainReply,
} from '@deepseek-ai/dsh-desktop-host/types'

const DESKTOP_WINDOW_MESSAGE = 'desktop-window' satisfies DesktopWindowHostMessage['type']

const hostRequest = z.discriminatedUnion('op', [
  z.object({ op: z.literal('is-focused') }).strict(),
  z.object({ op: z.literal('focus'), expiresAt: z.number().int().positive() }).strict(),
  z.object({ op: z.literal('cancel'), targetRequestId: z.number().int().positive() }).strict(),
])

/** Electron Main operations backing the Desktop Host window control channel. */
export interface DesktopWindowHandlers {
  /** Report whether any window of the Desktop application currently holds focus. */
  isFocused(): boolean
  /** Bring the primary Desktop window to the foreground when allowed by shell lifecycle state. */
  focus(): void
}

/** Optional timing and scheduling overrides for testing expiry and cancellation suppression. */
export interface DesktopWindowChannelOptions {
  /** Wall-clock timestamp source in milliseconds; defaults to `Date.now`. */
  now?: () => number
  /** Defer focus execution until queued IPC messages in the current turn drain; returns a cancellation handle. */
  schedule?: (run: () => void) => () => void
}

function defaultSchedule(run: () => void): () => void {
  const handle = setImmediate(run)
  return () => { clearImmediate(handle) }
}

/**
 * Validate a Host window control request received over the child-process IPC channel.
 * @param value - Untrusted request payload.
 * @returns The validated request; throws for any other value.
 */
export function parseDesktopWindowHostRequest(value: unknown): DesktopWindowHostRequest {
  return hostRequest.parse(value)
}

/**
 * Route `desktop-window` messages from each Host process to Main's window handlers.
 * @param handlers - Electron Main focus query and activation callbacks.
 * @param options - Optional clock and scheduler overrides.
 * @returns A Host channel that claims `desktop-window` messages and replies by `requestId`. A malformed envelope
 *   fails and terminates the Host; expired, cancelled, invalid, or teardown requests never focus the window and receive
 *   error replies.
 */
export function createDesktopWindowChannel(
  handlers: DesktopWindowHandlers,
  options: DesktopWindowChannelOptions = {},
): DesktopHostChannel {
  const now = options.now ?? Date.now
  const schedule = options.schedule ?? defaultSchedule
  return {
    attach(child: DesktopHostChild, host) {
      const pendingFocus = new Map<number, { cancel: () => void }>()
      const sendReply = (reply: DesktopWindowMainReply): void => {
        if (child.connected) child.send(reply, (error) => { if (error !== null) host.fail(error) })
      }
      return (message) => {
        if (typeof message !== 'object' || message === null || !('type' in message) || message.type !== DESKTOP_WINDOW_MESSAGE) {
          return false
        }
        if (!('requestId' in message) || typeof message.requestId !== 'number' || !Number.isSafeInteger(message.requestId)
          || message.requestId < 1 || !('request' in message)) {
          host.fail(
            /* plain-error: Untrusted child-process IPC protocol violation terminates the Host child. */ new Error(
              'dsh desktop host sent invalid desktop-window control',
            ),
          )
          child.kill('SIGTERM')
          return true
        }
        const { requestId, request } = message
        try {
          if (host.stopping()) {
            throw /* plain-error: Caught below and serialized into the Desktop IPC reply error string. */ new Error(
              'Desktop window control is unavailable',
            )
          }
          const parsed = parseDesktopWindowHostRequest(request)
          if (parsed.op === 'is-focused') {
            sendReply({ type: DESKTOP_WINDOW_MESSAGE, requestId, value: handlers.isFocused() })
          } else if (parsed.op === 'cancel') {
            const target = pendingFocus.get(parsed.targetRequestId)
            if (target !== undefined) {
              pendingFocus.delete(parsed.targetRequestId)
              target.cancel()
              sendReply({
                type: DESKTOP_WINDOW_MESSAGE,
                requestId: parsed.targetRequestId,
                error: 'Desktop window focus request cancelled',
              })
            }
            sendReply({ type: DESKTOP_WINDOW_MESSAGE, requestId, value: null })
          } else {
            if (now() > parsed.expiresAt) {
              throw /* plain-error: Caught below and serialized into the Desktop IPC reply error string. */ new Error(
                'Desktop window focus request expired',
              )
            }
            const state = { completed: false }
            const cancel = schedule(() => {
              state.completed = true
              pendingFocus.delete(requestId)
              try {
                if (host.stopping() || !child.connected) {
                  throw /* plain-error: Caught below and serialized into the Desktop IPC reply error string. */ new Error(
                    'Desktop window control is unavailable',
                  )
                }
                if (now() > parsed.expiresAt) {
                  throw /* plain-error: Caught below and serialized into the Desktop IPC reply error string. */ new Error(
                    'Desktop window focus request expired',
                  )
                }
                handlers.focus()
                sendReply({ type: DESKTOP_WINDOW_MESSAGE, requestId, value: null })
              } catch (error) {
                sendReply({
                  type: DESKTOP_WINDOW_MESSAGE,
                  requestId,
                  error: error instanceof Error ? error.message : String(error),
                })
              }
            })
            if (!state.completed) pendingFocus.set(requestId, { cancel })
          }
        } catch (error) {
          sendReply({
            type: DESKTOP_WINDOW_MESSAGE,
            requestId,
            error: error instanceof Error ? error.message : String(error),
          })
        }
        return true
      }
    },
  }
}
