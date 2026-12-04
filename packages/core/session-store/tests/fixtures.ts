/** Shared Session fixtures for the store's own engine and lifecycle tests. */
import {
  prepareStoredSession,
  MemorySessionDataService,
  createLiveSession,
  createUnpublishedSession,
  replaySessionFixture,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import { FiberState } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { buildSessionHeader } from '@deepseek-ai/dsh-session'
import type {
  SessionEvent,
  SessionHeader,
  SessionHeaderMeta,
  SessionId,
  SessionLogOffset,
  SessionMessageProjection,
  SessionSeedEventState,
} from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface } from '@deepseek-ai/dsh-session'
import type { SessionData } from '@deepseek-ai/dsh-session-data'
import type { Session } from '@deepseek-ai/dsh-session-store'

/** Borrowed or adopted Session construction inputs. */
export type FixtureLiveOptions =
  | {
    readonly seed?: readonly SessionEvent[]
    readonly inheritedEventCount?: SessionLogOffset
    readonly meta?: SessionHeaderMeta
    readonly eventState?: undefined
  }
  | {
    readonly seed: readonly SessionEvent[]
    readonly inheritedEventCount: SessionLogOffset
    readonly meta: SessionHeader
    readonly eventState: SessionSeedEventState
  }

/**
 * Resolve the Memory provider mounted on the calling test's own Context.
 * @param ctx - calling test Context.
 * @param fixture - fixture name in the precondition error.
 * @returns the mounted Memory Session data service.
 */
export function memoryDataProvider(ctx: Context, fixture: string): MemorySessionDataService {
  const provider = ctx.get('sessionData')
  if (!(provider instanceof MemorySessionDataService)) {
    throw new Error(`${fixture} requires ctx.sessionData mounted as MemorySessionDataService in the calling test setup`)
  }
  return provider
}

function createOptions(
  options: Pick<FixtureLiveOptions, 'seed' | 'inheritedEventCount'>,
): { seed?: readonly SessionEvent[]; inheritedEventCount?: SessionLogOffset } {
  return {
    ...options.seed === undefined ? {} : { seed: options.seed },
    ...options.inheritedEventCount === undefined ? {} : { inheritedEventCount: options.inheritedEventCount },
  }
}

/**
 * Construct an independent create-mode Session through the test's Memory provider.
 * @param ctx - calling test Context with Memory Session data mounted.
 * @param id - Session identity.
 * @param seed - borrowed initial events.
 * @param header - borrowed complete header; synthesized from id when omitted.
 * @param inheritedEventCount - exact fork-inherited prefix length.
 * @param projections - interpreters for plugin-owned message changes.
 * @returns the detached Session.
 */
export async function fixtureSession(
  ctx: Context,
  id: SessionId,
  seed?: readonly SessionEvent[],
  header?: SessionHeader,
  inheritedEventCount?: SessionLogOffset,
  projections?: readonly SessionMessageProjection[],
): Promise<Session> {
  return await createUnpublishedSession(ctx, {
    id,
    ...header === undefined ? {} : { header },
    ...seed === undefined ? {} : { seed },
    ...inheritedEventCount === undefined ? {} : { inheritedEventCount },
    ...projections === undefined ? {} : { projections },
  })
}

/**
 * Restore an independent Session from an already-decoded log through the test's Memory provider.
 * @param ctx - calling test Context with Memory Session data mounted.
 * @param id - Session identity.
 * @param seed - decoded events in their producer-established aliasing state.
 * @param header - decoded storage header.
 * @param inheritedEventCount - exact fork-inherited prefix length.
 * @param eventState - aliasing state guaranteed by the decoder.
 * @param projections - interpreters for plugin-owned message changes.
 * @returns the detached restored Session.
 */
export function fixtureRestored(
  ctx: Context,
  id: SessionId,
  seed: readonly SessionEvent[],
  header: SessionHeader,
  inheritedEventCount: SessionLogOffset,
  eventState: SessionSeedEventState,
  projections?: readonly SessionMessageProjection[],
): SessionInterface {
  return replaySessionFixture(ctx, {
    id,
    events: seed,
    header,
    inheritedEventCount,
    eventState,
    ...projections === undefined ? {} : { projections },
  })
}

