/** The prefix style over a native root, through `ctx.tools`. */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { EnvironmentHandle, EnvironmentInfo } from '@deepseek-ai/dsh-environment'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import ToolRuntime, { defineTool, type ToolEnvironmentId, type ToolEnvironmentTarget } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry, ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { EnvironmentAliases } from '../src/aliases.ts'
import { PrefixStyle } from '../src/prefix-style.ts'
import { EnvironmentToolRegistry, type TargetIn } from '../src/style.ts'

/** Targets the default directory of each named environment. */
const targetIn: TargetIn = (_exec, id) => ({ id })

let context: Context | undefined
let nextId = 0
afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
})

let environments: EnvironmentInfo[] = []
const info = (handle: string): EnvironmentInfo => ({ handle: handle as EnvironmentHandle, displayName: handle })

async function mount(handles: string[], separator = '_'): Promise<Context> {
  environments = handles.map(info)
  const ctx = new Context()
  context = ctx
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '' })
  await ctx.plugin(ToolRuntime)
  const aliases = new EnvironmentAliases({ list: () => environments }, 'local')
  ctx.tools.setRoot(new NativeToolRegistry())
  ctx.tools.setEnvironments(new EnvironmentToolRegistry(new PrefixStyle(aliases, { separator }, targetIn)))
  return ctx
}

/** A tool that records the environment of each call. */
function probe(ctx: Context, name: string, environment?: 'bound' | 'explicit'): (ToolEnvironmentTarget | undefined)[] {
  const seen: (ToolEnvironmentTarget | undefined)[] = []
  ctx.tools.register(defineTool({
    name, description: `Tool ${name}.`, parameters: { path: { type: 'string' } }, ...environment === undefined ? {} : { environment },
    output: { schema: { type: 'null' }, render: () => [] },
    execute: (_args, exec) => { seen.push(exec.environment); return Promise.resolve(null) },
  }))
  return seen
}

const call = (ctx: Context, name: string, toolStep?: ToolStep) => executeModelToolFixture(ctx, {
  name, callId: ToolCallId(`call-${++nextId}`), arguments: { path: 'a' }, signal: new AbortController().signal,
  ...toolStep === undefined ? {} : { toolStep },
})

describe('prefix style', () => {
  it('offers each bound tool once per registered environment under a prefixed name', async () => {
    const ctx = await mount(['build', 'gpu.box'])
    probe(ctx, 'read', 'bound')
    probe(ctx, 'plain')
    probe(ctx, 'change', 'explicit')
    const all = ctx.tools.getAll()
    expect(all.map(entry => entry.name)).toEqual(['read', 'plain', 'change', 'build_read', 'gpu_box_read'])
    expect(all.map(entry => entry.description)).toEqual([
      'Tool read.', 'Tool plain.', 'Tool change.', 'Runs on host "build". Tool read.', 'Runs on host "gpu.box". Tool read.',
    ])
    expect(all[3]!.parameters).toEqual(all[0]!.parameters)
    expect(ctx.tools.getAll()).toEqual(all)
    ctx.tools.getAll().forEach((entry, index) => { expect(entry).toBe(all[index]) })
    expect(ctx.tools.get('build_read')).toBe(all[3])
    expect(ctx.tools.get('read')).toBe(all[0])
  })

  it('runs prefixed tools in their environment and unprefixed tools locally', async () => {
    const ctx = await mount(['build'], '__')
    const read = probe(ctx, 'read', 'bound')
    const plain = probe(ctx, 'plain')
    expect((await call(ctx, 'build__read')).isError).toBe(false)
    expect((await call(ctx, 'read')).isError).toBe(false)
    expect((await call(ctx, 'plain')).isError).toBe(false)
    expect(read).toEqual([{ id: brandString<ToolEnvironmentId>('build') }, undefined])
    expect(plain).toEqual([undefined])
  })

  it('offers no prefixed copy of tools without bound support or of unknown environments', async () => {
    const ctx = await mount(['build'])
    probe(ctx, 'plain')
    probe(ctx, 'change', 'explicit')
    for (const name of ['build_plain', 'build_change', 'other_plain', 'build_missing']) expect(ctx.tools.get(name)).toBeUndefined()
    const missing = await call(ctx, 'build_plain')
    expect(missing.isError && missing.error.info?.code).toBe('UNKNOWN_TOOL')
  })

  it('follows environment additions and removals', async () => {
    const ctx = await mount([])
    probe(ctx, 'read', 'bound')
    expect(ctx.tools.getAll().map(entry => entry.name)).toEqual(['read'])
    environments = [info('build')]
    const added = ctx.tools.get('build_read')
    expect(added).toBeDefined()
    environments = []
    expect(ctx.tools.get('build_read')).toBeUndefined()
    environments = [info('build')]
    expect(ctx.tools.get('build_read')).toBe(added)
  })

  it('runs a call of a captured model step', async () => {
    const ctx = await mount(['build'])
    const read = probe(ctx, 'read', 'bound')
    const step = ToolStep.capture(ctx.tools, {} as Agent)
    expect((await call(ctx, 'build_read', step)).isError).toBe(false)
    expect(read).toEqual([{ id: brandString<ToolEnvironmentId>('build') }])
  })

  it('fails loud when two environments receive the same name', async () => {
    await expect(mount(['gpu.box', 'gpu:box'])).rejects.toThrow('both name their tools')
    const ctx = await mount([])
    probe(ctx, 'read', 'bound')
    environments = [info('gpu.box'), info('gpu:box')]
    const message = 'environments "gpu.box" and "gpu:box" both name their tools "gpu_box_<tool>"; change one environment\'s handle'
    expect(() => ctx.tools.getAll()).toThrow(message)
    expect(() => ctx.tools.get('read')).toThrow(message)
  })

  it('fails loud when a prefixed name equals another tool\'s name', async () => {
    const ctx = await mount(['build'])
    probe(ctx, 'read', 'bound')
    probe(ctx, 'build_read')
    const message = 'tool name "build_read" names more than one tool once environment names prefix tool names; change an environment\'s handle or the tool-environment separator'
    expect(() => ctx.tools.getAll()).toThrow(message)
    expect(() => ctx.tools.get('build_read')).toThrow(message)
  })

  it('fails loud when two prefixed names are equal', async () => {
    const ctx = await mount(['a', 'a_b'])
    probe(ctx, 'b_read', 'bound')
    probe(ctx, 'read', 'bound')
    expect(() => ctx.tools.getAll()).toThrow('tool name "a_b_read" names more than one tool')
    expect(() => ctx.tools.get('a_b_read')).toThrow('tool name "a_b_read" names more than one tool')
  })

  it('fails loud when a prefixed name exceeds 64 characters', async () => {
    const handle = 'h'.repeat(60)
    const ctx = await mount([handle])
    probe(ctx, 'read', 'bound')
    expect(() => ctx.tools.getAll()).toThrow(`tool name "${handle}_read" for environment "${handle}" exceeds 64 characters; shorten the environment's handle or the tool-environment separator`)
  })
})
