/**
 * Concrete agent-loop plugin: creates scoped ReactLoopAgents, publishes them
 * through the agent/session registries, and owns their ordered teardown.
 *
 * @module @deepseek-ai/dsh-agent-loop
 */
import type { Volatile } from '@deepseek-ai/cosmokit'

import { Context, FiberState, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {
  Agent,
  AgentFactory,
  AgentHandle,
  AgentOptions,
  AgentSetup,
  AgentStartRequest,
  SessionStartSource,
  ModelSelectionProjectionState,
} from '@deepseek-ai/dsh-agent'
import { modelSelectionProjectionDefinition } from '@deepseek-ai/dsh-agent'
import type { Session, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionData } from '@deepseek-ai/dsh-session-data'
import { SessionPreparation } from '@deepseek-ai/dsh-session-store'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { ReactLoopAgent } from './agent.ts'
import { inboxProjectionDefinition, type InboxProjectionState } from './inbox.ts'
import { DEFAULT_MAX_PARALLEL_TOOL_CALLS } from './constants.ts'
import type {} from './runtime-context.ts'

/** Fiber states that cannot own or serve a new lifecycle. */
const INACTIVE_STATES: ReadonlySet<FiberState> = new Set([
  FiberState.UNLOADING,
  FiberState.DISPOSED,
  FiberState.FAILED,
])

/** Re-throw one collected failure as itself, or several as one `AggregateError`. */
function throwCollectedFailures(failures: readonly unknown[], message: string): void {
  if (failures.length === 1) throw failures[0]
  if (failures.length > 1) throw new AggregateError(failures, message)
}

/** Factory-level ownership: live agent teardowns plus in-flight public create/resume work. */
class FactoryOwnership {
  private accepting = true
  private readonly teardown = new AbortController()
  private readonly liveAgents = new Set<() => Promise<void>>()
  private pendingWrappers = new Set<Promise<void>>()

  constructor(private readonly fiber: Context['fiber']) {}

  /** Aborts (reason: `agent loop is not active` error) when factory teardown begins. */
  get signal(): AbortSignal {
    return this.teardown.signal
  }

  isActive(): boolean {
    return this.accepting && !INACTIVE_STATES.has(this.fiber.state)
  }

  /** Track one live agent's shared teardown until it has run. */
  track(dispose: () => Promise<void>): () => void {
    this.liveAgents.add(dispose)
    return () => { this.liveAgents.delete(dispose) }
  }

  /** Join one public create/resume continuation; factory dispose awaits its settlement. */
  trackWrapper(job: Promise<unknown>): void {
    const settled = job.then(() => undefined, () => undefined)
    this.pendingWrappers.add(settled)
    const forget = () => { this.pendingWrappers.delete(settled) }
    void settled.then(forget, forget)
  }

  async dispose(): Promise<void> {
    this.accepting = false
    this.teardown.abort(new Error('agent loop is not active'))
    const settlements = await Promise.allSettled([
      ...[...this.liveAgents].map(dispose => dispose()),
      ...this.pendingWrappers,
    ])
    const failures: unknown[] = []
    for (const result of settlements) {
      if (result.status === 'rejected') failures.push(result.reason)
    }
    throwCollectedFailures(failures, 'agent loop disposal failed')
  }
}

/** Preserve the caller's Error or retain a non-Error cancellation reason as its cause. */
function creationAborted(id: SessionId, reason: unknown): Error {
  if (reason instanceof Error) return reason
  const message = `agent "${id}" creation aborted`
  return /* plain-error: callers expect an Error for cancellation. */ new Error(message, { cause: reason })
}

/** Await `operation`, or throw the signal's reason as soon as it aborts. */
async function raceAbort<T>(operation: PromiseLike<T> | T, signal: AbortSignal, id: SessionId): Promise<T> {
  if (signal.aborted) throw creationAborted(id, signal.reason)
  const aborted = Promise.withResolvers<never>()
  const listener = (): void => { aborted.reject(creationAborted(id, signal.reason)) }
  signal.addEventListener('abort', listener, { once: true })
  try {
    return await Promise.race([Promise.resolve(operation), aborted.promise])
  } finally {
    signal.removeEventListener('abort', listener)
  }
}

/** Report a failed writer release without replacing the startup error. */
async function closeWriter(ctx: Context, data: SessionData): Promise<void> {
  try {
    await data.close()
  } catch (error: unknown) {
    ctx.logger.warn(`Failed to close Session "${data.header.id}" after Agent startup failed: ${String(error)}`)
  }
}

/** Reject an output-token cap that cannot be represented exactly on the request wire. */
function assertAgentOptions(options: AgentOptions): void {
  if (options.maxTokens !== undefined
    && (!Number.isSafeInteger(options.maxTokens) || options.maxTokens <= 0)) {
    throw new TypeError('agent maxTokens must be a positive safe integer')
  }
}

/** Acquired Session resources and composition inputs for one Agent initialization. */
interface AgentInitializationOptions {
  readonly session: Session
  readonly agentOptions: AgentOptions
  readonly source: SessionStartSource
  readonly data: SessionData
  readonly setup?: AgentSetup | undefined
  readonly signal?: AbortSignal | undefined
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    agentLoop: AgentLoop
  }
}

