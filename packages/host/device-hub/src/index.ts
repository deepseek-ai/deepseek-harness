/** Host-owned device directory and connection presence for authenticated Peers. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-client-connection'
import z from '@deepseek-ai/schemastery'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { Remote, RemoteError, TypertRemoteService, type PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { mergeBrowserDetails, readBrowserDetailsReport, sameBrowserPlatform, withBrowserDetails } from './browser-details.ts'
import { browserProfileSource, isBrowserProfileKey, recognizedDeviceId } from './recognition.ts'
import { DeviceLifecycle } from './lifecycle.ts'
import { DeviceLogouts } from './device-logouts.ts'
import type { DeviceLogoutProvider, DeviceLogoutResult } from './login-types.ts'
import { pollInterval } from './timing.ts'
import { snapshotDeviceJson } from './wire-json.ts'
import type {
  BrowserDetailsReport, DeviceAttributeKey, DeviceAttributeMap, DeviceAttributeOptions, DeviceAttributeRegistration,
  DeviceDirectoryObservation, DeviceId, DeviceIdentity, DeviceInfo, DeviceLifecycleEvent, DeviceList, DeviceLogin, DeviceLoginIdentity,
  DeviceObservation, DevicePresence, DevicePresenceId, DevicePresenceState, DeviceRecognitionRegistration, DeviceRecognitionVerifier,
} from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Device registration and presence in the current Host. */
    deviceHub: DeviceHub
  }
}

/** Deployment limits for the Host's device directory. */
export interface Config {
  /** Mount the built-in browser profile recognition provider. Defaults to true. */
  browserProfileRecognition?: boolean
  /** Maximum number of device rows without a Peer binding, including pending requests. */
  maxDevices: number
  /** Delay between directory reads and between presence attempts while the Hub is reloading. */
  pollIntervalMs: number
}

interface Row {
  identity: DeviceIdentity
  lastLoginAt: number | undefined
  detachedBrowserDetails?: BrowserDetailsReport
  readonly attributes: Map<string, JsonValue>
  /** Each authenticated binding gets a fresh symbol so an older logout cannot hide a later login. */
  login: 'pending' | 'signed-out' | symbol
  connected: boolean
  provisional: boolean
  readonly pending: Set<() => void>
  readonly bindings: Set<Binding>
}

interface Binding {
  row: Row
  admitted: DeviceLoginIdentity
  browserDetails?: BrowserDetailsReport
  readonly source: 'provider' | 'login'
  lastKnownDeviceId: DeviceId | undefined
  recognizedBy?: string
  observedGateway: boolean
  readonly ended: AbortController
  readonly stop: () => void
  readonly states: Map<DevicePresenceId, DevicePresenceState>
  connections: number
}

interface RecognitionPolicy {
  readonly source: string
  readonly verify: DeviceRecognitionVerifier | undefined
}

function verifyBrowserProfile(_peer: PeerScope, evidence: JsonValue): string {
  if (!isBrowserProfileKey(evidence)) throw new RemoteError('device-hub/invalid-profile', 'Invalid browser profile key.', {})
  return evidence
}

function recognizesBinding(policy: RecognitionPolicy, binding: Binding): boolean {
  return binding.recognizedBy === undefined || binding.recognizedBy === policy.source
}

function newRow(identity: DeviceIdentity): Row {
  return {
    identity, lastLoginAt: undefined, login: 'pending', connected: false, provisional: true,
    attributes: new Map(), pending: new Set(), bindings: new Set(),
  }
}

function mergeIdentity(previous: DeviceIdentity, reported: DeviceIdentity): DeviceIdentity {
  const { id, kind, secure, platform = previous.platform, browser = previous.browser } = reported
  const samePlatform = sameBrowserPlatform(platform, previous.platform)
  const model = reported.model ?? (samePlatform ? previous.model : undefined)
  const platformVersion = reported.platformVersion ?? (samePlatform ? previous.platformVersion : undefined)
  const browserVersion = browser?.version ?? (browser?.name === previous.browser?.name ? previous.browser?.version : undefined)
  let browserInfo: DeviceIdentity['browser']
  if (browser !== undefined) {
    browserInfo = { name: browser.name, ...(browserVersion === undefined ? {} : { version: browserVersion }) }
  }
  return {
    id, kind, secure,
    ...(model === undefined ? {} : { model }),
    ...(platform === undefined ? {} : { platform }),
    ...(platformVersion === undefined ? {} : { platformVersion }),
    ...(browserInfo === undefined ? {} : { browser: browserInfo }),
  }
}

