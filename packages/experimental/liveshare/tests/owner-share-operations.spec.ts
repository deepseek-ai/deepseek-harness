/**
 * Owner share operations against their dependency seams.
 *
 * The host integration specs drive the same operations through the assembled plugin; this suite
 * pins the operation order and refusal paths that only a failing dependency reaches.
 */

import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { OwnerShare } from '../src/host/owner-types.ts'
import type { RelayAuthorityRead } from '../src/host/relay-authority.ts'
import type { ShareAccessStateFrame } from '@deepseek-ai/dsh-experimental-liveshare-protocol'
import type { OwnerShareOperations } from '../src/host/share-operations.ts'
import { allocateShareId, createOwnerShareOperations } from '../src/host/owner-share-operations.ts'

const RELAY = 'https://relay.example.test/liveshare'

/** A Relay read that adopted the state it answered with. */
const AUTHORITY_READ: { readonly ok: true; readonly accessState: ShareAccessStateFrame } = { ok: true, accessState: {
  type: 'share-access-state', version: 1, accessMode: 'open', allowedSubjectIds: [], sessionMode: 'view',
} }

function storedShare(overrides: Partial<OwnerShare> = {}): OwnerShare {
  return {
    shareId: 'share-1',
    sessionIds: ['session-1'],
    sessionTitle: 'Session',
    accessMode: 'open',
    link: `${RELAY}/?shareId=share-1`,
    relay: RELAY,
    gatewayToken: 'gateway-token',
    allowedSubjectIds: [],
    revision: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    allowsFork: false,
    sessionMode: 'view',
    online: true,
    ...overrides,
  }
}

interface Harness {
  readonly operations: OwnerShareOperations
  readonly ownerShares: Map<string, OwnerShare>
  readonly pendingRemovals: Map<string, { relay: string; shareId: string; gatewayToken: string }>
  readonly tunnel: {
    credentialForRelay: ReturnType<typeof vi.fn>
    ownerIdentityStatus: ReturnType<typeof vi.fn>
    waitForShare: Mock<() => Promise<{ ok: boolean; error?: string }>>
    send: ReturnType<typeof vi.fn>
    shareSpec: ReturnType<typeof vi.fn>
    clearShareExpiry: ReturnType<typeof vi.fn>
    scheduleShareExpiry: ReturnType<typeof vi.fn>
    reconcileShareTitles: ReturnType<typeof vi.fn>
    flushPendingRemovals: ReturnType<typeof vi.fn>
    deleteRelayRow: ReturnType<typeof vi.fn>
    armPendingRemovalRetry: ReturnType<typeof vi.fn>
    factsFor: ReturnType<typeof vi.fn>
    probeRelayCredentialSupport: ReturnType<typeof vi.fn>
    probeRelayConnectivity: ReturnType<typeof vi.fn>
    probeRelayPublish: ReturnType<typeof vi.fn>
  }
  readonly relay: { readRelayAuthority: Mock<() => Promise<RelayAuthorityRead>>; drivableModeOf: ReturnType<typeof vi.fn> }
  readonly viewerRead: {
    closeShare: ReturnType<typeof vi.fn>
    cancelPendingCalls: ReturnType<typeof vi.fn>
  }
  readonly forks: { revokeShare: ReturnType<typeof vi.fn> }
  readonly offeredEndpoints: ReturnType<typeof vi.fn>
  readonly offeredCapabilities: ReturnType<typeof vi.fn>
  readonly workspaces: ReturnType<typeof vi.fn>
  readonly persistOwnerState: ReturnType<typeof vi.fn>
  readonly applySourceAccess: ReturnType<typeof vi.fn>
  readonly accessChanged: ReturnType<typeof vi.fn>
  readonly cancelShareTurn: ReturnType<typeof vi.fn>
  readonly cancelSessionTurn: ReturnType<typeof vi.fn>
  readonly cancelChildTurns: ReturnType<typeof vi.fn>
  readonly reconcileSourceAccess: ReturnType<typeof vi.fn>
  readonly selectRelayAddress: ReturnType<typeof vi.fn>
  readonly bumpRelayRevision: ReturnType<typeof vi.fn>
  readonly sourceConfined: ReturnType<typeof vi.fn>
  readonly storedCredential: ReturnType<typeof vi.fn>
  readonly effectiveRelay: ReturnType<typeof vi.fn>
  readonly holdOwnerState: (held: boolean) => void
}

