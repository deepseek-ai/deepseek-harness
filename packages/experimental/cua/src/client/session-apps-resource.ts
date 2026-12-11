/** The `cua-session-apps` resource: the live applications a Session operated on through Computer Use. */
import type { ResourceProvider } from '@deepseek-ai/dsh-client-resources/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RemoteError, remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { CuaSessionApp } from '../access-types.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface ResourceProtocolMap {
    /**
     * Live applications a Session operated on through Computer Use. Addresses come from
     * {@link sessionAppsAddress}.
     */
    'cua-session-apps': readonly CuaSessionApp[]
  }
}

const PREFIX = 'dsh-resource://cua-session-apps/'

/**
 * Address of one Session's live Computer Use applications.
 * @param sessionId - Session whose applications to watch.
 * @returns the `cua-session-apps` resource address.
 */
export function sessionAppsAddress(sessionId: SessionId): string {
  return `${PREFIX}${encodeURIComponent(sessionId)}`
}

/**
 * Read the Session an address names.
 * @param address - a resource address.
 * @returns the Session id, or undefined for an address {@link sessionAppsAddress} cannot produce.
 */
function parseAddress(address: string): SessionId | undefined {
  const [sessionId, ...rest] = address.slice(PREFIX.length).split('/')
  if (!address.startsWith(PREFIX) || !sessionId || rest.length > 0) return undefined
  try {
    return decodeURIComponent(sessionId) as SessionId
  } catch (_malformedEscape) {
    // A segment with a malformed percent escape names nothing, and no later read can change that.
    return undefined
  }
}

/**
 * Serve `cua-session-apps` addresses from the Host's live application stream. Calling `refresh` aborts any open
 * subscription and opens a fresh one, so a lost connection recovers after `connection/reset`.
 * @param remote - generated Computer Use access Remote methods.
 * @returns the provider and a callback that reopens every active subscription.
 */
export function sessionAppsResource(remote: {
  sessionApps(sessionId: SessionId, signal?: AbortSignal): AsyncIterable<readonly CuaSessionApp[]>
}): {
  provider: ResourceProvider<'cua-session-apps'>
  refresh: () => void
} {
  const open = new Set<() => void>()
  const provider: ResourceProvider<'cua-session-apps'> = {
    protocol: 'cua-session-apps',
    async *open(address, { signal }): AsyncIterable<RemoteResult<readonly CuaSessionApp[]>> {
      const sessionId = parseAddress(address)
      if (sessionId === undefined) {
        yield { ok: false, error: new RemoteError('gateway/bad-request', 'Invalid session applications address.', {}) }
        return
      }
      // Read through a call: the signal aborts while this stream is suspended.
      const aborted = (): boolean => signal.aborted
      let wake = Promise.withResolvers<undefined>()
      let attempt = new AbortController()
      const reconnect = (): void => {
        attempt.abort()
        wake.resolve(undefined)
      }
      open.add(reconnect)
      signal.addEventListener('abort', reconnect, { once: true })
      try {
        while (!aborted()) {
          wake = Promise.withResolvers<undefined>()
          attempt = new AbortController()
          try {
            for await (const snapshot of remote.sessionApps(sessionId, attempt.signal)) {
              if (aborted()) return
              yield { ok: true, value: snapshot }
            }
            if (aborted()) return
            if (attempt.signal.aborted) continue
            // A clean Host close clears live state until a later reconnect opens a new stream.
            yield { ok: true, value: [] }
          } catch (error) {
            if (aborted()) return
            if (attempt.signal.aborted) continue
            yield {
              ok: false,
              error: remoteErrorOf(error) ?? new RemoteError('gateway/internal', `Could not load session applications: ${String(error)}`, {}),
            }
          }
          await wake.promise
        }
      } finally {
        attempt.abort()
        open.delete(reconnect)
        signal.removeEventListener('abort', reconnect)
      }
    },
  }
  return { provider, refresh: () => { for (const reconnect of [...open]) reconnect() } }
}
