/** CUA tool and prompt ownership follows live Agent presets and provider disposal. */
import { resolve } from 'node:path'
import { Context, Fiber, FiberState } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import * as ToolCua from '@deepseek-ai/dsh-tool-cua'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import AgentPresets from '@deepseek-ai/dsh-agent-preset-registry'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import ComputerUseRegistry from '@deepseek-ai/dsh-computer-use'
import NodeRuntime from '@deepseek-ai/dsh-ptc-runtime-node'
import Subprocess from '@deepseek-ai/dsh-subprocess'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import { scopeTarget } from '@deepseek-ai/dsh-scope'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { expect, it, onTestFinished, vi } from 'vitest'
import { apply, Config, CuaConfig, installCua, type CuaProgramExtension } from '../src/index.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

const programPrompt = 'Fixture CUA program guidance\n\nAccessibility tree defaults: maxElements=2000, maxDepth=25.\n\nMaximum click holdMs: 5000 ms.'

const extension: CuaProgramExtension = {
  tool: {
    name: 'fixture_ext', description: 'Fixture extension', parameters: { type: 'object' },
    output: { schema: { type: 'string' }, render: () => [] },
    async execute() { return 'ok' },
  },
  initializer: 'globalThis.cua.fixture = tools.fixture_ext;',
}

const provider = {
  name: 'test-cua-scopes',
  inject: ['computerUse', 'subprocess', 'tools', 'systemPrompt', 'agents'],
  Config: CuaConfig,
  apply(ctx: Context, config: CuaConfig) {
    installCua(ctx, config, {
      helperPath: resolve('unused-cua-helper'),
      createChannel() { throw new Error('Scope tests must not start a native helper') },
      permissionParameters: (_method, permission, locale) => ({ permission, locale }),
      getGuidance: kind => kind === 'raw' ? 'Fixture CUA guidance' : 'Fixture CUA program guidance',
      capabilities: {
        platform: 'macos', methods: ['getCapabilities', 'getApp', 'getState'], appLevelAccessibility: true,
        keyboard: ['app'], browser: false, coordinateSpace: 'screenshot-pixels',
      },
    })
  },
}

const programRow = { name: 'cordis:tool-cua' }
const rawRow = { ...programRow, config: { exposedTool: 'cua' } }

async function setup(presetIds: readonly string[] | false = ['standard', 'ptc'], withSandbox = true) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.baseUrl = import.meta.url
  await ctx.use(Loader)
  ctx.loader.builtins['tool-cua'] = ToolCua
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  if (withSandbox) await ctx.use(Sandbox)
  await ctx.use(SandboxPolicy, { mode: 'danger-full-access' })
  await mountAgentLoopTestHarness(ctx)
  await ctx.use(ComputerUseRegistry)
  await ctx.use(Subprocess, [])
  if (presetIds !== false) {
    await ctx.use(AgentPresets, { default: 'standard' })
    for (const id of presetIds) {
      await ctx.use({ inject: ['agentPresets'], async* apply(owner: Context) {
        const row = id === 'ptc' || id === 'custom-raw' ? rawRow : programRow
        const plugins = id === 'off' ? [] : [{ ...row, disabled: id === 'disabled' }]
        yield await owner.agentPresets.register({ id, plugins })
      } })
    }
  }
  const create = (id: string, preset: string) => ctx.agents.create({
    sessionId: brandString<SessionId>(id), setup: async (owner) => { await ctx.agentPresets.mount(owner, preset) },
  })
  return { ctx, create }
}

async function cuaPrompts(ctx: Context, agent: Agent): Promise<string[]> {
  return (await ctx.systemPrompt.assemble({ scope: agent })).sections
    .filter(section => section.name === 'computer-use:dsh-cua').map(section => section.text)
}

/** Commit the selected Agent's prepared system messages. */
async function commitPrompt(ctx: Context, agent: Agent) {
  const assembly = await ctx.systemPrompt.assemble({ scope: agent, session: agent.session })
  const updates = assembly.systemUpdates(false)
  for (const { message, intent } of updates) {
    agent.session.append('system/message', { turn: 1, step: 1, message }, intent)
  }
  // Callers inspect the updates this commit wrote.
  return { ...assembly, systemUpdates: () => updates }
}

/** Mount the preset registry with one `ptc` preset in a composition that started without them. */
async function mountPtcRegistry(ctx: Context) {
  const registry = ctx.use(AgentPresets, { default: 'ptc' })
  await registry
  const declaration = ctx.use({ inject: ['agentPresets'], async* apply(owner: Context) {
    yield await owner.agentPresets.register({ id: 'ptc', plugins: [rawRow] })
  } })
  await declaration
  return { registry, declaration }
}

it.each([
  { executionMode: 'per-call' },
  { scriptPersistence: true },
  { replScoped: false },
  { disableNodeApi: true },
  { disableNodeApi: false },
])('rejects explicit program evaluation settings %j', (unsupported) => {
  expect(() => {
    (CuaConfig as (value: object) => void)({ standaloneRunCode: { runtime: { timeoutMs: 1000, ...unsupported } } })
  }).toThrow()
  expect(CuaConfig({ standaloneRunCode: { runtime: { timeoutMs: 1000 } } }).standaloneRunCode.runtime.timeoutMs).toBe(1000)
})

it.each([
  { executionMode: 'persistent-in-memory' as const },
  { scriptPersistence: false as const },
  { replScoped: true as const },
])('accepts former default program evaluation setting %j as a no-op', (legacyDefault) => {
  const runtime = { timeoutMs: 1000, ...legacyDefault }
  expect(CuaConfig({ standaloneRunCode: { runtime } }).standaloneRunCode.runtime.timeoutMs).toBe(1000)
})

it.each([false, true])('warns at provider startup only when user simulation is enabled (%s)', async (simulateUserInput) => {
  const { ctx } = await setup(false)
  const warnings: string[] = []
  await ctx.use({ ...provider, apply(owner: Context, config: CuaConfig) {
    const warn = vi.spyOn(owner.logger, 'warn').mockImplementation((message) => { warnings.push(String(message)) })
    try { provider.apply(owner, config) } finally { warn.mockRestore() }
  } }, { simulateUserInput })
  expect(warnings).toEqual(simulateUserInput ? [
    'CUA simulateUserInput is enabled for all sessions using this provider. '
    + 'Other connections to the same helper treat their actions as external input.',
  ] : [])
})

