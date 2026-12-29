import { afterEach, describe, expect, it, vi } from 'vitest'
import { createScope } from '@deepseek-ai/dsh-scope'
import AgentRegistry, { assembleContextFor } from '@deepseek-ai/dsh-agent'
import { entryListProblem } from '../src/index.ts'
import { currentKey, harness, declare, contribution, agentOn, liveRegistries, plugin } from './harness.ts'
import { omitsGeneratedPage } from '../../../settings/settings/tests/live-config.ts'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import AgentPresets from '../src/index.ts'
import { Context } from '@deepseek-ai/cordis'
import { type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { brandString } from '@deepseek-ai/dsh-brand'
import { checkpointRowsOf, createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage } from '@deepseek-ai/dsh-llm'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose() })
async function setup() { const ctx = await harness(); contexts.push(ctx); return ctx }

describe('declarative preset revisions', () => {
  it('eagerly scopes tool and prompt registrations and shares one revision across Agents', async () => {
    const ctx = await setup()
    await declare(ctx, contribution('standard'))
    await declare(ctx, contribution('minimal'))
    expect(ctx.agentPresets.inspectCompositions()).toHaveLength(2)
    const first = await agentOn(ctx, 'first')
    const second = await agentOn(ctx, 'second', 'minimal')
    const third = await agentOn(ctx, 'third')
    expect(ctx.agentPresets.inspectCompositions(ctx)).toEqual([])
    expect(ctx.agentPresets.inspectCompositions(first.ctx).map(row => row.id)).toEqual(['standard'])
    expect(ctx.agentPresets.inspectCompositions(second.ctx).map(row => row.id)).toEqual(['minimal'])
    expect(ctx.tools.getAll(first).map(row => row.name)).toEqual(['standard'])
    expect(ctx.tools.getAll(second).map(row => row.name)).toEqual(['minimal'])
    expect(ctx.tools.getAll(third).map(row => row.name)).toEqual(['standard'])
    expect(ctx.tools.getAll()).toEqual([])
    const prompt = await ctx.systemPrompt.assemble(assembleContextFor(first))
    expect(prompt.sections.map(row => row.name)).toContain('preset:standard')
    expect(prompt.sections.map(row => row.name)).not.toContain('preset:minimal')
    expect(ctx.agentPresets.inspectCompositions()).toHaveLength(2)
  })

  it('retains a replaced revision for existing scopes and their children, then releases it', async () => {
    const ctx = await setup()
    const old = await declare(ctx, contribution('standard'))
    const agent = createScope(ctx, {})
    await ctx.agentPresets.mount(agent.ctx)
    const oldKey = await currentKey(ctx)
    await old.dispose()
    await declare(ctx, { ...contribution('replacement'), id: 'standard' })
    expect(await currentKey(ctx)).not.toBe(oldKey)
    expect(ctx.agentPresets.inspectCompositions()).toHaveLength(2)
    const child = createScope(ctx, {})
    expect(ctx.agentPresets.composeFrom(child.ctx, agent.ctx)).toBe('standard')
    await agent.dispose()
    expect(ctx.agentPresets.inspectCompositions()).toHaveLength(2)
    await child.dispose()
    expect(ctx.agentPresets.inspectCompositions()).toHaveLength(1)
    const fresh = await agentOn(ctx, 'fresh')
    expect(ctx.tools.getAll(fresh).map(row => row.name)).toEqual(['replacement'])
  })

  it('removes definitions without revoking live bindings', async () => {
    const ctx = await setup()
    const definition = await declare(ctx, contribution('standard'))
    const agent = createScope(ctx, {})
    await ctx.agentPresets.mount(agent.ctx)
    await definition.dispose()
    expect(await ctx.agentPresets.list()).toEqual([])
    await expect(ctx.agentPresets.resolve()).rejects.toThrow('Unknown agent preset')
    expect(ctx.agentPresets.composedPreset(agent.ctx)).toBe('standard')
    await agent.dispose()
    expect(ctx.agentPresets.inspectCompositions()).toEqual([])
  })

  it('reads display metadata for only the preset a Session records', async () => {
    const ctx = await setup()
    const standard = await declare(ctx, contribution('standard'))
    await declare(ctx, { ...contribution('ptc'), name: 'My workflow', description: 'My description' })
    const plain = await agentOn(ctx, 'plain')
    expect(ctx.agentPresets.remoteLabel(plain)).toBeNull()
    await ctx.agentPresets.select(plain, 'standard')
    expect(ctx.agentPresets.remoteLabel(plain)).toEqual({ id: 'standard' })

    const named = await agentOn(ctx, 'named', 'ptc')
    await ctx.agentPresets.select(named, 'ptc')
    expect(ctx.agentPresets.remoteLabel(named)).toEqual({
      id: 'ptc', name: 'My workflow', description: 'My description',
    })

    await standard.dispose()
    expect(ctx.agentPresets.remoteLabel(plain)).toBeNull()
  })

  it('reports a failed definition while allowing healthy definitions and the host to start', async () => {
    const ctx = await setup()
    await declare(ctx, { id: 'broken', plugins: [{ name: 'missing-preset-plugin-for-test' }] })
    await declare(ctx, contribution('standard'))
    expect(await ctx.agentPresets.resolve('broken')).toMatchObject({ id: 'broken', broken: expect.any(String) as string })
    const scope = createScope(ctx, {})
    await expect(ctx.agentPresets.mount(scope.ctx, 'broken')).rejects.toThrow()
    expect(await ctx.agentPresets.mount(scope.ctx)).toEqual({ id: 'standard' })
    const roster = await ctx.agentPresets.remoteExportList()
    expect(roster.presets.find(row => row.id === 'standard')?.isDefault).toBe(true)
  })

  it('rejects duplicate IDs without disposing the first definition', async () => {
    const ctx = await setup()
    await declare(ctx, contribution('standard'))
    await expect(declare(ctx, contribution('standard'))).rejects.toThrow('Duplicate agent preset')
    expect(await ctx.agentPresets.resolve()).toEqual({ id: 'standard' })
  })

  it('rebinds a blank scope and preserves a child inheriting its former revision', async () => {
    const ctx = await setup()
    await declare(ctx, contribution('standard'))
    await declare(ctx, contribution('minimal'))
    const scope = createScope(ctx, {})
    await ctx.agentPresets.mount(scope.ctx)
    await ctx.agentPresets.mount(scope.ctx)
    const child = createScope(ctx, {})
    ctx.agentPresets.composeFrom(child.ctx, scope.ctx)
    await ctx.agentPresets.recompose(scope.ctx, 'minimal')
    expect(ctx.agentPresets.composedPreset(scope.ctx)).toBe('minimal')
    expect(ctx.agentPresets.composedPreset(child.ctx)).toBe('standard')
    expect(ctx.agentPresets.composeFrom(createScope(ctx, {}).ctx, ctx)).toBeUndefined()
  })

  it('logs selection and rejects preset changes after the first turn', async () => {
    const ctx = await setup()
    await declare(ctx, contribution('standard'))
    await declare(ctx, contribution('minimal'))
    const agent = await agentOn(ctx, 'selection')
    expect(await ctx.agentPresets.select(agent, 'minimal')).toBe('minimal')
    expect(checkpointRowsOf(ctx, agent.session).agentPreset?.val).toBe('minimal')
    agent.session.append('turn/start', { turn: 1 })
    await expect(ctx.agentPresets.select(agent, 'standard')).rejects.toThrow('already started')
  })

  it('inventories active and disabled child entries and declared display metadata', async () => {
    const ctx = await setup()
    await declare(ctx, { ...contribution('standard'), name: 'Standard', description: 'General', order: 2 })
    await declare(ctx, { id: 'empty', order: 1, plugins: [{ name: 'missing', disabled: true }] })
    expect((await ctx.agentPresets.list()).map(row => row.id)).toEqual(['empty', 'standard'])
    expect(await ctx.agentPresets.compositionInventory()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'standard', name: 'Standard', isDefault: true, rows: expect.any(Array) as unknown[] }),
      expect.objectContaining({ id: 'empty', rows: [expect.objectContaining({ moduleName: 'missing', enabled: false })] }),
    ]))
  })

  it('renders a declaration as entry-list YAML for reading, conditions included', async () => {
    const ctx = await setup()
    await declare(ctx, {
      ...contribution('standard'), name: 'Standard', description: 'General',
      plugins: [
        { id: 'contribute', name: plugin('contribute'), config: { tool: 'standard' } },
        { id: 'windows-only', name: 'missing', disabled: { __jsExpr: "process.platform !== 'win32'" } },
      ],
    })
    const document = await ctx.agentPresets.readDocument('standard')
    expect(document).toMatchObject({ agentPreset: 'standard', name: 'Standard', description: 'General' })
    expect(document.content.startsWith('- id: contribute\n  name: ')).toBe(true)
    expect(document.content).toContain("\n  config:\n    tool: standard\n- id: windows-only\n  name: missing\n  disabled: !!js process.platform !== 'win32'\n")
    expect(document.content).not.toContain('__jsExpr')
    await declare(ctx, contribution('minimal'))
    expect(await ctx.agentPresets.readDocument('minimal')).toEqual({
      agentPreset: 'minimal', content: expect.any(String) as string,
    })
    await expect(ctx.agentPresets.readDocument('absent')).rejects.toThrow('Unknown agent preset: absent')
  })
})

