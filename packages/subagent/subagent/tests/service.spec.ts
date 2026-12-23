/* oxlint-disable typescript/no-unsafe-assignment -- Vitest asymmetric matchers are typed as any. */

import { bindSubagentActivation, dropActivation } from './manager-internals.ts'
import { mountWorkingDirectoryFixture } from './working-directory-fixture.ts'
import { describe, expect, expectTypeOf, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { AgentModel, modelSelectionProjectionDefinition, type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { MemorySessionDataService, createUnpublishedSession, mountAgentLoopTestDependencies, unsupportedInbox, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'

import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError, type ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { carrierKeyOf } from '@deepseek-ai/dsh-scope'
import SubagentRuntime, {
  foldSubagentDescriptor,
  snapshotSubagentDescriptor,
  SUBAGENT_DESCRIPTOR_VERSION,
  SubagentError,
  assertSubagentMaxDepth,
  type SubagentCapabilities,
  type SubagentActivation,
  type SubagentActivationSpec,
  type SubagentProvider,
  type SubagentResult,
  type SubagentRun,
  type SubagentRunEndInfo,
  type SubagentStartRequest,
} from '@deepseek-ai/dsh-subagent'
import { type SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'

function fakeParent(id = 'parent-1'): Agent {
  return { id: brandString<SessionId>(id) } as Agent
}

const ALL_CAPS: SubagentCapabilities = {
  agentOptions: true, agentPreset: true,
  depthLimit: true,
}
const NO_CAPS: SubagentCapabilities = {
  agentOptions: false, agentPreset: false,
  depthLimit: false,
}

function baseRequest(overrides: Partial<SubagentStartRequest> = {}): SubagentStartRequest {
  return {
    prompt: [{ type: 'text', text: 'do a thing' }],
    parent: fakeParent(),
    signal: new AbortController().signal,
    ...overrides,
  }
}

class StubProvider implements SubagentProvider {
  readonly inheritsParentContext = false
  startCount = 0
  lastRequest: SubagentStartRequest | undefined

  constructor(
    readonly name: string,
    readonly capabilities: SubagentCapabilities = ALL_CAPS,
    private readonly outcome: SubagentResult = {
      output: [{ type: 'text', text: 'ok' }],
      stopReason: 'completed',
    },
  ) {}

  async start(request: SubagentStartRequest): Promise<SubagentRun> {
    this.startCount += 1
    this.lastRequest = request
    return {
      id: brandString<SessionId>(`child:${this.name}:${request.parent.id}`),
      result: Promise.resolve(this.outcome),
      async dispose() {},
    }
  }
}

const contexts = new WeakMap<SubagentRuntime, Context>()

async function service(withAgents = true): Promise<{ ctx: Context; subagents: SubagentRuntime }> {
  const ctx = new Context()
  if (withAgents) {
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, {})
  } else {
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)

  }
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime)
  const subagents = ctx.subagents
  contexts.set(subagents, ctx)
  onTestFinished(() => ctx.fiber.dispose())
  return { ctx, subagents }
}

/** Start through the managed API with a real parent owned by the fixture. */
async function start(subagents: SubagentRuntime, provider: string, request: SubagentStartRequest, delivery: 'parent' | 'caller' = 'caller'): Promise<SubagentActivation> {
  const ctx = contexts.get(subagents)!
  const parent = ctx.agents.get(request.parent.id)
    ?? (await ctx.agents.create({ sessionId: request.parent.id })).agent
  const { label, signal, ...options } = request
  return subagents.startActivation({
    provider, label: label ?? provider, ...options, parent, signal, delivery,
  })
}

describe('SubagentRuntime', () => {
  it('resolves Activation roots only for exact live child and root instances', async () => {
    const { ctx, subagents } = await service()
    const root = await ctx.agents.create({ sessionId: brandString<SessionId>('lineage-root') })
    const child = await ctx.agents.create({ sessionId: brandString<SessionId>('lineage-child'), meta: { origin: 'subagent' } })
    const fork = await ctx.agents.create({ sessionId: brandString<SessionId>('ordinary-fork'), meta: { parentSession: root.agent.id } })
    expect(() => subagents.rootOf(child.agent)).toThrow('agent has no active runtime owner')
    expect(subagents.rootOf(fork.agent)).toBe(fork.agent)
    bindSubagentActivation(ctx, child.agent, root.agent)
    expect(subagents.rootOf(child.agent)).toBe(root.agent)
    expect(() => subagents.rootOf({ ...child.agent })).toThrow('exact live caller')
    await root.dispose()
    const replacementRoot = await ctx.agents.create({ sessionId: root.agent.id })
    expect(() => subagents.rootOf(child.agent)).toThrow('agent has no active runtime owner')
    await child.dispose()
    const replacementChild = await ctx.agents.create({ sessionId: child.agent.id, meta: { origin: 'subagent' } })
    expect(() => subagents.rootOf(child.agent)).toThrow('exact live caller')
    expect(() => subagents.rootOf(replacementChild.agent)).toThrow('agent has no active runtime owner')
    bindSubagentActivation(ctx, replacementChild.agent, replacementRoot.agent)
    expect(subagents.rootOf(replacementChild.agent)).toBe(replacementRoot.agent)
  })

  it.each([
    ['external', 'removed'], ['external', 'external'], ['external', 'local'],
    ['local', 'removed'], ['local', 'external'], ['local', 'local'],
  ] as const)('rejects a %s provider changed to %s during directory resolution', async (kind, replacementKind) => {
    const { ctx, subagents } = await service()
    const external = new StubProvider('changing')
    const provider: SubagentProvider = kind === 'external' ? external : {
      name: 'changing', inheritsParentContext: false, capabilities: ALL_CAPS, continuable: true,
    }
    const unregister = subagents.registerProvider(provider)
    const parent = await ctx.agents.create({
      sessionId: brandString<SessionId>('provider-owner'), agentOptions: { provider: 'mock', model: 'mock' },
    })
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const ensure = ctx.workingDirectory.ensure.bind(ctx.workingDirectory)
    const directory = vi.spyOn(ctx.workingDirectory, 'ensure').mockImplementation(async (...args) => {
      entered.resolve(undefined)
      await release.promise
      return ensure(...args)
    })
    const replacement = new StubProvider('changing')
    const pending = subagents.startActivation({
      ...baseRequest(), provider: 'changing', parent: parent.agent, label: 'changing', delivery: 'caller',
    })
    const rejection = expect(pending).rejects.toMatchObject({ code: 'PROVIDER_CHANGED' })
    try {
      await entered.promise
      unregister()
      if (replacementKind !== 'removed') subagents.registerProvider(replacementKind === 'external' ? replacement : {
        name: 'changing', inheritsParentContext: false, capabilities: ALL_CAPS, continuable: true,
      })
      release.resolve(undefined)
      await rejection
      expect(external.startCount).toBe(0)
      expect(replacement.startCount).toBe(0)
      expect(ctx.agents.list()).toEqual([parent.agent])
      await expect(subagents.waitForTreeWork(parent.agent)).resolves.toBe(false)
    } finally {
      release.resolve(undefined)
      await Promise.allSettled([pending])
      directory.mockRestore()
    }
  })

  it('has no owned child work before the Agent service is mounted', async () => {
    const { subagents } = await service(false)
    await expect(subagents.waitForTreeWork(fakeParent())).resolves.toBe(false)
  })

  it('releases its catalog projection binding with the service fiber', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)

    await mountWorkingDirectoryFixture(ctx)
    const fiber = await ctx.plugin(SubagentRuntime)
    const parent = await createUnpublishedSession(ctx, { id: brandString<SessionId>('catalog-parent') })
    parent.append('subagent/catalog', {
      version: 0,
      childId: brandString<SessionId>('catalog-child'),
      childCreatedAt: 1,
      mode: 'one-shot',
    })
    expect(ctx.sessionProjections.getProjections(parent).values.subagentCatalog).toHaveLength(1)

    await fiber.dispose()

    expect(ctx.sessionProjections.getProjections(parent).values.subagentCatalog).toBeUndefined()
  })

  it('registers, looks up, starts, and removes providers', async () => {
    const { ctx, subagents } = await service()
    const added: string[] = []
    const removed: string[] = []
    ctx.on('subagent/provider-added', provider => void added.push(provider.name))
    ctx.on('subagent/provider-removed', name => void removed.push(name))
    const provider = new StubProvider('alpha')

    const dispose = subagents.registerProvider(provider)
    expect(subagents.getProvider('alpha')).toBe(provider)
    const run = await start(subagents, 'alpha', baseRequest())
    await expect(run.result).resolves.toMatchObject({ stopReason: 'completed' })
    expect(provider.startCount).toBe(1)

    dispose()
    expect(added).toEqual(['alpha'])
    expect(removed).toEqual(['alpha'])
    expect(subagents.getProvider('alpha')).toBeUndefined()
  })

  it('rolls registration back when provider-added throws', async () => {
    const { ctx, subagents } = await service()
    ctx.on('subagent/provider-added', () => { throw new Error('added boom') })
    expect(() => { subagents.registerProvider(new StubProvider('alpha')) }).toThrow(expect.objectContaining({
      errors: expect.arrayContaining([expect.objectContaining({ message: expect.stringContaining('added boom') })]),
    }))
    expect(subagents.getProvider('alpha')).toBeUndefined()
  })

  it('rejects duplicate and absent provider names with typed errors', async () => {
    const { subagents } = await service()
    subagents.registerProvider(new StubProvider('dup'))
    expect(() => { subagents.registerProvider(new StubProvider('dup')) })
      .toThrow(expect.objectContaining({ code: 'DUPLICATE_PROVIDER' }))
    await expect(start(subagents, 'missing', baseRequest()))
      .rejects.toMatchObject({ code: 'NO_PROVIDER' })
  })

  it('forwards external execution options and exposes no provider continuation operations', async () => {
    const { subagents } = await service()
    const provider = new StubProvider('one-shot')
    subagents.registerProvider(provider)
    const request = baseRequest()
    await start(subagents, 'one-shot', request)

    expect(provider.lastRequest).toEqual({
      ...request,
      cwd: process.cwd(),
      label: 'one-shot',
      parent: provider.lastRequest!.parent,
      signal: provider.lastRequest!.signal,
    })
    expect(provider.lastRequest).not.toBe(request)
    expectTypeOf<Parameters<SubagentRuntime['startActivation']>[0]>().toEqualTypeOf<SubagentActivationSpec>()
    expect('resume' in subagents).toBe(false)
    expect('resume' in provider).toBe(false)
  })

  it('does not expose manager teardown and treats public drains as no-ops when no manager was bound', async () => {
    const { subagents } = await service(false)
    // Without `ctx.agents` no manager exists, so nothing was ever materialized.
    expect('drainContinuable' in subagents).toBe(false)
    await expect(subagents.drainDescendants([])).resolves.toBeUndefined()
  })

  it('treats interrupt as an accepted no-op when no manager was bound', async () => {
    const { subagents } = await service(false)
    // Without a continuation manager no live Activation can exist, so there is
    // nothing to stop and nothing to authorize against.
    expect(() => { subagents.interrupt(brandString<SessionId>('child'), {
      kind: 'user',
    }) }).not.toThrow()
  })

  it('rejects continuable operations when their runtime services are absent', async () => {
    const { subagents } = await service(false)
    await expect(subagents.startActivation({
      delivery: 'parent',
      provider: 'unused',
      label: 'unused child',
      ...baseRequest(),
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: 'NO_PROVIDER' })
    await expect(subagents.sendMessage(
      fakeParent(),
      brandString<SessionId>('child'),
      [{ type: 'text', text: 'hello' }],
      { signal: new AbortController().signal },
    )).rejects.toMatchObject({ code: 'CONTINUATION_UNAVAILABLE' })
  })

  it('keeps a local child selection unchanged when its runtime has no LLM service', async () => {
    const { ctx, subagents } = await service(false)
    await ctx.plugin(AgentRegistry)
    const projection = await ctx.sessionProjections.register(modelSelectionProjectionDefinition)
    const unused = (): never => { throw new Error('selection fixture does not drive the Agent') }
    const idleAgent = async (id: string): Promise<Agent> => {
      const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>(id) })
      const options = { provider: 'mock', model: 'initial' }
      return {
        id: session.id, session, ctx, options, status: 'idle',
        model: new AgentModel(() => projection.stateOf(session), session, options),
        inbox: unsupportedInbox(),
        cancel() {}, whenIdle: async () => {}, runMaintenance: unused,
        wake: () => {},
        send: unused, followup: unused, steer: unused, inject: unused,
      }
    }
    const root = await idleAgent('no-llm-root')
    const child = await idleAgent('no-llm-child')
    await registerTestAgent(ctx, root)
    await registerTestAgent(ctx, child)
    bindSubagentActivation(ctx, child, root)
    try {
      expect(ctx.get('llm')).toBeUndefined()
      await expect(subagents.selectModel(child.id, { provider: 'mock', model: 'chosen' }, {
        kind: 'user',
      }, new AbortController().signal)).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' })
      expect(child.model.current()).toEqual({ provider: 'mock', model: 'initial' })
      expect(child.session.snapshotEvents()).toEqual([])
    } finally {
      dropActivation(ctx, child.id)
    }
  })

  it('reports an unavailable runtime before checking the parent of a registered provider', async () => {
    const { subagents } = await service(false)
    const provider = new StubProvider('external')
    subagents.registerProvider(provider)
    await expect(subagents.startActivation({
      provider: provider.name,
      label: 'Unavailable runtime',
      ...baseRequest(),
      signal: new AbortController().signal,
      delivery: 'caller',
    })).rejects.toMatchObject({ code: 'CONTINUATION_UNAVAILABLE' })
    expect(provider.startCount).toBe(0)
  })

  it.each([
    ['agentOptions', { agentOptions: { model: 'child-model' } }],
    ['depthLimit', { maxDepth: 1 }],
  ] as const)('rejects unsupported %s before provider startup', async (_capability, override) => {
    const { subagents } = await service()
    const provider = new StubProvider('weak', NO_CAPS)
    subagents.registerProvider(provider)
    await expect(start(subagents, 'weak', baseRequest(override)))
      .rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' })
    expect(provider.startCount).toBe(0)
  })

  it('rejects a reserved child identity for an external backend before startup', async () => {
    const { ctx, subagents } = await service()
    const provider = new StubProvider('external')
    subagents.registerProvider(provider)
    const { agent: parent } = await ctx.agents.create({ sessionId: brandString<SessionId>('reserved-parent') })
    await expect(subagents.startActivation({
      provider: provider.name,
      label: 'Reserved team child',
      childId: brandString<SessionId>('reserved-child'),
      parent, prompt: [{ type: 'text', text: 'Work' }],
      signal: new AbortController().signal,
      delivery: 'caller',
    })).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' })
    expect(provider.startCount).toBe(0)
    expect(ctx.agents.get(brandString<SessionId>('reserved-child'))).toBeUndefined()
  })

  it('validates depth before provider startup', async () => {
    const { subagents } = await service()
    const provider = new StubProvider('strong')
    subagents.registerProvider(provider)
    await expect(start(subagents, 'strong', baseRequest({ maxDepth: -1 })))
      .rejects.toThrow('non-negative safe integer')
    expect(provider.startCount).toBe(0)
    expect(() => { assertSubagentMaxDepth(undefined) }).not.toThrow()
  })

  it('publishes lifecycle only after async provider start and keeps root scope', async () => {
    const { ctx, subagents } = await service()
    const ready = Promise.withResolvers<SubagentRun>()
    const result = Promise.withResolvers<SubagentResult>()
    subagents.registerProvider({
      name: 'deferred',
      capabilities: NO_CAPS,
      inheritsParentContext: false,
      start: () => ready.promise,
    })
    const parent = (await ctx.agents.create({ sessionId: brandString<SessionId>('delegator') })).agent
    const events: string[] = []
    const scopedEvents: string[] = []
    parent.ctx.on('subagent/start', () => { scopedEvents.push('start') })
    parent.ctx.on('subagent/end', () => { scopedEvents.push('end') })
    const keys: unknown[] = []
    const runIds: string[] = []
    ctx.on('subagent/start', function (info) { events.push('start'); keys.push(carrierKeyOf(this)); runIds.push(info.runId) })
    ctx.on('subagent/end', function (info) { events.push('end'); keys.push(carrierKeyOf(this)); runIds.push(info.runId) })

    const starting = start(subagents, 'deferred', baseRequest({ parent }))
    await Promise.resolve()
    expect(events).toEqual([])
    ready.resolve({ id: brandString<SessionId>('child'), result: result.promise, async dispose() {} })
    const run = await starting
    expect(events).toEqual(['start'])
    result.resolve({ output: [{ type: 'text', text: 'answer' }], stopReason: 'completed' })
    await run.result
    await run.dispose()
    expect(events).toEqual(['start', 'end'])
    expect(scopedEvents).toEqual(['start', 'end'])
    expect(keys).toEqual([parent, parent])
    expect(runIds[0]).toBe(runIds[1])
  })

  it('mints distinct lifecycle identities when provider and child ids repeat', async () => {
    const { ctx, subagents } = await service()
    subagents.registerProvider(new StubProvider('reused'))
    const runIds: string[] = []
    ctx.on('subagent/start', info => void runIds.push(info.runId))

    const first = await start(subagents, 'reused', baseRequest())
    await first.result
    await first.dispose()
    const second = await start(subagents, 'reused', baseRequest())
    await Promise.all([first.result, second.result])

    expect(runIds).toHaveLength(2)
    expect(new Set(runIds).size).toBe(2)
  })

  it('emits no run lifecycle when provider startup rejects', async () => {
    const { ctx, subagents } = await service()
    subagents.registerProvider({
      name: 'failed',
      capabilities: NO_CAPS,
      inheritsParentContext: false,
      start: async () => { throw new Error('setup rolled back') },
    })
    const lifecycle = vi.fn()
    ctx.on('subagent/start', lifecycle)
    ctx.on('subagent/end', lifecycle)
    await expect(start(subagents, 'failed', baseRequest())).rejects.toThrow('setup rolled back')
    expect(lifecycle).not.toHaveBeenCalled()
  })

  it.each([false, true])('handles a rejected external result after catalog failure (disposal fails: %s)', async (failsDisposal) => {
    const { ctx, subagents } = await service()
    const parent = (await ctx.agents.create({ sessionId: brandString<SessionId>('catalog-parent') })).agent
    const parentSession = parent.session
    const childId = brandString<SessionId>('catalog-child')
    const result = Promise.withResolvers<SubagentResult>()
    const cleanupFailure = new Error('dispose also failed')
    const warnings = vi.spyOn(ctx.logger, 'warn')
    const dispose = vi.fn(async () => {
      result.reject(new Error('run infrastructure failed'))
      // Cross Node's unhandled-rejection checkpoint while disposal is pending.
      await new Promise<void>(resolve => setImmediate(resolve))
      if (failsDisposal) throw cleanupFailure
    })
    subagents.registerProvider({
      name: 'catalog-failure',
      capabilities: NO_CAPS,
      inheritsParentContext: false,
      start: () => Promise.resolve({
        id: childId,
        result: result.promise,
        dispose,
      }),
    })
    const catalogFailure = new Error('catalog unavailable')
    const append = vi.spyOn(parentSession, 'append').mockImplementation(() => {
      throw catalogFailure
    })

    await expect(start(subagents, 'catalog-failure', baseRequest({ parent }), 'parent'))
      .rejects.toBe(catalogFailure)
    expect(append).toHaveBeenCalledOnce()
    expect(dispose).toHaveBeenCalledOnce()
    expect(warnings).toHaveBeenCalledOnce()
    expect(warnings.mock.calls[0]![0]).toContain('run infrastructure failed')
    if (failsDisposal) expect(warnings.mock.calls[0]![0]).toContain('dispose also failed')
  })

  it('emits an enriched end event and maps result rejection to error telemetry', async () => {
    const { ctx, subagents } = await service()
    const completed = new StubProvider('completed', NO_CAPS, {
      output: [{ type: 'text', text: 'answer' }],
      stopReason: 'completed',
    })
    subagents.registerProvider(completed)
    const ended = vi.fn()
    ctx.on('subagent/end', ended)
    const run = await start(subagents, 'completed', baseRequest())
    await run.result
    await run.dispose()
    expect(ended).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'completed',
      lastAssistantMessage: [{ type: 'text', text: 'answer' }],
      stopReason: 'completed',
    }))

    // The lifecycle event omits lastAssistantMessage when output is empty,
    // matching the continuable epoch event.
    const silent = new StubProvider('silent', NO_CAPS, { output: [], stopReason: 'completed' })
    subagents.registerProvider(silent)
    const silentRun = await start(subagents, 'silent', baseRequest())
    await silentRun.result
    await silentRun.dispose()
    const silentEnd = ended.mock.calls.map(call => call[0] as SubagentRunEndInfo).find(info => info.provider === 'silent')
    expect(silentEnd).toBeDefined()
    expect('lastAssistantMessage' in silentEnd!).toBe(false)

    const failure = Promise.withResolvers<SubagentResult>()
    subagents.registerProvider({
      name: 'infra',
      capabilities: NO_CAPS,
      inheritsParentContext: false,
      async start() {
        return { id: brandString<SessionId>('infra-child'), result: failure.promise, async dispose() {} }
      },
    })
    const failedRun = await start(subagents, 'infra', baseRequest())
    failure.reject(new Error('transport'))
    await expect(failedRun.result).rejects.toThrow('transport')
    await expect(failedRun.dispose()).rejects.toMatchObject({ code: 'ACTIVATION_TEARDOWN_FAILED' })
    expect(ended).toHaveBeenCalledWith(expect.objectContaining({ provider: 'infra', stopReason: 'error' }))
  })

  it('contains synchronous and asynchronous lifecycle observer failures', async () => {
    const { ctx, subagents } = await service()
    const warnings: string[] = []
    ctx.logger.warn = ((message: unknown) => void warnings.push(String(message))) as typeof ctx.logger.warn
    const heard: string[] = []
    ctx.on('subagent/provider-removed', () => { throw new Error('sync boom') })
    // Runtime listeners may return thenables even though the declaration's observable result is void.
    // oxlint-disable-next-line typescript/no-misused-promises -- exercises rejected-listener containment
    ctx.on('subagent/provider-removed', async () => { throw new Error('async boom') })
    ctx.on('subagent/provider-removed', () => { throw { toString: () => { throw new Error('coercion') } } })
    ctx.on('subagent/provider-removed', name => void heard.push(name))
    const dispose = subagents.registerProvider(new StubProvider('contained'))

    dispose()
    await Promise.resolve()
    expect(heard).toEqual(['contained'])
    expect(warnings.some(message => message.includes('sync boom'))).toBe(true)
    expect(warnings.some(message => message.includes('async boom'))).toBe(true)
    expect(warnings.some(message => message.includes('<unrenderable thrown value>'))).toBe(true)
  })

  it('SubagentError participates in the harness error taxonomy', () => {
    const error = new SubagentError('boom', 'NO_PROVIDER')
    expect(error).toBeInstanceOf(HarnessError)
    expect(error.name).toBe('SubagentError')
    expect(error.code).toBe('NO_PROVIDER')
  })
})