it('gives opted-in presets and uncomposed Agents a program tool without changing the shared runtime', async () => {
  const { ctx, create } = await setup(['standard', 'ptc', 'custom'])
  const shared = { programFormat: 'function-body', retainsState: false }
  ctx.provide('ptcRuntime', shared)
  const mounted = ctx.use(provider, {})
  await mounted
  for (const preset of ['standard', 'custom']) {
    const handle = await create(`cua-${preset}`, preset)
    expect(ctx.tools.getAll(handle.agent).map(tool => tool.name)).toContain('cua_run_code')
    expect(ctx.tools.get('cua', handle.agent)).toBeUndefined()
    expect(ctx.tools.get('cua_run_code', handle.agent)?.description).toContain('global cua object is ready')
    await handle.dispose()
  }
  const uncomposed = await ctx.agents.create({ sessionId: brandString<SessionId>('cua-uncomposed') })
  expect(ctx.tools.get('cua_run_code', uncomposed.agent)).toBeDefined()
  expect(ctx.tools.get('cua', uncomposed.agent)).toBeUndefined()
  expect(await cuaPrompts(ctx, uncomposed.agent)).toEqual([programPrompt])
  expect(ctx.get('ptcRuntime')).toMatchObject(shared)
  // The program service lives with the dedicated runtime and leaves with the provider; an Agent without an
  // environment has nothing to release.
  await expect(ctx.get('cuaPrograms')?.release(uncomposed.agent)).resolves.toBeUndefined()
  const image = { attachmentId: 'sha256:' + 'b'.repeat(64), mediaType: 'image/png', bytes: 1, width: 400, height: 200 } as const
  expect(ctx.get('cuaPrograms')?.screenshotRequestTarget(image as never)).toBeUndefined()
  await mounted.dispose()
  expect(ctx.get('cuaPrograms')).toBeUndefined()
})

it('skips the standalone environment reminder when a fork uses raw CUA', async () => {
  const { ctx, create } = await setup()
  await ctx.use(provider, {})
  const { agent: parent } = await create('cua-parent', 'standard')
  await commitPrompt(ctx, parent)
  const data = await ctx.sessionData.create(
    brandString<SessionId>('raw-cua-child'),
    { isSeeded: true },
    { seed: parent.session.snapshotEvents(), inheritedEventCount: parent.session.seq },
  )
  const { agent: child } = await ctx.agents.createFromData(data, {
    setup: async (owner) => { await ctx.agentPresets.mount(owner, 'ptc') },
  })
  expect(child.session.firstLiveSeq).toBeGreaterThan(0)
  expect(ctx.tools.get('cua', child)).toBeDefined()
  await expect(ctx.waterfall(scopeTarget(child, child), 'agent/pre-step', {
    agent: child, messages: [], turn: 1, step: 1, signal: new AbortController().signal, modelSelection: { provider: 'mock', model: 'mock' },
  }, async () => ({ kind: 'enter' as const, messages: [] }))).resolves.toEqual({ kind: 'enter', messages: [] })
})

it('limits opted-in presets and Agents without a preset to cua under a raw-only provider', async () => {
  const { ctx, create } = await setup()
  const mounted = ctx.use(provider, { agentPreset: false })
  await mounted
  const handle = await create('cua-global', 'standard')
  const uncomposed = await ctx.agents.create({ sessionId: brandString<SessionId>('cua-raw-uncomposed') })
  for (const { agent } of [handle, uncomposed]) {
    expect(ctx.tools.get('cua', agent)).toBeDefined()
    expect(ctx.tools.get('cua_run_code', agent)).toBeUndefined()
  }
  const guidance = (await cuaPrompts(ctx, handle.agent)).join('\n')
  expect(guidance).toContain('Fixture CUA guidance')
  expect(guidance).not.toContain('Raw tools use { method, params }')
  expect(guidance).not.toContain('getAccessibilityTree maps to getState')
  expect(ctx.get('cuaPrograms')).toBeUndefined()
  await mounted.dispose()
  expect(ctx.tools.get('cua', handle.agent)).toBeUndefined()
  expect(ctx.tools.get('cua', uncomposed.agent)).toBeUndefined()
})

it('gives Agents a program tool in a composition without a preset registry', async () => {
  const { ctx } = await setup(false)
  expect(ctx.get('agentPresets')).toBeUndefined()
  const existing = await ctx.agents.create({ sessionId: brandString<SessionId>('no-registry-existing') })
  const mounted = ctx.use(provider, {})
  await mounted
  await expect.poll(() => ctx.tools.get('cua_run_code', existing.agent)).toBeDefined()
  const creationListeners = () => ctx.events.dispatch('serial', ['agent/created']).length
  const before = creationListeners()
  const fresh = await ctx.agents.create({ sessionId: brandString<SessionId>('no-registry-fresh') })
  expect(creationListeners()).toBe(before)
  expect(ctx.tools.getAll(fresh.agent).map(tool => tool.name)).toContain('cua_run_code')
  expect(ctx.tools.get('cua', fresh.agent)).toBeUndefined()
  expect(await cuaPrompts(ctx, fresh.agent)).toEqual([programPrompt])
  await fresh.dispose()
  expect(ctx.tools.get('cua_run_code', fresh.agent)).toBeUndefined()
  await mounted.dispose()
  expect(ctx.tools.get('cua_run_code', existing.agent)).toBeUndefined()
  expect(await cuaPrompts(ctx, existing.agent)).toEqual([])
  expect(ctx.get('cuaPrograms')).toBeUndefined()
})

it('does not enable a fallback on a retired preset when the registry unloads', async () => {
  const { ctx, create } = await setup(false)
  await ctx.use(provider, {})
  const early = await ctx.agents.create({ sessionId: brandString<SessionId>('registry-early') })
  const { registry, declaration } = await mountPtcRegistry(ctx)
  const ptc = await create('registry-ptc', 'ptc')
  expect(ctx.tools.get('cua', ptc.agent)).toBeDefined()
  await registry.dispose()
  expect(ctx.tools.get('cua_run_code', ptc.agent)).toBeUndefined()
  expect(ctx.tools.get('cua', ptc.agent)).toBeUndefined()
  expect(await cuaPrompts(ctx, ptc.agent)).toEqual([])
  await ctx.use(AgentPresets, { default: 'ptc' })
  await expect.poll(() => declaration.state).toBe(FiberState.ACTIVE)
  const remounted = await create('registry-remounted', 'ptc')
  expect(ctx.tools.get('cua', remounted.agent)).toBeDefined()
  expect(ctx.tools.get('cua_run_code', early.agent)).toBeDefined()
  expect(ctx.tools.get('cua_run_code', ptc.agent)).toBeUndefined()
})