it('retains a retired revision for an in-flight cold read', async () => {
  const ctx = await setup()
  const definition = await declare(ctx, contribution('standard'))
  const lease = await ctx.agentPresets.acquireScope()
  await definition.dispose()
  expect(ctx.agentPresets.inspectCompositions()).toHaveLength(1)
  await lease[Symbol.asyncDispose]()
  await lease[Symbol.asyncDispose]()
  expect(ctx.agentPresets.inspectCompositions()).toEqual([])
})

it.each([['throws', 'refused'], ['global-service', 'require isolate realms']])('contains a %s plugin activation failure', async (name, reason) => {
  const ctx = await setup()
  const { plugin } = await import('./harness.ts')
  await declare(ctx, { id: 'invalid', plugins: [{ name: plugin(name), config: { message: 'refused', service: 'fixtureService' } }] })
  expect((await ctx.agentPresets.resolve('invalid')).broken).toContain(reason)
  expect(ctx.get('fixtureService')).toBeUndefined()
  expect(ctx.agentPresets.inspectCompositions()).toEqual([])
})

it('keeps a row waiting for an absent service mounted, reports it, and refuses bindings', async () => {
  const ctx = await setup()
  const { plugin } = await import('./harness.ts')
  await declare(ctx, { id: 'invalid', plugins: [{ name: plugin('needs-missing') }] })
  expect((await ctx.agentPresets.resolve('invalid')).broken).toContain('waiting for serviceThatDoesNotExist')
  expect(ctx.agentPresets.inspectCompositions()).toHaveLength(1)
  await expect(ctx.agentPresets.mount(createScope(ctx, {}).ctx, 'invalid')).rejects.toThrow('waiting for serviceThatDoesNotExist')
  expect((await ctx.agentPresets.list())[0]!.broken).toContain('waiting for serviceThatDoesNotExist')
})

