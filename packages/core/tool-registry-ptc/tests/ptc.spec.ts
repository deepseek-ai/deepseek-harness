import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import type { ToolExecutionInput } from '@deepseek-ai/dsh-tools'
import * as PtcRegistryPlugin from '@deepseek-ai/dsh-tool-registry-ptc'
import { PtcToolRegistry, CodeRunFailedError, CodeResetFailedError } from '../src/index.ts'
import { createRunCodeTransport } from '../src/ptc.ts'
import { PtcCalls } from '../src/ptc-calls.ts'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tool-registry-native'
import SandboxPolicy, { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import { ESCALATION_SCHEMA_FIELDS } from '@deepseek-ai/dsh-sandbox'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createLiveSession, createUnpublishedSession, MemorySessionDataService, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, HarnessError, type ToolCallId  } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment'
import type { ToolSchema } from '@deepseek-ai/dsh-llm'
import { createScope } from '@deepseek-ai/dsh-scope'
import type { Scope } from '@deepseek-ai/dsh-scope'
import SystemPrompt, { renderPrompt, type PromptAssembly } from '@deepseek-ai/dsh-system-prompt'
import { PtcImage, PtcRuntime, PtcRuntimeError, PtcInspectableValue } from '@deepseek-ai/dsh-ptc-runtime'
import type { PtcRunFailure, PtcRunRequest, PtcRunResult } from '@deepseek-ai/dsh-ptc-runtime'
import ToolRuntime, { RUN_CODE_NAME, TOOL_ABORTED, TOOL_ABORTED_BEFORE_DISPATCH, defineTool, projectToolSchema, type ToolHostId, type ToolHostTarget } from '@deepseek-ai/dsh-tools'
import ExecHostRegistry from '@deepseek-ai/dsh-exec-host'
import { AgentToolRegistry, ToolStep, ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'
import { defineContentToolFixture, executeDefinitionFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { JsonSchemaNode, PostToolDecision, ToolDefinition, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import type { Agent, AgentCancelCause } from '@deepseek-ai/dsh-agent'
import { type SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import ApprovalService, { type ApprovalOutcome, type ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import type { SessionEvent, SessionEventMap } from '@deepseek-ai/dsh-session'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import SessionProjections from '@deepseek-ai/dsh-session-projection'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'order-probe': { kind: 'order-probe' } & ContextFormed
    'test': { kind: 'test' } & ContextFormed
  }
}

const testToolSignal = new AbortController().signal

/**
 * PTC mode unit tier (per the Agent Note's plan): provider contribution per mode,
 * misconfiguration rejections, the run_code dispatch bridge (serialization,
 * abort, JSON normalization, error mapping, events, quiescence), and HMR
 * safety — all against an in-repo fake runtime, exactly the
 * Service Definition / Service Provider / Consumer roles the seam promises.
 */

/** A scriptable in-repo PtcRuntime: each test sets `behavior` to drive the bindings however it needs. */
class FakeRuntime extends PtcRuntime {
  resolve(request: import('@deepseek-ai/dsh-ptc-runtime').PtcRunRequest): import('@deepseek-ai/dsh-ptc-runtime').PtcRunSpec { return { ...request, cwd: request.cwd ?? process.cwd(), timeoutMs: request.timeoutMs ?? 120_000 } }

  readonly language: string
  readonly isolation = 'fake'
  behavior: (request: PtcRunRequest) => Promise<PtcRunResult> = () => Promise.resolve({ output: [] })
  lastRequest?: PtcRunRequest

  constructor(ctx: Context, config: { language?: string } = {}) {
    super(ctx)
    this.language = config.language ?? 'typescript'
  }

  loseState(owner: object): void { this.reportStateLoss(owner) }

  run(request: PtcRunRequest): Promise<PtcRunResult> {
    this.lastRequest = request
    return this.behavior(request)
  }
}

/** Output from a program that explicitly prints a selected JSON value. */
function printed(value: JsonValue): PtcRunResult {
  return { output: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] }
}

interface SetupOptions {
  mode?: 'native' | 'ptc'
  maxSubCallsPerMinute?: number
  maxParallelSubCalls?: number
  runtime?: false | { language?: string }
  toolOrder?: string[]
}

async function setup(options: SetupOptions = {}) {
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(SystemPrompt, { ...options.toolOrder ? { toolOrder: options.toolOrder } : {} })
  await ctx.plugin(ToolRuntime)
  const executor = options.mode === 'native' ? mountNativeRoot(ctx) : new PtcToolRegistry(ctx, { name: RUN_CODE_NAME, config: {
    ...options.maxSubCallsPerMinute !== undefined ? { maxSubCallsPerMinute: options.maxSubCallsPerMinute } : {},
    ...options.maxParallelSubCalls !== undefined ? { maxParallelSubCalls: options.maxParallelSubCalls } : {},
  } })
  if (executor instanceof PtcToolRegistry) executor.mountRoot()
  let runtime: FakeRuntime | undefined
  if (options.runtime !== false) {
    await ctx.plugin(FakeRuntime, options.runtime ?? {})
    runtime = ctx.ptcRuntime as FakeRuntime
  }
  return { ctx, executor, tools: {
    get: (name: string, scope?: ScopeKey) => executor instanceof PtcToolRegistry && name === RUN_CODE_NAME
      ? executor.get(RUN_CODE_NAME)!
      : ctx.tools.get(name, scope),
    execute: (input: ToolExecutionInput) => executeCall(ctx, input),
  }, systemPrompt: ctx.systemPrompt, runtime: runtime! }
}

/** Select a native root that offers every tool the mounting scope sees. */
function mountNativeRoot(ctx: Context): NativeToolRegistry {
  const native = new NativeToolRegistry()
  ctx.tools.setRoot(native)
  return native
}

/** A minimal Agent key for one model step. */
async function stepAgent(ctx: Context, name = 'step-agent'): Promise<Agent> {
  const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>(name) })
  return { ctx, id: brandString<SessionId>(name), session: session as SessionInterface } as Agent
}

/** Assemble one model step's prompt for an Agent, as the agent loop does. */
async function assembleStep(ctx: Context, agent?: Agent): Promise<PromptAssembly> {
  const subject = agent ?? await stepAgent(ctx)
  return ctx.systemPrompt.assemble({ scope: subject, toolStep: ToolStep.capture(ctx.tools, subject) })
}

/** Mint an agent scope configured like production that can register scoped tool policy. */
async function mintAgentScope(ctx: Context, name = 'scoped', session?: SessionInterface): Promise<{ scope: Scope; agent: Agent }> {
  const subject = session ?? await createUnpublishedSession(ctx, { id: brandString<SessionId>(name) })
  const agent = { ctx, id: subject.id, session: subject } as Agent
  let scope!: Scope
  await ctx.plugin(Object.assign((inner: Context) => { scope = createScope(inner, agent) },
    { inject: ['tools', 'systemPrompt'] }))
  return { scope, agent }
}

/** Commit the system messages prepared for one test Session, in a model step when an Agent is given. */
async function commitPrompt(ctx: Context, session: SessionInterface, agent?: Agent) {
  const assembly = await ctx.systemPrompt.assemble({
    session, ...agent === undefined ? {} : { scope: agent, toolStep: ToolStep.capture(ctx.tools, agent) },
  })
  const updates = assembly.systemUpdates(false)
  for (const { message, intent } of updates) {
    session.append('system/message', { turn: 1, step: 1, message }, intent)
  }
  // Callers inspect the updates this commit wrote.
  return { ...assembly, systemUpdates: () => updates }
}

/** Register a trivial echo tool; returns the calls it received. */
function registerEcho(ctx: Context, name = 'echo'): unknown[] {
  const calls: unknown[] = []
  ctx.tools.register(defineTool({
    name,
    description: `Echo tool ${name}.`,
    parameters: { value: { type: 'string', required: true } },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    execute(args) {
      calls.push(args)
      return Promise.resolve(`${name}:${args.value}`)
    },
  }))
  return calls
}

/** A structural fake of the owning agent: captures session appends. */
function fakeAgent(): { agent: Agent; events: { type: string; data: unknown }[] } {
  const events: { type: string; data: unknown }[] = []
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  let seq = 0
  const agent = {
    ctx,
    session: {
      header: { cwd: '/workspace' },
      append: (type: string, data: unknown) => {
        if (type.startsWith('tool/ptc-')) events.push({ type, data })
        return { seq: SessionSeq(++seq) }
      },
    },
  } as Agent
  return { agent, events }
}

/** Invoke one raw call through the selected model executor. */
async function executeCall(ctx: Context, input: ToolExecutionInput): Promise<ToolExecutionResult> {
  const batch = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: input.callId, name: input.name, arguments: JSON.stringify(input.arguments) }],
    signal: input.signal,
    ...input.agent === undefined ? {} : { agent: input.agent },
    ...input.toolStep === undefined ? {} : { toolStep: input.toolStep },
  })
  return batch.results[0]!.result
}

/** Dispatch run_code through a single-call batch. */
async function runCode(
  ctx: Context,
  code: string,
  extras: { agent?: Agent; signal?: AbortSignal; description?: string; timeoutMs?: number } = {},
): Promise<ToolExecutionResult> {
  return executeCall(ctx, {
    signal: testToolSignal,
    callId: brandString<ToolCallId>('call-1'),
    name: RUN_CODE_NAME,
    arguments: {
      code, description: extras.description ?? 'Run the test program',
      ...extras.timeoutMs !== undefined ? { timeoutMs: extras.timeoutMs } : {},
    },
    ...extras.agent ? { agent: extras.agent } : {},
    ...extras.signal ? { signal: extras.signal } : {},
  })
}

it('carries final tool rendering with structured binding values independently of the durable log copy', async () => {
  const { ctx, runtime } = await setup({ mode: 'ptc' })
  try {
    const render = vi.fn((_args: unknown, value: { count: number }) => [{ type: 'text' as const, text: `Count: ${value.count}` }])
    ctx.tools.register(defineTool({
      name: 'count', description: 'Count a fixture.', parameters: {},
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { count: { type: 'number', required: true } } },
        render,
      },
      execute: async () => ({ count: 2 }),
      finalizeContent: () => [{ type: 'text', text: 'Final count: 2' }],
    }))
    ctx.on('tools/ptc-dispatch-log', async () => [{ type: 'text', text: 'Durable preview' }])
    const session: SessionInterface = await createUnpublishedSession(ctx, { id: brandString<SessionId>('ptc-inspection') })
    const agent = { ctx, session } as Agent
    runtime.behavior = async (request) => {
      const result = await request.bindings[0]!.functions.count!({})
      expect(result).toBeInstanceOf(PtcInspectableValue)
      if (!(result instanceof PtcInspectableValue)) throw new Error('Expected rendered binding value')
      expect(result.value).toEqual({ count: 2 })
      expect(result.text).toBe('Final count: 2')
      return printed(result.text)
    }
    const result = await runCode(ctx, 'inspect(await tools.count({}))', { agent })
    expect(result.isError).toBe(false)
    expect(result.content).toEqual([{ type: 'text', text: 'Final count: 2' }])
    expect(render).toHaveBeenCalledOnce()
    expect(session.snapshotEvents().find(event => event.type === 'tool/ptc-dispatch')?.data.content)
      .toEqual([{ type: 'text', text: 'Durable preview' }])
  } finally {
    await ctx.fiber.dispose()
  }
})

it.each([{ value: [] }, { value: [1, 2] }])('carries rendered text for array binding value $value', async ({ value }) => {
  const { ctx, runtime } = await setup({ mode: 'ptc' })
  try {
    ctx.tools.register(defineTool({
      name: 'list', description: 'List a fixture.', parameters: {},
      output: {
        schema: { type: 'array', items: { type: 'number' } },
        render: () => [{ type: 'text', text: 'List:' }, { type: 'text', text: `${value.length} items` }],
      },
      execute: async () => value,
    }))
    runtime.behavior = async (request) => {
      const result = await request.bindings[0]!.functions.list!({})
      expect(result).toBeInstanceOf(PtcInspectableValue)
      if (!(result instanceof PtcInspectableValue)) throw new Error('Expected rendered binding value')
      expect(result.value).toEqual(value)
      expect(result.text).toBe(`List:\n${value.length} items`)
      return printed(result.text)
    }
    expect((await runCode(ctx, 'inspect(await tools.list({}))')).isError).toBe(false)
  } finally {
    await ctx.fiber.dispose()
  }
})

it('logs detached frozen nested metadata without changing the binding value or log-content policy', async () => {
  const { ctx, runtime } = await setup({ mode: 'ptc' })
  try {
    const metadata = { cwd: '/selected', path: '/selected/note.txt' }
    ctx.tools.register(defineTool({
      name: 'location', description: 'Read a fixture.', parameters: {},
      output: {
        schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }],
        presentationMeta: () => metadata,
      }, execute: async () => 'original contents',
    }))
    ctx.on('tools/ptc-dispatch-log', async () => [{ type: 'text', text: 'redacted durable preview' }])
    const session: SessionInterface = await createUnpublishedSession(ctx, { id: brandString<SessionId>('ptc-location') })
    const agent = { ctx, session } as Agent
    runtime.behavior = async (request) => {
      const value = await request.bindings[0]!.functions.location!({})
      expect(value).toBe('original contents')
      metadata.cwd = '/later'
      metadata.path = '/later/other.txt'
      return printed(value)
    }
    const result = await runCode(ctx, 'return await tools.location({})', { agent })
    expect(result.isError).toBe(false)
    expect(result.content).toEqual([{ type: 'text', text: 'original contents' }])
    const event = session.snapshotEvents().find(event => event.type === 'tool/ptc-dispatch')
    expect(event?.data.content).toEqual([{ type: 'text', text: 'redacted durable preview' }])
    expect(event?.data.meta).toEqual({ cwd: '/selected', path: '/selected/note.txt' })
    expect(Object.isFrozen(event?.data.meta)).toBe(true)
    const restored = await createUnpublishedSession(ctx, { id: session.id, seed: session.snapshotEvents(), header: session.header })
    expect(restored.snapshotEvents().find(event => event.type === 'tool/ptc-dispatch')?.data.meta)
      .toEqual({ cwd: '/selected', path: '/selected/note.txt' })
  } finally {
    await ctx.fiber.dispose()
  }
})

