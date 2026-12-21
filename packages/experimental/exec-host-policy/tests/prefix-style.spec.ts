/** The prefix style over a native root, through `ctx.tools`. */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ExecHostHandle, ExecHostInfo } from '@deepseek-ai/dsh-exec-host'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import ToolRuntime, { defineTool, type ToolHostId, type ToolHostTarget } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry, ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { ExecHostAliases } from '../src/aliases.ts'
import { PrefixStyle } from '../src/prefix-style.ts'
import type { AllowedHost } from '../src/selection.ts'
import { ExecHostToolRegistry, type TargetIn } from '../src/style.ts'

/** Targets the default directory of each named execution host. */
const targetIn: TargetIn = (_exec, id) => ({ id })

let context: Context | undefined
let nextId = 0
afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  allowedHosts = undefined
})

let execHosts: ExecHostInfo[] = []
const info = (handle: string): ExecHostInfo => ({ handle: handle as ExecHostHandle, displayName: handle })
const LOCAL_HOST: AllowedHost = { kind: 'local' }
const remote = (id: string): AllowedHost => ({ kind: 'exec-host', id, cwd: '/srv' })
/** The machines every call and view of the current test may use; undefined for the local machine and every registered host. */
let allowedHosts: readonly AllowedHost[] | undefined
const allowed = (): readonly AllowedHost[] => allowedHosts ?? [LOCAL_HOST, ...execHosts.map(({ handle }) => remote(handle))]

async function mount(handles: string[], separator = '_'): Promise<Context> {
  execHosts = handles.map(info)
  const ctx = new Context()
  context = ctx
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '' })
  await ctx.plugin(ToolRuntime)
  const aliases = new ExecHostAliases({ list: () => execHosts }, 'local')
  ctx.tools.setRoot(new NativeToolRegistry())
  ctx.tools.setHosts(new ExecHostToolRegistry(new PrefixStyle(aliases, { separator }, targetIn, allowed, allowed)))
  return ctx
}

/** A tool that records the execution host of each call. */
function probe(ctx: Context, name: string, host?: 'bound' | 'explicit'): (ToolHostTarget | undefined)[] {
  const seen: (ToolHostTarget | undefined)[] = []
  ctx.tools.register(defineTool({
    name, description: `Tool ${name}.`, parameters: { path: { type: 'string' } }, ...host === undefined ? {} : { host },
    output: { schema: { type: 'null' }, render: () => [] },
    execute: (_args, exec) => { seen.push(exec.host); return Promise.resolve(null) },
  }))
  return seen
}

const call = (ctx: Context, name: string, toolStep?: ToolStep) => executeModelToolFixture(ctx, {
  name, callId: ToolCallId(`call-${++nextId}`), arguments: { path: 'a' }, signal: new AbortController().signal,
  ...toolStep === undefined ? {} : { toolStep },
})