it('waits for a Host provider still activating instead of recording the preset as broken', async () => {
  const ctx = await setup()
  const { plugin } = await import('./harness.ts')
  let release!: () => void
  const paused = new Promise<void>((resolve) => { release = resolve })
  let entered!: () => void
  const started = new Promise<void>((resolve) => { entered = resolve })
  ctx.loader.builtins.slowProvider = { async apply(host: Context) {
    entered()
    await paused
    host.provide('serviceThatDoesNotExist', { label: 'late host' })
  } }
  const hostUpdate = ctx.loader.root.update([{ id: 'slow', name: 'cordis:slowProvider' }])
  await started
  await declare(ctx, { id: 'late', plugins: [{ name: plugin('needs-missing') }] })
  expect(ctx.agentPresets.inspectCompositions()).toHaveLength(1)
  const acquiring = ctx.agentPresets.acquireScope('late')
  const outcome = await Promise.race([
    acquiring.then(() => 'settled', () => 'settled'),
    new Promise<string>((resolve) => { setImmediate(() => { resolve('waiting') }) }),
  ])
  expect(outcome).toBe('waiting')
  release()
  await hostUpdate
  const lease = await acquiring
  expect(await ctx.agentPresets.resolve('late')).toEqual({ id: 'late' })
  expect((await ctx.agentPresets.compositionInventory())[0]).toMatchObject({ id: 'late',
    rows: [expect.objectContaining({ moduleName: plugin('needs-missing'), enabled: true })] })
  await lease[Symbol.asyncDispose]()
})

it('allows an isolated service and resolves it through the Agent composition', async () => {
  const ctx = await setup()
  const { plugin } = await import('./harness.ts')
  await declare(ctx, { id: 'standard', plugins: [{ name: 'cordis:group', group: true,
    isolate: { fixtureService: true }, config: [{ name: plugin('global-service'), config: { service: 'fixtureService', label: 'scoped' } }] }] })
  const scope = createScope(ctx, {})
  await ctx.agentPresets.mount(scope.ctx)
  expect(ctx.agentPresets.serviceFor({ ctx: scope.ctx }, 'fixtureService' as string & keyof Context)).toEqual({ label: 'scoped' })
  expect(ctx.agentPresets.serviceFor({ ctx }, 'fixtureService' as string & keyof Context)).toBeUndefined()
  expect(ctx.agentPresets.serviceFor({ ctx: scope.ctx }, 'loader')).toBeUndefined()
})

it('resolves the saved default over the deployment default, and drops a removed override', async () => {
  const ctx = await harness({ live: true })
  contexts.push(ctx)
  const live = liveRegistries.get(ctx)!
  await live.update({ selectedDefault: 'minimal' })
  expect(ctx.agentPresets.defaultId).toBe('minimal')
  await live.replace({ default: 'standard' })
  expect(ctx.agentPresets.defaultId).toBe('standard')
})

it('ignores a retired modeSelectionEnabled field in the user patch', async () => {
  const ctx = await harness({ live: true })
  contexts.push(ctx)
  const live = liveRegistries.get(ctx)!
  await declare(ctx, contribution('minimal'))
  // A patch written before Developer tools became the only gate still carries
  // this key; the Loader's declared fields simply do not include it.
  await live.update({ selectedDefault: 'minimal', modeSelectionEnabled: false })
  expect(ctx.agentPresets.defaultId).toBe('minimal')
  expect((await ctx.agentPresets.remoteExportList()).presets.find(row => row.id === 'minimal')?.isDefault).toBe(true)
  // Neither read nor rewritten: the raw entry keeps the key it was loaded with.
  expect(live.entry.options.config).toMatchObject({ selectedDefault: 'minimal', modeSelectionEnabled: false })
})