it.each(['ptc', false] as const)('withdraws calls, guidance and the skill together with agentPreset=%s', async (agentPreset) => {
  const { ctx, create } = await setup(['standard', 'custom-raw', 'off', 'disabled'])
  await ctx.use(SkillRegistry)
  const handle = await create('without-cua', 'off')
  const mounted = ctx.use(provider, { agentPreset })
  await mounted
  const raw = await create('with-raw', 'custom-raw')
  const enabled = await create('with-cua', 'standard')
  const disabled = await create('disabled-row', 'disabled')
  expect(ctx.tools.get('cua', raw.agent)).toBeDefined()
  expect(ctx.tools.get('cua_run_code', raw.agent)).toBeUndefined()
  const name = agentPreset === false ? 'cua' : 'cua_run_code'
  expect(ctx.tools.get(name, enabled.agent)).toBeDefined()
  expect(await ctx.skills.get('computer-use', { scope: enabled.agent })).toBeDefined()
  for (const { agent } of [handle, disabled]) {
    expect(await cuaPrompts(ctx, agent)).toEqual([])
    expect(await ctx.skills.get('computer-use', { scope: agent })).toBeUndefined()
    const batch = await ctx.tools.execute({
      agent, signal: new AbortController().signal,
      calls: ['cua', 'cua_run_code'].map(tool => ({
        type: 'tool-call', id: brandString<ToolCallId>(tool), name: tool, arguments: '{}',
      })),
    })
    expect(batch.results.map(item => item.result.error?.info?.code)).toEqual(['UNKNOWN_TOOL', 'UNKNOWN_TOOL'])
  }
  await ctx.agentPresets.select(handle.agent, 'standard')
  expect(ctx.tools.get(name, handle.agent)).toBeDefined()
  await ctx.agentPresets.select(handle.agent, 'off')
  expect(ctx.tools.get(name, handle.agent)).toBeUndefined()
  expect(await cuaPrompts(ctx, handle.agent)).toEqual([])
  expect(await ctx.skills.get('computer-use', { scope: handle.agent })).toBeUndefined()
  expect(ctx.tools.get(name, enabled.agent)).toBeDefined()
  await mounted.dispose()
  expect(await ctx.skills.get('computer-use', { scope: enabled.agent })).toBeUndefined()
})

it.each([
  { enabled: false },
  { disabled: true },
  { mode: 'raw' },
  { exposedTool: 'raw' },
  { exposedTool: 'program' },
  { exposedTool: 'tools.cua' },
])('refuses invalid tool-cua settings %j instead of exposing the default tool', async (config) => {
  const { ctx, create } = await setup([])
  await ctx.use(provider, {})
  await ctx.use({ inject: ['agentPresets'], async* apply(owner: Context) {
    yield await owner.agentPresets.register({ id: 'invalid', plugins: [{ ...programRow, config }] })
  } })
  expect((await ctx.agentPresets.resolve('invalid')).broken).toContain('tool-cua')
  await expect(create('bad-setting', 'invalid')).rejects.toThrow()
})

it.each(['cua_run_code', 'cua'] as const)('requires the Host switch and an active preset row for %s', async (exposedTool) => {
  const { ctx, create } = await setup(['standard'])
  await ctx.use(SkillRegistry)
  for (const disabled of [false, true]) {
    await ctx.use({ inject: ['agentPresets'], async* apply(owner: Context) {
      yield await owner.agentPresets.register({
        id: disabled ? 'opt-out' : 'on', plugins: [{ ...programRow, disabled, config: { exposedTool } }],
      })
    } })
  }
  Object.assign(ctx.loader.builtins, { 'ui-cua': { apply, Config }, 'fixture-cua': provider })
  const settings = ctx.loader.resolve(await ctx.loader.create({ name: 'cordis:ui-cua', config: { enabled: false } }))
  await ctx.loader.create({ name: 'cordis:fixture-cua', inject: ['cuaEnabled'] })
  await ctx.loader.await()
  const active = await create('explicit-on', 'on')
  const inactive = await create('explicit-off', 'opt-out')
  const defaults = await create('implicit-on', 'standard')
  const toolNames = (agent: Agent) => ctx.tools.getAll(agent).map(tool => tool.name)
    .filter(name => name === 'cua' || name === 'cua_run_code')
  const check = async (enabled: boolean) => {
    await expect.poll(() => toolNames(active.agent)).toEqual(enabled ? [exposedTool] : [])
    expect(toolNames(defaults.agent)).toEqual(enabled ? ['cua_run_code'] : [])
    expect(toolNames(inactive.agent)).toEqual([])
    expect(await cuaPrompts(ctx, inactive.agent)).toEqual([])
    expect(await ctx.skills.get('computer-use', { scope: inactive.agent })).toBeUndefined()
    expect(await cuaPrompts(ctx, active.agent)).toHaveLength(enabled ? 1 : 0)
    expect((await ctx.skills.get('computer-use', { scope: active.agent })) !== undefined).toBe(enabled)
  }
  await check(false)
  for (const enabled of [true, false, true]) {
    await settings.update({ config: { enabled } })
    await ctx.loader.await()
    await check(enabled)
  }
})

it('does not wait for a missing program runtime when the preset omits CUA', async () => {
  const { ctx, create } = await setup(['off', 'standard'], false)
  await ctx.use(provider, {})
  const { agent } = await create('disabled-no-runtime', 'off')
  expect(await cuaPrompts(ctx, agent)).toEqual([])
  await expect(create('enabled-no-runtime', 'standard')).rejects.toThrow('CUA program tool is unavailable')
})