function info(row: Row): DeviceInfo {
  const bindings = [...row.bindings]
  const states: DevicePresenceState[] = []
  if (row.connected) {
    const live = bindings.some(binding => binding.connections > 0)
    states.push({ source: 'dsh/gateway', status: live ? 'live' : 'disconnected' })
  }
  for (const binding of bindings) {
    for (const state of binding.states.values()) states.push({ ...state })
  }
  if (states.length === 0) {
    let status: 'pending' | 'preparing' | 'unknown' = 'unknown'
    if (row.login === 'pending') status = 'pending'
    else if (bindings.length > 0) status = 'preparing'
    states.push({ source: 'dsh/admission', status })
  }
  const secure = bindings.length === 0 ? row.identity.secure : bindings.every(binding => binding.admitted.secure)
  let display = row.identity
  if (bindings.every(binding => binding.source === 'login')) {
    let details = row.detachedBrowserDetails
    for (const binding of bindings) {
      if (binding.browserDetails) details = mergeBrowserDetails(binding.browserDetails, details)
    }
    if (details) display = withBrowserDetails(display, details)
  }
  const { id, kind, model, platform, platformVersion, browser } = display
  return {
    id, kind, secure, states,
    ...(model === undefined ? {} : { model }),
    ...(platform === undefined ? {} : { platform }),
    ...(platformVersion === undefined ? {} : { platformVersion }),
    ...(browser === undefined ? {} : { browser: { ...browser } }),
    ...(row.lastLoginAt === undefined ? {} : { lastLoginAt: row.lastLoginAt }),
    ...(row.attributes.size > 0 && { attributes: structuredClone(Object.fromEntries(row.attributes)) }),
  }
}

function releaseRow(row: Row): void {
  for (const release of row.pending) release()
  for (const binding of row.bindings) binding.stop()
}

function requireAttributeSnapshot(snapshot: JsonValue | undefined): JsonValue {
  if (snapshot === undefined) {
    throw new HarnessError('Device attributes require lossless JSON without "__proto__" keys.', 'DEVICE_HUB_INVALID_ATTRIBUTE')
  }
  return snapshot
}

/** Registers provider-attested devices and reports the presence of their authenticated streams. */
export default class DeviceHub extends TypertRemoteService {
  static inject = ['connection']
  static Config: z<Partial<Config>, Config> = z.object({
    browserProfileRecognition: z.boolean().default(true),
    maxDevices: z.natural().min(1).default(256),
    pollIntervalMs: z.natural().min(pollInterval.min).max(pollInterval.max).default(pollInterval.default),
  })

  /** UUID of this Host, stable through plugin reloads. */
  readonly hostId: DeviceId
  private readonly rows = new Map<DeviceId, Row>()
  private readonly attributeOwners = new Map<string, DeviceAttributeOptions<JsonValue>>()
  private readonly peers = new Map<PeerScope, Binding>()
  private readonly waitingForBinding = new WeakMap<PeerScope, AbortController>()
  private recognition: RecognitionPolicy | undefined
  private recognitionChanged = new AbortController()
  private readonly logouts: DeviceLogouts
  private readonly lifecycle: DeviceLifecycle
  private readonly observers = new Set<Promise<void>>()
  private readonly lifetime = new AbortController()

  /**
   * @param ctx - context owning the directory and all active presence calls.
   * @param config - validated capacity and refresh interval.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'deviceHub')
    this.lifecycle = new DeviceLifecycle(ctx)
    this.logouts = new DeviceLogouts(ctx, (id) => {
      const row = this.rows.get(id)
      if (!row || row.login === 'signed-out') return
      const login = row.login
      return () => {
        if (typeof login === 'symbol' && row.login === login && row.bindings.size === 0) row.login = 'signed-out'
      }
    })
    this.hostId = brandString<DeviceId>(ctx.connection.browserPeer.id)
    if (config.browserProfileRecognition !== false) this.registerRecognition(browserProfileSource, verifyBrowserProfile)
    ctx.effect(() => async () => {
      this.lifecycle.close()
      this.lifetime.abort()
      for (const row of this.rows.values()) releaseRow(row)
      this.rows.clear()
      this.peers.clear()
      await this.logouts.close()
      await Promise.all(this.observers)
    }, 'device-hub: directory lifetime')
  }

  /**
   * Register the issuer responsible for revoking its own device credentials.
   * @param issuer - plugin name included in the logout result.
   * @param provider - credential owner and its logout policy.
   * @returns a disposer scoped to the registering plugin.
   */
  registerLogoutProvider(issuer: string, provider: DeviceLogoutProvider): () => void {
    this.available()
    const dispose = this.ctx.effect(() => this.logouts.register(issuer, provider), 'device-hub: logout provider')
    return () => { void dispose() }
  }