it('mounts without a default and fails only a caller that names no preset', async () => {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.use(Loader)
  await ctx.use(PersistedSessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SessionStore)
  await ctx.use(AgentRegistry)
  await ctx.use(AgentPresets, {})

  expect(ctx.agentPresets.defaultId).toBeUndefined()
  expect(await ctx.agentPresets.list()).toEqual([])
  const session = await createLiveSession(ctx, { id: brandString<SessionId>('no-default'), meta: { agentPreset: 'recorded' } })
  expect(ctx.agentPresets.presetForSession(session)).toBe('recorded')
  for (const request of [() => ctx.agentPresets.resolve(), () => ctx.agentPresets.acquireScope()]) {
    await expect(request()).rejects.toMatchObject({ code: 'agent-preset/no-default', details: { available: [] } })
  }
  await expect(ctx.agentPresets.resolve('named')).rejects.toMatchObject({ code: 'agent-preset/not-found' })
})

it('keeps its own instance off the generated Settings pages', () => omitsGeneratedPage(async (ctx) => {
  await ctx.use(Loader)
  await ctx.use(PersistedSessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(AgentRegistry)
  return ctx.use(AgentPresets, { default: 'standard' })
}))

it('refuses an unscoped binding and a second child join without leaking references', async () => {
  const ctx = await setup()
  const definition = await declare(ctx, contribution('standard'))
  await expect(ctx.agentPresets.mount(ctx)).rejects.toThrow('scoped context')
  await expect(ctx.agentPresets.register({ id: ' ', plugins: [] })).rejects.toThrow('empty')
  const parent = createScope(ctx, {})
  await ctx.agentPresets.mount(parent.ctx)
  expect(() => ctx.agentPresets.composeFrom(ctx, parent.ctx)).toThrow('requires a scope')
  const child = createScope(ctx, {})
  ctx.agentPresets.composeFrom(child.ctx, parent.ctx)
  expect(() => ctx.agentPresets.composeFrom(child.ctx, parent.ctx)).toThrow('already joined')
  await definition.dispose()
  await child.dispose()
  await parent.dispose()
  expect(ctx.agentPresets.inspectCompositions()).toHaveLength(0)
  await expect(ctx.agentPresets.acquireScope()).rejects.toThrow('Unknown')
})

it('serializes competing blank-session selections and recovers after a failed selection', async () => {
  const ctx = await setup()
  await declare(ctx, contribution('standard'))
  await declare(ctx, contribution('minimal'))
  const agent = await agentOn(ctx, 'competing')
  const results = await Promise.allSettled([
    ctx.agentPresets.select(agent, 'absent'), ctx.agentPresets.select(agent, 'minimal'), ctx.agentPresets.select(agent, 'standard'),
  ])
  expect(results.map(row => row.status)).toEqual(['rejected', 'fulfilled', 'fulfilled'])
  expect(checkpointRowsOf(ctx, agent.session).agentPreset?.val).toBe('standard')
})

it('retains a newly acquired generation when a previous activation is replaced', async () => {
  const ctx = await setup()
  let release!: () => void
  const paused = new Promise<void>((resolve) => { release = resolve })
  let entered!: () => void
  const started = new Promise<void>((resolve) => { entered = resolve })
  ctx.loader.builtins.delayed = { async apply() { entered(); await paused } }
  const pending = ctx.agentPresets.register({ id: 'standard', plugins: [{ name: 'cordis:delayed' }] })
  await started
  const leasePromise = ctx.agentPresets.acquireScope()
  release()
  const dispose = await pending
  const lease = await leasePromise
  await dispose()
  expect(ctx.agentPresets.inspectCompositions()).toHaveLength(1)
  await lease[Symbol.asyncDispose]()
  expect(ctx.agentPresets.inspectCompositions()).toHaveLength(0)
})

it('keeps a blank Session that already runs the current revision of the selected preset without logging', async () => {
  const ctx = await setup()
  await declare(ctx, contribution('standard'))
  await declare(ctx, contribution('minimal'))
  const agent = await agentOn(ctx, 'repeated')
  expect(await ctx.agentPresets.select(agent, 'minimal')).toBe('minimal')
  let notified = 0
  ctx.on('tools/change', () => { notified++ })

  expect(await ctx.agentPresets.select(agent, 'minimal')).toBe('minimal')

  expect(agent.session.snapshotEvents().filter(event => event.type === 'agent-preset/selected')).toHaveLength(1)
  expect(notified).toBe(0)
})

it('logs the default preset a blank Session runs once it is selected without a recorded preset', async () => {
  const ctx = await setup()
  await declare(ctx, contribution('standard'))
  const agent = await agentOn(ctx, 'unrecorded')
  expect(ctx.agentPresets.presetForSession(agent.session)).toBeNull()

  expect(await ctx.agentPresets.select(agent, 'standard')).toBe('standard')

  expect(ctx.agentPresets.presetForSession(agent.session)).toBe('standard')
})

it('keeps a Session that records no preset selectable after its turns, until a turn starts under the selected one', async () => {
  const ctx = await setup()
  await declare(ctx, contribution('standard'))
  await declare(ctx, contribution('minimal'))
  const agent = await agentOn(ctx, 'imported')
  // History written without a roster, as an importer stores it.
  agent.session.append('turn/start', { turn: 1 })
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(ctx.sessionProjections.getProjections(agent.session).values.agentPresetSelectable).toBe(true)

  expect(await ctx.agentPresets.select(agent, 'minimal')).toBe('minimal')
  expect(await ctx.agentPresets.select(agent, 'standard')).toBe('standard')
  expect(ctx.agentPresets.presetForSession(agent.session)).toBe('standard')
  expect(ctx.sessionProjections.getProjections(agent.session).values.agentPresetSelectable).toBe(true)

  agent.session.append('turn/start', { turn: 2 })
  agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  expect(ctx.sessionProjections.getProjections(agent.session).values.agentPresetSelectable).toBe(false)
  await expect(ctx.agentPresets.select(agent, 'minimal')).rejects.toMatchObject({ code: 'agent-preset/locked' })
  expect(ctx.agentPresets.composedPreset(agent.ctx)).toBe('standard')
})

it('refuses a selection while a turn is running in a Session that records no preset', async () => {
  const ctx = await setup()
  await declare(ctx, contribution('standard'))
  await declare(ctx, contribution('minimal'))
  const agent = await agentOn(ctx, 'running')
  agent.session.append('turn/start', { turn: 1 })

  await expect(ctx.agentPresets.select(agent, 'minimal')).rejects.toMatchObject({ code: 'agent-preset/locked' })
})

it('records the composed preset before the first turn of a Session that records none', async () => {
  const ctx = await setup()
  await declare(ctx, contribution('standard'))
  const agent = await agentOn(ctx, 'first-turn')
  expect(ctx.agentPresets.presetForSession(agent.session)).toBeNull()
  expect(await ctx.agentPresets.remoteComposedPreset(agent)).toBe('standard')

  // No provider is configured, so each turn ends in an error after its `turn/start`.
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'continue' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'again' }], source: { kind: 'user' } }))
  await agent.whenIdle()

  const recorded = agent.session.snapshotEvents().filter(event => event.type === 'agent-preset/selected' || event.type === 'turn/start')
  expect(recorded.map(event => event.type)).toEqual(['agent-preset/selected', 'turn/start', 'turn/start'])
  expect(recorded[0]).toMatchObject({ data: { agentPreset: 'standard' } })
  expect(ctx.sessionProjections.getProjections(agent.session).values.agentPresetSelectable).toBe(false)
})

