/**
 * The owner share-management operations behind the `liveshareShares` Remote.
 *
 * Each method owns one operation's business order; the Remote service exposes it without a second
 * implementation. Failures are thrown as `RemoteError` values with a `liveshareShares/` code, which
 * the Gateway carries to the Client unchanged.
 * @module @deepseek-ai/dsh-experimental-liveshare/src/host/share-operations-impl
 */

import { randomBytes } from 'node:crypto'
import { isExpired } from './fork-policy.ts'
import { base64Url } from './base64-url.ts'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { isJsonValue, type JsonValue } from '@deepseek-ai/dsh-util-values'
import type { ShareRpcActor } from '@deepseek-ai/dsh-experimental-liveshare-protocol'
import type { Workspace } from '@deepseek-ai/dsh-workspace/types'
import type {
  AddShareSessionsRequest,
  OwnerRelayState,
  OwnerShareView,
  RemoveShareSessionsRequest,
  SetSharePrimarySessionRequest,
  ShareAccess,
  ShareAudit,
  ShareAuditEntryView,
  ShareSessions,
} from '../share-api-types.ts'
import type { ForkRegistry } from './fork-registry.ts'
import type { StoredOwnerCredential } from './owner-credential-file.ts'
import type { PendingRelayRemoval } from './owner-persistence.ts'
import { storedAccessMode } from './owner-persistence.ts'
import { normalizeRelayUrl } from './relay-url.ts'
import type { RelayAuthority } from './relay-authority.ts'
import type { OwnerShare } from './owner-types.ts'
import type { SourceAccessApplier } from './source-access.ts'
import { primarySessionIdOf } from './source-sessions.ts'
import type { OwnerShareOperations } from './share-operations.ts'
import type { TunnelSupervision } from './tunnel-supervision.ts'
import { readViewerPluginPolicies } from './viewer-capability-selection.ts'
import type { ShareableEndpointOffer, ShareablePluginCatalog } from './viewer-capability-types.ts'
import type { ViewerReadService } from './viewer-read.ts'
import { isRecord } from './wire-json.ts'
import { relayFetch, type RelayFetch } from './relay-fetch.ts'

/** Longest share lifetime an owner may set from the dialog; longer links need a fresh decision. */
const MAX_SHARE_TTL_MINUTES = 7 * 24 * 60

/** Longest prefix an owner may put in front of a generated Share id. */
const MAX_SHARE_ID_PREFIX_LENGTH = 32

/** Characters an owner-chosen Share id prefix may contain. */
const SHARE_ID_PREFIX_PATTERN = /^[A-Za-z0-9_-]+$/

/** Generations tried when a generated Share id collides with one this host already uses. */
const SHARE_ID_ATTEMPTS = 16

/** Media type an answer carries when the Relay states none, and the unavailable answer's own. */
const DEFAULT_CONTENT_TYPE = 'application/json; charset=utf-8'

/** One forwarded Relay answer, detached from the Response so its fields are stated once. */
interface RelayRead {
  readonly ok: boolean
  readonly status: number
  readonly contentType: string
  readonly text: string
}

/**
 * Forward one audit read to the Relay that carries a share, preserving its status and media type.
 * @param share - Share whose audit is read.
 * @param relayPath - Relay path to read, relative to the share's Relay.
 * @returns The Relay's answer, or the unavailable answer when it cannot be reached.
 */
async function relayReadThroughShare(share: OwnerShare, relayPath: string, fetchRelay: RelayFetch): Promise<RelayRead> {
  const relayUrl = new URL(`${share.relay}/${relayPath}`)
  relayUrl.searchParams.set('shareId', share.shareId)
  try {
    const response = await fetchRelay(relayUrl, {
      headers: { authorization: `Bearer ${share.gatewayToken}` },
    })
    return {
      ok: response.ok,
      status: response.status,
      contentType: response.headers.get('content-type') ?? DEFAULT_CONTENT_TYPE,
      text: await response.text(),
    }
  } catch {
    return { ok: false, status: 502, contentType: DEFAULT_CONTENT_TYPE, text: JSON.stringify({ error: 'relay-unavailable' }) }
  }
}

/**
 * Parse one Relay audit answer into the owner-facing record.
 * @param body - Relay response body, as text.
 * @returns The audit record, or undefined when the body is not an audit answer.
 */
function readShareAudit(body: string): ShareAudit | undefined {
  if (body === '') return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return undefined
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.events)) return undefined
  const events: ShareAuditEntryView[] = []
  for (const entry of parsed.events) {
    if (!isRecord(entry)
      || typeof entry.id !== 'string'
      || typeof entry.action !== 'string'
      || typeof entry.createdAt !== 'string') return undefined
    const detail = entry.detail
    if (detail !== undefined && !isJsonValue(detail)) return undefined
    events.push({
      id: entry.id,
      action: entry.action,
      createdAt: entry.createdAt,
      ...(typeof entry.actor === 'string' ? { actor: entry.actor } : {}),
      ...(detail === undefined ? {} : { detail: detail as JsonValue }),
    })
  }
  return { events }
}

/**
 * Refuse source Sessions the Host cannot place in the share's one workspace.
 *
 * A share's readers run file tools against each source Session's granted workspace, so sources from
 * different workspaces would widen the reach beyond one root. The check runs before the record changes:
 * a refused addition leaves the stored share and its layers untouched.
 * @param share - Share the additions are about to join.
 * @param additions - Sessions not yet served by the share.
 * @param workspaces - Workspaces this host holds, or undefined when none are resolvable.
 */
function assertOneWorkspace(
  share: OwnerShare,
  additions: readonly string[],
  workspaces: readonly Pick<Workspace, 'id' | 'sessionIds'>[] | undefined,
): void {
  if (workspaces === undefined) {
    throw new RemoteError('liveshareShares/workspace-unavailable',
      'this host cannot resolve workspaces, so it cannot add source Sessions', {})
  }
  const workspaceOf = (sessionId: string): string | undefined =>
    workspaces.find(workspace => workspace.sessionIds.some(id => String(id) === sessionId))?.id
  const primary = share.sessionIds[0]
  const required = primary === undefined ? undefined : workspaceOf(primary)
  if (primary === undefined || required === undefined) {
    throw new RemoteError('liveshareShares/session-workspace-unknown',
      'the share has no workspace to place added Sessions in', { sessionId: primary ?? '' })
  }
  for (const sessionId of [...share.sessionIds, ...additions]) {
    const actual = workspaceOf(sessionId)
    if (actual === undefined) {
      throw new RemoteError('liveshareShares/session-workspace-unknown',
        `session ${sessionId} is not in a workspace`, { sessionId })
    }
    if (actual !== required) {
      throw new RemoteError('liveshareShares/session-workspace-mismatch',
        `session ${sessionId} is not in the share's workspace`, { sessionId, workspaceId: required })
    }
  }
}

