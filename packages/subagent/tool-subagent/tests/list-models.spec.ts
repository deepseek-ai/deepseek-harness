import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import { mountWorkingDirectoryFixture } from '../../subagent/tests/working-directory-fixture.ts'
import { describe, expect, it, vi } from 'vitest'
import { Context, type Fiber } from '@deepseek-ai/cordis'
import { type ToolCallId,
  LlmAdapter, type ReasoningEffortId,
} from '@deepseek-ai/dsh-llm'
import type {
  GenerateOptions,
  LlmModelInfo,
  LlmResolvedModelInfo,
  StreamChunk,
} from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { SessionId } from '@deepseek-ai/dsh-session'
import * as tool from '../src/index.ts'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import SubagentModelSelectionConfig from '../src/model-selection-settings.ts'
import { modelSelectionSetupAgent, ownContext, setup, testToolSignal, text } from './harness.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

class CatalogAdapter extends LlmAdapter {
  constructor(private readonly empty = false) {
    super()
  }

  override providerInfo(provider: string) {
    return { id: provider, name: `${provider.toUpperCase()} API` }
  }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    if (this.empty) return Promise.resolve([])
    return Promise.resolve([
      { provider, id: 'fast', name: 'Fast', description: 'Focused work.' },
      { provider, id: 'plain', name: 'Plain' },
    ])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    if (model === 'plain') return Promise.resolve({ provider, id: model, name: 'Plain' })
    return Promise.resolve({
      provider,
      id: model,
      name: 'Fast',
      description: 'Focused work.',
      reasoning: {
        efforts: [
          { id: brandString<ReasoningEffortId>('low'), name: 'Low' },
          { id: brandString<ReasoningEffortId>('high'), name: 'High', description: 'Quality first.' },
        ],
        defaultEffort: brandString<ReasoningEffortId>('high'),
      },
    })
  }

  stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    return (async function* () { yield { type: 'finish' as const, reason: { kind: 'stop' as const } } })()
  }
}

const callingAgents = new WeakMap<Context, Agent>()
const toolFibers = new WeakMap<Context, Fiber>()

async function setupListTool(routes = [
  { provider: 'alpha', model: 'fast' },
  { provider: 'alpha', model: 'plain' },
  { provider: 'beta', model: 'fast' },
  { provider: 'beta', model: 'plain' },
]) {
  const ctx = ownContext(new Context())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.use(AgentLoop, {})
  await ctx.use(SubagentModelSelectionConfig, { enabled: true, allowedModels: routes })
  await mountWorkingDirectoryFixture(ctx)
  await ctx.use(SubagentRuntime)
  const toolFiber = ctx.use(tool, { provider: 'unused', modelDiscovery: true })
  await toolFiber
  toolFibers.set(ctx, toolFiber)
  const { agent } = await ctx.agents.create({ sessionId: brandString<SessionId>('discovery-parent') })
  callingAgents.set(ctx, agent)
  return ctx
}

async function setupAllowedListTool() {
  return setupListTool([
    { provider: 'alpha', model: 'fast' },
    { provider: 'alpha', model: 'unlisted' },
    { provider: 'missing', model: 'hidden' },
  ])
}

let counter = 0

function call(ctx: Context, args: unknown, signal = testToolSignal) {
  return executeToolFixture(ctx, {
    signal,
    callId: brandString<ToolCallId>(`list-models-${++counter}`),
    name: 'list_subagent_models',
    arguments: args,
    ...callingAgents.has(ctx) ? { agent: callingAgents.get(ctx)! } : {},
  })
}