export { DEFAULT_MAX_PARALLEL_TOOL_CALLS }

/** Agent-loop plugin configuration. */
export interface Config {
  /**
   * Maximum parallel-safe calls in flight per agent step. `1` is serial;
   * omission defaults to {@link DEFAULT_MAX_PARALLEL_TOOL_CALLS}.
   */
  maxParallelToolCalls: Volatile<number>
  /**
   * Ignored at startup. Falsy values and empty arrays are silent. Other values produce one warning per load.
   * @deprecated Create and resume Agents through `ctx.agents`.
   */
  agents?: unknown
}

const profileConfig = z.object({
  maxParallelToolCalls: z.number().step(1).min(1).default(DEFAULT_MAX_PARALLEL_TOOL_CALLS).volatile(),
  agents: z.any<unknown>().description('Deprecated and ignored. Create and resume Agents through ctx.agents.'),
})

/** Concrete agent driver service that registers its creation factory on `ctx.agents`. */
export class AgentLoop extends Service {
  static inject = ['agents', 'sessions', 'llm', 'tools', 'systemPrompt', 'sessionProjections', 'sessionData']

  /** Runtime schema for the parallel-call budget and the deprecated startup configuration. */
  static Config: z<{ maxParallelToolCalls?: number; agents?: unknown }, Config> = profileConfig

  /** Validated configuration owned by the agent-loop service. */
  readonly config: Config
  private readonly ownership: FactoryOwnership
  /** Plain holder prevents Cordis from re-tracing the factory's dependency context through a caller shadow. */
  private readonly runtime: { ctx: Context }
  private readonly factory: AgentFactory = {
    start: (ownerCtx, request) => {
      const published = this.startAgent(ownerCtx, request)
      this.ownership.trackWrapper(published)
      return published
    },
  }
  private modelProjectionHandle!: ProjectionHandle<ModelSelectionProjectionState>
  private inboxProjectionHandle!: ProjectionHandle<InboxProjectionState>

