import { checkpointRowsOf, createUnpublishedSession, MemorySessionDataService, unsupportedModel, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { describe, expect, expectTypeOf, it, onTestFinished, vi } from 'vitest'
import { Context, Service, symbols } from '@deepseek-ai/cordis'
import { buildSessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionData } from '@deepseek-ai/dsh-session-data'
import AgentRegistry, { agentEvents } from '@deepseek-ai/dsh-agent'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'

import type {
  Agent,
  AgentCancelCause,
  AgentFactory,
  AgentStatus,
  AgentStartRequest,
  CreateAgentOptions,
} from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { assertNever } from '@deepseek-ai/dsh-util-values'

/**
 * Create writable full-function Session data through the mounted `sessionData`
 * provider, as a production caller receives it from its own service. The test
 * still owns the data and closes it when the test finishes.
 * @param ctx - context with a `sessionData` provider mounted.
 * @param rawId - identity of the new Session.
 * @returns the flushed data.
 */
async function serviceData(ctx: Context, rawId: string): Promise<SessionData> {
  const id = brandString<SessionId>(rawId)
  const data = await ctx.sessionData.create(buildSessionHeader(id))
  await data.flush()
  onTestFinished(() => data.close())
  return data
}

async function stubAgent(ctx: Context, rawId: string, overrides: Partial<Agent> = {}): Promise<Agent> {
  const id = brandString<SessionId>(rawId)
  const session = overrides.session ?? await createUnpublishedSession(ctx, { id })
  const agentCtx = overrides.ctx ?? new Context()
  const agent: Agent = {
    id,
    options: {},
    session,
    model: unsupportedModel(),
    inbox: {
      nextTurn: [], nextStep: [],
    } as never,
    status: 'idle',
    ctx: agentCtx,
    send: () => {},
    followup: () => {},
    wake: () => {},
    steer: () => ({ outcome: Promise.resolve({ status: 'rejected' as const }) }),
    inject: () => {},
    cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
    ...overrides,
  }
  return agent
}

describe('AgentRegistry', () => {
  it('waits for its projection owner and reads turn positions without a loop', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const fiber = ctx.plugin(AgentRegistry)
    expect(ctx.get('agents')).toBeUndefined()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await fiber
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('turn-positions') })
    expect(ctx.agents.turnBoundaryOf(session)).toEqual({
      openTurnStartSeq: null, lastStepStartSeq: null, lastStepBoundary: null, lastTurn: 0,
    })
    const turn = session.append('turn/start', { turn: 3 })
    const step = session.append('step/start', { turn: 3, step: 1 })
    expect(ctx.agents.turnBoundaryOf(session)).toEqual({
      openTurnStartSeq: turn.seq, lastStepStartSeq: step.seq,
      lastStepBoundary: { kind: 'start', seq: step.seq }, lastTurn: 3,
    })
    session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
    expect(ctx.agents.turnBoundaryOf(session)).toMatchObject({ openTurnStartSeq: null, lastTurn: 3 })
    const row = checkpointRowsOf(ctx, session).turnBoundary
    expect(row).toBeDefined()
    await fiber.dispose()
    session.append('turn/start', { turn: 4 })
    // The released unit keeps its last row and folds no event after the unload.
    expect(checkpointRowsOf(ctx, session)).toHaveProperty('turnBoundary', row)
    expect(checkpointRowsOf(ctx, await createUnpublishedSession(ctx, { id: brandString<SessionId>('turn-positions-after-unload') }))).not.toHaveProperty('turnBoundary')
  })

  it('contributes Agent lookup and scoped Context providers while Typert is live', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    const agentFiber = ctx.plugin(AgentRegistry)
    await agentFiber
    await ctx.plugin(TypertRegistry)
    const agent = await stubAgent(ctx, 'remote-agent')
    const disposeAgent = await registerTestAgent(ctx, agent)

    const lookup = ctx.typert.lookups.get('agent')
    expect(lookup).toMatchObject({
      parameter: 'agent',
      wire: 'agentId',
      resource: 'session',
      hostTypeSymbol: '@deepseek-ai/dsh-agent#Agent',
      wireTypeSymbol: '@deepseek-ai/dsh-session/types#SessionId',
    })
    expect(lookup?.resolve(agent.id)).toBe(agent)
    const context = ctx.typert.contexts.getHost('agent')
    expect(context).toMatchObject({ wire: 'agentId', resource: 'session' })
    expect(context?.resolve(agent.id)).toBe(agent.ctx)

    await disposeAgent()
    expect(lookup?.resolve(agent.id)).toBeUndefined()
    await agentFiber.dispose()
    expect(ctx.typert.lookups.get('agent')).toBeUndefined()
    expect(ctx.typert.contexts.getHost('agent')).toBeUndefined()
  })

  it('registers exact entries, emits lifecycle events, and unregisters on owner disposal', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const lifecycle: string[] = []
    ctx.on('agent/created', ({ agent }) => void lifecycle.push(`created:${agent.id}`))
    ctx.on('agent/disposed', ({ agent }) => void lifecycle.push(`disposed:${agent.id}`))

    const agent = await stubAgent(ctx, 'a1')
    const dispose = await registerTestAgent(ctx, agent)
    expect(ctx.fiber.getEffects().map(effect => effect.label)).toContain('registerTestAgent()')
    expect(ctx.agents.get(agent.id)).toBe(agent)
    expect(ctx.agents.list()).toEqual([agent])
    await expect(Promise.resolve(registerTestAgent(ctx, await stubAgent(ctx, 'a1')))).rejects.toThrow(/already registered/)

    await dispose()
    expect(ctx.agents.get(agent.id)).toBeUndefined()
    expect(lifecycle).toEqual(['created:a1', 'disposed:a1'])
  })

  it('rejects an agent whose registry and session identities differ', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const agent = await stubAgent(ctx, 'agent-id', { session: await createUnpublishedSession(ctx, { id: brandString<SessionId>('session-id') }) })

    expect(() => ctx.agents.enter(agent))
      .toThrow('agent id "agent-id" does not match session id "session-id"')
    expect(ctx.agents.list()).toEqual([])
  })

  it('rolls an entry back and pairs a partially delivered creation when a listener throws', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const lifecycle: string[] = []
    ctx.on('agent/created', ({ agent }) => void lifecycle.push(`created:${agent.id}`))
    ctx.on('agent/created', () => { throw new Error('creation veto') })
    ctx.on('agent/disposed', ({ agent }) => void lifecycle.push(`disposed:${agent.id}`))

    await expect(Promise.resolve(registerTestAgent(ctx, await stubAgent(ctx, 'vetoed')))).rejects.toThrow('creation veto')
    expect(ctx.agents.get(brandString<SessionId>('vetoed'))).toBeUndefined()
    expect(lifecycle).toEqual(['created:vetoed', 'disposed:vetoed'])
  })

  it('rolls back asynchronous creation rejection and contains every disposal-listener failure', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const warnings: string[] = []
    const heard: string[] = []
    ctx.logger.warn = ((message: unknown) => { warnings.push(String(message)) }) as typeof ctx.logger.warn
    ctx.on('agent/created', () => Promise.reject(new Error('created async')))
    ctx.on('agent/created', () => { heard.push('unreachable') })
    ctx.on('agent/disposed', () => { throw new Error('disposed sync') })
    ctx.on('agent/disposed', () => Promise.reject(new Error('disposed async')) as never)
    ctx.on('agent/disposed', ({ agent }) => void heard.push(agent.id))

    await expect(Promise.resolve(registerTestAgent(ctx, await stubAgent(ctx, 'contained')))).rejects.toThrow('created async')
    await Promise.resolve()

    expect(heard).toEqual(['contained'])
    expect(ctx.agents.list()).toEqual([])
    expect(warnings).toEqual([
      'agent "contained": agent/disposed listener threw: Error: disposed sync',
      'agent "contained": agent/disposed listener rejected: Error: disposed async',
    ])
  })

  it('awaits each creation listener before the next listener and registration completion', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const order: string[] = []
    ctx.on('agent/created', async () => {
      order.push('first:start')
      entered.resolve(undefined)
      await release.promise
      order.push('first:end')
    })
    ctx.on('agent/created', () => { order.push('second') })
    const agent = await stubAgent(ctx, 'serial')
    const registration = registerTestAgent(ctx, agent)
    const ready = Promise.resolve(registration).then(() => { order.push('ready') })
    try {
      await entered.promise
      expect(order).toEqual(['first:start'])
      await expect(ctx.agents.announce(agent, 'startup')).rejects.toThrow('already announced')
      release.resolve(undefined)
      await ready
      expect(order).toEqual(['first:start', 'first:end', 'second', 'ready'])
    } finally {
      release.resolve(undefined)
      await registration()
      await ctx.fiber.dispose()
    }
  })

  it('separates entry from announcement and stale/idempotent detach cannot remove a replacement', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const lifecycle: string[] = []
    ctx.on('agent/created', ({ agent }) => void lifecycle.push(`created:${agent.id}`))
    ctx.on('agent/disposed', ({ agent }) => void lifecycle.push(`disposed:${agent.id}`))

    const first = await stubAgent(ctx, 'split')
    const detachFirst = ctx.agents.enter(first)
    expect(lifecycle).toEqual([])
    await ctx.agents.announce(first, 'startup')
    await expect(ctx.agents.announce(first, 'startup')).rejects.toThrow(/already announced/)
    detachFirst()
    detachFirst()

    const replacement = await stubAgent(ctx, 'split')
    const detachReplacement = ctx.agents.enter(replacement)
    detachFirst()
    expect(ctx.agents.get(replacement.id)).toBe(replacement)
    await expect(ctx.agents.announce(first, 'startup')).rejects.toThrow(/not live/)
    detachReplacement()
    expect(lifecycle).toEqual(['created:split', 'disposed:split'])
  })

  it('defers detach requested by a creation listener until that dispatch unwinds', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const order: string[] = []
    const agent = await stubAgent(ctx, 'reentrant')
    ctx.on('agent/created', () => {
      order.push(`first:${ctx.agents.get(agent.id) === agent}`)
      detach()
      order.push(`after-detach:${ctx.agents.get(agent.id) === agent}`)
    })
    ctx.on('agent/created', () => void order.push(`second:${ctx.agents.get(agent.id) === agent}`))
    ctx.on('agent/disposed', () => void order.push('disposed'))
    const detach = ctx.agents.enter(agent)
    await ctx.agents.announce(agent, 'startup')
    expect(order).toEqual(['first:true', 'after-detach:true', 'second:true', 'disposed'])
    expect(ctx.agents.get(agent.id)).toBeUndefined()
  })
})