describe('list_subagent_models', () => {
  it('defaults discovery off independently of model selection', async () => {
    const ctx = await setup({ provider: 'mock', modelSelection: true })
    expect(ctx.tools.get('list_subagent_models')).toBeUndefined()
    const schema = ctx.tools.getAll().find(candidate => candidate.name === 'subagent')!
    expect(schema.parameters).toHaveProperty('properties.model')
  })

  it('registers discovery only on its configured owner and removes it on unload', async () => {
    const ctx = await setup({ provider: 'mock', modelSelection: true })
    const sibling = ctx.use(tool, {
      provider: 'mock', toolName: 'other_subagent', modelSelection: true,
    })
    await sibling
    expect(ctx.tools.get('list_subagent_models')).toBeUndefined()
    const discoveryConfig = { provider: 'mock', toolName: 'discovery_subagent', modelDiscovery: true }
    const owner = ctx.use(tool, discoveryConfig)
    await owner
    const schemas = ctx.tools.getAll()
    expect(schemas.filter(schema => schema.name === 'list_subagent_models')).toHaveLength(1)
    expect(schemas.find(schema => schema.name === 'discovery_subagent')!.parameters)
      .not.toHaveProperty('properties.model')
    await sibling.dispose()
    expect(ctx.tools.get('list_subagent_models')).toBeDefined()
    expect(ctx.tools.get('list_subagent_models')?.isConcurrencySafe?.({})).toBe(true)
    expect(['list_subagent_models', 'subagent'].map(name => ctx.tools.get(name)?.host)).toEqual(['independent', 'independent'])
    await owner.dispose()
    expect(ctx.tools.get('list_subagent_models')).toBeUndefined()
    expect(ctx.tools.get('subagent')).toBeDefined()
    const reloaded = ctx.use(tool, discoveryConfig)
    await reloaded
    expect(ctx.tools.getAll().filter(schema => schema.name === 'list_subagent_models')).toHaveLength(1)
    await reloaded.dispose()
    expect(ctx.tools.get('list_subagent_models')).toBeUndefined()
  })

  it('rejects a second discovery owner in the same scope without removing the first', async () => {
    const ctx = await setup({ provider: 'mock', modelDiscovery: true })
    const definition = ctx.tools.get('list_subagent_models')
    await expect(ctx.use(tool, {
      provider: 'mock', toolName: 'other_subagent', modelDiscovery: true,
    })).rejects.toThrow('already registered')
    expect(ctx.tools.get('list_subagent_models')).toBe(definition)
    expect(ctx.tools.get('subagent')).toBeDefined()
  })

  it('keeps discovery registration and disposal local to each tool scope', async () => {
    const ctx = await setup({ provider: 'mock' })
    const first = await ctx.agents.create({ sessionId: brandString<SessionId>('first-discovery-owner') })
    const second = await ctx.agents.create({ sessionId: brandString<SessionId>('second-discovery-owner') })
    const config = { provider: 'mock', toolName: 'scoped_subagent', modelDiscovery: true }
    const firstOwner = first.agent.ctx.use(tool, config)
    await firstOwner
    const secondOwner = second.agent.ctx.use(tool, config)
    await secondOwner
    const firstDefinition = ctx.tools.get('list_subagent_models', first.agent)
    const secondDefinition = ctx.tools.get('list_subagent_models', second.agent)
    expect(firstDefinition).toBeDefined()
    expect(secondDefinition).toBeDefined()
    expect(firstDefinition).not.toBe(secondDefinition)
    expect(ctx.tools.get('list_subagent_models')).toBeUndefined()
    await firstOwner.dispose()
    expect(ctx.tools.get('list_subagent_models', first.agent)).toBeUndefined()
    expect(ctx.tools.get('list_subagent_models', second.agent)).toBe(secondDefinition)
    await secondOwner.dispose()
    expect(ctx.tools.get('list_subagent_models', second.agent)).toBeUndefined()
  })

  it('requires a calling Agent and an effective parent route', async () => {
    const ctx = ownContext(new Context())
    await ctx.use(PersistedSessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SystemPrompt)
    await ctx.use(ToolRuntime)
    await ctx.use(NativeToolRegistry)
    await ctx.use(AgentRegistry)
    await mountWorkingDirectoryFixture(ctx)
    await ctx.use(SubagentRuntime)
    await ctx.use(tool, { provider: 'unused', modelDiscovery: true })
    const agentless = await call(ctx, {})
    expect(text(agentless)).toContain('requires a calling agent')
    expect(agentless.error?.info).toEqual({ name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' })
    await ctx.fiber.dispose()

    const parentContext = await setup({ provider: 'mock', withModelSelection: true, hostSelectionEnabled: false })
    const agent = modelSelectionSetupAgent(parentContext)
    const result = await executeToolFixture(parentContext, {
      signal: testToolSignal, callId: brandString<ToolCallId>('missing-parent-route'),
      name: 'list_subagent_models', arguments: {}, agent,
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('without a parent provider and model')
    expect(result.error?.info).toEqual({ name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' })
  })

  it('reads the Host allowlist through the delegation plugin', async () => {
    const ctx = await setup({ provider: 'mock', withModelSelection: true })
    ctx.llm.registerAdapter(['alpha', 'secret'], new CatalogAdapter())
    const result = await executeToolFixture(ctx, {
      signal: testToolSignal, callId: brandString<ToolCallId>('recorded-routes'),
      name: 'list_subagent_models', arguments: {}, agent: modelSelectionSetupAgent(ctx),
    })
    expect(result.isError).toBe(false)
    expect(text(result)).toBe('alpha — ALPHA API')
  })

  it('stays registered without the LLM service and rejects discovery calls', async () => {
    const parent = await setupListTool()
    const ctx = ownContext(new Context())
    await ctx.use(PersistedSessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SystemPrompt)
    await ctx.use(ToolRuntime)
    await ctx.use(NativeToolRegistry)
    await ctx.use(AgentRegistry)
    await mountWorkingDirectoryFixture(ctx)
    await ctx.use(SubagentRuntime)
    await ctx.use(SubagentModelSelectionConfig, { enabled: true, allowedModels: [{ provider: 'alpha', model: 'fast' }] })
    await ctx.use(tool, { provider: 'unused', modelDiscovery: true })
    callingAgents.set(ctx, callingAgents.get(parent)!)
    expect(ctx.tools.get('list_subagent_models')).toBeDefined()
    const result = await call(ctx, {})
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('`llm` service is unavailable')
    expect(result.error?.info).toEqual({ name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' })
  })

  it('lists registered providers and follows live registration changes', async () => {
    const ctx = await setupListTool()
    const empty = await call(ctx, {})
    expect(empty.isError).toBe(false)
    expect(text(empty)).toBe('(no LLM providers)')

    const registration = ctx.llm.registerAdapter(['alpha'], new CatalogAdapter())
    const providers = await call(ctx, {})
    expect(providers.isError).toBe(false)
    expect(text(providers)).toBe('alpha — ALPHA API')

    registration.replace(['beta'])
    const changed = await call(ctx, {})
    expect(text(changed)).toBe('beta — BETA API')

    await toolFibers.get(ctx)!.dispose()
    expect(ctx.tools.get('list_subagent_models')).toBeUndefined()
  })

  it('lists one provider\'s advertised models without treating the catalog as a whitelist', async () => {
    const ctx = await setupListTool()
    ctx.llm.registerAdapter(['alpha'], new CatalogAdapter())
    const result = await call(ctx, { provider: 'alpha' })
    expect(result.isError).toBe(false)
    expect(text(result)).toBe('alpha/fast — Fast: Focused work.\nalpha/plain — Plain')
  })

  it('intersects provider and model discovery with the Session allowlist', async () => {
    const ctx = await setupAllowedListTool()
    ctx.llm.registerAdapter(['alpha', 'beta'], new CatalogAdapter())

    expect(text(await call(ctx, {}))).toBe('alpha — ALPHA API')
    expect(text(await call(ctx, { provider: 'alpha' }))).toBe('alpha/fast — Fast: Focused work.')
    expect(text(await call(ctx, { provider: 'alpha', model: 'unlisted' })))
      .toContain('alpha/unlisted — Fast')

    const denied = await call(ctx, { provider: 'alpha', model: 'plain' })
    expect(denied.isError).toBe(true)
    expect(text(denied)).toContain('is not allowed by the current subagent model selection setting')
    expect(denied.error?.info).toEqual({ name: 'SubagentError', code: 'MODEL_ROUTE_NOT_ALLOWED' })
  })

  it('rejects an unauthorized provider before calling its adapter catalog', async () => {
    const ctx = await setupListTool([{ provider: 'alpha', model: 'fast' }])
    const adapter = new CatalogAdapter()
    const listModels = vi.spyOn(adapter, 'listModels')
    ctx.llm.registerAdapter(['alpha', 'secret'], adapter)

    const result = await call(ctx, { provider: 'secret' })

    expect(result.isError).toBe(true)
    expect(text(result)).toContain('provider "secret" is not allowed by the current subagent model selection setting')
    expect(result.error?.info).toEqual({ name: 'SubagentError', code: 'MODEL_ROUTE_NOT_ALLOWED' })
    expect(listModels).not.toHaveBeenCalled()
  })

  it('returns an empty list when the catalog contains no authorized model', async () => {
    const ctx = await setupListTool([{ provider: 'alpha', model: 'unlisted' }])
    ctx.llm.registerAdapter(['alpha'], new CatalogAdapter())
    const result = await call(ctx, { provider: 'alpha' })
    expect(result.isError).toBe(false)
    expect(text(result)).toBe('(no advertised models for alpha)')
  })

  it('lists authorized catalog entries without resolving removed or unlisted models', async () => {
    const ctx = await setupListTool([
      { provider: 'alpha', model: 'removed' },
      { provider: 'alpha', model: 'plain' },
    ])
    try {
      const adapter = new CatalogAdapter()
      const resolveModel = vi.spyOn(adapter, 'resolveModel').mockRejectedValue(new Error('lookup unavailable'))
      ctx.llm.registerAdapter(['alpha'], adapter)

      const result = await call(ctx, { provider: 'alpha' })
      expect(result.isError).toBe(false)
      expect(text(result)).toBe('alpha/plain — Plain')
      expect(resolveModel).not.toHaveBeenCalled()

      const exact = await call(ctx, { provider: 'alpha', model: 'removed' })
      expect(exact.isError).toBe(true)
      expect(text(exact)).toContain('lookup unavailable')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('rejects a failed catalog lookup', async () => {
    const ctx = await setupListTool()
    try {
      const adapter = new CatalogAdapter()
      vi.spyOn(adapter, 'listModels').mockRejectedValue(new Error('catalog unavailable'))
      ctx.llm.registerAdapter(['alpha'], adapter)
      const result = await call(ctx, { provider: 'alpha' })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('catalog unavailable')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('rejects cancellation after a catalog lookup', async () => {
    const ctx = await setupListTool()
    try {
      const controller = new AbortController()
      const adapter = new CatalogAdapter()
      vi.spyOn(adapter, 'listModels').mockImplementation(async () => {
        controller.abort(new Error('discovery cancelled'))
        return []
      })
      ctx.llm.registerAdapter(['alpha'], adapter)
      const result = await call(ctx, { provider: 'alpha' }, controller.signal)
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('discovery cancelled')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it.each([false, true])('resolves only the current parent model without a Session policy (empty catalog: %s)', async (empty) => {
    const ctx = await setup({
      provider: 'mock',
      withModelSelection: true,
      hostSelectionEnabled: false,
      parentAgentOptions: { provider: 'alpha', model: 'unlisted' },
    })
    const adapter = new CatalogAdapter(empty)
    const listModels = vi.spyOn(adapter, 'listModels')
    ctx.llm.registerAdapter(['alpha'], adapter)
    const result = await executeToolFixture(ctx, {
      signal: testToolSignal, callId: brandString<ToolCallId>('parent-only-discovery'),
      name: 'list_subagent_models', arguments: { provider: 'alpha' }, agent: modelSelectionSetupAgent(ctx),
    })
    expect(result.isError).toBe(false)
    expect(text(result)).toBe('alpha/unlisted — Fast: Focused work.')
    expect(listModels).not.toHaveBeenCalled()
  })

  it('inspects exact-model efforts, descriptions, and defaults', async () => {
    const ctx = await setupListTool()
    ctx.llm.registerAdapter(['alpha', 'secret'], new CatalogAdapter())
    const result = await call(ctx, { provider: 'alpha', model: 'fast' })
    expect(result.isError).toBe(false)
    expect(text(result)).toBe(
      'alpha/fast — Fast: Focused work.\nReasoning efforts:\n'
      + 'low — Low\nhigh (default) — High: Quality first.',
    )
  })

  it('renders exact models without reasoning metadata', async () => {
    const ctx = await setupListTool()
    ctx.llm.registerAdapter(['alpha'], new CatalogAdapter())
    const result = await call(ctx, { provider: 'alpha', model: 'plain' })
    expect(result.isError).toBe(false)
    expect(text(result)).toBe('alpha/plain — Plain\nReasoning efforts:\n(no advertised reasoning efforts)')
  })

  it.each([
    { args: { model: 'fast' }, expected: '`model` requires `provider`', info: { name: 'ToolArgsError', code: 'INVALID_ARGS' } },
    { args: { provider: '', model: 'fast' }, expected: '`model` requires `provider`', info: { name: 'ToolArgsError', code: 'INVALID_ARGS' } },
    { args: { provider: 'missing' }, expected: 'is not allowed by the current subagent model selection setting', info: { name: 'SubagentError', code: 'MODEL_ROUTE_NOT_ALLOWED' } },
  ])('rejects incomplete or unavailable provider requests', async ({ args, expected, info }) => {
    const ctx = await setupListTool()
    const result = await call(ctx, args)
    expect(result.isError).toBe(true)
    expect(text(result)).toContain(expected)
    expect(result.error?.info).toEqual(info)
  })

  it('treats empty query fields as omitted', async () => {
    const ctx = await setupListTool()
    ctx.llm.registerAdapter(['alpha'], new CatalogAdapter())
    expect(text(await call(ctx, { provider: '', model: '' }))).toBe(text(await call(ctx, {})))
    expect(text(await call(ctx, { provider: 'alpha', model: '' }))).toBe(text(await call(ctx, { provider: 'alpha' })))
    expect((await call(ctx, { provider: 'alpha', model: '' })).isError).toBe(false)
  })

  it('reports registered alternatives for an unavailable provider', async () => {
    const ctx = await setupListTool([
      { provider: 'alpha', model: 'fast' },
      { provider: 'missing', model: 'fast' },
    ])
    ctx.llm.registerAdapter(['alpha'], new CatalogAdapter())
    const result = await call(ctx, { provider: 'missing' })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('available providers: alpha')
    expect(result.error?.info).toEqual({ name: 'SubagentError', code: 'LLM_PROVIDER_NOT_FOUND' })
    expect(text(result)).not.toContain('secret')
  })

  it('reports no available provider when the authorized registry intersection is empty', async () => {
    const ctx = await setupListTool([{ provider: 'missing', model: 'fast' }])
    const result = await call(ctx, { provider: 'missing' })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('available providers: (none)')
    expect(result.error?.info).toEqual({ name: 'SubagentError', code: 'LLM_PROVIDER_NOT_FOUND' })
  })
})