  constructor(ctx: Context, config: Config)
  constructor(ctx: Context, { agents, maxParallelToolCalls }: ReturnType<typeof profileConfig>) {
    super(ctx, 'agentLoop')

    if (agents && (!Array.isArray(agents) || agents.length > 0)) {
      ctx.logger.warn('agent-loop.agents is deprecated and ignored. Create and resume Agents through ctx.agents.')
    }
    this.config = { maxParallelToolCalls }
    this.ownership = new FactoryOwnership(ctx.fiber)
    this.runtime = { ctx }
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.runtime.ctx
    const ownership = this.ownership
    // Agent projections remain readable until teardown finishes.
    ctx.effect(() => () => ownership.dispose(), 'agentLoop.transactions()')
    this.modelProjectionHandle = await ctx.sessionProjections.register(modelSelectionProjectionDefinition)
    this.inboxProjectionHandle = await ctx.sessionProjections.register(inboxProjectionDefinition)
    ctx.effect(() => ctx.agents.setFactory(this.factory), 'agentLoop.setFactory()')
    ctx.systemPrompt.variable('provider', context => context.modelSelection?.provider ?? context.agent?.options.provider)
    ctx.systemPrompt.variable('model', context => context.modelSelection?.model ?? context.agent?.options.model)
  }

