/** Root registry plugins follow the Loader-owned preset revision lifetime. */
import { executeModelToolFixture, stepToolNames } from '@deepseek-ai/dsh-tool-testkit'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import Include from '@deepseek-ai/cordis-plugin-include'
import AgentPreset from '@deepseek-ai/dsh-agent-preset'
import FsLocal from '@deepseek-ai/dsh-fs-local'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { PtcRuntime, type PtcRunRequest, type PtcRunResult } from '@deepseek-ai/dsh-ptc-runtime'
import * as PtcPlugin from '@deepseek-ai/dsh-tool-registry-ptc'
import * as NativePlugin from '@deepseek-ai/dsh-tool-registry-native'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { expect, it, onTestFinished } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { agentOn, declare, harness } from './harness.ts'

/** Native root with one entry of its own, `root_label`, which answers with the root's label. */
function labeledRoot(label: string): NativePlugin.NativeToolRegistry {
  const root = new NativePlugin.NativeToolRegistry()
  root.register(defineTool({
    name: 'root_label', description: 'Name the root that runs this call.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async () => label,
  }))
  return root
}

/** Boot with a shared `echo` tool, a rootless `standard` preset, and a `cordis:root` row that installs a labeled preset root. */
async function labeledRoots() {
  const ctx = await harness()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.tools.register(defineTool({
    name: 'echo', description: 'Shared capability.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async () => 'shared',
  }))
  const state = { ctx, mounted: 0, disposed: 0, owners: [] as Context[], unloads: [] as (() => void)[] }
  ctx.loader.builtins.root = {
    inject: ['tools', 'systemPrompt'],
    apply(owner: Context) {
      const label = `root-${++state.mounted}`
      const root = labeledRoot(label)
      owner.systemPrompt.section({ name: 'tools:root', order: 800, text: label, interpolate: false })
      state.unloads.push(owner.tools.setRoot(root))
      state.owners.push(owner)
      owner.effect(() => () => { state.disposed++ })
    },
  }
  await declare(ctx, { id: 'standard', plugins: [] })
  return state
}

const labeledPreset = { id: 'custom', plugins: [{ id: 'root', name: 'cordis:root' }] }

/** Run one call through the root the Agent's scope selects. */
async function call(ctx: Context, agent: Agent, name: string) {
  const batch = await ctx.tools.execute({
    agent, calls: [{ type: 'tool-call', id: brandString<ToolCallId>('revision'), name, arguments: '{}' }],
    signal: new AbortController().signal,
  })
  return batch.results[0]?.result
}

/** Run one `echo` call through the root the Agent's scope selects. */
async function echo(ctx: Context, agent: Agent) {
  return call(ctx, agent, 'echo')
}

/** Name the labeled root that runs an Agent's calls, or undefined when its root has none. */
async function rootLabel(ctx: Context, agent: Agent): Promise<unknown> {
  const result = await call(ctx, agent, 'root_label')
  return result?.isError === false ? result.value : undefined
}

it('loads scoped root registries and retains them with the preset revision', async () => {
  const state = await labeledRoots()
  const ctx = state.ctx
  const firstRow = await declare(ctx, labeledPreset)
  const first = await agentOn(ctx, 'first-root', 'custom')
  const sameRevision = await agentOn(ctx, 'same-root', 'custom')
  const plain = await agentOn(ctx, 'plain-root', 'standard')
  expect(state.mounted).toBe(1)
  expect(first.ctx.tools.get('echo', first)).toBe(plain.ctx.tools.get('echo', plain))
  expect((await ctx.systemPrompt.assemble({ scope: first })).sections)
    .toContainEqual(expect.objectContaining({ name: 'tools:root', text: 'root-1' }))
  const result = await executeModelToolFixture(ctx, {
    agent: first, callId: brandString<ToolCallId>('loader-root'), name: 'echo', arguments: {}, signal: new AbortController().signal,
  })
  expect(result).toMatchObject({ value: 'shared', isError: false })
  await firstRow.dispose()
  await declare(ctx, labeledPreset)
  const newer = await agentOn(ctx, 'new-root', 'custom')
  expect(state.mounted).toBe(2)
  expect(state.disposed).toBe(0)
  expect((await ctx.systemPrompt.assemble({ scope: first })).sections)
    .toContainEqual(expect.objectContaining({ text: 'root-1' }))
  expect((await ctx.systemPrompt.assemble({ scope: newer })).sections)
    .toContainEqual(expect.objectContaining({ text: 'root-2' }))
  for (const agent of [first, sameRevision, plain, newer]) {
    expect(await echo(ctx, agent)).toMatchObject({ value: 'shared', isError: false })
  }
  expect(await Promise.all([first, sameRevision, plain, newer].map(agent => rootLabel(ctx, agent))))
    .toEqual(['root-1', 'root-1', undefined, 'root-2'])
})

