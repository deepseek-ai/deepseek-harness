/** Execution environments: per-call binding, the combination rules, and program-call inheritance. */
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { createScope } from '@deepseek-ai/dsh-scope'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import type { Agent } from '@deepseek-ai/dsh-agent'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { EnvironmentUnavailableError } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition, ToolEnvironmentId, ToolEnvironmentTarget, ToolExecution, ToolExecutionResult, ToolRegistry, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry, ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'

const signal = new AbortController().signal
const remote: ToolEnvironmentTarget = { id: brandString<ToolEnvironmentId>('build-host'), cwd: '/srv/app' }
const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** An environment registry that binds every entry of the roots it includes to `target()`. */
class BindingRegistry implements ToolRegistry {
  private readonly bound = new WeakMap<ToolDefinition, ToolDefinition>()
  private roots: Pick<ToolRegistry, 'get' | 'getAll'> = { get: () => undefined, getAll: () => [] }
  constructor(private readonly target: () => ToolEnvironmentTarget | undefined) {}
  register(): () => void { throw new Error('an environment registry has no tools of its own') }
  include(roots: Pick<ToolRegistry, 'get' | 'getAll'>): () => void {
    this.roots = roots
    return () => { this.roots = { get: () => undefined, getAll: () => [] } }
  }
  get(name: string, scope?: ScopeKey): ToolDefinition | undefined {
    const definition = this.roots.get(name, scope)
    return definition && this.wrap(definition)
  }
  getAll(scope?: ScopeKey): readonly ToolDefinition[] { return this.roots.getAll(scope).map(definition => this.wrap(definition)) }
  private wrap(definition: ToolDefinition): ToolDefinition {
    let wrapped = this.bound.get(definition)
    if (wrapped === undefined) {
      wrapped = { ...definition, origin: definition, resolveEnvironment: () => this.target() }
      this.bound.set(definition, wrapped)
    }
    return wrapped
  }
}

async function base(): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  return ctx
}

async function mount(target: () => ToolEnvironmentTarget | undefined): Promise<{ ctx: Context; prepared: ToolExecution[] }> {
  const ctx = await base()
  ctx.tools.setRoot(new NativeToolRegistry())
  ctx.tools.setEnvironments(new BindingRegistry(target))
  const prepared: ToolExecution[] = []
  ctx.on('tools/pre-execute', (exec, next) => {
    prepared.push(exec)
    return next()
  })
  return { ctx, prepared }
}

function tool(name: string, options: Partial<ToolDefinition> = {}): ToolDefinition & { seen: (ToolEnvironmentTarget | undefined)[] } {
  const seen: (ToolEnvironmentTarget | undefined)[] = []
  return {
    name,
    description: `tool ${name}`,
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
    execute: (_args: unknown, exec: ToolRunContext): Promise<string> => {
      seen.push(exec.environment)
      return Promise.resolve(`ran:${name}`)
    },
    seen,
    ...options,
  }
}

function call(ctx: Context, name: string): Promise<ToolExecutionResult> {
  return executeModelToolFixture(ctx, { callId: brandString<ToolCallId>(`call-${name}`), name, arguments: {}, signal })
}