function harness(options: { readonly allowedSubjectIds?: readonly string[] } = {}): Harness {
  const ownerShares = new Map<string, OwnerShare>()
  const pendingRemovals = new Map<string, { relay: string; shareId: string; gatewayToken: string }>()
  let effective: string | undefined = RELAY
  const tunnel = {
    credentialForRelay: vi.fn(() => 'relay-credential'),
    ownerIdentityStatus: vi.fn((relay: string) => ({ state: 'missing', relay })),
    waitForShare: vi.fn(async () => ({ ok: true })),
    send: vi.fn(),
    shareSpec: vi.fn((share: unknown) => share),
    clearShareExpiry: vi.fn(),
    scheduleShareExpiry: vi.fn(),
    reconcileShareTitles: vi.fn(async () => {}),
    flushPendingRemovals: vi.fn(async () => {}),
    deleteRelayRow: vi.fn(async () => true),
    armPendingRemovalRetry: vi.fn(),
    factsFor: vi.fn(() => ({})),
    probeRelayCredentialSupport: vi.fn(async () => {}),
    probeRelayConnectivity: vi.fn(async () => ({ ok: true, httpReachable: true, blocking: false })),
    probeRelayPublish: vi.fn(async () => ({ ok: true, blocking: false })),
  }
  const relay = {
    readRelayAuthority: vi.fn(async (): Promise<RelayAuthorityRead> => AUTHORITY_READ),
    drivableModeOf: vi.fn(() => 'view'),
  }
  const viewerRead = { closeShare: vi.fn(), cancelPendingCalls: vi.fn() }
  const forks = { revokeShare: vi.fn(async () => {}) }
  const offeredEndpoints = vi.fn(() => [])
  const offeredCapabilities = vi.fn(() => [])
  const workspaces = vi.fn(() => [
    { id: 'workspace-1', sessionIds: ['session-1', 'session-2'] },
  ])
  const persistOwnerState = vi.fn(async () => {})
  const applySourceAccess = vi.fn(async () => {})
  const accessChanged = vi.fn()
  const cancelShareTurn = vi.fn()
  const cancelSessionTurn = vi.fn()
  const cancelChildTurns = vi.fn()
  const reconcileSourceAccess = vi.fn()
  const selectRelayAddress = vi.fn((override: string | undefined) => { effective = override })
  const bumpRelayRevision = vi.fn()
  const sourceConfined = vi.fn(() => true)
  const storedCredential = vi.fn(() => undefined)
  const effectiveRelay = vi.fn(() => effective)
  let ownerStateHeld = false
  const operations = createOwnerShareOperations({
    ownerShares,
    pendingRemovals,
    ownerStateHeld: () => ownerStateHeld,
    allowedSubjectIds: [...(options.allowedSubjectIds ?? [])],
    forks,
    viewerRead,
    offeredEndpoints,
    offeredCapabilities,
    workspaces,
    relay,
    tunnel,
    effectiveRelay,
    relayState: () => effective === undefined ? {} : { override: effective, effective },
    selectRelayAddress,
    bumpRelayRevision,
    storedCredential,
    persistOwnerState,
    applySourceAccess,
    sourceConfined,
    accessChanged,
    cancelShareTurn,
    cancelSessionTurn,
    cancelChildTurns,
    reconcileSourceAccess,
  } as never)
  return {
    operations, ownerShares, pendingRemovals, tunnel, relay, viewerRead, forks, offeredEndpoints, offeredCapabilities, workspaces,
    persistOwnerState, applySourceAccess, accessChanged, cancelShareTurn, cancelSessionTurn, cancelChildTurns, reconcileSourceAccess,
    selectRelayAddress, bumpRelayRevision, sourceConfined, storedCredential, effectiveRelay,
    holdOwnerState: (held: boolean) => { ownerStateHeld = held },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('reconnecting an existing share', () => {
  const request = { shareId: 'share-1' }

  it('keeps the original registration and waits for the worker, sharing one attempt across callers', async () => {
    const h = harness()
    const original = storedShare({ online: false, sessionMode: 'write', reconnectStopped: true })
    h.ownerShares.set(original.shareId, original)
    h.effectiveRelay.mockReturnValue('https://other.example.test')
    const credential = { relay: RELAY, credential: 'current-credential' }
    h.storedCredential.mockReturnValue(credential)
    const latest = { ...original, accessMode: 'selected' as const, allowedSubjectIds: ['alice'], allowsFork: true }
    const settled = Promise.withResolvers<{ ok: boolean }>()
    const waiting = Promise.withResolvers<undefined>()
    h.relay.readRelayAuthority.mockImplementation(async () => {
      h.ownerShares.set(original.shareId, latest)
      return AUTHORITY_READ
    })
    h.tunnel.waitForShare.mockImplementation(() => { waiting.resolve(undefined); return settled.promise })
    const result = Promise.all([h.operations.reconnect(request), h.operations.reconnect(request)])
    await waiting.promise
    expect(h.relay.readRelayAuthority).toHaveBeenCalledTimes(1)
    expect(h.tunnel.shareSpec).toHaveBeenCalledWith({ ...latest, sessionMode: 'view' }, credential)
    expect(h.tunnel.send).toHaveBeenCalledExactlyOnceWith({ type: 'add-share', share: { ...latest, sessionMode: 'view' } })
    settled.resolve({ ok: true })
    await expect(result).resolves.toEqual([undefined, undefined])
    expect(h.persistOwnerState).not.toHaveBeenCalled()
  })

  it('registers the Relay\'s narrowed ACL instead of merging the deployment defaults back in', async () => {
    const h = harness({ allowedSubjectIds: ['revoked'] })
    const original = storedShare({ online: false, allowedSubjectIds: ['revoked', 'remaining'] })
    h.ownerShares.set(original.shareId, original)
    // Stand in for the host's own spec builder, which merges the deployment defaults into every share.
    h.tunnel.shareSpec.mockImplementation((share: { allowedSubjectIds: readonly string[] }) =>
      ({ ...share, allowedSubjectIds: [...new Set(['revoked', ...share.allowedSubjectIds])] }))
    h.relay.readRelayAuthority.mockImplementationOnce(async () => {
      h.ownerShares.set(original.shareId, { ...original, allowedSubjectIds: ['remaining'] })
      return AUTHORITY_READ
    })
    await expect(h.operations.reconnect(request)).resolves.toBeUndefined()
    const registered = h.tunnel.send.mock.calls[0]?.[0] as { readonly share: { readonly allowedSubjectIds: readonly string[] } }
    expect(registered.share.allowedSubjectIds).toEqual(['remaining'])
  })

  it('reports a share the Relay no longer serves instead of a retryable failure', async () => {
    const h = harness()
    h.ownerShares.set(request.shareId, storedShare({ online: false }))
    h.relay.readRelayAuthority.mockResolvedValueOnce({ ok: false, failure: 'missing' })
    await expect(h.operations.reconnect(request)).rejects.toMatchObject({ code: 'liveshareShares/share-not-found' })
    expect(h.tunnel.send).not.toHaveBeenCalled()
  })

  it('does nothing for an online share, but still enforces ownership and expiry', async () => {
    const h = harness()
    h.ownerShares.set(request.shareId, storedShare())
    await expect(h.operations.reconnect(request)).resolves.toBeUndefined()
    h.holdOwnerState(true)
    await expect(h.operations.reconnect(request)).rejects.toMatchObject({ code: 'liveshareShares/owner-state-held' })
    h.holdOwnerState(false)
    h.ownerShares.set(request.shareId, storedShare({ expiresAt: '2000-01-01T00:00:00Z' }))
    await expect(h.operations.reconnect(request)).rejects.toMatchObject({ code: 'liveshareShares/share-expired' })
    h.ownerShares.clear()
    await expect(h.operations.reconnect(request)).rejects.toMatchObject({ code: 'liveshareShares/share-not-found' })
    expect(h.relay.readRelayAuthority).not.toHaveBeenCalled()
    expect(h.tunnel.send).not.toHaveBeenCalled()
  })

  it('does not register if the Relay cannot confirm its row or the refreshed grant expired', async () => {
    const h = harness()
    const share = storedShare({ online: false })
    h.ownerShares.set(request.shareId, share)
    h.relay.readRelayAuthority.mockResolvedValueOnce({ ok: false, failure: 'unavailable' })
    await expect(h.operations.reconnect(request)).rejects.toMatchObject({ code: 'liveshareShares/relay-unavailable' })
    h.relay.readRelayAuthority.mockImplementationOnce(async () => {
      h.ownerShares.set(request.shareId, { ...share, expiresAt: '2000-01-01T00:00:00Z' })
      return AUTHORITY_READ
    })
    await expect(h.operations.reconnect(request)).rejects.toMatchObject({ code: 'liveshareShares/share-expired' })
    expect(h.tunnel.send).not.toHaveBeenCalled()
  })

  it('does not replace a connection that recovered during the authority read', async () => {
    const h = harness()
    const share = storedShare({ online: false })
    h.ownerShares.set(request.shareId, share)
    h.relay.readRelayAuthority.mockImplementationOnce(async () => { share.online = true; return { ok: false, failure: 'superseded' } })
    await expect(h.operations.reconnect(request)).resolves.toBeUndefined()
    expect(h.tunnel.send).not.toHaveBeenCalled()
  })

  it('cannot start or complete a registration for a share being stopped', async () => {
    const h = harness()
    h.ownerShares.set(request.shareId, storedShare({ online: false }))
    const read = Promise.withResolvers<RelayAuthorityRead>()
    h.relay.readRelayAuthority.mockReturnValue(read.promise)
    const pending = h.operations.reconnect(request)
    const revoke = Promise.withResolvers<undefined>()
    h.forks.revokeShare.mockReturnValue(revoke.promise)
    const stop = h.operations.stop(request)
    await expect(h.operations.reconnect(request)).rejects.toMatchObject({ code: 'liveshareShares/share-not-found' })
    read.resolve(AUTHORITY_READ)
    await expect(pending).rejects.toMatchObject({ code: 'liveshareShares/share-not-found' })
    revoke.resolve(undefined)
    await stop
    expect(h.tunnel.send).toHaveBeenCalledExactlyOnceWith({ type: 'remove-share', ...request })
  })

  it('refuses an unavailable tier and a late success after the share was removed', async () => {
    const h = harness()
    h.ownerShares.set(request.shareId, storedShare({ online: false }))
    h.relay.drivableModeOf.mockReturnValueOnce(undefined)
    await expect(h.operations.reconnect(request)).rejects.toMatchObject({ code: 'liveshareShares/relay-unavailable' })
    expect(h.tunnel.send).not.toHaveBeenCalled()
    h.tunnel.waitForShare.mockImplementationOnce(async () => {
      h.ownerShares.delete(request.shareId)
      return AUTHORITY_READ
    })
    await expect(h.operations.reconnect(request)).rejects.toMatchObject({ code: 'liveshareShares/share-not-found' })
    expect(h.ownerShares.has(request.shareId)).toBe(false)
  })

  it('reports a failed handshake and allows an independent later attempt on the same link', async () => {
    const h = harness()
    const original = storedShare({ online: false, reconnectStopped: true })
    h.ownerShares.set(request.shareId, original)
    expect((await h.operations.list()).shares[0]?.reconnectStopped).toBe(true)
    h.tunnel.waitForShare.mockResolvedValueOnce({ ok: false, error: 'gateway-timeout' })
    await expect(h.operations.reconnect(request)).rejects.toMatchObject({ code: 'liveshareShares/relay-unavailable', message: 'gateway-timeout' })
    h.tunnel.waitForShare.mockResolvedValueOnce({ ok: false })
    await expect(h.operations.reconnect(request)).rejects.toMatchObject({ message: 'relay-unavailable' })
    await expect(h.operations.reconnect(request)).resolves.toBeUndefined()
    expect(h.tunnel.send).toHaveBeenCalledTimes(3)
    expect(h.ownerShares.get(request.shareId)).toBe(original)
  })
})

describe('creating a share', () => {
  it('registers, stores, persists, and exposes one share', async () => {
    const h = harness()
    h.ownerShares.set('kept', storedShare({ shareId: 'kept' }))
    const now = Date.now()
    const created = await h.operations.create({
      sessionId: 'session-1', sessionTitle: 'My Session', accessMode: 'selected', ttlMinutes: 10,
      allowedSubjectIds: ['alice'], sessionMode: 'write', allowsFork: true,
    })

    expect(created).toMatchObject({ sessionIds: ['session-1'], sessionMode: 'write' })
    expect(created.link).toMatch(/^https:\/\/relay\.example\.test\/liveshare\/\?shareId=/u)
    const stored = h.ownerShares.get(created.shareId)
    expect(stored).toMatchObject({
      sessionIds: ['session-1'], sessionTitle: 'My Session', accessMode: 'selected', relay: RELAY,
      allowedSubjectIds: ['alice'], sessionMode: 'write', allowsFork: true, online: true, revision: 1,
    })
    expect(Date.parse(stored?.expiresAt ?? '')).toBeGreaterThanOrEqual(now + 10 * 60_000)
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- typed test doubles and mock calls.
    expect(h.tunnel.send).toHaveBeenCalledWith({ type: 'add-share', share: expect.objectContaining({ shareId: created.shareId }) })
    expect(h.tunnel.waitForShare).toHaveBeenCalledWith(created.shareId, 15_000)
    expect(h.persistOwnerState).toHaveBeenCalledTimes(1)
    expect(h.tunnel.scheduleShareExpiry).toHaveBeenCalledWith(stored)
    expect(h.applySourceAccess).toHaveBeenCalledWith(stored, 'session-1', undefined, 'publish')
    expect(h.ownerShares.has('kept')).toBe(true)
  })

  it('adds source Sessions to one share', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare())
    await expect(h.operations.addSessions({ shareId: 'share-1', sessionIds: ['session-2', 'session-2'] }))
      .resolves.toEqual({ shareId: 'share-1', sessionIds: ['session-1', 'session-2'] })
    expect(h.ownerShares.get('share-1')).toMatchObject({
      sessionIds: ['session-1', 'session-2'],
      revision: 2,
    })
    expect(h.persistOwnerState).toHaveBeenCalledTimes(1)
    expect(h.applySourceAccess).toHaveBeenCalledWith(
      expect.objectContaining({ sessionIds: ['session-1', 'session-2'] }), 'session-2', undefined, 'publish')
    expect(h.accessChanged).toHaveBeenCalled()
  })

  it('builds the Share id from the requested prefix and a random suffix', async () => {
    const h = harness()
    const created = await h.operations.create({ sessionId: 'session-1', shareIdPrefix: 'team-a_' })

    expect(created.shareId).toMatch(/^team-a_[A-Za-z0-9_-]{12}$/u)
    expect(created.link).toBe(`${RELAY}/?shareId=${encodeURIComponent(created.shareId)}`)
  })

  it('validates the prefix characters and length', async () => {
    const h = harness()
    for (const shareIdPrefix of ['', 'x'.repeat(33), 'has space', 'dots.no']) {
      await expect(h.operations.create({ sessionId: 'session-1', shareIdPrefix }))
        .rejects.toMatchObject({ code: 'liveshareShares/invalid-share-id-prefix' })
    }
    expect(h.tunnel.send).not.toHaveBeenCalled()

    const longest = 'x'.repeat(32)
    const created = await h.operations.create({ sessionId: 'session-1', shareIdPrefix: longest })
    expect(created.shareId.startsWith(longest)).toBe(true)
    expect(created.shareId.slice(longest.length)).toMatch(/^[A-Za-z0-9_-]{12}$/u)
  })

  it('regenerates a used id and gives up after the attempt bound', () => {
    const taken = vi.fn().mockReturnValueOnce(true).mockReturnValue(false)
    expect(allocateShareId('prefix-', taken)).toMatch(/^prefix-[A-Za-z0-9_-]{12}$/u)
    expect(taken).toHaveBeenCalledTimes(2)

    let failure: unknown
    try {
      allocateShareId('prefix-', () => true)
    } catch (error: unknown) {
      failure = error
    }
    expect(failure).toMatchObject({
      code: 'liveshareShares/share-id-conflict',
      details: { prefix: 'prefix-' },
    })
    let unprefixed: unknown
    try {
      allocateShareId('', () => true)
    } catch (error: unknown) {
      unprefixed = error
    }
    expect(unprefixed).toMatchObject({
      code: 'liveshareShares/share-id-conflict',
      details: { prefix: '' },
    })
  })

  it('refuses a Session from another workspace', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare())
    h.workspaces.mockReturnValue([
      { id: 'workspace-1', sessionIds: ['session-1'] },
      { id: 'workspace-2', sessionIds: ['session-3'] },
    ])
    await expect(h.operations.addSessions({ shareId: 'share-1', sessionIds: ['session-3'] }))
      .rejects.toMatchObject({ code: 'liveshareShares/session-workspace-mismatch' })
    expect(h.ownerShares.get('share-1')).toMatchObject({ sessionIds: ['session-1'] })
    expect(h.persistOwnerState).not.toHaveBeenCalled()
    expect(h.applySourceAccess).not.toHaveBeenCalled()
  })

  it('refuses a share whose primary source belongs to no workspace', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare())
    h.workspaces.mockReturnValue([{ id: 'workspace-1', sessionIds: ['session-2'] }])
    await expect(h.operations.addSessions({ shareId: 'share-1', sessionIds: ['session-2'] }))
      .rejects.toMatchObject({ code: 'liveshareShares/session-workspace-unknown' })
    expect(h.persistOwnerState).not.toHaveBeenCalled()
  })

  it('refuses a share that lists no source Session', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare({ sessionIds: [] }))
    h.workspaces.mockReturnValue([{ id: 'workspace-1', sessionIds: ['session-2'] }])
    await expect(h.operations.addSessions({ shareId: 'share-1', sessionIds: ['session-2'] }))
      .rejects.toMatchObject({ code: 'liveshareShares/session-workspace-unknown' })
    expect(h.persistOwnerState).not.toHaveBeenCalled()
  })

  it('refuses a Session that belongs to no workspace', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare())
    h.workspaces.mockReturnValue([{ id: 'workspace-1', sessionIds: ['session-1'] }])
    await expect(h.operations.addSessions({ shareId: 'share-1', sessionIds: ['session-9'] }))
      .rejects.toMatchObject({ code: 'liveshareShares/session-workspace-unknown' })
    expect(h.persistOwnerState).not.toHaveBeenCalled()
  })

  it('refuses to add when the host cannot resolve workspaces', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare())
    h.workspaces.mockReturnValue(undefined)
    await expect(h.operations.addSessions({ shareId: 'share-1', sessionIds: ['session-2'] }))
      .rejects.toMatchObject({ code: 'liveshareShares/workspace-unavailable' })
    expect(h.persistOwnerState).not.toHaveBeenCalled()
  })

  it('refuses to add while the stored sources already span workspaces', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare({ sessionIds: ['session-1', 'session-2'] }))
    h.workspaces.mockReturnValue([
      { id: 'workspace-1', sessionIds: ['session-1', 'session-3'] },
      { id: 'workspace-2', sessionIds: ['session-2'] },
    ])
    await expect(h.operations.addSessions({ shareId: 'share-1', sessionIds: ['session-3'] }))
      .rejects.toMatchObject({ code: 'liveshareShares/session-workspace-mismatch' })
    expect(h.persistOwnerState).not.toHaveBeenCalled()
  })

  it('is idempotent when every named Session is already served', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare())
    await expect(h.operations.addSessions({ shareId: 'share-1', sessionIds: ['session-1'] }))
      .resolves.toEqual({ shareId: 'share-1', sessionIds: ['session-1'] })
    expect(h.persistOwnerState).not.toHaveBeenCalled()
    expect(h.applySourceAccess).not.toHaveBeenCalled()
  })

  it('refuses an unknown share or an empty source list', async () => {
    const h = harness()
    await expect(h.operations.addSessions({ shareId: 'missing', sessionIds: ['session-2'] }))
      .rejects.toMatchObject({ code: 'liveshareShares/share-not-found' })
    h.ownerShares.set('share-1', storedShare())
    await expect(h.operations.addSessions({ shareId: '', sessionIds: ['session-2'] }))
      .rejects.toMatchObject({ code: 'liveshareShares/missing-share-id' })
    await expect(h.operations.addSessions({ shareId: 'share-1', sessionIds: [] }))
      .rejects.toMatchObject({ code: 'liveshareShares/missing-session-ids' })
    await expect(h.operations.addSessions({ shareId: 'share-1', sessionIds: [''] }))
      .rejects.toMatchObject({ code: 'liveshareShares/missing-session-ids' })
    expect(h.persistOwnerState).not.toHaveBeenCalled()
  })

  it('restores the record when an addition cannot be written', async () => {
    const h = harness()
    const share = storedShare()
    h.ownerShares.set(share.shareId, share)
    h.persistOwnerState.mockRejectedValue(new Error('disk full'))
    await expect(h.operations.addSessions({ shareId: share.shareId, sessionIds: ['session-2'] }))
      .rejects.toMatchObject({ code: 'liveshareShares/owner-state-unavailable', message: 'the owner state file could not be written: Error: disk full' })
    expect(h.ownerShares.get(share.shareId)).toBe(share)
    expect(h.applySourceAccess).not.toHaveBeenCalled()
  })

  it('falls back to the session id and open/view defaults', async () => {
    const h = harness()
    const created = await h.operations.create({ sessionId: 'session-2', sessionTitle: '' })
    const stored = h.ownerShares.get(created.shareId)
    expect(stored).toMatchObject({ sessionTitle: 'session-2', accessMode: 'open', sessionMode: 'view', allowsFork: false })
    expect(stored).not.toHaveProperty('expiresAt')
    expect(stored?.access?.broadenedByDeploymentSubjects).toBe(false)
  })

  it('refuses a share with no Session id', async () => {
    const h = harness()
    await expect(h.operations.create({ sessionId: '' }))
      .rejects.toMatchObject({ code: 'liveshareShares/missing-session-id' })
    expect(h.tunnel.send).not.toHaveBeenCalled()
  })

  it('refuses a Relay that cannot bind owner identity', async () => {
    const h = harness()
    h.tunnel.credentialForRelay.mockReturnValue(undefined)
    h.tunnel.ownerIdentityStatus.mockReturnValue({ state: 'relay-unsupported', relay: RELAY })
    await expect(h.operations.create({ sessionId: 'session-1' }))
      .rejects.toMatchObject({ code: 'liveshareShares/relay-upgrade-required' })
  })

  it('asks for owner login before it asks the Relay to register', async () => {
    const h = harness()
    h.tunnel.credentialForRelay.mockReturnValue(undefined)
    h.tunnel.ownerIdentityStatus.mockReturnValue({ state: 'missing', relay: RELAY })
    await expect(h.operations.create({ sessionId: 'session-1' }))
      .rejects.toMatchObject({ code: 'liveshareShares/owner-login-required' })
    expect(h.tunnel.send).not.toHaveBeenCalled()
  })

  it('refuses lifetimes outside the owner-controlled range', async () => {
    const h = harness()
    for (const ttlMinutes of [0, -1, 1.5, 7 * 24 * 60 + 1]) {
      await expect(h.operations.create({ sessionId: 'session-1', ttlMinutes }))
        .rejects.toMatchObject({ code: 'liveshareShares/invalid-ttl' })
    }
    expect(h.tunnel.send).not.toHaveBeenCalled()
  })

  it('removes the worker registration when the Relay never settles it', async () => {
    const h = harness()
    h.tunnel.waitForShare.mockResolvedValue({ ok: false, error: 'relay down' })
    await expect(h.operations.create({ sessionId: 'session-1' }))
      .rejects.toMatchObject({ code: 'liveshareShares/relay-unavailable', details: { relay: RELAY, reason: 'relay down' } })
    expect(h.tunnel.send).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'remove-share' }))
    expect(h.ownerShares.size).toBe(0)
  })

  it('reports an unexplained settlement failure without a reason field', async () => {
    const h = harness()
    h.tunnel.waitForShare.mockResolvedValue({ ok: false })
    await expect(h.operations.create({ sessionId: 'session-1' }))
      .rejects.toMatchObject({ code: 'liveshareShares/relay-unavailable', details: { relay: RELAY } })
  })

  it('rolls the registration back when the owner state cannot be written', async () => {
    const h = harness()
    h.persistOwnerState.mockRejectedValue(new Error('disk full'))
    await expect(h.operations.create({ sessionId: 'session-1' }))
      .rejects.toMatchObject({ code: 'liveshareShares/owner-state-unavailable' })
    expect(h.ownerShares.size).toBe(0)
    expect(h.tunnel.clearShareExpiry).toHaveBeenCalled()
    expect(h.tunnel.send).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'remove-share' }))
    expect(h.applySourceAccess).not.toHaveBeenCalled()
  })
})

