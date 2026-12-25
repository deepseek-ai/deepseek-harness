import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { mountWorkingDirectoryFixture } from '../../subagent/tests/working-directory-fixture.ts'
import { liveConfig } from '../../../settings/settings/tests/live-config.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId, ReasoningEffortId } from '@deepseek-ai/dsh-llm/types'
import { TOOL_ABORTED_BEFORE_DISPATCH } from '@deepseek-ai/dsh-tools'
import { assembleContextFor } from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createTestAgent, createDetachedSession, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import type { SubagentStartRequest } from '@deepseek-ai/dsh-subagent'
import * as SubagentSpawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { loadStoredSession } from '../../subagent/tests/persistence-helpers.ts'
import * as mock from './scripted-provider.ts'
import type { Config as toolConfig } from '../src/index.ts'
import * as tool from '../src/index.ts'
import SubagentModelSelectionConfig from '../src/model-selection-settings.ts'
import * as Cordis from '@deepseek-ai/cordis'
import * as Brand from '@deepseek-ai/dsh-brand'
import * as Subagent from '@deepseek-ai/dsh-subagent'
import * as Tools from '@deepseek-ai/dsh-tools'
import * as Schemastery from '@deepseek-ai/schemastery'
import { type SessionId } from '@deepseek-ai/dsh-session'
import {
  callSubagent,
  disposeSetupProvider,
  ownContext,
  modelSelectionSetupAgent,
  setup,
  testToolSignal,
  text,
} from './harness.ts'

/** Create a package-test context with the tool's required projection seam. */
async function projectedContext(): Promise<Context> {
  const ctx = ownContext(new Context())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  return ctx
}

/** Read the model-visible delegation paragraphs, excluding empty sections. */
async function delegationGuidance(ctx: Context, agent?: Agent): Promise<string[]> {
  const assembly = await ctx.systemPrompt.assemble(agent === undefined ? undefined : assembleContextFor(agent))
  return assembly.sections.map(section => section.text).filter(text => text.startsWith('Start independent delegations'))
}

/**
 * Drives the REAL plugin body: mounts `dsh-tool-subagent` on a real
 * `ToolRuntime` + `SubagentRuntime`, with a package-local scripted child
 * boundary, and invokes the registered `subagent` tool through
 * `ctx.tools.execute`. Everything downstream of the child boundary is the
 * shipping code path.
 */