function fixtureMode(options: FixtureLiveOptions): 'create' | 'restore' {
  return options.eventState === undefined ? 'create' : 'restore'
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
    throw new Error('fixtureLive cannot publish: the calling fiber unloaded before publication')
  }
}

/** Release data whose publication failed without replacing the primary failure. */
async function closeAfterFailure(data: SessionData): Promise<void> {
  await data.close().catch((_closeError: unknown) => {
    // The construction or rollback failure is the actionable cause; a failing close adds nothing.
  })
}

async function providedData(
  ctx: Context,
  id: SessionId,
  options: FixtureLiveOptions,
  fixture: string,
): Promise<SessionData> {
  const provider = memoryDataProvider(ctx, fixture)
  if (options.eventState === undefined) {
    return await provider.create(buildSessionHeader(id, options.meta), createOptions(options))
  }
  return provider.replayDecodedLog({
    header: options.meta,
    events: options.seed,
    inheritedEventCount: options.inheritedEventCount,
    eventState: options.eventState,
  })
}

/**
 * Construct a store-owned Session without entering it through provider-created data.
 * @param ctx - calling test Context with `ctx.sessions` and Memory Session data mounted.
 * @param id - Session identity.
 * @param options - construction inputs.
 * @returns the unentered Session.
 */
export async function fixturePrepared(
  ctx: Context,
  id: SessionId,
  options: FixtureLiveOptions = {},
): Promise<SessionInterface> {
  const data = await providedData(ctx, id, options, 'fixturePrepared')
  return prepareStoredSession(ctx, data, { mode: fixtureMode(options) })
}

/**
 * Publish restored data through the Store lifecycle owned by the calling Context.
 * @param ctx - calling test Context with `ctx.sessions` mounted.
 * @param data - restored data whose id names the Session.
 * @returns the announced live Session.
 */
async function publishRestored(ctx: Context, data: SessionData): Promise<SessionInterface> {
  const store = ctx.get('sessions')
  if (store === undefined) {
    await closeAfterFailure(data)
    throw new Error('fixtureLive requires a calling Context with a mounted SessionStore (ctx.sessions)')
  }
  const outcome = Promise.withResolvers<SessionInterface>()
  try {
    ctx.effect(async function* () {
      let detach: (() => void) | undefined
      try {
        assertCallerActive(ctx)
        const session = prepareStoredSession(ctx, data, { mode: 'restore' })
        assertCallerActive(ctx)
        await data.flush()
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
          await data.close().catch((error: unknown) => {
            ctx.logger.warn(`fixtureLive: closing data for session "${session.id}" failed: ${String(error)}`)
          })
          detach?.()
        }
      } catch (error: unknown) {
        detach?.()
        await closeAfterFailure(data)
        outcome.reject(error)
      }
    }, 'session-store fixtureLive()')
  } catch (error: unknown) {
    await closeAfterFailure(data)
    throw error
  }
  return await outcome.promise
}

/**
 * Construct and publish a live Session owned by the calling test Context.
 * @param ctx - calling test Context with `ctx.sessions` and Memory Session data mounted.
 * @param id - Session identity.
 * @param options - construction inputs.
 * @returns the announced live Session.
 */
export async function fixtureLive(
  ctx: Context,
  id: SessionId,
  options: FixtureLiveOptions = {},
): Promise<SessionInterface> {
  if (options.eventState === undefined) {
    memoryDataProvider(ctx, 'fixtureLive')
    return await createLiveSession(ctx, {
      id,
      ...options.seed === undefined ? {} : { seed: options.seed },
      ...options.inheritedEventCount === undefined ? {} : { inheritedEventCount: options.inheritedEventCount },
      ...options.meta === undefined ? {} : { meta: options.meta },
    })
  }
  const data = await providedData(ctx, id, options, 'fixtureLive')
  return await publishRestored(ctx, data)
}
