/** The parameter style over a native root, through `ctx.tools`. */
import { afterEach, describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { EnvironmentHandle } from '@deepseek-ai/dsh-environment'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime, {
  defineTool, type ToolEnvironmentId, type ToolEnvironmentTarget, type ToolDefinition, type ToolExecution, type ToolExecutionInput,
} from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry, ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { EnvironmentAliases } from '../src/aliases.ts'
import { ParameterStyle } from '../src/parameter-style.ts'
import { EnvironmentToolRegistry, type TargetIn } from '../src/style.ts'

/** Targets the default directory of each named environment. */
const targetIn: TargetIn = (_exec, id) => ({ id })

let context: Context | undefined
let nextId = 0
afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
})

const aliases = new EnvironmentAliases({ list: () => [{ handle: 'build' as EnvironmentHandle, displayName: 'Build box' }] }, 'local')
const build = brandString<ToolEnvironmentId>('build')
const hostProperty = { type: 'string', description: 'Host to run this call on. Omit it, or pass "local", to run on the local machine.' }

async function mount(parameter = 'host'): Promise<Context> {
  const ctx = new Context()
  context = ctx
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '' })
  await ctx.plugin(ToolRuntime)
  ctx.tools.setRoot(new NativeToolRegistry())
  ctx.tools.setEnvironments(new EnvironmentToolRegistry(new ParameterStyle(aliases, { parameter }, targetIn)))
  return ctx
}

interface Seen { args: unknown[]; environments: (ToolEnvironmentTarget | undefined)[] }

/** A tool that records the arguments and environment of each call, and the arguments its callbacks receive. */
function probe(ctx: Context, name: string, environment?: 'bound' | 'explicit'): Seen & { callbacks: [string, unknown][] } {
  const seen = { args: [] as unknown[], environments: [] as (ToolEnvironmentTarget | undefined)[], callbacks: [] as [string, unknown][] }
  ctx.tools.register(defineTool({
    name, description: name, parameters: { path: { type: 'string' } }, ...environment === undefined ? {} : { environment },
    output: {
      schema: { type: 'string' },
      render: (args, value) => { seen.callbacks.push(['render', args]); return [{ type: 'text', text: value }] },
      presentationMeta: (args) => { seen.callbacks.push(['presentationMeta', args]); return null },
    },
    isConcurrencySafe: (args) => { seen.callbacks.push(['isConcurrencySafe', args]); return true },
    presentCall: (args) => { seen.callbacks.push(['presentCall', args]); return undefined },
    presentResult: (args) => { seen.callbacks.push(['presentResult', args]); return undefined },
    projectContent: (exec) => { seen.callbacks.push(['projectContent', exec.arguments]); return undefined },
    finalizeContent: (exec) => { seen.callbacks.push(['finalizeContent', exec.arguments]); return undefined },
    execute: (args, exec) => {
      seen.args.push(args)
      seen.environments.push(exec.environment)
      return Promise.resolve('ok')
    },
  }))
  return seen
}

/** A raw definition without optional callbacks, recording its arguments. */
function raw(name: string, parameters: Record<string, unknown>, environment?: 'bound'): ToolDefinition & { args: unknown[] } {
  const args: unknown[] = []
  return {
    name, description: name, parameters, args, ...environment === undefined ? {} : { environment },
    output: { schema: { type: 'null' }, render: () => [] },
    execute: (value) => { args.push(value); return Promise.resolve(null) },
  }
}

const call = (ctx: Context, name: string, args: Record<string, unknown>, toolStep?: ToolStep) => executeModelToolFixture(ctx, {
  name, callId: ToolCallId(`call-${++nextId}`), arguments: args, signal: new AbortController().signal,
  ...toolStep === undefined ? {} : { toolStep },
})

const input = (args: unknown): ToolExecutionInput => ({ name: 'x', callId: ToolCallId('x'), arguments: args, signal: new AbortController().signal })