describe('changing the primary Session', () => {
  it('moves one source first, persists only that change, and re-registers the same share', async () => {
    const h = harness()
    const original = storedShare({
      sessionIds: ['session-1', 'session-2', 'session-3'],
      accessMode: 'selected',
      allowedSubjectIds: ['alice'],
      allowsFork: true,
      sessionMode: 'write',
      expiresAt: '2030-01-01T00:00:00.000Z',
      viewerPlugins: [{ plugin: 'files', mode: 'selected', endpoints: ['files/read'] }],
      viewerPluginAccess: 'custom',
    })
    h.ownerShares.set(original.shareId, original)

    await expect(h.operations.setPrimarySession({ shareId: original.shareId, sessionId: 'session-2' }))
      .resolves.toEqual({ shareId: original.shareId, sessionIds: ['session-2', 'session-1', 'session-3'] })

    const next = h.ownerShares.get(original.shareId)
    expect(next).toMatchObject({
      sessionIds: ['session-2', 'session-1', 'session-3'],
      revision: 2,
      link: original.link,
      relay: original.relay,
      gatewayToken: original.gatewayToken,
      accessMode: original.accessMode,
      allowedSubjectIds: original.allowedSubjectIds,
      allowsFork: true,
      sessionMode: 'write',
      expiresAt: original.expiresAt,
      viewerPlugins: original.viewerPlugins,
      viewerPluginAccess: 'custom',
    })
    expect(h.persistOwnerState).toHaveBeenCalledTimes(1)
    expect(h.accessChanged).toHaveBeenCalledTimes(1)
    expect(h.tunnel.shareSpec).toHaveBeenCalledWith(next, undefined)
    expect(h.tunnel.send).toHaveBeenCalledOnce()
    expect(h.tunnel.send).toHaveBeenCalledWith({ type: 'add-share', share: next })
    expect(h.tunnel.deleteRelayRow).not.toHaveBeenCalled()
  })

  it('is idempotent for the current primary and refuses unusable requests', async () => {
    const h = harness()
    const share = storedShare({ sessionIds: ['session-1', 'session-2'] })
    h.ownerShares.set(share.shareId, share)

    await expect(h.operations.setPrimarySession({ shareId: share.shareId, sessionId: 'session-1' }))
      .resolves.toEqual({ shareId: share.shareId, sessionIds: share.sessionIds })
    expect(h.persistOwnerState).not.toHaveBeenCalled()
    expect(h.tunnel.send).not.toHaveBeenCalled()

    await expect(h.operations.setPrimarySession({ shareId: '', sessionId: 'session-1' }))
      .rejects.toMatchObject({ code: 'liveshareShares/missing-share-id' })
    await expect(h.operations.setPrimarySession({ shareId: share.shareId, sessionId: '' }))
      .rejects.toMatchObject({ code: 'liveshareShares/missing-session-id' })
    await expect(h.operations.setPrimarySession({ shareId: 'missing', sessionId: 'session-1' }))
      .rejects.toMatchObject({ code: 'liveshareShares/share-not-found' })
    await expect(h.operations.setPrimarySession({ shareId: share.shareId, sessionId: 'session-9' }))
      .rejects.toMatchObject({
        code: 'liveshareShares/session-not-in-share',
        details: { shareId: share.shareId, sessionId: 'session-9' },
      })
    expect(h.ownerShares.get(share.shareId)).toBe(share)
    expect(h.persistOwnerState).not.toHaveBeenCalled()
    expect(h.tunnel.send).not.toHaveBeenCalled()
  })

  it('restores the previous primary and skips registration when the state cannot be written', async () => {
    const h = harness()
    const share = storedShare({ sessionIds: ['session-1', 'session-2'] })
    h.ownerShares.set(share.shareId, share)
    h.persistOwnerState.mockRejectedValue(new Error('disk full'))

    await expect(h.operations.setPrimarySession({ shareId: share.shareId, sessionId: 'session-2' }))
      .rejects.toMatchObject({ code: 'liveshareShares/owner-state-unavailable' })
    expect(h.ownerShares.get(share.shareId)).toBe(share)
    expect(h.accessChanged).not.toHaveBeenCalled()
    expect(h.tunnel.send).not.toHaveBeenCalled()
  })

  it('re-registers the stored ACL instead of deployment defaults', async () => {
    const h = harness({ allowedSubjectIds: ['deployment'] })
    const share = storedShare({ sessionIds: ['session-1', 'session-2'], allowedSubjectIds: ['alice'] })
    h.ownerShares.set(share.shareId, share)
    h.tunnel.shareSpec.mockReturnValueOnce({
      shareId: share.shareId,
      allowedSubjectIds: ['deployment', 'alice'],
    })

    await h.operations.setPrimarySession({ shareId: share.shareId, sessionId: 'session-2' })
    expect(h.tunnel.send).toHaveBeenCalledWith({
      type: 'add-share',
      share: { shareId: share.shareId, allowedSubjectIds: ['alice'] },
    })
  })
})