  /**
   * Own initialization and teardown from an acquired Session to a published Agent.
   * Registers factory teardown and caller cancellation before constructing the scope.
   * Failed initialization drains cleanup while retaining stored events and inbox input.
   * @param ownerCtx - caller context that owns the Agent lifecycle.
   * @param options - acquired Session and its data, loop options, start source, setup, and cancellation.
   * @returns the initialized Agent and its shared disposer.
   */
  private async initializeAgent(
    ownerCtx: Context,
    options: AgentInitializationOptions,
  ): Promise<AgentHandle> {
    const { session, agentOptions, source, data, setup, signal: callerSignal } = options
    const id = session.id
    const loopCtx = this.runtime.ctx

    // The caller's signal governs creation. Owner disposal and factory
    // shutdown can end the Agent's lifetime both during and after creation.
    const abort = new AbortController()
    const onCallerAbort = (): void => {
      abort.abort(creationAborted(id, callerSignal?.reason))
    }
    const onFactoryTeardown = (): void => { abort.abort(this.ownership.signal.reason) }
    callerSignal?.addEventListener('abort', onCallerAbort, { once: true })
    this.ownership.signal.addEventListener('abort', onFactoryTeardown, { once: true })

    let machine: ReactLoopAgent | undefined
    let detachSession: (() => void) | undefined
    let detachAgent: (() => void) | undefined
    let disposing: Promise<void> | undefined
    let publication: ReturnType<typeof Promise.withResolvers<void>> | undefined
    let ready = false
    const machineReady = Promise.withResolvers<void>()
    // Reverse teardown, memoized so every racing owner awaits one quiescence:
    // stop the machine, unwind the scope, drain and close the session's write
    // path, leave the registries, release bookkeeping.
    const teardown = (): Promise<void> => (disposing ??= (async () => {
      abort.abort(new Error(this.ownership.isActive()
        ? `agent "${id}" lifecycle disposed`
        : 'agent loop is not active'))
      callerSignal?.removeEventListener('abort', onCallerAbort)
      this.ownership.signal.removeEventListener('abort', onFactoryTeardown)
      // Teardown failures are collected, never swallowed: registry, scope,
      // and ownership cleanup always run to quiescence, then the memoized
      // disposal rejects with what failed so every racing owner observes it.
      const failures: unknown[] = []
      try {
        // Creation listeners retain the session and scope through their awaits.
        if (publication !== undefined) await publication.promise
        // Disposal IS a disposed-cause cancel followed by quiescence. New work
        // sent after this point is the sender's bug — the registries are about
        // to drop the agent, so nothing should still hold it.
        /* v8 ignore next -- Cordis effect teardown waits for synchronous setup before observing the machine slot. */
        if (machine === undefined) await machineReady.promise
        /* v8 ignore next -- setup failure untracks this disposer before resolving without a machine. */
        if (machine !== undefined) {
          try {
            machine.cancel({ kind: 'disposed' }, { keepInbox: !ready })
          } catch (error: unknown) {
            failures.push(error)
          }
          // A failed queue write must not release resources underneath work.
          await machine.whenIdle()
        }
      } catch (error: unknown) {
        failures.push(error)
      }
      try {
        await machine?.scope.dispose()
      } catch (error: unknown) {
        failures.push(error)
      }
      // Close drains events already routed into the handle. The backend's
      // live-event listeners must stay mounted through driver shutdown to
      // receive all closing events. A failed final drain is retained here
      // rather than logged away.
      try {
        await data.close()
      } catch (error: unknown) {
        failures.push(error)
      }
      try {
        detachAgent?.()
        detachSession?.()
      } finally {
        untrack()
      }
      throwCollectedFailures(failures, `agent "${id}" disposal failed`)
    })())
    let unfollowScope: (() => Promise<void> | void) | undefined
    let unfollowOwner: () => Promise<void> | void
    const dispose = async (): Promise<void> => {
      try {
        await teardown()
      } finally {
        await Promise.all([unfollowOwner(), unfollowScope?.()])
      }
    }
    const untrack = this.ownership.track(dispose)
    try {
      assertAgentOptions(agentOptions)
      ownerCtx.fiber.assertActive()
      if (!this.ownership.isActive()) throw new Error('agent loop is not active')
      if (callerSignal?.aborted) throw creationAborted(id, callerSignal.reason)
      const lastTurn = loopCtx.agents.turnBoundaryOf(session).lastTurn
      const projections = {
        modelSelection: this.modelProjectionHandle.readerFor(session),
        inbox: this.inboxProjectionHandle.readerFor(session),
      }
      unfollowOwner = ownerCtx.effect(function* () {
        const created = machine = new ReactLoopAgent(
          loopCtx, id, agentOptions, session,
          projections,
          lastTurn, abort.signal,
        )
        machineReady.resolve()
        // Adopt the scope on its original fiber so it cannot unload before teardown.
        // A loop already unloading during minting owns the provisional scope itself.
        if (!INACTIVE_STATES.has(loopCtx.fiber.state)) {
          unfollowScope = loopCtx.effect(function* () {
            yield created.scope.rawDispose
            yield () => teardown()
          }, `agentLoop.scope(${id})`)
        }
        yield async () => {
          abort.abort(new Error(`agent "${id}" setup aborted: owner disposed during setup`))
          try {
            await teardown()
          } finally {
            await unfollowScope?.()
          }
        }
      }, `agentLoop.lifecycle(${id})`)
    } catch (error: unknown) {
      machineReady.resolve()
      untrack()
      callerSignal?.removeEventListener('abort', onCallerAbort)
      this.ownership.signal.removeEventListener('abort', onFactoryTeardown)
      await closeWriter(loopCtx, data)
      throw error
    }

    const assertLive = (): void => {
      if (!abort.signal.aborted) return
      // Every fused abort source carries an Error reason: onCallerAbort and
      // raceAbort wrap non-Error caller reasons, and the factory/lifecycle
      // owners abort with constructed Errors.
      /* v8 ignore next -- unreachable String() arm, see above */
      throw abort.signal.reason instanceof Error ? abort.signal.reason : new Error(String(abort.signal.reason))
    }
    try {
      /* v8 ignore next -- a synchronous effect exhausts the generator before returning */
      if (machine === undefined) throw new Error(`agent "${id}" lifecycle did not construct its driver`)
      const agent = machine
      assertLive()

      return await agent.runMaintenance(async () => {
        publication = Promise.withResolvers<void>()
        try {
          assertLive()
          await data.flush()
          assertLive()
          detachSession = agent.ctx.sessions.enter(session)
          agent.ctx.sessions.announce(session)
          assertLive()
          // Writes are open after announce; a fresh Session holds no interrupted claim.
          agent.inbox.restoreInterrupted()
          assertLive()
          const setupCommit = await raceAbort(setup?.(agent.ctx, agent), abort.signal, id)
          assertLive()
          setupCommit?.commit()
          assertLive()
          // The mounted backend routes announced live events into the active
          // write handle by session id; the loop only owns the handle itself.
          detachAgent = loopCtx.agents.enter(agent)
          await loopCtx.agents.announce(agent, source, abort.signal)
          assertLive()
          ready = true
          callerSignal?.removeEventListener('abort', onCallerAbort)
          return { agent, dispose }
        } catch (error: unknown) {
          // Failed initialization must not release queued input into a new turn.
          agent.cancel({ kind: 'disposed' }, { keepInbox: true })
          throw error
        } finally {
          publication.resolve()
          publication = undefined
        }
      })
    } catch (error: unknown) {
      await dispose().catch((_disposeError: unknown) => {
        // Initialization failure remains primary after cleanup reaches quiescence.
      })
      throw error
    }
  }

