/** The `cua-app-icon` resource: one selected application's native icon, read from the Host by address. */
import type { Context } from '@deepseek-ai/cordis'
import type { ResourceProvider } from '@deepseek-ai/dsh-client-resources/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RemoteError, remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-cua/remote'
import type { CuaApplicationId } from '../access-types.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface ResourceProtocolMap {
    /**
     * Native PNG data URL of one application a Session selected with Computer Use, or null when the Host has
     * no icon for it. Addresses come from {@link appIconAddress}.
     */
    'cua-app-icon': string | null
  }
}

const PREFIX = 'dsh-resource://cua-app-icon/'

/**
 * Address of one application's icon as one Session's saved decision names it.
 * @param sessionId - Session that selected the application.
 * @param id - the application's identity.
 * @returns the `cua-app-icon` resource address.
 */
export function appIconAddress(sessionId: SessionId, id: CuaApplicationId): string {
  return `${PREFIX}${encodeURIComponent(sessionId)}/${encodeURIComponent(id)}`
}

/**
 * Read the Session and the application an address names.
 * @param address - a resource address.
 * @returns both identities, or undefined for an address {@link appIconAddress} cannot produce.
 */
function parseAddress(address: string): { sessionId: SessionId; id: CuaApplicationId } | undefined {
  const [sessionId, id, ...rest] = address.slice(PREFIX.length).split('/')
  if (!address.startsWith(PREFIX) || !sessionId || !id || rest.length > 0) return undefined
  try {
    return { sessionId: decodeURIComponent(sessionId) as SessionId, id: decodeURIComponent(id) as CuaApplicationId }
  } catch (_malformedEscape) {
    // A segment with a malformed percent escape names nothing, and no later read can change that.
    return undefined
  }
}

/**
 * Serve `cua-app-icon` addresses from the Host's icon request. A stream yields the icon once and again after
 * each `refresh`, so an icon that failed to load over a lost connection recovers when the connection returns.
 * @param remote - generated Computer Use access Remote methods.
 * @returns the provider and a callback that makes every open stream read its icon again.
 */
export function appIconResource(remote: Pick<Context['remote']['cuaAccess'], 'sessionAppIcon'>): {
  provider: ResourceProvider<'cua-app-icon'>
  refresh: () => void
} {
  const open = new Set<() => void>()
  const provider: ResourceProvider<'cua-app-icon'> = {
    protocol: 'cua-app-icon',
    async *open(address, { signal }): AsyncIterable<RemoteResult<string | null>> {
      const named = parseAddress(address)
      if (named === undefined) {
        yield { ok: false, error: new RemoteError('gateway/bad-request', 'Invalid application icon address.', {}) }
        return
      }
      // Read through a call: the signal aborts while this stream is suspended.
      const aborted = (): boolean => signal.aborted
      let wake = Promise.withResolvers<undefined>()
      const reread = (): void => { wake.resolve(undefined) }
      open.add(reread)
      signal.addEventListener('abort', reread, { once: true })
      try {
        while (!aborted()) {
          // A refresh that arrives during the read below is kept, so the stream reads once more after it.
          wake = Promise.withResolvers<undefined>()
          let result: RemoteResult<string | null>
          try {
            result = await remote.sessionAppIcon(named.sessionId, named.id)
          } catch (error) {
            result = { ok: false, error: remoteErrorOf(error) ?? new RemoteError('gateway/internal', `Could not load the application icon: ${String(error)}`, {}) }
          }
          if (aborted()) return
          yield result
          await wake.promise
        }
      } finally {
        open.delete(reread)
        signal.removeEventListener('abort', reread)
      }
    },
  }
  return { provider, refresh: () => { for (const reread of [...open]) reread() } }
}