describe('removing source Sessions', () => {
  it('removes a later source, preserves share settings, and revokes its local access', async () => {
    const h = harness()
    const original = storedShare({
      sessionIds: ['session-1', 'session-2', 'session-3'],
      accessMode: 'selected',
      allowedSubjectIds: ['alice'],
      allowsFork: true,
      sessionMode: 'write',
      expiresAt: '2030-01-01T00:00:00.000Z',
    })
    h.ownerShares.set(original.shareId, original)

    await expect(h.operations.removeSessions({
      shareId: original.shareId,
      sessionIds: ['session-2', 'session-9', 'session-2'],
    })).resolves.toEqual({ shareId: original.shareId, sessionIds: ['session-1', 'session-3'] })

    expect(h.ownerShares.get(original.shareId)).toMatchObject({
      sessionIds: ['session-1', 'session-3'],
      revision: 2,
      link: original.link,
      gatewayToken: original.gatewayToken,
      accessMode: original.accessMode,
      allowedSubjectIds: original.allowedSubjectIds,
      allowsFork: true,
      sessionMode: 'write',
      expiresAt: original.expiresAt,
    })
    expect(h.persistOwnerState).toHaveBeenCalledTimes(1)
    expect(h.viewerRead.closeShare).toHaveBeenCalledWith(original.shareId)
    expect(h.viewerRead.closeShare).toHaveBeenCalledTimes(1)
    expect(h.cancelSessionTurn).toHaveBeenCalledWith('session-2')
    expect(h.cancelSessionTurn).toHaveBeenCalledTimes(1)
    expect(h.reconcileSourceAccess).toHaveBeenCalledWith('session-2')
    expect(h.reconcileSourceAccess).toHaveBeenCalledTimes(1)
    expect(h.tunnel.send).not.toHaveBeenCalled()
  })

  it('promotes the next source when the primary is removed and re-registers the same share', async () => {
    const h = harness()
    const original = storedShare({ sessionIds: ['session-1', 'session-2'] })
    h.ownerShares.set(original.shareId, original)

    await expect(h.operations.removeSessions({ shareId: original.shareId, sessionIds: ['session-1'] }))
      .resolves.toEqual({ shareId: original.shareId, sessionIds: ['session-2'] })
    const next = h.ownerShares.get(original.shareId)
    expect(next).toMatchObject({ sessionIds: ['session-2'], gatewayToken: original.gatewayToken, revision: 2 })
    expect(h.tunnel.shareSpec).toHaveBeenCalledWith(next, undefined)
    expect(h.tunnel.send).toHaveBeenCalledWith({ type: 'add-share', share: next })
    expect(h.tunnel.send).toHaveBeenCalledOnce()
    expect(h.viewerRead.closeShare).toHaveBeenCalledWith(original.shareId)
    expect(h.cancelSessionTurn).toHaveBeenCalledWith('session-1')
    expect(h.reconcileSourceAccess).toHaveBeenCalledWith('session-1')
  })

  it('ignores unserved ids and refuses requests that would leave no source', async () => {
    const h = harness()
    const share = storedShare({ sessionIds: ['session-1', 'session-2'] })
    h.ownerShares.set(share.shareId, share)

    await expect(h.operations.removeSessions({ shareId: share.shareId, sessionIds: ['session-9'] }))
      .resolves.toEqual({ shareId: share.shareId, sessionIds: share.sessionIds })
    expect(h.persistOwnerState).not.toHaveBeenCalled()
    expect(h.viewerRead.closeShare).not.toHaveBeenCalled()

    await expect(h.operations.removeSessions({ shareId: share.shareId, sessionIds: ['session-1', 'session-2'] }))
      .rejects.toMatchObject({ code: 'liveshareShares/last-share-session', details: { shareId: share.shareId } })
    await expect(h.operations.removeSessions({ shareId: '', sessionIds: ['session-1'] }))
      .rejects.toMatchObject({ code: 'liveshareShares/missing-share-id' })
    await expect(h.operations.removeSessions({ shareId: share.shareId, sessionIds: [] }))
      .rejects.toMatchObject({ code: 'liveshareShares/missing-session-ids' })
    await expect(h.operations.removeSessions({ shareId: share.shareId, sessionIds: [''] }))
      .rejects.toMatchObject({ code: 'liveshareShares/missing-session-ids' })
    await expect(h.operations.removeSessions({ shareId: 'missing', sessionIds: ['session-1'] }))
      .rejects.toMatchObject({ code: 'liveshareShares/share-not-found' })
    expect(h.ownerShares.get(share.shareId)).toBe(share)
    expect(h.persistOwnerState).not.toHaveBeenCalled()
    expect(h.tunnel.send).not.toHaveBeenCalled()
  })

  it('restores the record and skips revocation when the state cannot be written', async () => {
    const h = harness()
    const share = storedShare({ sessionIds: ['session-1', 'session-2'] })
    h.ownerShares.set(share.shareId, share)
    h.persistOwnerState.mockRejectedValue(new Error('disk full'))

    await expect(h.operations.removeSessions({ shareId: share.shareId, sessionIds: ['session-1'] }))
      .rejects.toMatchObject({ code: 'liveshareShares/owner-state-unavailable' })
    expect(h.ownerShares.get(share.shareId)).toBe(share)
    expect(h.accessChanged).not.toHaveBeenCalled()
    expect(h.viewerRead.closeShare).not.toHaveBeenCalled()
    expect(h.cancelSessionTurn).not.toHaveBeenCalled()
    expect(h.reconcileSourceAccess).not.toHaveBeenCalled()
    expect(h.tunnel.send).not.toHaveBeenCalled()
  })
})

