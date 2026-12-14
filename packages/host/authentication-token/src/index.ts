/** Default token authentication, HTTP exchanges, and entry URL contribution. */
import { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-device-hub'
import type { LogoutFailure, LogoutMode } from '@deepseek-ai/dsh-device-hub/types'
import { CONNECT_PATH } from '@deepseek-ai/dsh-client-connection'
import type { ConnectionTrustRequest, PeerScope } from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { BrowserAuth, browserDeviceIdentity } from './browser-auth.ts'
import { TokenLogins } from './login-management.ts'
import { TokenLoginPeers } from './login-peers.ts'
import { openLoginStore } from './login-store.ts'

/** Stable plugin name. */
export const name = 'host-authentication-token'
/** Services owning request admission and the persistent signing key. */
export const inject = ['connection', 'connection.authentication', 'credentials']

/** Default browser and API cookie lifetime. */
export interface Config {
  /** Absolute cookie lifetime in days; default 30. */
  cookieMaxAgeDays: number
  /** Whether Token revokes the selected device's browser credentials. Defaults to revoke. */
  browserLogout?: LogoutMode
  /** Optional stable name for this listener's credential directory when its port changes. */
  logoutRealm?: string
  /** Time to wait for graceful mux closure after Token commits a device revocation. */
  logoutCloseTimeoutMs?: number
}

type ResolvedConfig = Config & Required<Pick<Config, 'browserLogout' | 'logoutCloseTimeoutMs'>>

/** Validate Cookie lifetime, logout policy and transport deadlines. */
export const Config: z<Partial<Config>, ResolvedConfig> = z.object({
  cookieMaxAgeDays: z.natural().min(1).default(30),
  browserLogout: z.union(['none', 'revoke']).default('revoke'),
  logoutRealm: z.string().min(1),
  logoutCloseTimeoutMs: z.natural().min(1).max(2_147_483_647).default(3000),
})

/**
 * Register the token provider and its optional Web transport integration.
 * @param ctx - plugin scope owning browser and API Peers and registrations.
 * @param config - validated browser and API cookie lifetime.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const resolved = Config(config)
  const auth = await BrowserAuth.create(ctx[Context.root], ctx.credentials, resolved.cookieMaxAgeDays)
  const apiPeers = new Map<PeerScope['id'], PeerScope>()
  const peers = new TokenLoginPeers(ctx, resolved.logoutCloseTimeoutMs)
  const directory = (): string => {
    const web = ctx.get('webServer')
    return resolved.logoutRealm ?? (web?.port === undefined ? 'local' : web.protocol + String(web.port))
  }
  const onLogoutFailed = (failure: LogoutFailure): void => { ctx.logger.warn('Browser logout failed', failure) }
  const ledger = await auth.manageLogins(async (realm) => {
    const disconnect = (fingerprint: string) => peers.disconnect(fingerprint)
    const store = await openLoginStore(ctx, realm, directory, disconnect)
    return new TokenLogins(store, {
      hasPeer: fingerprint => peers.hasPeer(fingerprint), disconnect,
      onBinding: deviceId => ctx.get('deviceHub')?.notifyDeviceCredentialsChanged(name, deviceId),
      onDiagnostic: (code) => { ctx.logger.warn('Browser login storage unavailable', code) },
      onCloseError: (cause) => { ctx.logger.warn('Token could not close a revoked browser transport', cause) },
    })
  })
  ctx.effect(() => () => ledger.close(), 'authentication-token: browser logins')
  ctx.inject(['deviceHub'], (scope) => {
    peers.attachHub(scope, (fingerprint, deviceId) => { ledger.identifyDevice(fingerprint, deviceId) })
    scope.deviceHub.registerLogoutProvider(name, {
      mode: resolved.browserLogout,
      ownsDevice: deviceId => ledger.ownsDevice(deviceId),
      revokeDevice: deviceId => ledger.revokeDevice(deviceId),
      onLogoutFailed,
    })
  })
  ctx.connection.authentication.register({
    authenticate(request) {
      const secure = ctx.get('webServer')?.protocol === 'https:'
      const browser = auth.authenticateBrowser(request, secure)
      if (browser !== undefined) {
        return peers.admit(request, browser, browserDeviceIdentity(browser, request, secure))
      }
      const id = auth.authenticateApi(request, secure)
      return id === undefined ? undefined : apiPeers.get(id)
    },
  })
  ctx.inject(['webServer'], (webCtx) => {
    let active = true
    const sockets = new Map<PeerScope, () => Promise<void>>()
    webCtx.effect(() => async () => {
      active = false
      apiPeers.clear()
      await Promise.all([...sockets.values()].map(release => release()))
    }, 'host-authentication-token: API sockets')
    webCtx.on('webserver/request', async (request, response, next) => {
      const facts: ConnectionTrustRequest = request
      if (facts.socket?.destroyed || response.destroyed || facts.signal?.aborted) return
      const url = new URL(request.url ?? '/', 'http://dsh.invalid')
      if (url.pathname !== '/' || !url.searchParams.has('token')) {
        await next()
        return
      }
      const secure = webCtx.webServer.protocol === 'https:'
      await auth.authorizeIndex(request, response, secure)
    })
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact', path: CONNECT_PATH, auth: 'anonymous',
      handler(request, response) {
        const facts: ConnectionTrustRequest = request
        if (facts.socket?.destroyed || response.destroyed || facts.signal?.aborted) return
        if (!active) {
          response.writeHead(401)
          response.end('unauthorized')
          return
        }
        auth.authorizeConnect(request, response, webCtx.webServer.protocol === 'https:', (interactions) => {
          const apiPeer = webCtx.connection.createPeer({ principal: { kind: 'owner' }, interactions })
          apiPeers.set(apiPeer.id, apiPeer)
          apiPeer.ctx.effect(() => () => { apiPeers.delete(apiPeer.id) }, 'authentication-token: API credential')
          return apiPeer.id
        })
      },
    }), 'host-authentication-token: API connect')
    webCtx.on('webserver/upgrade', (request, socket, _head, peer, next) =>
      peers.upgrade(socket, peer, () => auth.authenticateBrowser(request, webCtx.webServer.protocol === 'https:'), next))
    webCtx.on('webserver/upgrade', async (request, socket, _head, admittedPeer, next) => {
      if (admittedPeer === undefined) { await next(); return }
      if (new URL(request.url ?? '/', 'http://dsh.invalid').pathname !== '/api/remote.mux') {
        await next()
        return
      }
      if (apiPeers.get(admittedPeer.id) !== admittedPeer) {
        if (auth.authenticateApi(request, webCtx.webServer.protocol === 'https:') === admittedPeer.id) {
          socket.destroy()
          return
        }
        await next()
        return
      }
      if (!active || admittedPeer.signal.aborted) { socket.destroy(); return }
      if (sockets.has(admittedPeer)) {
        socket.end([
          'HTTP/1.1 409 Conflict',
          'Connection: close',
          'Content-Type: text/plain; charset=utf-8',
          'Content-Length: 8',
          '',
          'conflict',
        ].join('\r\n'))
        return
      }
      const closed = Promise.withResolvers<undefined>()
      let released: Promise<void> | undefined
      const release = (): Promise<void> => {
        if (released !== undefined) return released
        // Revocation precedes asynchronous Peer and stream cleanup.
        apiPeers.delete(admittedPeer.id)
        socket.destroy()
        released = Promise.all([
          closed.promise,
          admittedPeer.dispose().catch((error: unknown) => {
            console.error('[host-authentication-token] Peer release failed:', error)
          }),
        ]).then(() => {
          sockets.delete(admittedPeer)
          void disposeSocket()
        })
        return released
      }
      const failed = (): void => { void release() }
      const finish = (): void => {
        socket.removeListener('error', failed)
        socket.removeListener('close', finish)
        closed.resolve(undefined)
        void release()
      }
      sockets.set(admittedPeer, release)
      const disposeSocket = webCtx.effect(() => release, 'host-authentication-token: owned API socket')
      admittedPeer.ctx.effect(() => {
        socket.on('error', failed)
        socket.once('close', finish)
        return async () => {
          apiPeers.delete(admittedPeer.id)
          socket.destroy()
          // Await only the transport: release itself awaits this Peer disposer.
          await closed.promise
        }
      }, 'host-authentication-token: API socket')
      if (socket.closed) finish()
      if (socket.destroyed) { await release(); return }
      try {
        await next()
      } catch (error) {
        await release()
        throw error
      }
    })
  })
  ctx.on('webserver/entry-url', (baseUrl, entries) => {
    entries.push({ label: 'dsh web', url: auth.authenticatedUrl(baseUrl), open: true })
  })
}