  /**
   * Report a newly associated credential synchronously when its issuer identifies the device.
   * An active logout includes owners reported during discovery. A new owner reported during revocation or a credential reported
   * after its issuer starts revoking leaves that issuer's outcome unconfirmed.
   * @param issuer - registered credential owner.
   * @param deviceId - device now recognized by the issuer.
   */
  notifyDeviceCredentialsChanged(issuer: string, deviceId: DeviceId): void {
    this.logouts.credentialsChanged(issuer, deviceId)
  }

  private currentDevice(): DeviceId | null {
    const peer = this.ctx.invocation?.peer
    const binding = peer && !peer.signal.aborted && this.peers.get(peer)
    if (!binding || (binding.source === 'login' && binding.recognizedBy === undefined)) return null
    return binding.row.identity.id
  }

  /**
   * Ask participating issuers to revoke their credentials for another device, including when it is offline.
   * @param deviceId - target device known to a credential issuer.
   * @param signal - caller cancellation before the request starts.
   * @returns the outcome for each participating issuer, or the reason the request was refused.
   */
  @Remote
  async requestLogout(deviceId: DeviceId, signal: AbortSignal): Promise<DeviceLogoutResult> {
    this.available()
    signal.throwIfAborted()
    const id = this.currentDevice()
    if (id === null) {
      throw new RemoteError('device-hub/device-required', 'An identified device is required to manage logout.', {})
    }
    if (id === deviceId) {
      throw new RemoteError('device-hub/current-device', 'Another device must manage this device.', {})
    }
    return this.logouts.request(deviceId)
  }

  /**
   * Register the one Host policy that can recognize devices behind admitted logins.
   * @param source - stable identity namespace and client evidence collector name.
   * @param verify - optional verifier for the calling Peer's evidence. Honor its abort signal and return a verified key or undefined.
   * @returns a scoped handle for reporting identities verified by the Host and withdrawing the policy.
   */
  registerRecognition(source: string, verify?: DeviceRecognitionVerifier): DeviceRecognitionRegistration {
    this.available()
    if (!source.length) throw new HarnessError('Device recognition requires a source name.', 'DEVICE_HUB_INVALID_RECOGNITION')
    if (this.recognition) throw new HarnessError('A device recognition policy is already registered.', 'DEVICE_HUB_DUPLICATE')
    const policy: RecognitionPolicy = { source, verify }
    const dispose = this.ctx.effect(() => {
      this.setRecognition(policy)
      return () => { this.setRecognition(undefined) }
    }, 'device-hub: recognition')
    return {
      identify: (peer, key) => {
        this.available()
        if (this.recognition !== policy) {
          throw new HarnessError('Device recognition registration ended.', 'DEVICE_HUB_RECOGNITION_UNAVAILABLE')
        }
        const binding = this.peers.get(peer)
        if (!binding) throw new HarnessError('Device recognition requires a bound Peer.', 'DEVICE_HUB_UNBOUND')
        this.identify(peer, binding, source, key)
      },
      dispose: () => { void dispose() },
    }
  }

  private setRecognition(policy: RecognitionPolicy | undefined): void {
    const previous = this.recognitionChanged
    this.recognition = policy
    this.recognitionChanged = new AbortController()
    previous.abort()
  }