describe('listing shares', () => {
  it('reconciles, flushes, reads each authority, and reports stored fields', async () => {
    const h = harness()
    const share = storedShare({
      access: {
        mode: 'approval', selected: [], deploymentAllowedSubjectIds: ['dep'], shareAllowedSubjectIds: ['dep'],
        broadenedByDeploymentSubjects: true, identityKeyAcl: true,
      },
      expiresAt: '2030-01-01T00:00:00Z',
      viewerPluginAccess: 'none',
      viewerPlugins: [{ plugin: 'files', mode: 'selected', endpoints: ['files/read'] }],
    })
    h.ownerShares.set(share.shareId, share)
    const listed = await h.operations.list()
    expect(h.tunnel.reconcileShareTitles).toHaveBeenCalledTimes(1)
    expect(h.tunnel.flushPendingRemovals).toHaveBeenCalledTimes(1)
    expect(h.relay.readRelayAuthority).toHaveBeenCalledWith(share)
    expect(listed.shares).toEqual([expect.objectContaining({
      shareId: 'share-1', expiresAt: '2030-01-01T00:00:00Z',
      viewerPluginAccess: 'none',
      viewerPlugins: [{ plugin: 'files', mode: 'selected', endpoints: ['files/read'] }],
      // oxlint-disable-next-line typescript/no-unsafe-assignment -- typed test doubles and mock calls.
      access: expect.objectContaining({ mode: 'selected' }),
    })])
    expect(h.persistOwnerState).not.toHaveBeenCalled()
  })

  it('omits optional fields a share does not carry', async () => {
    const h = harness()
    h.ownerShares.set('bare', storedShare({ shareId: 'bare' }))
    const listed = await h.operations.list()
    expect(listed.shares[0]).not.toHaveProperty('expiresAt')
    expect(listed.shares[0]).not.toHaveProperty('access')
    expect(listed.shares[0]?.viewerPlugins).toEqual([])
  })

  it('drops a share whose record disappeared while its authority was read', async () => {
    const h = harness()
    h.ownerShares.set('gone', storedShare({ shareId: 'gone' }))
    h.relay.readRelayAuthority.mockImplementation(async () => {
      h.ownerShares.delete('gone')
      return AUTHORITY_READ
    })
    await expect(h.operations.list()).resolves.toEqual({ shares: [] })
  })

  it('persists the records Relay authority changed and reports a failed write', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare())
    h.relay.readRelayAuthority.mockImplementation(async () => {
      h.ownerShares.set('share-1', storedShare({ sessionTitle: 'Renamed' }))
      return AUTHORITY_READ
    })
    await expect(h.operations.list()).resolves.toMatchObject({ shares: [{ sessionTitle: 'Renamed' }] })
    expect(h.persistOwnerState).toHaveBeenCalledTimes(1)

    h.persistOwnerState.mockRejectedValue(new Error('disk full'))
    await expect(h.operations.list()).rejects.toMatchObject({ code: 'liveshareShares/owner-state-unavailable' })
  })
})

describe('stopping a share', () => {
  it('revokes every local owner of the share before deleting its Relay row', async () => {
    const h = harness()
    const share = storedShare()
    h.ownerShares.set(share.shareId, share)
    await expect(h.operations.stop({ shareId: share.shareId })).resolves.toEqual({ ok: true })
    expect(h.tunnel.send).toHaveBeenCalledWith({ type: 'remove-share', shareId: share.shareId })
    expect(h.viewerRead.closeShare).toHaveBeenCalledWith(share.shareId)
    expect(h.cancelShareTurn).toHaveBeenCalledWith(share.shareId)
    expect(h.cancelChildTurns).toHaveBeenCalledWith(share.shareId)
    // A Session no share names any more loses its sandbox.
    expect(h.reconcileSourceAccess).toHaveBeenCalledWith(share.sessionIds[0])
    expect(h.forks.revokeShare).toHaveBeenCalledWith(share.shareId, expect.any(String))
    expect(h.ownerShares.has(share.shareId)).toBe(false)
    expect(h.accessChanged).toHaveBeenCalled()
    expect(h.tunnel.clearShareExpiry).toHaveBeenCalledWith(share.shareId)
    expect(h.tunnel.deleteRelayRow).toHaveBeenCalledWith(RELAY, share.shareId, 'gateway-token')
  })

  it('refuses an unknown share', async () => {
    const h = harness()
    await expect(h.operations.stop({ shareId: 'absent' }))
      .rejects.toMatchObject({ code: 'liveshareShares/share-not-found', details: { shareId: 'absent' } })
  })

  it('keeps a pending removal when the Relay row cannot be deleted', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare())
    h.tunnel.deleteRelayRow.mockResolvedValue(false)
    await expect(h.operations.stop({ shareId: 'share-1' })).resolves.toEqual({ ok: true, relay: 'unreachable' })
    expect(h.pendingRemovals.get('share-1')).toEqual({ relay: RELAY, shareId: 'share-1', gatewayToken: 'gateway-token' })
    expect(h.persistOwnerState).toHaveBeenCalledTimes(2)
    expect(h.tunnel.armPendingRemovalRetry).toHaveBeenCalledTimes(1)
  })

  it('reports a failed write before and after the Relay row decision', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare())
    h.persistOwnerState.mockRejectedValue(new Error('disk full'))
    await expect(h.operations.stop({ shareId: 'share-1' }))
      .rejects.toMatchObject({ code: 'liveshareShares/owner-state-unavailable' })
    expect(h.tunnel.deleteRelayRow).not.toHaveBeenCalled()

    h.ownerShares.set('share-2', storedShare({ shareId: 'share-2' }))
    h.persistOwnerState.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('disk full'))
    h.tunnel.deleteRelayRow.mockResolvedValue(false)
    await expect(h.operations.stop({ shareId: 'share-2' }))
      .rejects.toMatchObject({ code: 'liveshareShares/owner-state-unavailable' })
    expect(h.tunnel.armPendingRemovalRetry).not.toHaveBeenCalled()
  })
})