it.each([
  { agentPreset: 'ptc', name: 'cua_run_code', args: { code: 'inspect(1)', description: 'Check admission' } },
  { agentPreset: false, name: 'cua', args: { method: 'getCapabilities', params: {} } },
] as const)('applies restrictions to inherited $name before and after Agent creation', async ({ agentPreset, name, args }) => {
  const { ctx } = await setup(false)
  await ctx.use(SkillRegistry)
  await ctx.use(provider, { agentPreset })
  const { agent: other } = await ctx.agents.create({ sessionId: brandString<SessionId>('other') })
  const { agent } = await ctx.agents.create({
    sessionId: brandString<SessionId>('restricted'),
    setup: (scope) => { scope.tools.restrict({ allow: [name] }) },
  })
  const call = { type: 'tool-call' as const, id: brandString<ToolCallId>('restricted-cua'), name, arguments: JSON.stringify(args) }
  const request = { calls: [call], signal: new AbortController().signal }
  const unowned = await ctx.tools.execute(request)
  expect(unowned.results[0]?.result.error?.info?.code).toBe('TOOL_CONTEXT_UNAVAILABLE')
  const definition = ctx.tools.get(name, agent)
  expect(definition).toBeDefined()
  await expect.poll(() => ctx.skills.get('computer-use', { scope: agent })).toBeDefined()
  const restore = agent.ctx.tools.restrict({ deny: [name] })
  expect(ctx.tools.get(name, agent)).toBeUndefined()
  expect(ctx.tools.getAll(agent).map(tool => tool.name)).not.toContain(name)
  expect((await ctx.tools.execute({ ...request, agent })).results[0]?.result.error?.info?.code).toBe('UNKNOWN_TOOL')
  expect(await cuaPrompts(ctx, agent)).toEqual([])
  await expect.poll(() => ctx.skills.get('computer-use', { scope: agent })).toBeUndefined()
  expect(ctx.tools.get(name, other)).toBe(definition)
  expect(await cuaPrompts(ctx, other)).toHaveLength(1)
  restore()
  expect(ctx.tools.get(name, agent)).toBe(definition)
  expect(await cuaPrompts(ctx, agent)).toHaveLength(1)
  await expect.poll(() => ctx.skills.get('computer-use', { scope: agent })).toBeDefined()
})

it('preserves restrictions for Agents without a preset across program reloads', async () => {
  const { ctx } = await setup(false)
  const { agent } = await ctx.agents.create({ sessionId: brandString<SessionId>('pre-existing') })
  const restore = agent.ctx.tools.restrict({ deny: ['cua_run_code'] })
  await ctx.use(provider, {})
  const { agent: other } = await ctx.agents.create({ sessionId: brandString<SessionId>('available') })
  const previous = ctx.tools.get('cua_run_code', other)
  expect(previous).toBeDefined()
  expect(ctx.tools.get('cua_run_code', agent)).toBeUndefined()
  const remove = ctx.cuaPrograms.registerExtension(extension)
  onTestFinished(remove)
  await expect.poll(() => {
    const current = ctx.tools.get('cua_run_code', other)
    return current !== undefined && current !== previous
  }).toBe(true)
  expect(ctx.tools.get('cua_run_code', agent)).toBeUndefined()
  expect(await cuaPrompts(ctx, agent)).toEqual([])
  restore()
  expect(ctx.tools.get('cua_run_code', agent)).toBe(ctx.tools.get('cua_run_code', other))
  expect(await cuaPrompts(ctx, agent)).toEqual([programPrompt])
})

it.each(['ptc', false] as const)('withdraws the default tool before reporting the first preset binding (%s)', async (agentPreset) => {
  const { ctx } = await setup(['off'])
  await ctx.use(provider, { agentPreset })
  const name = agentPreset === false ? 'cua' : 'cua_run_code'
  const { agent } = await ctx.agents.create({ sessionId: brandString<SessionId>('uncomposed-off') })
  expect(ctx.tools.get(name, agent)).toBeDefined()
  const changes: boolean[] = []
  ctx.on('tools/change', () => { changes.push(ctx.tools.get(name, agent) !== undefined) })
  await ctx.agentPresets.select(agent, 'off')
  expect(changes.length).toBeGreaterThan(0)
  expect(changes).not.toContain(true)
  expect(ctx.tools.get(name, agent)).toBeUndefined()
  expect(await cuaPrompts(ctx, agent)).toEqual([])
})

it('selects one CUA transport for existing and new Agents and removes both on unload', async () => {
  const { ctx, create } = await setup()
  const existing = await create('existing', 'ptc')
  const standard = await create('standard', 'standard')
  expect(ctx.tools.get('cua', existing.agent)).toBeUndefined()
  const mounted = ctx.use(provider, {})
  await mounted
  await expect.poll(() => ctx.tools.get('cua', existing.agent)).toBeDefined()
  expect(ctx.tools.get('cua', standard.agent)).toBeUndefined()
  await expect.poll(() => ctx.tools.get('cua_run_code', standard.agent)).toBeDefined()
  expect(ctx.tools.get('cua_run_code', existing.agent)).toBeUndefined()
  expect(ctx.get('ptcRuntime')).toBeUndefined()
  const { sections } = await ctx.systemPrompt.assemble({ scope: existing.agent })
  expect(sections.find(section => section.name === 'computer-use:dsh-cua')?.text).toContain('Fixture CUA guidance')
  await ctx.agentPresets.select(existing.agent, 'ptc')
  expect(ctx.tools.getAll(existing.agent).filter(tool => tool.name === 'cua')).toHaveLength(1)
  const fresh = await create('fresh', 'ptc')
  expect(ctx.tools.get('cua', fresh.agent)).toBeDefined()
  await ctx.agentPresets.select(existing.agent, 'standard')
  await expect.poll(() => ctx.tools.get('cua', existing.agent)).toBeUndefined()
  await expect.poll(() => ctx.tools.get('cua_run_code', existing.agent)).toBeDefined()
  const standardSections = (await ctx.systemPrompt.assemble({ scope: existing.agent })).sections
  expect(standardSections.find(section => section.name === 'computer-use:dsh-cua')?.text).toContain('Fixture CUA program guidance')
  await ctx.agentPresets.select(existing.agent, 'ptc')
  await expect.poll(() => ctx.tools.get('cua', existing.agent)).toBeDefined()
  await commitPrompt(ctx, existing.agent)
  await fresh.dispose()
  expect(ctx.tools.get('cua', existing.agent)).toBeDefined()
  await mounted.dispose()
  expect(ctx.tools.get('cua_run_code', standard.agent)).toBeUndefined()
  expect(ctx.tools.get('cua', existing.agent)).toBeUndefined()
  const retirement = await commitPrompt(ctx, existing.agent)
  expect(admittedMessages(retirement).flatMap(message => message.source.sections ?? []))
    .toContainEqual(expect.objectContaining({ name: 'computer-use:dsh-cua', state: 'retired' }))
  expect(admittedMessages(retirement).flatMap(message => message.content))
    .toContainEqual({ type: 'text', text: 'The CUA instructions no longer apply.' })
  expect((await ctx.systemPrompt.assemble({ scope: existing.agent })).sections
    .some(section => section.name === 'computer-use:dsh-cua')).toBe(false)
  const reloaded = ctx.use(provider, {})
  await reloaded
  await expect.poll(() => ctx.tools.get('cua', existing.agent)).toBeDefined()
  expect(ctx.tools.get('cua', standard.agent)).toBeUndefined()
  await reloaded.dispose()
})