it('records nothing for an Agent that no preset composes', async () => {
  const ctx = await setup()
  const agent = (await ctx.agents.create({ sessionId: brandString<SessionId>('unbound') })).agent
  expect(await ctx.agentPresets.remoteComposedPreset(agent)).toBeNull()

  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'continue' }], source: { kind: 'user' } }))
  await agent.whenIdle()

  expect(agent.session.snapshotEvents().some(event => event.type === 'agent-preset/selected')).toBe(false)
  expect(ctx.sessionProjections.getProjections(agent.session).values.agentPresetSelectable).toBe(true)
})

it('recomposes and logs a repeated selection once the preset definition was replaced', async () => {
  const ctx = await setup()
  await declare(ctx, contribution('standard'))
  const replaced = await declare(ctx, contribution('minimal'))
  const agent = await agentOn(ctx, 'redefined')
  await ctx.agentPresets.select(agent, 'minimal')
  await replaced.dispose()
  await declare(ctx, contribution('minimal'))
  let notified = 0
  ctx.on('tools/change', () => { notified++ })

  expect(await ctx.agentPresets.select(agent, 'minimal')).toBe('minimal')

  expect(agent.session.snapshotEvents().filter(event => event.type === 'agent-preset/selected')).toHaveLength(2)
  expect(notified).toBeGreaterThan(0)
})

it('does not lose the durable selection when a tools observer rejects notification', async () => {
  const ctx = await setup()
  await declare(ctx, contribution('standard'))
  await declare(ctx, contribution('minimal'))
  const agent = await agentOn(ctx, 'observer')
  ctx.on('tools/change', () => { throw new Error('observer refused') })
  expect(await ctx.agentPresets.select(agent, 'minimal')).toBe('minimal')
  expect(checkpointRowsOf(ctx, agent.session).agentPreset?.val).toBe('minimal')
})