describe('updating share permissions', () => {
  it('re-registers a changed tier and re-installs the access layer', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare({ sessionMode: 'write' }))
    await expect(h.operations.updatePermissions({ shareId: 'share-1', sessionMode: 'view', allowsFork: true }))
      .resolves.toMatchObject({ shareId: 'share-1', sessionMode: 'view', allowsFork: true })
    expect(h.ownerShares.get('share-1')).toMatchObject({ sessionMode: 'view', allowsFork: true, revision: 2 })
    expect(h.viewerRead.cancelPendingCalls).toHaveBeenCalledWith('share-1')
    expect(h.persistOwnerState).toHaveBeenCalledTimes(1)
    // oxlint-disable-next-line typescript/no-unsafe-member-access, typescript/no-unsafe-return -- typed test doubles and mock calls.
    expect(h.tunnel.send.mock.calls.map(call => call[0].type)).toEqual(['remove-share', 'add-share'])
    expect(h.applySourceAccess).toHaveBeenCalledWith(expect.objectContaining({ sessionMode: 'view' }), 'session-1', undefined, 'mode')
  })

  it('keeps the stored value for a switch the request omits', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare({ sessionMode: 'write', allowsFork: true }))
    await expect(h.operations.updatePermissions({ shareId: 'share-1', allowsFork: false }))
      .resolves.toMatchObject({ shareId: 'share-1', sessionMode: 'write', allowsFork: false })
    expect(h.forks.revokeShare).toHaveBeenCalledWith('share-1', expect.any(String))
  })

  it('reinstalls a missing layer when the requested permissions are already stored', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare())
    h.sourceConfined.mockReturnValue(false)
    await expect(h.operations.updatePermissions({ shareId: 'share-1', sessionMode: 'view' }))
      .resolves.toEqual({ shareId: 'share-1', sessionMode: 'view', allowsFork: false })
    expect(h.applySourceAccess).toHaveBeenCalledWith(expect.objectContaining({ shareId: 'share-1' }), 'session-1', undefined, 'mode')
    expect(h.persistOwnerState).not.toHaveBeenCalled()
    expect(h.tunnel.send).not.toHaveBeenCalled()

    h.sourceConfined.mockReturnValue(true)
    await h.operations.updatePermissions({ shareId: 'share-1', sessionMode: 'view' })
    expect(h.applySourceAccess).toHaveBeenCalledTimes(1)
  })

  it('updates the lifetime without changing the stored link scope', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare())
    await expect(h.operations.updatePermissions({ shareId: 'share-1', ttlMinutes: 10 }))
      .resolves.toMatchObject({ shareId: 'share-1', sessionMode: 'view', allowsFork: false })
    const stored = h.ownerShares.get('share-1')
    expect(stored?.expiresAt).toBeDefined()
    expect(stored?.accessMode).toBe('open')
    expect(h.tunnel.scheduleShareExpiry).toHaveBeenCalled()
    // oxlint-disable-next-line typescript/no-unsafe-member-access, typescript/no-unsafe-return -- typed test doubles and mock calls.
    expect(h.tunnel.send.mock.calls.map(call => call[0].type)).toEqual(['remove-share', 'add-share'])
  })

  it('returns the current deadline when the request repeats stored state', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare({ expiresAt: '2026-10-30T00:00:00.000Z' }))
    h.sourceConfined.mockReturnValue(true)
    await expect(h.operations.updatePermissions({ shareId: 'share-1', sessionMode: 'view' }))
      .resolves.toMatchObject({ expiresAt: '2026-10-30T00:00:00.000Z' })
  })

  it('clears the stored lifetime', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare({ expiresAt: '2026-10-30T00:00:00.000Z' }))
    await expect(h.operations.updatePermissions({ shareId: 'share-1', ttlMinutes: null }))
      .resolves.toMatchObject({ shareId: 'share-1', sessionMode: 'view', allowsFork: false })
    expect(h.ownerShares.get('share-1')?.expiresAt).toBeUndefined()
  })

  it('refuses an invalid lifetime', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare())
    for (const ttlMinutes of [0, -1, 1.5, 7 * 24 * 60 + 1]) {
      await expect(h.operations.updatePermissions({ shareId: 'share-1', ttlMinutes }))
        .rejects.toMatchObject({ code: 'liveshareShares/invalid-ttl' })
    }
  })

  it('refuses malformed, incomplete, and unknown updates', async () => {
    const h = harness()
    await expect(h.operations.updatePermissions({ shareId: '' }))
      .rejects.toMatchObject({ code: 'liveshareShares/missing-share-id' })
    await expect(h.operations.updatePermissions({ shareId: 'share-1' }))
      .rejects.toMatchObject({ code: 'liveshareShares/missing-permission' })
    await expect(h.operations.updatePermissions({ shareId: 'absent', sessionMode: 'view' }))
      .rejects.toMatchObject({ code: 'liveshareShares/share-not-found' })
  })

  it('restores the previous record when the write fails', async () => {
    const h = harness()
    const share = storedShare()
    h.ownerShares.set(share.shareId, share)
    h.persistOwnerState.mockRejectedValue(new Error('disk full'))
    await expect(h.operations.updatePermissions({ shareId: share.shareId, sessionMode: 'write' }))
      .rejects.toMatchObject({ code: 'liveshareShares/owner-state-unavailable' })
    expect(h.ownerShares.get(share.shareId)).toBe(share)
    expect(h.tunnel.send).not.toHaveBeenCalled()
  })
})

describe('setting viewer plugin policies', () => {
  const offers = [{ plugin: 'files', endpoints: ['files/list', 'files/read'] }]

  it('stores the policies the catalog offers and reports them', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare())
    h.offeredEndpoints.mockReturnValue(offers)
    await expect(h.operations.setCapabilities({
      shareId: 'share-1', viewerPlugins: [{ plugin: 'files', mode: 'selected', endpoints: ['files/read'] }],
    })).resolves.toEqual({
      shareId: 'share-1',
      viewerPluginAccess: 'custom',
      viewerPlugins: [{ plugin: 'files', mode: 'selected', endpoints: ['files/read'] }],
    })
    expect(h.ownerShares.get('share-1')).toMatchObject({
      revision: 2,
      viewerPlugins: [{ plugin: 'files', mode: 'selected', endpoints: ['files/read'] }],
    })
    expect(h.accessChanged).toHaveBeenCalled()
    // The selection is checked against the offer every reader decision reads, not against the dialog's
    // catalog, whose titles may come from the disk.
    expect(h.offeredCapabilities).not.toHaveBeenCalled()
  })

  it('clears an omitted selection from the record', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare({ viewerPlugins: [{ plugin: 'files', mode: 'all' }] }))
    h.offeredEndpoints.mockReturnValue(offers)
    await expect(h.operations.setCapabilities({ shareId: 'share-1', viewerPlugins: [] }))
      .resolves.toEqual({ shareId: 'share-1', viewerPluginAccess: 'none', viewerPlugins: [] })
    expect(h.ownerShares.get('share-1')).not.toHaveProperty('viewerPlugins')
  })

  it('accepts the three modes and refuses malformed, unknown, and unoffered entries', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare())
    h.offeredEndpoints.mockReturnValue(offers)
    await expect(h.operations.setCapabilities({
      shareId: 'share-1',
      viewerPlugins: [{ plugin: 'files', mode: 'all' }, { plugin: 'files', mode: 'none' }],
    })).resolves.toMatchObject({ viewerPlugins: [{ plugin: 'files', mode: 'all' }] })
    await expect(h.operations.setCapabilities({ shareId: '', viewerPlugins: [] }))
      .rejects.toMatchObject({ code: 'liveshareShares/missing-share-id' })
    await expect(h.operations.setCapabilities({ shareId: 'absent', viewerPlugins: [] }))
      .rejects.toMatchObject({ code: 'liveshareShares/share-not-found' })
    await expect(h.operations.setCapabilities({ shareId: 'share-1', viewerPlugins: 'files' as never }))
      .rejects.toMatchObject({ code: 'liveshareShares/invalid-capabilities' })
    await expect(h.operations.setCapabilities({
      shareId: 'share-1', viewerPluginAccess: 'sometimes' as never,
    })).rejects.toMatchObject({ code: 'liveshareShares/invalid-capabilities' })
    await expect(h.operations.setCapabilities({
      shareId: 'share-1', viewerPlugins: [{ plugin: 'ghost', mode: 'all' }],
    })).rejects.toMatchObject({ code: 'liveshareShares/unknown-plugin', details: { plugin: 'ghost' } })
    await expect(h.operations.setCapabilities({
      shareId: 'share-1', viewerPlugins: [{ plugin: 'files', mode: 'selected', endpoints: ['files/absent'] }],
    })).rejects.toMatchObject({
      code: 'liveshareShares/endpoint-not-offered', details: { plugin: 'files', endpoint: 'files/absent' },
    })
  })

  it('sets global access without a per-plugin selection', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare({ viewerPlugins: [{ plugin: 'files', mode: 'all' }] }))
    h.offeredEndpoints.mockReturnValue(offers)
    await expect(h.operations.setCapabilities({ shareId: 'share-1', viewerPluginAccess: 'all' }))
      .resolves.toEqual({ shareId: 'share-1', viewerPluginAccess: 'all', viewerPlugins: [] })
    expect(h.ownerShares.get('share-1')).not.toHaveProperty('viewerPlugins')
    await expect(h.operations.setCapabilities({ shareId: 'share-1', viewerPluginAccess: 'custom' }))
      .resolves.toEqual({ shareId: 'share-1', viewerPluginAccess: 'custom', viewerPlugins: [] })
  })

  it('derives custom or none from an older record without a global switch', async () => {
    const withPlugins = harness()
    withPlugins.ownerShares.set('share-1', storedShare({ viewerPlugins: [{ plugin: 'files', mode: 'all' }] }))
    withPlugins.offeredEndpoints.mockReturnValue(offers)
    await expect(withPlugins.operations.setCapabilities({ shareId: 'share-1' }))
      .resolves.toMatchObject({ viewerPluginAccess: 'custom' })
    const withoutPlugins = harness()
    withoutPlugins.ownerShares.set('share-1', storedShare())
    await expect(withoutPlugins.operations.setCapabilities({ shareId: 'share-1' }))
      .resolves.toMatchObject({ viewerPluginAccess: 'none' })
  })

  it('restores the previous selection when the write fails', async () => {
    const h = harness()
    const share = storedShare()
    h.ownerShares.set(share.shareId, share)
    h.offeredEndpoints.mockReturnValue(offers)
    h.persistOwnerState.mockRejectedValue(new Error('disk full'))
    await expect(h.operations.setCapabilities({
      shareId: share.shareId, viewerPlugins: [{ plugin: 'files', mode: 'all' }],
    })).rejects.toMatchObject({ code: 'liveshareShares/owner-state-unavailable' })
    expect(h.ownerShares.get(share.shareId)).toBe(share)
    expect(h.accessChanged).not.toHaveBeenCalled()
  })
})