it('keeps initialization registered while program tools reload their directory dependency', async () => {
  const { ctx, create } = await setup()
  const register = vi.spyOn(NodeRuntime.prototype, 'registerEnvironmentInitializer')
  onTestFinished(() => { register.mockRestore() })
  await ctx.use(provider, {})
  expect(register).toHaveBeenCalledOnce()
  const standard = await create('cua-dependency-standard', 'standard')
  const ptc = await create('cua-dependency-ptc', 'ptc')
  const previous = ctx.tools.get('cua_run_code', standard.agent)
  const raw = ctx.tools.get('cua', ptc.agent)
  const rawPrompts = await cuaPrompts(ctx, ptc.agent)
  expect(previous).toBeDefined()
  expect(raw).toBeDefined()
  expect(rawPrompts).toHaveLength(1)
  const directoryProvider = [...ctx[Context.components].get(WorkingDirectory)?.fibers ?? []][0]
  expect(directoryProvider).toBeDefined()
  await directoryProvider?.dispose()
  expect(ctx.tools.get('cua_run_code', standard.agent)).toBeUndefined()
  expect(ctx.tools.get('cua', ptc.agent)).toBe(raw)
  expect(await cuaPrompts(ctx, ptc.agent)).toEqual(rawPrompts)
  expect(await cuaPrompts(ctx, standard.agent)).toEqual([])
  await ctx.use(WorkingDirectory)
  await expect.poll(() => ctx.tools.get('cua_run_code', standard.agent)).toBeDefined()
  expect(ctx.tools.get('cua_run_code', standard.agent) === previous).toBe(false)
  expect(register).toHaveBeenCalledOnce()
  expect(ctx.tools.get('cua', ptc.agent)).toBe(raw)
  expect(await cuaPrompts(ctx, ptc.agent)).toEqual(rawPrompts)
  await ctx.agentPresets.select(standard.agent, 'ptc')
  expect(ctx.tools.get('cua_run_code', standard.agent)).toBeUndefined()
  expect(ctx.tools.get('cua', standard.agent)).toBeDefined()
  await ctx.agentPresets.select(standard.agent, 'standard')
  expect(ctx.tools.get('cua_run_code', standard.agent)).toBeDefined()
  expect(ctx.tools.get('cua', standard.agent)).toBeUndefined()
})

it('keeps raw CUA and the shared runtime while the private runtime is absent', async () => {
  const { ctx, create } = await setup()
  const shared = { programFormat: 'repl', retainsState: true }
  ctx.provide('ptcRuntime', shared)
  await ctx.use(provider, {})
  const standard = await create('private-loss-standard', 'standard')
  const ptc = await create('private-loss-ptc', 'ptc')
  const raw = ctx.tools.get('cua', ptc.agent)
  const rawPrompts = await cuaPrompts(ctx, ptc.agent)
  const previous = ctx.tools.get('cua_run_code', standard.agent)
  const privateRuntime = [...ctx[Context.components].get(NodeRuntime)?.fibers ?? []][0]
  if (privateRuntime === undefined) throw new Error('missing private runtime fixture')
  await privateRuntime.dispose()
  expect(ctx.tools.get('cua', ptc.agent)).toBe(raw)
  expect(await cuaPrompts(ctx, ptc.agent)).toEqual(rawPrompts)
  expect(ctx.tools.get('cua_run_code', standard.agent)).toBeUndefined()
  expect(await cuaPrompts(ctx, standard.agent)).toEqual([])
  expect(ctx.get('ptcRuntime')).toBe(shared)
  const fresh = await create('private-loss-new-ptc', 'ptc')
  expect(ctx.tools.get('cua', fresh.agent)).toBe(raw)
  await privateRuntime.parent.use(NodeRuntime, {})
  await expect.poll(() => ctx.tools.get('cua_run_code', standard.agent)).toBeDefined()
  expect(ctx.tools.get('cua_run_code', standard.agent) === previous).toBe(false)
  expect(ctx.tools.get('cua', ptc.agent)).toBe(raw)
  expect(ctx.get('ptcRuntime')).toBe(shared)
})

it('creates raw Agents while private runtime startup is pending', async () => {
  const { ctx, create } = await setup(undefined, false)
  await ctx.use(provider, {})
  const ptc = await create('private-pending-ptc', 'ptc')
  const raw = ctx.tools.get('cua', ptc.agent)
  expect(raw).toBeDefined()
  expect((await cuaPrompts(ctx, ptc.agent)).join('')).toContain('Fixture CUA guidance')
  await expect(ctx.cuaPrograms.release(ptc.agent)).resolves.toBeUndefined()
  await expect(create('private-pending-standard', 'standard')).rejects.toThrow('CUA program tool is unavailable')
  await expect(ctx.agents.create({ sessionId: brandString<SessionId>('private-pending-uncomposed') }))
    .rejects.toThrow('CUA program tool is unavailable')
  await ctx.use(Sandbox)
  const standard = await create('private-restored-standard', 'standard')
  expect(ctx.tools.get('cua_run_code', standard.agent)).toBeDefined()
  expect(ctx.tools.get('cua', ptc.agent)).toBe(raw)
})

it('creates raw Agents at every point of provider startup while the private runtime fails', async () => {
  const { ctx, create } = await setup()
  const report = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
  onTestFinished(() => { report.mockRestore() })
  const { agent } = await create('startup-ptc', 'ptc')
  const starting = ctx.use(provider, { standaloneRunCode: { runtime: { maxOutputBytes: 1 } } })
  // A real creation spans several microtasks. The provider's listener is the only one here, so each
  // announcement reaches it in the microtask that sends it.
  const outcomes: Promise<string>[] = []
  let announcedAfterRegistration = false
  for (let turn = 0; turn < 32; turn++) {
    announcedAfterRegistration ||= ctx.tools.get('cua', agent) !== undefined
    outcomes.push(ctx.serial(scopeTarget(agent, agent), 'agent/created', { agent, source: 'startup' })
      .then(() => 'created', (error: unknown) => String(error)))
    await Promise.resolve()
  }
  expect(announcedAfterRegistration).toBe(true)
  expect((await Promise.all(outcomes)).filter(outcome => outcome !== 'created')).toEqual([])
  await starting
  expect(ctx.tools.get('cua', agent)).toBeDefined()
  expect(ctx.tools.get('cua_run_code', agent)).toBeUndefined()
})