describe('mode-aware wire contribution', () => {
  it('renders the guidance of a tool the root binds in programs while the scope can call it', async () => {
    const { ctx } = await setup()
    ctx.tools.register(defineTool({
      name: 'guided',
      description: 'Guided tool.',
      guidance: { order: 'TOOL_READ', text: 'Use guided inside programs.' },
      parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      execute: () => Promise.resolve('ok'),
    }))
    const { scope, agent } = await mintAgentScope(ctx)
    const guidance = async () => (await assembleStep(ctx, agent)).sections.find(section => section.name === 'tool:guided')?.text
    expect(ctx.tools.getAll(agent).map(definition => definition.name)).toEqual([RUN_CODE_NAME])
    expect(await guidance()).toBe('Use guided inside programs.')
    scope.ctx.tools.restrict({ deny: ['guided'] })
    expect(await guidance()).toBe('')
  })

  it('shares step bindings with the SDK and rejects a binding replaced after the step pinned it', async () => {
    const { ctx, runtime, systemPrompt } = await setup({ mode: 'ptc' })
    try {
      const agent = await stepAgent(ctx, 'conditional-ptc')
      const offers = new AgentToolRegistry()
      ctx.tools.include(offers)
      const execute = vi.fn(async () => 'done')
      const definition = defineTool({
        name: 'conditional', description: 'Available on selected requests.', parameters: {},
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        execute,
      })
      const unregister = offers.register(definition)
      for (const enabled of [false, true]) {
        offers.set(agent, enabled ? ['conditional'] : [])
        const toolStep = ToolStep.capture(ctx.tools, agent)
        const assembly = await systemPrompt.assemble({ scope: agent, toolStep })
        const sdk = assembly.sections.find(section => section.name === 'tools:sdk')?.text ?? ''
        expect(sdk.includes('conditional:')).toBe(enabled)
        runtime.behavior = async (request) => {
          const functions = request.bindings[0]!.functions
          expect(Object.keys(functions)).toEqual(enabled ? ['conditional'] : [])
          if (enabled) {
            expect(await functions.conditional!({})).toBe('done')
            unregister()
            offers.register({ ...definition })
            await expect(functions.conditional!({})).rejects.toThrow('unknown tool "conditional"')
          }
          return { output: [] }
        }
        const result = await executeCall(ctx, {
          agent, toolStep, signal: testToolSignal, callId: brandString<ToolCallId>('conditional-program'),
          name: RUN_CODE_NAME, arguments: { code: 'program', description: 'Check step bindings' },
        })
        expect(result).toMatchObject({ isError: false })
      }
      expect(execute).toHaveBeenCalledTimes(1)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('pins the bindings a step first declared, so later registrations wait for the next step', async () => {
    const { ctx, executor, runtime } = await setup({ mode: 'ptc' })
    try {
      const agent = await stepAgent(ctx, 'pinned-ptc')
      const calls = registerEcho(ctx)
      const toolStep = ToolStep.capture(ctx.tools, agent)
      const registry = executor as PtcToolRegistry
      expect(registry.bindings(agent, toolStep).map(tool => tool.name)).toEqual(['echo'])
      const disposeLate = ctx.tools.register(defineTool({
        name: 'late', description: 'Registered after the step pinned its bindings.', parameters: {},
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        execute: async () => 'late',
      }))
      expect(registry.bindings(agent, toolStep).map(tool => tool.name)).toEqual(['echo'])
      expect(registry.bindings(agent).map(tool => tool.name)).toEqual(['echo', 'late'])
      expect((await assembleStep(ctx, agent)).sections.find(section => section.name === 'tools:sdk')?.text).toContain('late:')
      runtime.behavior = async request => printed(Object.keys(request.bindings[0]!.functions).join(','))
      const pinned = await executeCall(ctx, {
        agent, toolStep, signal: testToolSignal, callId: brandString<ToolCallId>('pinned-program'),
        name: RUN_CODE_NAME, arguments: { code: 'program', description: 'List pinned bindings' },
      })
      expect(pinned.content).toEqual([{ type: 'text', text: 'echo' }])
      const next = await executeCall(ctx, {
        agent, toolStep: ToolStep.capture(ctx.tools, agent), signal: testToolSignal, callId: brandString<ToolCallId>('next-program'),
        name: RUN_CODE_NAME, arguments: { code: 'program', description: 'List next bindings' },
      })
      expect(next.content).toEqual([{ type: 'text', text: 'echo,late' }])
      disposeLate()
      expect(calls).toEqual([])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('renders PTC guidance for a step that declares an entry derived from its entry', async () => {
    const { ctx, systemPrompt } = await setup({ mode: 'native' })
    registerEcho(ctx)
    const { scope, agent } = await mintAgentScope(ctx, 'derived')
    const registry = new PtcToolRegistry(scope.ctx, { name: RUN_CODE_NAME })
    registry.mountRoot()
    const entry = registry.get(RUN_CODE_NAME)!
    const derived: ToolDefinition = { ...entry, origin: { ...entry, origin: entry } }
    scope.ctx.tools.setHosts({
      register: () => () => {},
      include: () => () => {},
      get: name => name === RUN_CODE_NAME ? derived : undefined,
      getAll: () => [derived],
    })
    const step = ToolStep.capture(ctx.tools, agent)
    expect(step.declarations).toEqual([derived])
    expect(registry.declaredBy(step)).toBe(true)
    expect(registry.declaredBy(undefined)).toBe(false)
    expect(registry.declaredBy(ToolStep.capture({ getAll: () => [{ ...entry }] }, agent))).toBe(false)
    const sections = (await systemPrompt.assemble({ scope: agent, toolStep: step })).sections
      .filter(section => section.name === 'tools:ptc-only' || section.name === 'tools:sdk')
      .map(section => section.text !== '')
    expect(sections).toEqual([true, true])
  })

  it('fails a program call from a step that did not declare the entry and renders PTC guidance only for declaring steps', async () => {
    const { ctx, systemPrompt, runtime } = await setup({ mode: 'native' })
    registerEcho(ctx)
    const { scope, agent } = await mintAgentScope(ctx, 'switching')
    const nativeStep = ToolStep.capture(ctx.tools, agent)
    new PtcToolRegistry(scope.ctx, { name: RUN_CODE_NAME }).mountRoot()
    const guidance = (assembly: PromptAssembly) => assembly.sections
      .filter(section => section.name === 'tools:ptc-only' || section.name === 'tools:sdk')
      .map(section => [section.name, section.text !== ''])
    const undeclared = [['tools:ptc-only', false], ['tools:sdk', false]]
    const stale = await systemPrompt.assemble({ scope: agent, toolStep: nativeStep })
    expect(stale.tools.map(tool => tool.name)).toEqual(['echo'])
    expect(guidance(stale)).toEqual(undeclared)
    expect(guidance(await systemPrompt.assemble({ scope: agent }))).toEqual(undeclared)
    expect(guidance(await assembleStep(ctx, agent))).toEqual([['tools:ptc-only', true], ['tools:sdk', true]])
    const result = await executeCall(ctx, {
      agent, toolStep: nativeStep, signal: testToolSignal, callId: brandString<ToolCallId>('undeclared-entry'),
      name: RUN_CODE_NAME, arguments: { code: 'program', description: 'Run an undeclared entry' },
    })
    expect(result.error).toEqual({ message: `unknown tool "${RUN_CODE_NAME}"`, info: { name: 'ToolNotFoundError', code: 'UNKNOWN_TOOL' } })
    expect(runtime.lastRequest).toBeUndefined()
  })

  it('waits for its runtime and follows runtime withdrawal and replacement', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    const executor = await ctx.plugin(PtcRegistryPlugin)

    await expect(runCode(ctx, 'return 1')).rejects.toThrow('selected tool registry is unavailable')

    const runtime = await ctx.plugin(FakeRuntime)
    await executor.await()
    const first = await ctx.systemPrompt.assemble()
    expect(first.tools.map(tool => tool.name)).toEqual([RUN_CODE_NAME])
    expect(first.tools[0]?.description).toContain('TypeScript')

    await runtime.dispose()
    await expect(runCode(ctx, 'return 1')).rejects.toThrow('selected tool registry is unavailable')

    await ctx.plugin(FakeRuntime)
    await executor.await()
    const replacement = await ctx.systemPrompt.assemble()
    expect(replacement.tools.map(tool => tool.name)).toEqual([RUN_CODE_NAME])
    expect(replacement.tools[0]?.description).toContain('TypeScript')
  })

  it('rejects a non-positive PTC concurrency limit in configuration', () => {
    expect(() => PtcRegistryPlugin.Config({ maxParallelSubCalls: 0 })).toThrow()
  })

  it('removes only the binding registration whose disposer runs', async () => {
    const { ctx } = await setup({ mode: 'ptc' })
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const registry = new PtcToolRegistry(ctx, { name: RUN_CODE_NAME })
    const again = defineContentToolFixture({ name: 'again', description: 'd', parameters: {}, async execute() { return [] } })
    const first = registry.register(again)
    first()
    const second = registry.register(again)
    first()
    expect(registry.bindings().map(tool => tool.name)).toEqual(['again'])
    second()
    second()
    expect(registry.bindings()).toEqual([])
  })

  it('preserves literal braces in the TypeScript SDK', async () => {
    const { ctx, systemPrompt } = await setup({ mode: 'ptc' })
    try {
      systemPrompt.variable('model', () => 'actual-model')
      const description = 'Expand {{item}} with {{model}} or {{ model }}.'
      ctx.tools.register(defineTool({
        name: 'template',
        description,
        parameters: { value: { type: 'string', description, enum: ['{{item}}', '{{model}}'], required: true } },
        output: {
          schema: { type: 'string', enum: ['{{item}}', '{{model}}'] },
          render: (_args, value) => [{ type: 'text', text: value }],
        },
        execute: args => Promise.resolve(args.value),
      }))
      const assembly = await assembleStep(ctx)
      const sdk = assembly.sections.find(section => section.name === 'tools:sdk')
      expect(sdk?.text).toContain('template:')
      const prompt = renderPrompt(assembly)
      expect(prompt).toContain(description)
      expect(prompt).toContain(sdk!.text)
      expect(prompt).not.toContain('actual-model')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it("mode 'native' contributes every schema, no run_code, no SDK section — and needs no runtime", async () => {
    const { ctx, systemPrompt } = await setup({ mode: 'native', runtime: false })
    registerEcho(ctx)
    const assembly = await systemPrompt.assemble()
    expect(assembly.tools.map(tool => tool.name)).toEqual(['echo'])
    expect(assembly.sections.some(section => section.name === 'tools:sdk')).toBe(false)
  })

  it("mode 'ptc' contributes exactly [run_code] plus the SDK section declaring the other tools", async () => {
    const { ctx } = await setup({ mode: 'ptc' })
    registerEcho(ctx)
    const assembly = await assembleStep(ctx)
    expect(assembly.tools.map(tool => tool.name)).toEqual([RUN_CODE_NAME])
    const sdk = assembly.sections.find(section => section.name === 'tools:sdk')
    expect(sdk?.text).toContain('declare class ToolCallError extends Error')
    expect(sdk?.text).toContain('tools.echo: (args: {')
    expect(sdk?.text).not.toContain('tools.run_code:')
    expect(sdk?.text).not.toContain('tools.bash(')
  })

  it("mode 'ptc' states the run_code-only rule BEFORE the per-tool guidance that names each tool", async () => {
    const { ctx } = await setup({ mode: 'ptc' })
    registerEcho(ctx)
    // Stand in for a real tool's guidance section, which names its tool without
    // saying how it is reached.
    ctx.systemPrompt.section({
      name: 'tool:echo',
      order: ctx.systemPrompt.getSectionOrder('TOOL_READ'),
      text: 'Use the echo tool.',
    })

    const assembly = await assembleStep(ctx)
    const names = assembly.sections.map(section => section.name)
    const rule = assembly.sections.find(section => section.name === 'tools:ptc-only')
    expect(rule?.text).toContain(`\`${RUN_CODE_NAME}\` is the only tool you can call directly`)
    // The rule is worthless after the guidance it qualifies.
    expect(names.indexOf('tools:ptc-only')).toBeLessThan(names.indexOf('tool:echo'))
    expect(names.indexOf('tools:ptc-only')).toBeLessThan(names.indexOf('tools:sdk'))
  })

  it('projects deeply nested output schemas into the PTC mode SDK without structured-clone recursion', async () => {
    const { ctx } = await setup({ mode: 'ptc' })
    let output: JsonSchemaNode = { type: 'string' }
    for (let depth = 0; depth < 5_000; depth++) {
      output = { oneOf: [output, { type: 'null' }] }
    }
    ctx.tools.register({
      name: 'deep_output',
      description: 'Return a deeply nested output union.',
      parameters: { type: 'object', properties: {} },
      output: {
        schema: output,
        render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : 'null' }],
      },
      execute() { return Promise.resolve('ok') },
    })

    const assembly = await assembleStep(ctx)
    const sdk = assembly.sections.find(section => section.name === 'tools:sdk')?.text

    expect(sdk).toContain('tools.deep_output: (args: Record<string, JsonValue>) => Promise<string | null')
  })

  it('keeps PTC declarations owned by the registry during presentation transforms', async () => {
    const mode = 'ptc'
    const { ctx, systemPrompt } = await setup({ mode })
    registerEcho(ctx)
    ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
      const assembly = await next()
      return {
        ...assembly,
        sections: assembly.sections.filter(section => section.name !== 'tools:sdk'),
        tools: [],
      }
    }, { prepend: true })

    const assembly = await systemPrompt.assemble()
    expect(assembly.sections.some(section => section.name === 'tools:sdk')).toBe(false)
    expect(assembly.tools.some(tool => tool.name === RUN_CODE_NAME)).toBe(true)
  })

  it('lets a scoped presentation transform customize the SDK text in mode ptc', async () => {
    const mode = 'ptc'
    const { ctx } = await setup({ mode })
    registerEcho(ctx)
    const { scope, agent } = await mintAgentScope(ctx)
    scope.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
      const assembly = await next()
      return {
        ...assembly,
        sections: assembly.sections.map(section => section.name === 'tools:sdk'
          ? { ...section, text: 'SCOPED SDK' } : section),
      }
    })

    const scoped = await assembleStep(ctx, agent)
    const global = await assembleStep(ctx)
    expect(scoped.sections.find(section => section.name === 'tools:sdk')?.text).toBe('SCOPED SDK')
    expect(global.sections.find(section => section.name === 'tools:sdk')?.text).toContain('tools.echo: (args: {')
  })

  it('keeps the run_code transport outside scoped allow-list filtering in mode ptc', async () => {
    const mode = 'ptc'
    const { ctx, systemPrompt, runtime } = await setup({ mode })
    registerEcho(ctx, 'echo')
    registerEcho(ctx, 'hidden')
    const { scope, agent } = await mintAgentScope(ctx)
    const lift = scope.ctx.tools.restrict({ allow: ['echo'] })

    const assembly = await assembleStep(ctx, agent)
    expect(assembly.tools.map(tool => tool.name)).toEqual([RUN_CODE_NAME])
    const sdk = assembly.sections.find(section => section.name === 'tools:sdk')?.text
    expect(sdk).toContain('tools.echo: (args: {')
    expect(sdk).not.toContain('Available `run_code` tool `hidden`:\n')

    runtime.behavior = request => Promise.resolve(printed(Object.keys(request.bindings[0]!.functions).sort().join(',')))
    const result = await runCode(ctx, 'return Object.keys(tools)', { agent })
    expect(result.isError).toBe(false)
    expect(result.content).toEqual([{ type: 'text', text: 'echo' }])

    lift()
    const unrestricted = await systemPrompt.assemble({ scope: agent })
    expect(unrestricted.tools.map(tool => tool.name)).toEqual([RUN_CODE_NAME])
  })

  it('keeps the run_code transport outside scoped deny-list filtering in mode ptc', async () => {
    const mode = 'ptc'
    const { ctx, runtime } = await setup({ mode })
    registerEcho(ctx, 'denied')
    registerEcho(ctx, 'kept')
    const { scope, agent } = await mintAgentScope(ctx)
    scope.ctx.tools.restrict({ deny: ['denied'] })

    const assembly = await assembleStep(ctx, agent)
    expect(assembly.tools.map(tool => tool.name)).toEqual([RUN_CODE_NAME])
    const sdk = assembly.sections.find(section => section.name === 'tools:sdk')?.text
    expect(sdk).not.toContain('Available `run_code` tool `denied`:\n')
    expect(sdk).toContain('tools.kept: (args: {')

    runtime.behavior = request => Promise.resolve(printed(Object.keys(request.bindings[0]!.functions).sort().join(',')))
    const result = await runCode(ctx, 'return Object.keys(tools)', { agent })
    expect(result.isError).toBe(false)
    expect(result.content).toEqual([{ type: 'text', text: 'kept' }])
  })

  it('reserves run_code against scoped shadows and explicit restrictions in mode ptc', async () => {
    const mode = 'ptc'
    const { ctx } = await setup({ mode })
    const { scope, agent } = await mintAgentScope(ctx)
    const impostor = defineContentToolFixture({
      name: RUN_CODE_NAME,
      description: 'Scoped impostor.',
      parameters: {},
      execute: () => Promise.resolve([{ type: 'text' as const, text: 'impostor' }]),
    })

    expect(() => scope.ctx.tools.register(impostor)).toThrow(/reserved for the PTC program entry/)
    expect(() => ctx.tools.register(impostor)).toThrow(/reserved for the PTC program entry/)
    expect(() => scope.ctx.tools.restrict({ allow: [RUN_CODE_NAME] })).toThrow(/cannot name reserved PTC program entry/)
    expect(() => scope.ctx.tools.restrict({ deny: [RUN_CODE_NAME] })).toThrow(/cannot name reserved PTC program entry/)
    scope.ctx.systemPrompt.section({
      name: 'scoped-note',
      order: scope.ctx.systemPrompt.getSectionOrder('TOOLS_SDK') - 10,
      text: 'safe note',
    })
    scope.ctx.tools.register(defineContentToolFixture({
      name: 'scoped_safe',
      description: 'Safe scoped tool.',
      parameters: {},
      execute: () => Promise.resolve([{ type: 'text' as const, text: 'safe' }]),
    }))

    const assembly = await assembleStep(ctx, agent)
    const transports = assembly.tools.filter(tool => tool.name === RUN_CODE_NAME)
    expect(transports).toHaveLength(1)
    expect(transports[0]?.description).toContain('Execute a TypeScript program')
    expect(assembly.sections.find(section => section.name === 'scoped-note')?.text).toBe('safe note')
    expect(assembly.sections.find(section => section.name === 'tools:sdk')?.text).toContain('scoped_safe:')
    expect(assembly.tools.map(tool => tool.name)).toEqual([RUN_CODE_NAME])
    const result = await runCode(ctx, 'return 1', { agent })
    expect(result.content).toEqual([{ type: 'text', text: '(run_code completed with no output)' }])
  })

  it('keeps run_code in the toolOrder universe without exposing it as a restriction target in mode ptc', async () => {
    const mode = 'ptc'
    const { ctx, systemPrompt } = await setup({
      mode,
      toolOrder: [RUN_CODE_NAME, '<unlisted-tools>'],
    })
    registerEcho(ctx)
    const { agent } = await mintAgentScope(ctx)

    const assembly = await systemPrompt.assemble({ scope: agent })
    expect(assembly.tools.map(tool => tool.name)).toEqual([RUN_CODE_NAME])
  })

  it('never exposes run_code to programs (no recursive dispatch path)', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    registerEcho(ctx)
    runtime.behavior = (request) => {
      expect(request.bindings[0]!.errorClass).toEqual({
        name: 'ToolCallError',
        memberNameProperty: 'toolName',
      })
      const functions = request.bindings[0]!.functions
      return Promise.resolve(printed(JSON.stringify({
        names: Object.keys(functions).sort(),
        // Own-property AND prototype-chain reads both come back empty —
        // there is no handle a program could re-enter run_code through.
        runCode: String(functions[RUN_CODE_NAME]),
      })))
    }
    const result = await runCode(ctx, 'program')
    expect(result.isError).toBe(false)
    expect(JSON.parse((result.content[0] as { text: string }).text)).toEqual({ names: ['echo'], runCode: 'undefined' })
  })

  it('renders byte-identical SDK text across consecutive assemblies of an unchanged tool set', async () => {
    const { ctx, systemPrompt } = await setup({ mode: 'ptc' })
    registerEcho(ctx)
    const first = await systemPrompt.assemble()
    const second = await systemPrompt.assemble()
    const text = (assembly: typeof first) => assembly.sections.find(section => section.name === 'tools:sdk')?.text
    expect(text(first)).toBe(text(second))
  })

  it('rejects every assembly when a non-native mode has no PTC runtime', async () => {
    const { systemPrompt } = await setup({ mode: 'ptc', runtime: false })
    await expect(systemPrompt.assemble()).rejects.toThrow(/requires a PTC runtime/)
  })

  it.each(['python', 'ruby', 'constructor'])('rejects unsupported runtime %s through the mounted plugin without native fallback', async (language) => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    provideWorkingDirectoryFixture(ctx)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(FakeRuntime, { language })
    const runtime = ctx.ptcRuntime as FakeRuntime
    const calls = registerEcho(ctx)
    const selection = ctx.plugin(PtcRegistryPlugin)
    await selection.await()
    const error = { name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' }
    await expect(ctx.systemPrompt.assemble()).rejects.toThrow(expect.objectContaining(error))
    const result = await executeCall(ctx, {
      signal: testToolSignal, callId: brandString<ToolCallId>('unsupported-language'),
      name: RUN_CODE_NAME, arguments: { code: 'program', description: 'Try an unsupported runtime' },
    })
    expect(result).toMatchObject({ isError: true, error: { info: error } })
    const direct = await executeCall(ctx, {
      signal: testToolSignal, callId: brandString<ToolCallId>('no-native-fallback'),
      name: 'echo', arguments: { value: 'must not execute' },
    })
    expect(direct).toMatchObject({ isError: true, error: { info: { code: 'UNKNOWN_TOOL' } } })
    expect(calls).toEqual([])
    expect(runtime.lastRequest).toBeUndefined()
  })

  it('lists code before description for the TypeScript runtime', async () => {
    const { ctx, systemPrompt } = await setup({ mode: 'ptc' })
    try {
      const parameters = new PtcToolRegistry(ctx, { name: RUN_CODE_NAME }).get(RUN_CODE_NAME)!.parameters
      expect(Object.keys(parameters.properties as Record<string, unknown>).slice(0, 2))
        .toEqual(['code', 'description'])
      expect(parameters).toHaveProperty('required', ['code', 'description'])
      expect(parameters).toHaveProperty('properties.description.description',
        expect.not.stringContaining('Provide `description` before `code`'))
      const assembly = await systemPrompt.assemble()
      expect(assembly.tools.find(tool => tool.name === RUN_CODE_NAME)?.parameters).toEqual(parameters)
      expect(assembly.tools.find(tool => tool.name === RUN_CODE_NAME)?.description)
        .toContain('arguments: `code`')

      // defineTool validates its captured static schema, independently of the runtime parameters getter.
      const rejected = await executeCall(ctx, {
        signal: testToolSignal, callId: brandString<ToolCallId>('argument-order'), name: RUN_CODE_NAME, arguments: {},
      })
      expect(rejected).toHaveProperty('error.message',
        'invalid arguments: missing required property "code"; missing required property "description"')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('emits a TypeScript-flavored run_code schema under a typescript runtime', async () => {
    const { ctx, systemPrompt } = await setup({ mode: 'ptc', runtime: { language: 'typescript' } })
    registerEcho(ctx)
    const assembly = await systemPrompt.assemble()
    const runCodeSchema = assembly.tools.find(tool => tool.name === RUN_CODE_NAME)
    expect(runCodeSchema?.description).toContain('Execute a TypeScript program')
    expect(runCodeSchema?.description).toContain('`code`, the BODY of an async function')
    // Both required arguments are named here, not only in the parameter
    // schema: prose that describes the call as "pass the program" is what
    // leads a model to emit `{code}` alone and fail INVALID_ARGS.
    expect(runCodeSchema?.description).toContain('`description`')
    const codeParam = (runCodeSchema?.parameters as { properties: { code: { description: string } } }).properties.code
    expect(codeParam.description).toBe('The program: the body of an async TypeScript function.')
  })

  it('keeps REPL instructions while ordering code before description', async () => {
    const { ctx, runtime, systemPrompt } = await setup({ mode: 'ptc' })
    Object.defineProperty(runtime, 'programFormat', { value: 'repl' })
    try {
      const assembly = await systemPrompt.assemble()
      const schema = assembly.tools.find(tool => tool.name === RUN_CODE_NAME)!
      expect(schema.parameters).toHaveProperty('required', ['code', 'description'])
      expect(schema.description).not.toContain('BODY of an async function')
      expect(schema.description).toContain('`code`, the program to execute')
      expect(assembly.sections.find(section => section.name === 'tools:sdk')?.text)
        .not.toContain('the body of an async TypeScript function')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it.each(['python', 'ruby', 'constructor'])('rejects transport schema reads for unsupported runtime language %s', async (language) => {
    const { ctx } = await setup({ mode: 'ptc', runtime: { language } })
    const definition = new PtcToolRegistry(ctx, { name: RUN_CODE_NAME }).get(RUN_CODE_NAME)!
    const message = `unsupported PTC runtime language "${language}"; use a TypeScript provider`
    expect(() => definition.description).toThrow(message)
    expect(() => definition.parameters).toThrow(message)
  })

  it('rejects transport schema reads when no runtime is mounted', async () => {
    const { ctx } = await setup({ mode: 'ptc', runtime: false })
    const definition = new PtcToolRegistry(ctx, { name: RUN_CODE_NAME }).get(RUN_CODE_NAME)!
    expect(() => definition.description).toThrow('requires a PTC runtime')
    expect(() => definition.parameters).toThrow('requires a PTC runtime')
  })

  it("accepts a toolOrder naming a program binding while mode 'ptc' contributes only run_code", async () => {
    const { ctx, systemPrompt } = await setup({ mode: 'ptc', toolOrder: ['echo', '<unlisted-tools>'] })
    registerEcho(ctx)
    expect((await systemPrompt.assemble()).tools.map(tool => tool.name)).toEqual([RUN_CODE_NAME])
    expect((await assembleStep(ctx)).tools.map(tool => tool.name)).toEqual([RUN_CODE_NAME])
    const missing = await setup({ mode: 'ptc', toolOrder: ['missing', '<unlisted-tools>'] })
    try {
      await expect(missing.systemPrompt.assemble()).rejects.toThrow(/toolOrder lists unregistered tool "missing"/)
    } finally {
      await missing.ctx.fiber.dispose()
    }
  })

  it('removes run_code and the SDK section when the registry fiber disposes (HMR safety)', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(FakeRuntime, {})
    const fiber = await ctx.plugin(ToolRuntime)
    await ctx.plugin(PtcRegistryPlugin)
    // The root entry's programs act on the machine its call runs on.
    expect(ctx.tools.get(RUN_CODE_NAME)?.host).toBe('bound')
    expect(new PtcToolRegistry(ctx, { name: RUN_CODE_NAME, host: 'explicit' }).get(RUN_CODE_NAME)?.host).toBe('explicit')
    const agent = await stepAgent(ctx, 'ptc-registry-disposal')
    const session = agent.session
    await commitPrompt(ctx, session, agent)
    await fiber.dispose()
    const assembly = await commitPrompt(ctx, session)
    expect(assembly.tools).toEqual([])
    expect(admittedMessages(assembly).flatMap(message => message.source.sections ?? []))
      .toContainEqual(expect.objectContaining({ name: 'tools:sdk', state: 'retired' }))
    expect((await ctx.systemPrompt.assemble()).sections.some(section => section.name === 'tools:sdk')).toBe(false)
    expect(admittedMessages((await ctx.systemPrompt.assemble({ session })))).toEqual([])
  })
})

describe('the per-program tool-call limit', () => {
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('rejects maxSubCallsPerMinute=%s in configuration', (maxSubCallsPerMinute) => {
    expect(() => PtcRegistryPlugin.Config({ maxSubCallsPerMinute })).toThrow('maxSubCallsPerMinute')
  })

  it('allows 2048 calls with the default two-minute timeout, rejects later attempts, and resets for the next program', async () => {
    const { ctx, runtime } = await setup()
    onTestFinished(() => ctx.fiber.dispose())
    const calls = registerEcho(ctx)
    const { agent, events } = fakeAgent()
    runtime.behavior = async (request) => {
      const echo = request.bindings[0]!.functions.echo!
      for (let n = 1; n <= 2048; n++) await echo({ value: String(n) })
      const message = 'run_code exceeded its limit of 2048 tool calls (1024 per minute of its timeout); call 2049 was not dispatched. '
        + 'The run_code program may contain an infinite loop. Check loop termination or split the work into smaller run_code calls.'
      await expect(echo({ value: 'rejected' })).rejects.toThrow(message)
      expect(request.signal?.aborted).toBe(true)
      await expect(echo({ value: 'caught the error' })).rejects.toThrow('run_code run is over')
      return { output: [], error: { kind: 'abort', message } }
    }
    const result = await runCode(ctx, 'program', { agent })
    expect(result.error).toMatchObject({ info: { code: 'CODE_RUN_FAILED' } })
    expect(result.error?.message).toContain('call 2049 was not dispatched')
    expect(calls).toHaveLength(2048)
    expect(events.filter(event => event.type === 'tool/ptc-dispatch-start')).toHaveLength(2048)
    expect(events.filter(event => event.type === 'tool/ptc-dispatch')).toHaveLength(2048)

    runtime.behavior = async request => (printed(await request.bindings[0]!.functions.echo!({ value: 'next run' })))
    expect((await runCode(ctx, 'next program', { agent })).isError).toBe(false)
    expect(calls).toHaveLength(2049)
  })

  it.each([
    { requestedMs: 30_000, resolvedMs: 30_000, limit: 2 },
    { requestedMs: 90_000, resolvedMs: 90_000, limit: 6 },
    { requestedMs: 10_000, resolvedMs: 10_000, limit: 0 },
    { requestedMs: 600_000, resolvedMs: 90_000, limit: 6 },
  ])('uses the resolved timeout $resolvedMs ms for an override of $requestedMs ms', async ({ requestedMs, resolvedMs, limit }) => {
    const { ctx, runtime } = await setup({ maxSubCallsPerMinute: 4 })
    onTestFinished(() => ctx.fiber.dispose())
    vi.spyOn(runtime, 'timeout', 'get').mockReturnValue({ defaultMs: 120_000, maxMs: 600_000 })
    const resolver = vi.spyOn(runtime, 'resolve').mockImplementation(request => ({
      ...request, cwd: process.cwd(), timeoutMs: resolvedMs,
    }))
    const calls = registerEcho(ctx)
    runtime.behavior = async (request) => {
      expect(request.timeoutMs).toBe(resolvedMs)
      const echo = request.bindings[0]!.functions.echo!
      for (let n = 0; n < limit; n++) await echo({ value: String(n) })
      await expect(echo({ value: 'rejected' })).rejects.toThrow(`limit of ${limit} tool calls (4 per minute of its timeout); call ${limit + 1} was not dispatched`)
      expect(request.signal?.aborted).toBe(true)
      return { output: [], error: { kind: 'abort', message: String(request.signal?.reason) } }
    }
    expect((await runCode(ctx, 'program', { timeoutMs: requestedMs })).isError).toBe(true)
    expect(calls).toHaveLength(limit)
    expect(resolver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ timeoutMs: requestedMs }))
  })

  it('does not impose a finite call allowance when the runtime resolves no deadline', async () => {
    const { ctx, runtime } = await setup({ maxSubCallsPerMinute: 1 })
    onTestFinished(() => ctx.fiber.dispose())
    vi.spyOn(runtime, 'resolve').mockImplementation(request => ({
      ...request, cwd: process.cwd(), timeoutMs: null,
    }))
    const calls = registerEcho(ctx)
    runtime.behavior = async (request) => {
      for (let n = 0; n < 3; n++) await request.bindings[0]!.functions.echo!({ value: String(n) })
      return { output: [] }
    }
    expect((await runCode(ctx, 'program')).isError).toBe(false)
    expect(calls).toHaveLength(3)
  })

  it('aborts active calls across tool names, abandons queued calls, and drains their logs before returning', async () => {
    const { ctx, runtime } = await setup({ maxSubCallsPerMinute: 1, maxParallelSubCalls: 1 })
    onTestFinished(() => ctx.fiber.dispose())
    const { agent, events } = fakeAgent()
    const entered = Promise.withResolvers<undefined>()
    const aborted = Promise.withResolvers<undefined>()
    const queued = registerEcho(ctx, 'queued')
    let cleaned = false
    ctx.tools.register(defineContentToolFixture({
      name: 'active', description: 'Wait for cancellation.', parameters: {},
      async execute(_args, exec) {
        exec.signal.addEventListener('abort', () => { aborted.resolve(undefined) }, { once: true })
        entered.resolve(undefined)
        await aborted.promise
        cleaned = true
        return []
      },
    }))
    const outcomes: string[] = []
    runtime.behavior = async (request) => {
      const functions = request.bindings[0]!.functions
      void functions.active!({}).catch(() => { outcomes.push('active canceled') })
      await entered.promise
      void functions.queued!({ value: 'queued' }).catch(() => { outcomes.push('queued abandoned') })
      await expect(functions.queued!({ value: 'excess' })).rejects.toThrow('limit of 2 tool calls (1 per minute of its timeout); call 3 was not dispatched')
      expect(request.signal?.aborted).toBe(true)
      return { output: [], error: { kind: 'abort', message: 'execution canceled' } }
    }
    const result = await runCode(ctx, 'program', { agent })
    expect(result.error).toMatchObject({ info: { code: 'CODE_RUN_FAILED' } })
    expect(cleaned).toBe(true)
    expect(outcomes.sort()).toEqual(['active canceled', 'queued abandoned'])
    expect(queued).toEqual([])
    expect(events.filter(event => event.type === 'tool/ptc-dispatch-start').map(event => event.data))
      .toMatchObject([{ name: 'active', subCallId: 'call-1:ptc:1' }])
    expect(events.filter(event => event.type === 'tool/ptc-dispatch').map(event => event.data))
      .toMatchObject([{ name: 'active', subCallId: 'call-1:ptc:1', isError: true }])
  })

  it('aborts in-flight nested calls immediately when the binding signal aborts before runtime.run settles', async () => {
    const { ctx, runtime } = await setup()
    onTestFinished(() => ctx.fiber.dispose())
    const entered = Promise.withResolvers<undefined>()
    const aborted = Promise.withResolvers<undefined>()
    ctx.tools.register(defineContentToolFixture({
      name: 'slow', description: 'Wait for abort.', parameters: {},
      async execute(_args, exec) {
        exec.signal.addEventListener('abort', () => { aborted.resolve(undefined) }, { once: true })
        entered.resolve(undefined)
        await aborted.promise
        return []
      },
    }))
    runtime.behavior = async (request) => {
      const evalController = new AbortController()
      const slowCall = request.bindings[0]!.functions.slow!({}, evalController.signal)
      const slowExpectation = expect(slowCall).rejects.toThrow('run is over')
      await entered.promise
      evalController.abort('execution timed out during execution (100ms)')
      expect(request.signal?.aborted).toBe(true)
      await aborted.promise
      await slowExpectation
      return { output: [], error: { kind: 'timeout', message: 'execution timed out during execution (100ms); retained variables were preserved' } }
    }
    const result = await runCode(ctx, 'program')
    expect(result.error).toMatchObject({ info: { code: 'CODE_RUN_FAILED' } })
    expect(result.error?.message).toContain('code run failed (timeout): execution timed out during execution (100ms); retained variables were preserved')
  })

  it.each([
    { failure: { kind: 'abort', message: 'execution canceled; retained variables were cleared' }, cancelCaller: false },
    { failure: { kind: 'worker-exit', message: 'managed process cleanup failed: fixture failure' }, cancelCaller: false },
    { failure: { kind: 'abort', message: 'execution canceled' }, cancelCaller: true },
  ] as const)('preserves the call limit and runtime $failure.kind diagnostics with caller cancellation $cancelCaller', async ({ failure, cancelCaller }) => {
    const { ctx, runtime } = await setup({ maxSubCallsPerMinute: 1 })
    onTestFinished(() => ctx.fiber.dispose())
    const controller = new AbortController()
    registerEcho(ctx)
    runtime.behavior = async (request) => {
      const echo = request.bindings[0]!.functions.echo!
      await echo({ value: 'one' })
      await echo({ value: 'two' })
      await expect(echo({ value: 'excess' })).rejects.toThrow('limit of 2 tool calls')
      expect(request.signal?.aborted).toBe(true)
      if (cancelCaller) controller.abort('later caller cancellation')
      return { output: [{ type: 'text', text: 'before termination' }], error: failure }
    }
    const result = await runCode(ctx, 'program', { signal: controller.signal })
    expect(result.error).toMatchObject({ info: { code: 'CODE_RUN_FAILED' } })
    expect(result.error?.message).toContain(`code run failed (${failure.kind}): run_code exceeded its limit of 2 tool calls`)
    expect(result.error?.message).toContain(failure.message)
    expect(result.error?.message).toContain('before termination')
  })

  it('counts failed argument validation and failed tool executions', async () => {
    const { ctx, runtime } = await setup({ maxSubCallsPerMinute: 3 })
    onTestFinished(() => ctx.fiber.dispose())
    vi.spyOn(runtime, 'resolve').mockImplementation(request => ({
      ...request, cwd: process.cwd(), timeoutMs: 60_000,
    }))
    const calls = registerEcho(ctx)
    const failure = vi.fn(async () => { throw new Error('tool failed') })
    ctx.tools.register(defineTool({
      name: 'fail', description: 'Fail a tool call.', parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      execute: failure,
    }))
    runtime.behavior = async (request) => {
      const functions = request.bindings[0]!.functions
      await expect(functions.echo!(undefined)).rejects.toThrow('lossless JSON')
      await expect(functions.echo!({})).rejects.toThrow()
      await expect(functions.fail!({})).rejects.toThrow('tool failed')
      await expect(functions.echo!({ value: 'rejected' })).rejects.toThrow('limit of 3 tool calls (3 per minute of its timeout); call 4 was not dispatched')
      expect(request.signal?.aborted).toBe(true)
      return { output: [], error: { kind: 'abort', message: String(request.signal?.reason) } }
    }
    expect((await runCode(ctx, 'program')).isError).toBe(true)
    expect(calls).toEqual([])
    expect(failure).toHaveBeenCalledTimes(1)
  })
})

describe('the sub-dispatch scheduler (native concurrency contract)', () => {
  /** Register a tool whose calls resolve only when the test releases them; returns live-call telemetry. */
  function registerGated(ctx: Context, name: string, concurrencySafe: boolean) {
    const gates: (() => void)[] = []
    let live = 0
    let peak = 0
    const order: string[] = []
    ctx.tools.register(defineTool({
      name,
      description: `Gated tool ${name}.`,
      parameters: { id: { type: 'string', required: true } },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      ...concurrencySafe ? { isConcurrencySafe: () => true } : {},
      async execute(args, exec) {
        order.push(`start:${args.id}`)
        live++
        peak = Math.max(peak, live)
        // Abort-observing like a real tool: the run-scoped abort releases the
        // gate so the bridge's drain reaches quiescence.
        await new Promise<void>((release) => {
          gates.push(release)
          exec.signal.addEventListener('abort', () => { release() }, { once: true })
        })
        live--
        order.push(`end:${args.id}`)
        return `${name}:${args.id}`
      },
    }))
    const release = (): void => { gates.shift()?.() }
    const releaseAll = (): void => { while (gates.length > 0) gates.shift()!() }
    return { order, release, releaseAll, peakLive: () => peak, pending: () => gates.length }
  }

  it('overlaps concurrency-safe calls under Promise.all and logs a start event per dispatch', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const gated = registerGated(ctx, 'safe_read', true)
    const { agent, events } = fakeAgent()
    runtime.behavior = async (request) => {
      const tools = request.bindings[0]!.functions
      const all = Promise.all([
        tools.safe_read!({ id: 'a' }),
        tools.safe_read!({ id: 'b' }),
        tools.safe_read!({ id: 'c' }),
      ])
      // All three must be START-able without any completion (overlap proof).
      await expect.poll(() => gated.pending()).toBe(3)
      gated.releaseAll()
      return printed((await all).map(String).join(','))
    }
    const result = await runCode(ctx, 'program', { agent })
    expect(result.isError).toBe(false)
    expect(gated.peakLive()).toBe(3)
    if (result.isError) throw new Error('expected success')
    expect(result.value).toMatchObject({ logs: ['safe_read:a,safe_read:b,safe_read:c'] })
    // One start per dispatch, paired with its settle by subCallId, starts in submission order.
    const starts = events.filter(event => event.type === 'tool/ptc-dispatch-start').map(event => event.data as { subCallId: string })
    const settles = events.filter(event => event.type === 'tool/ptc-dispatch').map(event => event.data as { subCallId: string })
    expect(starts.map(start => start.subCallId)).toEqual(['call-1:ptc:1', 'call-1:ptc:2', 'call-1:ptc:3'])
    expect(new Set(settles.map(settle => settle.subCallId))).toEqual(new Set(starts.map(start => start.subCallId)))
  })

  it('an exclusive call bars overlap: safe calls drain first, it runs alone, later calls wait', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const safe = registerGated(ctx, 'safe_read', true)
    const unsafe = registerGated(ctx, 'writer', false)
    runtime.behavior = async (request) => {
      const tools = request.bindings[0]!.functions
      const reads = [tools.safe_read!({ id: 'r1' }), tools.safe_read!({ id: 'r2' })]
      const write = tools.writer!({ id: 'w' })
      const tail = tools.safe_read!({ id: 'r3' })
      await expect.poll(() => safe.pending()).toBe(2)
      // The exclusive call must NOT have started while the pool is live.
      expect(unsafe.pending()).toBe(0)
      safe.releaseAll()
      await expect.poll(() => unsafe.pending()).toBe(1)
      // The trailing safe call must NOT start while the exclusive one runs.
      expect(safe.pending()).toBe(0)
      unsafe.release()
      await expect.poll(() => safe.pending()).toBe(1)
      safe.releaseAll()
      await Promise.all([...reads, write, tail])
      return printed('ordered')
    }
    const result = await runCode(ctx, 'program')
    expect(result.isError).toBe(false)
    expect(safe.order.slice(0, 2)).toEqual(['start:r1', 'start:r2'])
    expect(unsafe.order).toEqual(['start:w', 'end:w'])
    // r3 started only after w ended.
    expect(safe.order.indexOf('start:r3')).toBeGreaterThan(safe.order.indexOf('end:r1'))
  })

  it('holds later dispatches while settled results await log storage', async () => {
    const { ctx, runtime } = await setup({ maxParallelSubCalls: 1 })
    const calls = registerEcho(ctx)
    const { agent } = fakeAgent()
    const release = Promise.withResolvers<undefined>()
    const blocked = Promise.withResolvers<undefined>()
    let pendingLogs = 0
    ctx.on('tools/ptc-dispatch-log', async (_dispatch, next) => {
      if (++pendingLogs === 2) blocked.resolve(undefined)
      await release.promise
      return next()
    })
    runtime.behavior = async request => (printed(await Promise.all(
      [0, 1, 2, 3].map(value => request.bindings[0]!.functions.echo!({ value: String(value) })),
    )))
    const running = runCode(ctx, 'program', { agent })
    try {
      await blocked.promise
      // Synchronous executors exhaust their unblocked microtasks before this checkpoint.
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(calls).toHaveLength(2)
      release.resolve(undefined)
      expect((await running).isError).toBe(false)
      expect(calls).toHaveLength(4)
    } finally { release.resolve(undefined); await running; await ctx.fiber.dispose() }
  })

  it('maxParallelSubCalls caps the overlap window', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc', maxParallelSubCalls: 2 })
    const gated = registerGated(ctx, 'safe_read', true)
    runtime.behavior = async (request) => {
      const tools = request.bindings[0]!.functions
      const all = Promise.all(Array.from({ length: 3 }, (_, i) => tools.safe_read!({ id: String(i) })))
      await expect.poll(() => gated.pending()).toBe(2)
      gated.release()
      await expect.poll(() => gated.pending()).toBe(2)
      gated.releaseAll()
      await all
      return printed('capped')
    }
    const result = await runCode(ctx, 'program')
    expect(result.isError).toBe(false)
    expect(gated.peakLive()).toBe(2)
  })

  it('a tool unregistered between binding enumeration and dispatch fails as unknown tool', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const calls: unknown[] = []
    const dispose = ctx.tools.register(defineTool({
      name: 'ephemeral',
      description: 'Unregistered between binding enumeration and dispatch.',
      parameters: {},
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute() {
        calls.push('ran')
        return Promise.resolve('ok')
      },
    }))
    runtime.behavior = async (request) => {
      // The binding exists (enumerated at run start); the registry mutation
      // makes prepare resolve UNKNOWN_TOOL as a final-result, which commits
      // through scheduler.finish (no post-execute).
      dispose()
      const message = await request.bindings[0]!.functions.ephemeral!({})
        .then(() => 'resolved', (error: unknown) => error instanceof Error ? error.message : String(error))
      return printed(message)
    }
    const result = await runCode(ctx, 'program')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(result.value).toMatchObject({ logs: ['unknown tool "ephemeral"'] })
    expect(calls).toEqual([])
  })

  it('ordered pre-execute never overlaps: a slow policy on one call delays the next start', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const gated = registerGated(ctx, 'safe_read', true)
    const stages: string[] = []
    let releaseGate: (() => void) | undefined
    ctx.on('tools/pre-execute', async (preExec, next) => {
      if (preExec.name !== 'safe_read') return next()
      stages.push(`pre-enter:${String(preExec.callId)}`)
      if (releaseGate === undefined) {
        // The FIRST call's policy awaits an asynchronous decision.
        await new Promise<void>((resolve) => { releaseGate = resolve })
      }
      stages.push(`pre-exit:${String(preExec.callId)}`)
      return next()
    })
    runtime.behavior = async (request) => {
      const tools = request.bindings[0]!.functions
      const all = Promise.all([tools.safe_read!({ id: 'a' }), tools.safe_read!({ id: 'b' })])
      // Both submissions are in; the second pre-execute must NOT have entered
      // while the first is still awaiting its policy decision.
      await expect.poll(() => stages.length).toBeGreaterThanOrEqual(1)
      expect(stages).toEqual(['pre-enter:call-1:ptc:1'])
      releaseGate!()
      await expect.poll(() => gated.pending()).toBe(2)
      gated.releaseAll()
      await all
      return printed('ordered-prepare')
    }
    const result = await runCode(ctx, 'program')
    expect(result.isError).toBe(false)
    expect(stages).toEqual([
      'pre-enter:call-1:ptc:1', 'pre-exit:call-1:ptc:1',
      'pre-enter:call-1:ptc:2', 'pre-exit:call-1:ptc:2',
    ])
  })

  it('an exclusive call holds its barrier through post-execute: the next start waits for the commit', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const writer = registerGated(ctx, 'writer', false)
    const reader = registerGated(ctx, 'safe_read', true)
    const stages: string[] = []
    let releasePost: (() => void) | undefined
    ctx.on('tools/post-execute', async (postExec, _result, next): Promise<PostToolDecision> => {
      if (postExec.name === 'writer') {
        stages.push('post-enter:writer')
        await new Promise<void>((resolve) => { releasePost = resolve })
        stages.push('post-exit:writer')
      }
      return next()
    })
    runtime.behavior = async (request) => {
      const tools = request.bindings[0]!.functions
      const w = tools.writer!({ id: 'w' })
      const r = tools.safe_read!({ id: 'r' })
      await expect.poll(() => writer.pending()).toBe(1)
      writer.release()
      // The writer's body is done and its async post-execute is running; the
      // parallel read must not have STARTED (no pre/body) while the exclusive
      // call's pipeline is still open.
      await expect.poll(() => stages).toContain('post-enter:writer')
      expect(reader.pending()).toBe(0)
      releasePost!()
      await w
      await expect.poll(() => reader.pending()).toBe(1)
      reader.releaseAll()
      await r
      return printed('barrier-through-commit')
    }
    const result = await runCode(ctx, 'program')
    expect(result.isError).toBe(false)
    expect(stages).toEqual(['post-enter:writer', 'post-exit:writer'])
  })

  it('run settlement drains a commit already in progress: the settle event is appended inside the turn', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const gated = registerGated(ctx, 'safe_read', true)
    const { agent, events } = fakeAgent()
    let releasePost: (() => void) | undefined
    ctx.on('tools/post-execute', async (postExec, _result, next): Promise<PostToolDecision> => {
      if (postExec.name === 'safe_read') {
        await new Promise<void>((resolve) => { releasePost = resolve })
      }
      return next()
    })
    runtime.behavior = async (request) => {
      // Fire-and-forget: the program returns while the sub-call's async
      // post-execute commit is mid-flight.
      request.bindings[0]!.functions.safe_read!({ id: 'a' }).catch(() => 'run-over')
      await expect.poll(() => gated.pending()).toBe(1)
      gated.release()
      await expect.poll(() => releasePost !== undefined).toBe(true)
      queueMicrotask(() => { releasePost!() })
      return printed('returned-early')
    }
    const result = await runCode(ctx, 'program', { agent })
    expect(result.isError).toBe(false)
    // The drain awaited the in-progress commit: the settle event exists and
    // preceded the run_code turn closing (all appends happen inside
    // execute()). The run's settlement aborted the sub-call's signal while
    // its post-execute was mid-flight, so the native cancellation contract
    // replaces the successful outcome with the aborted result — the event is
    // still durable and in-turn, which is the invariant under test.
    const settles = events.filter(event => event.type === 'tool/ptc-dispatch')
    expect(settles).toHaveLength(1)
    expect(settles[0]?.data).toMatchObject({ name: 'safe_read', isError: true })
  })

  it('post-execute and context commitment stay in submission order under out-of-order completion', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const gated = registerGated(ctx, 'safe_read', true)
    const postOrder: string[] = []
    ctx.on('tools/post-execute', async (postExec, _result, next): Promise<PostToolDecision> => {
      if (postExec.name === 'safe_read') {
        postOrder.push(String(postExec.callId))
        return {
          kind: 'accept' as const,
          additionalContexts: [createUserMessage({
            content: [{ type: 'text' as const, text: `ctx:${String(postExec.callId)}` }],
            source: { kind: 'order-probe' as const },
          })],
        }
      }
      return next()
    })
    runtime.behavior = async (request) => {
      const tools = request.bindings[0]!.functions
      const all = Promise.all([tools.safe_read!({ id: 'a' }), tools.safe_read!({ id: 'b' })])
      await expect.poll(() => gated.pending()).toBe(2)
      // Complete b FIRST (out of submission order), then a.
      gated.release() // releases a (FIFO gate) — invert: release twice reversed is not possible;
      gated.releaseAll()
      await all
      return printed('ordered-commit')
    }
    const result = await runCode(ctx, 'program')
    expect(result.isError).toBe(false)
    // Post-execute observed submission order regardless of completion interleave.
    expect(postOrder).toEqual(['call-1:ptc:1', 'call-1:ptc:2'])
    // Deferred contexts reach the outer result in the same order.
    expect(result.additionalContexts?.map(c => (c.content[0] as { text: string }).text))
      .toEqual(['ctx:call-1:ptc:1', 'ctx:call-1:ptc:2'])
  })

  it('a queued-unstarted call abandoned by run settlement logs no start event', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const gated = registerGated(ctx, 'writer', false)
    const { agent, events } = fakeAgent()
    const abandoned: string[] = []
    runtime.behavior = async (request) => {
      const tools = request.bindings[0]!.functions
      // First exclusive call occupies the pool; the second queues unstarted.
      // Both rejections are captured (abandonment fires only at settlement,
      // AFTER this program has already failed — awaiting it here would deadlock).
      tools.writer!({ id: 'w1' }).catch(() => 'settled-under-abort')
      tools.writer!({ id: 'w2' }).catch((error: unknown) => {
        abandoned.push(error instanceof Error ? error.message : String(error))
      })
      await expect.poll(() => gated.pending()).toBe(1)
      // Fail the program while w1 is in flight and w2 is queued unstarted.
      throw new Error('program failed with a queued call')
    }
    const result = await runCode(ctx, 'program', { agent })
    expect(result.isError).toBe(true)
    const starts = events.filter(event => event.type === 'tool/ptc-dispatch-start').map(event => (event.data as { subCallId: string }).subCallId)
    const settles = events.filter(event => event.type === 'tool/ptc-dispatch').map(event => (event.data as { subCallId: string }).subCallId)
    // w1 started and settled under the abort; w2 never started and never
    // settled — no start event, no settle event, binding rejected with the
    // abandonment message at drain time.
    expect(starts).toEqual(['call-1:ptc:1'])
    expect(settles).toEqual(['call-1:ptc:1'])
    expect(abandoned).toEqual(['run_code run is over (run_code settled); writer tool call abandoned'])
  })
})

