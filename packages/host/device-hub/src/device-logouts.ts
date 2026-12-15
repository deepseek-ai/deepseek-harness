/** Coordinates a single device logout across the credential issuers registered for this request. */
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { z } from 'zod'
import type { DeviceLogoutIssuer, DeviceLogoutProvider, DeviceLogoutResult, LogoutFailure } from './login-types.ts'
import type { DeviceId } from './types.ts'
import { snapshotDeviceJson } from './wire-json.ts'

const publicDetails = z.json()

interface Registration {
  issuer: string
  provider: DeviceLogoutProvider
}

interface FailureReport {
  registration: Registration
  failure: LogoutFailure
  cause: unknown
}

interface Claim {
  registration: Registration
  state: 'owned' | 'unsupported' | 'failed'
}

interface ActiveLogout {
  changes: Map<string, Registration>
  result: Promise<DeviceLogoutResult>
}

/** Runs at most one logout per device and joins issuer work when the Hub unloads. */
export class DeviceLogouts {
  private readonly providers = new Map<string, Registration>()
  private readonly requests = new Map<DeviceId, ActiveLogout>()
  private readonly reports = new Set<Promise<void>>()

  /**
   * @param ctx - Hub scope for reporting issuer callback errors.
   * @param target - captures the retained directory entry, if any, for update after confirmed revocation.
   */
  constructor(
    private readonly ctx: Context,
    private readonly target: (id: DeviceId) => (() => void) | undefined,
  ) {}

  /**
   * Register an issuer for new device logout requests.
   * @param issuer - stable credential owner in this listener.
   * @param provider - issuer-owned recognition, revocation and failure reporting.
   * @returns disposer for the owning plugin's scope.
   */
  register(issuer: string, provider: DeviceLogoutProvider): () => void {
    if (this.providers.has(issuer)) throw new HarnessError('Duplicate device logout provider: ' + issuer, 'DEVICE_HUB_DUPLICATE')
    const registration = { issuer, provider }
    this.providers.set(issuer, registration)
    return () => { if (this.providers.get(issuer) === registration) this.providers.delete(issuer) }
  }

  /**
   * Ask the current issuers to revoke any credentials they hold for the device.
   * @param id - selected device.
   * @returns each participating issuer's outcome, or the reason dispatch was refused.
   */
  request(id: DeviceId): Promise<DeviceLogoutResult> {
    if (this.requests.has(id)) return Promise.resolve({ status: 'rejected', reason: 'in-progress' })
    const registrations = [...this.providers.values()]
    const changes = new Map<string, Registration>()
    const result = Promise.resolve().then(() => this.dispatch(id, registrations, changes))
    this.requests.set(id, { changes, result })
    return result
  }

  /**
   * Include newly identified credentials in the active request for their device.
   * @param issuer - registered credential owner.
   * @param deviceId - device to which the credential now belongs.
   */
  credentialsChanged(issuer: string, deviceId: DeviceId): void {
    const registration = this.providers.get(issuer)
    if (registration) this.requests.get(deviceId)?.changes.set(issuer, registration)
  }

  /** Join accepted requests and their failure reports after the Hub has stopped admitting callers. */
  async close(): Promise<void> {
    await Promise.allSettled(Array.from(this.requests.values(), request => request.result))
    await Promise.allSettled(this.reports)
    this.providers.clear()
  }

  private async dispatch(
    deviceId: DeviceId, registrations: Registration[], changes: Map<string, Registration>,
  ): Promise<DeviceLogoutResult> {
    const failures: FailureReport[] = []
    try {
      const claims = await Promise.all(registrations.map(registration => this.checkOwner(deviceId, registration, failures)))
      const markSignedOut = this.target(deviceId)
      const participants = new Map<string, Claim>()
      for (const claim of claims) {
        if (claim) participants.set(claim.registration.issuer, claim)
      }
      for (const [issuer, registration] of changes) {
        const claim = participants.get(issuer)
        if (!claim) participants.set(issuer, this.owner(registration))
        else if (claim.registration !== registration) claim.state = 'failed'
      }
      if (!participants.size) return { status: 'rejected', reason: markSignedOut ? 'no-known-issuer' : 'not-found' }
      if (Array.from(participants.values()).every(claim => claim.state === 'unsupported')) {
        return { status: 'rejected', reason: 'unsupported' }
      }

      const outcomes = await Promise.all(Array.from(participants.values(), (claim) => {
        const { issuer } = claim.registration
        if (changes.get(issuer) === claim.registration) changes.delete(issuer)
        return this.revoke(deviceId, claim, failures)
      }))
      const results = new Map(outcomes.map(row => [row.issuer, row]))
      for (const [issuer, registration] of changes) {
        const attempt = participants.get(issuer)?.registration === registration ? results.get(issuer) : undefined
        results.set(issuer, { ...attempt, issuer, state: this.owner(registration).state === 'unsupported' ? 'unsupported' : 'failed' })
      }
      const issuers = Array.from(results.values())
      if (issuers.some(row => row.state !== 'revoked')) return { deviceId, issuers, status: 'failed' }
      markSignedOut?.()
      return { deviceId, issuers, status: 'completed' }
    } finally {
      this.requests.delete(deviceId)
      for (const failure of failures) this.report(failure)
    }
  }

  private owner(registration: Registration): Claim {
    if (this.providers.get(registration.issuer) !== registration) return { registration, state: 'failed' }
    return { registration, state: registration.provider.mode === 'none' ? 'unsupported' : 'owned' }
  }

  private async checkOwner(deviceId: DeviceId, registration: Registration, failures: FailureReport[]): Promise<Claim | undefined> {
    const { issuer, provider } = registration
    if (this.providers.get(issuer) !== registration) return { registration, state: 'failed' }
    try {
      const owns = await provider.ownsDevice(deviceId)
      if (owns) return this.owner(registration)
      if (this.providers.get(issuer) !== registration) return { registration, state: 'failed' }
    } catch (cause) {
      failures.push({ registration, failure: { deviceId, issuer, code: 'DEVICE_HUB_OWNERSHIP_FAILED' }, cause })
      return { registration, state: 'failed' }
    }
  }

  private async revoke(deviceId: DeviceId, { registration, state }: Claim, failures: FailureReport[]): Promise<DeviceLogoutIssuer> {
    const { issuer, provider } = registration
    if (state !== 'owned') return { issuer, state }
    if (this.providers.get(issuer) !== registration) return { issuer, state: 'failed' }
    try {
      const { state: outcome, details } = await provider.revokeDevice(deviceId)
      if (details === undefined) return { issuer, state: outcome }
      const snapshot = snapshotDeviceJson(details)
      if (snapshot === undefined) {
        throw new HarnessError('Device revocation details require lossless JSON without "__proto__" keys.', 'DEVICE_HUB_INVALID_REVOKE_DETAILS')
      }
      // A codec failure belongs to this issuer even when the request includes other issuers.
      return { issuer, state: outcome, details: publicDetails.parse(snapshot) }
    } catch (cause) {
      failures.push({ registration, failure: { deviceId, issuer, code: 'DEVICE_HUB_REVOKE_FAILED' }, cause })
      return { issuer, state: 'failed' }
    }
  }

  private report({ registration, failure, cause }: FailureReport): void {
    const pending = Promise.resolve().then(async () => {
      if (this.providers.get(failure.issuer) === registration) await registration.provider.onLogoutFailed(failure, cause)
    }).catch((error: unknown) => { this.ctx.logger.warn('Device logout failure report failed', error) })
    this.reports.add(pending)
    void pending.then(() => { this.reports.delete(pending) })
  }
}
