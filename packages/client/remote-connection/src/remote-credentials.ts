/** Remote's Cookie bindings and device logout decisions. */
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { credentialKey, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-device-hub'
import type { DeviceId, DeviceRevokeResult } from '@deepseek-ai/dsh-device-hub/types'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { z } from 'zod'
import { REMOTE_LOGIN_ISSUER } from './remote-auth.ts'

const fingerprint = z.hash('sha256', { enc: 'base64url' })
const credential = z.object({
  deviceId: z.uuid().transform(id => id as DeviceId), expiresAt: z.int().positive(),
  directory: z.string(), revoked: z.boolean(),
})
const journal = z.object({
  version: z.literal(1), cookies: z.record(fingerprint, credential),
})
type Journal = z.infer<typeof journal>
type Binding = z.infer<typeof credential>

/** Private issuer operations for signature-verified Remote Cookies and their Peers. */
export interface RemoteCredentials {
  /**
   * Admit a verified Cookie, requiring a confirmed lifetime for a renewed Cookie.
   * @param fingerprint - the verified login's fingerprint.
   * @param provisionalId - device ID from the signed Cookie.
   * @param expiresAt - signed expiry in Unix milliseconds.
   * @param requireRecord - require a stored binding covering the signed expiry.
   * @returns the admitted credential's last known device ID, or undefined when admission is denied.
   */
  admit(fingerprint: string, provisionalId: DeviceId, expiresAt: number, requireRecord?: boolean): DeviceId | undefined
  /** Extend the same device binding before issuing a renewed Cookie. */
  renew(
    fingerprint: string, provisionalId: DeviceId, previousExpiresAt: number, expiresAt: number, requireRecord?: boolean,
  ): Promise<boolean>
  identify(fingerprint: string, deviceId: DeviceId): void
  ownsDevice(deviceId: DeviceId): boolean
  revokeDevice(deviceId: DeviceId): Promise<DeviceRevokeResult>
  close(): Promise<void>
}

/**
 * Load Remote's own credential bindings before admitting browser requests.
 * @param ctx - Remote activation with a credential provider.
 * @param realm - non-secret identifier for the Remote signing key.
 * @param directory - listener that owns the device's credential bindings.
 * @param disconnect - close and await all Remote transports for a revoked fingerprint.
 * @param hasTransport - whether a Cookie still has a Peer or transport to close.
 * @returns operations for admission, renewal, and device-wide revocation.
 * @throws HarnessError when the persisted journal is malformed or its version is unsupported.
 */
export async function openRemoteCredentials(
  ctx: Context, realm: string, directory: () => string,
  disconnect: (fingerprint: string) => Promise<void>, hasTransport: (fingerprint: string) => boolean,
): Promise<RemoteCredentials> {
  const key = credentialKey(REMOTE_LOGIN_ISSUER, 'device-credentials-' + createHash('sha256').update(realm).digest('hex'))
  const local = new Map<string, Binding>()
  // Keep the recognized device ID until its write replaces the provisional record.
  const dirty = new Map<string, 'provisional' | 'identified'>()
  const saving = new WeakSet<Binding>()
  const revocations = new Map<Promise<DeviceRevokeResult>, DeviceId>()
  const disconnecting = new Set<Promise<void>>()
  let latest = decode(undefined)
  let tail = Promise.resolve()
  let refresh: Promise<void> | undefined
  let available = false
  let closed = false

  function decode(record: CredentialRecord | undefined): Journal {
    if (!record) return { version: 1, cookies: {} }
    const parsed = record.kind === 'grant' && journal.safeParse(record.payload)
    if (!parsed || !parsed.success) throw new HarnessError(
      `Remote device credential record ${key} has an unsupported format. Restore a compatible record before reloading Remote.`,
      'REMOTE_LOGIN_INVALID_RECORD',
    )
    return parsed.data
  }
  function enqueue<T>(run: () => Promise<T>): Promise<T> {
    const task = tail.then(run)
    tail = task.then(() => {}, () => {})
    return task
  }
  function effective(id: string, row: Binding): boolean {
    return row.expiresAt > Date.now() || hasTransport(id)
  }
  function canRevoke(id: string, row: Binding): boolean {
    return hasTransport(id) || !row.revoked && row.expiresAt > Date.now()
  }
  function closeConnection(id: string): Promise<void> {
    const task = disconnect(id).finally(() => { disconnecting.delete(task) })
    disconnecting.add(task)
    return task
  }
  function accept(state: Journal, locallyRevoked: readonly string[] = []): void {
    const prior = latest
    latest = state
    available = true
    for (const [id, current] of local) {
      const saved = state.cookies[id]
      const row = saved?.revoked ? saved : current
      if (row.revoked || !effective(id, row)) {
        // Another listener may prune an expired Cookie while this Peer is still closing.
        if (row.revoked && hasTransport(id)) local.set(id, row)
        else local.delete(id)
        dirty.delete(id)
      } else if (saved && (dirty.get(id) !== 'identified' || saved.deviceId === row.deviceId)) {
        local.set(id, saved)
        dirty.delete(id)
      } else bind(id, row, dirty.get(id) === 'identified')
    }
    for (const [id, row] of Object.entries(state.cookies)) {
      if (row.revoked && !prior.cookies[id]?.revoked && !locallyRevoked.includes(id) && hasTransport(id)) {
        void closeConnection(id).catch((cause: unknown) => { ctx.logger.warn('Remote could not close a revoked connection', cause) })
      }
    }
  }
  function failed(cause?: unknown): HarnessError {
    return new HarnessError('Remote could not confirm browser credential revocations.', 'REMOTE_LOGIN_UNAVAILABLE', { cause })
  }
  function recover(): Promise<void> {
    return refresh ??= enqueue(async () => {
      try { accept(decode(await ctx.credentials.modifyRecord(key, () => Promise.resolve(undefined)))) }
      catch (cause) {
        available = false
        ctx.logger.warn('Remote logout records are unavailable', cause)
        throw cause
      }
    }).finally(() => { refresh = undefined })
  }
  function requireAvailable(): void {
    if (closed) throw failed()
    if (!available) { void recover().catch(() => {}); throw failed() }
  }
  // modifyRecord serializes writers sharing this signer. Keep the local view ordered with its update notifications.
  function edit(change: (state: Journal) => void | false, locallyRevoked?: string[]): Promise<boolean> {
    return enqueue(async () => {
      try {
        let expected: Journal | false | undefined
        const saved = await ctx.credentials.modifyRecord(key, (record) => {
          const state = decode(record)
          for (const [id, row] of Object.entries(state.cookies)) {
            if (!effective(id, row)) Reflect.deleteProperty(state.cookies, id)
          }
          expected = change(state) === false ? false : state
          if (expected === false) return Promise.resolve(undefined)
          return Promise.resolve({ kind: 'grant', payload: state })
        })
        const state = decode(saved)
        if (expected !== false && !isDeepStrictEqual(state, expected)) throw failed()
        accept(state, locallyRevoked)
        return expected !== false
      } catch (cause) {
        available = false
        throw failed(cause)
      }
    })
  }
  function save(id: string, row: Binding): void {
    if (saving.has(row)) return
    saving.add(row)
    void edit((state) => {
      // A concurrent admission can discover this Cookie after another writer has identified or revoked it.
      const saved = state.cookies[id]
      if (!saved) state.cookies[id] = row
      else if (dirty.get(id) === 'identified' && !saved.revoked) {
        state.cookies[id] = { ...saved, deviceId: row.deviceId, expiresAt: Math.max(saved.expiresAt, row.expiresAt) }
      }
    }).catch((cause: unknown) => { ctx.logger.warn('Remote could not save a browser device binding', cause) })
      .finally(() => { saving.delete(row) })
  }
  function bind(id: string, row: Binding, identified: boolean): void {
    local.set(id, row)
    if (latest.cookies[id]?.deviceId === row.deviceId) { dirty.delete(id); return }
    dirty.set(id, identified ? 'identified' : 'provisional')
    save(id, row)
  }
  function bindings(state: Journal): Map<string, Binding> {
    const all = new Map(Object.entries(state.cookies))
    for (const [id, row] of local) {
      const saved = all.get(id)
      if (!saved || dirty.get(id) === 'identified' && !saved.revoked) all.set(id, row)
    }
    return all
  }
  function isRevoking(deviceId: DeviceId): boolean {
    for (const pending of revocations.values()) if (pending === deviceId) return true
    return false
  }
  async function revoke(deviceId: DeviceId): Promise<DeviceRevokeResult> {
    const scope = directory()
    const closing: string[] = []
    await edit((state) => {
      // Include bindings whose advisory writes are still in flight and expired Cookies with live transports.
      for (const [id, row] of bindings(state)) {
        if (row.directory !== scope || row.deviceId !== deviceId || !canRevoke(id, row)) continue
        state.cookies[id] = { ...row, expiresAt: Math.max(row.expiresAt, state.cookies[id]?.expiresAt ?? 0), revoked: true }
        closing.push(id)
      }
    }, closing)
    const outcomes = await Promise.allSettled(closing.map(closeConnection))
    const failed = outcomes.filter(outcome => outcome.status === 'rejected')
    for (const outcome of failed) ctx.logger.warn('Remote could not close a revoked connection', outcome.reason)
    return { state: failed.length ? 'partial' : 'revoked' }
  }
  const release = ctx.on('credentials/record-updated', (updated) => {
    if (key !== updated) return
    void enqueue(async () => {
      try { accept(decode(await ctx.credentials.readRecord(key))) }
      catch (cause) { available = false; ctx.logger.warn('Remote could not refresh browser credential revocations', cause) }
    })
  })
  async function close(): Promise<void> {
    closed = true
    release()
    await Promise.allSettled(revocations.keys())
    await tail
    if (dirty.size) {
      await recover().catch(() => {})
      await tail
    }
    await Promise.allSettled(disconnecting)
    if (dirty.size) throw failed()
  }
  try { await recover() }
  catch (cause) {
    if (cause instanceof HarnessError && cause.code === 'REMOTE_LOGIN_INVALID_RECORD') {
      await close()
      throw cause
    }
  }

  return {
    admit(id, provisionalId, expiresAt, requireRecord = false) {
      requireAvailable()
      const saved = latest.cookies[id]
      if (requireRecord && (!saved || saved.expiresAt < expiresAt)) return undefined
      const row = local.get(id) ?? saved ?? { deviceId: provisionalId, expiresAt, revoked: false, directory: directory() }
      if (row.revoked) return undefined
      if (isRevoking(row.deviceId)) throw failed()
      bind(id, row, row.deviceId !== provisionalId)
      return row.deviceId
    },
    async renew(id, provisionalId, previousExpiresAt, expiresAt, requireRecord = false) {
      requireAvailable()
      return edit((state) => {
        if (Date.now() >= previousExpiresAt) return false
        const saved = state.cookies[id]
        if (requireRecord && (!saved || saved.expiresAt < previousExpiresAt)) return false
        const cached = local.get(id) ?? latest.cookies[id]
        if (saved?.revoked || cached?.revoked) return false
        const row = (dirty.get(id) === 'identified' ? cached : saved) ?? cached
          ?? { deviceId: provisionalId, directory: directory(), revoked: false, expiresAt: previousExpiresAt }
        if (isRevoking(row.deviceId)) return false
        state.cookies[id] = {
          ...row,
          directory: saved?.directory ?? row.directory,
          expiresAt: Math.max(row.expiresAt, saved?.expiresAt ?? 0, previousExpiresAt, expiresAt),
        }
      })
    },
    identify(id, deviceId) {
      const row = local.get(id)
      if (!row || row.revoked || row.deviceId === deviceId) return
      bind(id, { ...row, deviceId }, true)
      ctx.get('deviceHub')?.notifyDeviceCredentialsChanged(REMOTE_LOGIN_ISSUER, deviceId)
    },
    ownsDevice(deviceId) {
      requireAvailable()
      for (const [id, row] of bindings(latest)) {
        if (row.directory === directory() && row.deviceId === deviceId && canRevoke(id, row)) return true
      }
      return false
    },
    async revokeDevice(deviceId) {
      requireAvailable()
      const operation = revoke(deviceId)
      revocations.set(operation, deviceId)
      try { return await operation } finally { revocations.delete(operation) }
    },
    close,
  }
}