it('uses a corrected private runtime after the failed instance is replaced', async () => {
  const { ctx, create } = await setup()
  const report = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
  onTestFinished(() => { report.mockRestore() })
  await ctx.use(provider, { standaloneRunCode: { runtime: { maxOutputBytes: 1 } } })
  const ptc = await create('failed-node-ptc', 'ptc')
  const raw = ctx.tools.get('cua', ptc.agent)
  expect(raw).toBeDefined()
  const failed = [...ctx[Context.components].get(NodeRuntime)?.fibers ?? []][0]
  if (failed === undefined) throw new Error('missing failed private runtime')
  await expect(create('failed-node-standard', 'standard')).rejects.toThrow('maxOutputBytes')
  await failed.dispose()
  await failed.parent.use(NodeRuntime, {})
  const standard = await create('replacement-node-standard', 'standard')
  expect(ctx.tools.get('cua_run_code', standard.agent)).toBeDefined()
  expect(ctx.tools.get('cua', ptc.agent)).toBe(raw)
  expect((await cuaPrompts(ctx, ptc.agent)).join('')).toContain('Fixture CUA guidance')
})

it.each(['ptc', 'standard'])('ignores a queued %s creation listener after optional CUA unload', async (preset) => {
  const { ctx, create } = await setup()
  const mounted = ctx.use(provider, {})
  await mounted
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  const resume: PromiseWithResolvers<void> = Promise.withResolvers()
  ctx.on('agent/created', async () => { entered.resolve(); await resume.promise }, { prepend: true })
  const creating = create('queued-provider-unload', preset)
  try {
    await entered.promise
    await mounted.dispose()
    resume.resolve()
    const handle = await creating
    expect(ctx.tools.get('cua', handle.agent)).toBeUndefined()
    expect(ctx.tools.get('cua_run_code', handle.agent)).toBeUndefined()
    expect(await cuaPrompts(ctx, handle.agent)).toEqual([])
  } finally { resume.resolve(); await creating }
})

it('ignores an Agent creation that completes while the provider unloads', async () => {
  const { ctx, create } = await setup()
  const mounted = ctx.use(provider, {})
  await mounted
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  const resume: PromiseWithResolvers<void> = Promise.withResolvers()
  const register = vi.spyOn(ctx.tools, 'register')
  onTestFinished(() => { register.mockRestore() })
  ctx.on('agent/created', async () => { entered.resolve(); await resume.promise }, { prepend: true })
  const creating = create('unload-window-raw', 'ptc')
  try {
    await entered.promise
    const disposing = mounted.dispose()
    // Resume the suspended serial creation inside the unload window: `closing`
    // is already true, but the listener is unregistered only after the awaited
    // dependent fibers settle, so it still runs and must not register tools.
    resume.resolve()
    await disposing
    const handle = await creating
    expect(register).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'cua' }))
    expect(await cuaPrompts(ctx, handle.agent)).toEqual([])
  } finally { resume.resolve(); await creating }
})

it.each([true, false])('finishes Agent creation when CUA unloads during private readiness (preset: %s)', async (composed) => {
  const { ctx, create } = await setup()
  const mounted = ctx.use(provider, {})
  await mounted
  const runtime = [...ctx[Context.components].get(NodeRuntime)?.fibers ?? []][0]
  if (runtime === undefined) throw new Error('missing private runtime fixture')
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  const resume: PromiseWithResolvers<void> = Promise.withResolvers()
  const ready = runtime.settle.bind(runtime)
  const waiting = vi.spyOn(runtime, 'settle').mockImplementationOnce(async () => {
    entered.resolve()
    await resume.promise
    return ready()
  })
  onTestFinished(() => { waiting.mockRestore(); resume.resolve() })
  const creating = composed ? create('waiting-program-unload', 'standard')
    : ctx.agents.create({ sessionId: brandString<SessionId>('waiting-uncomposed-unload') })
  try {
    await entered.promise
    await mounted.dispose()
    resume.resolve()
    const handle = await creating
    expect(ctx.tools.get('cua', handle.agent)).toBeUndefined()
    expect(ctx.tools.get('cua_run_code', handle.agent)).toBeUndefined()
    expect(await cuaPrompts(ctx, handle.agent)).toEqual([])
  } finally { resume.resolve(); await creating }
})

it('creates raw Agents even when private initialization registration fails', async () => {
  const { ctx, create } = await setup()
  const register = vi.spyOn(NodeRuntime.prototype, 'registerEnvironmentInitializer')
    .mockImplementation(() => { throw new Error('private initializer failed') })
  const report = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
  onTestFinished(() => { register.mockRestore(); report.mockRestore() })
  await ctx.use(provider, {})
  const ptc = await create('private-failed-ptc', 'ptc')
  expect(ctx.tools.get('cua', ptc.agent)).toBeDefined()
  expect((await cuaPrompts(ctx, ptc.agent)).join('')).toContain('Fixture CUA guidance')
  await expect(create('private-failed-standard', 'standard')).rejects.toThrow('private initializer failed')
  expect(ctx.tools.get('cua', ptc.agent)).toBeDefined()
})