it('inventories failed conditional entries without executing their expressions again', async () => {
  const ctx = await setup()
  await declare(ctx, { id: 'broken', name: 'Broken', plugins: [
    { name: 'missing', disabled: { __jsExpr: 'false' } },
  ] })
  const inventory = await ctx.agentPresets.compositionInventory()
  expect(inventory[0]).toMatchObject({ id: 'broken', broken: expect.any(String) as string,
    rows: [{ moduleName: 'missing', enabled: 'conditional', condition: 'false' }] })
})

it('does not bind a definition removed while acquisition yields, and disposal is idempotent', async () => {
  const ctx = await setup()
  const dispose = await ctx.agentPresets.register(contribution('standard'))
  const acquiring = ctx.agentPresets.acquireScope()
  const rejection = expect(acquiring).rejects.toThrow('Unknown agent preset')
  await dispose()
  await rejection
  await declare(ctx, contribution('standard'))
  await dispose()
  expect(await ctx.agentPresets.resolve()).toEqual({ id: 'standard' })
})

it('refuses to inherit a revision owned by a different registry', async () => {
  const ctx = await setup()
  const other = await setup()
  await declare(other, contribution('standard'))
  const parent = createScope(other, {})
  await other.agentPresets.mount(parent.ctx)
  expect(() => ctx.agentPresets.composeFrom(createScope(ctx, {}).ctx, parent.ctx)).toThrow('revision is unavailable')
})

it('validates malformed child YAML at the declaring plugin and retains diagnostics', async () => {
  const ctx = await setup()
  const { default: Preset } = await import('@deepseek-ai/dsh-agent-preset')
  ctx.loader.builtins.preset = Preset
  await ctx.loader.root.update([{ id: 'invalid', name: 'cordis:preset', config: { id: 'invalid', plugins: [1] } }])
  expect((await ctx.agentPresets.resolve('invalid')).broken).toContain('not a plugin row')
  expect((await ctx.agentPresets.compositionInventory())[0]!.rows).toEqual([])
})

it.each([
  ['nope', 'the composition must be a top-level list of plugin rows'],
  [[[]], 'row 1 is not a plugin row (expected a map with a "name")'],
  [[{ name: '' }], 'row 1 names no plugin (a "name" string is required)'],
  [[{ name: 'group', group: true, config: 'x' }], 'group row 1 must hold a list of plugin rows'],
  [[{ name: 'group', group: true, config: [{}] }], 'row 1 row 1 names no plugin (a "name" string is required)'],
  [[{ name: 'group', group: true, config: [{ name: 'child' }] }], undefined],
])('names the first invalid row of %j', (rows, problem) => {
  expect(entryListProblem(rows)).toBe(problem)
})

it('reports every process-global service published by a preset', async () => {
  const ctx = await setup()
  ctx.loader.builtins.leaks = { apply(child: Context) {
    child.provide('presetZulu', {})
    child.provide('presetAlpha', {})
  } }
  await declare(ctx, { id: 'leaks', plugins: [{ name: 'cordis:leaks' }] })
  expect((await ctx.agentPresets.resolve('leaks')).broken).toContain('presetAlpha, presetZulu')
})

it('offers a configured Chat default and keeps explicit Chat selection available while hidden', async () => {
  const ctx = await harness({ live: true })
  contexts.push(ctx)
  const live = liveRegistries.get(ctx)!
  await declare(ctx, { ...contribution('chat'), availability: 'chat' })
  await declare(ctx, { ...contribution('standard'), availability: 'legacy' })
  await declare(ctx, contribution('ptc'))
  const hidden = await ctx.agentPresets.remoteExportList()
  expect(hidden.chatEnabled).toBe(false)
  expect(hidden.presets.map(row => row.id)).toEqual(['ptc'])
  expect(hidden.unavailable?.chat?.id).toBe('chat')
  expect(await ctx.agentPresets.resolve('chat')).toEqual({ id: 'chat' })
  ctx.agentPresets.enableChat()
  expect((await ctx.agentPresets.remoteExportList()).chatEnabled).toBe(false)
  for (const config of [{ default: 'chat' }, { default: 'ptc', selectedDefault: 'chat' }]) {
    await live.replace(config)
    expect(ctx.agentPresets.defaultId).toBe('chat')
    expect((await ctx.agentPresets.remoteExportList()).chatEnabled).toBe(true)
  }
})

it('reserves Chat activation for the built-in Chat preset', async () => {
  const ctx = await setup()
  await expect(ctx.agentPresets.register({ ...contribution('standard'), availability: 'chat' }))
    .rejects.toThrow('availability: chat')
  await expect(ctx.agentPresets.register({ ...contribution('chat'), name: 'Custom', availability: 'chat' }))
    .rejects.toThrow('availability: chat')
  await declare(ctx, contribution('messages'))
  expect((await ctx.agentPresets.remoteExportList()).chatEnabled).toBeUndefined()
})