  /**
   * Bind a login to its provisional identity. Recognition can associate it with an existing device later.
   * Repeated registration updates display details and preserves the provisional ID and login time.
   * @param peer - live Peer supplied by the authentication provider.
   * @param login - admitted login with its provisional ID and any device previously recorded for the same credential.
   */
  bindLogin(peer: PeerScope, login: DeviceLogin): void {
    this.available()
    const bound = this.peers.get(peer)
    if (bound === undefined) {
      this.register(peer, login, 'login')
    } else if (bound.source === 'provider' || bound.admitted.id !== login.id) {
      throw new HarnessError('This Peer already has another device binding.', 'DEVICE_HUB_DUPLICATE')
    } else {
      const { kind, secure, loginAt } = bound.admitted
      bound.lastKnownDeviceId = login.lastKnownDeviceId
      bound.admitted = {
        ...mergeIdentity(bound.admitted, { ...login, kind, secure }),
        ...(loginAt === undefined ? {} : { loginAt }),
      }
      const row = bound.row
      row.identity = mergeIdentity(row.identity, { ...login, id: row.identity.id, kind: row.identity.kind, secure: row.identity.secure })
      this.publishDevice(row.identity.id)
    }
  }

  /**
   * Register an applicant before approval. Binding its Peer supersedes this pending row.
   * @param device - public identity generated by the Host accepting the application.
   * @returns a disposer, or a no-op if the device has an active row or the idle limit has been reached.
   */
  pending(device: DeviceIdentity): () => void {
    this.available()
    const previous = this.rows.get(device.id)
    if (previous && previous.login !== 'pending') return () => {}
    if (previous === undefined && this.idleRows().length >= this.config.maxDevices) return () => {}
    const row = previous ?? newRow(device)
    const withdraw = (): void => { void release() }
    const release = this.ctx.effect(() => {
      this.rows.set(device.id, row)
      return () => {
        row.pending.delete(withdraw)
        if (row.login === 'pending' && row.pending.size === 0 && this.rows.get(device.id) === row) {
          this.rows.delete(device.id)
          this.publishChanges([{ type: 'removed', deviceId: device.id }])
        }
      }
    }, 'device-hub: pending applicant')
    row.pending.add(withdraw)
    if (previous === undefined) {
      this.publishChanges(this.lifecycle.observed ? [{ type: 'added', device: info(row) }] : [], device.id)
    }
    return withdraw
  }

  /**
   * Associate one verified credential with the Peer chosen by its admitting provider.
   * @param peer - live Peer that owns this credential's connections.
   * @param device - verified device identity and original login time when known.
   * @returns disposer ending presence and retaining the last known status within the directory limit.
   */
  bind(peer: PeerScope, device: DeviceLoginIdentity): () => void {
    return this.register(peer, device, 'provider')
  }

  /**
   * Observe the current directory and subsequent device and Peer transitions in commit order.
   * @param listener - receives an initial snapshot followed by lifecycle events. A listener's failure is logged independently.
   * @returns an idempotent disposer. Unloading the caller or Hub also ends delivery.
   */
  observeLifecycle(listener: (event: DeviceLifecycleEvent) => void | Promise<void>): () => void {
    this.available()
    return this.lifecycle.observe(this.ctx, listener, {
      type: 'snapshot', devices: Array.from(this.rows.values(), info),
      bindings: Array.from(this.peers, ([peer, binding]) => ({ peerId: peer.id, deviceId: binding.row.identity.id })),
    })
  }

  /**
   * Claim one directory attribute for this plugin. Disposing the registration removes its values from all devices.
   * @param key - field declared by the contributing plugin in DeviceAttributeMap.
   * @param options - optional rule to resolve conflicting values when a recognized device absorbs a login.
   * @returns the scoped writer for this field on existing device rows.
   */
  registerAttribute<K extends DeviceAttributeKey>(
    key: K, options: DeviceAttributeOptions<Extract<DeviceAttributeMap[K], JsonValue>> = {},
  ): DeviceAttributeRegistration<K> {
    this.available()
    if (key === '__proto__') {
      throw new HarnessError('The directory cannot transmit the "__proto__" attribute.', 'DEVICE_HUB_INVALID_ATTRIBUTE')
    }
    if (this.attributeOwners.has(key)) {
      throw new HarnessError(`Device attribute ${JSON.stringify(key)} already has a writer.`, 'DEVICE_HUB_DUPLICATE')
    }
    const { merge } = options
    const owner: DeviceAttributeOptions<JsonValue> = merge ? { merge } : {}
    const dispose = this.ctx.effect(() => {
      this.attributeOwners.set(key, owner)
      return () => {
        this.attributeOwners.delete(key)
        this.lifecycle.batch(() => {
          for (const [id, row] of this.rows) {
            if (row.attributes.delete(key)) this.publishDevice(id)
          }
        })
      }
    }, `device-hub: attribute ${JSON.stringify(key)}`)
    const checkOwner = (): void => {
      this.available()
      if (this.attributeOwners.get(key) !== owner) {
        throw new HarnessError('Device attribute registration ended.', 'DEVICE_HUB_ATTRIBUTE_DISPOSED')
      }
    }
    return {
      set: (id, value: JsonValue) => {
        const snapshot = snapshotDeviceJson(value)
        checkOwner()
        const row = this.rows.get(id)
        if (!row) throw new HarnessError(`Device "${id}" is not in the directory.`, 'DEVICE_HUB_UNKNOWN_DEVICE')
        row.attributes.set(key, requireAttributeSnapshot(snapshot))
        this.publishDevice(id)
      },
      delete: (id) => {
        checkOwner()
        const deleted = this.rows.get(id)?.attributes.delete(key) ?? false
        if (deleted) this.publishDevice(id)
        return deleted
      },
      dispose: () => { void dispose() },
    }
  }