/**
 * Build the failure for an owner state file that could not be written.
 * @param error - the write failure.
 * @returns the Remote failure naming the write error.
 */
function ownerStateUnavailable(error: unknown): RemoteError<'liveshareShares/owner-state-unavailable'> {
  return new RemoteError('liveshareShares/owner-state-unavailable',
    `the owner state file could not be written: ${String(error)}`, {})
}

/**
 * Build one Share id from an owner prefix and a fresh random suffix.
 * @param prefix - Validated prefix, or an empty string when the owner supplied none.
 * @param taken - Whether this host already uses one candidate id.
 * @returns An unused Share id.
 * @throws RemoteError `liveshareShares/share-id-conflict` when every attempt collided.
 */
export function allocateShareId(prefix: string, taken: (shareId: string) => boolean): string {
  for (let attempt = 0; attempt < SHARE_ID_ATTEMPTS; attempt += 1) {
    const shareId = `${prefix}${base64Url(randomBytes(9))}`
    if (!taken(shareId)) return shareId
  }
  throw new RemoteError('liveshareShares/share-id-conflict',
    `no unused Share id was generated for prefix ${prefix || '(none)'}`, { prefix })
}

/**
 * Validate the optional Share id prefix one owner request carries.
 * @param prefix - Requested prefix, or undefined for the unprefixed form.
 * @returns The prefix, or an empty string when none was requested.
 * @throws RemoteError `liveshareShares/invalid-share-id-prefix` when the value is not accepted.
 */
function readShareIdPrefix(prefix: string | undefined): string {
  if (prefix === undefined) return ''
  if (prefix.length === 0 || prefix.length > MAX_SHARE_ID_PREFIX_LENGTH || !SHARE_ID_PREFIX_PATTERN.test(prefix)) {
    throw new RemoteError('liveshareShares/invalid-share-id-prefix',
      `shareIdPrefix must be 1-${String(MAX_SHARE_ID_PREFIX_LENGTH)} characters from A-Za-z0-9_-`, {})
  }
  return prefix
}

/**
 * Project one stored share onto the owner list's wire record.
 *
 * The stored ACL keeps the retired `approval` spelling for old files; the wire maps it to
 * `selected`, which is the name every current surface uses.
 * @param share - Share as this host stores it.
 * @returns The owner-facing record.
 */
function ownerShareView(share: OwnerShare): OwnerShareView {
  return {
    shareId: share.shareId,
    sessionId: primarySessionIdOf(share),
    sessionIds: share.sessionIds,
    sessionTitle: share.sessionTitle,
    link: share.link,
    createdAt: share.createdAt,
    ...(share.expiresAt === undefined ? {} : { expiresAt: share.expiresAt }),
    allowsFork: share.allowsFork,
    sessionMode: share.sessionMode,
    viewerPlugins: share.viewerPlugins ?? [],
    ...(share.viewerPluginAccess === undefined ? {} : { viewerPluginAccess: share.viewerPluginAccess }),
    online: share.online,
    ...(share.reconnectStopped === true ? { reconnectStopped: true } : {}),
    ...(share.access === undefined ? {} : { access: { ...share.access, mode: storedAccessMode(share.access.mode) } }),
  }
}

/**
 * Whether one string is a usable Relay base URL.
 * @param value Candidate address.
 * @returns True when the address normalizes.
 */
function isRelayAddress(value: string): boolean {
  try {
    normalizeRelayUrl(value)
    return true
  } catch {
    return false
  }
}

/** Host state the operations read and change. */
export interface OwnerShareOperationDeps {
  /** Shares this host publishes. */
  readonly ownerShares: Map<string, OwnerShare>
  /** Relay transport owned by this share host; absent callers use the module transport. */
  readonly relayFetch?: RelayFetch
  /** Relay rows this host stopped but has not deleted. */
  readonly pendingRemovals: Map<string, PendingRelayRemoval>
  /**
   * Whether another running host owns the owner state directory.
   *
   * That host serves these shares; a write from here would change a record it is registering, and a
   * stop would withdraw a link it is keeping alive. Also true when the claim file no longer names this
   * host, which includes one a successor deleted: the shares this host still holds are a snapshot.
   */
  readonly ownerStateHeld: () => boolean
  /** Subjects this deployment admits to every share. */
  readonly allowedSubjectIds: readonly string[]
  /** Children this host created. */
  readonly forks: ForkRegistry
  /** The viewer reader, closed and re-checked by lifecycle changes. */
  readonly viewerRead: ViewerReadService
  /** The platform offer a plugin policy is accepted against: the same rows every reader decision reads. */
  readonly offeredEndpoints: () => readonly ShareableEndpointOffer[]
  /** The catalog the share dialog displays: the offer's rows with package names and localized titles. */
  readonly offeredCapabilities: () => readonly ShareablePluginCatalog[]
  /** Workspaces this host holds, or undefined when the composition mounts no Workspace registry. */
  readonly workspaces: () => readonly Pick<Workspace, 'id' | 'sessionIds'>[] | undefined
  /** Reads and adopted states of the Relay's authority over this host's shares. */
  readonly relay: RelayAuthority
  /** Worker registration, expiry timers, and persistence channels. */
  readonly tunnel: TunnelSupervision
  /** Current effective Relay address; absent while the owner has saved none. */
  readonly effectiveRelay: () => string | undefined
  /** Configured and effective Relay addresses, as the owner UI reads them. */
  readonly relayState: () => OwnerRelayState
  /** Set the owner's Relay override, which also sets the effective address. */
  readonly selectRelayAddress: (override: string | undefined) => void
  /** Bump the revision that fences owner operations begun under the previous address. */
  readonly bumpRelayRevision: () => void
  /** Credential this host holds now. */
  readonly storedCredential: () => StoredOwnerCredential | undefined
  /** Persist this host's owner state. */
  readonly persistOwnerState: () => Promise<void>
  /** Install the access layer one share's source Session needs. */
  readonly applySourceAccess: SourceAccessApplier
  /** Whether one share's source Session carries a usable confined layer. */
  readonly sourceConfined: (shareId: string, sessionId: string) => boolean
  /** Tell remote access that reader answers may have changed. */
  readonly accessChanged: () => void
  /** Stop the turn that admitted share-viewer input for one share's Session. */
  readonly cancelShareTurn: (shareId: string) => void
  /** Stop the turn that admitted share-viewer input for one source Session. */
  readonly cancelSessionTurn: (sessionId: string) => void
  /** Reconcile one Session's sandbox after a share stopped. */
  readonly reconcileSourceAccess: (sessionId: string) => void
  /** Stop child work whose grant is narrowed or removed. */
  readonly cancelChildTurns: (shareId: string, viewer?: ShareRpcActor) => void
}

