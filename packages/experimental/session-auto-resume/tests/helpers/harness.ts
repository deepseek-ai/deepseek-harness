/** Host auto-resume tests use real Session, Session projection, Agent, and domain storage services with scripted restoration. */
import { Context, FiberState, type Fiber } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { createLiveSession, MemorySessionDataService, unsupportedInbox } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { SessionController } from '@deepseek-ai/dsh-api-session-controller'
import { SessionId, type TurnEndReason } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-session-title'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { expect, vi, type Mock } from 'vitest'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SessionAutoResume, { type Config } from '../../src/index.ts'
import { autoResumeDomain, type RunReport, type RunningMarker } from '../../src/domain.ts'

/** The schema defaults, which the Loader would fill in. */
export const DEFAULT_CONFIG: Config = { policy: 'resume', unsettledPolicy: 'ask', settleMs: 60_000, concurrency: 2, selectionLimit: 10 }

/** The latest Turn of a Session the previous Host process left: still open, or ended with one reason. */
export type LatestTurn = 'open' | TurnEndReason

/** A live Agent stand-in whose `followup` the specs inspect. */
export type LiveAgent = Agent & { readonly followup: Mock<Agent['followup']> }

/**
 * Register a live Agent for one Session.
 * @param ctx - services owning the Session and Agent registries.
 * @param id - Session identity.
 * @param status - Agent status the registry reports.
 * @returns the entered Agent.
 */
export async function liveAgent(ctx: Context, id: string, status: Agent['status'] = 'idle'): Promise<LiveAgent> {
  const sessionId = SessionId(id)
  const session = ctx.sessions.get(sessionId) ?? await createLiveSession(ctx, { id: sessionId })
  const agent = {
    id: session.id, session, ctx: ctx.extend(), options: {}, status, inbox: unsupportedInbox(),
    send() {}, followup: vi.fn(), steer() {}, inject() {}, cancel() {},
    whenIdle: async () => {}, runMaintenance: (operation: (signal: AbortSignal) => unknown) => operation(new AbortController().signal),
  } as never as LiveAgent
  ctx.effect(() => ctx.agents.enter(agent))
  return agent
}

/** Options of {@link harness}. */
export interface HarnessOptions {
  /** Media shared with an earlier or later run. */
  readonly pool?: MemoryMediaPool
  /** Stored markers, by id or with their values, and settle flag written before the service starts. */
  readonly seed?: { readonly running?: readonly string[] | Readonly<Record<string, RunningMarker>>; readonly settled?: boolean }
  /** Sessions in memory before the service starts, by id: the latest Turn each one's log ends with. */
  readonly logs?: Readonly<Record<string, LatestTurn>>
  /** Service configuration. */
  readonly config?: Partial<Config>
  /** Whether `session/flush` acknowledges; true by default. */
  readonly flushed?: boolean
  /** Whether the service must start; false returns its fiber unchecked. */
  readonly expectActive?: boolean
  /** Adjust the scripted services before the service starts. */
  readonly beforeService?: (ctx: Context, scripted: Scripted) => void | Promise<void>
}

/** Scripted restoration. */
export interface Scripted {
  readonly resolveAgent: Mock<SessionController['resolveAgent']>
}

/** The started service and the collaborators a test inspects. */
export interface HarnessRun {
  readonly ctx: Context
  readonly fiber: Fiber
  readonly pool: MemoryMediaPool
  readonly resolveAgent: Scripted['resolveAgent']
  readonly flush: Mock<() => void>
  readonly agents: Map<string, LiveAgent>
  readonly service: SessionAutoResume
}

/**
 * Start the service over real storage and Session projections with scripted restoration.
 * @param options - stored markers, Sessions, service configuration, and hooks before activation.
 * @returns Context, service fiber, storage pool, restoration, and flush spies.
 */
export async function harness(options: HarnessOptions = {}): Promise<HarnessRun> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(Storage)
  const pool = options.pool ?? new MemoryMediaPool()
  const backend = new MemoryStorageBackend(pool)
  ctx.effect(() => ctx.storage.backend.register('fixture', backend))
  const facility = new DomainFacility(ctx, { backend: 'fixture' })
  ctx.effect(() => {
    const unmount = ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    return async () => { await facility.closeAll(); unmount() }
  })
  if (options.seed !== undefined) {
    const domain = await facility.open(autoResumeDomain)
    const running = options.seed.running ?? []
    const markers: Array<[string, RunningMarker]> = Array.isArray(running) ? running.map(id => [id, {}]) : Object.entries(running)
    for (const [id, marker] of markers) await domain.table('running').put(SessionId(id), marker)
    if (options.seed.settled !== undefined) await domain.global.set({ settled: options.seed.settled })
    await domain.close()
  }
  // Appended before the service observes events, as a log the previous Host process wrote.
  for (const [id, last] of Object.entries(options.logs ?? {})) {
    const session = await createLiveSession(ctx, { id: SessionId(id) })
    session.append('turn/start', { turn: 1 })
    if (last !== 'open') session.append('turn/end', { turn: 1, reason: last })
  }
  const agents = new Map<string, LiveAgent>()
  const resolveAgent: Scripted['resolveAgent'] = vi.fn(async (sessionId: SessionId) => {
    const agent = agents.get(sessionId) ?? await liveAgent(ctx, sessionId)
    agents.set(sessionId, agent)
    return { agent }
  })
  ctx.provide('sessionController', { resolveAgent } as never)
  ctx.provide('typert', {} as never)
  const flush = vi.fn(() => {})
  if (options.flushed !== false) ctx.on('session/flush', flush)
  await options.beforeService?.(ctx, { resolveAgent })
  const fiber = ctx.plugin(SessionAutoResume, { ...DEFAULT_CONFIG, ...options.config })
  if (options.expectActive !== false) {
    await fiber.await()
    expect(fiber.state).toBe(FiberState.ACTIVE)
  }
  return {
    ctx, fiber, pool, resolveAgent, flush, agents,
    get service(): SessionAutoResume { return ctx.sessionAutoResume },
  }
}

/** Stored domain state read through a fresh facility. */
export interface StoredState {
  readonly running: string[]
  readonly settled: boolean
  readonly markers: Record<string, RunningMarker>
  readonly runs: Record<string, RunReport>
}

/**
 * Read the stored domain state through a fresh facility over the same pool.
 * @param pool - media shared with the service under test.
 * @returns stored marker ids, marker values, reports, and the settle flag.
 */
export async function stored(pool: MemoryMediaPool): Promise<StoredState> {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.effect(() => ctx.storage.backend.register('fixture', new MemoryStorageBackend(pool)))
  const facility = new DomainFacility(ctx, { backend: 'fixture' })
  try {
    const domain = await facility.open(autoResumeDomain)
    const markers: Record<string, RunningMarker> = Object.fromEntries(domain.table('running').entries())
    const runs: Record<string, RunReport> = Object.fromEntries(domain.table('runs').entries())
    const value = { running: Object.keys(markers), settled: domain.global.get().settled, markers, runs }
    await domain.close()
    return value
  } finally {
    await facility.closeAll()
    await ctx.fiber.dispose()
  }
}