  /**
   * Create an agent and session under one caller-supplied identity, owned by
   * the accessing fiber. Delegates to `ctx.agents.create()`. When a persistence
   * backend is mounted, the session's durable identity is stored
   * before publication.
   * @param id - shared agent/session identity.
   * @param options - concrete loop options.
   * @param meta - optional fresh-session workspace metadata.
   * @returns the published running agent.
   */
  async create(id: SessionId, options: AgentOptions = {}, meta: Pick<SessionHeader, 'cwd'> = {}): Promise<Agent> {
    return (await this.ctx.agents.create({ sessionId: id, agentOptions: options, meta })).agent
  }

  /** Forward caller, owner and factory cancellation until the data service hands over a writer. */
  private async acquireSessionData(
    ownerCtx: Context,
    request: Exclude<AgentStartRequest, { kind: 'data' }>,
  ): Promise<SessionData> {
    const { ctx } = this.runtime
    const { sessionId, signal } = request
    if (request.kind === 'resume' && ctx.get('sessionPersistence') === undefined) {
      throw new Error('cannot resume: session persistence is not configured (load a dsh-session-persistence backend)')
    }
    const ownerAbort = new AbortController()
    const fused = AbortSignal.any([
      ...signal === undefined ? [] : [signal],
      ownerAbort.signal,
      this.ownership.signal,
    ])
    let acquiring = true
    const unfollowOwner = ownerCtx.effect(() => () => {
      if (acquiring) {
        ownerAbort.abort(/* plain-error: owner disposal cancels acquisition. */ new Error(`agent "${sessionId}" setup aborted: owner disposed during setup`))
      }
    }, 'agentLoop.acquire()')
    try {
      fused.throwIfAborted()
      if (request.kind === 'resume') return await ctx.sessionData.open(sessionId, { mode: 'write', signal: fused })
      return await ctx.sessionData.create(sessionId, { ...request.meta }, { signal: fused })
    } catch (error) {
      if (fused.aborted && error === fused.reason) throw creationAborted(sessionId, error)
      throw error
    } finally {
      acquiring = false
      await unfollowOwner()
    }
  }

  /** Own the writer through Session preparation, then transfer it to the Agent lifecycle. */
  private async startAgent(ownerCtx: Context, request: AgentStartRequest): Promise<AgentHandle> {
    const { ctx } = this.runtime
    const { signal, setup, agentOptions = {} } = request
    const resume = request.kind === 'resume'
    let data: SessionData | undefined = request.kind === 'data' ? request.data : await this.acquireSessionData(ownerCtx, request)
    try {
      if (signal?.aborted) throw creationAborted(data.header.id, signal.reason)
      using preparation = SessionPreparation.create(ctx.sessions.prepare(data, { mode: resume ? 'restore' : 'create' }))
      if (resume) await data.flush()
      const owned = data
      data = undefined // initializeAgent owns rollback and teardown from here.
      return await this.initializeAgent(ownerCtx, {
        session: preparation.session,
        data: owned,
        agentOptions,
        setup,
        signal,
        source: resume ? 'resume' : 'startup',
      })
    } finally {
      if (data) await closeWriter(ctx, data)
    }
  }
}

export default AgentLoop
