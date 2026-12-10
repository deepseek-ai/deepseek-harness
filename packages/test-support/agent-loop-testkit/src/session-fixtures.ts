/**
 * Session fixtures for tests: an independent writable log, a Session
 * published through the real Store lifecycle, and an already-decoded stored
 * log replayed without I/O. These are test helpers, not product constructors.
 * @module @deepseek-ai/dsh-agent-loop-testkit/session-fixtures
 */

import { Context, FiberState } from '@deepseek-ai/cordis'
import { buildSessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import type {
  Session as SessionInterface,
  SessionEvent,
  SessionHeader,
  SessionHeaderMeta,
  SessionLogOffset,
  SessionMessageProjection,
  SessionSeedEventState,
} from '@deepseek-ai/dsh-session'
import type { SessionData, SessionDataCreateOptions } from '@deepseek-ai/dsh-session-data'
import { Session } from '@deepseek-ai/dsh-session-store'
import { MemorySessionDataService } from './session-data.ts'

/** Inputs for {@link createUnpublishedSession}. */
export interface UnpublishedSessionOptions {
  /** Session identity; an explicit `header` must carry the same id. */
  readonly id: SessionId
  /** Storage fields folded into the synthesized header; ignored when `header` is supplied. */
  readonly meta?: SessionHeaderMeta
  /** Complete borrowed storage metadata, validated and snapshotted by the provider. */
  readonly header?: SessionHeader
  /** Borrowed replay events contiguous from seq 0; copied before validation. */
  readonly seed?: readonly SessionEvent[]
  /** Exact fork-inherited prefix length; required when the effective header is seeded. */
  readonly inheritedEventCount?: SessionLogOffset
  /** Interpreters for plugin-owned message changes present in the log. */
  readonly projections?: readonly SessionMessageProjection[]
}

/** Forward the creation inputs shared by both writable fixtures. */
function creationOptions(
  options: Pick<UnpublishedSessionOptions, 'seed' | 'inheritedEventCount'>,
): SessionDataCreateOptions {
  return {
    ...options.seed === undefined ? {} : { seed: options.seed },
    ...options.inheritedEventCount === undefined ? {} : { inheritedEventCount: options.inheritedEventCount },
  }
}

/** Release data whose publication failed without replacing the primary failure. */
async function closeAfterFailure(data: SessionData): Promise<void> {
  await data.close().catch((_closeError: unknown) => {
    // The creation or rollback failure is the actionable cause; a failing close on the same data adds nothing.
  })
}

/**
 * Resolve the in-memory provider mounted by this test. The fixtures keep no
 * provider, Context, or fallback of their own.
 * @param ctx - calling test Context.
 * @param fixture - fixture name used in the precondition error.
 * @returns the mounted Memory provider.
 * @throws when `ctx.sessionData` is absent or is not a Memory provider.
 */
function memoryDataFor(ctx: Context, fixture: string): MemorySessionDataService {
  const provider = ctx.get('sessionData')
  if (!(provider instanceof MemorySessionDataService)) {
    throw new Error(`${fixture} requires ctx.sessionData mounted as MemorySessionDataService in the calling test setup`)
  }
  return provider
}

/**
 * Create an independent, writable, unpublished Session from a fresh
 * {@link MemorySessionDataService} log. Use it for unit and projection tests
 * that need a real event log without a Store, persistence, or `session/*` events.
 *
 * Each call asks the Memory provider mounted by the calling test to create the
 * data for `buildSessionHeader(id, meta)` or the supplied `header`. The
 * provider keeps no Session state and each call returns a new independent log.
 * The concrete `Session` is then constructed with `Session.fromData(data, {
 * mode: 'create', projections })`. Memory data owns neither a write handle nor
 * external resources, so the returned Session keeps accepting synchronous
 * appends. It is never entered into a Store and publishes nothing; its events
 * stay in this process and are never stored. The fixture creates no Context or
 * plugin and holds no module-level provider state.
 * @param ctx - calling test Context with `MemorySessionDataService` mounted as `ctx.sessionData`.
 * @param options - identity, storage metadata, seed, inherited cut, and projections.
 * @returns the writable Session, with seq 0 and no events when nothing was seeded.
 * @throws when the calling Context has no Memory provider, the header or seed fails validation or
 *   surface replay, including an explicit `header` whose id differs from `options.id`, or when a
 *   seeded event requires a missing message projection.
 */
export async function createUnpublishedSession(ctx: Context, options: UnpublishedSessionOptions): Promise<Session> {
  if (options.header !== undefined && options.header.id !== options.id) {
    throw new Error(`session header id "${options.header.id}" does not match session id "${options.id}"`)
  }
  const data = await memoryDataFor(ctx, 'createUnpublishedSession').create(
    options.header ?? buildSessionHeader(options.id, options.meta),
    creationOptions(options),
  )
  return Session.fromData(data, {
    mode: 'create',
    ...options.projections === undefined ? {} : { projections: options.projections },
  })
}

/**
 * Create an unentered Session over data of whichever `sessionData` service the
 * calling test mounts, as the agent loop creates data. The persisted service
 * keeps the data in memory when no persistence backend is mounted; with one,
 * creation stores the header and seed, later appends buffer until `flush`,
 * and an effect of the calling fiber closes the write handle at unload. The
 * Session is constructed with `Session.fromData(data, { mode: 'create',
 * projections })`, never enters a Store, and publishes no `session/*` event.
 * Use it for fixture logs and replays in a test whose provider is not the
 * Memory one; {@link createUnpublishedSession} is the Memory-only form.
 * @param ctx - calling test Context with `ctx.sessionData` mounted; its fiber releases the data.
 * @param options - identity, storage metadata, seed, inherited cut, and projections.
 * @returns the unentered Session over the provider's data.
 * @throws when `ctx.sessionData` is not mounted, an explicit `header` carries another id, or the
 *   provider, the header, the seed, or surface replay rejects the log.
 */
export async function createDetachedSession(ctx: Context, options: UnpublishedSessionOptions): Promise<Session> {
  if (options.header !== undefined && options.header.id !== options.id) {
    throw new Error(`session header id "${options.header.id}" does not match session id "${options.id}"`)
  }
  const provider = ctx.get('sessionData')
  if (provider === undefined) {
    throw new Error('createDetachedSession requires ctx.sessionData mounted in the calling test setup')
  }
  const data = await provider.create(options.header ?? buildSessionHeader(options.id, options.meta), creationOptions(options))
  ctx.effect(() => () => data.close(), 'testkit.createDetachedSession()')
  return Session.fromData(data, {
    mode: 'create',
    ...options.projections === undefined ? {} : { projections: options.projections },
  })
}

/** Inputs for {@link createLiveSession}; each field has the meaning of the like-named `ctx.sessions.create` option. */
export interface LiveSessionOptions {
  /** Explicit, strongly named Session identity, unique within the target Store; the fixture never generates one. */
  readonly id: SessionId
  /**
   * Replay events copied by the provider. A non-empty unseeded log gains its closing `session/end-seed`
   * marker during construction unless it already ends with one.
   */
  readonly seed?: readonly SessionEvent[]
  /** Storage fields `buildSessionHeader` folds into the new header. */
  readonly meta?: SessionHeaderMeta
  /** Exact fork-inherited prefix length; required when `meta.isSeeded` is true. */
  readonly inheritedEventCount?: SessionLogOffset
}

/** Fiber states that can no longer own a newly published Session. */
const INACTIVE_STATES: ReadonlySet<FiberState> = new Set([
  FiberState.UNLOADING,
  FiberState.DISPOSED,
  FiberState.FAILED,
])

/** Refuse publication once the calling fiber has started or completed unload. */
function assertCallerActive(ctx: Context): void {
  if (ctx.fiber.uid === null || INACTIVE_STATES.has(ctx.fiber.state)) {
    throw new Error('createLiveSession cannot publish: the calling fiber unloaded before publication')
  }
}

/**
 * Create a Session and publish it into `ctx.sessions` through the real Store
 * lifecycle. Use it for Host and API flow tests that need a live Session
 * without a running AgentLoop.
 *
 * `ctx` must already have an active `SessionStore` and `sessionData` provider.
 * The fixture uses the mounted provider as is: {@link MemorySessionDataService}
 * mounted by the test, the persisted service from
 * `mountAgentLoopTestDependencies`, or a provider wired to a real backend. It
 * never installs or replaces a service on `ctx`. A Store-only test setup must
 * mount its chosen provider explicitly before calling this helper. Both
 * services are read with `ctx.get`, so the calling fiber needs no `inject`
 * entry for them. The fixture builds the header with
 * `buildSessionHeader(id, meta)`, creates the data through the mounted
 * provider's `create`, and prepares the
 * Store-owned Session with `ctx.sessions.prepare(data, { mode:
 * 'create' })` so the Store's registered message projections apply. Buffered
 * seed events and constructor markers reach the provider's write handle
 * through `data.flush()` before publication, after which a persistence
 * backend routes live events itself.
 *
 * One `ctx.effect` owned by the calling fiber is registered before the first
 * await and performs the whole creation. If the fiber unloads while the
 * provider is creating data or flushing the prefix, teardown waits for that
 * task; the fixture observes the inactive fiber before publication, releases
 * acquired data, and rejects the caller without entering or announcing the
 * Session. On success the effect enters the Session and announces it,
 * yielding a disposer that closes data before detaching. The returned Session
 * accepts appends immediately, and each append publishes `session/event`.
 * When the fiber unloads, the Session publishes `session/disposed` and is
 * removed from `get` and `list`. A close failure during unload is logged
 * through `ctx.logger` and does not prevent the detach.
 *
 * The caller always supplies a branded, descriptive id. The fixture has no
 * counter and never invents `session-<n>` names.
 *
 * Failure never leaves a half-published Session. A provider `create` rejection
 * propagates with nothing acquired. After data was acquired, the returned
 * promise rejects only once rollback and `data.close()` have settled: a
 * `prepare`, `flush`, or caller-unload failure enters nothing, while a
 * throwing `session/created` listener detaches the entry and publishes the
 * paired `session/disposed` before closing. The original failure is rethrown
 * even when close also fails. A backend that already stored the flushed prefix
 * keeps those bytes; the fixture releases the write handle and never deletes
 * stored data.
 * @param ctx - calling Context with `ctx.sessions` and `ctx.sessionData` mounted; it owns the published Session.
 * @param options - explicit strongly named id, seed, header metadata, and inherited cut.
 * @returns the live Session after its creation announcement completed.
 * @throws when `ctx.sessions` or `ctx.sessionData` is not mounted, the calling fiber unloads
 *   before publication, the header or seed is invalid, the provider fails to create, prepare, or
 *   flush the data, or a `session/created` listener vetoes publication.
 */
export async function createLiveSession(ctx: Context, options: LiveSessionOptions): Promise<SessionInterface> {
  const store = ctx.get('sessions')
  if (store === undefined) {
    throw new Error('createLiveSession requires a calling Context with a mounted SessionStore (ctx.sessions)')
  }
  const provider = ctx.get('sessionData')
  if (provider === undefined) {
    throw new Error(
      'createLiveSession requires ctx.sessionData; mount MemorySessionDataService in the calling test setup',
    )
  }
  const id = options.id
  const outcome = Promise.withResolvers<SessionInterface>()
  ctx.effect(async function* () {
    let data: SessionData | undefined
    let detach: (() => void) | undefined
    try {
      const owned = await provider.create(buildSessionHeader(id, options.meta), creationOptions(options))
      data = owned
      assertCallerActive(ctx)
      const session = prepareStoredSession(ctx, owned, { mode: 'create' })
      await owned.flush()
      assertCallerActive(ctx)
      detach = store.enter(session)
      try {
        store.announce(session)
      } catch (error: unknown) {
        detach()
        detach = undefined
        throw error
      }
      outcome.resolve(session)
      yield async () => {
        await owned.close().catch((error: unknown) => {
          // A rejected disposer would skip the detach that follows; log the close failure and keep unwinding.
          ctx.logger.warn(`createLiveSession: closing data for session "${session.id}" failed: ${String(error)}`)
        })
        detach?.()
      }
    } catch (error: unknown) {
      detach?.()
      if (data !== undefined) await closeAfterFailure(data)
      outcome.reject(error)
    }
  }, 'testkit.createLiveSession()')
  return await outcome.promise
}

/** Inputs for {@link replaySessionFixture}: a stored Session log that the caller has already decoded. */
export interface ReplaySessionFixtureOptions {
  /** Restored Session identity; must equal `header.id`. */
  readonly id: SessionId
  /** Decoded events, adopted without copying; independently owned or deeply frozen according to `eventState`. */
  readonly events: readonly SessionEvent[]
  /** Decoded storage metadata, validated and frozen in place. */
  readonly header: SessionHeader
  /** Exact fork-inherited prefix length decoded from storage. */
  readonly inheritedEventCount: SessionLogOffset
  /** Aliasing state the decoding operation guarantees for `events`. */
  readonly eventState: SessionSeedEventState
  /** Interpreters for plugin-owned message changes present in the log. */
  readonly projections?: readonly SessionMessageProjection[]
}

/**
 * Replay an already-decoded log as an independent Session restored with
 * `mode: 'restore'`. This is a read-only fixture over values the test already
 * owns: a storage backend or format-migration test that has decoded a header,
 * events, and their ownership state can observe the Session that adoption
 * yields without a provider round trip. For the real stored-Session path,
 * mount a persistence backend and call `ctx.sessionData.open`; this helper
 * neither opens nor writes storage and never publishes `session/*` events.
 *
 * The {@link MemorySessionDataService.replayDecodedLog} mounted by the calling
 * test validates the decoded values and wraps them as memory data; this helper
 * never constructs an array data implementation, checks the log itself, or
 * keeps a provider of its own. It then calls
 * `Session.fromData(data, { mode: 'restore', projections })`, so
 * inherited-cut validation, adoption or existing deep freezing without
 * copying, surface replay, the durable inherited marker, and the closing
 * resume marker all come from the same code as any restored Session.
 * Construction appends the ordinary
 * `session/end-seed` resume marker unless the decoded log already ends with
 * one. The returned Session accepts in-memory appends like any independent
 * Session; nothing is persisted or published.
 * @param ctx - calling test Context with `MemorySessionDataService` mounted as `ctx.sessionData`.
 * @param options - identity, decoded header and events, inherited cut, aliasing state, and projections.
 * @returns the restored independent Session.
 * @throws when the calling Context has no Memory provider, the header or event envelopes fail
 *   validation, events are not contiguous from seq 0, the inherited cut disagrees with the header
 *   or log, surface replay fails, or a message projection is missing or rejects.
 */
export function replaySessionFixture(ctx: Context, options: ReplaySessionFixtureOptions): SessionInterface {
  if (options.header.id !== options.id) {
    throw new Error(`session header id "${options.header.id}" does not match session id "${options.id}"`)
  }
  const data = memoryDataFor(ctx, 'replaySessionFixture').replayDecodedLog({
    header: options.header,
    events: options.events,
    inheritedEventCount: options.inheritedEventCount,
    eventState: options.eventState,
  })
  return Session.fromData(data, {
    mode: 'restore',
    ...options.projections === undefined ? {} : { projections: options.projections },
  })
}

/** Options for {@link prepareStoredSession}. */
export interface PrepareStoredSessionOptions {
  /** `create` for fresh writable data; `restore` for data opened from storage. */
  readonly mode: 'create' | 'restore'
}

/**
 * Prepare a Store-owned, unentered Session from writable Session data through
 * the calling test Context's mounted Store. This test helper forwards directly
 * to the public `ctx.sessions.prepare` contract and does not flush,
 * enter, announce, or take ownership of `data`; the caller still owns those
 * lifecycle steps and releases the data when preparation or publication fails.
 * @param ctx - calling test Context with `ctx.sessions` mounted.
 * @param data - writable Session data whose id names the Session and that no Session was constructed from.
 * @param options - construction mode forwarded unchanged.
 * @returns the store-owned Session before enter and announce.
 * @throws when `ctx.sessions` is not mounted, a live Session already has the data id, or construction fails.
 */
export function prepareStoredSession(
  ctx: Context,
  data: SessionData,
  options: PrepareStoredSessionOptions,
): SessionInterface {
  return ctx.sessions.prepare(data, options)
}