describe('prefix style', () => {
  it('offers each bound tool once per registered execution host under a prefixed name', async () => {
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

  it('runs prefixed tools on their execution host and unprefixed tools locally', async () => {
    const ctx = await mount(['build'], '__')
    const read = probe(ctx, 'read', 'bound')
    const plain = probe(ctx, 'plain')
    expect((await call(ctx, 'build__read')).isError).toBe(false)
    expect((await call(ctx, 'read')).isError).toBe(false)
    expect((await call(ctx, 'plain')).isError).toBe(false)
    expect(read).toEqual([{ id: brandString<ToolHostId>('build') }, undefined])
    expect(plain).toEqual([undefined])
  })

  it('offers no prefixed copy of tools without bound support or of unknown execution hosts', async () => {
    const ctx = await mount(['build'])
    probe(ctx, 'plain')
    probe(ctx, 'change', 'explicit')
    for (const name of ['build_plain', 'build_change', 'other_plain', 'build_missing']) expect(ctx.tools.get(name)).toBeUndefined()
    const missing = await call(ctx, 'build_plain')
    expect(missing.isError && missing.error.info?.code).toBe('UNKNOWN_TOOL')
  })

  it('offers prefixed copies for the execution hosts the Session may use, and refuses calls on other machines', async () => {
    const ctx = await mount(['build', 'gpu'])
    const read = probe(ctx, 'read', 'bound')
    const plain = probe(ctx, 'plain')
    const change = probe(ctx, 'change', 'explicit')
    const step = ToolStep.capture(ctx.tools, {} as Agent)
    allowedHosts = [remote('build')]
    expect(ctx.tools.getAll().map(entry => entry.name)).toEqual(['read', 'plain', 'change', 'build_read'])
    expect(ctx.tools.get('gpu_read')).toBeUndefined()
    // The unprefixed names run on the local machine, which this Session may not use. Only a tool that has prefixed
    // copies is pointed to one.
    const refusal = 'Tool calls of this session cannot run on the local machine, host "local". Allowed hosts: "build".'
    for (const [name, advice] of [['read', ' Call the tool under the name that starts with an allowed host.'], ['plain', '']] as const) {
      const refused = await call(ctx, name)
      expect(refused.isError && refused.error.info).toEqual({ name: 'HostNotAllowedError', code: 'HOST_NOT_ALLOWED' })
      expect(refused.isError && refused.error.message).toBe(`${refusal}${advice}`)
    }
    expect((await call(ctx, 'change')).isError).toBe(false)
    expect((await call(ctx, 'build_read')).isError).toBe(false)
    // A step that declared the copy of a host the Session may no longer use reaches no tool under that name.
    const stale = await call(ctx, 'gpu_read', step)
    expect(stale.isError && stale.error.info?.code).toBe('UNKNOWN_TOOL')
    expect(read).toEqual([{ id: brandString<ToolHostId>('build') }])
    expect(plain).toEqual([])
    expect(change).toEqual([undefined])
  })

  it('follows execution host additions and removals', async () => {
    const ctx = await mount([])
    probe(ctx, 'read', 'bound')
    expect(ctx.tools.getAll().map(entry => entry.name)).toEqual(['read'])
    execHosts = [info('build')]
    const added = ctx.tools.get('build_read')
    expect(added).toBeDefined()
    execHosts = []
    expect(ctx.tools.get('build_read')).toBeUndefined()
    execHosts = [info('build')]
    expect(ctx.tools.get('build_read')).toBe(added)
  })

  it('runs a call of a captured model step', async () => {
    const ctx = await mount(['build'])
    const read = probe(ctx, 'read', 'bound')
    const step = ToolStep.capture(ctx.tools, {} as Agent)
    expect((await call(ctx, 'build_read', step)).isError).toBe(false)
    expect(read).toEqual([{ id: brandString<ToolHostId>('build') }])
  })

  it('fails loud when two execution hosts receive the same name, also for a Session that may use neither', async () => {
    await expect(mount(['gpu.box', 'gpu:box'])).rejects.toThrow('both name their tools')
    // The Session may use this machine alone, so neither execution host is in its list.
    const ctx = await mount([])
    allowedHosts = [LOCAL_HOST]
    probe(ctx, 'read', 'bound')
    execHosts = [info('gpu.box'), info('gpu:box')]
    const message = 'execution hosts "gpu.box" and "gpu:box" both name their tools "gpu_box_<tool>"; change one execution host\'s handle'
    expect(() => ctx.tools.getAll()).toThrow(message)
    expect(() => ctx.tools.get('read')).toThrow(message)
  })

  it('fails loud when a prefixed name equals another tool\'s name, also in a query for another machine', async () => {
    const ctx = await mount(['build'])
    // The Session may use this machine alone, so the query offers no prefixed copy and the collision is still found.
    allowedHosts = [LOCAL_HOST]
    probe(ctx, 'read', 'bound')
    probe(ctx, 'build_read')
    const message = 'tool name "build_read" names more than one tool once execution host names prefix tool names; change an execution host\'s handle or the exec-host-policy separator'
    expect(() => ctx.tools.getAll()).toThrow(message)
    expect(() => ctx.tools.get('build_read')).toThrow(message)
  })

  it('fails loud when two prefixed names are equal, also for a Session that may use neither host', async () => {
    const ctx = await mount(['a', 'a_b'])
    allowedHosts = [LOCAL_HOST]
    probe(ctx, 'b_read', 'bound')
    probe(ctx, 'read', 'bound')
    expect(() => ctx.tools.getAll()).toThrow('tool name "a_b_read" names more than one tool')
    expect(() => ctx.tools.get('a_b_read')).toThrow('tool name "a_b_read" names more than one tool')
  })

  it('fails loud when a prefixed name exceeds 64 characters, also for a Session that may not use the host', async () => {
    const handle = 'h'.repeat(60)
    const ctx = await mount([handle])
    allowedHosts = [LOCAL_HOST]
    probe(ctx, 'read', 'bound')
    expect(() => ctx.tools.getAll()).toThrow(`tool name "${handle}_read" for execution host "${handle}" exceeds 64 characters; shorten the execution host's handle or the exec-host-policy separator`)
    expect(() => ctx.tools.get(`${handle}_read`)).toThrow(`tool name "${handle}_read" for execution host "${handle}" exceeds 64 characters; shorten the execution host's handle or the exec-host-policy separator`)
  })

  it('throws for a name that is a root tool and a prefixed copy, also when the Session may not use the copy\'s host', async () => {
    const ctx = await mount(['build', 'gpu'])
    // The Session may use build alone; gpu offers a copy of the same name that no query may return.
    allowedHosts = [LOCAL_HOST, remote('build')]
    probe(ctx, 'read', 'bound')
    probe(ctx, 'gpu_read')
    const message = 'tool name "gpu_read" names more than one tool once execution host names prefix tool names; change an execution host\'s handle or the exec-host-policy separator'
    expect(() => ctx.tools.getAll()).toThrow(message)
    expect(() => ctx.tools.get('gpu_read')).toThrow(message)
  })
})