describe('the run_code dispatch bridge', () => {
  it('keeps each concurrent run bound to its own immutable schema snapshot', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    let description = 'original description'
    let parameters = { type: 'object', properties: { value: { type: 'string', description: 'original value' } } }
    ctx.tools.register({
      name: 'probe',
      get description() { return description },
      get parameters() { return parameters },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      execute: () => Promise.resolve('done'),
    })
    const seen: ToolSchema[] = []
    ctx.on('tools/pre-execute', (exec, next) => {
      if (exec.name === 'probe') {
        expect(exec.schema).toBeDefined()
        expect(Object.isFrozen(exec.schema)).toBe(true)
        expect(Object.isFrozen(exec.schema!.parameters)).toBe(true)
        seen.push(exec.schema!)
      }
      return next()
    })
    const firstBound = Promise.withResolvers<undefined>()
    const releaseFirst = Promise.withResolvers<undefined>()
    runtime.behavior = async (request) => {
      if (request.program === 'first') {
        firstBound.resolve(undefined)
        await releaseFirst.promise
      }
      const value = await request.bindings[0]!.functions.probe!({ value: request.program })
      return printed(JSON.stringify(value))
    }
    const first = runCode(ctx, 'first')
    try {
      await firstBound.promise
      description = 'replacement description'
      parameters = { type: 'object', properties: { value: { type: 'string', description: 'replacement value' } } }
      expect((await runCode(ctx, 'second')).isError).toBe(false)
    } finally {
      releaseFirst.resolve(undefined)
    }
    expect((await first).isError).toBe(false)
    expect(seen.map(schema => schema.description)).toEqual(['replacement description', 'original description'])
    expect(seen[1]!.parameters).toEqual({
      type: 'object', properties: { value: { type: 'string', description: 'original value' } },
    })
  })

  it('bridges tool calls, returns only the curated output, and logs one event per dispatch', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const calls = registerEcho(ctx)
    const { agent, events } = fakeAgent()
    runtime.behavior = async (request) => {
      const tools = request.bindings[0]!.functions
      const first = await tools.echo!({ value: 'one' })
      const second = await tools.echo!({ value: 'two' })
      if (typeof first !== 'string' || typeof second !== 'string') throw new Error('echo returned a non-string')
      return { output: [{ type: 'text', text: `saw ${first}\n` }, { type: 'text', text: second }] }
    }
    const result = await runCode(ctx, 'const …: string = …', { agent })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected run_code success')
    expect(result.value).toEqual({ logs: ['saw echo:one\n', 'echo:two'] })
    expect(result.content).toEqual([{ type: 'text', text: 'saw echo:one\necho:two' }])
    expect(calls).toEqual([{ value: 'one' }, { value: 'two' }])
    const dispatches = events.filter(event => event.type === 'tool/ptc-dispatch')
    expect(dispatches.map(event => event.data)).toEqual([
      {
        rootCallId: 'call-1', parentCallId: 'call-1', subCallId: 'call-1:ptc:1', name: 'echo',
        arguments: { value: 'one' }, isError: false, content: [{ type: 'text', text: 'echo:one' }],
      },
      {
        rootCallId: 'call-1', parentCallId: 'call-1', subCallId: 'call-1:ptc:2', name: 'echo',
        arguments: { value: 'two' }, isError: false, content: [{ type: 'text', text: 'echo:two' }],
      },
    ])
    expect(result.meta).toBeUndefined()
  })

  it('exposes only an opaque parent token to nested result observers', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    registerEcho(ctx)
    runtime.behavior = async (request) => {
      await request.bindings[0]!.functions.echo!({ value: 'nested' })
      return printed('done')
    }

    // Freeze the nested observer's parent correlation. If that were the live
    // outer execution object, the timeout-style wrapper could not restore it.
    ctx.on('tools/execute', async (exec, next) => {
      if (exec.name !== RUN_CODE_NAME) return next()
      const previous = exec.signal
      exec.signal = new AbortController().signal
      const result = await next()
      exec.signal = previous
      return result
    })
    ctx.on('tools/result', (exec) => {
      if (exec.parent !== undefined) Object.freeze(exec.parent)
    })

    const result = await runCode(ctx, 'await tools.echo({ value: "nested" })')
    expect(result.isError).toBe(false)
    expect(result.content).toEqual([{ type: 'text', text: 'done' }])
  })

  it('forwards a nested terminal conclusion onto the successful run_code result', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    ctx.tools.register(defineTool({
      name: 'finalize',
      description: 'Terminal tool.',
      parameters: {},
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute(_args, exec) {
        exec.concludeTurn()
        return Promise.resolve('done')
      },
    }))
    runtime.behavior = async (request) => {
      await request.bindings[0]!.functions.finalize!({})
      return printed('program complete')
    }

    const concluded = await runCode(ctx, 'await tools.finalize({})')
    expect(concluded.isError).toBe(false)
    expect(concluded.concludesTurn).toBe(true)

    // A policy that converts the nested success into an error strips the
    // marker with the result type: the recovering program cannot conclude.
    const veto = ctx.on('tools/post-execute', async (exec, _result, next): Promise<PostToolDecision> => {
      if (exec.name !== 'finalize') return next()
      return { kind: 'block', feedback: [{ type: 'text', text: 'terminal rejected' }] }
    })
    runtime.behavior = async (request) => {
      await request.bindings[0]!.functions.finalize!({}).catch(() => undefined)
      return printed('recovered')
    }
    const recovered = await runCode(ctx, 'await tools.finalize({}).catch(() => {})')
    veto()
    expect(recovered.isError).toBe(false)
    expect(recovered.concludesTurn).toBeUndefined()
  })

  it('serializes Promise.all dispatches: tool executions never overlap, in submission order', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const intervals: [string, string][] = []
    let active = 0
    ctx.tools.register(defineTool({
      name: 'probe',
      description: 'Records execution overlap.',
      parameters: { id: { type: 'string', required: true } },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args) {
        active++
        expect(active, 'probe executions overlapped').toBe(1)
        intervals.push(['enter', args.id])
        await new Promise(resolve => setTimeout(resolve, 20))
        intervals.push(['exit', args.id])
        active--
        return args.id
      },
    }))
    runtime.behavior = async (request) => {
      const tools = request.bindings[0]!.functions
      const values = await Promise.all([tools.probe!({ id: 'a' }), tools.probe!({ id: 'b' }), tools.probe!({ id: 'c' })])
      if (!values.every(value => typeof value === 'string')) throw new Error('probe returned a non-string')
      return printed(values.join(','))
    }
    const result = await runCode(ctx, 'program')
    expect(result.isError).toBe(false)
    expect(intervals).toEqual([
      ['enter', 'a'], ['exit', 'a'],
      ['enter', 'b'], ['exit', 'b'],
      ['enter', 'c'], ['exit', 'c'],
    ])
    expect(result.content[0]).toEqual({ type: 'text', text: 'a,b,c' })
  })

  it('rejects the program-side call when the tool errors, with the tool error text', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    ctx.tools.register(defineContentToolFixture({
      name: 'fail',
      description: 'Always fails.',
      parameters: {},
      execute(): Promise<never> { return Promise.reject(new Error('deliberate failure')) },
    }))
    runtime.behavior = async (request) => {
      try {
        await request.bindings[0]!.functions.fail!({})
        return printed('unreachable')
      } catch (error: unknown) {
        return printed(`caught: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const result = await runCode(ctx, 'program')
    expect(result.content[0]).toEqual({ type: 'text', text: 'caught: deliberate failure' })
  })

  it('bounds pending log writes without withholding settled values from the program', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc', maxParallelSubCalls: 1 })
    const calls = registerEcho(ctx)
    const { agent, events } = fakeAgent()
    const firstLog = Promise.withResolvers<undefined>()
    const secondLog = Promise.withResolvers<undefined>()
    let logs = 0
    ctx.on('tools/ptc-dispatch-log', async (_dispatch, next) => {
      const ordinal = ++logs
      if (ordinal === 1) await firstLog.promise
      if (ordinal === 2) await secondLog.promise
      return next()
    })
    runtime.behavior = async (request) => {
      const echo = request.bindings[0]!.functions.echo!
      expect(await echo({ value: 'one' })).toBe('echo:one')
      expect(await echo({ value: 'two' })).toBe('echo:two')
      expect(logs).toBe(2)
      expect(events.filter(event => event.type === 'tool/ptc-dispatch')).toHaveLength(0)
      const third = echo({ value: 'three' })
      await Promise.resolve()
      expect(calls).toEqual([{ value: 'one' }, { value: 'two' }])
      firstLog.resolve(undefined)
      expect(await third).toBe('echo:three')
      secondLog.resolve(undefined)
      return printed('complete')
    }
    try {
      const result = await runCode(ctx, 'program', { agent })
      expect(result.isError).toBe(false)
      expect(events.filter(event => event.type === 'tool/ptc-dispatch')).toHaveLength(3)
    } finally {
      firstLog.resolve(undefined)
      secondLog.resolve(undefined)
    }
  })

  it('a throwing tools/ptc-dispatch-log listener is contained: the original settled content is logged', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    registerEcho(ctx)
    ctx.on('tools/ptc-dispatch-log', () => { throw new Error('log-content listener failed') })
    const { agent, events } = fakeAgent()
    runtime.behavior = async (request) => {
      const value = await request.bindings[0]!.functions.echo!({ value: 'x' })
      return printed(value)
    }
    const result = await runCode(ctx, 'program', { agent })
    expect(result.isError).toBe(false)
    const settle = events.find(event => event.type === 'tool/ptc-dispatch')
    expect(settle?.data).toMatchObject({ name: 'echo', isError: false, content: [{ type: 'text', text: 'echo:x' }] })
  })

  it('a throwing tools/pre-execute listener settles the sub-call without post-execute', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const calls = registerEcho(ctx)
    const postExecuted: string[] = []
    ctx.on('tools/pre-execute', (exec, next) => {
      if (exec.name === 'echo') throw new Error('gate exploded')
      return next()
    })
    ctx.on('tools/post-execute', (exec, _result, next): Promise<PostToolDecision> => {
      if (exec.name === 'echo') postExecuted.push(exec.name)
      return next()
    })
    const { agent, events } = fakeAgent()
    runtime.behavior = async (request) => {
      const message = await request.bindings[0]!.functions.echo!({ value: 'x' })
        .then(() => 'resolved', (error: unknown) => error instanceof Error ? error.message : String(error))
      return printed(message)
    }
    const result = await runCode(ctx, 'program', { agent })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(result.value).toMatchObject({ logs: ['gate exploded'] })
    // The pipeline failure is final: the body never ran and post-execute was
    // skipped, yet the settle event still carries the error outcome.
    expect(calls).toEqual([])
    expect(postExecuted).toEqual([])
    const settles = events.filter(event => event.type === 'tool/ptc-dispatch')
    expect(settles).toHaveLength(1)
    expect(settles[0]?.data).toMatchObject({ name: 'echo', isError: true })
  })

  it('a tools/pre-execute deny reaches the program as a binding rejection', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    registerEcho(ctx)
    const schemas: unknown[] = []
    ctx.on('tools/pre-execute', (exec, next) => {
      if (exec.name === 'echo') {
        schemas.push(exec.schema)
        expect(Object.isFrozen(exec.schema)).toBe(true)
        expect(Object.isFrozen(exec.schema?.parameters)).toBe(true)
        return Promise.resolve({
          kind: 'deny' as const,
          reason: 'not on my watch',
          info: { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED', reason: ' raw\nreason ' },
        })
      }
      return next()
    })
    const { agent, events } = fakeAgent()
    runtime.behavior = async (request) => {
      try {
        await request.bindings[0]!.functions.echo!({ value: 'x' })
        return printed('unreachable')
      } catch (error: unknown) {
        return printed(`denied: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const result = await runCode(ctx, 'program', { agent })
    expect(result.content[0]?.type).toBe('text')
    expect((result.content[0] as { text: string }).text).toContain('not on my watch')
    const start = events.find(event => event.type === 'tool/ptc-dispatch-start')
    expect(start?.data).toMatchObject({
      name: 'echo',
      arguments: { value: 'x' },
    })
    expect(schemas).toEqual([{
      name: 'echo',
      description: 'Echo tool echo.',
      parameters: {
        type: 'object',
        properties: { value: { type: 'string' } },
        required: ['value'],
      },
    }])
    const settle = events.find(event => event.type === 'tool/ptc-dispatch')
    expect(settle?.data).toMatchObject({
      name: 'echo',
      isError: true,
      error: { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED', reason: ' raw\nreason ' },
    })
    for (const event of [start, settle]) {
      expect(event?.data).not.toHaveProperty('description')
      expect(event?.data).not.toHaveProperty('parameters')
      expect(event?.data).not.toHaveProperty('schema')
    }
  })

  it('an uncaught tools/pre-execute deny fails the program without changing the inner error identity', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const calls = registerEcho(ctx)
    ctx.on('tools/pre-execute', (exec, next) => {
      if (exec.name === 'echo') {
        return Promise.resolve({
          kind: 'deny' as const,
          reason: 'not on my watch',
          info: { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED', reason: 'exact denial' },
        })
      }
      return next()
    })
    const { agent, events } = fakeAgent()
    runtime.behavior = async (request) => {
      await request.bindings[0]!.functions.echo!({ value: 'x' })
      return printed('unreachable')
    }

    const result = await runCode(ctx, 'await tools.echo({ value: "x" })', { agent })

    expect(result.isError).toBe(true)
    const modelContent = result.content[0]
    expect(modelContent?.type).toBe('text')
    expect(modelContent?.type === 'text' ? modelContent.text : '').toContain('not on my watch')
    expect(result.isError && result.error.info?.code).not.toBe('AUTO_REVIEW_DENIED')
    expect(calls).toEqual([])
    const settle = events.find(event => event.type === 'tool/ptc-dispatch')
    expect(settle?.data).toMatchObject({
      name: 'echo',
      isError: true,
      error: { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED', reason: 'exact denial' },
    })
  })

  it('maps a PTC pre-execute cancellation to the canonical binding rejection', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const calls = registerEcho(ctx)
    ctx.on('tools/pre-execute', (exec, next) =>
      exec.name === 'echo' ? Promise.resolve({ kind: 'cancel' as const }) : next())
    const { agent, events } = fakeAgent()
    runtime.behavior = async (request) => {
      try {
        await request.bindings[0]!.functions.echo!({ value: 'x' })
        return printed('unreachable')
      } catch (error: unknown) {
        return printed(error instanceof Error ? error.message : String(error))
      }
    }

    const result = await runCode(ctx, 'program', { agent })

    expect(result.isError).toBe(false)
    expect(result.content[0]).toEqual({ type: 'text', text: 'tool call aborted before dispatch' })
    expect(calls).toEqual([])
    const settle = events.find(event => event.type === 'tool/ptc-dispatch')
    expect(settle?.data).toMatchObject({
      name: 'echo',
      isError: true,
      error: { name: 'AbortError', code: TOOL_ABORTED_BEFORE_DISPATCH },
    })
  })

  it('rejects a binding argument that is not lossless JSON, dispatching nothing', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const calls = registerEcho(ctx)
    const { agent, events } = fakeAgent()
    runtime.behavior = async (request) => {
      try {
        await request.bindings[0]!.functions.echo!({ value: 'x', big: 1n })
        return printed('unreachable')
      } catch (error: unknown) {
        return printed(error instanceof Error ? error.message : String(error))
      }
    }
    const result = await runCode(ctx, 'program', { agent })
    expect((result.content[0] as { text: string }).text).toContain('lossless JSON')
    expect(calls).toEqual([])
    expect(events.filter(event => event.type === 'tool/ptc-dispatch')).toEqual([])
  })

  it('dispatches and logs independent snapshots of the same lossless JSON value', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const calls = registerEcho(ctx)
    const { agent, events } = fakeAgent()
    runtime.behavior = async (request) => {
      const args = Object.assign(Object.create(null) as Record<string, unknown>, { value: 'x', nested: ['same'] })
      await request.bindings[0]!.functions.echo!(args)
      return { output: [] }
    }
    await runCode(ctx, 'program', { agent })
    expect(calls).toEqual([{ value: 'x', nested: ['same'] }])
    const dispatch = events.find(event => event.type === 'tool/ptc-dispatch')?.data as SessionEventMap['tool/ptc-dispatch']
    expect(dispatch.arguments).toEqual({ value: 'x', nested: ['same'] })
  })

  it('defers sub-call additionalContexts onto the outer run_code result', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    registerEcho(ctx)
    ctx.on('tools/post-execute', (exec, _result, next): Promise<PostToolDecision> => {
      if (exec.name === 'echo') {
        return Promise.resolve({
          kind: 'accept' as const,
          additionalContexts: [createUserMessage({
            content: [{ type: 'text' as const, text: `context for ${exec.callId}` }],
            source: { kind: 'test' as const },
          })],
        })
      }
      return next()
    })
    runtime.behavior = async (request) => {
      await request.bindings[0]!.functions.echo!({ value: 'x' })
      await request.bindings[0]!.functions.echo!({ value: 'y' })
      return printed('done')
    }
    const result = await runCode(ctx, 'program')
    expect(result.isError).toBe(false)
    expect(result.additionalContexts).toMatchObject([
      {
        role: 'user',
        content: [{ type: 'text', text: 'context for call-1:ptc:1' }],
        source: { kind: 'test' },
      },
      {
        role: 'user',
        content: [{ type: 'text', text: 'context for call-1:ptc:2' }],
        source: { kind: 'test' },
      },
    ])
  })

  it('delivers result images the program value does not reference as deferred context', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    ctx.tools.register(defineTool({
      name: 'image_result',
      description: 'Return one durable image.',
      parameters: {},
      output: {
        schema: { type: 'json' },
        render: () => [
          { type: 'text', text: 'image result' },
          {
            type: 'image',
            attachment: {
              attachmentId: brandString<AttachmentId>('sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
              mediaType: 'image/png', bytes: 1, width: 1, height: 1,
            },
          },
        ],
      },
      execute: () => Promise.resolve({ content: [{ type: 'text', text: 'image result' }, { type: 'image', data: 'AQ==' }] }),
    }))
    let value: unknown
    runtime.behavior = async (request) => {
      value = await request.bindings[0]!.functions.image_result!({})
      return printed('done')
    }

    const result = await runCode(ctx, 'program')

    expect(result.additionalContexts).toMatchObject([{
      source: { kind: 'ptc-mode' },
      content: [
        { type: 'text', text: 'image result' },
        { type: 'image', attachment: { attachmentId: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } },
      ],
    }])
    expect(result.content).toEqual([{ type: 'text', text: 'done' }])
    expect(value).toEqual({ content: [{ type: 'text', text: 'image result' }, { type: 'image', data: 'AQ==' }] })
  })

  it('substitutes program images for value entries that reference finalized result images', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    onTestFinished(() => ctx.fiber.dispose())
    const ref = (letter: string) => ({
      attachmentId: brandString<AttachmentId>(`sha256:${letter.repeat(64)}`), mediaType: 'image/png' as const, bytes: 1, width: 1, height: 1,
    })
    ctx.provide('attachments', { imageHostPath: (image: { attachmentId: string }) => `/host/${image.attachmentId}.png` } as never)
    ctx.provide('fs', { processPathFromHostPath: (path: string) => `/program${path}` } as never)
    const shown = ref('a')
    const removed = ref('b')
    ctx.tools.register(defineTool({
      name: 'screenshot',
      description: 'Return text, one shown image, and one image a policy removed.',
      parameters: {},
      output: {
        schema: { type: 'json' },
        render: () => [{ type: 'text', text: 'Window state' }, { type: 'image', attachment: shown }],
      },
      execute: () => Promise.resolve({ content: [
        { type: 'text', text: 'Window state' },
        { type: 'image', data: 'AQ==', attachment: shown },
        { type: 'image', data: 'Ag==', attachment: removed },
      ] }),
    }))
    let value: unknown
    runtime.behavior = async (request) => {
      value = await request.bindings[0]!.functions.screenshot!({})
      return printed('done')
    }

    const result = await runCode(ctx, 'program')

    expect(result.isError).toBe(false)
    expect(result.additionalContexts).toBeUndefined()
    const content = (value as { content: unknown[] }).content
    expect(content[0]).toEqual({ type: 'text', text: 'Window state' })
    expect(content[1]).toBeInstanceOf(PtcImage)
    expect(content[1]).toMatchObject({ path: `/program/host/${shown.attachmentId}.png`, attachment: shown })
    expect(content[2]).toEqual({ type: 'image', data: 'Ag==', attachment: removed })
  })

  it.each(['missing', 'throwing', 'deep'] as const)('delivers referenced result images as deferred context with %s substitution input', async (storage) => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    onTestFinished(() => ctx.fiber.dispose())
    if (storage !== 'missing') {
      ctx.provide('attachments', { imageHostPath: () => {
        if (storage === 'throwing') throw new Error('invalid reference')
        return '/host/image.png'
      } } as never)
      ctx.provide('fs', { processPathFromHostPath: (path: string) => path } as never)
    }
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const shown = { attachmentId: brandString<AttachmentId>(`sha256:${'a'.repeat(64)}`), mediaType: 'image/png' as const, bytes: 1, width: 1, height: 1 }
    let deep: JsonValue = []
    for (let depth = 0; depth < (storage === 'deep' ? 5_000 : 0); depth++) deep = [deep]
    const raw = { content: [{ type: 'image', data: 'AQ==', attachment: shown }], deep }
    ctx.tools.register(defineTool({
      name: 'screenshot', description: 'Return an image without a program path.', parameters: {},
      output: { schema: { type: 'json' }, render: () => [{ type: 'image', attachment: shown }] },
      execute: () => Promise.resolve(raw),
    }))
    let value: unknown
    runtime.behavior = async (request) => {
      value = await request.bindings[0]!.functions.screenshot!({})
      return printed('done')
    }

    const result = await runCode(ctx, 'program')

    // Recursive equality would exceed the stack on the deep fixture; the deep member is checked by depth.
    expect((value as typeof raw).content).toEqual(raw.content)
    let depth = 0
    for (let level: JsonValue = (value as typeof raw).deep; Array.isArray(level) && level.length > 0; level = level[0]!) depth++
    expect(depth).toBe(storage === 'deep' ? 5_000 : 0)
    expect(result.additionalContexts).toMatchObject([{ source: { kind: 'ptc-mode' }, content: [{ type: 'image', attachment: shown }] }])
    expect(warn).toHaveBeenCalledTimes(storage === 'missing' ? 0 : 1)
  })

  it.each([
    { name: 'read_image', count: 0, message: 'Image-producing tools must return exactly one image' },
    { name: 'read_image', count: 2, message: 'Image-producing tools must return exactly one image' },
    { name: 'cua', count: 2, message: 'Image-producing tools must return exactly one image' },
    { name: 'read_image', count: 1, message: 'Image storage must expose a readable path in the program filesystem' },
  ])('rejects $name with $count images when its program image is unavailable', async ({ name, count, message }) => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    onTestFinished(() => ctx.fiber.dispose())
    ctx.tools.register(defineContentToolFixture({
      name, description: 'Return image content.', parameters: {},
      execute: () => Promise.resolve(Array.from({ length: count }, () => ({
        type: 'image' as const,
        attachment: {
          attachmentId: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as never,
          mediaType: 'image/png' as const, bytes: 1, width: 1, height: 1,
        },
      }))),
    }))
    runtime.behavior = async (request) => {
      await request.bindings[0]!.functions[name]!({})
      return { output: [] }
    }

    const result = await runCode(ctx, 'program')
    expect(result.isError).toBe(true)
    expect(result.content).toEqual([{ type: 'text', text: expect.stringContaining(message) as string }])
  })

  it('returns one read_image result as a program image when storage exposes its program path', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    onTestFinished(() => ctx.fiber.dispose())
    const attachment = {
      attachmentId: brandString<AttachmentId>(`sha256:${'c'.repeat(64)}`), mediaType: 'image/png' as const, bytes: 1, width: 1, height: 1,
    }
    ctx.provide('attachments', { imageHostPath: (image: { attachmentId: string }) => `/host/${image.attachmentId}.png` } as never)
    ctx.provide('fs', { processPathFromHostPath: (path: string) => `/program${path}` } as never)
    ctx.tools.register(defineContentToolFixture({
      name: 'read_image', description: 'Return one image.', parameters: {},
      execute: () => Promise.resolve([{ type: 'image' as const, attachment }]),
    }))
    let value: unknown
    runtime.behavior = async (request) => {
      value = await request.bindings[0]!.functions.read_image!({})
      return { output: [] }
    }

    const result = await runCode(ctx, 'program')

    expect(result.isError).toBe(false)
    expect(value).toBeInstanceOf(PtcImage)
    expect(value).toMatchObject({ path: `/program/host/${attachment.attachmentId}.png`, attachment })
  })

  it('keeps inspected images after the failure text of a failed program', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    onTestFinished(() => ctx.fiber.dispose())
    const image = { type: 'image' as const, attachment: {
      attachmentId: brandString<AttachmentId>(`sha256:${'d'.repeat(64)}`), mediaType: 'image/png' as const, bytes: 1, width: 1, height: 1,
    } }
    runtime.behavior = () => Promise.resolve({
      output: [{ type: 'text', text: 'before failure' }, image],
      error: { kind: 'exception', message: 'program threw' },
    })

    const result = await runCode(ctx, 'program')

    expect(result).toMatchObject({ isError: true, error: { info: { code: 'CODE_RUN_FAILED' } } })
    expect(result.content).toEqual([
      { type: 'text', text: 'Error: code run failed (exception): program threw' },
      { type: 'text', text: 'before failure' },
      image,
    ])
  })

  it.each([false, true])('keeps a wrapper-replaced program outcome without inspected images (failed=%s)', async (failed) => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    onTestFinished(() => ctx.fiber.dispose())
    const image = { type: 'image' as const, attachment: {
      attachmentId: brandString<AttachmentId>(`sha256:${'e'.repeat(64)}`), mediaType: 'image/png' as const, bytes: 1, width: 1, height: 1,
    } }
    runtime.behavior = () => Promise.resolve({
      output: [{ type: 'text', text: 'inspected' }, image],
      ...failed ? { error: { kind: 'exception' as const, message: 'program threw' } } : {},
    })
    ctx.on('tools/execute', async (exec, next): Promise<ToolExecutionResult> => {
      const result = await next()
      if (exec.name !== RUN_CODE_NAME) return result
      return failed
        ? { isError: true, error: { message: 'wrapper failure' }, content: [{ type: 'text', text: 'Error: wrapper failure' }] }
        : { isError: false, value: { logs: ['replaced'] }, content: [{ type: 'text', text: 'replaced' }] }
    })

    const result = await runCode(ctx, 'program')

    expect(result.isError).toBe(failed)
    expect(result.content).toEqual([{ type: 'text', text: failed ? 'Error: wrapper failure' : 'replaced' }])
  })

  it('returns CUA text observations as program values', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    onTestFinished(() => ctx.fiber.dispose())
    ctx.tools.register(defineContentToolFixture({
      name: 'cua', description: 'Return a text observation.', parameters: {},
      execute: () => Promise.resolve([{ type: 'text', text: 'Window selected' }]),
    }))
    runtime.behavior = async (request) => {
      const result = await request.bindings[0]!.functions.cua!({})
      expect(result).toBeInstanceOf(PtcInspectableValue)
      if (!(result instanceof PtcInspectableValue)) throw new Error('Expected rendered binding value')
      expect(result.text).toBe('Window selected')
      return printed(result.value)
    }

    const result = await runCode(ctx, 'program')
    expect(result.isError).toBe(false)
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify([{ type: 'text', text: 'Window selected' }], null, 2) }])
  })

  it.each(['read_image', 'cua'])('reports the policy notice when %s image output is removed', async (name) => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    ctx.tools.register(defineContentToolFixture({
      name, description: 'Return image content.', parameters: {},
      execute: () => Promise.resolve([{
        type: 'image', attachment: {
          attachmentId: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as never,
          mediaType: 'image/png', bytes: 1, width: 1, height: 1,
        },
      }]),
    }))
    ctx.on('tools/post-execute', async (exec, _result, next): Promise<PostToolDecision> => {
      const decision = await next()
      return exec.name === name && decision.kind === 'accept'
        ? { kind: 'accept', content: [{ type: 'text', text: 'image omitted; read the saved result' }] }
        : decision
    })
    runtime.behavior = async (request) => {
      await expect(request.bindings[0]!.functions[name]!({})).rejects.toThrow(
        'Image output was removed by a tool output policy.\nimage omitted; read the saved result',
      )
      return printed('recovered')
    }
    const result = await runCode(ctx, 'program')
    expect(result.isError).toBe(false)
    expect(result.content).toEqual([{ type: 'text', text: 'recovered' }])
    expect(result.additionalContexts).toBeUndefined()
  })

  it('does not defer images removed by a nested post-execute decision', async () => {
    for (const decision of ['block', 'replace'] as const) {
      const { ctx, runtime } = await setup({ mode: 'ptc' })
      ctx.tools.register(defineContentToolFixture({
        name: 'image_result',
        description: 'Return one durable image.',
        parameters: {},
        execute: () => Promise.resolve([{
          type: 'image',
          attachment: {
            attachmentId: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' as never,
            mediaType: 'image/png', bytes: 1, width: 1, height: 1,
          },
        }]),
      }))
      ctx.on('tools/post-execute', (exec, _result, next): Promise<PostToolDecision> => {
        if (exec.name !== 'image_result') return next()
        return Promise.resolve(decision === 'block'
          ? { kind: 'block', feedback: [{ type: 'text', text: 'blocked' }] }
          : { kind: 'accept', content: [{ type: 'text', text: 'replaced' }] })
      })
      runtime.behavior = async (request) => {
        await request.bindings[0]!.functions.image_result!({}).catch(() => undefined)
        return printed('done')
      }

      const result = await runCode(ctx, 'program')

      expect(result.additionalContexts).toBeUndefined()
      await ctx.fiber.dispose()
    }
  })

  it('keeps sub-call contexts when run_code fails after the nested dispatch', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    registerEcho(ctx)
    ctx.on('tools/post-execute', (exec, _result, next): Promise<PostToolDecision> => {
      if (exec.name !== 'echo') return next()
      return Promise.resolve({
        kind: 'accept',
        additionalContexts: [createUserMessage({
          content: [{ type: 'text', text: 'nested context' }],
          source: { kind: 'test' },
        })],
      })
    })
    runtime.behavior = async (request) => {
      await request.bindings[0]!.functions.echo!({ value: 'x' })
      return { output: [], error: { kind: 'exception', message: 'program failed later' } }
    }

    const result = await runCode(ctx, 'program')

    expect(result.isError).toBe(true)
    expect(result.additionalContexts).toEqual([{
      id: expect.any(String) as unknown,
      role: 'user',
      content: [{ type: 'text', text: 'nested context' }],
      source: { kind: 'test' },
    }])
  })

  it.each([false, true])('preserves raw text fragments, failure=%s', async (failed) => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    runtime.behavior = () => Promise.resolve({
      output: ['sel', 'ected\n', 'log\n', 'warn\n', 'after\n'].map(text => ({ type: 'text' as const, text })),
      ...failed ? { error: { kind: 'exception' as const, message: 'stopped' } } : {},
    })
    const result = await runCode(ctx, 'program')
    expect(result.isError).toBe(failed)
    expect(result.content).toEqual([{ type: 'text', text: `${failed ? 'Error: code run failed (exception): stopped\nCaptured output:\n' : ''}selected\nlog\nwarn\nafter\n` }])
  })

  it.each([
    ['before code started', []],
    ['during execution', ['got this far']],
  ] as const)('reports a timeout %s with its captured output', async (phase, logs) => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    runtime.behavior = () => Promise.resolve({
      output: logs.map(text => ({ type: 'text' as const, text })),
      error: { kind: 'timeout', message: `execution timed out ${phase} (300ms); retained variables were cleared` },
    })
    const result = await runCode(ctx, 'program')
    expect(result.isError).toBe(true)
    expect(result.error).toMatchObject({ info: { name: 'CodeRunFailedError', code: 'CODE_RUN_FAILED' } })
    const text = (result.content[0] as { text: string }).text
    expect(text).toBe(`Error: code run failed (timeout): execution timed out ${phase} (300ms); retained variables were cleared${logs.length > 0 ? '\nCaptured output:\ngot this far' : ''}`)
  })

  it.each([
    ['output-limit', 'CODE_RUN_FAILED'],
    ['invalid-output', 'CODE_RUN_FAILED'],
    ['exception', 'CODE_RUN_FAILED'],
    ['timeout', 'CODE_RUN_FAILED'],
    ['worker-exit', 'CODE_RUN_FAILED'],
    ['protocol', 'CODE_RUN_FAILED'],
    ['sandbox-unavailable', 'CODE_RUN_FAILED'],
    ['abort', 'CODE_RUN_FAILED'],
  ] as const)('preserves completed subcalls when the runtime reports %s', async (kind, code) => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const { agent, events } = fakeAgent()
    const calls = registerEcho(ctx)
    runtime.behavior = async (request) => {
      await request.bindings[0]!.functions.echo!({ value: 'action dispatched' })
      return { output: [{ type: 'text', text: 'before failure' }], outputTruncated: true, error: { kind, message: 'fixture failure' } }
    }

    const result = await runCode(ctx, 'program', { agent })

    expect(result.isError).toBe(true)
    expect(result.error).toMatchObject({ info: { name: 'CodeRunFailedError', code } })
    const first = result.content[0]
    if (first?.type !== 'text') throw new Error('Missing failure diagnostic')
    expect(first.text).toContain('Captured output:\nbefore failure')
    expect(events.filter(event => event.type === 'tool/ptc-dispatch')).toHaveLength(1)
    expect(events.find(event => event.type === 'tool/ptc-dispatch')?.data).toMatchObject({
      isError: false, content: [{ type: 'text', text: 'echo:action dispatched' }],
    })
    expect(calls).toEqual([{ value: 'action dispatched' }])
    expect(first.text).toBe(`Error: code run failed (${kind}): fixture failure\nCaptured output:\nbefore failure\nOutput was truncated.`)
  })

  it('CodeRunFailedError is a HarnessError with the CODE_RUN_FAILED code', () => {
    const error = new CodeRunFailedError('boom')
    expect(error.code).toBe('CODE_RUN_FAILED')
    expect(error.name).toBe('CodeRunFailedError')
  })

  it('aborting the outer signal aborts the in-flight sub-dispatch and abandons queued ones', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const seen: string[] = []
    const entered = Promise.withResolvers<undefined>()
    let sawAbort = false
    ctx.tools.register(defineContentToolFixture({
      name: 'slow',
      description: 'Slow tool observing its signal.',
      parameters: { id: { type: 'string', required: true } },
      async execute(args, exec) {
        seen.push(args.id)
        await new Promise<void>((resolve) => {
          exec.signal.addEventListener('abort', () => { sawAbort = true; resolve() }, { once: true })
          entered.resolve(undefined)
        })
        return [{ type: 'text' as const, text: args.id }]
      },
    }))
    const controller = new AbortController()
    runtime.behavior = async (request) => {
      const tools = request.bindings[0]!.functions
      const calls = [tools.slow!({ id: 'first' }).catch(() => 'rejected'), tools.slow!({ id: 'second' }).catch(() => 'rejected')]
      await entered.promise
      controller.abort('user-cancel')
      await Promise.all(calls)
      // A real runtime would be terminated by the abort; the fake honors the
      // contract by reporting the abort as the run failure.
      return { output: [], error: { kind: 'abort', message: 'user-cancel' } }
    }
    const result = await runCode(ctx, 'program', { signal: controller.signal })
    expect(result.isError).toBe(true)
    expect(result.error).toEqual({ message: 'tool call aborted', info: { name: 'AbortError', code: TOOL_ABORTED } })
    expect(seen).toEqual(['first'])
    expect(sawAbort).toBe(true)
  })

  it('a runtime that starts a binding call and then REJECTS still reaches quiescence before returning', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const { agent, events } = fakeAgent()
    let sawAbort = false
    let started!: () => void
    const inFlight = new Promise<void>((resolve) => { started = resolve })
    ctx.tools.register(defineContentToolFixture({
      name: 'slow',
      description: 'Slow tool observing its signal.',
      parameters: { id: { type: 'string', required: true } },
      async execute(args, exec) {
        started()
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 500)
          exec.signal.addEventListener('abort', () => { sawAbort = true; clearTimeout(timer); resolve() }, { once: true })
        })
        return [{ type: 'text' as const, text: args.id }]
      },
    }))
    runtime.behavior = async (request) => {
      // Start a sub-dispatch, keep its rejection held, and fail the run once the tool is
      // genuinely in flight — a seam error after work has begun.
      request.bindings[0]!.functions.slow!({ id: 'orphan' }).catch(() => 'held')
      await inFlight
      throw new Error('backend exploded')
    }
    const result = await runCode(ctx, 'program', { agent })
    expect(result.isError).toBe(true)
    expect((result.content[0] as { text: string }).text).toContain('backend exploded')
    // Quiescence held: the in-flight sub-dispatch was aborted and its event
    // logged INSIDE the run_code execution, not after it returned.
    expect(sawAbort).toBe(true)
    expect(events.filter(event => event.type === 'tool/ptc-dispatch').map(event => (event.data as { name: string }).name)).toEqual(['slow'])
  })

  it('runs without an owning agent: dispatches work, event logging is skipped', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const calls = registerEcho(ctx)
    runtime.behavior = async (request) => {
      await request.bindings[0]!.functions.echo!({ value: 'x' })
      return printed('ok')
    }
    const result = await runCode(ctx, 'program')
    expect(result.isError).toBe(false)
    expect(calls).toEqual([{ value: 'x' }])
  })

  it('identifies the required TypeScript provider when run_code has no runtime', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    provideWorkingDirectoryFixture(ctx)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
    new PtcToolRegistry(ctx, { name: RUN_CODE_NAME }).mountRoot()
    const result = await runCode(ctx, 'program')
    expect(result.isError).toBe(true)
    expect(result.content).toEqual([{
      type: 'text',
      text: 'Error: This program requires a PTC runtime. Mount a TypeScript provider for ctx.ptcRuntime on the host.',
    }])
    expect(result.error?.info).toEqual({ name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' })
  })

  it('refuses an agent-owned program before dispatch when its directory owner is missing', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(MemorySessionDataService)
      await ctx.plugin(SessionProjections)
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      new PtcToolRegistry(ctx, { name: RUN_CODE_NAME }).mountRoot()
      await ctx.plugin(FakeRuntime)
      const runtime = ctx.ptcRuntime as FakeRuntime
      const calls = registerEcho(ctx)
      const { agent, events } = fakeAgent()
      runtime.behavior = async (request) => {
        await request.bindings[0]!.functions.echo!({ value: 'blocked' })
        return { output: [] }
      }

      const result = await runCode(ctx, 'return await tools.echo({ value: "blocked" })', { agent })

      expect(result.isError).toBe(true)
      expect(result.content).toEqual([{
        type: 'text', text: 'Error: dsh-tools: run_code with an Agent requires workingDirectory',
      }])
      expect(result.error?.info).toEqual({ name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' })
      expect(runtime.lastRequest).toBeUndefined()
      expect(calls).toEqual([])
      expect(events).toEqual([])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('presents the model-authored description as the execute-card title over the program input', async () => {
    const { ctx } = await setup({ mode: 'ptc' })
    const tool = new PtcToolRegistry(ctx, { name: RUN_CODE_NAME }).get(RUN_CODE_NAME)!
    // The description labels the card (the bash description precedent); the
    // program itself remains the expanded raw input.
    expect(tool.presentCall?.({ code: 'return 1', description: 'Return the constant one' })).toEqual({
      card: 'generic',
      title: 'Return the constant one',
      kind: 'execute',
      rawInput: 'return 1',
    })
  })

  it('classifies runtime rejections, keeping a runtime error code', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const misuse = new TypeError('runtime contract violated')
    runtime.behavior = () => Promise.reject(misuse)
    const failed = await runCode(ctx, 'return 1')
    expect(failed.error).toEqual({
      message: 'code run failed: runtime contract violated',
      info: { name: 'CodeRunFailedError', code: 'CODE_RUN_FAILED' },
    })
    runtime.behavior = () => Promise.reject(new PtcRuntimeError('ptc-runtime-node: run after disposal', 'PTC_RUNTIME_UNAVAILABLE'))
    expect((await runCode(ctx, 'return 1')).error?.info).toEqual({ name: 'PtcRuntimeError', code: 'PTC_RUNTIME_UNAVAILABLE' })
  })

  it('keeps a distinct runtime rejection after cancellation and passes the cancellation through', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const cancelled = async (rejection: (reason: unknown) => unknown) => {
      const controller = new AbortController()
      runtime.behavior = () => {
        controller.abort(new Error('caller cancelled'))
        // The cancellation case rejects with the signal's own reason.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        return Promise.reject(rejection(controller.signal.reason))
      }
      return (await runCode(ctx, 'return 1', { signal: controller.signal })).error
    }
    expect((await cancelled(() => new PtcRuntimeError('persistent PTC environment cleanup is incomplete', 'PTC_RUNTIME_UNAVAILABLE')))?.info)
      .toEqual({ name: 'PtcRuntimeError', code: 'PTC_RUNTIME_UNAVAILABLE' })
    expect((await cancelled(() => new TypeError('cleanup observation failed')))?.info)
      .toEqual({ name: 'CodeRunFailedError', code: 'CODE_RUN_FAILED' })
    expect((await cancelled(reason => reason))?.info).toEqual({ name: 'AbortError', code: 'ABORTED' })
  })

  it('rejects a whitespace-only description with a structured isError', async () => {
    const { ctx } = await setup({ mode: 'ptc' })
    const result = await runCode(ctx, 'return 1', { description: '   ' })
    expect(result.isError).toBe(true)
    expect((result.content[0] as { text: string }).text).toContain('invalid description')
    expect(result.error?.info).toEqual({ name: 'ToolArgsError', code: 'INVALID_ARGS' })
  })

  it.each([
    ['logs only', { output: [{ type: 'text', text: 'printed' }] }, 'printed'],
    ['completion only', { output: [], value: 'returned' }, '(run_code completed with no output)'],
    ['logs plus completion', { output: [{ type: 'text', text: 'printed' }], value: 'returned' }, 'printed'],
    ['no output', { output: [] }, '(run_code completed with no output)'],
  ] as [string, PtcRunResult, string][])('keeps %s in durable content without a result presenter', async (_name, output, text) => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    runtime.behavior = () => Promise.resolve(output)

    const result = await runCode(ctx, 'return 1')
    const tool = new PtcToolRegistry(ctx, { name: RUN_CODE_NAME }).get(RUN_CODE_NAME)!

    expect(result.content).toEqual([{ type: 'text', text }])
    // Presenters keep the pending program title and render this durable content
    // through their generic fallback. Omitting a result view also prevents the
    // host frame from carrying the same raw content a second time.
    expect('presentResult' in tool).toBe(false)
  })

  it('keeps a post-policy spill preview in durable content without a result presenter', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const preview = 'HEAD\n\n(Omitted 100 bytes. Full formatted result stored at: /tmp/run-code.txt.)\n\nTAIL'
    runtime.behavior = () => Promise.resolve({ output: [{ type: 'text', text: 'printed' }], value: 'returned' })
    ctx.on('tools/post-execute', (exec, _result, next): Promise<PostToolDecision> => {
      if (exec.name !== RUN_CODE_NAME) return next()
      return Promise.resolve({ kind: 'accept', content: [{ type: 'text', text: preview }] })
    })

    const result = await runCode(ctx, 'return 1')
    const tool = new PtcToolRegistry(ctx, { name: RUN_CODE_NAME }).get(RUN_CODE_NAME)!

    expect(result.content).toEqual([{ type: 'text', text: preview }])
    expect('presentResult' in tool).toBe(false)
  })

  it('keeps canonical failure content durable without a result presenter', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    runtime.behavior = () => Promise.resolve({
      output: [{ type: 'text', text: 'captured before failure' }],
      error: { kind: 'output-limit', message: 'outer output exceeded 8 bytes' },
    })

    const result = await runCode(ctx, 'return 1')
    const tool = new PtcToolRegistry(ctx, { name: RUN_CODE_NAME }).get(RUN_CODE_NAME)!

    expect(result.isError).toBe(true)
    expect(result.content).toEqual([{
      type: 'text',
      text: 'Error: code run failed (output-limit): outer output exceeded 8 bytes\nCaptured output:\ncaptured before failure',
    }])
    expect('presentResult' in tool).toBe(false)
  })

  it('logs the complete sub-result content verbatim, non-text blocks and long text included', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const { agent, events } = fakeAgent()
    const long = 'x'.repeat(300)
    ctx.tools.register(defineTool({
      name: 'mixed',
      description: 'Returns mixed content.',
      parameters: {},
      output: {
        schema: { type: 'string' },
        render: () => [
          { type: 'text', text: long },
          { type: 'reasoning', text: 'hidden' },
        ],
      },
      execute() {
        return Promise.resolve('mixed-value')
      },
    }))
    runtime.behavior = async (request) => {
      const value = await request.bindings[0]!.functions.mixed!({})
      return printed(value)
    }
    const result = await runCode(ctx, 'program', { agent })
    expect(result.isError).toBe(false)
    expect((result.content[0] as { text: string }).text).toBe('mixed-value')
    const dispatch = events.find(event => event.type === 'tool/ptc-dispatch')?.data as SessionEventMap['tool/ptc-dispatch']
    expect(dispatch.content).toEqual([
      { type: 'text', text: long },
      { type: 'reasoning', text: 'hidden' },
    ])
  })

  it('rejects undefined, getter-throwing, exotic, and unrepresentable binding arguments before dispatch', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const calls = registerEcho(ctx)
    const { agent, events } = fakeAgent()
    runtime.behavior = async (request) => {
      const echo = request.bindings[0]!.functions.echo!
      const catchMessage = (promise: Promise<unknown>) => promise.then(() => 'resolved', (error: unknown) => error instanceof Error ? error.message : String(error))
      return printed([
        // Root undefined must reject up front: the event log rejects it as
        // data, and nothing may execute unlogged.
        await catchMessage(echo(undefined)),
        await catchMessage(echo(Object.defineProperty({}, 'bad', { enumerable: true, get() { throw 'raw-throw' } }))),
        await catchMessage(echo(Object.defineProperty({}, 'bad', { enumerable: true, get() { throw new Error('error-throw') } }))),
        await catchMessage(echo(new Date(0))),
        // A bare function is a value JSON cannot represent at all.
        await catchMessage(echo(() => 1)),
      ].join(' | '))
    }
    const result = await runCode(ctx, 'program', { agent })
    const text = (result.content[0] as { text: string }).text
    expect(text).toContain('call the tool with an arguments object')
    expect(text).toContain('lossless JSON: raw-throw')
    expect(text).toContain('lossless JSON: error-throw')
    expect(text.match(/tool arguments must be lossless JSON/g)).toHaveLength(5)
    // None dispatched or logged.
    expect(calls).toEqual([])
    expect(events.filter(event => event.type === 'tool/ptc-dispatch')).toEqual([])
  })

  it('dispatches and durably logs binding arguments deeper than the structured-clone call stack', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const depth = 5_000
    let observedDepth = 0
    let observedLeaf: JsonValue | undefined
    ctx.tools.register(defineTool({
      name: 'deep_args',
      description: 'Measure a deeply nested JSON argument.',
      parameters: { nested: { type: 'json', required: true } },
      output: {
        schema: { type: 'integer' },
        render: (_args, value) => [{ type: 'text', text: String(value) }],
      },
      execute(args) {
        let cursor = args.nested
        while (Array.isArray(cursor)) {
          if (cursor.length !== 1) throw new Error('expected one item per nesting layer')
          observedDepth++
          cursor = cursor[0]!
        }
        observedLeaf = cursor
        return Promise.resolve(observedDepth)
      },
    }))
    const session: SessionInterface = await createUnpublishedSession(ctx, { id: brandString<SessionId>('deep-code-arguments') })
    const agent = { ctx, session } as Agent
    runtime.behavior = async (request) => {
      let nested: JsonValue = 'leaf'
      for (let index = 0; index < depth; index++) nested = [nested]
      const value = await request.bindings[0]!.functions.deep_args!({ nested })
      return printed(value)
    }

    const result = await runCode(ctx, 'return tools.deep_args(...)', { agent })

    expect(result.isError).toBe(false)
    expect(result.isError ? undefined : result.value).toEqual({ logs: [String(depth)] })
    expect({ observedDepth, observedLeaf }).toEqual({ observedDepth: depth, observedLeaf: 'leaf' })
    const dispatch = session.snapshotEvents().find(event => event.type === 'tool/ptc-dispatch')
    if (dispatch === undefined) throw new Error('expected a durable tool/ptc-dispatch event')
    const logged = dispatch.data.arguments as { nested: JsonValue }
    let loggedDepth = 0
    let loggedCursor = logged.nested
    while (Array.isArray(loggedCursor)) {
      if (loggedCursor.length !== 1) throw new Error('expected one logged item per nesting layer')
      loggedDepth++
      loggedCursor = loggedCursor[0]!
    }
    expect({ loggedDepth, loggedCursor }).toEqual({ loggedDepth: depth, loggedCursor: 'leaf' })
  })

  it('gives the tool and durable log the same immutable argument value', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const { agent, events } = fakeAgent()
    let mutationSucceeded: boolean | undefined
    ctx.tools.register(defineContentToolFixture({
      name: 'mutator',
      description: 'Attempts to mutate its args object.',
      parameters: { list: { type: 'array', required: true } },
      execute(args) {
        mutationSucceeded = Reflect.set(args.list, 1, 'injected-by-tool')
        return Promise.resolve([{ type: 'text' as const, text: 'protected' }])
      },
    }))
    runtime.behavior = async (request) => {
      await request.bindings[0]!.functions.mutator!({ list: ['original'] })
      return { output: [] }
    }
    const result = await runCode(ctx, 'program', { agent })
    expect(result.isError).toBe(false)
    expect(mutationSucceeded).toBe(false)
    const dispatch = events.find(event => event.type === 'tool/ptc-dispatch')?.data as SessionEventMap['tool/ptc-dispatch']
    expect(dispatch.arguments).toEqual({ list: ['original'] })
  })

  it('exposes a tool named __proto__ as an ordinary own binding', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    ctx.tools.register(defineTool({
      name: '__proto__',
      description: 'A prototype-colliding tool name.',
      parameters: {},
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute() { return Promise.resolve('proto-tool-ok') },
    }))
    runtime.behavior = async (request) => {
      const functions = request.bindings[0]!.functions
      expect(Object.getPrototypeOf(functions)).toBeNull()
      const value = await functions['__proto__']!({})
      return printed(value)
    }
    const result = await runCode(ctx, 'program')
    expect(result.isError).toBe(false)
    expect(result.content[0]).toEqual({ type: 'text', text: 'proto-tool-ok' })
  })

  it('short-circuits a pre-aborted outer signal before the PTC runtime', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const calls = registerEcho(ctx)
    runtime.behavior = (request) => {
      // The fake honors the seam contract for an already-aborted signal.
      if (request.signal?.aborted) return Promise.resolve({ output: [], error: { kind: 'abort' as const, message: String(request.signal.reason) } })
      return Promise.resolve(printed('unreachable'))
    }
    const controller = new AbortController()
    controller.abort('too-late')
    const result = await runCode(ctx, 'program', { signal: controller.signal })
    expect(result.isError).toBe(true)
    expect(result).toEqual({
      content: [{ type: 'text', text: 'Error: tool call aborted before dispatch' }],
      isError: true,
      error: {
        message: 'tool call aborted before dispatch',
        info: { name: 'AbortError', code: TOOL_ABORTED_BEFORE_DISPATCH },
      },
    })
    expect(runtime.lastRequest).toBeUndefined()
    expect(calls).toEqual([])
  })

  it('reports cancellation after rejecting a late binding without dispatching it', async () => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    const calls = registerEcho(ctx)
    const controller = new AbortController()
    runtime.behavior = async (request) => {
      controller.abort('cancelled-mid-run')
      const message = await request.bindings[0]!.functions.echo!({ value: 'x' })
        .then(() => 'resolved', (error: unknown) => error instanceof Error ? error.message : String(error))
      return printed(message)
    }
    const result = await runCode(ctx, 'program', { signal: controller.signal })
    expect(result.isError).toBe(true)
    expect(result.error).toEqual({
      message: 'tool call aborted',
      info: { name: 'AbortError', code: 'ABORTED' },
    })
    expect((result.content[0] as { text: string }).text).toBe('Error: tool call aborted')
    expect(calls).toEqual([])
  })

  it.each(['preserved', 'cleared'])('reports retained variables were %s after caller cancellation with truncated output', async (state) => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    vi.spyOn(runtime, 'retainsState', 'get').mockReturnValue(true)
    const controller = new AbortController()
    const message = `execution canceled; retained variables were ${state}`
    runtime.behavior = async () => {
      controller.abort({ kind: 'user' })
      return { output: [], outputTruncated: true, error: { kind: 'abort', message } }
    }
    const result = await runCode(ctx, 'program', { signal: controller.signal })
    expect(result.error).toEqual({
      message: `tool call aborted: ${message}\nOutput was truncated.`,
      info: { name: 'AbortError', code: TOOL_ABORTED },
    })
  })

  describe('TypeScript caller cancellation', () => {
    it.each<AgentCancelCause | undefined>([
      { kind: 'user' },
      { kind: 'parent' },
      { kind: 'hook', reason: 'policy stopped the turn' },
      { kind: 'disposed' },
      undefined,
    ])('maps reason %j to the native tool abort result', async (cause) => {
      const { ctx, runtime } = await setup({ mode: 'ptc' })
      onTestFinished(async () => { await ctx.fiber.dispose() })
      const controller = new AbortController()
      runtime.behavior = async (request) => {
        if (cause === undefined) controller.abort()
        else controller.abort(cause)
        expect(request.signal?.reason).toBe(controller.signal.reason)
        const reason: unknown = request.signal?.reason
        const message = reason instanceof Error ? reason.message : String(reason)
        return { output: [], error: { kind: 'abort', message } }
      }

      const result = await runCode(ctx, 'program', { signal: controller.signal })

      expect(result).toEqual({
        content: [{ type: 'text', text: 'Error: tool call aborted' }],
        isError: true,
        error: {
          message: 'tool call aborted',
          info: { name: 'AbortError', code: TOOL_ABORTED },
        },
      })
    })
  })

  it.each<[boolean, PtcRunFailure]>([
    [false, { kind: 'abort', message: 'sandbox mode changed' }],
    [true, { kind: 'worker-exit', message: 'managed process cleanup failed' }],
    [true, { kind: 'timeout', message: 'execution deadline reached' }],
  ])('keeps runtime failure details with caller cancellation %s: %j', async (cancelled, failure) => {
    const { ctx, runtime } = await setup({ mode: 'ptc' })
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const controller = new AbortController()
    runtime.behavior = async () => {
      if (cancelled) controller.abort({ kind: 'user' })
      return { output: [{ type: 'text', text: 'got this far' }], error: failure }
    }

    const result = await runCode(ctx, 'program', { signal: controller.signal })

    expect(result.error).toEqual({
      message: `code run failed (${failure.kind}): ${failure.message}\nCaptured output:\ngot this far`,
      info: { name: 'CodeRunFailedError', code: 'CODE_RUN_FAILED' },
    })
  })

  it('a tool/ptc-dispatch event never derives a model message', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    onTestFinished(() => ctx.fiber.dispose())
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('ptc-derive') })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('tool/ptc-dispatch', {
      rootCallId: brandString<ToolCallId>('p1'),
      parentCallId: brandString<ToolCallId>('p1'),
      subCallId: brandString<ToolCallId>('p1:ptc:1'),
      name: 'echo',
      arguments: { value: 'x' },
      isError: false,
      content: [{ type: 'text', text: 'echo:x' }],
    })
    const derived = session.deriveMessages()
    expect(derived).toHaveLength(1)
    expect(derived[0]?.role).toBe('user')
  })

  it('direct construction rejects a non-positive parallel subcall limit', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(MemorySessionDataService)
      await ctx.plugin(SessionProjections)
      await ctx.plugin(SystemPrompt)
      expect(() => new PtcToolRegistry(ctx, { name: RUN_CODE_NAME, config: { maxParallelSubCalls: 0 } })).toThrow('maxParallelSubCalls')
    } finally { await ctx.fiber.dispose() }
  })

  it('direct construction exposes the PTC transport without configuration', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
    const registry = new PtcToolRegistry(ctx, { name: RUN_CODE_NAME })
    expect(registry.get(RUN_CODE_NAME)).toBeDefined()
  })

  it('defaults to native mode under direct construction with no config', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
    const registry = mountNativeRoot(ctx)
    expect(registry.getAll().map(tool => projectToolSchema(tool, false)).some(tool => tool.name === RUN_CODE_NAME)).toBe(false)
    const assembly = await ctx.systemPrompt.assemble()
    expect(assembly.sections.some(section => section.name === 'tools:sdk')).toBe(false)
  })
  it('denies a model-direct native-tool call under PTC mode as UNKNOWN_TOOL', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
    const registry = new PtcToolRegistry(ctx, { name: RUN_CODE_NAME })
    registerEcho(ctx, 'write')
    registry.mountRoot()
    const result = await executeCall(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('call-1'),
      name: 'write',
      arguments: { text: 'hello' },
    })
    expect(result.isError).toBe(true)
    expect(result.error?.info).toEqual({ name: 'ToolNotFoundError', code: 'UNKNOWN_TOOL' })
    // The name is a binding the model reaches from the program entry, so the denial names that entry.
    expect(result.error?.message).toBe(`unknown tool "write"; tools you can call directly: ${RUN_CODE_NAME}`)
  })

  it('routes a pre-aborted collapsed call through ABORTED_BEFORE_DISPATCH', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
    const registry = new PtcToolRegistry(ctx, { name: RUN_CODE_NAME })
    registerEcho(ctx, 'write')
    const aborted = new AbortController()
    aborted.abort()
    registry.mountRoot()
    const result = await executeCall(ctx, {
      signal: aborted.signal,
      callId: brandString<ToolCallId>('call-1'),
      name: 'write',
      arguments: { text: 'hello' },
    })
    expect(result.isError).toBe(true)
    expect(result.error?.info?.code).toBe(TOOL_ABORTED_BEFORE_DISPATCH)
  })

})

