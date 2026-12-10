/** Admission and device-wide revocation of Token's own signed browser credentials. */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { DeviceId, DeviceRevokeResult } from '@deepseek-ai/dsh-device-hub/types'
import type { BrowserLoginAdmission, BrowserLoginLedger, BrowserSessionCredential } from './browser-auth.ts'
import type { CredentialBinding, LoginStore } from './login-store.ts'

interface TokenLoginOptions {
  hasPeer(fingerprint: string): boolean
  disconnect(fingerprint: string): Promise<void>
  onBinding(deviceId: DeviceId): void
  onDiagnostic(code: string): void
  onCloseError(cause: unknown): void
}

/** Records the device recognized for a browser credential and enforces committed revocations. */
export class TokenLogins implements BrowserLoginLedger {
  private readonly observed = new Map<string, CredentialBinding>()
  private readonly revoking = new Map<DeviceId, { count: number }>()
  private readonly saving = new Map<string, CredentialBinding>()
  private readonly writes = new Set<Promise<void>>()
  private nextExpiry = Infinity
  private closed = false

  /** @param store - durable bindings and revoked credentials for this signer.
   * @param options - Token's transports, Hub notification and diagnostics.
   */
  constructor(private readonly store: LoginStore, private readonly options: TokenLoginOptions) {}

  admit(credential: BrowserSessionCredential): BrowserLoginAdmission {
    if (this.closed || !this.store.available()) return { state: 'unavailable' }
    this.pruneExpired(Date.now())
    const { fingerprint } = credential
    const saved = this.store.get(fingerprint)
    if (saved?.revoked) return { state: 'revoked' }
    const prior = this.observed.get(fingerprint)
    const deviceId = prior?.deviceId ?? (saved ? brandString<DeviceId>(saved.deviceId) : credential.deviceId)
    if (this.revoking.has(deviceId)) return { state: 'unavailable' }
    const expiresAt = Math.max(credential.expiresAt, prior?.expiresAt ?? 0, saved?.expiresAt ?? 0)
    if (!prior || prior.expiresAt !== expiresAt) {
      this.observed.set(fingerprint, { deviceId, expiresAt })
      this.nextExpiry = Math.min(this.nextExpiry, expiresAt)
    }
    this.save(fingerprint)
    return { state: 'allowed', ...(deviceId === credential.deviceId ? {} : { lastKnownDeviceId: deviceId }) }
  }

  private pruneExpired(now: number): void {
    if (now < this.nextExpiry) return
    this.nextExpiry = Infinity
    for (const [fingerprint, binding] of this.observed) {
      if (binding.expiresAt > now) this.nextExpiry = Math.min(this.nextExpiry, binding.expiresAt)
      else if (!this.options.hasPeer(fingerprint)) this.observed.delete(fingerprint)
    }
  }

  async issue(credential: BrowserSessionCredential): Promise<BrowserLoginAdmission> {
    const current = this.admit(credential)
    if (current.state !== 'allowed') return current
    // A longer-lived sibling Cookie must stay revoked even if its device inventory write is delayed.
    try { await this.store.ensureLifetime(credential.expiresAt - credential.issuedAt) } catch {
      this.options.onDiagnostic('TOKEN_LOGIN_LIFETIME_UNAVAILABLE')
      return { state: 'unavailable' }
    }
    await Promise.all(this.writes)
    return this.admit(credential)
  }

  /** Associate a verified credential with the device recognized for its authenticated Peer.
   * @param fingerprint - fingerprint of the verified credential for the Peer.
   * @param deviceId - device identified by the directory.
   */
  identifyDevice(fingerprint: string, deviceId: DeviceId): void {
    const binding = this.observed.get(fingerprint)
    if (!binding) return
    if (binding.deviceId !== deviceId) {
      this.observed.set(fingerprint, { ...binding, deviceId })
      this.options.onBinding(deviceId)
    }
    this.save(fingerprint)
  }

  private save(fingerprint: string): void {
    if (!this.store.available()) return
    const binding = this.observed.get(fingerprint)
    if (!binding || this.saving.get(fingerprint) === binding) return
    const saved = this.store.get(fingerprint)
    if (saved && (saved.revoked || saved.deviceId === binding.deviceId && saved.expiresAt >= binding.expiresAt)) return
    this.saving.set(fingerprint, binding)
    const write = this.store.bind(fingerprint, binding)
      .catch(() => { this.options.onDiagnostic('TOKEN_LOGIN_WRITE_UNAVAILABLE') })
      .finally(() => {
        this.writes.delete(write)
        if (this.saving.get(fingerprint) === binding) this.saving.delete(fingerprint)
      })
    this.writes.add(write)
  }

  /**
   * Look up unexpired browser credentials and expired ones still carrying an authenticated connection.
   * @param deviceId - device selected from the directory.
   * @returns whether Token knows an effective credential for that device.
   */
  ownsDevice(deviceId: DeviceId): boolean {
    const now = Date.now()
    this.pruneExpired(now)
    for (const [fingerprint, binding] of this.observed) {
      if (binding.deviceId !== deviceId) continue
      if (this.options.hasPeer(fingerprint) || binding.expiresAt > now && !this.store.get(fingerprint)?.revoked) return true
    }
    for (const [fingerprint, binding] of this.store.entries()) {
      if (this.observed.has(fingerprint) || binding.deviceId !== deviceId) continue
      if (this.options.hasPeer(fingerprint) || binding.expiresAt > now && !binding.revoked) return true
    }
    return false
  }

  /** Commit all matching credentials together, then close only their active transports.
   * @param deviceId - confirmed browser device.
   * @returns whether all affected Peers closed after credential revocation was confirmed.
   */
  async revokeDevice(deviceId: DeviceId): Promise<DeviceRevokeResult> {
    const active = this.revoking.get(deviceId) ?? { count: 0 }
    active.count++
    this.revoking.set(deviceId, active)
    try {
      const fingerprints = await this.store.revokeDevice(deviceId, this.observed)
      const closed = await Promise.allSettled(fingerprints.map(async (fingerprint) => {
        await this.options.disconnect(fingerprint)
        this.observed.delete(fingerprint)
      }))
      for (const result of closed) if (result.status === 'rejected') this.options.onCloseError(result.reason)
      return { state: closed.every(result => result.status === 'fulfilled') ? 'revoked' : 'partial' }
    } finally {
      if (--active.count === 0) this.revoking.delete(deviceId)
    }
  }

  /** Finish advisory publications before releasing the signer data. */
  async close(): Promise<void> {
    this.closed = true
    await Promise.all(this.writes)
    await this.store.close()
  }
}