it('keeps one root per preset scope and leaves an unloaded root selected as unavailable', async () => {
  const state = await labeledRoots()
  const ctx = state.ctx
  await declare(ctx, labeledPreset)
  const custom = await agentOn(ctx, 'custom-root', 'custom')
  const plain = await agentOn(ctx, 'plain-root', 'standard')
  const owner = state.owners[0]!
  expect(() => owner.tools.setRoot(new NativePlugin.NativeToolRegistry())).toThrow('Only one root tool registry may be installed in each scope')
  expect(await echo(ctx, custom)).toMatchObject({ value: 'shared', isError: false })
  expect(await rootLabel(ctx, custom)).toBe('root-1')

  state.unloads[0]!()
  await expect(echo(ctx, custom)).rejects.toMatchObject({ code: 'TOOL_REGISTRY_UNAVAILABLE' })
  expect((await ctx.systemPrompt.assemble({ scope: plain })).tools.map(tool => tool.name)).toEqual(['echo'])
  expect(await echo(ctx, plain)).toMatchObject({ value: 'shared', isError: false })
  expect(await rootLabel(ctx, plain)).toBeUndefined()
})

it('offers no tools with an empty native allow list and rejects empty tool names', async () => {
  expect(() => NativePlugin.Config({ allow: [''] })).toThrow()
  const { ctx } = await labeledRoots()
  ctx.loader.builtins.native = NativePlugin
  await declare(ctx, { id: 'empty', plugins: [{ name: 'cordis:native', config: { allow: [] } }] })
  const agent = await agentOn(ctx, 'empty-root', 'empty')
  expect(ctx.tools.getAll(agent)).toEqual([])
  expect(await echo(ctx, agent)).toMatchObject({ isError: true, error: { info: { code: 'UNKNOWN_TOOL' } } })
})

it('limits native declarations and calls across Host and Agent registrations until the preset changes', async () => {
  const { ctx } = await labeledRoots()
  ctx.loader.builtins.native = NativePlugin
  await declare(ctx, { id: 'limited', plugins: [{ name: 'cordis:native', config: { allow: ['late'] } }] })
  const agent = await agentOn(ctx, 'limited-root', 'limited')
  agent.ctx.tools.include(labeledRoot('agent'))
  expect(ctx.tools.getAll(agent)).toEqual([])
  for (const name of ['echo', 'root_label']) {
    expect(ctx.tools.get(name, agent)).toBeUndefined()
    expect(await call(ctx, agent, name)).toMatchObject({ isError: true, error: { info: { code: 'UNKNOWN_TOOL' } } })
  }
  const remove = ctx.tools.register({ ...ctx.tools.get('echo')!, name: 'late' })
  expect(ctx.tools.getAll(agent).map(tool => tool.name)).toEqual(['late'])
  expect(await call(ctx, agent, 'late')).toMatchObject({ isError: false })
  remove()
  expect(ctx.tools.get('late', agent)).toBeUndefined()
  await ctx.agentPresets.select(agent, 'standard')
  expect(await echo(ctx, agent)).toMatchObject({ value: 'shared' })
  expect(await rootLabel(ctx, agent)).toBe('agent')
})

it('selects the new preset root when a blank Agent switches presets', async () => {
  const state = await labeledRoots()
  const ctx = state.ctx
  await declare(ctx, labeledPreset)
  const agent = await agentOn(ctx, 'switching-root', 'standard')
  expect(await echo(ctx, agent)).toMatchObject({ value: 'shared', isError: false })
  expect(await rootLabel(ctx, agent)).toBeUndefined()

  expect(await ctx.agentPresets.select(agent, 'custom')).toBe('custom')
  expect(await echo(ctx, agent)).toMatchObject({ value: 'shared', isError: false })
  expect(await rootLabel(ctx, agent)).toBe('root-1')
  expect(await ctx.agentPresets.select(agent, 'standard')).toBe('standard')
  expect(await echo(ctx, agent)).toMatchObject({ value: 'shared', isError: false })
  expect(await rootLabel(ctx, agent)).toBeUndefined()
})

/** A deterministic external program backend that invokes the provided tool binding. */
class ProgramFixture extends PtcRuntime {
  readonly language: string = 'typescript'
  readonly isolation = 'fixture'

  resolve(request: PtcRunRequest) {
    return { ...request, cwd: request.cwd ?? process.cwd(), timeoutMs: request.timeoutMs ?? 120_000 }
  }

  async run(request: PtcRunRequest): Promise<PtcRunResult> {
    expect(request.program).toBe('inspect(await tools.echo({ value: "ptc" }))')
    const value = await request.bindings[0]!.functions.echo!({ value: 'ptc' })
    if (typeof value !== 'string') throw new Error('expected a string echo result')
    return { output: [{ type: 'text', text: value }] }
  }
}