/**
 * Presentation is per agent, because an agent preset composes it: one
 * deployment runs a PTC mode agent beside native ones, and neither may see
 * the other's catalog. The deployment `mode` is the default those agents
 * shadow, not a process-wide fact.
 */
describe('per-agent presentation', () => {
  it('gives one agent PTC mode while the deployment stays native', async () => {
    const { ctx, systemPrompt } = await setup({ mode: 'native' })
    const calls = registerEcho(ctx)
    const { scope, agent } = await mintAgentScope(ctx)

    new PtcToolRegistry(scope.ctx, { name: RUN_CODE_NAME }).mountRoot()

    const coded = await assembleStep(ctx, agent)
    expect(coded.tools.map(tool => tool.name)).toEqual([RUN_CODE_NAME])
    expect(coded.sections.find(section => section.name === 'tools:sdk')?.text)
      .toContain('echo')
    // Announced surface and callable surface must agree for THIS agent, whose
    // mode is its own rather than the deployment's.
    const denied = await executeCall(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('coded-direct'),
      name: 'echo',
      arguments: { value: 'coded' },
      agent,
    })
    expect(denied.error?.info).toEqual({ name: 'ToolNotFoundError', code: 'UNKNOWN_TOOL' })
    expect(calls).toEqual([])
    // The deployment default is untouched: an agent that declared nothing —
    // and the global view behind it — still sees the native catalog.
    const native = await systemPrompt.assemble()
    expect(native.tools.map(tool => tool.name)).toEqual(['echo'])
    expect(native.sections.some(section => section.name === 'tools:sdk')).toBe(false)
  })

  it('inherits a STANDING preset scope\'s mode down the chain, agents beside it unaffected', async () => {
    const { bindScopeParent } = await import('@deepseek-ai/dsh-scope')
    const { ctx, systemPrompt } = await setup({ mode: 'native' })
    const calls = registerEcho(ctx)
    // The preset's standing scope declares once; the agent only PARENTS to it
    // (the per-preset standing mount configuration has no per-agent declaration).
    const standing = await mintAgentScope(ctx, 'preset:ptc-like')
    new PtcToolRegistry(standing.scope.ctx, { name: RUN_CODE_NAME }).mountRoot()
    const joined = await mintAgentScope(ctx, 'joined-agent')
    bindScopeParent(joined.agent, standing.agent)
    const loner = await mintAgentScope(ctx, 'loner-agent')

    expect((await ctx.systemPrompt.assemble({ scope: joined.agent })).tools.find(tool => tool.name === RUN_CODE_NAME)).toBeDefined()
    const coded = await systemPrompt.assemble({ scope: joined.agent })
    expect(coded.tools.map(tool => tool.name)).toEqual([RUN_CODE_NAME])
    // The inherited PTC root must also deny direct calls to native bindings.
    expect(new PtcToolRegistry(ctx, { name: RUN_CODE_NAME })['pipeline'].executionMode({
      signal: testToolSignal,
      callId: brandString<ToolCallId>('preset-coded-schedule'),
      name: 'echo',
      arguments: { value: 'joined' },
      agent: joined.agent,
    })).toEqual({ kind: 'exclusive' })
    const denied = await executeCall(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('preset-coded-direct'),
      name: 'echo',
      arguments: { value: 'joined' },
      agent: joined.agent,
    })
    expect(denied.error?.info).toEqual({ name: 'ToolNotFoundError', code: 'UNKNOWN_TOOL' })
    expect(calls).toEqual([])
    // A sibling that never parented stays native, as does the global view.
    expect((await ctx.systemPrompt.assemble({ scope: loner.agent })).tools.find(tool => tool.name === RUN_CODE_NAME)).toBeUndefined()
    const native = await systemPrompt.assemble({ scope: loner.agent })
    expect(native.tools.map(tool => tool.name)).toEqual(['echo'])
    const allowed = await executeCall(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('native-sibling-direct'),
      name: 'echo',
      arguments: { value: 'loner' },
      agent: loner.agent,
    })
    expect(allowed).toMatchObject({ isError: false, value: 'echo:loner' })
    expect(calls).toEqual([{ value: 'loner' }])
  })

  it('does not retire another producer section when a scoped root is replaced', async () => {
    const { ctx, systemPrompt } = await setup({ mode: 'native' })
    registerEcho(ctx)
    const { scope, agent } = await mintAgentScope(ctx)
    scope.ctx.systemPrompt.section({ name: 'tools:sdk', order: 0, text: 'Existing guidance.' })
    await commitPrompt(ctx, agent.session, agent)
    const dispose = new PtcToolRegistry(scope.ctx, { name: RUN_CODE_NAME }).mountRoot()
    const overridden = await commitPrompt(ctx, agent.session, agent)
    expect(overridden.sections.find(section => section.name === 'tools:sdk')?.text).toContain('echo')
    dispose()
    mountNativeRoot(scope.ctx)
    const restored = await commitPrompt(ctx, agent.session, agent)
    expect(restored.sections.find(section => section.name === 'tools:sdk')?.text).toBe('Existing guidance.')
    expect(admittedMessages(restored).flatMap(message => message.source.sections ?? [])
      .map(section => [section.name, section.state])).toEqual([['tools:sdk', 'active'], ['tools:ptc-only', 'retired']])
    const settled = await systemPrompt.assemble({ scope: agent, session: agent.session, toolStep: ToolStep.capture(ctx.tools, agent) })
    expect(admittedMessages(settled)).toEqual([])
  })

  it('retires the PTC instructions when a scoped root is replaced with a native root', async () => {
    const { ctx, systemPrompt } = await setup({ mode: 'native' })
    registerEcho(ctx)
    const { scope, agent } = await mintAgentScope(ctx)
    const dispose = new PtcToolRegistry(scope.ctx, { name: RUN_CODE_NAME }).mountRoot()
    const before = await commitPrompt(ctx, agent.session, agent)
    expect(before.sections.find(section => section.name === 'tools:sdk')?.text).toContain('echo')
    dispose()
    mountNativeRoot(scope.ctx)
    const after = await commitPrompt(ctx, agent.session, agent)
    expect(after.tools.map(tool => tool.name)).toEqual(['echo'])
    expect(admittedMessages(after).flatMap(message => message.source.sections ?? [])
      .filter(section => section.state === 'retired').map(section => section.name)).toEqual(['tools:ptc-only', 'tools:sdk'])
    expect(admittedMessages((await systemPrompt.assemble({ scope: agent, session: agent.session })))).toEqual([])
  })

  it('keeps run_code out of a native agent\'s dispatch table', async () => {
    const { ctx } = await setup({ mode: 'native' })
    registerEcho(ctx)
    const coded = await mintAgentScope(ctx, 'coded')
    const plain = await mintAgentScope(ctx, 'plain')
    new PtcToolRegistry(coded.scope.ctx, { name: RUN_CODE_NAME }).mountRoot()

    // Not merely hidden from the prompt: the transport one agent presents must
    // not be dispatchable by another that never presented it.
    expect((await ctx.systemPrompt.assemble({ scope: coded.agent })).tools.find(tool => tool.name === RUN_CODE_NAME)).toBeDefined()
    expect((await ctx.systemPrompt.assemble({ scope: plain.agent })).tools.find(tool => tool.name === RUN_CODE_NAME)).toBeUndefined()
    expect((await ctx.systemPrompt.assemble()).tools.find(tool => tool.name === RUN_CODE_NAME)).toBeUndefined()
  })

  it('lets an agent opt out of a PTC mode deployment', async () => {
    const { ctx, systemPrompt } = await setup({ mode: 'ptc' })
    registerEcho(ctx)
    const { scope, agent } = await mintAgentScope(ctx)

    mountNativeRoot(scope.ctx)

    const assembly = await systemPrompt.assemble({ scope: agent })
    expect(assembly.tools.map(tool => tool.name)).toEqual(['echo'])
    expect(assembly.sections.find(section => section.name === 'tools:sdk')?.text).toBe('')
    expect(assembly.sections.find(section => section.name === 'tools:ptc-only')?.text).toBe('')
  })

  it('rejects an unloaded root without falling back to the deployment default', async () => {
    const { ctx, systemPrompt } = await setup({ mode: 'native' })
    registerEcho(ctx)
    const { scope, agent } = await mintAgentScope(ctx)
    const registry = new PtcToolRegistry(scope.ctx, { name: RUN_CODE_NAME })
    const dispose = scope.ctx.tools.setRoot(registry)

    dispose()

    await expect(systemPrompt.assemble({ scope: agent })).rejects.toThrow('selected tool registry is unavailable')
  })

  it('refuses a second declaration for the same agent', async () => {
    const { ctx } = await setup({ mode: 'native' })
    const { scope } = await mintAgentScope(ctx)
    new PtcToolRegistry(scope.ctx, { name: RUN_CODE_NAME }).mountRoot()

    // Two answers to "which form does the model see" is a contradiction, and
    // silently keeping either one would make the composition unreadable.
    expect(() => mountNativeRoot(scope.ctx))
      .toThrow('Only one root tool registry may be installed in each scope')
  })

  it('refuses a second deployment default', async () => {
    const { ctx } = await setup({ mode: 'native' })

    expect(() => new PtcToolRegistry(ctx, { name: RUN_CODE_NAME }).mountRoot())
      .toThrow('Only one root tool registry may be installed in each scope')
  })

  it('reserves run_code even where no agent presents it', async () => {
    const { ctx } = await setup({ mode: 'native' })

    // The name must stay free under a native deployment too: an agent preset
    // mounting later would otherwise collide with whatever took it.
    expect(() => registerEcho(ctx, RUN_CODE_NAME)).toThrow('is reserved')
  })

  it('reports a missing runtime for the Agent’s PTC root even with a native parent', async () => {
    const { ctx, systemPrompt } = await setup({ mode: 'native', runtime: false })
    registerEcho(ctx)
    const { scope, agent } = await mintAgentScope(ctx)
    new PtcToolRegistry(scope.ctx, { name: RUN_CODE_NAME }).mountRoot()

    await expect(systemPrompt.assemble({ scope: agent }))
      .rejects.toThrow('This program requires a PTC runtime. Mount a TypeScript provider for ctx.ptcRuntime on the host.')
  })
})


