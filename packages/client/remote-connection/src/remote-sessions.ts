/** Authenticated QR and pairing sessions owned by one Remote activation. */
import { Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { isDeepStrictEqual } from 'node:util'
import { FiberState, type Context } from '@deepseek-ai/cordis'
import type { ConnectionTrustRequest, PeerScope } from '@deepseek-ai/dsh-client-connection'
import type { DeviceLogin, LogoutMode } from '@deepseek-ai/dsh-device-hub/types'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { REMOTE_LOGIN_ISSUER, type RemoteBrowserAuth, type RemoteBrowserIdentity } from './remote-auth.ts'
import { openRemoteCredentials } from './remote-credentials.ts'

interface Admission {
  readonly fingerprint: string
  expiresAt: number
  device: DeviceLogin
}

interface Login extends Admission {
  peer: PeerScope
  users: Map<Socket | AbortSignal, () => void>
  upgrades: Map<Duplex, Promise<void>>
  expiry?: NodeJS.Timeout
  closing?: Promise<void>
}

interface LogoutConfig {
  browserLogout: LogoutMode
  logoutCloseTimeoutMs: number
  logoutRealm?: string
}

/** Issues a Cookie after a QR invitation or pairing approval authorizes the browser. */
export type IssueRemoteCookie = (
  request: ConnectionTrustRequest, device?: RemoteBrowserIdentity,
) => Promise<string | undefined>

function mergeDevice(previous: DeviceLogin, current: DeviceLogin): DeviceLogin {
  const device = { ...current }
  if (device.model === undefined && previous.model !== undefined) device.model = previous.model
  if (device.platform === undefined && previous.platform !== undefined) device.platform = previous.platform
  if (device.platform === previous.platform && device.platformVersion === undefined && previous.platformVersion !== undefined) {
    device.platformVersion = previous.platformVersion
  }
  const browser = device.browser
  if (!previous.browser || (browser && browser.name !== previous.browser.name)) return device
  const version = browser?.version
  if (version === undefined || (/^\d+$/u.test(version) && previous.browser.version?.startsWith(`${version}.`))) {
    device.browser = previous.browser
  }
  return device
}

/**
 * Register Remote's verified sessions with Connection and any mounted device directory.
 * @param ctx - Remote plugin activation that owns the session Peers.
 * @param auth - signer for this listener's QR and pairing Cookies.
 * @param config - device logout policy and maximum wait for a revoked login to close.
 * @returns the Cookie issuer, or undefined when the activation has stopped.
 */
export async function registerRemoteSessions(
  ctx: Context, auth: RemoteBrowserAuth, config: LogoutConfig,
): Promise<IssueRemoteCookie | undefined> {
  const active = new Map<string, Login>()
  const owners = new WeakMap<PeerScope, Login>()
  const stopped = () => ctx.fiber.uid === null || ctx.fiber.state === FiberState.UNLOADING
  const credentials = await openRemoteCredentials(ctx, auth.realm,
    () => config.logoutRealm ?? ctx.webServer.protocol + String(ctx.webServer.port),
    async (id) => {
      const login = active.get(id)
      if (login) await close(login)
    },
    id => active.has(id))
  if (stopped()) { await credentials.close(); return }
  ctx.effect(() => async () => {
    try { await credentials.close() } finally { await Promise.all(Array.from(active.values(), close)) }
  }, 'remote-connection: signed sessions')

  function forget(login: Login): void {
    if (active.get(login.fingerprint) === login) active.delete(login.fingerprint)
  }

  function close(login: Login): Promise<void> {
    if (login.closing) return login.closing
    // A revoked upgrade must be closed even if an earlier listener is still awaiting next().
    for (const socket of login.upgrades.keys()) socket.destroy()
    login.closing = Promise.resolve().then(async () => {
      let deadline: NodeJS.Timeout | undefined
      const timeout = new Promise<never>((_, reject) => {
        deadline = setTimeout(() => {
          reject(new HarnessError('Remote login did not close before its deadline.', 'REMOTE_LOGIN_CLOSE_TIMEOUT'))
        }, config.logoutCloseTimeoutMs)
      })
      try {
        const [peer] = await Promise.race([Promise.allSettled([login.peer.dispose(), ...login.upgrades.values()]), timeout])
        if (peer.status === 'rejected') throw peer.reason
        forget(login)
      } finally {
        clearTimeout(deadline)
        delete login.closing
      }
    })
    return login.closing
  }

  function retireUnused(login: Login): void {
    if (login.users.size || login.upgrades.size || login.expiry || login.closing) return
    forget(login)
    void login.peer.dispose().catch((cause: unknown) => { ctx.logger.warn('Remote login Peer could not be released', cause) })
  }

  function retain(login: Login, request: ConnectionTrustRequest): void {
    const user = request.socket instanceof Socket ? request.socket : request.signal
    if (!user) {
      if (!login.expiry) {
        // Without a request lifetime, the signed expiry bounds this reference. Node timers have a shorter maximum delay.
        const expire = (): void => {
          const left = login.expiresAt - Date.now()
          if (left > 0) login.expiry = setTimeout(expire, Math.min(left, 2_147_483_647)).unref()
          else { delete login.expiry; retireUnused(login) }
        }
        expire()
      }
      return
    }
    if (login.users.has(user)) return
    const release = (): void => { login.users.delete(user); retireUnused(login) }
    if (user instanceof Socket) {
      user.once('close', release)
      login.users.set(user, () => { user.off('close', release) })
    } else {
      user.addEventListener('abort', release, { once: true })
      login.users.set(user, () => { user.removeEventListener('abort', release) })
    }
  }

  function open(admission: Admission): Login {
    const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
    const login: Login = { ...admission, peer, users: new Map(), upgrades: new Map() }
    active.set(login.fingerprint, login)
    owners.set(peer, login)
    peer.signal.addEventListener('abort', () => {
      clearTimeout(login.expiry)
      delete login.expiry
      for (const remove of login.users.values()) remove()
      login.users.clear()
      for (const socket of login.upgrades.keys()) socket.destroy()
      if (!login.upgrades.size && !login.closing) forget(login)
    }, { once: true })
    return login
  }

  function verify(request: ConnectionTrustRequest): Admission | undefined {
    if (stopped()) return undefined
    const session = auth.authenticate(request, ctx.webServer.protocol === 'https:')
    if (!session) return
    const { fingerprint, expiresAt, device } = session
    const knownId = credentials.admit(fingerprint, device.id, expiresAt, session.renewed)
    if (knownId === undefined) return
    return { fingerprint, expiresAt, device: knownId === device.id ? device : { ...device, lastKnownDeviceId: knownId } }
  }
  ctx.connection.authentication.register({
    authenticate(request) {
      const session = verify(request)
      if (!session) return undefined
      const existing = active.get(session.fingerprint)
      const login = existing ?? open(session)
      try {
        const previous = login.device
        const device = existing ? mergeDevice(previous, session.device) : session.device
        if (!existing || !isDeepStrictEqual(previous, device)) {
          login.device = device
          try { ctx.get('deviceHub')?.bindLogin(login.peer, login.device) } catch (cause) {
            login.device = previous
            throw cause
          }
        }
        login.expiresAt = Math.max(login.expiresAt, session.expiresAt)
        if (login.closing || login.peer.signal.aborted || request.signal?.aborted || request.socket?.destroyed) return undefined
        retain(login, request)
        return login.peer
      } finally { retireUnused(login) }
    },
  })
  ctx.on('webserver/upgrade', async (request, socket, _head, peer, next) => {
    const login = peer && owners.get(peer)
    if (login) {
      if (login.closing || login.peer.signal.aborted || socket.destroyed || verify(request)?.fingerprint !== login.fingerprint) {
        socket.destroy()
        return
      }
      login.upgrades.set(socket, new Promise<void>((resolve) => {
        socket.once('close', () => { login.upgrades.delete(socket); resolve(); retireUnused(login) })
      }))
    }
    await next()
  })
  ctx.inject(['deviceHub'], (scope) => {
    const hub = ctx.reflect.trace(scope.deviceHub)
    for (const login of active.values()) {
      if (!login.closing && !login.peer.signal.aborted) hub.bindLogin(login.peer, login.device)
    }
    scope.deviceHub.observeLifecycle((event) => {
      if (event.type !== 'snapshot' && event.type !== 'identified') return
      const bindings = event.type === 'snapshot' ? event.bindings : [event]
      for (const { deviceId, peerId } of bindings) {
        for (const login of active.values()) {
          if (login.peer.id !== peerId || login.device.id === deviceId) continue
          login.device = { ...login.device, lastKnownDeviceId: deviceId }
          credentials.identify(login.fingerprint, deviceId)
        }
      }
    })
    scope.deviceHub.registerLogoutProvider(REMOTE_LOGIN_ISSUER, {
      mode: config.browserLogout,
      ownsDevice: id => credentials.ownsDevice(id),
      revokeDevice: id => credentials.revokeDevice(id),
      onLogoutFailed(failure) { ctx.logger.warn('Remote device logout failed', failure) },
    })
  })
  return async (request, device) => {
    const secure = ctx.webServer.protocol === 'https:'
    const previous = auth.authenticate(request, secure)
    if (previous) {
      const renewal = auth.renewSessionCookie(previous)
      if (await credentials.renew(previous.fingerprint, previous.device.id, previous.expiresAt, renewal.expiresAt, previous.renewed)) {
        return renewal.cookie
      }
    }
    return auth.createSessionCookie(request, secure, device)
  }
}