describe('Relay selection and identity', () => {
  it('selects a normalized override, bumps the revision, and persists', async () => {
    const h = harness()
    await h.operations.setRelay({ relayUrl: '  https://other.example.test/base/  ' })
    expect(h.selectRelayAddress).toHaveBeenCalledWith('https://other.example.test/base')
    expect(h.bumpRelayRevision).toHaveBeenCalledTimes(1)
    expect(h.persistOwnerState).toHaveBeenCalledTimes(1)
  })

  it('clears the saved address for null or blank input', async () => {
    const h = harness()
    await h.operations.setRelay({ relayUrl: null })
    expect(h.selectRelayAddress).toHaveBeenLastCalledWith(undefined)
    // Clearing returns the host to no address, which is a change from the one it had.
    expect(h.bumpRelayRevision).toHaveBeenCalledTimes(1)
    await h.operations.setRelay({ relayUrl: '   ' })
    expect(h.selectRelayAddress).toHaveBeenLastCalledWith(undefined)
    // Nothing was in force any more, so clearing again changes nothing.
    expect(h.bumpRelayRevision).toHaveBeenCalledTimes(1)
  })

  it('refuses to publish, ask about an identity, or probe before an address is saved', async () => {
    const h = harness()
    await h.operations.setRelay({ relayUrl: null })

    await expect(h.operations.create({ sessionId: 'session-1' }))
      .rejects.toMatchObject({ code: 'liveshareShares/relay-url-required' })
    await expect(h.operations.identity({}))
      .rejects.toMatchObject({ code: 'liveshareShares/relay-url-required' })
    await expect(h.operations.testRelay()).resolves.toEqual({
      ok: false, httpReachable: false, blocking: true, error: 'no Liveshare server address is saved',
    })
    await expect(h.operations.testPublish({ sessionId: 'session-1' })).resolves.toEqual({
      ok: false, blocking: true, error: 'no Liveshare server address is saved',
    })
    expect(h.tunnel.send).not.toHaveBeenCalled()
    expect(h.tunnel.probeRelayConnectivity).not.toHaveBeenCalled()
    expect(h.tunnel.probeRelayPublish).not.toHaveBeenCalled()
  })

  it('refuses an unusable address and reports a failed write', async () => {
    const h = harness()
    await expect(h.operations.setRelay({ relayUrl: 'not a url' }))
      .rejects.toMatchObject({ code: 'liveshareShares/invalid-relay-url' })
    h.persistOwnerState.mockRejectedValue(new Error('disk full'))
    await expect(h.operations.setRelay({ relayUrl: null }))
      .rejects.toMatchObject({ code: 'liveshareShares/owner-state-unavailable' })
  })

  it('probes an unprobed address before reporting identity', async () => {
    const h = harness()
    h.tunnel.ownerIdentityStatus.mockReturnValue({ state: 'verified', relay: RELAY, subjectId: 'owner' })
    await expect(h.operations.identity({})).resolves.toEqual({ state: 'verified', relay: RELAY, subjectId: 'owner' })
    expect(h.tunnel.probeRelayCredentialSupport).toHaveBeenCalledWith(RELAY)

    h.tunnel.factsFor.mockReturnValue({ supportsCredentials: true })
    await h.operations.identity({ relay: RELAY })
    expect(h.tunnel.probeRelayCredentialSupport).toHaveBeenCalledTimes(1)
  })

  it('re-probes a stale credential so the Relay can extend its horizon', async () => {
    const h = harness()
    h.tunnel.factsFor.mockReturnValue({ supportsCredentials: true })
    h.storedCredential.mockReturnValue({
      relay: RELAY, credential: 'stale-credential', expiresAt: '2020-01-01T00:00:00.000Z',
    })
    h.tunnel.ownerIdentityStatus.mockReturnValue({ state: 'expired', relay: RELAY })
    await h.operations.identity({ relay: RELAY })
    expect(h.tunnel.probeRelayCredentialSupport).toHaveBeenCalledWith(RELAY)
  })

  it('refuses an unusable identity address', async () => {
    const h = harness()
    await expect(h.operations.identity({ relay: 'not a url' }))
      .rejects.toMatchObject({ code: 'liveshareShares/invalid-relay', details: { relay: 'not a url' } })
  })

  it('reports the live offer list and Relay state', () => {
    const h = harness()
    h.offeredCapabilities.mockReturnValue([{ plugin: 'files', readable: ['files/read'], writable: [] }])
    expect(h.operations.capabilities()).toEqual({ capabilities: [{ plugin: 'files', readable: ['files/read'], writable: [] }] })
    expect(h.operations.relay()).toEqual({ override: RELAY, effective: RELAY })
  })
})