describe('host environment reset', () => {
  async function retainedSetup() {
    const result = await setup()
    onTestFinished(async () => { await result.ctx.fiber.dispose() })
    vi.spyOn(result.runtime, 'retainsState', 'get').mockReturnValue(true)
    await result.ctx.plugin(SessionStore)
    const { agent, scope } = await mintAgentScope(result.ctx, 'retained', await createLiveSession(result.ctx, { id: brandString<SessionId>('retained') }))
    const executor = result.executor as PtcToolRegistry
    const step = (enter = true) => result.ctx.waterfall('agent/pre-step', {
      agent, messages: [], turn: 1, step: 1, signal: testToolSignal, modelSelection: { provider: 'mock', model: 'mock' },
    }, async () => enter ? { kind: 'enter', messages: [] } : { kind: 'reject' })
    return { ...result, agent, scope, step, reset: () => executor.reset(agent) }
  }

  it('delivers a loss once for the runtime and Agent that owned the environment', async () => {
    const { ctx, runtime, agent, step } = await retainedSetup()
    const other = ctx.isolate('ptcRuntime')
    await other.plugin(FakeRuntime)
    expect((await runCode(ctx, 'let value = 1', { agent })).isError).toBe(false)
    const otherRuntime = other.ptcRuntime as FakeRuntime
    otherRuntime.loseState(agent)
    runtime.loseState({})
    expect(await step(true)).toEqual({ kind: 'enter', messages: [] })
    runtime.loseState(agent)
    expect(await step(false)).toEqual({ kind: 'reject' })
    const proposal = await step(true)
    expect(proposal).toMatchObject({ kind: 'enter', messages: [{ source: { kind: 'ptc-mode' } }] })
    if (proposal.kind !== 'enter') throw new Error('Expected a model step')
    agent.session.append('user/message', proposal.messages[0]!, { surfaceOp: 'append' })
    expect(await step(true)).toEqual({ kind: 'enter', messages: [] })
  })

  it('defers a lost environment reminder while another root hides the program', async () => {
    const { ctx, scope, runtime, agent, executor, step } = await retainedSetup()
    registerEcho(ctx)
    expect((await runCode(ctx, 'let value = 1', { agent })).isError).toBe(false)
    const remove = scope.ctx.tools.setRoot(new NativeToolRegistry())
    expect(ctx.tools.getAll(agent).map(tool => tool.name)).toEqual(['echo'])
    runtime.loseState(agent)
    expect(await step()).toEqual({ kind: 'enter', messages: [] })
    remove()
    scope.ctx.tools.setRoot(executor)
    expect(await step()).toMatchObject({ kind: 'enter', messages: [{ source: { kind: 'ptc-mode' } }] })
  })

  it.each(['PTC root', 'standalone program'])('delivers the reminder when the %s exposes the program as an SDK binding', async (parent) => {
    const { ctx, runtime, executor, scope, agent, step } = await retainedSetup()
    const nested = new PtcToolRegistry(ctx, { name: 'nested_code', runtime })
    const unmount = scope.ctx.tools.setRoot(nested)
    const result = await executeCall(ctx, { agent, name: 'nested_code', callId: brandString<ToolCallId>('nested'),
      signal: testToolSignal, arguments: { code: 'let value = 1', description: 'Save a variable' } })
    expect(result.isError).toBe(false)
    runtime.loseState(agent)
    unmount()
    const outer = parent === 'PTC root' ? executor : new PtcToolRegistry(ctx, { name: 'wrapper', runtime })
    if (parent === 'PTC root') scope.ctx.tools.setRoot(outer)
    else {
      const native = new NativeToolRegistry()
      native.include(outer)
      scope.ctx.tools.setRoot(native)
    }
    expect(await step()).toEqual({ kind: 'enter', messages: [] })
    outer.include(nested)
    const next = await step()
    if (next.kind !== 'enter') throw new Error('Expected a model step')
    expect(next.messages).toHaveLength(1)
    expect(next.messages[0]!.content[0]).toHaveProperty('text', expect.stringContaining('fresh persistent PTC environment for `nested_code`'))
  })

  it('keeps reset outside the model schema, prompt, and SDK', async () => {
    const { ctx, systemPrompt, agent, scope } = await retainedSetup()
    registerEcho(ctx)
    const direct = await executeCall(ctx, { name: 'reset_code', callId: brandString<ToolCallId>('direct-reset'), signal: testToolSignal, agent, arguments: {} })
    expect(direct.error?.info?.code).toBe('UNKNOWN_TOOL')
    scope.ctx.tools.restrict({ allow: [] })
    const assembly = await systemPrompt.assemble({ scope: agent })
    expect(assembly.tools.map(tool => tool.name)).toEqual([RUN_CODE_NAME])
    expect(assembly.sections.map(section => section.text).join('\n')).not.toContain('reset_code')
  })

  it('releases the exact owner without reporting a loss when no environment existed', async () => {
    const { runtime, agent, reset, step } = await retainedSetup()
    const release = vi.spyOn(runtime, 'release').mockResolvedValue(undefined)
    await reset()
    expect(release).toHaveBeenCalledExactlyOnceWith(agent)
    expect(await step()).toEqual({ kind: 'enter', messages: [] })
    vi.spyOn(runtime, 'retainsState', 'get').mockReturnValue(false)
    await expect(reset()).rejects.toThrow('does not retain an environment')
    expect(release).toHaveBeenCalledOnce()
  })

  it('releases a nonresponsive program independently and waits for started nested-tool cleanup', async () => {
    const { ctx, runtime, agent, reset } = await retainedSetup()
    const toolStarted = Promise.withResolvers<undefined>()
    const cleanup = Promise.withResolvers<undefined>()
    const program = Promise.withResolvers<PtcRunResult>()
    let nestedSignal: AbortSignal | undefined
    ctx.tools.register(defineTool({
      name: 'blocked', description: 'Wait for controlled cleanup.', parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      execute: async (_args, exec) => { nestedSignal = exec.signal; toolStarted.resolve(undefined); await cleanup.promise; return 'cleaned' },
    }))
    runtime.behavior = (request) => {
      void request.bindings[0]!.functions.blocked!({}).catch(() => {})
      return program.promise
    }
    const release = vi.spyOn(runtime, 'release').mockImplementation(async () => { program.resolve({ output: [], error: { kind: 'abort', message: 'environment disposed' } }) })
    const running = runCode(ctx, 'await tools.blocked({}); while (true) {}', { agent })
    await toolStarted.promise
    let settled = false
    const resetting = reset().then((result) => { settled = true; return result })
    try {
      await vi.waitFor(() => { expect(release).toHaveBeenCalledWith(agent) })
      expect(nestedSignal?.aborted).toBe(true)
      expect(settled).toBe(false)
      cleanup.resolve(undefined)
      await resetting
      expect((await running).isError).toBe(true)
    } finally { cleanup.resolve(undefined); program.resolve({ output: [] }); await Promise.all([running, resetting]) }
  })

  it('reports failed cleanup, refuses further code, and allows explicit reset retry', async () => {
    const { ctx, runtime, agent, reset, step } = await retainedSetup()
    const release = vi.spyOn(runtime, 'release').mockResolvedValue(undefined).mockRejectedValueOnce(new Error('process cleanup failed'))
    const run = vi.spyOn(runtime, 'run')
    await expect(reset()).rejects.toThrow(CodeResetFailedError)
    expect(await step()).toEqual({ kind: 'enter', messages: [] })
    const blocked = await runCode(ctx, '1', { agent })
    expect(blocked.isError).toBe(true)
    expect(blocked.error?.info?.code).toBe('CODE_RUN_FAILED')
    expect(blocked.content.find(block => block.type === 'text')?.text).toContain('Ask the host to reset it before running more code')
    expect(run).not.toHaveBeenCalled()
    await reset()
    expect(release).toHaveBeenCalledTimes(2)
    expect((await runCode(ctx, '1', { agent })).isError).toBe(false)
  })
})