it('rejects a preset that mounts native and PTC roots together', async () => {
  const ctx = await harness()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(ProgramFixture)
  Object.assign(ctx.loader.builtins, { native: NativePlugin, ptc: PtcPlugin })
  await declare(ctx, {
    id: 'mixed',
    plugins: [{ id: 'first', name: 'cordis:native' }, { id: 'second', name: 'cordis:ptc' }],
  })
  const mixed = agentOn(ctx, 'mixed-package', 'mixed')
  await expect(mixed).rejects.toMatchObject({ code: 'agent-preset/invalid' })
  await expect(mixed).rejects.toThrow('Only one root tool registry may be installed in each scope')
})

it('keeps a PTC preset separate from its native parent when a late runtime uses an unsupported language', async () => {
  class UnsupportedRuntime extends ProgramFixture {
    override readonly language = 'python'
  }
  const { ctx } = await labeledRoots()
  ctx.loader.builtins.ptc = PtcPlugin
  await declare(ctx, { id: 'ptc', plugins: [{ id: 'root', name: 'cordis:ptc' }] })
  await ctx.plugin(UnsupportedRuntime)
  const ptc = await agentOn(ctx, 'unsupported-language', 'ptc')
  const assembly = ctx.systemPrompt.assemble({ scope: ptc })
  await expect(assembly).rejects.toMatchObject({ code: 'TOOL_CONTEXT_UNAVAILABLE' })
  await expect(assembly).rejects.toThrow('unsupported PTC runtime language "python"')
  expect(await echo(ctx, ptc)).toMatchObject({ isError: true, error: { info: { code: 'UNKNOWN_TOOL' } } })
  const inherited = await agentOn(ctx, 'inherited', 'standard')
  expect(await echo(ctx, inherited)).toMatchObject({ isError: false, value: 'shared' })
})

it.each([true, false])('loads native and PTC roots from cordis.yml with the runtime initially available: %s', async (hasRuntime) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-root-registry-packages-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const ctx = await harness()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(FsLocal)
  await ctx.plugin(WorkingDirectory, { defaultDirectory: root })
  if (hasRuntime) await ctx.plugin(ProgramFixture)
  ctx.tools.register(defineTool({
    name: 'echo', description: 'Shared capability.', parameters: { value: { type: 'string', required: true } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async args => `echo:${args.value}`,
  }))
  Object.assign(ctx.loader.builtins, { include: Include, preset: AgentPreset, native: NativePlugin, ptc: PtcPlugin })
  const path = join(root, 'cordis.yml')
  await writeFile(path, `- id: native-preset
  name: cordis:preset
  config:
    id: standard
    plugins:
      - id: root
        name: cordis:native
- id: ptc-preset
  name: cordis:preset
  config:
    id: ptc
    plugins:
      - id: root
        name: cordis:ptc
        config:
          maxParallelSubCalls: 2
`)
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(path).href } })
  await ctx.loader.await()
  const native = await agentOn(ctx, 'native-package', 'standard')
  expect((await ctx.systemPrompt.assemble({ scope: native })).tools.map(tool => tool.name)).toEqual(['echo'])
  const signal = new AbortController().signal
  expect(await executeModelToolFixture(ctx, {
    agent: native, name: 'echo', arguments: { value: 'native' }, callId: brandString<ToolCallId>('native'), signal,
  })).toMatchObject({ isError: false, value: 'echo:native' })
  if (!hasRuntime) {
    const pending = agentOn(ctx, 'ptc-pending', 'ptc')
    await expect(pending).rejects.toMatchObject({ code: 'agent-preset/invalid' })
    await expect(pending).rejects.toThrow('root (cordis:ptc): waiting for ptcRuntime')
    await ctx.plugin(ProgramFixture)
  }
  const ptc = await agentOn(ctx, 'ptc-package', 'ptc')
  const assembly = await ctx.systemPrompt.assemble({ scope: ptc, toolStep: ToolStep.capture(ctx.tools, ptc) })
  expect(assembly.tools.map(tool => tool.name)).toEqual(['run_code'])
  expect(stepToolNames(assembly)).toEqual(['echo'])
  expect(await executeModelToolFixture(ctx, {
    agent: ptc, name: 'echo', arguments: { value: 'direct' }, callId: brandString<ToolCallId>('direct'), signal,
  })).toMatchObject({ isError: true, error: { info: { code: 'UNKNOWN_TOOL' } } })
  expect(await executeModelToolFixture(ctx, {
    agent: ptc, name: 'run_code', callId: brandString<ToolCallId>('program'), signal,
    arguments: { code: 'inspect(await tools.echo({ value: "ptc" }))', description: 'Echo through the program' },
  })).toMatchObject({ isError: false, content: [{ type: 'text', text: 'echo:ptc' }] })
  expect(ptc.session.snapshotEvents().find(event => event.type === 'tool/ptc-dispatch')).toMatchObject({
    data: { name: 'echo', isError: false, content: [{ type: 'text', text: 'echo:ptc' }] },
  })
})