describe('reading the Relay audit trail', () => {
  const share = storedShare()

  function respond(body: string, init: ResponseInit = {}): void {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, init)))
  }

  it('forwards the Relay answer with the share identity and token', async () => {
    const h = harness()
    h.ownerShares.set(share.shareId, share)
    respond(JSON.stringify({
      events: [
        { id: 'e1', action: 'open', createdAt: '2026-01-01T00:00:00Z', actor: 'alice', detail: { n: 1 } },
        { id: 'e2', action: 'close', createdAt: '2026-01-01T00:01:00Z' },
      ],
    }), { headers: { 'content-type': 'application/json' } })
    await expect(h.operations.audit({ shareId: share.shareId })).resolves.toEqual({
      events: [
        { id: 'e1', action: 'open', createdAt: '2026-01-01T00:00:00Z', actor: 'alice', detail: { n: 1 } },
        { id: 'e2', action: 'close', createdAt: '2026-01-01T00:01:00Z' },
      ],
    })
    const fetchMock = vi.mocked(fetch)
    const [url, init] = fetchMock.mock.calls[0] ?? []
    // oxlint-disable-next-line typescript/no-base-to-string -- typed test doubles and mock calls.
    expect(String(url)).toBe(`${RELAY}/__liveshare/audit?shareId=share-1`)
    expect(init?.headers).toEqual({ authorization: 'Bearer gateway-token' })
  })

  it('refuses an unknown share before reaching the Relay', async () => {
    const h = harness()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(h.operations.audit({ shareId: 'absent' }))
      .rejects.toMatchObject({ code: 'liveshareShares/share-not-found' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reports a Relay refusal with its status, content type, and body', async () => {
    const h = harness()
    h.ownerShares.set(share.shareId, share)
    respond('{"error":"forbidden"}', { status: 403, headers: { 'content-type': 'text/plain' } })
    await expect(h.operations.audit({ shareId: share.shareId })).rejects.toMatchObject({
      code: 'liveshareShares/audit-unavailable',
      details: { relay: RELAY, status: 403, contentType: 'text/plain', body: '{"error":"forbidden"}' },
    })
  })

  it('reports an unavailable audit for a successful answer it cannot parse', async () => {
    const h = harness()
    h.ownerShares.set(share.shareId, share)
    for (const body of [
      '', 'not json', '{}', '{"events":[{"id":"e1"}]}',
      // JSON.parse turns an overflowing number into Infinity, which is not a JSON value.
      '{"events":[{"id":"e1","action":"a","createdAt":"t","detail":{"n":1e999}}]}',
    ]) {
      respond(body)
      await expect(h.operations.audit({ shareId: share.shareId }))
        .rejects.toMatchObject({ code: 'liveshareShares/audit-unavailable', details: { status: 200 } })
    }
    respond('{"events":[{"id":"e1","action":"a","createdAt":"t","detail":{"ok":true}}]}')
    await expect(h.operations.audit({ shareId: share.shareId })).resolves.toEqual({
      events: [{ id: 'e1', action: 'a', createdAt: 't', detail: { ok: true } }],
    })
  })

  it('falls back to JSON as the media type when the Relay states none', async () => {
    const h = harness()
    h.ownerShares.set(share.shareId, share)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new TextEncoder().encode('not json'))))
    await expect(h.operations.audit({ shareId: share.shareId })).rejects.toMatchObject({
      code: 'liveshareShares/audit-unavailable',
      details: { status: 200, contentType: 'application/json; charset=utf-8', body: 'not json' },
    })
  })

  it('reports the Relay as unavailable when the read throws', async () => {
    const h = harness()
    h.ownerShares.set(share.shareId, share)
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    await expect(h.operations.audit({ shareId: share.shareId })).rejects.toMatchObject({
      code: 'liveshareShares/audit-unavailable',
      details: { status: 502, body: '{"error":"relay-unavailable"}' },
    })
  })
})

describe('Relay checks', () => {
  it('flushes owed deletions and probes the effective Relay anonymously', async () => {
    const h = harness()
    await h.operations.testRelay()
    expect(h.tunnel.flushPendingRemovals).toHaveBeenCalledTimes(1)
    expect(h.tunnel.probeRelayConnectivity).toHaveBeenCalledWith(RELAY)
  })

  it('reports the owner login it still owes before publishing a probe share', async () => {
    const h = harness()
    h.tunnel.credentialForRelay.mockReturnValue(undefined)
    await expect(h.operations.testPublish({ sessionId: 'session-1' })).resolves.toMatchObject({
      // oxlint-disable-next-line typescript/no-unsafe-assignment -- typed test doubles and mock calls.
      ok: false, blocking: true, error: expect.stringContaining('no verified owner credential'),
    })
    expect(h.tunnel.probeRelayPublish).not.toHaveBeenCalled()
  })

  it('refuses a publish check with no Session id', async () => {
    const h = harness()
    await expect(h.operations.testPublish({ sessionId: '' }))
      .rejects.toMatchObject({ code: 'liveshareShares/missing-session-id' })
  })

  it('asks the publish check with the real credential and identity row', async () => {
    const h = harness()
    h.storedCredential.mockReturnValue({ relay: RELAY, credential: 'owner-credential' })
    h.tunnel.probeRelayPublish.mockResolvedValue({ ok: true, blocking: false })
    await expect(h.operations.testPublish({ sessionId: 'session-1' })).resolves.toEqual({ ok: true, blocking: false })
    expect(h.tunnel.shareSpec).toHaveBeenCalledWith(expect.objectContaining({
      shareId: '', sessionIds: ['session-1'], sessionTitle: 'session-1', accessMode: 'open', relay: RELAY,
      allowedSubjectIds: [], allowsFork: false, sessionMode: 'view',
    }), { relay: RELAY, credential: 'owner-credential' })
    expect(h.tunnel.probeRelayPublish).toHaveBeenCalledWith(RELAY, expect.objectContaining({ shareId: '' }))
  })

  it('probes with the gateway token of the share that already serves the Session', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare({ gatewayToken: 'published-token' }))
    await h.operations.testPublish({ sessionId: 'session-1' })
    // The Relay compares the digest against the token of the share it holds for this Session, so a
    // fresh token would read as a mismatch and block a publish the Relay would still admit.
    expect(h.tunnel.shareSpec).toHaveBeenCalledWith(expect.objectContaining({ gatewayToken: 'published-token' }), undefined)
  })

  it('draws a fresh gateway token for a Session published at another address', async () => {
    const h = harness()
    const other = 'https://other.example.test/liveshare'
    h.ownerShares.set('share-1', storedShare({ gatewayToken: 'other-relay-token', relay: other }))
    // The address in force is the one the Relay is asked about, and a share at another one carries a
    // token that Relay never saw.
    await h.operations.testPublish({ sessionId: 'session-1' })
    const spec = h.tunnel.shareSpec.mock.calls[0]?.[0] as { readonly relay: string; readonly gatewayToken: string }
    expect(spec.relay).toBe(RELAY)
    expect(spec.gatewayToken).not.toBe('other-relay-token')
    expect(spec.gatewayToken).toMatch(/^[A-Za-z0-9_-]{43}$/u)
  })

  it('draws a fresh gateway token for a Session that only joins another share as a later source', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare({ sessionIds: ['session-2', 'session-1'], gatewayToken: 'relay-token-share-1' }))
    // The Relay looks a share up by its primary Session, so a share this Session merely joins is not
    // the row the check is compared against.
    await h.operations.testPublish({ sessionId: 'session-1' })
    const spec = h.tunnel.shareSpec.mock.calls[0]?.[0] as { readonly gatewayToken: string }
    expect(spec.gatewayToken).not.toBe('relay-token-share-1')
  })
})

describe('reading the owner identity without the state', () => {
  it('reports what this host holds without asking the Relay for support', async () => {
    const h = harness()
    h.holdOwnerState(true)
    // The credential it reports is the one a login commits here; the probe would ask the holder's
    // Relay on this host's behalf, and the owner-state-held case refuses the actions that read it.
    await expect(h.operations.identity({})).resolves.toMatchObject({ relay: RELAY })
    expect(h.tunnel.ownerIdentityStatus).toHaveBeenCalledWith(RELAY, {}, undefined)
    expect(h.tunnel.probeRelayCredentialSupport).not.toHaveBeenCalled()
    expect(h.persistOwnerState).not.toHaveBeenCalled()
  })
})

describe('a state another live host owns', () => {
  it('refuses every write and still lists what is shared', async () => {
    const h = harness()
    h.ownerShares.set('share-1', storedShare())
    h.holdOwnerState(true)

    for (const write of [
      () => h.operations.create({ sessionId: 'session-1' }),
      // The persisted record is the whole map, so an addition from a stale snapshot rolls back every
      // share the holder created, changed, or stopped since this host restored its own.
      () => h.operations.addSessions({ shareId: 'share-1', sessionIds: ['session-2'] }),
      () => h.operations.removeSessions({ shareId: 'share-1', sessionIds: ['session-1'] }),
      () => h.operations.setPrimarySession({ shareId: 'share-1', sessionId: 'session-1' }),
      () => h.operations.stop({ shareId: 'share-1' }),
      () => h.operations.updatePermissions({ shareId: 'share-1', sessionMode: 'write' }),
      // A request that repeats the stored state installs an access layer instead of returning.
      () => h.operations.updatePermissions({ shareId: 'share-1' }),
      () => h.operations.setCapabilities({ shareId: 'share-1', viewerPlugins: [], viewerPluginAccess: 'none' }),
      () => h.operations.setRelay({ relayUrl: null }),
      // Relay probes change state as well: testRelay persists owed removals from this host's stale
      // maps, testPublish asks the holder's Relay, and audit presents a management token.
      () => h.operations.testRelay(),
      () => h.operations.testPublish({ sessionId: 'session-1' }),
      () => h.operations.audit({ shareId: 'share-1' }),
    ]) {
      await expect(write()).rejects.toMatchObject({ code: 'liveshareShares/owner-state-held' })
    }
    // No write reached a Relay, a stored record, an installed layer, or the state file.
    expect(h.tunnel.send).not.toHaveBeenCalled()
    expect(h.ownerShares.get('share-1')).toBeDefined()
    expect(h.persistOwnerState).not.toHaveBeenCalled()
    expect(h.applySourceAccess).not.toHaveBeenCalled()
    expect(h.tunnel.probeRelayPublish).not.toHaveBeenCalled()

    const listed = await h.operations.list()
    expect(listed.shares.map(share => share.shareId)).toEqual(['share-1'])
    // Everything that acts on the holder's Relay registration, including the title reconciliation that
    // re-registers a renamed share, stays with the holder.
    expect(h.relay.readRelayAuthority).not.toHaveBeenCalled()
    expect(h.tunnel.reconcileShareTitles).not.toHaveBeenCalled()
    expect(h.tunnel.flushPendingRemovals).not.toHaveBeenCalled()
  })
})