describe('agentEvents()', () => {
  it('contains each synchronous throw and returned-promise rejection', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    const warnings: string[] = []
    const heard: string[] = []
    ctx.logger.warn = ((message: unknown) => { warnings.push(String(message)) }) as typeof ctx.logger.warn
    const agent = await stubAgent(ctx, 'event')
    ctx.on('agent/status', () => { throw new Error('sync listener') })
    ctx.on('agent/status', () => Promise.reject(new Error('async listener')) as never)
    ctx.on('agent/status', ({ status }) => void heard.push(status))

    agentEvents(ctx, agent).emit('agent/status', { status: 'running' })
    await Promise.resolve()
    expect(heard).toEqual(['running'])
    expect(warnings).toEqual([
      'agent event "agent/status" listener threw: Error: sync listener',
      'agent event "agent/status" listener rejected: Error: async listener',
    ])
  })

  it('dispatches serial listeners with the fused agent subject', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    const agent = await stubAgent(ctx, 'serial-event')
    const signal = new AbortController().signal
    const heard: Array<{ agent: Agent; turn: number; signal: AbortSignal }> = []
    ctx.on('agent/turn-stopping', async ({ agent: subject, turn, signal: receivedSignal }) => {
      await Promise.resolve()
      heard.push({ agent: subject, turn, signal: receivedSignal })
    })

    await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 3, signal })

    expect(heard).toEqual([{ agent, turn: 3, signal }])
  })

  it('injects the fused subject even when the payload carries a conflicting agent field', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    const agent = await stubAgent(ctx, 'fused-subject')
    const other = await stubAgent(ctx, 'payload-agent')
    const heard: Agent[] = []
    ctx.on('agent/status', ({ agent: subject }) => void heard.push(subject))
    // A structurally acceptable payload may carry an extra `agent` field; the
    // dispatcher's injected subject must win over it.
    const payload: { status: AgentStatus; agent: Agent } = { status: 'running', agent: other }

    agentEvents(ctx, agent).emit('agent/status', payload)

    expect(heard).toEqual([agent])
  })
})