  /**
   * Publish the latest status of one provider-owned connection in its bound device's directory entry.
   * @param peer - authenticated Peer whose binding owns these observations.
   * @param source - provider's source name. The Hub reserves dsh/admission and dsh/gateway.
   * @param open - called once at registration. Its stream must end pending reads on abort. Completion or failure withdraws its entry.
   * @returns a disposer that withdraws the entry immediately and waits for the stream to finish.
   */
  registerPresence(peer: PeerScope, source: string, open: (signal: AbortSignal) => AsyncIterable<string>): () => Promise<void> {
    this.available()
    const binding = this.peers.get(peer)
    if (!binding) throw new HarnessError('Device presence requires a bound Peer.', 'DEVICE_HUB_UNBOUND')
    if (source === 'dsh/admission' || source === 'dsh/gateway') {
      throw new HarnessError(`Device presence source "${source}" is reserved by the Hub.`, 'DEVICE_HUB_RESERVED_SOURCE')
    }
    const id = brandString<DevicePresenceId>(randomUUID())
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, binding.ended.signal])
    const owner = this.ctx
    const finished = Promise.withResolvers<void>()
    const withdraw = (): void => {
      if (binding.states.delete(id)) this.publishDevice(binding.row.identity.id)
    }
    const dispose = owner.effect(() => () => {
      this.lifecycle.batch(() => {
        withdraw()
        controller.abort()
      })
      return finished.promise
    }, 'device-hub: provider presence')
    this.observers.add(finished.promise)
    // The provider can attach transport listeners before registerPresence returns.
    void (async () => {
      try {
        for await (const status of open(signal)) {
          signal.throwIfAborted()
          binding.states.set(id, { source, status, streamId: id })
          this.publishDevice(binding.row.identity.id)
        }
      } catch (error) {
        if (!signal.aborted) owner.logger.warn('Device presence source %s failed', source, error)
      } finally {
        this.lifecycle.batch(() => {
          withdraw()
          this.observers.delete(finished.promise)
          finished.resolve()
          void dispose()
        })
      }
    })()
    return () => {
      void dispose()
      return finished.promise
    }
  }

  private register(peer: PeerScope, login: DeviceLogin, source: 'provider' | 'login'): () => void {
    this.available()
    peer.signal.throwIfAborted()
    if (this.peers.has(peer)) {
      throw new HarnessError('This Peer already has a device binding.', 'DEVICE_HUB_DUPLICATE')
    }
    const { lastKnownDeviceId, ...device } = login
    if (device.loginAt !== undefined && !Number.isFinite(device.loginAt)) {
      throw new HarnessError('Device login time must be finite Unix milliseconds.', 'DEVICE_HUB_INVALID_LOGIN_TIME')
    }
    const admitted = { ...device, ...(device.browser === undefined ? {} : { browser: { ...device.browser } }) }
    const previous = this.rows.get(device.id)
    const row = previous ?? newRow(device)
    const stop = (): void => { void release() }
    const binding: Binding = {
      row, admitted, source, lastKnownDeviceId, observedGateway: false,
      ended: new AbortController(), stop, states: new Map(), connections: 0,
    }
    const release = this.ctx.effect(() => {
      this.attach(binding, row, device)
      this.peers.set(peer, binding)
      this.waitingForBinding.get(peer)?.abort()
      this.waitingForBinding.delete(peer)
      peer.signal.addEventListener('abort', stop, { once: true })
      return () => {
        peer.signal.removeEventListener('abort', stop)
        const current = binding.row
        const deviceId = current.identity.id
        current.bindings.delete(binding)
        this.peers.delete(peer)
        const events: DeviceLifecycleEvent[] = [{ type: 'unbound', deviceId, peerId: peer.id }]
        if (current.bindings.size === 0) {
          if (binding.browserDetails) {
            current.detachedBrowserDetails = mergeBrowserDetails(binding.browserDetails, current.detachedBrowserDetails)
          }
          if (current.provisional && (!current.connected || this.hasListedPriorDevice(binding))) {
            this.rows.delete(deviceId)
            events.push({ type: 'removed', deviceId })
          } else this.trimIdleRows(events)
        }
        this.lifecycle.batch(() => {
          this.publishChanges(events, deviceId)
          binding.ended.abort()
        })
      }
    }, 'device-hub: verified Peer')
    const events: DeviceLifecycleEvent[] = []
    if (this.lifecycle.observed) {
      if (previous === undefined) events.push({ type: 'added', device: info(row) })
      events.push({ type: 'bound', deviceId: device.id, peerId: peer.id })
    }
    this.publishChanges(events, device.id)
    return stop
  }

  private attach(binding: Binding, row: Row, device: DeviceLoginIdentity): void {
    row.identity = mergeIdentity(row.identity, device)
    if (binding.source === 'provider') delete row.detachedBrowserDetails
    if (device.loginAt !== undefined && (row.lastLoginAt === undefined || device.loginAt > row.lastLoginAt)) {
      row.lastLoginAt = device.loginAt
    }
    row.login = Symbol()
    row.provisional &&= binding.source === 'login' && binding.recognizedBy === undefined
    row.bindings.add(binding)
    binding.row = row
    this.rows.set(device.id, row)
    for (const withdraw of row.pending) withdraw()
  }

  /**
   * Read the public facts associated with the actual Peer instance.
   * @param peer - admitted Peer supplied by the Host.
   * @returns its device and presence, or undefined after unbinding.
   */
  lookup(peer: PeerScope): DeviceInfo | undefined {
    const binding = this.peers.get(peer)
    return binding && info(binding.row)
  }

  /**
   * Check for an open browser presence stream on this Peer.
   * @param peer - admitted Peer supplied by the Host.
   * @returns true while at least one tab reports presence on this binding.
   */
  hasPresence(peer: PeerScope): boolean {
    return (this.peers.get(peer)?.connections ?? 0) > 0
  }

  /**
   * Read a current directory entry by ID, including pending and retained devices.
   * @param id - device ID in this Host's directory.
   * @returns the current device and its presence, or undefined when the ID is absent.
   */
  get(id: DeviceId): DeviceInfo | undefined {
    this.available()
    const row = this.rows.get(id)
    return row && info(row)
  }

  /**
   * Observe the current directory row for one ID and changes to its public fields.
   * @param id - ID to follow, including while the row is absent.
   * @param listener - receives a snapshot, followed by updates or removals. Callback failures are logged independently.
   * @returns an idempotent disposer. Unloading the caller or Hub also ends delivery.
   */
  observeDevice(id: DeviceId, listener: (event: DeviceObservation) => void | Promise<void>): () => void {
    return this.lifecycle.observeDevice(this.ctx, id, listener, this.get(id))
  }

  /**
   * Observe every current row and subsequent changes to individual rows in commit order.
   * @param listener - receives an initial directory snapshot, then each updated or removed row. Failures are logged independently.
   * @returns an idempotent disposer. Unloading the caller or Hub also ends delivery.
   */
  observeDirectory(listener: (event: DeviceDirectoryObservation) => void | Promise<void>): () => void {
    this.available()
    return this.lifecycle.observeDirectory(this.ctx, listener, Array.from(this.rows.values(), info))
  }

  /**
   * Read all devices visible to the authenticated owner.
   * @param signal - current request cancellation.
   * @returns the Host instance, current rows and polling interval.
   */
  @Remote
  list(signal: AbortSignal): DeviceList {
    this.available()
    signal.throwIfAborted()
    if (this.ctx.invocation?.peer.principal.kind !== 'owner') {
      throw new RemoteError('device-hub/owner-required', 'An authenticated owner is required to list devices.', {})
    }
    return {
      hostId: this.hostId,
      currentDeviceId: this.currentDevice(),
      devices: [...this.rows.values()].filter(row => this.isListed(row)).map(info),
      pollIntervalMs: this.config.pollIntervalMs,
    }
  }

  private isListed(row: Row): boolean {
    if (row.login === 'signed-out') return false
    if (!row.provisional || row.bindings.size === 0) return true
    for (const binding of row.bindings) {
      if (!this.hasListedPriorDevice(binding)) return true
    }
    return false
  }

  private hasListedPriorDevice(binding: Binding): boolean {
    const priorId = binding.lastKnownDeviceId
    if (priorId === undefined) return false
    const prior = this.rows.get(priorId)
    return prior !== undefined && !prior.provisional && prior.login !== 'signed-out'
  }

  /**
   * Hold Gateway presence for the authenticated Peer. A policy accepting client evidence advertises its source.
   * @param signal - aborts when the stream closes.
   * @returns the Host ID and recognition source after the provider binds this Peer, then updates when the policy changes.
   */
  @Remote({ mode: 'stream' })
  async *presence(signal: AbortSignal): AsyncIterable<DevicePresence> {
    this.available()
    signal.throwIfAborted()
    const peer = this.ctx.invocation?.peer
    if (!peer) throw new RemoteError('device-hub/unbound', 'This connection has no registered device.', {})
    const connection = AbortSignal.any([signal, peer.signal, this.lifetime.signal])
    let binding: Binding | undefined
    for (;;) {
      if (connection.aborted) return
      binding = this.peers.get(peer)
      if (binding) break
      let bound = this.waitingForBinding.get(peer)
      if (!bound) {
        bound = new AbortController()
        this.waitingForBinding.set(peer, bound)
      }
      const ready = AbortSignal.any([connection, bound.signal])
      await new Promise<Event>((resolve) => { ready.addEventListener('abort', resolve, { once: true }) })
      this.available()
    }
    const end = AbortSignal.any([connection, binding.ended.signal])
    binding.connections++
    binding.observedGateway = true
    binding.row.connected = true
    try {
      this.publishDevice(binding.row.identity.id)
      end.throwIfAborted()
      while (!end.aborted) {
        const changed = AbortSignal.any([end, this.recognitionChanged.signal])
        const policy = this.recognition
        const recognition = policy?.verify && binding.source === 'login' && recognizesBinding(policy, binding) ? policy.source : null
        yield { hostId: this.hostId, recognition }
        if (!changed.aborted) await new Promise<Event>((resolve) => { changed.addEventListener('abort', resolve, { once: true }) })
      }
      this.available()
    } finally {
      binding.connections--
      this.publishDevice(binding.row.identity.id)
    }
  }

  /**
   * Add browser-collected display fields to the caller's active login.
   * @param details - the display fields available to the current page.
   * @param signal - cancellation of the report before it changes the directory.
   */
  @Remote
  reportBrowserDetails(details: BrowserDetailsReport, signal: AbortSignal): void {
    this.available()
    signal.throwIfAborted()
    const peer = this.ctx.invocation?.peer
    const binding = peer && this.peers.get(peer)
    if (!peer || !binding) throw new RemoteError('device-hub/unbound', 'This connection has no registered device.', {})
    if (binding.source !== 'login' || peer.interactions !== 'answer' || binding.connections === 0) {
      throw new RemoteError('device-hub/browser-report-unavailable', 'Browser details require an interactive login with active presence.', {})
    }
    const page = readBrowserDetailsReport(details)
    if (page === undefined) {
      throw new RemoteError('device-hub/invalid-browser-report', 'The browser display fields are invalid.', {})
    }
    binding.browserDetails = mergeBrowserDetails(page, binding.browserDetails)
    this.publishDevice(binding.row.identity.id)
  }

  /**
   * Offer client-collected evidence to the active Host verifier for this authenticated Peer.
   * @param source - recognition source advertised by the directory.
   * @param evidence - JSON the selected policy validates before recognizing the device.
   * @param signal - cancellation of this report.
   * @returns once the verifier has finished and any recognized identity has been applied.
   */
  @Remote
  async reportRecognition(source: string, evidence: JsonValue, signal: AbortSignal): Promise<void> {
    this.available()
    signal.throwIfAborted()
    const peer = this.ctx.invocation?.peer
    const binding = peer && this.peers.get(peer)
    if (!binding) throw new RemoteError('device-hub/unbound', 'This connection has no registered device.', {})
    const policy = this.recognition
    if (policy?.source !== source || !policy.verify || !recognizesBinding(policy, binding)) {
      throw new RemoteError('device-hub/recognition-unavailable', 'This recognition source does not accept client evidence.', {})
    }
    if (binding.source === 'provider') return
    const verifying = AbortSignal.any([signal, binding.ended.signal, this.recognitionChanged.signal, this.lifetime.signal])
    const key = await policy.verify(peer, evidence, verifying)
    if (this.recognition !== policy || this.peers.get(peer) !== binding) {
      throw new RemoteError('device-hub/recognition-unavailable', 'The recognition policy or Peer binding changed.', {})
    }
    verifying.throwIfAborted()
    if (key !== undefined) this.identify(peer, binding, source, key)
  }

  private identify(peer: PeerScope, binding: Binding, source: string, key: string): void {
    if (binding.source === 'provider') return
    if (!key.length) throw new HarnessError('Device recognition requires a nonempty key.', 'DEVICE_HUB_INVALID_RECOGNITION')
    const id = recognizedDeviceId(source, key)
    const previous = binding.row
    if (binding.recognizedBy !== undefined && previous.identity.id !== id) {
      throw new RemoteError('device-hub/recognition-conflict', 'This login already identifies another device.', {})
    }
    binding.recognizedBy = source
    if (previous.identity.id === id) {
      previous.provisional = false
      return
    }
    previous.bindings.delete(binding)
    const identity = { ...binding.admitted, id }
    const existing = this.rows.get(id)
    const device = existing ?? newRow(identity)
    const retired = previous.provisional && previous.bindings.size === 0
    if (retired) {
      this.rows.delete(previous.identity.id)
      this.mergeAttributes(device, previous)
    }
    device.connected ||= binding.observedGateway
    this.attach(binding, device, identity)
    const events: DeviceLifecycleEvent[] = []
    if (existing === undefined && this.lifecycle.observed) events.push({ type: 'added', device: info(device) })
    events.push({ type: 'identified', previousId: previous.identity.id, deviceId: id, peerId: peer.id })
    if (retired) events.push({ type: 'removed', deviceId: previous.identity.id })
    this.trimIdleRows(events)
    this.publishChanges(events, previous.identity.id, id)
  }

  private mergeAttributes(device: Row, login: Row): void {
    for (const [key, loginValue] of login.attributes) {
      const deviceValue = device.attributes.get(key)
      if (deviceValue === undefined) {
        device.attributes.set(key, loginValue)
        continue
      }
      const merge = this.attributeOwners.get(key)?.merge
      if (!merge) continue
      try {
        const value = merge(structuredClone(deviceValue), structuredClone(loginValue))
        device.attributes.set(key, requireAttributeSnapshot(snapshotDeviceJson(value)))
      } catch (error) {
        this.ctx.logger.warn('Could not merge device attribute %s. The recognized device kept its value.', key, error)
      }
    }
  }

  private available(): void {
    if (this.lifetime.signal.aborted) {
      throw new RemoteError('device-hub/disposed', 'The device directory is unavailable.', { retryAfterMs: this.config.pollIntervalMs })
    }
  }

  private publishDevice(id: DeviceId): void {
    this.lifecycle.publishDevice(id, () => this.get(id))
  }

  private publishChanges(events: readonly DeviceLifecycleEvent[], ...ids: DeviceId[]): void {
    if (!this.lifecycle.observed && !this.lifecycle.observesDevices) return
    this.lifecycle.batch(() => {
      this.lifecycle.publish(events)
      if (!this.lifecycle.observesDevices) return
      for (const event of events) {
        if (event.type === 'removed') ids.push(event.deviceId)
      }
      for (const id of new Set(ids)) this.publishDevice(id)
    })
  }

  private idleRows(): Row[] {
    return Array.from(this.rows.values()).filter(row => row.bindings.size === 0)
  }

  private trimIdleRows(events: DeviceLifecycleEvent[]): void {
    const idle = this.idleRows()
    for (const row of idle.slice(0, Math.max(0, idle.length - this.config.maxDevices))) {
      this.rows.delete(row.identity.id)
      releaseRow(row)
      events.push({ type: 'removed', deviceId: row.identity.id })
    }
  }
}