describe('tool environments', () => {
  it('runs every tool locally when the call targets no environment', async () => {
    const { ctx, prepared } = await mount(() => undefined)
    const plain = tool('plain')
    ctx.tools.register(plain)
    expect((await call(ctx, 'plain')).isError).toBe(false)
    expect(plain.seen).toEqual([undefined])
    expect(prepared.map(exec => exec.environment)).toEqual([undefined])
  })

  it('runs a bound tool in the environment its call targets, visible to policy', async () => {
    const { ctx, prepared } = await mount(() => remote)
    const bound = tool('bound', { environment: 'bound' })
    ctx.tools.register(bound)
    expect((await call(ctx, 'bound')).isError).toBe(false)
    expect(bound.seen).toEqual([remote])
    expect(prepared.map(exec => exec.environment)).toEqual([remote])
  })

  it('refuses a tool without environment support in a non-local environment before policy', async () => {
    const { ctx, prepared } = await mount(() => remote)
    const local = tool('local')
    ctx.tools.register(local)
    const result = await call(ctx, 'local')
    expect(result.isError).toBe(true)
    expect(result.error).toMatchObject({
      message: 'tool "local" runs only in the local environment, but this call targets environment "build-host"; switch back to the local environment or use a tool that supports environments',
      info: { name: 'EnvironmentUnsupportedError', code: 'ENVIRONMENT_UNSUPPORTED' },
    })
    expect(local.seen).toEqual([])
    expect(prepared).toEqual([])
  })

  it.each(['explicit', 'independent'] as const)('never binds an %s tool', async (environment) => {
    const { ctx, prepared } = await mount(() => remote)
    const unbound = tool('unbound', { environment })
    ctx.tools.register(unbound)
    expect((await call(ctx, 'unbound')).isError).toBe(false)
    expect(unbound.seen).toEqual([undefined])
    expect(prepared.map(exec => exec.environment)).toEqual([undefined])
  })

  it('refuses a call whose binding throws before policy', async () => {
    const { ctx, prepared } = await mount(() => { throw new Error('unknown host') })
    const bound = tool('bound', { environment: 'bound' })
    ctx.tools.register(bound)
    const result = await call(ctx, 'bound')
    expect(result.error?.message).toBe('unknown host')
    expect(prepared).toEqual([])
  })

  it('binds program calls to their parent call\'s environment', async () => {
    const { ctx } = await mount(() => remote)
    const inner = new Map<string, ToolDefinition & { seen: (ToolEnvironmentTarget | undefined)[] }>([
      ['nested_bound', tool('nested_bound', { environment: 'bound' })],
      ['nested_local', tool('nested_local')],
      ['nested_explicit', tool('nested_explicit', { environment: 'explicit' })],
    ])
    const programs = new ToolExecutionPipeline(ctx, { get: name => inner.get(name) })
    const nested: ToolExecutionResult[] = []
    ctx.tools.register(tool('program', {
      environment: 'bound',
      async execute(_args: unknown, exec: ToolRunContext): Promise<string> {
        for (const name of inner.keys()) {
          const prepared = await programs.prepare({
            callId: brandString<ToolCallId>(`${exec.callId}:${name}`), rootCallId: exec.rootCallId,
            name, arguments: {}, parent: { token: exec.token, environment: exec.environment },
            signal: exec.signal,
          })
          const outcome = prepared.kind === 'dispatch' ? await programs.dispatch(prepared.exec) : prepared
          nested.push(await programs.complete(prepared.exec, outcome))
        }
        return 'done'
      },
    }))
    expect((await call(ctx, 'program')).isError).toBe(false)
    expect(inner.get('nested_bound')?.seen).toEqual([remote])
    expect(inner.get('nested_local')?.seen).toEqual([])
    expect(inner.get('nested_explicit')?.seen).toEqual([undefined])
    expect(nested.map(result => result.error?.info?.code)).toEqual([undefined, 'ENVIRONMENT_UNSUPPORTED', undefined])
  })

  it('puts the environment registry above any root a scope selects, including one selected after it, until it is removed', async () => {
    const ctx = await base()
    const bound = tool('bound', { environment: 'bound' })
    ctx.tools.register(bound)
    const changes: number[] = []
    ctx.on('tools/change', () => { changes.push(1) })
    const unsetStyle = ctx.tools.setEnvironments(new BindingRegistry(() => remote))
    expect(() => ctx.tools.setEnvironments(new BindingRegistry(() => remote))).toThrow('Only one tool environment registry may be set in each scope')
    const unsetRoot = ctx.tools.setRoot(new NativeToolRegistry())
    expect(ctx.tools.get('bound')?.origin).toBe(bound)
    expect((await call(ctx, 'bound')).isError).toBe(false)
    unsetRoot()
    ctx.tools.setRoot(new NativeToolRegistry())
    expect((await call(ctx, 'bound')).isError).toBe(false)
    expect(bound.seen).toEqual([remote, remote])
    unsetStyle()
    expect(ctx.tools.get('bound')).toBe(bound)
    expect((await call(ctx, 'bound')).isError).toBe(false)
    expect(bound.seen).toEqual([remote, remote, undefined])
    expect(changes.length).toBeGreaterThanOrEqual(4)
  })

  it('uses the nearest environment registry along the viewing scope chain', async () => {
    const ctx = await base()
    ctx.tools.setRoot(new NativeToolRegistry())
    ctx.tools.register(tool('bound', { environment: 'bound' }))
    const agent = { id: brandString<SessionId>('agent') } as Agent
    let scoped!: Context
    await ctx.plugin(Object.assign((inner: Context) => { scoped = createScope(inner, agent).ctx }, { inject: ['tools', 'systemPrompt'] }))
    const other: ToolEnvironmentTarget = { id: brandString<ToolEnvironmentId>('other') }
    ctx.tools.setEnvironments(new BindingRegistry(() => remote))
    scoped.tools.setEnvironments(new BindingRegistry(() => other))
    expect(ctx.tools.get('bound')?.resolveEnvironment?.({}, { callId: brandString<ToolCallId>('a'), name: 'bound', arguments: {}, signal })).toBe(remote)
    expect(ctx.tools.get('bound', agent)?.resolveEnvironment?.({}, { callId: brandString<ToolCallId>('b'), name: 'bound', arguments: {}, signal })).toBe(other)
  })

  it('refuses an environment registry that cannot offer the selected root, leaving none set', async () => {
    const ctx = await base()
    ctx.tools.setRoot(new NativeToolRegistry())
    const failing: ToolRegistry = {
      register: () => () => {},
      include: () => () => {},
      get: () => undefined,
      getAll: () => { throw new Error('cannot rewrite') },
    }
    expect(() => ctx.tools.setEnvironments(failing)).toThrow('cannot rewrite')
    expect(ctx.tools.getAll()).toEqual([])
  })

  it('names the environment a call targets when no environment registry is loaded', () => {
    const error = new EnvironmentUnavailableError(remote.id)
    expect(error).toMatchObject({
      name: 'EnvironmentUnavailableError',
      code: 'ENVIRONMENT_UNAVAILABLE',
      environment: remote.id,
      message: 'environment "build-host" is unavailable: no execution environment registry is loaded',
    })
  })
})
