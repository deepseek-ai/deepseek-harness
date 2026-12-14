/** Token's durable browser credential bindings and committed revocations. */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { credentialKey, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import type { DeviceId } from '@deepseek-ai/dsh-device-hub/types'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { z } from 'zod'

const fingerprintSchema = z.hash('sha256', { enc: 'base64url' })
const binding = z.object({ deviceId: z.uuid(), expiresAt: z.int().positive() })
const journal = z.object({
  version: z.literal(1),
  maxLifetimeMs: z.int().nonnegative(),
  credentials: z.record(fingerprintSchema, binding.extend({
    directory: z.string(), revoked: z.boolean(),
  })),
})

type Journal = z.infer<typeof journal>
/** Last known device ID and lifetime for a signed Token credential. */
export type CredentialBinding = { readonly deviceId: DeviceId; readonly expiresAt: number }

/** Browser credential decisions cached for synchronous request admission. */
export interface LoginStore {
  available(): boolean
  get(fingerprint: string): Journal['credentials'][string] | undefined
  entries(): Iterable<[string, Journal['credentials'][string]]>
  ensureLifetime(milliseconds: number): Promise<void>
  bind(fingerprint: string, binding: CredentialBinding): Promise<void>
  revokeDevice(
    deviceId: DeviceId, observed: ReadonlyMap<string, CredentialBinding>,
  ): Promise<readonly string[]>
  reopen(): Promise<void>
  close(): Promise<void>
}

/**
 * Open the browser signer's credential decisions and synchronize revocations with other Token instances.
 * @param ctx - owner of the signing credential store.
 * @param realm - non-secret digest identifying the signing key.
 * @param directory - local listener's management scope.
 * @param onRestricted - close transports restricted by another writer.
 * @returns synchronous admission data and serialized durable writes.
 * @throws HarnessError when the persisted journal is malformed or its version is unsupported.
 */
export async function openLoginStore(
  ctx: Context, realm: string, directory: () => string, onRestricted: (fingerprint: string) => Promise<void>,
): Promise<LoginStore> {
  const key = credentialKey('host-authentication-token', 'device-credentials-' + createHash('sha256').update(realm).digest('hex'))
  let rows = decode(undefined)
  let trusted = true
  let closed = false
  let recovery: Promise<void> | undefined
  let tail = Promise.resolve()
  function decode(record: CredentialRecord | undefined): Journal {
    if (!record) return { version: 1, maxLifetimeMs: 0, credentials: {} }
    const parsed = record.kind === 'grant' && journal.safeParse(record.payload)
    if (!parsed || !parsed.success) throw new HarnessError(
      `Token device credential record ${key} has an unsupported format. Restore a compatible record before reloading Token.`,
      'TOKEN_LOGIN_INVALID_RECORD',
    )
    return parsed.data
  }
  function run<T>(action: () => Promise<T>): Promise<T> {
    const result = tail.then(action)
    tail = result.then(() => {}, () => {})
    return result
  }
  function available(): boolean {
    if (closed) return false
    if (!trusted) void reopen().catch(() => {})
    return trusted
  }
  function confirmed(): Journal {
    if (!available()) throw new HarnessError('Browser logout decisions are unavailable.', 'TOKEN_LOGIN_UNAVAILABLE')
    return rows
  }
  function invalidate(error: unknown): void {
    if (trusted) ctx.logger.warn('Token could not refresh browser logout decisions', error)
    trusted = false
  }
  function accept(latest: Journal, local: readonly string[] = []): void {
    if (closed) return
    const before = rows
    rows = latest
    trusted = true
    for (const [fingerprint, row] of Object.entries(latest.credentials)) {
      if (row.revoked && !before.credentials[fingerprint]?.revoked && !local.includes(fingerprint)) {
        void onRestricted(fingerprint).catch((error: unknown) => { ctx.logger.warn('Token could not close a revoked browser transport', error) })
      }
    }
  }
  async function refresh(): Promise<void> {
    try {
      accept(decode(await ctx.credentials.modifyRecord(key, () => Promise.resolve(undefined))))
    } catch (error) { invalidate(error); throw error }
  }
  function reopen(): Promise<void> {
    if (closed) return Promise.reject(new HarnessError('Browser logout store is closed.', 'TOKEN_LOGIN_UNAVAILABLE'))
    return recovery ??= run(refresh).finally(() => { recovery = undefined })
  }
  const release = ctx.on('credentials/record-updated', (changed) => {
    if (changed !== key) return
    void run(async () => {
      try { accept(decode(await ctx.credentials.readRecord(key))) } catch (error) { invalidate(error) }
    })
  })
  async function close(): Promise<void> {
    closed = true
    release()
    await tail
  }
  try { await reopen() }
  catch (cause) {
    if (cause instanceof HarnessError && cause.code === 'TOKEN_LOGIN_INVALID_RECORD') {
      await close()
      throw cause
    }
  }
  function write(
    mutate: (latest: Journal) => readonly string[], verify: (latest: Journal, restricted: readonly string[]) => boolean,
  ): Promise<readonly string[]> {
    return run(async () => {
      confirmed()
      let restricted: readonly string[] | undefined
      try {
        const saved = await ctx.credentials.modifyRecord(key, (current) => {
          const latest = decode(current)
          const now = Date.now()
          for (const [fingerprint, row] of Object.entries(latest.credentials)) {
            if (row.expiresAt <= now) Reflect.deleteProperty(latest.credentials, fingerprint)
          }
          restricted = mutate(latest)
          return Promise.resolve({ kind: 'grant', payload: latest })
        })
        const latest = decode(saved)
        if (!saved || !restricted || !verify(latest, restricted)) throw new HarnessError('Token credential write was not confirmed.', 'TOKEN_LOGIN_WRITE_FAILED')
        accept(latest, restricted)
        return restricted
      } catch (error) {
        // The provider can throw after committing. Refresh before admitting a previously accepted credential.
        await refresh().catch(() => {})
        throw error
      }
    })
  }
  return {
    available,
    get: fingerprint => confirmed().credentials[fingerprint],
    *entries() {
      for (const [fingerprint, row] of Object.entries(confirmed().credentials)) {
        if (row.directory === directory()) yield [fingerprint, row]
      }
    },
    async ensureLifetime(milliseconds) {
      if (confirmed().maxLifetimeMs >= milliseconds) return
      await write((latest) => {
        latest.maxLifetimeMs = Math.max(latest.maxLifetimeMs, milliseconds)
        return []
      }, latest => latest.maxLifetimeMs >= milliseconds)
    },
    async bind(fingerprint, binding) {
      const scope = directory()
      await write((latest) => {
        const prior = latest.credentials[fingerprint]
        if (!prior?.revoked) {
          const expiresAt = Math.max(binding.expiresAt, prior?.expiresAt ?? 0)
          latest.credentials[fingerprint] = { ...binding, expiresAt, directory: scope, revoked: false }
        }
        return []
      }, (latest) => {
        const row = latest.credentials[fingerprint]
        return !!row && (row.revoked || row.deviceId === binding.deviceId && row.expiresAt >= binding.expiresAt)
      })
    },
    revokeDevice(deviceId, observed) {
      const scope = directory()
      return write((latest) => {
        for (const [fingerprint, binding] of observed) {
          if (binding.deviceId !== deviceId || latest.credentials[fingerprint]?.revoked) continue
          latest.credentials[fingerprint] = { ...binding, directory: scope, revoked: false }
        }
        const restricted: string[] = []
        for (const [fingerprint, row] of Object.entries(latest.credentials)) {
          if (row.directory !== scope || row.deviceId !== deviceId) continue
          if (!row.revoked) {
            row.revoked = true
            row.expiresAt = Math.max(row.expiresAt, Date.now() + latest.maxLifetimeMs)
          }
          // Previously revoked credentials can still have a Peer awaiting shutdown.
          restricted.push(fingerprint)
        }
        return restricted
      }, (latest, restricted) => restricted.every(fingerprint => latest.credentials[fingerprint]?.revoked))
    },
    reopen,
    close,
  }
}