describe('parameter style', () => {
  it('adds an optional host parameter to bound tools only, and keeps the entry objects stable', async () => {
    const ctx = await mount()
    probe(ctx, 'bound', 'bound')
    probe(ctx, 'plain')
    probe(ctx, 'explicit', 'explicit')
    const [bound, plain, explicit] = ctx.tools.getAll()
    expect(bound!.parameters).toEqual({ type: 'object', properties: { path: { type: 'string' }, host: hostProperty } })
    expect(plain!.parameters).toEqual({ type: 'object', properties: { path: { type: 'string' } } })
    expect(explicit!.parameters).toEqual(plain!.parameters)
    expect(ctx.tools.getAll()).toEqual([bound, plain, explicit])
    expect(ctx.tools.get('bound')).toBe(bound)
    expect(ctx.tools.get('missing')).toBeUndefined()
    expect('resolveEnvironment' in explicit!).toBe(false)
  })

  it('names the parameter from config', async () => {
    const ctx = await mount('on')
    probe(ctx, 'bound', 'bound')
    expect(ctx.tools.get('bound')!.parameters).toMatchObject({ properties: { on: hostProperty } })
  })

  it('runs a bound tool on the named host with the parameter removed from every callback', async () => {
    const ctx = await mount()
    const seen = probe(ctx, 'bound', 'bound')
    const result = await call(ctx, 'bound', { path: 'a', host: 'build' })
    expect(result.isError).toBe(false)
    expect(seen.args).toEqual([{ path: 'a' }])
    expect(Object.isFrozen(seen.args[0])).toBe(true)
    expect(seen.environments).toEqual([{ id: build }])
    const entry = ctx.tools.get('bound')!
    entry.presentCall!({ path: 'a', host: 'build' })
    entry.presentResult!({ path: 'a', host: 'build' }, { content: [], isError: false })
    expect(new Map(seen.callbacks)).toEqual(new Map([
      ['isConcurrencySafe', { path: 'a' }], ['render', { path: 'a' }], ['presentationMeta', { path: 'a' }],
      // Content callbacks receive the original execution, whose arguments keep the parameter.
      ['projectContent', { path: 'a', host: 'build' }], ['finalizeContent', { path: 'a', host: 'build' }],
      ['presentCall', { path: 'a' }], ['presentResult', { path: 'a' }],
    ]))
  })

  it('runs locally when the parameter is omitted or names the local host', async () => {
    const ctx = await mount()
    const seen = probe(ctx, 'bound', 'bound')
    await call(ctx, 'bound', { path: 'a' })
    await call(ctx, 'bound', { path: 'b', host: 'local' })
    expect(seen.args).toEqual([{ path: 'a' }, { path: 'b' }])
    expect(seen.environments).toEqual([undefined, undefined])
  })

  it('refuses a tool without environment support on a non-local host, and runs it locally', async () => {
    const ctx = await mount()
    const seen = probe(ctx, 'plain')
    const refused = await call(ctx, 'plain', { path: 'a', host: 'build' })
    expect(refused.isError && refused.error.info).toEqual({ name: 'EnvironmentUnsupportedError', code: 'ENVIRONMENT_UNSUPPORTED' })
    expect((await call(ctx, 'plain', { path: 'a', host: 'local' })).isError).toBe(false)
    expect(seen.args).toEqual([{ path: 'a' }])
  })

  it('rejects an unknown host and a non-string host before the tool runs', async () => {
    const ctx = await mount()
    const seen = probe(ctx, 'bound', 'bound')
    const unknown = await call(ctx, 'bound', { host: 'nowhere' })
    expect(unknown.isError && unknown.error.message).toBe('invalid arguments: unknown host "nowhere"; available hosts: "local", "build"')
    const numeric = await call(ctx, 'bound', { host: 1 })
    expect(numeric.isError && numeric.error.message).toBe('invalid arguments: host: expected a string')
    expect(seen.args).toEqual([])
  })

  it('runs a call of a captured model step', async () => {
    const ctx = await mount()
    const seen = probe(ctx, 'bound', 'bound')
    const step = ToolStep.capture(ctx.tools, {} as Agent)
    expect(step.declares(ctx.tools.get('bound')!)).toBe(true)
    expect((await call(ctx, 'bound', { host: 'build' }, step)).isError).toBe(false)
    expect(seen.environments).toEqual([{ id: build }])
  })

  it('wraps a definition without optional callbacks or declared properties', async () => {
    const ctx = await mount()
    const bare = raw('bare', { type: 'object' }, 'bound')
    ctx.tools.register(bare)
    const entry = ctx.tools.get('bare')!
    expect(entry.parameters).toEqual({ type: 'object', properties: { host: hostProperty } })
    const optional = ['isConcurrencySafe', 'presentCall', 'presentResult', 'projectContent', 'finalizeContent']
    expect(optional.filter(key => key in entry)).toEqual([])
    expect('presentationMeta' in entry.output).toBe(false)
    expect((await call(ctx, 'bare', { host: 'build' })).isError).toBe(false)
    expect(bare.args).toEqual([{}])
    expect(entry.resolveEnvironment!('text', input('text'))).toBeUndefined()
    await entry.execute('text', {} as Parameters<ToolDefinition['execute']>[1])
    expect(bare.args).toEqual([{}, 'text'])
  })

  it('leaves a tool without environment support that declares the parameter itself unchanged', async () => {
    const ctx = await mount()
    const own = raw('own', { type: 'object', properties: { host: { type: 'string' } } })
    ctx.tools.register(own)
    expect(ctx.tools.get('own')).toBe(own)
    await call(ctx, 'own', { host: 'build' })
    expect(own.args).toEqual([{ host: 'build' }])
  })

  it('fails loud when a bound tool declares the parameter itself', async () => {
    const ctx = await mount()
    ctx.tools.register(raw('own', { type: 'object', properties: { host: { type: 'string' } } }, 'bound'))
    expect(() => ctx.tools.getAll()).toThrow('tool "own" already declares the parameter "host" that names its environment; change the tool-environment parameter')
  })

  it('passes the original execution object to content callbacks, which key per-call state by it', () => {
    const style = new ParameterStyle(aliases, { parameter: 'host' }, targetIn)
    const seen: unknown[] = []
    const definition: ToolDefinition = {
      ...raw('view', {}, 'bound'),
      projectContent: (exec) => { seen.push(exec); return undefined },
      finalizeContent: (exec) => { seen.push(exec); return undefined },
    }
    const entry = style.rewrite({ get: () => definition, getAll: () => [definition] }).get('view')!
    const exec = { ...input({ host: 'build', path: 'a' }), name: 'view' } as ToolExecution
    const result = { content: [], isError: false as const, value: null }
    entry.projectContent!(exec, result)
    entry.finalizeContent!(exec, result)
    expect(seen).toHaveLength(2)
    expect(seen[0]).toBe(exec)
    expect(seen[1]).toBe(exec)
  })
})
