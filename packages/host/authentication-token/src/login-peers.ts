/** Token's live browser logins, their directory bindings and accepted connections. */
import { Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { FiberState, type Context } from '@deepseek-ai/cordis'
import type { ConnectionTrustRequest, PeerScope } from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-device-hub'
import type { DeviceId, DeviceLogin } from '@deepseek-ai/dsh-device-hub/types'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { BrowserSessionCredential } from './browser-auth.ts'

interface Login {
  readonly fingerprint: string
  readonly peer: PeerScope
  readonly carriers: Map<Socket, () => void>
  readonly requests: Set<AbortSignal>
  readonly upgrades: Map<Duplex, { closed: Promise<void>; dispatching: boolean }>
  device: DeviceLogin
  expiresAt: number
  expiry?: NodeJS.Timeout
  closing?: Promise<void>
}

// Node caps a single timeout at 2^31 - 1 milliseconds.
const MAX_TIMER_DELAY = 2_147_483_647

function mergeDisplay(
  current: DeviceLogin, reported: DeviceLogin,
): DeviceLogin {
  const platform = reported.platform ?? current.platform
  const platformVersion = reported.platformVersion ?? (platform === current.platform ? current.platformVersion : undefined)
  const model = reported.model ?? current.model
  const name = reported.browser?.name ?? current.browser?.name
  const knownVersion = name === current.browser?.name ? current.browser?.version : undefined
  const reportedVersion = reported.browser?.version
  const version = reportedVersion === undefined || knownVersion?.startsWith(`${reportedVersion}.`)
    ? knownVersion : reportedVersion
  if (platform === current.platform && platformVersion === current.platformVersion && model === current.model
    && name === current.browser?.name && version === current.browser?.version) return current
  const { id, kind, secure, loginAt, lastKnownDeviceId } = current
  let browser: DeviceLogin['browser']
  if (name !== undefined) browser = { name, ...version === undefined ? {} : { version } }
  return {
    id, kind, secure,
    ...loginAt === undefined ? {} : { loginAt },
    ...lastKnownDeviceId === undefined ? {} : { lastKnownDeviceId },
    ...platform === undefined ? {} : { platform },
    ...platformVersion === undefined ? {} : { platformVersion },
    ...model === undefined ? {} : { model },
    ...browser === undefined ? {} : { browser },
  }
}

/** Owns one live Peer for each admitted Token browser login. */
export class TokenLoginPeers {
  private readonly logins = new Map<string, Login>()
  private readonly owned = new WeakMap<PeerScope, Login>()

  /**
   * Join outstanding browser transport shutdown when Token unloads.
   * @param ctx - Token's activation, which owns its browser Peers.
   * @param closeTimeoutMs - time allowed for graceful and forced transport shutdown respectively.
   */
  constructor(private readonly ctx: Context, private readonly closeTimeoutMs: number) {
    ctx.effect(() => async () => {
      await Promise.all(Array.from(this.logins.keys(), key => this.disconnect(key)))
    }, 'authentication-token: browser Peers')
  }

  /**
   * Register existing live Peers when the directory mounts and follow their identified devices.
   * @param scope - optional Hub activation receiving the current set of admitted logins.
   * @param identified - records the directory's identified device against its Token credential.
   */
  attachHub(scope: Context, identified: (fingerprint: string, deviceId: DeviceId) => void): void {
    const hub = this.ctx.reflect.trace(scope.deviceHub)
    for (const login of this.logins.values()) {
      if (!login.peer.signal.aborted && !login.closing) hub.bindLogin(login.peer, login.device)
    }
    const remember = (login: Login, deviceId: DeviceId) => {
      login.device = { ...login.device, lastKnownDeviceId: deviceId }
      identified(login.fingerprint, deviceId)
    }
    scope.deviceHub.observeLifecycle((event) => {
      if (event.type === 'identified') {
        for (const login of this.logins.values()) {
          if (login.peer.id === event.peerId) { remember(login, event.deviceId); break }
        }
      } else if (event.type === 'snapshot') {
        const devices = new Map(event.bindings.map(binding => [binding.peerId, binding.deviceId]))
        for (const login of this.logins.values()) {
          const id = devices.get(login.peer.id)
          if (id && id !== login.device.id) remember(login, id)
        }
      }
    })
  }

  /**
   * Select the verified login’s Peer and expose it to the directory before accepting its carrier.
   * @param request - request that supplied the verified Cookie.
   * @param credential - verified browser credential accepted by Token's logout ledger.
   * @param device - directory registration from the admitted credential and request headers.
   * @returns the Peer for this login, or undefined if the admission ended before registration.
   */
  admit(request: ConnectionTrustRequest, credential: BrowserSessionCredential, device: DeviceLogin): PeerScope | undefined {
    const unavailable = () => request.signal?.aborted || request.socket?.destroyed || credential.expiresAt <= Date.now()
    if (unavailable() || this.ctx.fiber.uid === null || this.ctx.fiber.state === FiberState.UNLOADING) return
    const { fingerprint, expiresAt } = credential
    const previous = this.logins.get(fingerprint)
    if (previous?.closing || previous?.peer.signal.aborted) return
    const login = previous ?? this.create(fingerprint, device, expiresAt)
    const current = login.device
    const enriched = previous ? mergeDisplay(current, device) : device
    let accepted = false
    try {
      if (!previous || enriched !== current) {
        this.ctx.get('deviceHub')?.bindLogin(login.peer, enriched)
        // A synchronous directory listener can identify this login during registration.
        login.device = login.device === current ? enriched : mergeDisplay(login.device, enriched)
      }
      // Binding can synchronously notify plugins that close this Peer or cancel the request.
      if (login.closing || login.peer.signal.aborted || unavailable()) return
      login.expiresAt = Math.max(login.expiresAt, expiresAt)
      if (request.socket instanceof Socket) this.hold(login, request.socket)
      else if (request.signal) this.holdRequest(login, request.signal)
      else if (!login.expiry && !login.carriers.size) this.scheduleExpiry(login)
      accepted = true
      return login.peer
    } finally {
      if (!accepted && !previous) this.release(login)
    }
  }

  /**
   * Verify Token's browser upgrade and keep its socket revocable through dispatch and protocol use.
   * @param socket - transport passed to the WebServer upgrade listener.
   * @param peer - admitted Peer, when the route requires one.
   * @param verify - recheck the presented browser Cookie against Token’s logout ledger.
   * @param next - remaining upgrade listeners and protocol handler.
   */
  async upgrade(
    socket: Duplex, peer: PeerScope | undefined, verify: () => BrowserSessionCredential | undefined, next: () => Promise<void>,
  ): Promise<void> {
    const login = peer && this.owned.get(peer)
    if (!login) { await next(); return }
    if (login.peer.signal.aborted || login.closing || socket.destroyed || verify()?.fingerprint !== login.fingerprint) {
      socket.destroy()
      return
    }
    const closed = Promise.withResolvers<undefined>()
    const upgrade = { closed: closed.promise, dispatching: true }
    login.upgrades.set(socket, upgrade)
    socket.once('close', () => {
      login.upgrades.delete(socket)
      closed.resolve(undefined)
      this.release(login)
    })
    try { await next() } finally { upgrade.dispatching = false }
  }

  /**
   * Keep an expired or revoked login manageable while its Peer still needs shutdown.
   * @param fingerprint - verified Token login key.
   * @returns whether this Token instance still owns the Peer.
   */
  hasPeer(fingerprint: string): boolean {
    return this.logins.has(fingerprint)
  }

  /**
   * Release a revoked login and confirm its accepted connections have closed.
   * @param fingerprint - login whose revoked Cookie is already ineligible for admission.
   * @returns after the Peer and each upgraded transport close. Failed shutdown can be retried.
   */
  async disconnect(fingerprint: string): Promise<void> {
    const login = this.logins.get(fingerprint)
    if (!login) return
    login.closing ??= Promise.resolve().then(() => this.close(login)).then(() => {
      this.logins.delete(fingerprint)
    }).finally(() => { delete login.closing })
    // Cancel pending handshakes before any downstream listener can dispatch them.
    for (const [socket, upgrade] of login.upgrades) if (upgrade.dispatching) socket.destroy()
    await login.closing
  }

  private create(fingerprint: string, device: DeviceLogin, expiresAt: number): Login {
    const peer = this.ctx.connection.createPeer({ principal: { kind: 'owner' } })
    const login: Login = { peer, fingerprint, device, expiresAt, carriers: new Map(), requests: new Set(), upgrades: new Map() }
    this.logins.set(fingerprint, login)
    this.owned.set(peer, login)
    peer.signal.addEventListener('abort', () => {
      clearTimeout(login.expiry)
      for (const [socket, close] of login.carriers) socket.off('close', close)
      login.carriers.clear()
      login.requests.clear()
      if (login.closing || this.logins.get(fingerprint) !== login) return
      if (login.upgrades.size) {
        void this.disconnect(fingerprint).catch((error: unknown) => { this.ctx.logger.warn('Token browser transport shutdown failed', error) })
      } else {
        this.logins.delete(fingerprint)
      }
    }, { once: true })
    return login
  }

  private hold(login: Login, socket: Socket): void {
    if (login.carriers.has(socket)) return
    clearTimeout(login.expiry)
    delete login.expiry
    const close = () => {
      login.carriers.delete(socket)
      this.release(login)
    }
    login.carriers.set(socket, close)
    socket.once('close', close)
  }

  private holdRequest(login: Login, signal: AbortSignal): void {
    if (login.requests.has(signal)) return
    login.requests.add(signal)
    signal.addEventListener('abort', () => {
      login.requests.delete(signal)
      this.release(login)
    }, { once: true, signal: login.peer.signal })
  }

  private scheduleExpiry(login: Login): void {
    const remaining = login.expiresAt - Date.now()
    if (remaining <= 0) {
      delete login.expiry
      this.release(login)
    } else login.expiry = setTimeout(() => { this.scheduleExpiry(login) }, Math.min(remaining, MAX_TIMER_DELAY)).unref()
  }

  private release(login: Login): void {
    if (login.carriers.size || login.requests.size || login.upgrades.size || login.expiry) return
    if (login.closing || this.logins.get(login.fingerprint) !== login) return
    this.logins.delete(login.fingerprint)
    void login.peer.dispose().catch((error: unknown) => { this.ctx.logger.warn('Token browser Peer disposal failed', error) })
  }

  private async close(login: Login): Promise<void> {
    let force: NodeJS.Timeout | undefined
    let deadline: NodeJS.Timeout | undefined
    const timeout = new Promise<never>((_, reject) => {
      force = setTimeout(() => {
        for (const socket of login.upgrades.keys()) socket.destroy()
        deadline = setTimeout(() => {
          reject(new HarnessError('Token could not confirm browser transport shutdown.', 'TOKEN_LOGIN_CLOSE_FAILED'))
        }, this.closeTimeoutMs)
      }, this.closeTimeoutMs)
    })
    try {
      const [disposed] = await Promise.race([
        Promise.allSettled([login.peer.dispose(), ...Array.from(login.upgrades.values(), upgrade => upgrade.closed)]), timeout,
      ])
      if (disposed.status === 'rejected') throw disposed.reason
    } finally {
      clearTimeout(force)
      clearTimeout(deadline)
    }
  }
}