it('remembers Chat once per profile and retries a failed write on the next committed use', async () => {
  const ctx = await harness({ live: true })
  contexts.push(ctx)
  const live = liveRegistries.get(ctx)!
  const update = vi.fn(async (_entry: string, patch: Record<string, unknown>) => { await live.update(patch) })
  const error = new Error('profile is read-only')
  update.mockRejectedValueOnce(error)
  ctx.provide('settings', { configure: () => () => {}, update } as never)
  await declare(ctx, contribution('standard'))
  const registry = ctx.agentPresets
  registry.enableChat()
  await declare(ctx, { ...contribution('chat'), availability: 'chat' })
  expect((await registry.remoteExportList()).chatEnabled).toBe(false)
  const blank = await agentOn(ctx, 'not-yet-selected')
  await registry.resolve('chat')
  blank.session.append('agent-preset/selected', { agentPreset: 'standard' })
  expect(update).not.toHaveBeenCalled()
  const chat = await ctx.agents.create({ meta: { agentPreset: 'chat' } })
  expect(registry.presetForSession(chat.agent.session)).toBe('chat')
  expect(update).toHaveBeenCalledExactlyOnceWith(live.entry.options.id, { chatEnabled: true })
  expect(live.fiber.ctx.logger.buffer.some(line => line.type === 'warn' && line.args.includes(error))).toBe(true)
  expect((await registry.remoteExportList()).chatEnabled).toBe(false)
  expect(await registry.select(blank, 'chat')).toBe('chat')
  expect(update).toHaveBeenCalledTimes(2)
  registry.enableChat()
  await vi.waitFor(() => { expect(registry.config.chatEnabled.get()).toBe(true) })
  await ctx.agents.create({ meta: { agentPreset: 'chat' } })
  registry.enableChat()
  expect(update).toHaveBeenCalledTimes(2)
  expect((await registry.remoteExportList()).presets.map(row => row.id)).toContain('chat')
  expect(registry.defaultId).toBe('standard')
})

it('offers Agent Mode and Chat mode while retaining the old compositions for recovery', async () => {
  const ctx = await harness({ live: true })
  contexts.push(ctx)
  const live = liveRegistries.get(ctx)!
  await declare(ctx, { ...contribution('chat'), order: 2 })
  await declare(ctx, { ...contribution('ptc'), order: 1 })
  await declare(ctx, { ...contribution('standard'), order: 3, availability: 'legacy' })
  await declare(ctx, { ...contribution('minimal'), availability: 'hidden' })
  await declare(ctx, { ...contribution('private'), name: 'Private', order: 0 })
  const registry = ctx.agentPresets
  expect(await registry.remoteExportList()).toMatchObject({
    legacyEnabled: false,
    legacyIds: ['standard', 'cordis'],
    unavailable: { standard: { id: 'standard' }, cordis: { id: 'standard' }, minimal: { id: 'minimal' } },
    presets: [{ id: 'ptc', isDefault: true }, { id: 'chat', isDefault: false }, { id: 'private', isDefault: false }],
  })
  const agent = await agentOn(ctx, 'empty')
  for (const selectedDefault of ['standard', 'minimal', 'cordis']) {
    await live.update({ selectedDefault })
    expect(registry.defaultId).toBe('ptc')
    const id = selectedDefault === 'cordis' ? 'standard' : selectedDefault
    expect(await registry.select(agent, selectedDefault)).toBe(id)
    expect((await registry.readDocument(selectedDefault)).agentPreset).toBe(id)
    expect(await registry.resolve(selectedDefault)).toEqual({ id })
    expect(registry.composedPreset((await agentOn(ctx, selectedDefault, selectedDefault)).ctx)).toBe(id)
  }
  for (const selectedDefault of ['chat', 'private', 'ptc']) {
    await live.update({ selectedDefault })
    expect(registry.defaultId).toBe(selectedDefault)
  }
  await live.update({ legacyEnabled: true, selectedDefault: 'standard' })
  expect(await registry.remoteExportList()).toMatchObject({
    legacyEnabled: true, presets: [{ id: 'ptc' }, { id: 'chat' }, { id: 'standard', isDefault: true }, { id: 'private' }],
  })
  expect(await registry.select(agent, 'standard')).toBe('standard')
  await live.update({ legacyEnabled: false })
  expect(registry.defaultId).toBe('ptc')
  expect(registry.composedPreset(agent.ctx)).toBe('standard')
  expect(registry.remoteLabel(agent)).toEqual({ id: 'standard' })
  expect(await registry.select(agent, 'minimal')).toBe('minimal')
  expect(registry.presetForSession(agent.session)).toBe('minimal')
  agent.session.append('turn/start', { turn: 1 })
  await expect(registry.select(agent, 'standard')).rejects.toMatchObject({ code: 'agent-preset/locked' })
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
})