describe('dsh-tool-subagent', () => {

  it('rejects configured child agent options at mount when the provider cannot apply them', async () => {
    await expect(setup(
      { provider: 'mock', maxDepth: 'provider-managed', agentOptions: { model: 'configured-model' } },
      { capabilities: { agentOptions: false } },
    )).rejects.toThrow('does not support child agentOptions')
  })

  it('starts a managed subagent and returns its name without collecting its output', async () => {
    const ctx = await setup({ provider: 'mock' }, { reply: 'child says hi' })
    const result = await callSubagent(ctx, {
      description: 'do a thing',
      prompt: 'go research X',
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected subagent success')
    expect(result.value).toHaveProperty('kind', 'activation')
    expect(result.value).toEqual({ kind: 'activation', name: 'agent-1' })
    expect(result.meta).toEqual(result.value)
    expect(text(result)).toMatch(/^started subagent /)
  })

  it('starts the child in the parent directory without changing it', async () => {
    let childCwd: string | undefined
    const ctx = await setup({ provider: 'mock' }, {
      onStart: (request) => { childCwd = request.cwd },
    })
    const parent = modelSelectionSetupAgent(ctx)
    const parentCwd = ctx.workingDirectory.get(parent.session)
    try {
      const result = await callSubagent(ctx, {
        description: 'inspect packages',
        prompt: 'list the packages',
      }, { agent: parent })
      expect(result.isError).toBe(false)
      expect(childCwd).toBe(parentCwd)
      expect(ctx.workingDirectory.get(parent.session)).toBe(parentCwd)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('exposes only task inputs without scheduling controls', async () => {
    const ctx = await setup({ provider: 'mock' })
    const schema = ctx.tools.getAll().find(s => s.name === 'subagent')
    const props = (schema!.parameters as { properties?: Record<string, unknown> }).properties ?? {}
    expect(Object.keys(props).sort()).toEqual([
      'description',
      'name',
      'prompt',
    ])
    expect(schema!.description).not.toContain('job_output')
  })

  it('classifies delegations as concurrency-safe', async () => {
    const ctx = await setup({ provider: 'mock' })
    expect(new ToolExecutionPipeline(ctx, { get: (name, scope) => ctx.tools.get(name, scope) }).executionMode({
      signal: testToolSignal,
      callId: brandString<ToolCallId>('subagent-first'),
      name: 'subagent',
      arguments: { description: 'do work', prompt: 'Reply OK' },
    })).toEqual({ kind: 'parallel' })
    expect(new ToolExecutionPipeline(ctx, { get: (name, scope) => ctx.tools.get(name, scope) }).executionMode({
      signal: testToolSignal,
      callId: brandString<ToolCallId>('subagent-second'),
      name: 'subagent',
      arguments: { description: 'do work', prompt: 'Reply OK' },
    })).toEqual({ kind: 'parallel' })
  })

  it('overlaps sibling delegations dispatched concurrently', async () => {
    // Two children each block until both have started: hidden serialization
    // in the tool body, registry pipeline, or provider start path would
    // deadlock here instead of passing silently.
    const started: string[] = []
    let releaseBoth!: () => void
    const bothStarted = new Promise<void>((resolve) => { releaseBoth = resolve })
    const ctx = await setup({ provider: 'mock' }, {
      onStart: (request: SubagentStartRequest) => {
        started.push(request.label ?? '(unlabeled)')
        if (started.length === 2) releaseBoth()
        return bothStarted
      },
    })
    const results = await Promise.all([
      callSubagent(ctx, { description: 'first', prompt: 'p1' }),
      callSubagent(ctx, { description: 'second', prompt: 'p2' }),
    ])
    expect(started.sort()).toEqual(['first', 'second'])
    for (const result of results) expect(result.isError).toBe(false)
  })

  it('registers under a configurable toolName so multiple providers can coexist', async () => {
    // The defining multi-provider use case: two loads, two distinct tool names,
    // each bound to a different provider — the tool registry rejects duplicate
    // names, so a configurable name is what makes this work.
    const ctx = await projectedContext()
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    await mock.mountScriptedProvider(ctx, { name: 'spawn', reply: 'from spawn' })
    await mock.mountScriptedProvider(ctx, { name: 'acp', reply: 'from acp' })
    await ctx.plugin(tool, { provider: 'spawn', toolName: 'subagent' })
    await ctx.plugin(tool, { provider: 'acp', toolName: 'subagent_acp' })

    const names = ctx.tools.getAll().map(s => s.name).filter(n => n.startsWith('subagent')).sort()
    expect(names).toEqual(['subagent', 'subagent_acp'])

    const parent = (await ctx.agents.create({ sessionId: brandString<SessionId>('multi-provider-parent') })).agent
    const viaSpawn = await executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c-spawn'), name: 'subagent', arguments: { description: 'd', prompt: 'p' }, agent: parent })
    const viaAcp = await executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c-acp'), name: 'subagent_acp', arguments: { description: 'd', prompt: 'p' }, agent: parent })
    expect(text(viaSpawn)).toMatch(/^started subagent /)
    expect(text(viaAcp)).toMatch(/^started subagent /)
  })

  it('skips startup when cancellation wins asynchronous route preflight', async () => {
    const started = vi.fn()
    const ctx = await setup({
      provider: 'mock',
      agentOptions: { provider: 'alpha', model: 'selected-model' },
    }, { onStart: started })
    const parent = modelSelectionSetupAgent(ctx)
    const adapter = new MockAdapter([])
    let releasePreflight!: () => void
    const preflightGate = new Promise<void>((resolve) => { releasePreflight = resolve })
    const resolveModel = vi.spyOn(adapter, 'resolveModel').mockImplementation(async (provider, model) => {
      await preflightGate
      return { provider, id: model, name: model }
    })
    ctx.llm.registerAdapter(['alpha'], adapter)
    const controller = new AbortController()

    const resultPromise = callSubagent(ctx, {
      description: 'cancelled selection',
      prompt: 'do it',
    }, { agent: parent, signal: controller.signal })
    await vi.waitFor(() => { expect(resolveModel).toHaveBeenCalledOnce() })
    controller.abort()
    releasePreflight()
    const result = await resultPromise

    expect(result.isError).toBe(true)
    expect(started).not.toHaveBeenCalled()
  })

  it('rejects startup when the provider changes during asynchronous route preflight', async () => {
    const oldStart = vi.fn()
    const replacementStart = vi.fn(async (): Promise<never> => { throw new Error('replacement provider must not start') })
    const ctx = await setup({
      provider: 'mock',
      withModelSelection: true,
      maxDepth: 'provider-managed',
    }, {
      agentRouteDefaults: { provider: 'alpha', model: 'selected-model' },
      onStart: oldStart,
    })
    const adapter = new MockAdapter([])
    let releasePreflight!: () => void
    const preflightGate = new Promise<void>((resolve) => { releasePreflight = resolve })
    const resolveModel = vi.spyOn(adapter, 'resolveModel').mockImplementation(async (provider, model) => {
      await preflightGate
      return { provider, id: model, name: model }
    })
    ctx.llm.registerAdapter(['alpha'], adapter)

    const pending = callSubagent(ctx, {
      description: 'swapped provider',
      prompt: 'do it',
      provider: 'alpha',
      model: 'selected-model',
    })
    await vi.waitFor(() => { expect(resolveModel).toHaveBeenCalledOnce() })
    await disposeSetupProvider(ctx)
    ctx.subagents.registerProvider({
      name: 'mock',
      capabilities: { agentOptions: true, agentPreset: false, depthLimit: false },
      inheritsParentContext: false,
      agentRouteDefaults: { provider: 'beta', model: 'replacement-model' },
      start: replacementStart,
    })
    releasePreflight()

    const result = await pending
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('changed while resolving the child LLM route')
    expect(result.error?.info).toEqual({ name: 'SubagentError', code: 'PROVIDER_CHANGED' })
    expect(oldStart).not.toHaveBeenCalled()
    expect(replacementStart).not.toHaveBeenCalled()
  })

  it('merges model overrides over provider-owned route defaults before preflight', async () => {
    let seen: SubagentStartRequest | undefined
    const ctx = await setup({
      provider: 'mock',
      withModelSelection: true,
      agentOptions: { reasoningEffort: brandString<ReasoningEffortId>('high'), maxTokens: 321 },
      maxDepth: 'provider-managed',
    }, {
      agentRouteDefaults: { provider: 'alpha', model: 'child-model' },
      onStart: (request) => { seen = request },
    })
    ctx.llm.registerAdapter(['alpha'], new MockAdapter([], {
      efforts: [{ id: brandString<ReasoningEffortId>('high'), name: 'High' }],
    }))

    await callSubagent(ctx, {
      description: 'd',
      prompt: 'p',
      provider: 'alpha',
      model: 'child-model',
    })
    expect(seen?.agentOptions).toEqual({
      provider: 'alpha',
      model: 'child-model',
      maxTokens: 321,
    })
  })

  it('starts a child without route fields on the Host default route', async () => {
    const seen: SubagentStartRequest[] = []
    const ctx = await setup({
      provider: 'mock',
      withModelSelection: true,
      hostDefaultModel: { provider: 'alpha', model: 'child-model' },
      parentAgentOptions: {
        provider: 'current-provider',
        model: 'parent-model',
        reasoningEffort: brandString<ReasoningEffortId>('high'),
      },
      agentOptions: { maxTokens: 321 },
      maxDepth: 'provider-managed',
    }, { onStart: (request) => { seen.push(request) } })
    const resolved: unknown[] = []
    const resolveCallConfig = ctx.llm.resolveCallConfig.bind(ctx.llm)
    vi.spyOn(ctx.llm, 'resolveCallConfig').mockImplementation((request, signal) => {
      resolved.push(request)
      return resolveCallConfig(request, signal)
    })
    ctx.llm.registerAdapter(['alpha'], new MockAdapter([]))

    const defaulted = await callSubagent(ctx, { description: 'd', prompt: 'p' })
    if (defaulted.isError) throw new Error(text(defaulted))
    const explicit = await callSubagent(ctx, { description: 'd', prompt: 'p', provider: 'alpha', model: 'other-model' })
    if (explicit.isError) throw new Error(text(explicit))

    expect(seen.map(request => request.agentOptions)).toEqual([
      { provider: 'alpha', model: 'child-model', maxTokens: 321 },
      { provider: 'alpha', model: 'other-model', maxTokens: 321 },
    ])
    expect(Object.hasOwn(seen[0]!.agentOptions!, 'reasoningEffort')).toBe(true)
    expect(resolved[0]).toEqual({ provider: 'alpha', model: 'child-model' })
  })

  it('keeps tool-configured routes and non-selectable tools off the Host default route, but not effort-only tools', async () => {
    const seen: SubagentStartRequest[] = []
    const configured = await setup({
      provider: 'mock',
      withModelSelection: true,
      hostDefaultModel: { provider: 'alpha', model: 'child-model' },
      agentOptions: { provider: 'alpha', model: 'configured-model' },
      maxDepth: 'provider-managed',
    }, { onStart: (request) => { seen.push(request) } })
    configured.llm.registerAdapter(['alpha'], new MockAdapter([]))
    const result = await callSubagent(configured, { description: 'd', prompt: 'p' })
    if (result.isError) throw new Error(text(result))

    const effortOnly = await setup({
      provider: 'mock',
      withModelSelection: true,
      hostDefaultModel: { provider: 'alpha', model: 'child-model' },
      agentOptions: { reasoningEffort: brandString<ReasoningEffortId>('high') },
      maxDepth: 'provider-managed',
    }, { onStart: (request) => { seen.push(request) } })
    effortOnly.llm.registerAdapter(['alpha'], new MockAdapter([]))
    const effortResult = await callSubagent(effortOnly, { description: 'd', prompt: 'p' })
    if (effortResult.isError) throw new Error(text(effortResult))

    const plain = await setup({ provider: 'mock', maxDepth: 'provider-managed' }, { onStart: (request) => { seen.push(request) } })
    await plain.plugin(SubagentModelSelectionConfig, { defaultModel: { provider: 'alpha', model: 'child-model' } })
    const plainResult = await callSubagent(plain, { description: 'd', prompt: 'p' })
    if (plainResult.isError) throw new Error(text(plainResult))

    expect(seen.map(request => request.agentOptions)).toEqual([
      { provider: 'alpha', model: 'configured-model' },
      { provider: 'alpha', model: 'child-model' },
      undefined,
    ])
  })

  it('does not inherit parent effort for a provider-owned route default', async () => {
    let seen: SubagentStartRequest | undefined
    const ctx = await setup({
      provider: 'mock',
      withModelSelection: true,
      parentAgentOptions: {
        provider: 'alpha',
        model: 'child-model',
        reasoningEffort: brandString<ReasoningEffortId>('high'),
      },
      maxDepth: 'provider-managed',
    }, {
      agentRouteDefaults: { provider: 'alpha', model: 'child-model' },
      onStart: (request) => { seen = request },
    })
    ctx.llm.registerAdapter(['alpha'], new MockAdapter([]))
    const parent = modelSelectionSetupAgent(ctx)

    const result = await callSubagent(ctx, {
      description: 'd',
      prompt: 'p',
      provider: 'alpha',
      model: 'child-model',
    }, { agent: parent })

    if (result.isError) throw new Error(text(result))
    expect(result.isError).toBe(false)
    expect(seen?.agentOptions).toEqual({ provider: 'alpha', model: 'child-model' })
  })

  it('defaults toolName and omits agentOptions when apply() is called directly (schema bypass)', async () => {
    // `ctx.plugin` validates+defaults config first (toolName→'subagent', the
    // agentOptions object→{}), so the runtime `?? 'subagent'` fallback and the
    // no-agentOptions branch are only reachable via a direct apply() that
    // bypasses schemastery — the same pattern acp-agent uses for its defaults.
    let seen: { agentOptions?: unknown } | undefined
    const ctx = await projectedContext()
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    ctx.subagents.registerProvider({
      name: 'bare',
      capabilities: { agentOptions: false, agentPreset: false, depthLimit: false },
      inheritsParentContext: false,
      start: async (request) => {
        seen = request
        return {
          id: brandString<SessionId>('bare-child'),
          result: Promise.resolve({ output: [{ type: 'text', text: 'ok' }], stopReason: 'completed' as const }),
          dispose: async () => {},
        }
      },
    })
    // Direct apply with only `provider` — no toolName, no agentOptions.
    tool.apply(ctx, { maxDepth: 'provider-managed', provider: 'bare' })
    await new Promise(r => setTimeout(r, 10))

    expect(ctx.tools.getAll().some(s => s.name === 'subagent')).toBe(true)
    await callSubagent(ctx, { description: 'd', prompt: 'p' })
    expect(seen?.agentOptions).toBeUndefined()
  })

  it('fails loud when invoked without a calling agent', async () => {
    const ctx = await setup({ provider: 'mock' })
    const result = await callSubagent(ctx, { description: 'd', prompt: 'p' }, { agent: undefined })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('requires a calling agent')
    expect(result.error?.info).toEqual({ name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' })
  })

  it('registers when the provider appears LATER — no load-order requirement (Loader starts siblings concurrently)', async () => {
    const ctx = await projectedContext()
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    // Tool first: no provider yet — the tool must be absent, not broken.
    // Direct apply (schema bypass): also covers the waiting-note's default
    // toolName fallback, which validated config pre-fills.
    tool.apply(ctx, { provider: 'mock' })
    expect(ctx.tools.getAll().some(s => s.name === 'subagent')).toBe(false)
    // Backend arrives (as a delayed sibling fiber would): the tool appears.
    await mock.mountScriptedProvider(ctx, { name: 'mock', reply: 'late but fine' })
    expect(ctx.tools.getAll().some(s => s.name === 'subagent')).toBe(true)
    const result = await callSubagent(ctx, { description: 'd', prompt: 'p' })
    expect(text(result)).toMatch(/^started subagent /)
  })

  it('registers no delegation guidance while its provider is absent', async () => {
    const ctx = await projectedContext()
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    tool.apply(ctx, {
      provider: 'later-continuable',
      maxDepth: 'provider-managed',
    })

    const assembly = await ctx.systemPrompt.assemble()
    expect(assembly.sections.some(section => section.name === 'tool:subagent')).toBe(false)
    expect(ctx.tools.getAll().some(schema => schema.name === 'subagent')).toBe(false)
  })

  it('shares delegation guidance across visible tools as providers and plugin fibers change', async () => {
    const ctx = await projectedContext()
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    const forkTool = await ctx.plugin(tool, { provider: 'fork', toolName: 'subagent_fork' })
    const spawnTool = await ctx.plugin(tool, { provider: 'spawn' })
    expect(await delegationGuidance(ctx)).toEqual([])

    const forkProvider = await mock.mountScriptedProvider(ctx, { name: 'fork', inheritsParentContext: true })
    expect(await delegationGuidance(ctx)).toEqual([
      'Start independent delegations with `subagent_fork` together in one assistant message and continue useful work while they run. The concurrency limit of all the subagents is 8. When only waiting for their results remains, end your turn instead of sleeping or polling; the next result starts a new turn. Collect the subagent results required to complete the task before giving the user a final answer.\n\nBash, formatters, code generators, and scripts can overwrite concurrent edits without conflict detection; coordinate their changes explicitly. The agent integrating the work must review the final diff and run relevant tests.',
    ])
    await mock.mountScriptedProvider(ctx, { name: 'spawn' })
    expect(await delegationGuidance(ctx)).toEqual([
      'Start independent delegations with `subagent` or `subagent_fork` together in one assistant message and continue useful work while they run. The concurrency limit of all the subagents is 8. When only waiting for their results remains, end your turn instead of sleeping or polling; the next result starts a new turn. Collect the subagent results required to complete the task before giving the user a final answer.\n\nBash, formatters, code generators, and scripts can overwrite concurrent edits without conflict detection; coordinate their changes explicitly. The agent integrating the work must review the final diff and run relevant tests.',
    ])

    await forkProvider.dispose()
    expect(await delegationGuidance(ctx)).toEqual([
      'Start independent delegations with `subagent` together in one assistant message and continue useful work while they run. The concurrency limit of all the subagents is 8. When only waiting for their results remains, end your turn instead of sleeping or polling; the next result starts a new turn. Collect the subagent results required to complete the task before giving the user a final answer.\n\nBash, formatters, code generators, and scripts can overwrite concurrent edits without conflict detection; coordinate their changes explicitly. The agent integrating the work must review the final diff and run relevant tests.',
    ])
    await mock.mountScriptedProvider(ctx, { name: 'fork', inheritsParentContext: true })
    await spawnTool.dispose()
    expect(await delegationGuidance(ctx)).toEqual([
      'Start independent delegations with `subagent_fork` together in one assistant message and continue useful work while they run. The concurrency limit of all the subagents is 8. When only waiting for their results remains, end your turn instead of sleeping or polling; the next result starts a new turn. Collect the subagent results required to complete the task before giving the user a final answer.\n\nBash, formatters, code generators, and scripts can overwrite concurrent edits without conflict detection; coordinate their changes explicitly. The agent integrating the work must review the final diff and run relevant tests.',
    ])
    await forkTool.dispose()
    expect(await delegationGuidance(ctx)).toEqual([])
  })

  it('reports the configured concurrency limit and follows live edits', async () => {
    const ctx = await projectedContext()
    await mountWorkingDirectoryFixture(ctx)
    const config = await liveConfig(ctx, SubagentRuntime, { maxActiveSubagents: 3 })
    await mock.mountScriptedProvider(ctx, { name: 'mock' })
    await ctx.plugin(tool, { provider: 'mock' })
    expect((await delegationGuidance(ctx)).join('\n')).toContain('The concurrency limit of all the subagents is 3.')
    await config.update({ maxActiveSubagents: 5 })
    const guidance = (await delegationGuidance(ctx)).join('\n')
    expect(guidance).toContain('The concurrency limit of all the subagents is 5.')
    expect(guidance).not.toContain('The concurrency limit of all the subagents is 3.')
  })

  it('shares guidance among the delegation tools mounted in the viewing agent\'s composition', async () => {
    const ctx = await setup({ provider: 'mock' })
    await ctx.plugin(tool, { provider: 'mock', toolName: 'subagent_fork' })
    const unrelated = await setup({ provider: 'mock', toolName: 'other_delegate' })
    const parent = (await ctx.agents.create({ sessionId: brandString<SessionId>('guidance-parent') })).agent
    const peer = (await ctx.agents.create({ sessionId: brandString<SessionId>('guidance-peer') })).agent
    const both = 'Start independent delegations with `subagent` or `subagent_fork` together in one assistant message and continue useful work while they run. The concurrency limit of all the subagents is 8. When only waiting for their results remains, end your turn instead of sleeping or polling; the next result starts a new turn. Collect the subagent results required to complete the task before giving the user a final answer.\n\nBash, formatters, code generators, and scripts can overwrite concurrent edits without conflict detection; coordinate their changes explicitly. The agent integrating the work must review the final diff and run relevant tests.'
    expect(await delegationGuidance(ctx, parent)).toEqual([both])
    expect(await delegationGuidance(ctx, peer)).toEqual([both])
    expect(await delegationGuidance(unrelated)).toEqual(['Start independent delegations with `other_delegate` together in one assistant message and continue useful work while they run. The concurrency limit of all the subagents is 8. When only waiting for their results remains, end your turn instead of sleeping or polling; the next result starts a new turn. Collect the subagent results required to complete the task before giving the user a final answer.\n\nBash, formatters, code generators, and scripts can overwrite concurrent edits without conflict detection; coordinate their changes explicitly. The agent integrating the work must review the final diff and run relevant tests.'])
    // A restriction, or a nearer same-name definition without guidance, removes that tool from the guidance.
    const forkOnly = both.replace('`subagent` or `subagent_fork`', '`subagent_fork`')
    parent.ctx.tools.restrict({ deny: ['subagent'] })
    expect(await delegationGuidance(ctx, parent)).toEqual([forkOnly])
    const { guidance, ...fork } = ctx.tools.get('subagent_fork')!
    expect(guidance?.section).toBe('tool:subagent')
    const removeShadow = parent.ctx.tools.register({ ...fork, description: 'Scoped tool without delegation guidance.' })
    expect(await delegationGuidance(ctx, parent)).toEqual([])
    removeShadow()
    expect(await delegationGuidance(ctx, parent)).toEqual([forkOnly])
    expect(await delegationGuidance(ctx, peer)).toEqual([both])
    // Every mount contributes the same section name, so one section renders the shared text.
    const sections = (await ctx.systemPrompt.assemble(assembleContextFor(peer))).sections
    expect(sections.filter(section => section.name.startsWith('tool:') && section.text.startsWith('Start independent delegations')).map(section => section.name))
      .toEqual(['tool:subagent'])
  })

  it('lists each composition\'s own delegation tools and drops a mount when its plugin unloads', async () => {
    const ctx = await setup({ provider: 'mock' })
    const fork = await ctx.plugin(tool, { provider: 'mock', toolName: 'subagent_fork' })
    const other = await setup({ provider: 'mock', toolName: 'other_delegate' })
    const sentence = (names: string) => `Start independent delegations with ${names} together in one assistant message`
    expect((await delegationGuidance(ctx))[0]).toContain(sentence('`subagent` or `subagent_fork`'))
    expect((await delegationGuidance(other))[0]).toContain(sentence('`other_delegate`'))
    await fork.dispose()
    expect((await delegationGuidance(ctx))[0]).toContain(sentence('`subagent`'))
    expect((await delegationGuidance(other))[0]).toContain(sentence('`other_delegate`'))
    const reloaded = await ctx.plugin(tool, { provider: 'mock', toolName: 'subagent_fork' })
    expect((await delegationGuidance(ctx))[0]).toContain(sentence('`subagent` or `subagent_fork`'))
    await reloaded.dispose()
    await disposeSetupProvider(ctx)
    expect(await delegationGuidance(ctx)).toEqual([])
    expect((await delegationGuidance(other))[0]).toContain(sentence('`other_delegate`'))
  })

  it('lists the tools of a second copy of the package in the shared guidance', async () => {
    const second = await secondToolCopy()
    expect(second.apply).not.toBe(tool.apply)
    const ctx = await setup({ provider: 'mock' })
    await ctx.plugin(second, { provider: 'mock', toolName: 'subagent_fork' })
    const parent = (await ctx.agents.create({ sessionId: brandString<SessionId>('copies-parent') })).agent
    // Both copies register their tools into one section, so it names both tools.
    expect((await delegationGuidance(ctx, parent))[0]).toContain('Start independent delegations with `subagent` or `subagent_fork` together')
  })

  it('retires the delegation guidance a Session saw when its provider unloads and admits it again after remount', async () => {
    const ctx = await projectedContext()
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    const backend = await mock.mountScriptedProvider(ctx, { name: 'mock' })
    await ctx.plugin(tool, { provider: 'mock' })
    const session = await createDetachedSession(ctx, { id: brandString<SessionId>('delegation-guidance') })
    const admit = async () => {
      const assembly = await ctx.systemPrompt.assemble({ session })
      for (const { message, intent } of assembly.systemUpdates(false)) session.append('system/message', { turn: 1, step: 1, message }, intent)
      return assembly.sections.find(section => section.name === 'tool:subagent')
    }
    expect((await admit())?.text).toMatch(/^Start independent delegations with `subagent` together/)

    await backend.dispose()
    expect(await admit()).toMatchObject({
      retire: true, text: 'The subagent delegation tools are no longer available. Their instructions no longer apply.',
    })
    await mock.mountScriptedProvider(ctx, { name: 'mock' })
    expect((await admit())?.text).toMatch(/^Start independent delegations with `subagent` together/)
  })

  it('mirrors the provider lifecycle: gone on backend dispose, re-derived wording on re-registration', async () => {
    const ctx = await projectedContext()
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    const backend = await mock.mountScriptedProvider(ctx, { name: 'mock' }) // fresh conversation (descriptor: false)
    await ctx.plugin(tool, { provider: 'mock' })
    expect(ctx.tools.getAll().find(s => s.name === 'subagent')!.description).toContain('works in its own context')

    // Backend unloads (HMR shape): the tool must not outlive its provider.
    await backend.dispose()
    expect(ctx.tools.getAll().some(s => s.name === 'subagent')).toBe(false)

    // Backend reloads with a DIFFERENT conversation-history descriptor: the wording is re-derived
    // from the fresh provider, not served stale from the first mount.
    await mock.mountScriptedProvider(ctx, { name: 'mock', inheritsParentContext: true })
    expect(ctx.tools.getAll().find(s => s.name === 'subagent')!.description).toContain('inherits this conversation')
  })

  it('the tool PLUGIN fiber owns its lifecycle listeners: disposal unmounts, and a disposed fiber never zombie-mounts', async () => {
    const ctx = await projectedContext()
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)

    // Arm 1: a mounted tool and its prompt section die with the plugin fiber;
    // the provider survives.
    ctx.subagents.registerProvider({
      name: 'continuable',
      capabilities: { agentOptions: false, agentPreset: false, depthLimit: false },
      inheritsParentContext: false,
      start: async () => { throw new Error('lifecycle test does not start a child') },
      continuable: true,
    })
    const mounted = await ctx.plugin(tool, {
      provider: 'continuable',
      maxDepth: 'provider-managed',
    })
    expect(ctx.tools.getAll().some(s => s.name === 'subagent')).toBe(true)
    const session = await createDetachedSession(ctx, { id: brandString<SessionId>('tool-subagent-disposal') })
    const initial = await ctx.systemPrompt.assemble({ session })
    expect(initial.sections.some(s => s.name === 'tool:subagent')).toBe(true)
    for (const message of admittedMessages(initial)) {
      session.append('system/message', { turn: 1, step: 1, message }, { surfaceOp: 'append' })
    }
    await mounted.dispose()
    expect(ctx.tools.getAll().some(s => s.name === 'subagent')).toBe(false)
    const retirement = await ctx.systemPrompt.assemble({ session })
    expect(admittedMessages(retirement).flatMap(message => message.source.sections ?? []))
      .toContainEqual(expect.objectContaining({ name: 'tool:subagent', state: 'retired' }))
    expect(admittedMessages(retirement).flatMap(message => message.content))
      .toContainEqual({ type: 'text', text: 'The subagent delegation tools are no longer available. Their instructions no longer apply.' })
    expect((await ctx.systemPrompt.assemble()).sections.some(s => s.name === 'tool:subagent')).toBe(false)
    expect(ctx.subagents.getProvider('continuable')).toBeDefined()

    // Arm 2: a fiber disposed while WAITING must not react to the provider
    // arriving later — a surviving listener would re-register a tool that no
    // live plugin owns (the zombie mount).
    const waiting = await ctx.plugin(tool, { provider: 'later', toolName: 'subagent_later' })
    await waiting.dispose()
    await mock.mountScriptedProvider(ctx, { name: 'later' })
    expect(ctx.tools.getAll().some(s => s.name === 'subagent_later')).toBe(false)
  })

  it('ignores lifecycle events for OTHER providers', async () => {
    const ctx = await projectedContext()
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    await mock.mountScriptedProvider(ctx, { name: 'mock' })
    await ctx.plugin(tool, { provider: 'mock' })
    // An unrelated provider registering (added-event with another name) and
    // unregistering (removed-event with another name) must not touch the tool.
    const other = await mock.mountScriptedProvider(ctx, { name: 'other', inheritsParentContext: true })
    expect(ctx.tools.getAll().filter(s => s.name === 'subagent')).toHaveLength(1)
    expect(ctx.tools.getAll().find(s => s.name === 'subagent')!.description).toContain('works in its own context')
    await other.dispose()
    expect(ctx.tools.getAll().some(s => s.name === 'subagent')).toBe(true)
  })

  it('derives spawn-shaped wording from a fresh-conversation provider (default mock)', async () => {
    const ctx = await setup({ provider: 'mock' })
    const schema = ctx.tools.getAll().find(s => s.name === 'subagent')!
    expect(schema.description).toContain('works in its own context')
    const props = (schema.parameters as { properties: Record<string, { description: string }> }).properties
    expect(props['prompt']!.description).toContain('include everything it needs')
  })

  it('derives inherited-context wording from a seeded-conversation provider', async () => {
    const ctx = await setup({
      provider: 'mock',
      toolName: 'subagent',
    }, { inheritsParentContext: true })
    const schema = ctx.tools.getAll().find(s => s.name === 'subagent')!
    expect(schema.description).toContain(
      'Delegate a task to a subagent that inherits this conversation through the last completed step, '
      + 'including earlier tool results in this turn. '
      + 'Use it for follow-up analysis, review, or other work that needs this context.',
    )
    expect(schema.description).not.toContain('Inspect options with `list_subagent_models`')
    const props = (schema.parameters as { properties: Record<string, { description: string }> }).properties
    expect(props['prompt']!.description).toBe(
      'The task for the subagent. Include any new instructions or context from the current step that it needs.',
    )
  })

  it('skips provider startup for an already-aborted signal', async () => {
    const sawAborted = vi.fn()
    const ctx = await projectedContext()
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    ctx.subagents.registerProvider({
      name: 'spy',
      capabilities: { agentOptions: false, agentPreset: false, depthLimit: false },
      inheritsParentContext: false,
      start: async (request) => {
        if (request.signal.aborted) sawAborted()
        throw new Error('start aborted')
      },
    })
    await ctx.plugin(tool, { provider: 'spy', maxDepth: 'provider-managed' })

    const controller = new AbortController()
    controller.abort() // already aborted BEFORE the tool runs
    const result = await callSubagent(ctx, { description: 'd', prompt: 'p' }, { signal: controller.signal })
    expect(sawAborted).not.toHaveBeenCalled()
    expect(result.isError).toBe(true)
    expect(result.error).toEqual({
      message: 'tool call aborted before dispatch',
      info: { name: 'AbortError', code: TOOL_ABORTED_BEFORE_DISPATCH },
    })
  })

  it('tools depend on the service: no `subagent` tool without ctx.subagents', async () => {
    const ctx = await projectedContext()
    // No SubagentRuntime mounted. The tool injects its required services so its
    // apply never runs; the tool is absent rather than half-registered.
    let booted = true
    try {
      await ctx.plugin(tool, { provider: 'mock' })
      await new Promise(r => setTimeout(r, 20))
    } catch {
      booted = false
    }
    // Either it never booted, or it booted but registered no tool.
    const present = ctx.get('tools')?.getAll().some(s => s.name === 'subagent') ?? false
    expect(booted && present).toBe(false)
  })

  it('has the namespace-plugin export shape (no stray default) so the Loader keeps name/inject/Config/apply', () => {
    // Postmortem 0001 guard: this plugin HAS an explicit `inject`, so
    // a stray `export default apply` would collapse the module via
    // `unwrapExports` (`exports.default ?? exports`), DROP `inject`, and crash at
    // load with "cannot get property … without inject". Guard the shape directly.
    expect('default' in tool).toBe(false)
    expect(tool.name).toBe('tool-subagent')
    expect(tool.inject).toEqual(['tools', 'subagents', 'systemPrompt'])

    const loader = Object.create(Loader.prototype) as Loader
    const unwrapped = loader.unwrapExports(tool) as Record<string, unknown>
    expect(unwrapped).toBe(tool)
    expect(unwrapped.name).toBe('tool-subagent')
    expect(unwrapped.inject).toEqual(['tools', 'subagents', 'systemPrompt'])
    expect(typeof unwrapped.apply).toBe('function')
    expect(unwrapped.Config).toBeDefined()
  })

  it('passes maxDepth config through to the start request', async () => {
    let seen: { maxDepth?: number } | undefined
    const ctx = await projectedContext()
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    ctx.subagents.registerProvider({
      name: 'capture2',
      capabilities: { agentOptions: false, agentPreset: false, depthLimit: true },
      inheritsParentContext: false,
      start: async (request) => {
        seen = request
        return {
          id: brandString<SessionId>('capture2-child'),
          result: Promise.resolve({ output: [{ type: 'text', text: 'ok' }], stopReason: 'completed' as const }),
          dispose: async () => {},
        }
      },
    })
    await ctx.plugin(tool, {
      provider: 'capture2',
      maxDepth: 2,
    })

    await callSubagent(ctx, { description: 'd', prompt: 'p' })
    expect(seen?.maxDepth).toBe(2)
  })

  it.each([
    { label: 'a string', value: '1' as unknown as number },
    { label: 'NaN', value: Number.NaN },
    { label: 'positive infinity', value: Number.POSITIVE_INFINITY },
    { label: 'negative infinity', value: Number.NEGATIVE_INFINITY },
    { label: 'a negative integer', value: -1 },
    { label: 'a fractional number', value: 1.5 },
    { label: 'negative zero', value: -0 },
    { label: 'an unsafe integer', value: Number.MAX_SAFE_INTEGER + 1 },
  ])('rejects maxDepth=$label when the plugin loads', async ({ value }) => {
    await expect(setup({ provider: 'mock', maxDepth: value }))
      .rejects.toThrow()
  })

  it('validates maxDepth during initialization without Schemastery', async () => {
    const ctx = await projectedContext()
    expect(() => {
      tool.apply(ctx, {
        provider: 'unused',
        maxDepth: Number.NaN,
      })
    }).toThrow('subagent maxDepth must be a non-negative safe integer')
  })

  it.each([
    { persona: 'Child persona' },
    { toolFilter: { deny: ['subagent'] } },
    { toolFilter: {} },
    { persona: undefined },
  ])('rejects removed composition configuration at plugin load: %j', async (removed) => {
    await expect(setup({ provider: 'mock', ...removed }))
      .rejects.toThrow(/no longer supported; configure persona and tool plugins in an Agent Preset/)
  })

  it('an omitted agentOptions does not materialize an empty object onto the request', async () => {
    // An omitted `agentOptions` materializes `{}` without the forced default,
    // which reads as present and puts a dishonest `agentOptions: {}` on every
    // start request.
    let seen: { agentOptions?: unknown } | undefined
    const ctx = await projectedContext()
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    ctx.subagents.registerProvider({
      name: 'capture4',
      capabilities: { agentOptions: false, agentPreset: false, depthLimit: false },
      inheritsParentContext: false,
      start: async (request) => {
        seen = request
        return {
          id: brandString<SessionId>('capture4-child'),
          result: Promise.resolve({ output: [{ type: 'text', text: 'ok' }], stopReason: 'completed' as const }),
          dispose: async () => {},
        }
      },
    })
    await ctx.plugin(tool, { provider: 'capture4', maxDepth: 'provider-managed' })
    await callSubagent(ctx, { description: 'd', prompt: 'p' })
    expect(seen).toBeDefined()
    expect(seen).not.toHaveProperty('agentOptions')
  })

})

describe('dsh-tool-subagent local activation', () => {
  const fixtures: { ctx: Context; root: string }[] = []
  afterEach(async () => {
    for (const { ctx, root } of fixtures.splice(0)) {
      await ctx.fiber.dispose()
      rmSync(root, { recursive: true, force: true })
    }
  })

  /** Boot the real continuable stack without any model-facing follow-up adapter. */
  async function continuableSetup(modelSelection = false) {
    const ctx = new Context()
    const root = mkdtempSync(path.join(tmpdir(), 'dsh-tool-subagent-continuable-'))
    fixtures.push({ ctx, root })
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(JsonlSessionPersistence, { root })
    await ctx.plugin(AgentLoop, {})
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(SubagentSpawn, { providerName: 'spawn' })
    await ctx.plugin(tool, { provider: 'spawn', modelSelection })
    ctx.llm.registerAdapter(['mock'], new MockAdapter([
      textResponse('continuable answer'),
    ], modelSelection ? {
      efforts: [
        { id: brandString<ReasoningEffortId>('low'), name: 'Low' },
        { id: brandString<ReasoningEffortId>('high'), name: 'High' },
      ],
      defaultEffort: brandString<ReasoningEffortId>('low'),
    } : undefined))
    const parent = await createTestAgent(ctx, brandString<SessionId>('parent'), { provider: 'mock', model: 'mock' })
    return { ctx, parent }
  }

  it.each([undefined, 'high'] as const)('starts the explicitly selected parent model with effort %s', async (effort) => {
    const { ctx, parent } = await continuableSetup(true)
    parent.options.reasoningEffort = brandString<ReasoningEffortId>('high')
    let child: Agent | undefined
    ctx.on('subagent/start', (info) => { child = ctx.agents.get(info.id) })
    const result = await callSubagent(ctx, {
      description: 'selected model', prompt: 'work', provider: 'mock', model: 'mock',
      ...effort === undefined ? {} : { reasoning_effort: effort },
    }, { agent: parent })
    expect(result.isError, text(result)).toBe(false)
    expect(child).toBeDefined()
    await child!.whenIdle()
    expect(child!.session.requestHeader()?.config.reasoningEffort).toBe(effort ?? 'low')
    expect(parent.options.reasoningEffort).toBe('high')
  })

  it('classifies local activations concurrency-safe', async () => {
    const { ctx } = await continuableSetup()
    expect(new ToolExecutionPipeline(ctx, { get: (name, scope) => ctx.tools.get(name, scope) }).executionMode({
      signal: testToolSignal,
      callId: brandString<ToolCallId>('subagent-continuable'),
      name: 'subagent',
      arguments: { description: 'do work', prompt: 'Reply OK' },
    })).toEqual({ kind: 'parallel' })
  })

  it('starts a local activation and returns only its name in the tool receipt', async () => {
    const { ctx, parent } = await continuableSetup()
    const schema = ctx.tools.getAll().find(s => s.name === 'subagent')!
    // Continuable delegation has no Task, so the schema promises no collection.
    expect(schema.description).not.toContain('job_output')
    expect(schema.description).not.toContain('job_kill')
    expect(schema.description).toContain('send_message')
    expect(schema.description).toContain('steer it while running')
    expect(schema.description).not.toContain('send_message` starts a later turn')
    expect(schema.description).toContain('immediately returns its name')
    expect(schema.description).not.toContain('never poll or wait on it')
    const properties = (schema.parameters as {
      properties: Record<string, { description?: string }>
    }).properties
    expect(properties.run_in_background).toBeUndefined()
    const assembly = await ctx.systemPrompt.assemble(assembleContextFor(parent))
    const guidance = assembly.sections.find(section => section.name === 'tool:subagent')
    expect(guidance?.text).toBe('Start independent delegations with `subagent` together in one assistant message and continue useful work while they run. The concurrency limit of all the subagents is 8. When only waiting for their results remains, end your turn instead of sleeping or polling; the next result starts a new turn. Collect the subagent results required to complete the task before giving the user a final answer.\n\nBash, formatters, code generators, and scripts can overwrite concurrent edits without conflict detection; coordinate their changes explicitly. The agent integrating the work must review the final diff and run relevant tests.')

    const started = await callSubagent(
      ctx,
      { description: 'continuable work', prompt: 'dig in' },
      { agent: parent },
    )
    expect(started.isError, text(started)).toBe(false)
    expect(text(started)).toBe('started subagent agent-1')
    const childId = ctx.sessionProjections.getProjections(parent.session).values.subagentCatalog?.find(entry => entry.mode === 'continuable' && entry.name === 'agent-1')?.id
    expect(childId).toBeDefined()
    expect(started.isError ? undefined : started.value).toEqual({ kind: 'activation', name: 'agent-1' })
    // No Task was created for the continuable child.

    await vi.waitFor(() => {
      expect(ctx.agents.get(brandString<SessionId>(childId!))).toBeUndefined()
    }, { timeout: 5_000 })
    // The child id names a durable session carrying its continuation descriptor.
    const loaded = await loadStoredSession(ctx.sessionPersistence, brandString<SessionId>(childId!))
    expect(loaded.events.some(event => event.type === 'subagent/descriptor')).toBe(true)
    expect(loaded.events.some(event => event.type === 'assistant/message')).toBe(true)
  })

  it('starts a child under a requested name and rejects a sibling with the same name', async () => {
    const { ctx, parent } = await continuableSetup()
    const named = await callSubagent(ctx, { description: 'review', prompt: 'review it', name: 'reviewer' }, { agent: parent })
    expect(named.isError, text(named)).toBe(false)
    expect(text(named)).toBe('started subagent reviewer')
    const childId = ctx.sessionProjections.getProjections(parent.session).values.subagentCatalog?.find(entry => entry.mode === 'continuable' && entry.name === 'reviewer')?.id
    expect(childId).toBeDefined()
    expect(ctx.tools.get('subagent')?.output.presentationMeta?.({}, { kind: 'activation', name: 'reviewer' }))
      .toEqual({ kind: 'activation', name: 'reviewer' })
    const duplicate = await callSubagent(ctx, { description: 'review again', prompt: 'review it', name: 'reviewer' }, { agent: parent })
    expect(duplicate.isError).toBe(true)
    expect(text(duplicate)).toContain('agent name "reviewer" is already used by another subagent you created')
    await vi.waitFor(() => {
      expect(ctx.agents.get(brandString<SessionId>(childId!))).toBeUndefined()
    }, { timeout: 5_000 })
  })

  it('hides continuable guidance when the current agent restricts the tool', async () => {
    const { ctx, parent } = await continuableSetup()
    parent.ctx.tools.restrict({ deny: ['subagent'] })

    expect(ctx.tools.get('subagent', parent)).toBeUndefined()
    const assembly = await ctx.systemPrompt.assemble(assembleContextFor(parent))
    expect(assembly.sections.find(section => section.name === 'tool:subagent')?.text).toBe('')
  })

  it('isolates a cancelled continuable start from a concurrent sibling', async () => {
    const { ctx, parent } = await continuableSetup()
    const bothResolving = Promise.withResolvers<undefined>()
    const releaseDirectories = Promise.withResolvers<undefined>()
    const cancelled = new AbortController()
    let resolutionCount = 0
    const ensure = ctx.workingDirectory.ensure.bind(ctx.workingDirectory)
    const gatedEnsure: typeof ensure = async (...args) => {
      resolutionCount += 1
      if (resolutionCount === 2) bothResolving.resolve(undefined)
      await releaseDirectories.promise
      return ensure(...args)
    }
    // Both siblings wait in directory resolution, before either child Session exists.
    vi.spyOn(ctx.workingDirectory, 'ensure').mockImplementationOnce(gatedEnsure).mockImplementationOnce(gatedEnsure)
    const startedChildIds: SessionId[] = []
    ctx.on('subagent/start', (info) => { startedChildIds.push(info.id) })
    ctx.subagents.registerProvider({
      name: 'gated',
      capabilities: { agentOptions: true, agentPreset: false, depthLimit: true },
      inheritsParentContext: false,
      start: async () => { throw new Error('continuable policy must not start a one-shot child') },
      continuable: true,
    })
    tool.apply(ctx, {
      provider: 'gated',
      toolName: 'subagent_gated',
      maxDepth: 3,
    })

    const execute = (callId: string, description: string, signal: AbortSignal) => executeToolFixture(ctx, {
      signal,
      callId: brandString<ToolCallId>(callId),
      name: 'subagent_gated',
      arguments: { description, prompt: 'work' },
      agent: parent,
    })
    const cancelledResult = execute('continuable-cancelled', 'cancelled sibling', cancelled.signal)
    const survivingResult = execute('continuable-surviving', 'surviving sibling', testToolSignal)
    await bothResolving.promise
    cancelled.abort()
    releaseDirectories.resolve(undefined)

    const [failed, succeeded] = await Promise.all([cancelledResult, survivingResult])
    expect(failed.isError).toBe(true)
    expect(succeeded.isError, text(succeeded)).toBe(false)
    expect(startedChildIds).toHaveLength(1)
    const survivingChildId = startedChildIds[0]!
    const storedChildren = (await ctx.sessionPersistence.list())
      .filter(snapshot => snapshot.header.parentSession === parent.id)
      .map(snapshot => snapshot.header.id)
    expect(storedChildren).toEqual([survivingChildId])

    expect(succeeded.isError ? undefined : succeeded.value).toEqual({
      kind: 'activation',
      name: 'agent-2',
    })
    await vi.waitFor(() => {
      expect(ctx.agents.get(survivingChildId)).toBeUndefined()
    }, { timeout: 5_000 })
    const loaded = await loadStoredSession(ctx.sessionPersistence, survivingChildId)
    expect(loaded.events.some(event => event.type === 'subagent/descriptor')).toBe(true)
    expect(loaded.events.some(event => event.type === 'assistant/message')).toBe(true)
  })

})

describe('depth budget configuration', () => {
  /** Mount the tool over a request-capturing provider with full capabilities. */
  async function captureSetup(config: Omit<toolConfig, 'provider'> = {}) {
    const requests: SubagentStartRequest[] = []
    const ctx = await projectedContext()
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    ctx.subagents.registerProvider({
      name: 'capture',
      capabilities: { agentOptions: false, agentPreset: false, depthLimit: true },
      inheritsParentContext: false,
      start: async (request) => {
        requests.push(request)
        return {
          id: brandString<SessionId>(`capture-child-${requests.length}`),
          result: Promise.resolve({ output: [{ type: 'text', text: 'ok' }], stopReason: 'completed' as const }),
          dispose: async () => {},
        }
      },
    })
    await ctx.plugin(tool, { provider: 'capture', ...config })
    return { ctx, requests }
  }

  it('defaults maxDepth to 1 and forwards it in the start request', async () => {
    const { ctx, requests } = await captureSetup()
    await callSubagent(ctx, { description: 'd', prompt: 'p' })
    expect(requests[0]?.label).toBe('d')
    expect(requests[0]?.maxDepth).toBe(1)
  })

  it('rejects a numeric maxDepth on a provider without the depthLimit capability at mount', async () => {
    const ctx = await projectedContext()
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    ctx.subagents.registerProvider({
      name: 'no-depth',
      capabilities: { agentOptions: false, agentPreset: false, depthLimit: false },
      inheritsParentContext: false,
      start: async () => { throw new Error('unreachable') },
    })
    await expect(ctx.plugin(tool, { provider: 'no-depth' }))
      .rejects.toThrow(/provider-managed/)
  })

  it("'provider-managed' omits the cap so a capability-less provider mounts and starts", async () => {
    const requests: SubagentStartRequest[] = []
    const ctx = await projectedContext()
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    ctx.subagents.registerProvider({
      name: 'external',
      capabilities: { agentOptions: false, agentPreset: false, depthLimit: false },
      inheritsParentContext: false,
      start: async (request) => {
        requests.push(request)
        return {
          id: brandString<SessionId>('external-child'),
          result: Promise.resolve({ output: [{ type: 'text', text: 'ok' }], stopReason: 'completed' as const }),
          dispose: async () => {},
        }
      },
    })
    await ctx.plugin(tool, { provider: 'external', maxDepth: 'provider-managed' })
    await callSubagent(ctx, { description: 'd', prompt: 'p' })
    expect(requests[0]?.maxDepth).toBeUndefined()
  })
})

function admittedMessages(assembly: import('@deepseek-ai/dsh-system-prompt').PromptAssembly) {
  return assembly.systemUpdates(false).map(update => update.message)
}

/**
 * Import a second copy of the package's own modules that shares the packages
 * it depends on, as a composition that loads the package twice does.
 * @returns the second copy's plugin entry.
 */
async function secondToolCopy(): Promise<typeof tool> {
  const shared = new Map<string, object>([
    ['@deepseek-ai/cordis', Cordis], ['@deepseek-ai/dsh-brand', Brand],
    ['@deepseek-ai/dsh-subagent', Subagent], ['@deepseek-ai/dsh-tools', Tools], ['@deepseek-ai/schemastery', Schemastery],
  ])
  for (const [id, namespace] of shared) vi.doMock(id, () => namespace)
  vi.resetModules()
  try {
    const copy: typeof tool = await import('../src/index.ts')
    return copy
  } finally {
    for (const id of shared.keys()) vi.doUnmock(id)
  }
}