/**
 * Build the owner share-management operations for one host.
 * @param deps - Shares, Relay authority, worker channel, persistence, and lifecycle callbacks.
 * @returns The operations the Remote service calls.
 */
export function createOwnerShareOperations(deps: OwnerShareOperationDeps): OwnerShareOperations {
  const fetchRelay = deps.relayFetch ?? relayFetch
  const ownerShares = deps.ownerShares
  const pendingRemovals = deps.pendingRemovals
  const allowedSubjectIds = deps.allowedSubjectIds
  const forks = deps.forks
  const viewerRead = deps.viewerRead
  const offeredEndpoints = deps.offeredEndpoints
  const offeredCapabilities = deps.offeredCapabilities
  const relay = deps.relay
  const tunnel = deps.tunnel
  const currentCredential = deps.storedCredential
  const effectiveRelay = deps.effectiveRelay
  const relayState = deps.relayState
  const selectRelayAddress = deps.selectRelayAddress
  const bumpRelayRevision = deps.bumpRelayRevision
  const persistOwnerState = deps.persistOwnerState
  const applySourceAccess = deps.applySourceAccess
  const sourceConfined = deps.sourceConfined
  const accessChanged = deps.accessChanged
  const cancelShareTurn = deps.cancelShareTurn
  const cancelSessionTurn = deps.cancelSessionTurn
  const cancelChildTurns = deps.cancelChildTurns
  const reconcileSourceAccess = deps.reconcileSourceAccess
  const reconnecting = new Map<string, Promise<void>>()
  const stopping = new Set<string>()
  const ownerStateHeld = deps.ownerStateHeld

  /**
   * Refuse a share write while another running host owns the state those shares live in.
   *
   * Reads stay available so the owner can see what is shared; every operation that would change a
   * record, or move its Relay registration, belongs to the host that holds the state.
   */
  function assertOwnerStateFree(): void {
    if (!ownerStateHeld()) return
    throw new RemoteError('liveshareShares/owner-state-held',
      'another running dsh instance owns the LiveShare share state; stop it or manage the shares there', {})
  }

  function reconnectableShare(shareId: string): OwnerShare {
    assertOwnerStateFree()
    const share = ownerShares.get(shareId)
    if (share === undefined || stopping.has(shareId)) {
      throw new RemoteError('liveshareShares/share-not-found', `share ${shareId} is not published`, { shareId })
    }
    if (isExpired(share.expiresAt, Date.now())) {
      throw new RemoteError('liveshareShares/share-expired', `share ${shareId} has expired`, { shareId })
    }
    return share
  }

  async function reconnect(share: OwnerShare): Promise<void> {
    const { shareId } = share
    // A gateway handshake can create a missing Relay row. Only reconnect a row the Relay still serves.
    const authority = await relay.readRelayAuthority(share)
    const current = reconnectableShare(shareId)
    if (current.online) return
    const sessionMode = relay.drivableModeOf(shareId)
    if (!authority.ok) {
      // The Relay no longer serves this row and no handshake will create it again, so retrying the
      // link cannot succeed and the manager offers no further button.
      if (authority.failure === 'missing') {
        throw new RemoteError('liveshareShares/share-not-found', `share ${shareId} is no longer published on ${current.relay}`, { shareId })
      }
      throw new RemoteError('liveshareShares/relay-unavailable', 'cannot confirm the existing share on the Relay', { relay: current.relay })
    }
    if (sessionMode === undefined) {
      throw new RemoteError('liveshareShares/relay-unavailable', 'cannot confirm the existing share on the Relay', { relay: current.relay })
    }
    // The Relay's answer narrowed this record to the ACL it still serves, so the registration carries
    // that ACL alone: the deployment's default subjects are a starting point for a new share, and
    // merging them back here would re-grant access the Relay just removed.
    const spec = {
      ...tunnel.shareSpec({ ...current, sessionMode }, currentCredential()),
      allowedSubjectIds: [...current.allowedSubjectIds],
    }
    tunnel.send({ type: 'add-share', share: spec })
    // The worker reports registration over asynchronous IPC; install the waiter before yielding.
    const result = await tunnel.waitForShare(shareId, 15_000)
    reconnectableShare(shareId)
    if (!result.ok) {
      throw new RemoteError('liveshareShares/relay-unavailable', result.error ?? 'relay-unavailable', { relay: current.relay })
    }
  }

  /**
   * Register this share again under its existing Share id so the Relay adopts its current primary
   * source Session and the share's stored ACL without re-adding deployment default subjects.
   * @param share - Share whose stored fields are registered as-is.
   */
  function reregister(share: OwnerShare): void {
    tunnel.send({
      type: 'add-share',
      share: {
        ...tunnel.shareSpec(share, currentCredential()),
        allowedSubjectIds: [...share.allowedSubjectIds],
      },
    })
  }

  /**
   * The owner operations behind the `liveshareShares` Remote.
   *
   * Each method owns one share-management side effect and its order; the Remote service exposes them
   * without a second implementation.
   */
  const operations: OwnerShareOperations = {
    /**
     * Order: owner-state gate -> address gate -> credential gate -> id/token/expiry -> waitForShare -> send(add-share) ->
     * settlement -> failure remove-share and 502 -> ownerShares.set(online) -> persist (failure removes
     * the share, clears its expiry, and sends remove-share) -> scheduleShareExpiry -> applySourceAccess.
     *
     * The address gate must run first: with no saved address there is no Relay to register with, so the
     * refusal names that rather than a credential the owner cannot supply either. The credential gate
     * must run before a token exists; the registration must settle before the
     * share is stored, or the owner is told about a link the Relay refused; the record must be
     * durable before its deadline is armed or its layer is installed, or a restart loses a share the
     * process is already serving; and a failed settle must remove the worker registration before the
     * answer returns, or the Relay keeps a share this host never stored.
     */
    async create(request) {
      assertOwnerStateFree()
      if (request.sessionId === '') {
        throw new RemoteError('liveshareShares/missing-session-id', 'create requires a sessionId', {})
      }
      const shareIdPrefix = readShareIdPrefix(request.shareIdPrefix)
      const sessionTitle = request.sessionTitle === undefined || request.sessionTitle === ''
        ? request.sessionId
        : request.sessionTitle
      const accessMode = request.accessMode ?? 'open'
      // Nothing can be published before the owner saves an address: the Share dialog is where one is
      // chosen, and this refusal is what a caller skipping that step reads.
      const relayAddress = effectiveRelay()
      if (relayAddress === undefined) {
        throw new RemoteError('liveshareShares/relay-url-required',
          'no Liveshare server address is saved; save one in the Share dialog first', {})
      }
      // The Relay refuses an unverified publisher, so the owner host does too instead of creating a
      // share that can never connect and leaving a dead link in the manager.
      const relay = normalizeRelayUrl(relayAddress)
      const credential = currentCredential()
      if (tunnel.credentialForRelay(relay, credential) === undefined) {
        const identity = tunnel.ownerIdentityStatus(relay, {}, credential)
        if (identity.state === 'relay-unsupported') {
          throw new RemoteError('liveshareShares/relay-upgrade-required',
            `${relay} does not bind owner identity`, { identity })
        }
        throw new RemoteError('liveshareShares/owner-login-required',
          `no verified owner credential is stored for ${relay}`, { identity })
      }
      const ttlMinutes = request.ttlMinutes
      if (ttlMinutes !== undefined && !(Number.isSafeInteger(ttlMinutes)
        && ttlMinutes > 0 && ttlMinutes <= MAX_SHARE_TTL_MINUTES)) {
        throw new RemoteError('liveshareShares/invalid-ttl', 'ttlMinutes is outside the allowed range', {})
      }
      const expiresAt = ttlMinutes === undefined
        ? undefined
        : new Date(Date.now() + ttlMinutes * 60_000).toISOString()
      const requestedSubjects = request.allowedSubjectIds ?? []
      const sessionMode = request.sessionMode ?? 'view'
      const allowsFork = request.allowsFork === true
      const shareAllowedSubjectIds = [...new Set([...allowedSubjectIds, ...requestedSubjects])]
      const shareId = allocateShareId(shareIdPrefix, candidate =>
        ownerShares.has(candidate) || pendingRemovals.has(candidate))
      const gatewayToken = base64Url(randomBytes(32))
      const share = {
        shareId,
        sessionIds: [request.sessionId],
        sessionTitle,
        accessMode,
        relay,
        gatewayToken,
        allowedSubjectIds: shareAllowedSubjectIds,
        ...(expiresAt === undefined ? {} : { expiresAt }),
        allowsFork,
        sessionMode,
      }
      const access: ShareAccess = {
        mode: accessMode,
        selected: [],
        deploymentAllowedSubjectIds: [...allowedSubjectIds],
        shareAllowedSubjectIds,
        broadenedByDeploymentSubjects: allowedSubjectIds.length > 0,
        identityKeyAcl: true,
      }
      const connected = tunnel.waitForShare(shareId, 15_000)
      tunnel.send({ type: 'add-share', share: tunnel.shareSpec(share, credential) })
      const result = await connected
      if (!result.ok) {
        tunnel.send({ type: 'remove-share', shareId })
        throw new RemoteError('liveshareShares/relay-unavailable', result.error ?? 'relay-unavailable', {
          relay,
          ...(result.error === undefined ? {} : { reason: result.error }),
        })
      }
      // Publication stays on the Relay the worker registered with; an override applies to later shares.
      const createdAt = new Date().toISOString()
      const link = `${relay}/?shareId=${encodeURIComponent(shareId)}`
      ownerShares.set(shareId, {
        shareId,
        sessionIds: [request.sessionId],
        sessionTitle,
        accessMode,
        link,
        relay,
        gatewayToken,
        allowedSubjectIds: shareAllowedSubjectIds,
        access,
        revision: 1,
        createdAt,
        ...(expiresAt === undefined ? {} : { expiresAt }),
        allowsFork,
        sessionMode,
        online: true,
      })
      try {
        await persistOwnerState()
      } catch (error: unknown) {
        ownerShares.delete(shareId)
        tunnel.clearShareExpiry(shareId)
        tunnel.send({ type: 'remove-share', shareId })
        throw ownerStateUnavailable(error)
      }
      // The share's own deadline is what stops its running turn later, armed from the record it just stored.
      tunnel.scheduleShareExpiry(ownerShares.get(shareId) as OwnerShare)
      // A share created in write mode installs its access layer before the owner is told the share exists:
      // a request admitted on the strength of this answer must never arrive ahead of the layer judging it.
      await applySourceAccess(ownerShares.get(shareId) as OwnerShare, request.sessionId, undefined, 'publish')
      return {
        link, shareId, sessionId: request.sessionId, sessionIds: [request.sessionId], sessionMode, access,
      }
    },

    /**
     * Order: owner-state gate -> validate -> resolve the share -> add each new source -> persist (failure
     * restores the previous record) -> install each added source's layer -> accessChanged.
     *
     * The Relay registration carries the primary source only and does not change, so no Relay call is
     * made: every added Session is served through the same registration, ACL, tier, lifetime, and fork
     * switch. A Session the share already serves is ignored, so a repeated call is idempotent. Adding a
     * source never removes one; stopping the share ends all of them. The persisted record is the whole
     * map, so the gate comes first: a host that does not own the state holds a snapshot that a write
     * from here would put back in place of the holder's newer records.
     */
    async addSessions(request: AddShareSessionsRequest): Promise<ShareSessions> {
      assertOwnerStateFree()
      if (request.shareId === '') {
        throw new RemoteError('liveshareShares/missing-share-id', 'addSessions requires a shareId', {})
      }
      const requested = [...new Set(request.sessionIds)]
      if (requested.length === 0) {
        throw new RemoteError('liveshareShares/missing-session-ids',
          'addSessions requires at least one non-empty sessionId', {})
      }
      if (requested.some(sessionId => sessionId === '')) {
        throw new RemoteError('liveshareShares/missing-session-ids',
          'addSessions requires at least one non-empty sessionId', {})
      }
      const current = ownerShares.get(request.shareId)
      if (current === undefined) {
        throw new RemoteError('liveshareShares/share-not-found', `share ${request.shareId} is not published`, {
          shareId: request.shareId,
        })
      }
      const additions = requested.filter(sessionId => !current.sessionIds.includes(sessionId))
      if (additions.length === 0) return { shareId: current.shareId, sessionIds: current.sessionIds }
      assertOneWorkspace(current, additions, deps.workspaces())
      const next: OwnerShare = {
        ...current,
        sessionIds: [...current.sessionIds, ...additions],
        revision: current.revision + 1,
      }
      ownerShares.set(current.shareId, next)
      try {
        await persistOwnerState()
      } catch (error: unknown) {
        ownerShares.set(current.shareId, current)
        throw ownerStateUnavailable(error)
      }
      // An answer that admits a reader must not arrive before the layer that confines what it drives.
      // A source that is not live yet gets its layer when the reader opens it, as the primary does.
      for (const sessionId of additions) await applySourceAccess(next, sessionId, undefined, 'publish')
      accessChanged()
      return { shareId: next.shareId, sessionIds: next.sessionIds }
    },

    /**
     * Order: owner-state gate -> validate -> move the Session first -> persist (failure restores the
     * previous record) -> accessChanged -> re-register.
     *
     * Only the source order and revision change; the link, token, ACL, permissions, and deadline stay
     * as stored. Registration uses the same Share id so the Relay updates the existing row's primary.
     */
    async setPrimarySession(request: SetSharePrimarySessionRequest): Promise<ShareSessions> {
      assertOwnerStateFree()
      if (request.shareId === '') {
        throw new RemoteError('liveshareShares/missing-share-id', 'setPrimarySession requires a shareId', {})
      }
      if (request.sessionId === '') {
        throw new RemoteError('liveshareShares/missing-session-id', 'setPrimarySession requires a sessionId', {})
      }
      const current = ownerShares.get(request.shareId)
      if (current === undefined) {
        throw new RemoteError('liveshareShares/share-not-found', `share ${request.shareId} is not published`, {
          shareId: request.shareId,
        })
      }
      if (!current.sessionIds.includes(request.sessionId)) {
        throw new RemoteError('liveshareShares/session-not-in-share',
          `${request.sessionId} is not a source Session of this share`,
          { shareId: current.shareId, sessionId: request.sessionId })
      }
      if (current.sessionIds[0] === request.sessionId) {
        return { shareId: current.shareId, sessionIds: current.sessionIds }
      }
      const next: OwnerShare = {
        ...current,
        sessionIds: [request.sessionId, ...current.sessionIds.filter(sessionId => sessionId !== request.sessionId)],
        revision: current.revision + 1,
      }
      ownerShares.set(current.shareId, next)
      try {
        await persistOwnerState()
      } catch (error: unknown) {
        ownerShares.set(current.shareId, current)
        throw ownerStateUnavailable(error)
      }
      accessChanged()
      reregister(next)
      return { shareId: next.shareId, sessionIds: next.sessionIds }
    },

    /**
     * Order: owner-state gate -> validate -> filter sources -> persist (failure restores the previous
     * record) -> accessChanged -> close the share's viewer streams and calls -> end each removed
     * Session's viewer turn and reconcile its source access -> re-register when the primary changed.
     *
     * The share's identity, link, token, ACL, permissions, and deadline are untouched. Removing the
     * primary promotes the next source Session; removing the last source is refused.
     */
    async removeSessions(request: RemoveShareSessionsRequest): Promise<ShareSessions> {
      assertOwnerStateFree()
      if (request.shareId === '') {
        throw new RemoteError('liveshareShares/missing-share-id', 'removeSessions requires a shareId', {})
      }
      const requested = [...new Set(request.sessionIds)]
      if (requested.length === 0 || requested.some(sessionId => sessionId === '')) {
        throw new RemoteError('liveshareShares/missing-session-ids',
          'removeSessions requires at least one non-empty sessionId', {})
      }
      const current = ownerShares.get(request.shareId)
      if (current === undefined) {
        throw new RemoteError('liveshareShares/share-not-found', `share ${request.shareId} is not published`, {
          shareId: request.shareId,
        })
      }
      const removals = new Set(requested.filter(sessionId => current.sessionIds.includes(sessionId)))
      if (removals.size === 0) return { shareId: current.shareId, sessionIds: current.sessionIds }
      const remaining = current.sessionIds.filter(sessionId => !removals.has(sessionId))
      if (remaining.length === 0) {
        throw new RemoteError('liveshareShares/last-share-session',
          'a share must keep at least one source Session', { shareId: current.shareId })
      }
      const removed = current.sessionIds.filter(sessionId => removals.has(sessionId))
      const primaryChanged = current.sessionIds[0] !== remaining[0]
      const next: OwnerShare = { ...current, sessionIds: remaining, revision: current.revision + 1 }
      ownerShares.set(current.shareId, next)
      try {
        await persistOwnerState()
      } catch (error: unknown) {
        ownerShares.set(current.shareId, current)
        throw ownerStateUnavailable(error)
      }
      accessChanged()
      viewerRead.closeShare(current.shareId)
      for (const sessionId of removed) {
        cancelSessionTurn(sessionId)
        reconcileSourceAccess(sessionId)
      }
      if (primaryChanged) reregister(next)
      return { shareId: next.shareId, sessionIds: next.sessionIds }
    },

    /**
     * Order (the host that owns the state): reconcileShareTitles -> void flushPendingRemovals() -> each
     * share's readRelayAuthority (a 404/410 ends its held admission there; any other failure keeps it) ->
     * persist when a record changed -> assemble the list.
     *
     * Order (a host that does not): assemble the records this host already holds.
     *
     * Reconciling first means the persisted titles match the fields assembled below; flushing first
     * uses the same list request as the host's next Relay contact; and reading each share's authority
     * before assembling means the list carries the tier and ACL the Relay actually committed, not
     * only what this host last stored.
     *
     * A host that does not own the state reads the stored records instead: every step above acts on a
     * registration the holding host is serving, and each one also changes that host's state — the
     * title reconciliation re-registers the share and writes the state file, and the authority read
     * adopts the Relay's ACL over the record this host restored from.
     */
    async list() {
      // One read per call: the Share panel polls this method, so a per-share read would scale with
      // the share count for no extra safety inside a single answer.
      const ownsState = !ownerStateHeld()
      if (ownsState) {
        await tunnel.reconcileShareTitles()
        // The owner's own page polling the list is the ordinary moment this host reaches the Relay.
        void tunnel.flushPendingRemovals()
      }
      const views = await Promise.all([...ownerShares.values()].map(async (share) => {
        if (ownsState) await relay.readRelayAuthority(share)
        const next = ownerShares.get(share.shareId)
        if (next === undefined) return undefined
        return { changed: next !== share, share: ownerShareView(next) }
      }))
      const live = views.flatMap(view => view === undefined ? [] : [view])
      if (ownsState && live.some(view => view.changed)) {
        try {
          await persistOwnerState()
        } catch (error: unknown) {
          throw ownerStateUnavailable(error)
        }
      }
      return { shares: live.map(view => view.share) }
    },

    async reconnect({ shareId }) {
      const share = reconnectableShare(shareId)
      if (share.online) return
      const pending = reconnecting.get(shareId)
      if (pending !== undefined) return pending
      const attempt = reconnect(share).finally(() => { reconnecting.delete(shareId) })
      reconnecting.set(shareId, attempt)
      return attempt
    },

    /**
     * Order: owner-state gate -> send(remove-share) -> closeShare -> cancel the source turn -> cancel child turns ->
     * forks.revokeShare -> ownerShares.delete -> accessChanged -> clearShareExpiry -> persist ->
     * deleteRelayRow -> record and arm a pending removal.
     *
     * The worker registration goes first so the Relay cannot admit a viewer while this host still
     * holds the record; the record is still present when the turn and forks are revoked because they
     * name the share; and the Relay row is deleted only after the local record is durable, because a
     * reachable deletion is what lets the pending-removal queue stay empty.
     */
    async stop(request) {
      assertOwnerStateFree()
      const share = ownerShares.get(request.shareId)
      if (share === undefined || stopping.has(request.shareId)) {
        throw new RemoteError('liveshareShares/share-not-found', `share ${request.shareId} is not published`, {
          shareId: request.shareId,
        })
      }
      const { shareId } = share
      // The owner's authority over its own share is local: the worker registration, the reader, the
      // turn it admitted, its forks, and the stored record all go before the Relay is asked, so a
      // Relay that is down or slow cannot keep a share alive that the owner has stopped.
      tunnel.send({ type: 'remove-share', shareId })
      viewerRead.closeShare(shareId)
      // A removed share leaves nothing to drive the Session, so a turn it admitted is cancelled while the
      // record is still here to say which share and which Session that turn belongs to.
      cancelShareTurn(shareId)
      cancelChildTurns(shareId)
      // A removed share takes its forks with it: the children stay in the registry as history, but they
      // are marked revoked so a later resume cannot install a limit and drive a child whose share the
      // owner withdrew.
      stopping.add(shareId)
      try {
        await forks.revokeShare(shareId, new Date().toISOString())
      } finally {
        stopping.delete(shareId)
      }
      ownerShares.delete(shareId)
      // A Session no share names any more loses its sandbox, which restores its own tools.
      for (const sessionId of share.sessionIds) reconcileSourceAccess(sessionId)
      accessChanged()
      tunnel.clearShareExpiry(shareId)
      try {
        await persistOwnerState()
      } catch (error: unknown) {
        throw ownerStateUnavailable(error)
      }
      const relayRemoved = await tunnel.deleteRelayRow(share.relay, shareId, share.gatewayToken)
      if (!relayRemoved) {
        // The Relay still carries this row, so this host owes it a deletion it could not deliver: the
        // share's identity and the token that deletes the row are kept until that deletion lands.
        pendingRemovals.set(shareId, { relay: share.relay, shareId, gatewayToken: share.gatewayToken })
        try {
          await persistOwnerState()
        } catch (error: unknown) {
          throw ownerStateUnavailable(error)
        }
        tunnel.armPendingRemovalRetry()
      }
      return relayRemoved ? { ok: true } : { ok: true, relay: 'unreachable' }
    },

    /**
     * Order: owner-state gate -> look up the share -> no-op branch (reinstall the layer when it is not confined) ->
     * ownerShares.set -> accessChanged -> cancel pending calls on a write-to-view narrowing -> persist
     * (failure restores the previous record) -> send(remove-share) then send(add-share) -> revoke forks
     * when the switch turns off -> applySourceAccess.
     *
     * The record must be stored before either worker message, because those messages make the Relay
     * reread the share; persistence must succeed before the Relay is told, or a failed write leaves the
     * Relay carrying a permission this host cannot restore; and the layer is re-installed last because
     * a request admitted on the new answer must not arrive before the layer that judges it.
     */
    async updatePermissions(request) {
      assertOwnerStateFree()
      if (request.shareId === '') {
        throw new RemoteError('liveshareShares/missing-share-id', 'updatePermissions requires a shareId', {})
      }
      const hasTtl = request.ttlMinutes !== undefined
      if (request.sessionMode === undefined && request.allowsFork === undefined && !hasTtl) {
        throw new RemoteError('liveshareShares/missing-permission',
          'updatePermissions requires a permission or lifetime change', {})
      }
      if (hasTtl && request.ttlMinutes !== null && !(Number.isSafeInteger(request.ttlMinutes)
        && request.ttlMinutes > 0 && request.ttlMinutes <= MAX_SHARE_TTL_MINUTES)) {
        throw new RemoteError('liveshareShares/invalid-ttl', 'ttlMinutes is outside the allowed range', {})
      }
      const current = ownerShares.get(request.shareId)
      if (current === undefined) {
        throw new RemoteError('liveshareShares/share-not-found', `share ${request.shareId} is not published`, {
          shareId: request.shareId,
        })
      }
      const shareId = request.shareId
      const nextMode = request.sessionMode ?? current.sessionMode
      const nextAllowsFork = request.allowsFork ?? current.allowsFork
      const nextExpiresAt = hasTtl
        ? request.ttlMinutes === null
          ? undefined
          : new Date(Date.now() + request.ttlMinutes * 60_000).toISOString()
        : current.expiresAt
      const changed = nextMode !== current.sessionMode
        || nextAllowsFork !== current.allowsFork
        || nextExpiresAt !== current.expiresAt
      if (!changed) {
        // A share that already names this state may still have no usable layer: its Session was not
        // live when it was set, or this host restarted before one could be installed. Asking again
        // installs it rather than answering as if the capability were already in place. The owner-state
        // gate above already refused this call when another host holds the state.
        for (const sessionId of current.sessionIds) {
          if (!sourceConfined(shareId, sessionId)) await applySourceAccess(current, sessionId, undefined, 'mode')
        }
        return {
          shareId, sessionMode: current.sessionMode, allowsFork: current.allowsFork,
          ...(current.expiresAt === undefined ? {} : { expiresAt: current.expiresAt }),
        }
      }
      const { expiresAt: _previousExpiry, ...retained } = current
      const next: OwnerShare = {
        ...retained,
        sessionMode: nextMode,
        allowsFork: nextAllowsFork,
        ...(nextExpiresAt === undefined ? {} : { expiresAt: nextExpiresAt }),
        revision: current.revision + 1,
      }
      ownerShares.set(shareId, next)
      // The reader's snapshot recomputes from the stored tier and fork switch.
      accessChanged()
      if (current.sessionMode === 'write' && nextMode !== 'write') viewerRead.cancelPendingCalls(shareId)
      try {
        await persistOwnerState()
      } catch (error: unknown) {
        ownerShares.set(shareId, current)
        throw ownerStateUnavailable(error)
      }
      // The Relay is the authority for both values, so the share is re-registered with them instead of
      // the owner keeping a local opinion the Relay cannot see.
      tunnel.send({ type: 'remove-share', shareId })
      tunnel.send({ type: 'add-share', share: tunnel.shareSpec(next, currentCredential()) })
      tunnel.scheduleShareExpiry(next)
      if (!nextAllowsFork) {
        // Turning the fork switch off stops children from acting immediately; their data stays.
        await forks.revokeShare(shareId, new Date().toISOString())
        accessChanged()
      }
      // Both tiers drive the source Session, so its access layer stays and is re-installed for the tier
      // in force: a request admitted on the strength of the owner's answer must never arrive before the
      // layer that judges it exists, and a narrowed tier must stop the writes the wider one allowed
      // without ending the turn itself.
      for (const sessionId of next.sessionIds) await applySourceAccess(next, sessionId, undefined, 'mode')
      return {
        shareId, sessionMode: next.sessionMode, allowsFork: next.allowsFork,
        ...(next.expiresAt === undefined ? {} : { expiresAt: next.expiresAt }),
      }
    },

    /**
     * Order: owner-state gate -> look up the share -> validate the submission against the live plugin offers ->
     * ownerShares.set -> persist (failure restores the previous record) -> accessChanged.
     *
     * The live offers are the authority, so a name no plugin currently offers is refused before the
     * record changes; the selection is stored before exposure is invalidated, so every open reader
     * snapshot recomputes from the record that was actually persisted.
     */
    async setCapabilities(request) {
      assertOwnerStateFree()
      if (request.shareId === '') {
        throw new RemoteError('liveshareShares/missing-share-id', 'setCapabilities requires a shareId', {})
      }
      const current = ownerShares.get(request.shareId)
      if (current === undefined) {
        throw new RemoteError('liveshareShares/share-not-found', `share ${request.shareId} is not published`, {
          shareId: request.shareId,
        })
      }
      // The live Typert offer is the authority: a method it does not offer is refused here rather
      // than stored as a selection no decision could ever expose.
      let selection = current.viewerPlugins
      if (request.viewerPlugins !== undefined) {
        const accepted = readViewerPluginPolicies(offeredEndpoints(), request.viewerPlugins)
        if (!accepted.ok) {
          const refusal = accepted.refusal
          if (refusal.code === 'invalid-capabilities') {
            throw new RemoteError('liveshareShares/invalid-capabilities', 'viewerPlugins is not a plugin policy list', {})
          }
          if (refusal.code === 'unknown-plugin') {
            throw new RemoteError('liveshareShares/unknown-plugin',
              `no installed plugin offers viewer methods under ${refusal.plugin}`, { plugin: refusal.plugin })
          }
          throw new RemoteError('liveshareShares/endpoint-not-offered',
            `${refusal.plugin} does not offer ${refusal.endpoint}`,
            { plugin: refusal.plugin, endpoint: refusal.endpoint })
        }
        selection = accepted.selection
      }
      const requestedAccess: unknown = request.viewerPluginAccess
      if (requestedAccess !== undefined && requestedAccess !== 'all' && requestedAccess !== 'none'
        && requestedAccess !== 'custom') {
        throw new RemoteError('liveshareShares/invalid-capabilities',
          'viewerPluginAccess must be all, none, or custom', {})
      }
      const access = requestedAccess !== undefined
        ? requestedAccess
        : request.viewerPlugins !== undefined
          ? ((selection?.length ?? 0) > 0 ? 'custom' : 'none')
          : current.viewerPluginAccess
            ?? ((current.viewerPlugins?.length ?? 0) > 0 ? 'custom' : 'none')
      // Only the custom switch follows per-plugin policies; all/none override and clear them.
      const effectiveSelection = access === 'custom' ? selection ?? [] : []
      const { viewerPlugins: _replacedPlugins, viewerPluginAccess: _replacedAccess, ...retained } = current
      const next: OwnerShare = {
        ...retained,
        ...(effectiveSelection.length === 0 ? {} : { viewerPlugins: effectiveSelection }),
        viewerPluginAccess: access,
        revision: current.revision + 1,
      }
      ownerShares.set(request.shareId, next)
      try {
        await persistOwnerState()
      } catch (error: unknown) {
        ownerShares.set(request.shareId, current)
        throw ownerStateUnavailable(error)
      }
      // Every open reader snapshot recomputes the policy's bindings, which read this selection and the
      // plugins' offers per decision, so exposure ends or begins at the next call.
      accessChanged()
      return {
        shareId: request.shareId,
        viewerPluginAccess: access,
        viewerPlugins: next.viewerPlugins ?? [],
      }
    },

    /**
     * Read the installed-plugin catalog. The catalog is an offer, not a grant: nothing here exposes anything.
     * @returns The Remote methods the installed plugins currently offer to share viewers.
     */
    capabilities() {
      return { capabilities: offeredCapabilities() }
    },

    /**
     * Read the address the owner saved, which is also the address new shares publish to.
     * @returns Relay state shared by the owner UI; both fields are absent while none is saved.
     */
    relay() {
      return relayState()
    },

    /**
     * Order: owner-state gate -> capture the previous effective address -> store the saved address -> bump the
     * authorization revision when the address changed -> persist.
     *
     * The revision is bumped before persistence so a login transaction begun under the old address is
     * already fenced; a failed write reports the failure but leaves the selected address in force,
     * exactly as the route always did.
     */
    async setRelay(request) {
      assertOwnerStateFree()
      const previousRelay = effectiveRelay()
      if (request.relayUrl === null || request.relayUrl.trim() === '') {
        selectRelayAddress(undefined)
      } else {
        let normalized: string
        try {
          normalized = normalizeRelayUrl(request.relayUrl.trim())
        } catch {
          throw new RemoteError('liveshareShares/invalid-relay-url', 'relayUrl is not a usable base URL', {})
        }
        selectRelayAddress(normalized)
      }
      if (effectiveRelay() !== previousRelay) bumpRelayRevision()
      try {
        await persistOwnerState()
      } catch (error: unknown) {
        throw ownerStateUnavailable(error)
      }
      return relayState()
    },

    /**
     * Order: resolve the requested address (or the effective one) -> validate it -> probe Relay
     * credential support when this address has not answered yet -> report identity.
     *
     * Probing before reporting keeps an address this host has not asked from borrowing another
     * address's support answer; the credential itself never enters the report. The probe asks the
     * Relay about the credential, not about a share registration, so a host that does not own the
     * state reports what it holds there without a second ask instead of prompting the Relay again.
     */
    async identity(request) {
      const relay = request.relay === undefined || request.relay === '' ? effectiveRelay() : request.relay
      if (relay === undefined) {
        throw new RemoteError('liveshareShares/relay-url-required',
          'no Liveshare server address is saved; save one in the Share dialog first', {})
      }
      if (!isRelayAddress(relay)) {
        throw new RemoteError('liveshareShares/invalid-relay', `${relay} is not a usable Relay address`, { relay })
      }
      const credential = currentCredential()
      const status = tunnel.ownerIdentityStatus(relay, {}, credential)
      // Support is per address, so an address this host has not probed yet is probed now rather than
      // borrowing another address's answer. A credential the signed token says is stale is probed
      // too: the Relay renews the login behind it, and only its answer can move the local horizon.
      if (!ownerStateHeld()
        && (tunnel.factsFor(relay).supportsCredentials === undefined || status.state !== 'verified')) {
        await tunnel.probeRelayCredentialSupport(relay)
      }
      return tunnel.ownerIdentityStatus(relay, {}, credential)
    },

    /**
     * Order: owner-state gate -> resolve the share -> forward the audit read to the Relay -> parse a
     * successful answer.
     *
     * The Relay's own status and body are preserved on refusal, because the owner page classifies them;
     * a body this host cannot parse is reported as an unavailable audit rather than silently flattened.
     * The read presents the share's management token to the holder's Relay, so it is the holder's call.
     */
    async audit(request) {
      assertOwnerStateFree()
      const share = ownerShares.get(request.shareId)
      if (share === undefined) {
        throw new RemoteError('liveshareShares/share-not-found', `share ${request.shareId} is not published`, {
          shareId: request.shareId,
        })
      }
      const response = await relayReadThroughShare(share, '__liveshare/audit', fetchRelay)
      const audit = response.ok ? readShareAudit(response.text) : undefined
      if (audit !== undefined) return audit
      throw new RemoteError('liveshareShares/audit-unavailable', `audit is unavailable for ${share.relay}`, {
        relay: share.relay,
        status: response.status,
        contentType: response.contentType,
        ...(response.text === '' ? {} : { body: response.text }),
      })
    },

    /**
     * Order: owner-state gate -> flush owed Relay deletions -> run the anonymous connectivity check.
     *
     * Asking whether the Relay answers is the other moment this host learns it can deliver a deletion.
     */
    async testRelay() {
      assertOwnerStateFree()
      void tunnel.flushPendingRemovals()
      // Nothing is in force before the owner saves an address, and a probe of no address is not a fact
      // about any Relay: the answer states the missing address instead of inventing a failure.
      const relay = effectiveRelay()
      if (relay === undefined) {
        return { ok: false, httpReachable: false, blocking: true, error: 'no Liveshare server address is saved' }
      }
      // Connectivity is the first step and carries no owner credential: the address either answers or
      // it does not, and a server that refuses an anonymous request has still answered.
      return tunnel.probeRelayConnectivity(normalizeRelayUrl(relay))
    },

    /**
     * Check the stored registration for this Session and Relay, or probe a new registration if
     * none is held. The Relay compares an existing share's token digest with its stored digest.
     * A successful check does not reserve a new registration or make duplicate creation idempotent.
     */
    async testPublish(request) {
      assertOwnerStateFree()
      if (request.sessionId === '') {
        throw new RemoteError('liveshareShares/missing-session-id', 'testPublish requires a sessionId', {})
      }
      const relayAddress = effectiveRelay()
      if (relayAddress === undefined) {
        return { ok: false, blocking: true, error: 'no Liveshare server address is saved' }
      }
      const relay = normalizeRelayUrl(relayAddress)
      const credential = currentCredential()
      const ownerCredential = tunnel.credentialForRelay(relay, credential)
      if (ownerCredential === undefined) {
        return {
          ok: false,
          blocking: true,
          error: `${relay}: no verified owner credential is stored for this address`,
        }
      }
      const published = [...ownerShares.values()]
        .find(candidate => candidate.relay === relay && primarySessionIdOf(candidate) === request.sessionId)
      const share = tunnel.shareSpec({
        // The check reads the session, access mode, gateway token, and credential; the id is unused.
        shareId: '',
        sessionIds: [request.sessionId],
        sessionTitle: request.sessionId,
        accessMode: 'open',
        relay,
        gatewayToken: published?.gatewayToken ?? base64Url(randomBytes(32)),
        allowedSubjectIds: [],
        allowsFork: false,
        sessionMode: 'view',
      }, credential)
      const result = await tunnel.probeRelayPublish(relay, share)
      return result
    },
  }
  return operations
}