it('switches modes synchronously without exposing both tools while programs are unavailable', async () => {
  const { ctx, create } = await setup()
  await ctx.use(provider, {})
  const owner = await create('unavailable-switch', 'ptc')
  const directoryProvider = [...ctx[Context.components].get(WorkingDirectory)?.fibers ?? []][0]
  if (directoryProvider === undefined) throw new Error('missing directory fixture')
  await directoryProvider.dispose()
  const counts: number[] = []
  ctx.on('tools/change', () => {
    counts.push(ctx.tools.getAll(owner.agent).filter(tool => tool.name === 'cua' || tool.name === 'cua_run_code').length)
  })
  await ctx.agentPresets.select(owner.agent, 'standard')
  expect(ctx.tools.get('cua', owner.agent)).toBeUndefined()
  expect(ctx.tools.get('cua_run_code', owner.agent)).toBeUndefined()
  expect(await cuaPrompts(ctx, owner.agent)).toEqual([])
  await ctx.agentPresets.select(owner.agent, 'ptc')
  expect(ctx.tools.get('cua', owner.agent)).toBeDefined()
  expect((await cuaPrompts(ctx, owner.agent)).join('')).toContain('Fixture CUA guidance')
  await ctx.use(WorkingDirectory)
  await ctx.agentPresets.select(owner.agent, 'standard')
  await expect.poll(() => ctx.tools.get('cua_run_code', owner.agent)).toBeDefined()
  expect(ctx.tools.get('cua', owner.agent)).toBeUndefined()
  expect(await cuaPrompts(ctx, owner.agent)).toEqual([programPrompt])
  expect(counts.length).toBeGreaterThan(0)
  expect(counts.every(count => count <= 1)).toBe(true)
})

it('rolls back a partial program publication without withdrawing raw CUA', async () => {
  const { ctx, create } = await setup()
  await ctx.use(provider, {})
  const standard = await create('publication-standard', 'standard')
  const ptc = await create('publication-ptc', 'ptc')
  const raw = ctx.tools.get('cua', ptc.agent)
  const directoryProvider = [...ctx[Context.components].get(WorkingDirectory)?.fibers ?? []][0]
  if (directoryProvider === undefined) throw new Error('missing directory fixture')
  await directoryProvider.dispose()
  const attempted: PromiseWithResolvers<void> = Promise.withResolvers()
  const section = vi.spyOn(ctx.systemPrompt, 'section').mockImplementationOnce(() => {
    attempted.resolve()
    throw new Error('program prompt failed')
  })
  const report = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
  onTestFinished(() => { section.mockRestore(); report.mockRestore() })
  await ctx.use(WorkingDirectory)
  await attempted.promise
  expect(ctx.tools.get('cua_run_code', standard.agent)).toBeUndefined()
  expect(await cuaPrompts(ctx, standard.agent)).toEqual([])
  expect(ctx.tools.get('cua', ptc.agent)).toBe(raw)
  expect((await cuaPrompts(ctx, ptc.agent)).join('')).toContain('Fixture CUA guidance')
  const fibers = [...ctx[Context.components].values()].flatMap(runtime => [...runtime.fibers])
  const failed = fibers.find(fiber => fiber.runtime?.name === 'cua-program-tools')
  const initializer = fibers.find(fiber => fiber.runtime?.name === 'cua-program-initializer')
  if (failed === undefined || initializer === undefined) throw new Error('missing program lifecycle fixture')
  await expect(failed).rejects.toThrow('program prompt failed')
  expect(failed.state).toBe(FiberState.FAILED)
  expect(initializer.state).toBe(FiberState.ACTIVE)
  section.mockRestore()
  await failed.update(failed.rawConfig)
  await expect.poll(() => ctx.tools.get('cua_run_code', standard.agent)).toBeDefined()
  expect(await cuaPrompts(ctx, standard.agent)).toEqual([programPrompt])
  expect(ctx.tools.get('cua', ptc.agent)).toBe(raw)
})

it('reports a legacy raw preset ID and uses the tool form selected by each row', async () => {
  const { ctx, create } = await setup()
  const warnings: string[] = []
  await ctx.use({ ...provider, apply(owner: Context, config: CuaConfig) {
    const warn = vi.spyOn(owner.logger, 'warn').mockImplementation((message) => { warnings.push(String(message)) })
    try { provider.apply(owner, config) } finally { warn.mockRestore() }
  } }, { agentPreset: 'standard' })
  expect(warnings).toEqual([expect.stringContaining('exposedTool: cua')])
  expect(ctx.tools.get('cua_run_code', (await create('program', 'standard')).agent)).toBeDefined()
})

it('accepts a matching preset registered after the CUA provider', async () => {
  const { ctx, create } = await setup([])
  await ctx.use(provider, {})
  expect(ctx.tools.get('cua')).toBeUndefined()
  await ctx.use({ inject: ['agentPresets'], async* apply(owner: Context) {
    yield await owner.agentPresets.register({ id: 'ptc', plugins: [rawRow] })
  } })
  const handle = await create('late-preset', 'ptc')
  expect(ctx.tools.get('cua', handle.agent)).toBeDefined()
})

it.each([
  { programFormat: 'script', retainsState: true },
  { programFormat: 'script', retainsState: false },
  { programFormat: 'repl', retainsState: false },
  { programFormat: 'function-body', retainsState: true },
  { programFormat: 'function-body', retainsState: false },
] as const)('provides CUA initialization for $programFormat/$retainsState', async (runtime) => {
  const { ctx, create } = await setup()
  ctx.provide('ptcRuntime', runtime)
  await ctx.use(provider, {})
  const owner = await create('cua-runtime-guidance', 'ptc')
  const prompt = (await ctx.systemPrompt.assemble({ scope: owner.agent })).sections.find(section => section.name === 'computer-use:dsh-cua')?.text
  expect(prompt).toBeDefined()
  expect(prompt?.includes('Persistent PTC initialization:')).toBe(runtime.retainsState)
  expect(prompt?.includes('use the host-provided bridge initialization once and retain the returned objects')).toBe(runtime.retainsState)
  expect(prompt?.includes('cua comes from that bridge and is not a preinstalled global')).toBe(runtime.retainsState)
  expect(prompt).toContain('var cua = connectCua(() => tools.cua);')
  expect(prompt?.includes('at the start of every program')).toBe(!runtime.retainsState)
  expect(prompt).not.toContain('Raw tools use { method, params }')
})

function admittedMessages(assembly: import('@deepseek-ai/dsh-system-prompt').PromptAssembly) {
  return assembly.systemUpdates(false).map(update => update.message)
}

it('skips extension reloads while provider unload waits for an injected consumer', async () => {
  const { ctx, create } = await setup()
  const mounted = ctx.use(provider, {})
  await mounted
  const { agent } = await create('cua-consumer-cleanup', 'standard')
  const programs = ctx.cuaPrograms
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  const resume: PromiseWithResolvers<void> = Promise.withResolvers()
  await ctx.use({
    inject: ['cuaPrograms'],
    apply(owner: Context) {
      const unregister = owner.cuaPrograms.registerExtension(extension)
      owner.effect(() => async () => {
        unregister()
        entered.resolve()
        await resume.promise
      })
    },
  })
  await programs.release(agent)
  const disposing = mounted.dispose()
  try {
    await entered.promise
    await programs.release(agent)
  } finally {
    resume.resolve()
    await disposing
  }
  expect(ctx.tools.get('cua_run_code', agent)).toBeUndefined()
  await ctx.use(provider, {})
  await expect.poll(() => ctx.tools.get('cua_run_code', agent)).toBeDefined()
})