describe('subagent descriptors', () => {
  const event = (data: unknown): SessionEvent<'subagent/descriptor'> => ({
    type: 'subagent/descriptor',
    data,
  } as unknown as SessionEvent<'subagent/descriptor'>)

  it('omits absent fields, recovers a complete payload, and rejects unsupported versions', () => {
    expect(foldSubagentDescriptor([])).toBeUndefined()
    const minimal = {
      version: SUBAGENT_DESCRIPTOR_VERSION,
      mode: 'one-shot' as const,
      provider: 'spawn',
    }
    expect(foldSubagentDescriptor([event(minimal)])).toEqual(minimal)
    expect(foldSubagentDescriptor([event({ ...minimal, label: 'child work' })]))
      .toEqual({ ...minimal, label: 'child work' })
    expect(snapshotSubagentDescriptor({
      mode: 'continuable', provider: 'spawn', label: 'child',
    })).toEqual({ version: SUBAGENT_DESCRIPTOR_VERSION, mode: 'continuable', provider: 'spawn', label: 'child' })
    expect(foldSubagentDescriptor([event({ version: SUBAGENT_DESCRIPTOR_VERSION + 1, provider: 'spawn' })]))
      .toBeUndefined()
  })

  it('preserves historical composition fields and the first descriptor', () => {
    const historical = {
      version: SUBAGENT_DESCRIPTOR_VERSION,
      mode: 'continuable',
      provider: 'fork',
      label: 'historical child',
      agentProvider: 'deepseek',
      agentModel: 'chat',
      agentReasoningEffort: brandString<ReasoningEffortId>('high'),
      persona: 'reviewer',
      toolFilter: { allow: ['read'] },
    }
    const current = snapshotSubagentDescriptor({ mode: 'continuable', provider: 'spawn', label: 'current child' })
    expect(foldSubagentDescriptor([event(historical), event(current)])).toEqual(historical)
    expect(foldSubagentDescriptor([event(current), event(historical)])).toEqual(current)
    expect(foldSubagentDescriptor([event({ ...historical, toolFilter: { deny: ['bash'] } })]))
      .toMatchObject({ toolFilter: { deny: ['bash'] } })
    const restricted = { ...historical, toolFilter: { allow: [], deny: ['bash'] } }
    expect(foldSubagentDescriptor([event(restricted)])).toStrictEqual(restricted)
    expect(foldSubagentDescriptor([event({ ...current, version: SUBAGENT_DESCRIPTOR_VERSION + 1 }), event(historical)]))
      .toBeUndefined()
  })

  it.each([
    ['string payload', 'invalid', 'payload must be an object'],
    ['null payload', null, 'payload must be an object'],
    ['array payload', [], 'payload must be an object'],
    ['missing version', { provider: 'spawn' }, 'version must be a number'],
    ['string version', { version: '1', provider: 'spawn' }, 'version must be a number'],
    ['missing mode', { version: SUBAGENT_DESCRIPTOR_VERSION }, 'mode must be "one-shot" or "continuable"'],
    ['invalid mode', { version: SUBAGENT_DESCRIPTOR_VERSION, mode: 'later' }, 'mode must be "one-shot" or "continuable"'],
    ['unknown one-shot field', {
      version: SUBAGENT_DESCRIPTOR_VERSION,
      mode: 'one-shot',
      provider: 'spawn',
      label: 'l',
      persona: 'reviewer',
    }, 'payload has unknown field "persona"'],
    ['invalid one-shot label', {
      version: SUBAGENT_DESCRIPTOR_VERSION,
      mode: 'one-shot',
      provider: 'spawn',
      label: 7,
    }, 'label must be a string'],
    ['unknown payload field', {
      version: SUBAGENT_DESCRIPTOR_VERSION,
      mode: 'continuable',
      provider: 'spawn',
      extra: true,
    }, 'payload has unknown field "extra"'],
    ['missing provider', { version: SUBAGENT_DESCRIPTOR_VERSION, mode: 'continuable' }, 'provider must be a string'],
    ['missing label', {
      version: SUBAGENT_DESCRIPTOR_VERSION,
      mode: 'continuable',
      provider: 'spawn',
    }, 'label must be a string'],
    ['invalid label', {
      version: SUBAGENT_DESCRIPTOR_VERSION,
      mode: 'continuable',
      provider: 'spawn',
      label: 7,
    }, 'label must be a string'],
    ['invalid provider', {
      version: SUBAGENT_DESCRIPTOR_VERSION,
      mode: 'continuable',
      provider: 7,
    }, 'provider must be a string'],
    ['invalid agent provider', {
      version: SUBAGENT_DESCRIPTOR_VERSION,
      mode: 'continuable',
      provider: 'spawn',
      label: 'l',
      agentProvider: 7,
    }, 'agentProvider must be a string'],
    ['invalid agent model', {
      version: SUBAGENT_DESCRIPTOR_VERSION,
      mode: 'continuable',
      provider: 'spawn',
      label: 'l',
      agentModel: [],
    }, 'agentModel must be a string'],
    ['invalid agent reasoning effort', {
      version: SUBAGENT_DESCRIPTOR_VERSION,
      mode: 'continuable',
      provider: 'spawn',
      label: 'l',
      agentReasoningEffort: 7,
    }, 'agentReasoningEffort must be a string'],
    ['invalid persona', {
      version: SUBAGENT_DESCRIPTOR_VERSION,
      mode: 'continuable',
      provider: 'spawn',
      label: 'l',
      persona: {},
    }, 'persona must be a string'],
    ['non-object tool filter', {
      version: SUBAGENT_DESCRIPTOR_VERSION,
      mode: 'continuable',
      provider: 'spawn',
      label: 'l',
      toolFilter: [],
    }, 'toolFilter must be an object'],
    ['unknown tool-filter field', {
      version: SUBAGENT_DESCRIPTOR_VERSION,
      mode: 'continuable',
      provider: 'spawn',
      label: 'l',
      toolFilter: { except: ['bash'] },
    }, 'toolFilter has unknown field "except"'],
    ['unknown filter field before invalid list items', {
      version: SUBAGENT_DESCRIPTOR_VERSION,
      mode: 'continuable',
      provider: 'spawn',
      label: 'child',
      toolFilter: { allow: [2], extra: true },
    }, 'toolFilter has unknown field "extra"'],
    ['unknown payload field before an unknown filter field', {
      version: SUBAGENT_DESCRIPTOR_VERSION,
      mode: 'continuable',
      provider: 'spawn',
      label: 'child',
      extra: true,
      toolFilter: { except: true },
    }, 'payload has unknown field "extra"'],
    ['missing label before an unknown filter field', {
      version: SUBAGENT_DESCRIPTOR_VERSION,
      mode: 'continuable',
      provider: 'spawn',
      toolFilter: { except: true },
    }, 'label must be a string'],
    ['empty tool filter', {
      version: SUBAGENT_DESCRIPTOR_VERSION,
      mode: 'continuable',
      provider: 'spawn',
      label: 'l',
      toolFilter: {},
    }, 'toolFilter must declare allow and/or deny'],
    ['non-array allow list', {
      version: SUBAGENT_DESCRIPTOR_VERSION,
      mode: 'continuable',
      provider: 'spawn',
      label: 'l',
      toolFilter: { allow: 'read' },
    }, 'toolFilter.allow must be an array of strings'],
    ['non-string deny item', {
      version: SUBAGENT_DESCRIPTOR_VERSION,
      mode: 'continuable',
      provider: 'spawn',
      label: 'l',
      toolFilter: { deny: [7] },
    }, 'toolFilter.deny must be an array of strings'],
  ])('rejects a malformed persisted descriptor: %s', (_case, data, detail) => {
    expect(() => foldSubagentDescriptor([event(data)])).toThrow(expect.objectContaining({
      code: 'NOT_RESUMABLE', message: `persisted subagent descriptor ${detail}`,
    }))
  })
})

it('rejects registration when a provider implements neither execution method', async () => {
  const { ctx, subagents } = await service()
  const added = vi.fn()
  ctx.on('subagent/provider-added', added)
  expect(() => subagents.registerProvider({ name: 'empty', capabilities: NO_CAPS, inheritsParentContext: false }))
    .toThrow(expect.objectContaining({ code: 'UNSUPPORTED_CAPABILITY' }))
  expect(subagents.getProvider('empty')).toBeUndefined()
  expect(added).not.toHaveBeenCalled()
})

it('rejects a disposed parent before starting provider execution', async () => {
  const { ctx, subagents } = await service()
  const provider = new StubProvider('external')
  subagents.registerProvider(provider)
  const handle = await ctx.agents.create({ sessionId: brandString<SessionId>('disposed-parent') })
  await handle.dispose()
  await expect(subagents.startActivation({
    provider: provider.name, label: 'work', delivery: 'caller', signal: new AbortController().signal,
    parent: handle.agent, prompt: [],
  })).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
  expect(provider.startCount).toBe(0)
})