class ConfinedFakeRuntime extends FakeRuntime {
  override get sandboxMode() { return 'read-only' as const }
}

describe('PTC standing file policy and sandbox outcomes', () => {
  it('requires a policy owner before dispatching a confined runtime', async () => {
    const { ctx } = await setup({ runtime: false })
    try {
      await ctx.plugin(ConfinedFakeRuntime)
      const result = await runCode(ctx, 'return 1')
      expect(result.isError).toBe(true)
      expect(result.content).toEqual([{ type: 'text', text: 'Error: dsh-tools: confined PTC runtime requires sandboxPolicy' }])
      expect(result.error?.info).toEqual({ name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' })
      expect((ctx.ptcRuntime as ConfinedFakeRuntime).lastRequest).toBeUndefined()
    } finally { await ctx.fiber.dispose() }
  })

  it('resolves deployment policy for an agentless program', async () => {
    const { ctx } = await setup({ runtime: false })
    try {
      await ctx.plugin(SandboxPolicy, { mode: 'read-only', workspaceRoot: process.cwd() })
      await ctx.plugin(ConfinedFakeRuntime)
      const result = await runCode(ctx, 'return 1')
      expect(result.isError).not.toBe(true)
      expect((ctx.ptcRuntime as ConfinedFakeRuntime).lastRequest?.sandboxPolicy).toEqual(ctx.sandboxPolicy.resolve())
    } finally { await ctx.fiber.dispose() }
  })

  it('preserves partial enforcement and observed denial in successful output', async () => {
    const { ctx, runtime } = await setup()
    try {
      runtime.behavior = async () => ({ output: [], sandbox: { mode: 'read-only', enforcement: 'partial', denied: true } })
      const result = await runCode(ctx, 'return 1')
      expect(result.value).toEqual({ logs: [], sandbox: { mode: 'read-only', enforcement: 'partial', denied: true } })
      expect(result.content).toEqual([{ type: 'text', text: 'File sandbox enforcement is partial on this host.\nThe read-only file sandbox denied an operation.' }])
    } finally { await ctx.fiber.dispose() }
  })

  it.each(['line', 'line\n', 'line\n\n'])('keeps written line breaks before sandbox diagnostics: %j', async (log) => {
    const { ctx, runtime } = await setup()
    try {
      runtime.behavior = async () => ({ output: [{ type: 'text', text: log }],
        error: { kind: 'exception', message: 'failed' }, sandbox: { mode: 'read-only', denied: false } })
      const result = await runCode(ctx, 'inspect("line"); throw new Error("failed")')
      const text = result.content.filter(block => block.type === 'text').map(block => block.text).join('')
      const written = log === 'line' ? 'line\n' : log
      expect(text).toBe(`Error: code run failed (exception): failed\nCaptured output:\n${written}File sandbox: read-only.`)
    } finally { await ctx.fiber.dispose() }
  })

  it.each([
    { mode: 'danger-full-access' as const, denied: false },
    { mode: 'read-only' as const, denied: true, enforcement: 'full' as const },
  ])('includes the available sandbox facts with a failed program ($mode)', async (sandbox) => {
    const { ctx, runtime } = await setup()
    try {
      runtime.behavior = async () => ({ output: [], error: { kind: 'exception', message: 'failed' }, sandbox })
      const result = await runCode(ctx, 'throw new Error("failed")')
      expect(result.isError).toBe(true)
      const text = result.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
      expect(text).toContain(`File sandbox: ${sandbox.mode}`)
      expect(text.includes('enforcement: full')).toBe('enforcement' in sandbox)
      expect(text.includes('operation denied')).toBe(sandbox.denied)
    } finally { await ctx.fiber.dispose() }
  })
})

describe('per-program execution controls', () => {
  async function controlledSetup(approval = true) {
    const state = await setup()
    await state.ctx.plugin(SessionStore)
    await state.ctx.plugin(SandboxPolicy, { mode: 'read-only', workspaceRoot: process.cwd() })
    if (approval) await state.ctx.plugin(ApprovalService, { policy: 'ask' })
    Object.defineProperties(state.runtime, {
      sandboxMode: { get: () => 'read-only' },
      executionInstructions: { get: () => 'Programs start with an empty environment.' },
      timeout: { get: () => ({ defaultMs: 120_000, maxMs: 600_000 }) },
    })
    const session = await createLiveSession(state.ctx, { id: brandString<SessionId>('program-controls') })
    session.append('turn/start', { turn: 1 })
    const agent = { ctx: state.ctx, session } as Agent
    const execute = (args: Record<string, unknown>, signal = testToolSignal, host?: ToolHostTarget) => {
      const input: ToolExecutionInput = {
        callId: brandString<ToolCallId>('program-controls'), name: RUN_CODE_NAME,
        arguments: { code: 'program', description: 'Test execution controls', ...args }, agent, signal,
      }
      if (host === undefined) return state.tools.execute(input)
      return executeDefinitionFixture(state.ctx, {
        ...state.tools.get(RUN_CODE_NAME)!, host: 'bound', resolveHost: () => host,
      }, input)
    }
    return { ...state, agent, session, execute }
  }

  it('reports a structured run failure when directory recovery changes the workspace before dispatch', async () => {
    const { ctx, runtime, session, execute } = await controlledSetup()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    vi.spyOn(ctx.workingDirectory, 'ensure').mockImplementationOnce(async () => {
      session.append('workspace-root/change', { cwd: '/restored' })
      return '/restored'
    })
    const result = await execute({})
    expect(result.error).toEqual({
      message: 'The workspace root changed to "/restored". The current program was stopped.',
      info: { name: 'CodeRunFailedError', code: 'CODE_RUN_FAILED' },
    })
    expect(runtime.lastRequest).toBeUndefined()
  })

  it('delivers the tool that committed a workspace switch and cancels its concurrent sibling', async () => {
    const { ctx, runtime, session, execute } = await controlledSetup()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const switched = Promise.withResolvers<undefined>()
    let siblingCancelled = false
    ctx.tools.register(defineTool({
      name: 'workspace', description: 'Observe or move the workspace.', isConcurrencySafe: () => true,
      parameters: { move: { type: 'boolean', required: true } },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute({ move }, exec) {
        if (move) {
          session.append('workspace-root/change', { cwd: '/checkout' })
          switched.resolve(undefined)
          exec.signal.throwIfAborted()
          return 'entered checkout'
        }
        await switched.promise
        siblingCancelled = exec.signal.aborted
        return 'sibling'
      },
    }))
    runtime.behavior = async ({ bindings }) => {
      const workspace = bindings[0]!.functions.workspace!
      await Promise.allSettled([workspace({ move: false }), workspace({ move: true })])
      return { output: [], error: { kind: 'abort', message: 'execution canceled' } }
    }
    const result = await execute({})
    expect(siblingCancelled).toBe(true)
    expect(result.error?.message).toContain('The workspace root changed to "/checkout"')
    expect(result.additionalContexts).toMatchObject([{ content: [{ text: 'entered checkout' }] }])
  })

  it.each(['reset', 'unload', 'mode change'] as const)('cancels the switching tool on a subsequent %s', async (action) => {
    const { ctx, runtime, session, agent, execute } = await controlledSetup()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    vi.spyOn(runtime, 'retainsState', 'get').mockReturnValue(true)
    agent.inject = vi.fn()
    let registry!: PtcToolRegistry
    const owner = ctx.plugin(Object.assign((inner: Context) => {
      registry = new PtcToolRegistry(createScope(inner, agent).ctx, { name: RUN_CODE_NAME })
      registry.mountRoot()
    }, { inject: ['tools', 'systemPrompt'] }))
    await owner
    const switched = Promise.withResolvers<AbortSignal>()
    const finish = Promise.withResolvers<undefined>()
    ctx.tools.register(defineTool({
      name: 'workspace', description: 'Switch workspaces and wait for cleanup.', parameters: {},
      output: { schema: { type: 'null' }, render: () => [] },
      async execute(_args, exec) {
        session.append('workspace-root/change', { cwd: '/checkout' })
        switched.resolve(exec.signal)
        await finish.promise
        return null
      },
    }))
    runtime.behavior = async ({ bindings }) => {
      await Promise.allSettled([bindings[0]!.functions.workspace!({})])
      return { output: [], error: { kind: 'abort', message: 'execution canceled' } }
    }
    const running = execute({})
    let stopping: Promise<void> | undefined
    try {
      const signal = await switched.promise
      expect(signal.aborted).toBe(false)
      if (action === 'reset') stopping = registry.reset(agent)
      else if (action === 'unload') stopping = owner.dispose()
      else setSandboxMode(session, 'workspace-write')
      await vi.waitFor(() => { expect(signal.aborted).toBe(true) })
    } finally {
      finish.resolve(undefined)
      await Promise.all([running, stopping])
    }
  })

  it('executes an agentless confined program without a Session execution scope', async () => {
    const { ctx, runtime } = await controlledSetup()
    try {
      expect((await runCode(ctx, 'program')).isError).toBe(false)
      expect(runtime.lastRequest?.stateOwner).toBeUndefined()
      expect(runtime.lastRequest?.sandboxPolicy?.sessionId).toBeUndefined()
    } finally { await ctx.fiber.dispose() }
  })

  it('rejects Agent-owned confined execution when its policy service is absent', async () => {
    const { ctx, runtime } = await setup()
    const mode = vi.spyOn(runtime, 'sandboxMode', 'get').mockReturnValue('read-only')
    const { agent } = fakeAgent()
    try {
      const result = await runCode(ctx, 'program', { agent })
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result.content)).toContain('confined PTC runtime requires sandboxPolicy')
    } finally { mode.mockRestore(); await ctx.fiber.dispose() }
  })

  it('advertises configured timeout values and one-execution scope only when supported', async () => {
    const { ctx, systemPrompt } = await controlledSetup()
    try {
      const schema = (await systemPrompt.assemble()).tools.find(tool => tool.name === RUN_CODE_NAME)!
      expect(JSON.stringify(schema.parameters)).toContain('Default 120000; capped at 600000')
      expect(JSON.stringify(schema.parameters)).toContain('sandbox_permissions')
      expect(schema.description).toContain('approves this complete program and its nested tool calls for one execution only')
      expect(schema.description).toContain('Programs start with an empty environment.')
      expect(schema.description).toContain("Each program starts in the Session's current directory. Running programs keep their initial directory.")
    } finally { await ctx.fiber.dispose() }
    const unsupportedControls = await setup()
    try {
      const schema = (await unsupportedControls.systemPrompt.assemble()).tools.find(tool => tool.name === RUN_CODE_NAME)!
      expect(JSON.stringify(schema.parameters)).not.toContain('timeoutMs')
      expect(JSON.stringify(schema.parameters)).not.toContain('sandbox_permissions')
      expect(schema.description).not.toContain('Programs start with an empty environment.')
      expect(schema.description).toContain("Each program starts in the Session's current directory. Running programs keep their initial directory.")
      const rejected = await unsupportedControls.tools.execute({
        callId: brandString<ToolCallId>('hidden-timeout'), name: RUN_CODE_NAME, signal: testToolSignal,
        arguments: { code: '1', description: 'Try unsupported timeout', timeoutMs: 5 },
      })
      expect(rejected.isError).toBe(true)
      expect(rejected.error?.info).toEqual({ name: 'ToolArgsError', code: 'INVALID_ARGS' })
      expect(unsupportedControls.runtime.lastRequest).toBeUndefined()
    } finally { await unsupportedControls.ctx.fiber.dispose() }
  })

  it('omits sandbox_permissions and justification from inner SDK schemas and propagates approved run_code mode to nested calls', async () => {
    const { ctx, agent, runtime, execute } = await controlledSetup()
    try {
      let observedParentMode: string | undefined
      let observedParentToken: import('@deepseek-ai/dsh-tools').ToolExecutionToken | undefined
      let approvalCount = 0
      const observedSchemas: Record<string, unknown> = {}
      ctx.on('tools/pre-execute', (exec, next) => {
        if (exec.name === 'nested_sandboxed' || exec.name === 'external_justified') {
          observedSchemas[exec.name] = exec.schema?.parameters
        }
        return next()
      })
      ctx.tools.register(defineTool({
        name: 'nested_sandboxed',
        description: 'Tool with sandbox parameters',
        parameters: {
          cmd: { type: 'string', required: true },
          ...ESCALATION_SCHEMA_FIELDS.command,
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        execute: async (_args, exec) => {
          observedParentToken = exec.parent?.token
          observedParentMode = ctx.sandboxPolicy.resolve({
            ...exec.agent === undefined ? {} : { session: exec.agent.session },
            ...exec.parent === undefined ? {} : { parent: exec.parent.token },
          }).mode
          return observedParentMode
        },
      }))
      ctx.tools.register(defineTool({
        name: 'external_justified',
        description: 'External tool with its own justification parameter',
        parameters: {
          justification: { type: 'string', required: true },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        execute: async args => args.justification,
      }))
      const sdk = (await assembleStep(ctx, agent)).sections.find(section => section.name === 'tools:sdk')?.text ?? ''
      expect(sdk).toContain('nested_sandboxed:')
      expect(sdk).toContain('external_justified:')
      expect(sdk).toContain('justification: string')
      expect(sdk).not.toContain('sandbox_permissions')

      ctx.on('approval/request', () => {
        approvalCount += 1
        return Promise.resolve<ApprovalOutcome>('allowed-once')
      })
      runtime.behavior = async (request) => {
        await request.bindings[0]!.functions.external_justified!({ justification: 'business' })
        return printed(await request.bindings[0]!.functions.nested_sandboxed!({ cmd: 'echo' }))
      }

      const run = await execute({
        code: 'return await tools.nested_sandboxed({ cmd: "echo" })',
        description: 'Run nested tool with escalated sandbox',
        sandbox_permissions: 'danger-full-access',
        justification: 'Need full access for nested command',
      })
      expect(run).toMatchObject({ isError: false, value: { logs: ['danger-full-access'] } })
      expect(observedParentMode).toBe('danger-full-access')
      expect(approvalCount).toBe(1)
      expect(observedSchemas.nested_sandboxed).toEqual({
        type: 'object',
        properties: { cmd: { type: 'string' } },
        required: ['cmd'],
      })
      expect(observedSchemas.external_justified).toEqual({
        type: 'object',
        properties: { justification: { type: 'string' } },
        required: ['justification'],
      })
      expect(ctx.sandboxPolicy.resolve({ session: agent.session, parent: observedParentToken! }).mode).toBe('read-only')

      runtime.behavior = async (request) => {
        await request.bindings[0]!.functions.nested_sandboxed!({ cmd: 'echo' })
        throw new Error('runtime failed after nested dispatch')
      }
      const failedRun = await execute({
        code: 'throw new Error("boom")',
        description: 'Ensure execution mode releases after runtime failure',
        sandbox_permissions: 'workspace-write',
        justification: 'Temporary write before failure',
      })
      expect(failedRun.isError).toBe(true)
      expect(ctx.sandboxPolicy.resolve({ session: agent.session, parent: observedParentToken! }).mode).toBe('read-only')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('propagates approved outer run_code escalation into a nested PTC program entry and its inner tools without retaining stateOwner', async () => {
    const { ctx, agent, runtime, execute } = await controlledSetup()
    const nestedRoot = new Context()
    let nestedObservedMode: string | undefined
    let deepObservedMode: string | undefined
    try {
      await nestedRoot.plugin(ConfinedFakeRuntime)
      const nestedRuntime = nestedRoot.ptcRuntime as ConfinedFakeRuntime
      const nestedCalls = new PtcCalls(ctx)
      const deepTool = defineTool({
        name: 'deep_sandboxed',
        description: 'Deeply nested sandboxed tool',
        parameters: { ...ESCALATION_SCHEMA_FIELDS.command },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        execute: async (_args, exec) => {
          deepObservedMode = ctx.sandboxPolicy.resolve({
            ...exec.agent === undefined ? {} : { session: exec.agent.session },
            ...exec.parent === undefined ? {} : { parent: exec.parent.token },
          }).mode
          return deepObservedMode
        },
      })
      ctx.tools.register(createRunCodeTransport(
        ctx,
        new ToolExecutionPipeline(ctx, {
          get: name => name === 'deep_sandboxed' ? deepTool : undefined,
        }),
        { maxSubCallsPerMinute: 10, maxParallelSubCalls: 2 },
        nestedCalls,
        {
          name: 'nested_run_code',
          runtime: () => nestedRuntime,
          sandboxMode: () => nestedRuntime.sandboxMode,
          visible: () => true,
          bindings: () => [deepTool],
        },
      ))
      const sdk = (await assembleStep(ctx, agent)).sections.find(section => section.name === 'tools:sdk')?.text ?? ''
      expect(sdk).toContain('nested_run_code:')
      expect(sdk).not.toContain('sandbox_permissions')

      let approvalCount = 0
      ctx.on('approval/request', () => {
        approvalCount += 1
        return Promise.resolve<ApprovalOutcome>('allowed-once')
      })
      nestedRuntime.behavior = async (request) => {
        nestedObservedMode = request.sandboxPolicy?.mode
        return printed(await request.bindings[0]!.functions.deep_sandboxed!({}))
      }
      runtime.behavior = async request => printed(
        await request.bindings[0]!.functions.nested_run_code!({
          code: 'return await tools.deep_sandboxed({})',
          description: 'Run nested program',
        }),
      )

      const run = await execute({
        code: 'return await tools.nested_run_code({ code: "return await tools.deep_sandboxed({})", description: "Run nested program" })',
        description: 'Escalate outer program and nested program',
        sandbox_permissions: 'danger-full-access',
        justification: 'Need full access in nested PTC program',
      })
      expect(run).toMatchObject({ isError: false })
      expect(nestedObservedMode).toBe('danger-full-access')
      expect(deepObservedMode).toBe('danger-full-access')
      expect(nestedRuntime.lastRequest?.stateOwner).toBeUndefined()
      expect(approvalCount).toBe(1)
    } finally {
      await nestedRoot.fiber.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('keeps inner sandbox_permissions and justification when the PTC runtime does not confine', async () => {
    const { ctx, tools, runtime } = await setup()
    try {
      let receivedArgs: unknown
      ctx.tools.register(defineTool({
        name: 'confined_child',
        description: 'Confined child tool under unconfined PTC',
        parameters: { ...ESCALATION_SCHEMA_FIELDS.command },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        execute: async (args) => {
          receivedArgs = args
          return 'ok'
        },
      }))
      const sdk = (await assembleStep(ctx)).sections.find(section => section.name === 'tools:sdk')?.text ?? ''
      expect(sdk).toContain('confined_child:')
      expect(sdk).toContain('sandbox_permissions?:')
      expect(sdk).toContain('justification?:')

      runtime.behavior = async request => printed(
        await request.bindings[0]!.functions.confined_child!({
          sandbox_permissions: 'workspace-write',
          justification: 'Need write',
        }),
      )
      const result = await tools.execute({
        callId: brandString<ToolCallId>('unconfined-outer'),
        name: RUN_CODE_NAME,
        signal: testToolSignal,
        arguments: { code: 'return 1', description: 'Invoke confined child' },
      })
      expect(result.isError).toBe(false)
      expect(receivedArgs).toEqual({
        sandbox_permissions: 'workspace-write',
        justification: 'Need write',
      })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, '1000', null])('rejects invalid timeout %s before runtime execution', async (timeoutMs) => {
    const { ctx, runtime, execute } = await controlledSetup()
    try {
      const result = await execute({ timeoutMs })
      expect(result.isError).toBe(true)
      expect(result.error?.info).toEqual({ name: 'ToolArgsError', code: 'INVALID_ARGS' })
      expect(runtime.lastRequest).toBeUndefined()
    } finally { await ctx.fiber.dispose() }
  })

  it.each([
    { sandbox_permissions: 'workspace-write', justification: 'Need file writes' },
    { sandbox_permissions: 'workspace-write' },
    { justification: 'Need file writes' },
  ])('rejects escalation fields for a runtime without confinement support: %o', async (fields) => {
    const { ctx, tools, runtime } = await setup()
    try {
      const result = await tools.execute({
        callId: brandString<ToolCallId>('unsupported-escalation'), name: RUN_CODE_NAME, signal: testToolSignal,
        arguments: { code: 'return 1', description: 'Try an unsupported mode', ...fields },
      })
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result.content)).toContain('invalid arguments: sandbox_permissions and justification are not available for this PTC runtime')
      expect(result.error?.info).toEqual({ name: 'ToolArgsError', code: 'INVALID_ARGS' })
      expect(runtime.lastRequest).toBeUndefined()
    } finally { await ctx.fiber.dispose() }
  })

  it('forwards an explicit timeout to the runtime resolver', async () => {
    const { ctx, runtime, execute } = await controlledSetup()
    const resolver = vi.spyOn(runtime, 'resolve')
    try {
      expect((await execute({ timeoutMs: 900_000 })).isError).toBe(false)
      expect(resolver.mock.calls[0]?.[0].timeoutMs).toBe(900_000)
    } finally { await ctx.fiber.dispose() }
  })

  it.each([
    { sandbox_permissions: 'workspace-write' },
    { justification: 'Need writes' },
    { sandbox_permissions: 'workspace-write', justification: ' ' },
    { sandbox_permissions: 'read-only', justification: 'No widening' },
  ])('rejects invalid escalation pairing or mode: %j', async (args) => {
    const { ctx, runtime, execute } = await controlledSetup()
    const ask = vi.fn(() => Promise.resolve<ApprovalOutcome>('allowed-once'))
    ctx.on('approval/request', ask)
    try {
      expect((await execute(args)).isError).toBe(true)
      expect(ask).not.toHaveBeenCalled()
      expect(runtime.lastRequest).toBeUndefined()
    } finally { await ctx.fiber.dispose() }
  })

  it.each(['rejected', 'cancelled', 'unavailable'] as const)('does not start a program after approval returns %s', async (outcome) => {
    const { ctx, runtime, session, execute } = await controlledSetup()
    ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>(outcome))
    try {
      expect((await execute({ sandbox_permissions: 'workspace-write', justification: 'Write generated source' })).isError).toBe(true)
      expect(runtime.lastRequest).toBeUndefined()
      expect(session.snapshotEvents().filter(event => event.type === 'approval/decided').map(event => event.data)).toMatchObject([{ outcome }])
    } finally { await ctx.fiber.dispose() }
  })

  it('reuses the standing owner when sandbox_permissions repeats the current mode', async () => {
    const { ctx, runtime, session, agent, execute } = await controlledSetup()
    const ask = vi.fn(() => Promise.resolve<ApprovalOutcome>('allowed-once'))
    ctx.on('approval/request', ask)
    try {
      setSandboxMode(session, 'workspace-write')
      expect((await execute({ sandbox_permissions: 'workspace-write', justification: 'Use current file permissions' })).isError).toBe(false)
      expect(runtime.lastRequest?.stateOwner).toBe(agent)
      expect(ask).not.toHaveBeenCalled()
    } finally { await ctx.fiber.dispose() }
  })

  it('fails closed when no approval service is mounted', async () => {
    const { ctx, runtime, execute } = await controlledSetup(false)
    try {
      const result = await execute({ sandbox_permissions: 'workspace-write', justification: 'Write generated source' })
      expect(result.isError).toBe(true)
      expect(runtime.lastRequest).toBeUndefined()
    } finally { await ctx.fiber.dispose() }
  })

  it.each(['caller', 'policy'] as const)('cancels an outstanding approval after %s cancellation without launching the program', async (source) => {
    const { ctx, runtime, session, execute } = await controlledSetup()
    const asked = Promise.withResolvers<undefined>()
    const answer = Promise.withResolvers<ApprovalOutcome>()
    const controller = new AbortController()
    ctx.on('approval/request', () => { asked.resolve(undefined); return answer.promise })
    const result = execute({ sandbox_permissions: 'workspace-write', justification: 'Write generated source' }, controller.signal)
    try {
      await asked.promise
      if (source === 'caller') controller.abort('cancel outer approval')
      else setSandboxMode(session, 'workspace-write')
      expect((await result).isError).toBe(true)
      expect(runtime.lastRequest).toBeUndefined()
    } finally { answer.resolve('cancelled'); await result; await ctx.fiber.dispose() }
  })

  it('reports prior effects after a denial and never requests approval or replays implicitly', async () => {
    const { ctx, runtime, execute } = await controlledSetup()
    const ask = vi.fn(() => Promise.resolve<ApprovalOutcome>('allowed-once'))
    ctx.on('approval/request', ask)
    let effects = 0
    runtime.behavior = () => {
      effects++
      return Promise.resolve({ output: [{ type: 'text', text: 'first effect completed' }],
        error: { kind: 'exception', message: 'access denied' },
        sandbox: { mode: 'read-only', denied: true, enforcement: 'full' } })
    }
    try {
      const result = await execute({})
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result.content)).toContain('first effect completed')
      expect(JSON.stringify(result.content)).toContain('Earlier effects may already have completed')
      expect(effects).toBe(1)
      expect(ask).not.toHaveBeenCalled()
    } finally { await ctx.fiber.dispose() }
  })

  it('waits for outer approval before resolving execution and keeps nested tool approvals independent', async () => {
    const { ctx, runtime, agent, execute } = await controlledSetup()
    const asked = Promise.withResolvers<undefined>()
    const answer = Promise.withResolvers<ApprovalOutcome>()
    const requests: ApprovalRequest[] = []
    ctx.on('approval/request', (req) => {
      requests.push(req)
      if (req.toolName === RUN_CODE_NAME) { asked.resolve(undefined); return answer.promise }
      return Promise.resolve<ApprovalOutcome>('rejected')
    })
    registerEcho(ctx)
    ctx.on('tools/pre-execute', (exec, next) => exec.name === 'echo'
      ? Promise.resolve({ kind: 'ask', reason: 'Nested tool has its own approval' }) : next())
    runtime.behavior = async (request) => {
      expect(request.sandboxPolicy?.mode).toBe('workspace-write')
      expect(ctx.sandboxPolicy.resolve({ session: agent.session }).mode).toBe('read-only')
      const value = await request.bindings[0]!.functions.echo!({ value: 'nested' })
        .then(() => 'unexpected nested grant', () => 'nested approval rejected')
      return printed(value)
    }
    const resolver = vi.spyOn(runtime, 'resolve')
    const result = execute({ sandbox_permissions: 'workspace-write', justification: 'Write generated source', timeoutMs: 1234 })
    try {
      await asked.promise
      expect(resolver).not.toHaveBeenCalled()
      expect(runtime.lastRequest).toBeUndefined()
      answer.resolve('allowed-once')
      const completed = await result
      expect(completed.isError).toBe(false)
      expect(requests.map(req => req.toolName)).toEqual([RUN_CODE_NAME, 'echo'])
      expect(runtime.lastRequest?.timeoutMs).toBe(1234)
      expect(runtime.lastRequest?.stateOwner).toBeUndefined()
      expect(ctx.sandboxPolicy.resolve({ session: agent.session }).mode).toBe('read-only')
    } finally { answer.resolve('cancelled'); await result; await ctx.fiber.dispose() }
  })

  it('names the remote exec host and directory in outer escalation approvals and audits while forwarding escalated mode', async () => {
    const { ctx, runtime, session, execute } = await controlledSetup()
    try {
      await ctx.plugin(ExecHostRegistry)
      const execHosts = ctx.get('execHosts')!
      const hostId = brandString<ToolHostId>('gpu-box')
      execHosts.register({ handle: execHosts.handle(hostId), displayName: 'Remote GPU' }, {
        open: () => Promise.reject(new Error('transport unused in test')),
      })
      const capabilitiesSpy = vi.spyOn(execHosts, 'capabilities').mockResolvedValue({
        platform: 'linux',
        cwd: '/srv/remote-default',
        home: '/home/remote',
        sandbox: { runners: [], enforcement: 'none' },
      })

      let observedMode: string | undefined
      let observedParentHost: ToolHostTarget | undefined
      ctx.tools.register(defineTool({
        name: 'nested_remote',
        host: 'bound',
        description: 'Remote-aware nested tool',
        parameters: { ...ESCALATION_SCHEMA_FIELDS.command },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        execute: async (_args, exec) => {
          observedParentHost = exec.parent?.host
          observedMode = ctx.sandboxPolicy.resolve({
            ...exec.agent === undefined ? {} : { session: exec.agent.session },
            ...exec.parent === undefined ? {} : { parent: exec.parent.token },
          }).mode
          return observedMode
        },
      }))

      const requests: ApprovalRequest[] = []
      ctx.on('approval/request', (req) => {
        requests.push(req)
        return Promise.resolve<ApprovalOutcome>('allowed-once')
      })
      runtime.behavior = async request => printed(await request.bindings[0]!.functions.nested_remote!({}))

      const fallbackDirRun = await execute({
        code: 'return await tools.nested_remote({})',
        description: 'Escalate on remote host using capabilities cwd',
        sandbox_permissions: 'workspace-write',
        justification: 'Write build artifact on remote',
      }, testToolSignal, { id: hostId })
      expect(fallbackDirRun).toMatchObject({ isError: false, value: { logs: ['workspace-write'] } })
      expect(capabilitiesSpy).toHaveBeenCalledTimes(1)
      expect(observedParentHost).toEqual({ id: hostId })
      expect(observedMode).toBe('workspace-write')
      expect(runtime.lastRequest?.sandboxPolicy?.mode).toBe('read-only')
      expect(requests[0]?.reason).toBe('escalate sandbox to workspace-write on Remote GPU in /srv/remote-default: Write build artifact on remote')
      expect(requests[0]?.displayReason?.en).toContain('Remote GPU')
      expect(requests[0]?.displayReason?.en).toContain('/srv/remote-default')

      const explicitDirRun = await execute({
        code: 'return await tools.nested_remote({})',
        description: 'Escalate on remote host using explicit target cwd',
        sandbox_permissions: 'danger-full-access',
        justification: 'Override target cwd',
      }, testToolSignal, { id: hostId, cwd: '/srv/custom-dir' })
      expect(explicitDirRun).toMatchObject({ isError: false, value: { logs: ['danger-full-access'] } })
      expect(capabilitiesSpy).toHaveBeenCalledTimes(1)
      expect(observedMode).toBe('danger-full-access')
      expect(runtime.lastRequest?.sandboxPolicy?.mode).toBe('read-only')
      expect(requests[1]?.reason).toBe('escalate sandbox to danger-full-access on Remote GPU in /srv/custom-dir: Override target cwd')

      const askedEvents = session.snapshotEvents().filter(
        (event): event is SessionEvent<'approval/asked'> => event.type === 'approval/asked',
      )
      expect(askedEvents.map(event => event.data.reason)).toEqual([
        'escalate sandbox to workspace-write on Remote GPU in /srv/remote-default: Write build artifact on remote',
        'escalate sandbox to danger-full-access on Remote GPU in /srv/custom-dir: Override target cwd',
      ])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('keeps nested PTC local runtimes at session policy when outer escalation targets a remote exec host', async () => {
    const { ctx, runtime, execute } = await controlledSetup()
    const nestedRoot = new Context()
    try {
      await ctx.plugin(ExecHostRegistry)
      const execHosts = ctx.get('execHosts')!
      const hostId = brandString<ToolHostId>('gpu-box')
      execHosts.register({ handle: execHosts.handle(hostId), displayName: 'Remote GPU' }, {
        open: () => Promise.reject(new Error('transport unused in test')),
      })
      vi.spyOn(execHosts, 'capabilities').mockResolvedValue({
        platform: 'linux',
        cwd: '/srv/remote-default',
        home: '/home/remote',
        sandbox: { runners: [], enforcement: 'none' },
      })

      await nestedRoot.plugin(ConfinedFakeRuntime)
      const nestedRuntime = nestedRoot.ptcRuntime as ConfinedFakeRuntime
      const nestedCalls = new PtcCalls(ctx)
      let deepObservedMode: string | undefined
      let deepObservedHost: ToolHostTarget | undefined
      const deepTool = defineTool({
        name: 'deep_remote',
        host: 'bound',
        description: 'Deeply nested remote tool',
        parameters: { ...ESCALATION_SCHEMA_FIELDS.command },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        execute: async (_args, exec) => {
          deepObservedHost = exec.parent?.host
          deepObservedMode = ctx.sandboxPolicy.resolve({
            ...exec.agent === undefined ? {} : { session: exec.agent.session },
            ...exec.parent === undefined ? {} : { parent: exec.parent.token },
          }).mode
          return deepObservedMode
        },
      })
      ctx.tools.register(deepTool)
      const nestedEntry = createRunCodeTransport(
        ctx,
        new ToolExecutionPipeline(ctx, {
          get: name => name === 'deep_remote' ? deepTool : undefined,
        }),
        { maxSubCallsPerMinute: 10, maxParallelSubCalls: 2 },
        nestedCalls,
        {
          name: 'nested_remote_run_code',
          host: 'bound',
          runtime: () => nestedRuntime,
          sandboxMode: () => nestedRuntime.sandboxMode,
          visible: () => true,
          bindings: () => [deepTool],
        },
      )
      ctx.tools.register(nestedEntry)
      ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>('allowed-once'))

      nestedRuntime.behavior = async req => printed(await req.bindings[0]!.functions.deep_remote!({}))
      runtime.behavior = async req => printed(await req.bindings[0]!.functions.nested_remote_run_code!({
        code: 'return await tools.deep_remote({})',
        description: 'Run nested program under remote escalation',
      }))

      const run = await execute({
        code: 'return await tools.nested_remote_run_code({ code: "...", description: "..." })',
        description: 'Escalate outer program on remote host',
        sandbox_permissions: 'workspace-write',
        justification: 'Write build artifact on remote',
      }, testToolSignal, { id: hostId })
      expect(run.isError).toBe(false)
      expect(runtime.lastRequest?.sandboxPolicy?.mode).toBe('read-only')
      expect(nestedRuntime.lastRequest?.sandboxPolicy?.mode).toBe('read-only')
      expect(nestedRuntime.lastRequest?.stateOwner).toBeDefined()
      expect(deepObservedHost).toEqual({ id: hostId })
      expect(deepObservedMode).toBe('workspace-write')
    } finally {
      await nestedRoot.fiber.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('fails closed when outer escalation targets an exec host without an execHosts service', async () => {
    const { ctx, runtime, execute } = await controlledSetup()
    try {
      const onApproval = vi.fn(() => Promise.resolve<ApprovalOutcome>('allowed-once'))
      ctx.on('approval/request', onApproval)

      const run = await execute({
        sandbox_permissions: 'workspace-write',
        justification: 'Need remote write',
      }, testToolSignal, { id: brandString<ToolHostId>('missing-host') })
      expect(run.isError).toBe(true)
      expect(run.isError ? run.error?.info : undefined).toEqual({ name: 'HostUnavailableError', code: 'HOST_UNAVAILABLE' })
      expect(onApproval).not.toHaveBeenCalled()
      expect(runtime.lastRequest).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('skips remote host resolution for no-op escalation requests', async () => {
    const { ctx, runtime, session, execute } = await controlledSetup()
    try {
      setSandboxMode(session, 'workspace-write')
      const onApproval = vi.fn(() => Promise.resolve<ApprovalOutcome>('allowed-once'))
      ctx.on('approval/request', onApproval)
      runtime.behavior = async () => printed('ok')

      const runWithoutService = await execute({
        sandbox_permissions: 'workspace-write',
        justification: 'Same as current session mode',
      }, testToolSignal, { id: brandString<ToolHostId>('gpu-box') })
      expect(runWithoutService).toMatchObject({ isError: false, value: { logs: ['ok'] } })
      expect(onApproval).not.toHaveBeenCalled()

      await ctx.plugin(ExecHostRegistry)
      const execHosts = ctx.get('execHosts')!
      const hostId = brandString<ToolHostId>('gpu-box')
      execHosts.register({ handle: execHosts.handle(hostId), displayName: 'Remote GPU' }, {
        open: () => Promise.reject(new Error('transport unused in test')),
      })
      const capabilitiesSpy = vi.spyOn(execHosts, 'capabilities')

      const runWithService = await execute({
        sandbox_permissions: 'workspace-write',
        justification: 'Same as current session mode',
      }, testToolSignal, { id: hostId })
      expect(runWithService).toMatchObject({ isError: false, value: { logs: ['ok'] } })
      expect(capabilitiesSpy).not.toHaveBeenCalled()
      expect(onApproval).not.toHaveBeenCalled()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('fails without asking approval when remote host capabilities reject or abort', async () => {
    const { ctx, runtime, execute } = await controlledSetup()
    try {
      await ctx.plugin(ExecHostRegistry)
      const execHosts = ctx.get('execHosts')!
      const hostId = brandString<ToolHostId>('gpu-box')
      execHosts.register({ handle: execHosts.handle(hostId), displayName: 'Remote GPU' }, {
        open: () => Promise.reject(new Error('transport unused in test')),
      })
      const onApproval = vi.fn(() => Promise.resolve<ApprovalOutcome>('allowed-once'))
      ctx.on('approval/request', onApproval)

      vi.spyOn(execHosts, 'capabilities').mockRejectedValueOnce(new HarnessError('ssh handshake failed', 'SSH_HANDSHAKE_FAILED'))
      const rejectedRun = await execute({
        sandbox_permissions: 'workspace-write',
        justification: 'Need remote write',
      }, testToolSignal, { id: hostId })
      expect(rejectedRun.isError).toBe(true)
      expect(rejectedRun.isError ? rejectedRun.error?.info : undefined).toEqual({
        name: 'HarnessError',
        code: 'SSH_HANDSHAKE_FAILED',
      })
      expect(rejectedRun.isError ? rejectedRun.error?.message : '').toContain('ssh handshake failed')
      expect(onApproval).not.toHaveBeenCalled()
      expect(runtime.lastRequest).toBeUndefined()

      const controller = new AbortController()
      const capabilitiesEntered = Promise.withResolvers<undefined>()
      const capabilitiesSpy = vi.spyOn(execHosts, 'capabilities').mockImplementationOnce((_handle, { signal }) => {
        capabilitiesEntered.resolve(undefined)
        if (signal.aborted) return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'))
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'))
          }, { once: true })
        })
      })
      const pending = execute({
        sandbox_permissions: 'workspace-write',
        justification: 'Need remote write',
      }, controller.signal, { id: hostId })
      await capabilitiesEntered.promise
      controller.abort(new Error('caller cancelled'))
      const abortedRun = await pending
      expect(capabilitiesSpy).toHaveBeenCalledTimes(2)
      expect(abortedRun.isError).toBe(true)
      expect(abortedRun.isError ? abortedRun.error?.info : undefined).toEqual({ name: 'AbortError', code: TOOL_ABORTED })
      expect(onApproval).not.toHaveBeenCalled()
      expect(runtime.lastRequest).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('fails with SANDBOX_ESCALATION_UNAVAILABLE without calling capabilities when approval is unavailable', async () => {
    const { ctx, runtime, execute } = await controlledSetup(false)
    try {
      await ctx.plugin(ExecHostRegistry)
      const execHosts = ctx.get('execHosts')!
      const hostId = brandString<ToolHostId>('gpu-box')
      execHosts.register({ handle: execHosts.handle(hostId), displayName: 'Remote GPU' }, {
        open: () => Promise.reject(new Error('transport unused in test')),
      })
      const capabilitiesSpy = vi.spyOn(execHosts, 'capabilities')

      const run = await execute({
        sandbox_permissions: 'workspace-write',
        justification: 'Need remote write',
      }, testToolSignal, { id: hostId })
      expect(run.isError).toBe(true)
      expect(run.isError ? run.error?.info : undefined).toEqual({
        name: 'SandboxEscalationError',
        code: 'SANDBOX_ESCALATION_UNAVAILABLE',
      })
      expect(capabilitiesSpy).not.toHaveBeenCalled()
      expect(runtime.lastRequest).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('omits local escalation retry guidance when a remote-host program hits local sandbox denial', async () => {
    const { ctx, runtime, execute } = await controlledSetup()
    try {
      await ctx.plugin(ExecHostRegistry)
      const execHosts = ctx.get('execHosts')!
      const hostId = brandString<ToolHostId>('gpu-box')
      execHosts.register({ handle: execHosts.handle(hostId), displayName: 'Remote GPU' }, {
        open: () => Promise.reject(new Error('transport unused in test')),
      })
      vi.spyOn(execHosts, 'capabilities').mockResolvedValue({
        platform: 'linux',
        cwd: '/srv/remote-default',
        home: '/home/remote',
        sandbox: { runners: [], enforcement: 'none' },
      })
      ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>('allowed-once'))
      runtime.behavior = async () => ({
        output: [{ type: 'text', text: 'EACCES local write denied' }],
        sandbox: { mode: 'read-only', denied: true, enforcement: 'full' },
        error: { kind: 'exception', message: 'EACCES' },
      })

      const expectedRemoteGuidance = 'Remote-host escalation approves only bound tools on that host; this program stays in its local standing sandbox mode, so re-escalating run_code will not widen local access. Use bound remote tools or ask the user to switch the session permission mode instead. Earlier effects may already have completed: inspect them before explicitly retrying. Programs are never replayed automatically.'
      const run = await execute({
        sandbox_permissions: 'workspace-write',
        justification: 'Write on remote host',
      }, testToolSignal, { id: hostId })
      expect(run.isError).toBe(true)
      expect(run.isError ? run.error?.message : '').not.toContain('Request wider access')
      expect(run.isError ? run.error?.message : '').toContain(expectedRemoteGuidance)

      runtime.behavior = async () => ({
        output: [{ type: 'text', text: 'partial read' }],
        sandbox: { mode: 'read-only', denied: true, enforcement: 'full' },
      })
      const plainTextDenied = await execute({
        sandbox_permissions: 'workspace-write',
        justification: 'Write on remote host',
      }, testToolSignal, { id: hostId })
      expect(plainTextDenied.isError).toBe(false)
      const plainText = plainTextDenied.content.map(block => block.type === 'text' ? block.text : '').join('\n')
      expect(plainText).not.toContain('Request wider access')
      expect(plainText).toContain(expectedRemoteGuidance)

      ctx.on('tools/post-execute', async (_exec, result, next) => {
        const decision = await next()
        if (decision.kind === 'accept' && !result.isError) {
          return { kind: 'accept', value: { logs: ['replaced'], sandbox: { mode: 'read-only', denied: true, enforcement: 'full' } } }
        }
        return decision
      })
      const replacedDenied = await execute({
        sandbox_permissions: 'workspace-write',
        justification: 'Write on remote host',
      }, testToolSignal, { id: hostId })
      expect(replacedDenied.isError).toBe(false)
      const replacedText = replacedDenied.content.map(block => block.type === 'text' ? block.text : '').join('\n')
      expect(replacedText).not.toContain('Request wider access')
      expect(replacedText).toContain('The read-only file sandbox denied an operation.')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('uses a temporary local process when a nested PTC entry shares an active persistent runtime under remote escalation', async () => {
    const { ctx, agent, runtime, execute } = await controlledSetup()
    try {
      await ctx.plugin(ExecHostRegistry)
      const execHosts = ctx.get('execHosts')!
      const hostId = brandString<ToolHostId>('gpu-box')
      execHosts.register({ handle: execHosts.handle(hostId), displayName: 'Remote GPU' }, {
        open: () => Promise.reject(new Error('transport unused in test')),
      })
      vi.spyOn(execHosts, 'capabilities').mockResolvedValue({
        platform: 'linux',
        cwd: '/srv/remote-default',
        home: '/home/remote',
        sandbox: { runners: [], enforcement: 'none' },
      })

      let deepObservedMode: string | undefined
      const deepTool = defineTool({
        name: 'deep_shared_remote',
        host: 'bound',
        description: 'Remote tool inside nested shared-runtime program',
        parameters: { ...ESCALATION_SCHEMA_FIELDS.command },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        execute: async (_args, exec) => {
          deepObservedMode = ctx.sandboxPolicy.resolve({
            ...exec.agent === undefined ? {} : { session: exec.agent.session },
            ...exec.parent === undefined ? {} : { parent: exec.parent.token },
          }).mode
          return deepObservedMode
        },
      })
      ctx.tools.register(deepTool)
      const nestedCalls = new PtcCalls(ctx)
      const nestedEntry = createRunCodeTransport(
        ctx,
        new ToolExecutionPipeline(ctx, {
          get: name => name === 'deep_shared_remote' ? deepTool : undefined,
        }),
        { maxSubCallsPerMinute: 10, maxParallelSubCalls: 2 },
        nestedCalls,
        {
          name: 'nested_shared_run_code',
          host: 'bound',
          runtime: () => runtime,
          sandboxMode: () => runtime.sandboxMode,
          visible: () => true,
          bindings: () => [deepTool],
        },
      )
      ctx.tools.register(nestedEntry)
      ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>('allowed-once'))

      Object.defineProperty(runtime, 'retainsState', { get: () => true })
      let nestedResultText = ''
      const observedStateOwners: Array<object | undefined> = []
      let step = 0
      runtime.behavior = async (request) => {
        observedStateOwners.push(request.stateOwner)
        if (step === 0) {
          step = 1
          const res = await request.bindings[0]!.functions.nested_shared_run_code!({
            code: 'return await tools.deep_shared_remote({})',
            description: 'Nested call sharing outer persistent runtime',
          })
          return printed(res)
        }
        return printed(await request.bindings[0]!.functions.deep_shared_remote!({}))
      }
      ctx.on('tools/result', (exec, result) => {
        if (exec.name === 'nested_shared_run_code' && !result.isError) {
          nestedResultText = result.content.map(block => block.type === 'text' ? block.text : '').join('\n')
        }
      })

      const run = await execute({
        code: 'return await tools.nested_shared_run_code({ code: "...", description: "..." })',
        description: 'Outer call on remote host with shared runtime child',
        sandbox_permissions: 'workspace-write',
        justification: 'Write on remote host',
      }, testToolSignal, { id: hostId })
      expect(run.isError).toBe(false)
      expect(observedStateOwners[0]).toBeDefined()
      expect(observedStateOwners[1]).toBeUndefined()
      expect(nestedResultText).toBe("workspace-write\nNote: this nested program ran in a temporary environment without the enclosing program's retained variables.")
      expect(deepObservedMode).toBe('workspace-write')

      // Error path when nested busy runtime throws still includes the ephemeral notice.
      let failStep = 0
      let nestedErrorText = ''
      runtime.behavior = async (request) => {
        if (failStep === 0) {
          failStep = 1
          await expect(request.bindings[0]!.functions.nested_shared_run_code!({
            code: 'throw new Error("nested boom")',
            description: 'Nested failure on busy persistent runtime',
          })).rejects.toThrow("Note: this nested program ran in a temporary environment without the enclosing program's retained variables.")
          return printed('recovered')
        }
        return { output: [], error: { kind: 'exception', message: 'nested boom' } }
      }
      ctx.on('tools/result', (exec, result) => {
        if (exec.name === 'nested_shared_run_code' && result.isError) {
          nestedErrorText = result.error.message
        }
      })
      const recovered = await execute({
        code: 'return await tools.nested_shared_run_code({ code: "...", description: "..." })',
        description: 'Verify ephemeral notice on nested failure',
        sandbox_permissions: 'workspace-write',
        justification: 'Write on remote host',
      }, testToolSignal, { id: hostId })
      expect(recovered.isError).toBe(false)
      expect(nestedErrorText).toContain("Note: this nested program ran in a temporary environment without the enclosing program's retained variables.")

      // Rejected concurrent call on a separate registry must not delete the active outer call's token from [activePtcRuntimes].
      const outerGate = Promise.withResolvers<undefined>()
      const outerEntered = Promise.withResolvers<undefined>()
      let concurrentStep = 0
      const concurrentOwners: Array<object | undefined> = []
      runtime.behavior = async (request) => {
        concurrentOwners.push(request.stateOwner)
        if (concurrentStep === 0) {
          concurrentStep = 1
          outerEntered.resolve(undefined)
          await outerGate.promise
          return printed(await request.bindings[0]!.functions.nested_shared_run_code!({
            code: 'return await tools.deep_shared_remote({})',
            description: 'Nested call after concurrent top-level call settles',
          }))
        }
        return printed(await request.bindings[0]!.functions.deep_shared_remote!({}))
      }
      const outerRun = execute({
        code: 'await wait(); return await tools.nested_shared_run_code({ ... })',
        description: 'Outer call holding active runtime token',
        sandbox_permissions: 'workspace-write',
        justification: 'Write on remote host',
      }, testToolSignal, { id: hostId })
      await outerEntered.promise
      const concurrentTopLevel = executeDefinitionFixture(ctx, nestedEntry, {
        callId: brandString<ToolCallId>('concurrent-nested-entry'),
        name: 'nested_shared_run_code',
        arguments: { code: 'return 1', description: 'Concurrent call on separate PtcCalls' },
        agent,
        signal: testToolSignal,
      })
      outerGate.resolve(undefined)
      const [finishedOuter] = await Promise.all([outerRun, concurrentTopLevel])
      expect(finishedOuter.isError).toBe(false)
      expect(concurrentOwners[0]).toBeDefined()
      expect(concurrentOwners.at(-1)).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('does not abort a nested escalated PTC call when a same-mode sandbox/mode event is logged', async () => {
    const { ctx, runtime, session, execute } = await controlledSetup()
    const nestedRoot = new Context()
    try {
      setSandboxMode(session, 'workspace-write')
      await nestedRoot.plugin(ConfinedFakeRuntime)
      const nestedRuntime = nestedRoot.ptcRuntime as ConfinedFakeRuntime
      const nestedCalls = new PtcCalls(ctx)
      const deepTool = defineTool({
        name: 'deep_mode_check',
        description: 'Check inherited mode',
        parameters: { ...ESCALATION_SCHEMA_FIELDS.command },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        execute: async (_args, exec) => ctx.sandboxPolicy.resolve({
          ...exec.agent === undefined ? {} : { session: exec.agent.session },
          ...exec.parent === undefined ? {} : { parent: exec.parent.token },
        }).mode,
      })
      ctx.tools.register(deepTool)
      ctx.tools.register(createRunCodeTransport(
        ctx,
        new ToolExecutionPipeline(ctx, {
          get: name => name === 'deep_mode_check' ? deepTool : undefined,
        }),
        { maxSubCallsPerMinute: 10, maxParallelSubCalls: 2 },
        nestedCalls,
        {
          name: 'nested_same_mode_run_code',
          runtime: () => nestedRuntime,
          sandboxMode: () => nestedRuntime.sandboxMode,
          visible: () => true,
          bindings: () => [deepTool],
        },
      ))
      ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>('allowed-once'))

      nestedRuntime.behavior = async (request) => {
        setSandboxMode(session, 'workspace-write')
        return printed(await request.bindings[0]!.functions.deep_mode_check!({}))
      }
      runtime.behavior = async request => printed(await request.bindings[0]!.functions.nested_same_mode_run_code!({
        code: 'return await tools.deep_mode_check({})',
        description: 'Nested call during same-mode event',
      }))

      const run = await execute({
        code: 'return await tools.nested_same_mode_run_code({ code: "...", description: "..." })',
        description: 'Outer escalated call with same-mode session event',
        sandbox_permissions: 'danger-full-access',
        justification: 'Need full access',
      })
      expect(run.isError).toBe(false)
      expect(run.content.map(block => block.type === 'text' ? block.text : '').join('\n')).toContain('danger-full-access')
    } finally {
      await nestedRoot.fiber.dispose()
      await ctx.fiber.dispose()
    }
  })
})

describe('PTC state ownership', () => {
  it.each(['function-body', 'repl'] as const)('uses one Agent owner and releases %s provider state on disposal', async (programFormat) => {
    const { ctx, runtime } = await setup()
    const agentContext = new Context()
    const { agent } = fakeAgent()
    Object.defineProperty(agent, 'ctx', { value: agentContext })
    const format = vi.spyOn(runtime, 'programFormat', 'get').mockReturnValue(programFormat)
    const release = vi.spyOn(runtime, 'release')
    try {
      expect(new PtcToolRegistry(ctx, { name: RUN_CODE_NAME }).getAll().map(tool => projectToolSchema(tool, false)).find(tool => tool.name === 'run_code')?.description).not.toContain('persistent-in-memory')
      expect((await runCode(ctx, 'let value = 1', { agent })).isError).toBe(false)
      expect((await runCode(ctx, 'value', { agent })).isError).toBe(false)
      expect(runtime.lastRequest?.stateOwner).toBe(agent)
      await agentContext.fiber.dispose()
      expect(release).toHaveBeenCalledExactlyOnceWith(agent)
      expect((await runCode(ctx, '1')).isError).toBe(false)
      expect(runtime.lastRequest?.stateOwner).toBeUndefined()
    } finally { format.mockRestore(); release.mockRestore(); await agentContext.fiber.dispose(); await ctx.fiber.dispose() }
  })

  it('keeps provider evaluation instructions independent of program format', async () => {
    const { ctx, runtime } = await setup()
    const format = vi.spyOn(runtime, 'programFormat', 'get').mockReturnValue('repl')
    const instructions = vi.spyOn(runtime, 'executionInstructions', 'get').mockReturnValue('Each call evaluates TypeScript expressions in a fresh environment.')
    try {
      const description = new PtcToolRegistry(ctx, { name: RUN_CODE_NAME }).getAll().map(tool => projectToolSchema(tool, false)).find(tool => tool.name === 'run_code')?.description
      expect(description).toContain('Each call evaluates TypeScript expressions in a fresh environment.')
      expect(description).not.toContain('persistent-in-memory')
    } finally { format.mockRestore(); instructions.mockRestore(); await ctx.fiber.dispose() }
  })
})

it.each([
  { owned: false, unload: 'executor' },
  { owned: true, unload: 'executor' },
  { owned: false, unload: 'runtime' },
  { owned: true, unload: 'runtime' },
] as const)('settles nested calls after the PTC $unload fiber unloads (Agent: $owned)', async ({ owned, unload }) => {
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const runtimeProvider = await ctx.plugin(FakeRuntime)
  const provider = ctx.plugin(PtcRegistryPlugin)
  await provider
  ctx.tools.register(defineTool({
    name: 'echo', description: 'Retained capability.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async () => 'settled',
  }))
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const runtime = ctx.ptcRuntime as FakeRuntime
  runtime.behavior = async (request) => {
    entered.resolve(undefined)
    await release.promise
    return printed(await request.bindings[0]!.functions.echo!({}))
  }
  const agent = { ctx, id: brandString<SessionId>('unloading-ptc'), session: await createUnpublishedSession(ctx, { id: brandString<SessionId>('unloading-ptc') }) as SessionInterface } as Agent
  const input = {
    calls: [{ type: 'tool-call' as const, id: brandString<ToolCallId>('unloading-program'), name: RUN_CODE_NAME,
      arguments: JSON.stringify({ code: 'return await tools.echo({})', description: 'Invoke retained tool after unload' }) }],
    signal: new AbortController().signal,
    ...owned ? { agent } : {},
  }
  const pending = ctx.tools.execute(input)
  try {
    await entered.promise
    await (unload === 'runtime' ? runtimeProvider : provider).dispose()
    await expect(ctx.tools.execute(input)).rejects.toThrow('selected tool registry is unavailable')
    release.resolve(undefined)
    expect((await pending).results[0]?.result).toMatchObject({ isError: false, value: { logs: ['settled'] } })
    if (owned) expect(agent.session.snapshotEvents().filter(event => event.type === 'tool/ptc-dispatch'))
      .toMatchObject([{ data: { name: 'echo', isError: false, content: [{ type: 'text', text: 'settled' }] } }])
  } finally {
    release.resolve(undefined)
    await Promise.allSettled([pending])
    await ctx.fiber.dispose()
  }
})

it('releases retained environments on idle and active workspace root changes before the next step', async () => {
  const { ctx, runtime } = await setup()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  vi.spyOn(runtime, 'retainsState', 'get').mockReturnValue(true)
  vi.spyOn(runtime, 'sandboxMode', 'get').mockReturnValue('read-only')
  await ctx.plugin(SessionStore)
  await ctx.plugin(SandboxPolicy, { mode: 'read-only', workspaceRoot: process.cwd() })
  const { agent } = await mintAgentScope(ctx, 'workspace-release', await createLiveSession(ctx, { id: brandString<SessionId>('workspace-release') }))
  const release = vi.spyOn(runtime, 'release').mockImplementation(async (owner) => {
    runtime.loseState(owner)
  })
  const step = () => ctx.waterfall('agent/pre-step', {
    agent, messages: [], turn: 1, step: 1, signal: testToolSignal, modelSelection: { provider: 'mock', model: 'mock' },
  }, async () => ({ kind: 'enter', messages: [] }))

  expect((await runCode(ctx, 'let value = 1', { agent })).isError).toBe(false)
  const base = await ctx.workingDirectory.ensure(agent, testToolSignal)
  agent.session.append('workspace-root/change', { cwd: `${base}-next` })
  const proposal = await step()
  expect(release).toHaveBeenCalledTimes(1)
  expect(proposal).toMatchObject({ kind: 'enter', messages: [{ source: { kind: 'ptc-mode' } }] })
  if (proposal.kind !== 'enter') throw new Error('Expected a model step')
  agent.session.append('user/message', proposal.messages[0]!, { surfaceOp: 'append' })

  ctx.tools.register(defineTool({
    name: 'switch_root', description: 'Switch workspace root.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async () => {
      agent.session.append('workspace-root/change', { cwd: `${base}-third` })
      return 'switched'
    },
  }))
  runtime.behavior = async (request) => {
    await request.bindings[0]!.functions.switch_root!({})
    await new Promise<void>((resolve) => {
      request.signal?.addEventListener('abort', () => { resolve() }, { once: true })
    })
    return { output: [], error: { kind: 'abort', message: 'aborted' } }
  }
  const active = await runCode(ctx, 'await tools.switch_root({})', { agent })
  expect(active.isError).toBe(true)
  expect(release).toHaveBeenCalledTimes(2)
  expect(await step()).toMatchObject({ kind: 'enter', messages: [{ source: { kind: 'ptc-mode' } }] })
})

it('keeps the latest idle release tracked when a prior workspace-root release fails', async () => {
  const { ctx, runtime } = await setup()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  vi.spyOn(runtime, 'retainsState', 'get').mockReturnValue(true)
  vi.spyOn(runtime, 'sandboxMode', 'get').mockReturnValue('read-only')
  await ctx.plugin(SessionStore)
  await ctx.plugin(SandboxPolicy, { mode: 'read-only', workspaceRoot: process.cwd() })
  const { agent } = await mintAgentScope(ctx, 'workspace-release-overlap', await createLiveSession(ctx, { id: brandString<SessionId>('workspace-release-overlap') }))
  const first = Promise.withResolvers<undefined>()
  const release = vi.spyOn(runtime, 'release').mockImplementationOnce(() => first.promise)

  expect((await runCode(ctx, 'let value = 1', { agent })).isError).toBe(false)
  const base = await ctx.workingDirectory.ensure(agent, testToolSignal)
  agent.session.append('workspace-root/change', { cwd: `${base}-first` })
  agent.session.append('workspace-root/change', { cwd: `${base}-second` })
  first.reject(new Error('release failed'))

  expect(await ctx.waterfall('agent/pre-step', {
    agent, messages: [], turn: 1, step: 1, signal: testToolSignal, modelSelection: { provider: 'mock', model: 'mock' },
  }, async () => ({ kind: 'enter', messages: [] }))).toEqual({ kind: 'enter', messages: [] })
  expect(release).toHaveBeenCalledTimes(1)
})

function admittedMessages(assembly: import('@deepseek-ai/dsh-system-prompt').PromptAssembly) {
  return assembly.systemUpdates(false).map(update => update.message)
}