it('skips readiness for a runtime superseded before the Agent creation listener resumes', async () => {
  const { ctx } = await setup()
  await ctx.use(provider, {})
  const { agent } = await ctx.agents.create({ sessionId: brandString<SessionId>('cua-before-readiness') })
  const runtime = [...ctx[Context.components].get(NodeRuntime)?.fibers ?? []][0]
  if (runtime === undefined) throw new Error('missing private runtime fixture')
  const previous = ctx.tools.get('cua_run_code', agent)
  expect(previous).toBeDefined()
  const waiting = vi.spyOn(runtime, 'settle')
  onTestFinished(() => { waiting.mockRestore() })
  const creating = ctx.serial(scopeTarget(agent, agent), 'agent/created', { agent, source: 'startup' })
  ctx.cuaPrograms.registerExtension(extension)
  await creating
  expect(waiting).not.toHaveBeenCalled()
  const current = ctx.tools.get('cua_run_code', agent)
  expect(current).toBeDefined()
  expect(current === previous).toBe(false)
})

it.each(['resolves', 'rejects'])('waits for the replacement when superseded runtime readiness %s', async (outcome) => {
  const { ctx, create } = await setup()
  await ctx.use(provider, {})
  const runtime = [...ctx[Context.components].get(NodeRuntime)?.fibers ?? []][0]
  if (runtime === undefined) throw new Error('missing private runtime fixture')
  const unloading: PromiseWithResolvers<void> = Promise.withResolvers()
  runtime.ctx.effect(() => () => { unloading.resolve() })
  const waiting = vi.spyOn(runtime, 'settle').mockImplementationOnce(async () => {
    ctx.cuaPrograms.registerExtension(extension)
    await unloading.promise
    if (outcome === 'rejects') return { state: FiberState.FAILED, reason: new Error('superseded runtime stopped') }
    return { state: FiberState.ACTIVE, value: undefined }
  })
  onTestFinished(() => { waiting.mockRestore() })
  const { agent } = await create('cua-extension-race', 'standard')
  expect(waiting).toHaveBeenCalled()
  expect(ctx.tools.get('cua_run_code', agent)).toBeDefined()
  expect(await cuaPrompts(ctx, agent)).toEqual([programPrompt])
})

it('reports the startup failure of the program tools after the initializer settles', async () => {
  const { ctx, create } = await setup()
  await ctx.use(provider, {})
  const failure = new Error('program tools failed')
  const settle = Fiber.prototype.settle
  const waiting = vi.spyOn(Fiber.prototype, 'settle').mockImplementation(function (this: Fiber) {
    if (this.runtime?.name === 'cua-program-tools') return Promise.resolve({ state: FiberState.FAILED, reason: failure })
    return settle.call(this)
  })
  onTestFinished(() => { waiting.mockRestore() })
  ctx.cuaPrograms.registerExtension(extension)
  await expect(create('cua-program-tools-failure', 'standard')).rejects.toThrow('program tools failed')
})

function failFirstInitializerRemoval(ctx: Context) {
  const failure = new Error('initializer cleanup failed')
  const dispose = vi.fn<() => Promise<void>>().mockRejectedValueOnce(failure)
  const registration = vi.spyOn(NodeRuntime.prototype, 'registerEnvironmentInitializer')
    .mockImplementationOnce(function (this: NodeRuntime, source) {
      registration.mockRestore()
      dispose.mockImplementation(this.registerEnvironmentInitializer(source))
      return dispose
    })
  const report = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
  onTestFinished(() => { registration.mockRestore(); report.mockRestore() })
  return { dispose, failure, report }
}

it.each(['extension change', 'provider unload'])('retries failed initializer removal on %s', async (action) => {
  const { ctx, create } = await setup()
  const { dispose, failure, report } = failFirstInitializerRemoval(ctx)
  const mounted = ctx.use(provider, {})
  await mounted
  const { agent } = await create('cua-retry', 'standard')
  const unregister = ctx.cuaPrograms.registerExtension(extension)
  await vi.waitFor(() => { expect(report).toHaveBeenCalledWith(expect.stringContaining('CUA'), failure) })
  await expect(ctx.cuaPrograms.release(agent)).rejects.toBe(failure)
  await expect(create('cua-failed-reload', 'standard')).rejects.toBe(failure)
  if (action === 'extension change') {
    unregister()
    await ctx.cuaPrograms.release(agent)
    await expect.poll(() => ctx.tools.get('cua_run_code', agent)).toBeDefined()
  } else {
    await mounted.dispose()
    expect(ctx.tools.get('cua_run_code', agent)).toBeUndefined()
  }
  expect(dispose).toHaveBeenCalledTimes(2)
})

it('keeps a failed initializer removal visible across sandbox reload and replaces the runtime once', async () => {
  const { ctx, create } = await setup()
  const { dispose, failure } = failFirstInitializerRemoval(ctx)
  await ctx.use(provider, {})
  const { agent } = await create('cua-sandbox-retry', 'standard')
  const [sandbox] = ctx[Context.components].get(Sandbox)?.fibers ?? []
  if (!sandbox) throw new Error('missing sandbox fixture')
  await sandbox.dispose()
  await expect(ctx.cuaPrograms.release(agent)).rejects.toBe(failure)
  await ctx.use(Sandbox)
  await expect(create('cua-failed-sandbox', 'standard')).rejects.toBe(failure)
  expect(ctx.tools.get('cua_run_code', agent)).toBeUndefined()
  const unregister = ctx.cuaPrograms.registerExtension(extension)
  try {
    await ctx.cuaPrograms.release(agent)
    expect(dispose).toHaveBeenCalledTimes(2)
    expect(ctx[Context.components].get(NodeRuntime)?.fibers.size).toBe(1)
    const fresh = await create('cua-restored-sandbox', 'standard')
    expect(ctx.tools.get('cua_run_code', fresh.agent)).toBeDefined()
  } finally { unregister() }
})
