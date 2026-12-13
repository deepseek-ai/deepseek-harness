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
  z.object({ op: z.literal('focus') }).strict(),
])

/** Electron Main operations backing the Desktop Host window control channel. */
export interface DesktopWindowHandlers {
  /** Report whether any window of the Desktop application currently holds focus. */
  isFocused(): boolean
  /** Bring the primary Desktop window to the foreground when allowed by shell lifecycle state. */
  focus(): void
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
 * @returns A Host channel that claims `desktop-window` messages and replies by `requestId`. A malformed envelope
 *   fails and terminates the Host; an invalid request or a request during teardown receives an error reply.
 */
export function createDesktopWindowChannel(handlers: DesktopWindowHandlers): DesktopHostChannel {
  return {
    attach(child: DesktopHostChild, host) {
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
        let reply: DesktopWindowMainReply
        try {
          if (host.stopping()) {
            throw /* plain-error: Caught below and serialized into the Desktop IPC reply error string. */ new Error(
              'Desktop window control is unavailable',
            )
          }
          const parsed = parseDesktopWindowHostRequest(request)
          if (parsed.op === 'is-focused') {
            reply = { type: DESKTOP_WINDOW_MESSAGE, requestId, value: handlers.isFocused() }
          } else {
            handlers.focus()
            reply = { type: DESKTOP_WINDOW_MESSAGE, requestId, value: null }
          }
        } catch (error) {
          reply = { type: DESKTOP_WINDOW_MESSAGE, requestId, error: error instanceof Error ? error.message : String(error) }
        }
        if (child.connected) child.send(reply, (error) => { if (error !== null) host.fail(error) })
        return true
      }
    },
  }
}