describe('explicit cancellation contract', () => {
  it('exposes the closed typed cancellation cause at the Agent seam', () => {
    expectTypeOf<Parameters<Agent['cancel']>[0]>().toEqualTypeOf<AgentCancelCause>()
  })
})

describe('AgentRegistry factory seam', () => {
  function identity(request: AgentStartRequest): SessionId {
    switch (request.kind) {
      case 'create':
      case 'resume': return request.sessionId
      case 'data': return request.data.header.id
      default: return assertNever(request)
    }
  }

  function stubFactory(ctx: Context) {
    const calls: Array<{ ownerCtx: Context; request: AgentStartRequest }> = []
    const factory: AgentFactory = {
      async start(ownerCtx, request) {
        calls.push({ ownerCtx, request })
        return { agent: await stubAgent(ctx, identity(request)), dispose: () => Promise.resolve() }
      },
    }
    return { factory, calls }
  }

  async function registry() {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const { factory, calls } = stubFactory(ctx)
    ctx.agents.setFactory(factory)
    return { ctx, calls }
  }

  it('requires a single Session source matching the factory request kind', () => {
    type Mixed = { sessionId: SessionId; data: SessionData }
    expectTypeOf<Mixed & { kind: 'create' }>().not.toExtend<AgentStartRequest>()
    expectTypeOf<Mixed & { kind: 'resume' }>().not.toExtend<AgentStartRequest>()
    expectTypeOf<Mixed & { kind: 'data' }>().not.toExtend<AgentStartRequest>()
    expectTypeOf<{ kind: 'resume'; resumeSessionId: SessionId }>().not.toExtend<AgentStartRequest>()
    expectTypeOf<{ sessionId: SessionId }>().not.toExtend<AgentStartRequest>()
  })

  it('assigns a fresh ID for each unnamed Session', async () => {
    const { ctx, calls } = await registry()
    const a = await ctx.agents.create()
    const b = await ctx.agents.create({})
    expect(a.agent.id).not.toBe(b.agent.id)
    expect(calls.map(call => call.request)).toEqual([
      { kind: 'create', sessionId: a.agent.id },
      { kind: 'create', sessionId: b.agent.id },
    ])
    expectTypeOf<keyof CreateAgentOptions>().toEqualTypeOf<'sessionId' | 'meta' | 'agentOptions' | 'setup' | 'signal'>()
  })

  it('preserves inherited setup and live plugin options without forwarding another Session source', async () => {
    const { ctx, calls } = await registry()
    const sessionId = brandString<SessionId>('child')
    const depth = vi.fn(() => 2)
    class Settings {
      readonly maxTokens = 100
      get subagentDepth() { return depth() }
    }
    const agentOptions = new Settings()
    const read = vi.fn(() => agentOptions)
    const setup = vi.fn()
    const data = await serviceData(ctx, 'other')
    class Request {
      readonly data = data
      readonly resumeSessionId = brandString<SessionId>('other')
      get sessionId() { return sessionId }
      get agentOptions() { return read() }
      get setup() { return setup }
    }
    const request = new Request()
    const created = await ctx.agents.create(request)
    expect(created.agent.id).toBe(sessionId)
    expect(read).toHaveBeenCalledOnce()
    expect(depth).not.toHaveBeenCalled()
    expect(calls[0]?.request.agentOptions).toBe(agentOptions)
    expect(calls[0]?.request.setup).toBe(setup)
    expect(calls[0]?.request).not.toHaveProperty('data')
    expect(calls[0]?.request).not.toHaveProperty('resumeSessionId')
  })

  it.each([
    { seed: [{ type: 'turn/start', seq: 0, time: 0, data: { turn: 1 } }] },
    { meta: { cwd: '/work', isSeeded: true } },
    { inheritedEventCount: 1 },
    { parentSource: { sessionId: 'parent', endSeq: 1 } },
  ])('refuses to discard history from a legacy create call with %j', async (fields) => {
    const { ctx, calls } = await registry()
    const request = { sessionId: brandString<SessionId>('old'), ...fields }
    await expect(ctx.agents.create(request)).rejects.toMatchObject({ code: 'AGENT_INVALID_OPTIONS' })
    expect(calls).toHaveLength(0)
  })

  it('accepts empty history and legacy create mode but closes data rejected for restore', async () => {
    const { ctx, calls } = await registry()
    const empty = { meta: { cwd: '/work', isSeeded: false }, seed: [], inheritedEventCount: 0 }
    await ctx.agents.create(empty)
    const data = await serviceData(ctx, 'imported')
    const options = { mode: 'create', agentOptions: { maxTokens: 256 } }
    await ctx.agents.createFromData(data, options)
    expect(calls[1]?.request).toEqual({ kind: 'data', data, agentOptions: options.agentOptions })
    const restore = { ...options, mode: 'restore' }
    const rejected = await serviceData(ctx, 'rejected')
    const close = vi.spyOn(rejected, 'close')
    await expect(ctx.agents.createFromData(rejected, restore))
      .rejects.toMatchObject({ code: 'AGENT_INVALID_OPTIONS', message: expect.stringContaining('ctx.agents.resume') as string })
    expect(close).toHaveBeenCalledOnce()
    expect(calls).toHaveLength(2)
  })

  it.each(['throw', 'reject'])('reports the restore migration when the rejected writer fails to close (%s)', async (failure) => {
    const { ctx, calls } = await registry()
    const data = await serviceData(ctx, 'legacy')
    const close = vi.spyOn(data, 'close')
    const error = new Error('close failed')
    if (failure === 'throw') close.mockImplementationOnce(() => { throw error })
    else close.mockRejectedValueOnce(error)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    const legacy = { mode: 'restore', signal: new AbortController().signal }
    await expect(ctx.agents.createFromData(data, legacy)).rejects.toMatchObject({ code: 'AGENT_INVALID_OPTIONS' })
    expect(close).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('close failed'))
    expect(calls).toHaveLength(0)
  })

  it('requires a factory and delegates through the calling context', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await expect(ctx.agents.create({ sessionId: brandString<SessionId>('s') })).rejects.toThrow(/no agent factory/)
    const rejected = await serviceData(ctx, 'no-factory')
    const close = vi.spyOn(rejected, 'close')
    await expect(ctx.agents.createFromData(rejected)).rejects.toThrow(/no agent factory/)
    expect(close).toHaveBeenCalledOnce()
    const data = await serviceData(ctx, 'data-s')
    const { factory, calls } = stubFactory(ctx)
    ctx.agents.setFactory(factory)

    let callerFiber: Context['fiber'] | undefined
    await ctx.plugin(Object.assign(async (inner: Context) => {
      callerFiber = inner.fiber
      await inner.agents.create({ sessionId: brandString<SessionId>('create-s') })
      await inner.agents.resume({ resumeSessionId: brandString<SessionId>('resume-s') })
      await inner.agents.createFromData(data)
    }, { inject: ['agents'] }))
    expect(calls.map(call => call.ownerCtx.fiber)).toEqual([callerFiber, callerFiber, callerFiber])
    expect(calls.map(call => call.request)).toEqual([
      { kind: 'create', sessionId: 'create-s' },
      { kind: 'resume', sessionId: 'resume-s' },
      { kind: 'data', data },
    ])
  })

  it('rejects a second factory and clears the slot with its owner (HMR)', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const owner = await ctx.plugin(Object.assign((inner: Context) => {
      inner.agents.setFactory(stubFactory(ctx).factory)
      expect(() => inner.agents.setFactory(stubFactory(ctx).factory)).toThrow(/already registered/)
    }, { inject: ['agents'] }))
    await expect(ctx.agents.create({ sessionId: brandString<SessionId>('before-s') })).resolves.toBeDefined()
    await owner.dispose()
    await expect(ctx.agents.create({ sessionId: brandString<SessionId>('after-s') })).rejects.toThrow(/no agent factory/)
  })

  it('canonicalizes an already traced Service before tracing it for the caller', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const states = new WeakMap<object, string[]>()
    class TracedFactory extends Service implements AgentFactory {
      constructor(inner: Context) {
        super(inner, 'tracedFactory')
        states.set(this, [])
      }
      private calls(): string[] {
        const original = (this as unknown as { [symbols.original]?: TracedFactory })[symbols.original] ?? this
        const calls = states.get(original)
        if (calls === undefined) throw new Error('factory receiver was not canonicalized')
        return calls
      }
      async start(_ownerCtx: Context, request: AgentStartRequest) {
        const id = identity(request)
        this.calls().push(id)
        return { agent: await stubAgent(ctx, id), dispose: () => Promise.resolve() }
      }
    }
    await ctx.plugin(TracedFactory)
    const traced = (ctx as Context & { tracedFactory: TracedFactory }).tracedFactory
    ctx.agents.setFactory(traced)
    await ctx.agents.create({ sessionId: brandString<SessionId>('create-s') })
    await ctx.agents.resume({ resumeSessionId: brandString<SessionId>('resume-s') })
    await ctx.agents.createFromData(await serviceData(ctx, 'data-s'))
    const raw = (traced as unknown as { [symbols.original]?: TracedFactory })[symbols.original]
    expect(states.get(raw!)).toEqual(['create-s', 'resume-s', 'data-s'])
  })
})