it('uses the profile default for hidden saved choices and does not assume Agent Mode is installed', async () => {
  const ctx = await harness({ live: true })
  contexts.push(ctx)
  const live = liveRegistries.get(ctx)!
  await declare(ctx, contribution('chat'))
  await declare(ctx, { ...contribution('standard'), availability: 'legacy' })
  await declare(ctx, { ...contribution('minimal'), availability: 'hidden' })
  await expect(ctx.agentPresets.resolve()).rejects.toMatchObject({ code: 'agent-preset/no-default' })
  await live.update({ default: 'chat', selectedDefault: 'minimal' })
  expect(ctx.agentPresets.defaultId).toBe('chat')
  await declare(ctx, { ...contribution('ptc'), availability: 'hidden' })
  await live.replace({ selectedDefault: 'minimal' })
  expect(ctx.agentPresets.defaultId).toBeUndefined()
  await live.replace({ default: 'cordis' })
  expect(ctx.agentPresets.defaultId).toBeUndefined()
})

it('resolves an aliased profile default after a hidden choice and honors a custom declaration', async () => {
  const ctx = await harness({ live: true })
  contexts.push(ctx)
  const live = liveRegistries.get(ctx)!
  await declare(ctx, contribution('ptc'))
  await declare(ctx, { ...contribution('standard'), availability: 'legacy' })
  await declare(ctx, { ...contribution('minimal'), availability: 'hidden' })
  await live.update({ default: 'cordis', selectedDefault: 'minimal', legacyEnabled: true })
  expect(await ctx.agentPresets.resolve()).toEqual({ id: 'standard' })
  await live.update({ legacyEnabled: false })
  expect(await ctx.agentPresets.resolve()).toEqual({ id: 'ptc' })
  await declare(ctx, contribution('cordis'))
  expect(await ctx.agentPresets.resolve()).toEqual({ id: 'cordis' })
})

it('keeps an unknown saved id visible as a configuration error even with an available default', async () => {
  const ctx = await harness({ live: true })
  contexts.push(ctx)
  await declare(ctx, contribution('ptc'))
  const live = liveRegistries.get(ctx)!
  await live.update({ default: 'ptc', selectedDefault: 'missing' })
  await expect(ctx.agentPresets.resolve()).rejects.toMatchObject({
    code: 'agent-preset/not-found', details: { agentPreset: 'missing' },
  })
  await live.replace({})
  await expect(ctx.agentPresets.resolve()).rejects.toMatchObject({ code: 'agent-preset/no-default' })
})

it('resolves Creator from either recorded location without replacing a custom declaration', async () => {
  const ctx = await setup()
  await declare(ctx, contribution('standard'))
  const registry = ctx.agentPresets
  const agent = await agentOn(ctx, 'from-selection', 'cordis')
  agent.session.append('agent-preset/selected', { agentPreset: 'cordis' })
  const session = await createLiveSession(ctx, { id: brandString<SessionId>('from-header'), meta: { agentPreset: 'cordis' } })
  expect(registry.presetForSession(session)).toBe('standard')
  expect(registry.remoteLabel(agent)).toEqual({ id: 'standard' })
  expect(await registry.select(agent, 'standard')).toBe('standard')
  expect(await registry.select(agent, 'cordis')).toBe('standard')
  expect(session.header.agentPreset).toBe('cordis')
  expect(agent.session.readonlyView().getState('agentPreset')?.value).toBe('cordis')
  await declare(ctx, { ...contribution('cordis'), name: 'Custom' })
  expect(registry.presetForSession(session)).toBe('cordis')
  expect(await registry.resolve('cordis')).toEqual({ id: 'cordis' })
})

it('keeps the metadata of a hidden Creator override separate from custom Legacy choices', async () => {
  const ctx = await setup()
  const registry = ctx.agentPresets
  await declare(ctx, contribution('standard'))
  await declare(ctx, { ...contribution('cordis'), name: 'Private mode', availability: 'hidden' })
  await declare(ctx, { ...contribution('classic'), name: 'Classic', availability: 'legacy' })
  const roster = await registry.remoteExportList()
  expect(roster.legacyIds).toEqual(['classic'])
  expect(roster.unavailable).toEqual({ classic: { id: 'classic', name: 'Classic' }, cordis: { id: 'cordis', name: 'Private mode' } })
  expect(roster.presets).toEqual([{ id: 'standard', isDefault: true }])
})

it('recovers a retired default in a deployment with only Agent Mode but cannot restore Legacy sessions there', async () => {
  const ctx = await harness({ live: true })
  contexts.push(ctx)
  await declare(ctx, contribution('ptc'))
  await liveRegistries.get(ctx)!.update({ default: 'cordis' })
  expect(ctx.agentPresets.defaultId).toBe('ptc')
  await expect(ctx.agentPresets.resolve('cordis')).rejects.toMatchObject({ code: 'agent-preset/not-found' })
})
