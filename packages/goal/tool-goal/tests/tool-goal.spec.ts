import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { afterAll, afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context, FiberState } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentRegistry, { agentEvents } from '@deepseek-ai/dsh-agent'
import type { Agent, AgentStatus, Inbox } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { GoalId } from '@deepseek-ai/dsh-goal/types'
import GoalService from '@deepseek-ai/dsh-goal'
import type { GoalRef } from '@deepseek-ai/dsh-goal'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { MessageSource } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import {
  buildSessionHeader,
  SESSION_FORMAT_VERSION,
  type SessionEvent,
  type SessionId,
  SessionLogOffset,
} from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface } from '@deepseek-ai/dsh-session'
import SessionStore, { type Session } from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import * as toolGoal from '@deepseek-ai/dsh-tool-goal'
import { goalToolTurnProjectionDefinition } from '@deepseek-ai/dsh-tool-goal/src/projection.ts'
import {
  checkpointRowsOf, createLiveSession, createUnpublishedSession, MemorySessionDataService, prepareStoredSession,
  unsupportedModel, createInboxStub,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import type { CheckpointRows } from '@deepseek-ai/dsh-agent-loop-testkit'
import { z } from 'zod'
import { registerTestAgent } from '@deepseek-ai/dsh-agent/testing'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'test': { kind: 'test' } & ContextFormed
  }
}

const testToolSignal = new AbortController().signal
const testContexts: Context[] = []

function testContext(): Context {
  const ctx = new Context()
  testContexts.push(ctx)
  return ctx
}

afterEach(async () => {
  for (const ctx of testContexts.splice(0).reverse()) await ctx.fiber.dispose()
})

interface StubAgent {
  readonly agent: Agent
  readonly session: SessionInterface
  readonly inbox: Inbox
  setStatus(status: AgentStatus): void
}

const isolatedInboxCtx = new Context()
afterAll(async () => { await isolatedInboxCtx.fiber.dispose() })
await isolatedInboxCtx.plugin(SessionStore)
await isolatedInboxCtx.plugin(PersistedSessionDataService)
await isolatedInboxCtx.plugin(SessionProjectionRegistry)
await isolatedInboxCtx.plugin(AgentRegistry)

/** Build one registry-compatible live agent whose injections enter its test Inbox. */
async function stubAgent(rawId: string, supplied?: SessionInterface, suppliedCtx?: Context): Promise<StubAgent> {
  const agentCtx = suppliedCtx ?? isolatedInboxCtx
  const session = supplied ?? (suppliedCtx === undefined
    ? await createLiveSession(agentCtx, { id: brandString<SessionId>(rawId) })
    : await createLiveSession(suppliedCtx, { id: brandString<SessionId>(rawId) }))
  if (suppliedCtx === undefined) {
    if (agentCtx.sessions.get(session.id) !== session) {
      agentCtx.sessions.enter(session)
      agentCtx.sessions.announce(session)
    }
  }
  const inbox = createInboxStub()
  let status: AgentStatus = 'running'
  const agent: Agent = {
    id: session.id,
    options: {},
    session,
    model: unsupportedModel(),
    inbox,
    get status() { return status },
    ctx: agentCtx,
    send: () => {},
    followup: () => {},
    steer: () => ({ outcome: Promise.resolve({ status: 'rejected' as const }) }),
    inject(input) {
      this.inbox.append('next-step', input)
    },
    cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle() { return Promise.resolve() },
  }
  return { agent, session, inbox, setStatus(value) { status = value } }
}

/** Open one message-triggered turn with its accepted model-visible input. */
function openTurn(stub: StubAgent, source: MessageSource, text = 'prompt'): number {
  const turn = stub.session.snapshotEvents()
    .filter(event => event.type === 'turn/start')
    .reduce((max, event) => Math.max(max, event.data.turn), 0) + 1
  const message = createUserMessage({
    content: [{ type: 'text', text }],
    source,
  })
  stub.agent.inbox.append('next-turn', message)
  const claimed = stub.inbox.splice('next-turn', 0, 1, [])
  if (claimed.length === 0) throw new Error('expected queued turn input')
  stub.session.append('turn/start', { turn })
  for (const admitted of claimed) {
    stub.session.append('user/message', admitted, { surfaceOp: 'append' })
  }
  return turn
}

/** Close the currently open test turn. */
function closeTurn(stub: StubAgent, turn: number): void {
  stub.session.append('turn/end', { turn, reason: { kind: 'completed' } })
}

/** Mount every service the goal tools inject, without the tools. */
async function services(): Promise<Context> {
  const ctx = testContext()
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(GoalService)
  return ctx
}

async function harness(config: toolGoal.Config = {}) {
  const ctx = await services()
  const fiber = await ctx.plugin(toolGoal, config)
  const root = await stubAgent(`goal-tool-root-${Math.random()}`, undefined, ctx)
  await registerTestAgent(ctx, root.agent)
  return { ctx, fiber, root }
}

/** Whether the goal tools' open-turn projection participates in new Sessions' checkpoints. */
async function hasTurnProjection(ctx: Context): Promise<boolean> {
  return 'goalToolTurn' in checkpointRowsOf(ctx, await createUnpublishedSession(ctx, { id: brandString<SessionId>(`probe-${Math.random()}`) }))
}

/** Whether the goal tools or their policy section are registered. */
async function hasGoalContributions(ctx: Context): Promise<boolean> {
  const sections = (await ctx.systemPrompt.assemble()).sections
  return ['create_goal', 'get_goal', 'update_goal'].some(name => ctx.tools.get(name) !== undefined)
    || sections.some(item => item.name === 'tool:goal')
}

/** Collect errors logged on `ctx` until the test finishes. */
function captureErrors(ctx: Context): unknown[] {
  const errors: unknown[] = []
  const errorLog = vi.spyOn(ctx.logger, 'error').mockImplementation((error: unknown) => { errors.push(error) })
  onTestFinished(() => { errorLog.mockRestore() })
  return errors
}

/** Execute one registered tool under an optional driver initiator. */
async function execute(
  ctx: Context,
  name: string,
  args: unknown,
  agent?: Agent,
  initiator: Agent | undefined = agent,
): Promise<ToolExecutionResult> {
  const run = () => executeToolFixture(ctx, {
    signal: testToolSignal,
    callId: brandString<ToolCallId>(`call-${Math.random()}`),
    name,
    arguments: args,
    ...agent === undefined ? {} : { agent },
  })
  return initiator === undefined ? run() : ctx.agents.withInitiator(initiator, run)
}

/** Parse the compact JSON returned by a successful goal tool. */
function resultJson(result: ToolExecutionResult): Record<string, unknown> {
  expect(result.isError).toBe(false)
  if (result.isError) throw new Error('expected goal tool success')
  const block = result.content[0]
  if (block?.type !== 'text') throw new Error('expected text tool result')
  const parsed = JSON.parse(block.text) as Record<string, unknown>
  expect(result.value).toEqual(parsed)
  return parsed
}

/** Read the returned goal sub-object. */
function resultGoal(result: ToolExecutionResult): Record<string, unknown> {
  const goal = resultJson(result)['goal']
  if (typeof goal !== 'object' || goal === null) throw new Error('expected returned goal')
  return goal as Record<string, unknown>
}

describe('goal tool registration and presentation', () => {
  it('registers three exclusive tools plus configured guidance and disposes all contributions', async () => {
    const { ctx, fiber } = await harness({ blockedAfterConsecutiveRounds: 5 })
    expect(['create_goal', 'get_goal', 'update_goal'].map(name => ctx.tools.get(name)?.name))
      .toEqual(['create_goal', 'get_goal', 'update_goal'])
    expect(['create_goal', 'get_goal', 'update_goal'].map(name => ctx.tools.get(name)?.host)).toEqual(['independent', 'independent', 'independent'])
    const pipeline = new ToolExecutionPipeline(ctx, { get: (name, scope) => ctx.tools.get(name, scope) })
    for (const name of ['create_goal', 'get_goal', 'update_goal']) {
      expect(pipeline.executionMode({ signal: testToolSignal, callId: brandString<ToolCallId>(name), name, arguments: {} }))
        .toEqual({ kind: 'exclusive' })
    }
    const section = (await ctx.systemPrompt.assemble()).sections.find(item => item.name === 'tool:goal')
    expect(section?.text).toContain('infer goal intent')
    expect(section?.text).toContain('at least 5 consecutive goal rounds')
    expect(await hasTurnProjection(ctx)).toBe(true)

    await fiber.dispose()
    expect(ctx.tools.get('get_goal')).toBeUndefined()
    expect((await ctx.systemPrompt.assemble()).sections.find(item => item.name === 'tool:goal')).toBeUndefined()
    expect(await hasTurnProjection(ctx)).toBe(false)
  })

  it('exposes no tools or guidance until the open-turn projection handle is delivered', async () => {
    const ctx = await services()
    const delivered = Promise.withResolvers<undefined>()
    const register = vi.spyOn(SessionProjectionRegistry.prototype, 'register')
    register.mockImplementationOnce(function (this: SessionProjectionRegistry, definition) {
      register.mockRestore()
      const registration = this.register(definition)
      return delivered.promise.then(() => registration)
    })
    const fiber = ctx.plugin(toolGoal, {})
    await vi.waitFor(async () => { expect(await hasTurnProjection(ctx)).toBe(true) })
    expect(fiber.state).toBe(FiberState.LOADING)
    expect(await hasGoalContributions(ctx)).toBe(false)

    delivered.resolve(undefined)
    await fiber
    expect(fiber.state).toBe(FiberState.ACTIVE)
    expect(ctx.tools.get('get_goal')?.name).toBe('get_goal')
    const root = await stubAgent(`goal-tool-delayed-${Math.random()}`, undefined, ctx)
    await registerTestAgent(ctx, root.agent)
    openTurn(root, { kind: 'user' })
    expect(resultJson(await execute(ctx, 'get_goal', {}, root.agent))).toEqual({ goal: null })
  })

  it('releases the projection without registering tools when disposed during its registration', async () => {
    const ctx = await services()
    const errors = captureErrors(ctx)
    const register = vi.spyOn(SessionProjectionRegistry.prototype, 'register')
    let disposal: Promise<void> | undefined
    register.mockImplementationOnce(function (this: SessionProjectionRegistry, definition) {
      register.mockRestore()
      const registration = this.register(definition)
      disposal = fiber.dispose()
      return registration
    })
    const fiber = ctx.plugin(toolGoal, {})
    await vi.waitFor(() => { expect(disposal).toBeDefined() })
    await disposal
    expect(fiber.state).toBe(FiberState.DISPOSED)
    expect(await hasGoalContributions(ctx)).toBe(false)
    expect(await hasTurnProjection(ctx)).toBe(false)
    expect(errors.map(String)).toEqual([expect.stringContaining('inactive context')])
  })

  it('fails activation without tools or guidance when another registrant holds the projection key', async () => {
    const ctx = await services()
    await ctx.sessionProjections.register({
      key: 'goalToolTurn', stateVersion: 2, stateSchema: z.null(), init: () => null, apply: () => null,
    })
    const errors = captureErrors(ctx)
    const fiber = ctx.plugin(toolGoal, {})
    const message = 'session state key "goalToolTurn" is already registered at stateVersion 2'
    await expect(fiber).rejects.toThrow(message)
    expect(fiber.state).toBe(FiberState.FAILED)
    expect(await hasGoalContributions(ctx)).toBe(false)
    expect(errors.map(String)).toEqual([expect.stringContaining(message)])
  })

  it('uses args-only generic render intent and soft-fails malformed replay args', async () => {
    const { ctx } = await harness()
    expect(ctx.tools.get('get_goal')?.presentCall?.({})).toEqual({
      card: 'generic', title: 'Read current goal', kind: 'read',
    })
    expect(ctx.tools.get('create_goal')?.presentCall?.({ objective: 'ship' })).toEqual({
      card: 'generic', title: 'Create goal', kind: 'other', rawInput: 'ship',
    })
    expect(ctx.tools.get('update_goal')?.presentCall?.({
      goal_id: 'goal-1', revision: 2, action: 'blocked', blocked_reason: 'Waiting for a human choice.',
    })).toEqual({ card: 'generic', title: 'Mark goal', kind: 'other', rawInput: 'Waiting for a human choice.' })
    expect(ctx.tools.get('update_goal')?.presentCall?.({
      goal_id: 'goal-1', revision: 2, action: 'edit',
      objective: 'ship', max_goal_rounds: 0, blocked_reason: '',
    })).toEqual({ card: 'generic', title: 'Edit goal', kind: 'other', rawInput: 'ship' })
    expect(ctx.tools.get('update_goal')?.presentCall?.({
      goal_id: 'goal-1', revision: 2, action: 'edit',
      objective: '', max_goal_rounds: 8, blocked_reason: '',
    })).toEqual({ card: 'generic', title: 'Edit goal', kind: 'other', rawInput: 8 })
    expect(ctx.tools.get('update_goal')?.presentCall?.({
      goal_id: 'goal-1', revision: 2, action: 'resume',
      objective: '', max_goal_rounds: 0, blocked_reason: '',
    })).toEqual({ card: 'generic', title: 'Resume goal', kind: 'other', rawInput: 'goal-1' })
    for (const action of ['pause', 'resume', 'complete']) {
      expect(ctx.tools.get('update_goal')?.presentCall?.({
        goal_id: 'goal-1', revision: 2, action,
        objective: 'ignored objective', max_goal_rounds: 12, blocked_reason: 'ignored reason',
      })).toEqual({ card: 'generic', title: `${action.charAt(0).toUpperCase() + action.slice(1)} goal`, kind: 'other', rawInput: 'goal-1' })
    }
    expect(ctx.tools.get('update_goal')?.presentCall?.({
      goal_id: 'goal-1', revision: 2, action: 'edit',
      objective: '', max_goal_rounds: 0, blocked_reason: 'ignored reason',
    })).toEqual({ card: 'generic', title: 'Edit goal', kind: 'other', rawInput: 'goal-1' })
    expect(ctx.tools.get('update_goal')?.presentCall?.({
      goal_id: 'goal-1', revision: 2, action: 'blocked', blocked_reason: '',
    })).toEqual({ card: 'generic', title: 'Mark goal', kind: 'other', rawInput: 'goal-1' })
    expect(ctx.tools.get('update_goal')?.presentCall?.({ wrong: true })).toBeUndefined()
  })

  it('activates through the Loader only after its projection, and unloads every contribution', async () => {
    const ctx = await services()
    await ctx.plugin(Loader)
    ctx.loader.builtins['tool-goal'] = toolGoal
    const id = await ctx.loader.create({ name: 'cordis:tool-goal', config: { blockedAfterConsecutiveRounds: 4 } })
    await ctx.loader.await()
    expect(ctx.loader.resolve(id).fiber?.state).toBe(FiberState.ACTIVE)
    expect(ctx.tools.get('update_goal')?.name).toBe('update_goal')
    const section = (await ctx.systemPrompt.assemble()).sections.find(item => item.name === 'tool:goal')
    expect(section?.text).toContain('at least 4 consecutive goal rounds')
    expect(await hasTurnProjection(ctx)).toBe(true)

    ctx.loader.remove(id)
    await ctx.loader.await()
    expect(await hasGoalContributions(ctx)).toBe(false)
    expect(await hasTurnProjection(ctx)).toBe(false)
  })

  it('has the Loader-safe namespace export shape', () => {
    expect('default' in toolGoal).toBe(false)
    expect(toolGoal.name).toBe('tool-goal')
    expect(toolGoal.inject).toEqual(['agents', 'goals', 'tools', 'systemPrompt', 'sessionProjections'])
    const loader = Object.create(Loader.prototype) as Loader
    expect(loader.unwrapExports(toolGoal)).toBe(toolGoal)
  })

  it('fails invalid direct config before registering anything', async () => {
    const ctx = await services()
    await expect(toolGoal.apply(ctx, { blockedAfterConsecutiveRounds: 1.5 })).rejects.toThrow(
      'blockedAfterConsecutiveRounds must be a positive safe integer',
    )
    expect(await hasGoalContributions(ctx)).toBe(false)
    expect(await hasTurnProjection(ctx)).toBe(false)
  })

  it('resolves the direct-apply default before registration', async () => {
    const ctx = await services()
    await toolGoal.apply(ctx, {})
    const section = (await ctx.systemPrompt.assemble()).sections.find(item => item.name === 'tool:goal')
    expect(section?.text).toContain('at least 3 consecutive goal rounds')
  })
})

describe('goal tool execution authority', () => {
  it('lets a root model infer create intent from its accepted human turn', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'user' }, '请持续工作直到这个功能完成')
    const result = await execute(ctx, 'create_goal', {
      objective: 'Finish the feature', max_goal_rounds: 9,
    }, root.agent)
    expect(resultGoal(result)).toMatchObject({
      objective: 'Finish the feature', revision: 1, phase: 'active', maxGoalRounds: 9,
    })
    expect(resultJson(result)['activation']).toBe('armed')
    expect(ctx.goals.get(root.agent)?.objective).toBe('Finish the feature')
  })

  it('rejects agentless, driverless, non-human, and live-child creation', async () => {
    const { ctx, root } = await harness()
    const agentless = await execute(ctx, 'get_goal', {})
    expect(agentless.error?.info?.code).toBe('GOAL_TOOL_AGENT_REQUIRED')

    openTurn(root, { kind: 'user' })
    const driverless = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('call-driverless'),
      name: 'get_goal',
      arguments: {},
      agent: root.agent,
    })
    expect(driverless.error?.info?.code).toBe('GOAL_TOOL_DRIVER_REQUIRED')
    closeTurn(root, 1)

    openTurn(root, { kind: 'test' })
    const nonHuman = await execute(ctx, 'create_goal', { objective: 'forged' }, root.agent)
    expect(nonHuman.error?.info?.code).toBe('GOAL_TOOL_AUTHORITY_REQUIRED')
    closeTurn(root, 2)

    const child = await stubAgent('goal-tool-child', await createLiveSession(ctx, { id: brandString<SessionId>('goal-tool-child'), meta: { origin: 'subagent' } }), ctx)
    ctx.agents.enter(child.agent)
    await ctx.agents.announce(child.agent, 'startup')
    openTurn(child, { kind: 'user' })
    const childResult = await execute(ctx, 'create_goal', { objective: 'child goal' }, child.agent)
    expect(childResult.error?.info?.code).toBe('GOAL_TOOL_AUTHORITY_REQUIRED')
  })

  it('rejects stale agent objects and agents outside running status through the executor', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'user' })
    // A distinct agent object over root's exact session: same id, not the live
    // registered instance, so the executor must reject it.
    const stale = (await stubAgent('goal-tool-stale', root.agent.session, ctx)).agent
    const staleResult = await execute(ctx, 'get_goal', {}, stale, stale)
    expect(staleResult.error?.info?.code).toBe('GOAL_TOOL_DRIVER_REQUIRED')

    root.setStatus('idle')
    const idleResult = await execute(ctx, 'get_goal', {}, root.agent)
    expect(idleResult.error?.info?.code).toBe('GOAL_TOOL_DRIVER_REQUIRED')
  })

  it('treats a fork resumed as a runtime root as direct-human authority', async () => {
    const { ctx, root } = await harness()
    const originalTurn = openTurn(root, { kind: 'user' })
    const created = ctx.goals.create(root.agent, { objective: 'resume the fork' })
    closeTurn(root, originalTurn)
    const forkId = brandString<SessionId>('goal-tool-resumed-fork')
    const forkSession = await createUnpublishedSession(ctx, {
      id: forkId,
      seed: root.session.snapshotEvents(),
      header: {
        version: SESSION_FORMAT_VERSION,
        id: forkId,
        createdAt: Date.now(),
        parentSession: root.session.id,
        isSeeded: true,
      },
      inheritedEventCount: SessionLogOffset(root.session.seq),
    })
    const fork = await stubAgent(forkId, forkSession)
    await registerTestAgent(ctx, fork.agent)
    expect(ctx.goals.get(fork.agent)).toMatchObject({ id: created.id, activation: 'disarmed' })

    openTurn(fork, { kind: 'user' }, '继续这个目标')
    const resumed = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'resume',
    }, fork.agent)
    expect(resultGoal(resumed)).toMatchObject({ id: created.id, revision: 2, phase: 'active' })
  })

  it('rejects calls before a turn and after its end boundary', async () => {
    const { ctx, root } = await harness()
    const before = await execute(ctx, 'get_goal', {}, root.agent)
    expect(before.error?.info?.code).toBe('GOAL_TOOL_DRIVER_REQUIRED')

    const turn = openTurn(root, { kind: 'user' })
    closeTurn(root, turn)
    const after = await execute(ctx, 'get_goal', {}, root.agent)
    expect(after.error?.info?.code).toBe('GOAL_TOOL_DRIVER_REQUIRED')
  })

  it('rejects terminal reporting without human input or a current goal round', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'test' })
    const result = await execute(ctx, 'update_goal', {
      goal_id: 'goal-missing', revision: 1, action: 'complete',
    }, root.agent)
    expect(result.error?.info?.code).toBe('GOAL_TOOL_AUTHORITY_REQUIRED')
    const malformed = await execute(ctx, 'update_goal', {
      goal_id: 'goal-missing', revision: 1, action: 'pause', objective: 'probe',
    }, root.agent)
    expect(malformed.error?.info?.code).toBe('GOAL_TOOL_AUTHORITY_REQUIRED')
  })

  it('does not carry human authority into a later non-human turn', async () => {
    const { ctx, root } = await harness()
    const turn = openTurn(root, { kind: 'user' })
    await execute(ctx, 'get_goal', {}, root.agent)
    closeTurn(root, turn)
    openTurn(root, { kind: 'test' })
    const result = await execute(ctx, 'create_goal', { objective: 'unauthorized' }, root.agent)
    expect(result.error?.info?.code).toBe('GOAL_TOOL_AUTHORITY_REQUIRED')
    expect(ctx.goals.get(root.agent)).toBeUndefined()
  })

  it('reconstructs current-turn authority when the tools mount after input was committed', async () => {
    const { ctx, root, fiber } = await harness()
    await fiber.dispose()
    openTurn(root, { kind: 'user' })
    await ctx.plugin(toolGoal, {})
    const result = await execute(ctx, 'create_goal', { objective: 'accepted before tool load' }, root.agent)
    expect(resultGoal(result)).toMatchObject({ objective: 'accepted before tool load' })
  })

  it('ignores human input committed between turns', async () => {
    const { ctx, root } = await harness()
    const turn = openTurn(root, { kind: 'test' })
    closeTurn(root, turn)
    root.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'queued between turns' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    openTurn(root, { kind: 'test' })
    const result = await execute(ctx, 'create_goal', { objective: 'outside the turn' }, root.agent)
    expect(result.error?.info?.code).toBe('GOAL_TOOL_AUTHORITY_REQUIRED')
  })

  it('authorizes a restored Session from its checkpoint and suffix without reading its history', async () => {
    const ctx = await services()
    await ctx.plugin(toolGoal, {})
    const rootId = brandString<SessionId>(`goal-tool-recorded-${Math.random()}`)
    const events: SessionEvent[] = []
    ctx.on('session/event', (session: Session, event: SessionEvent) => {
      if (session.id === rootId) events.push(event)
    })
    const root = await stubAgent(rootId, undefined, ctx)
    await registerTestAgent(ctx, root.agent)
    const humanTurn = openTurn(root, { kind: 'user' })
    const created = ctx.goals.create(root.agent, { objective: 'restore me' })
    closeTurn(root, humanTurn)
    openTurn(root, { kind: 'goal', goalId: created.id, revision: created.revision, round: 1 })
    const cut = SessionLogOffset(root.session.seq)
    const rows = JSON.parse(JSON.stringify(checkpointRowsOf(ctx, root.session))) as CheckpointRows
    root.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'tool output arrived' }],
      source: { kind: 'test' },
    }), { surfaceOp: 'append' })
    // The listener saw every committed event: one per seq, in order.
    expect(events.map(event => event.seq)).toEqual(Array.from({ length: root.session.seq }, (_, seq) => seq))

    const coldId = brandString<SessionId>(`goal-tool-restored-${Math.random()}`)
    const provider = ctx.get('sessionData')
    if (!(provider instanceof MemorySessionDataService)) throw new Error('services() mounts the Memory provider')
    const apply = vi.spyOn(goalToolTurnProjectionDefinition, 'apply')
    onTestFinished(() => { apply.mockRestore() })
    // The stored rows seed the unit cells before the Session exists, as a read open seeds them from the cache.
    const coldData = provider.replayDecodedLog({
      header: buildSessionHeader(coldId),
      events,
      inheritedEventCount: SessionLogOffset(0),
      eventState: 'shared-frozen',
    }, { checkpoint: rows })
    const cold = prepareStoredSession(ctx, coldData, { mode: 'restore' })
    const reads = [vi.spyOn(cold, 'snapshotEvents'), vi.spyOn(cold, 'ownEvents')]
    const eventAt = vi.spyOn(cold, 'eventAt')
    ctx.sessions.enter(cold)
    ctx.sessions.announce(cold)
    const restored = await stubAgent(coldId, cold, ctx)
    await registerTestAgent(ctx, restored.agent)
    const complete = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'complete',
    }, restored.agent)
    expect(resultGoal(complete)).toMatchObject({ phase: 'complete', roundsStarted: 1 })
    expect(complete.additionalContexts).toHaveLength(1)
    for (const read of reads) expect(read).not.toHaveBeenCalled()
    expect(eventAt.mock.calls.every(([seq]) => seq >= events.length)).toBe(true)
    // The open-turn unit resumed from its row: it folded the suffix after the cut and later records, never the prefix.
    expect(apply.mock.calls.length).toBeGreaterThan(0)
    expect(apply.mock.calls.every(([, event]) => event.seq >= cut)).toBe(true)
  })

  it('accepts direct human steering in a goal-sourced root turn', async () => {
    const { ctx, root } = await harness()
    const humanTurn = openTurn(root, { kind: 'user' })
    const created = ctx.goals.create(root.agent, { objective: 'steer me' })
    closeTurn(root, humanTurn)
    openTurn(root, {
      kind: 'goal', goalId: created.id, revision: created.revision, round: 1,
    })
    root.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'pause now' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const paused = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'pause',
    }, root.agent)
    expect(resultGoal(paused)).toMatchObject({ phase: 'paused', revision: 2 })
  })

  it('rejects an initiator different from exec.agent', async () => {
    const { ctx, root } = await harness()
    const other = await stubAgent('goal-tool-other')
    await registerTestAgent(ctx, other.agent)
    openTurn(other, { kind: 'user' })
    const result = await execute(ctx, 'get_goal', {}, other.agent, root.agent)
    expect(result.error?.info?.code).toBe('GOAL_TOOL_DRIVER_REQUIRED')
  })
})

describe('goal tool state transitions', () => {
  it('reads null, then edits and pauses by exact revision in one human turn', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'user' })
    expect(resultJson(await execute(ctx, 'get_goal', {}, root.agent))).toEqual({ goal: null })
    let goal = resultGoal(await execute(ctx, 'create_goal', { objective: 'old' }, root.agent))
    goal = resultGoal(await execute(ctx, 'update_goal', {
      goal_id: goal['id'], revision: goal['revision'], action: 'edit',
      objective: 'new', max_goal_rounds: 8,
    }, root.agent))
    expect(goal).toMatchObject({ objective: 'new', revision: 2, maxGoalRounds: 8 })
    goal = resultGoal(await execute(ctx, 'update_goal', {
      goal_id: goal['id'], revision: goal['revision'], action: 'pause',
    }, root.agent))
    expect(goal).toMatchObject({ phase: 'paused', revision: 3 })
    const rejected = await execute(ctx, 'update_goal', {
      goal_id: goal['id'], revision: goal['revision'], action: 'resume',
    }, root.agent)
    expect(rejected.error?.info?.code).toBe('GOAL_TOOL_RESUME_PAUSED')
    const resumed = ctx.goals.resume(root.agent, {
      id: brandString<GoalId>(goal['id'] as string), revision: goal['revision'] as number,
    })
    expect(resumed).toMatchObject({ phase: 'active', revision: 4 })
  })

  it('rejects update_goal resume of a durable paused goal in a later human turn', async () => {
    const { ctx, root } = await harness()
    const firstTurn = openTurn(root, { kind: 'user' })
    let goal = resultGoal(await execute(ctx, 'create_goal', { objective: 'pause me' }, root.agent))
    goal = resultGoal(await execute(ctx, 'update_goal', {
      goal_id: goal['id'], revision: goal['revision'], action: 'pause',
    }, root.agent))
    closeTurn(root, firstTurn)

    openTurn(root, { kind: 'user' }, 'later unrelated request')
    const rejected = await execute(ctx, 'update_goal', {
      goal_id: goal['id'], revision: goal['revision'], action: 'resume',
    }, root.agent)
    expect(rejected.error?.info?.code).toBe('GOAL_TOOL_RESUME_PAUSED')
    expect(ctx.goals.get(root.agent)).toMatchObject({ phase: 'paused', activation: 'disarmed' })
  })

  it('injects one wrap-up instruction for an autonomous completion but leaves a human pause interactive', async () => {
    const { ctx, root } = await harness()
    const humanTurn = openTurn(root, { kind: 'user' })
    const created = ctx.goals.create(root.agent, { objective: 'pause cleanly' })
    const paused = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'pause',
    }, root.agent)
    expect(resultGoal(paused)).toMatchObject({ phase: 'paused' })
    expect(paused.concludesTurn).toBeUndefined()
    expect(paused.additionalContexts).toBeUndefined()
    const resumed = ctx.goals.resume(root.agent, { id: created.id, revision: 2 })
    closeTurn(root, humanTurn)

    openTurn(root, {
      kind: 'goal', goalId: created.id, revision: resumed['revision'], round: 1,
    })
    const complete = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: resumed['revision'], action: 'complete',
    }, root.agent)
    expect(resultGoal(complete)).toMatchObject({ phase: 'complete' })
    expect(complete.concludesTurn).toBeUndefined()
    const contexts = complete.additionalContexts ?? []
    expect(contexts).toHaveLength(1)
    expect(contexts[0]?.source).toEqual({
      kind: 'tool-goal',
      form: 'notice',
      summary: 'complete: pause cleanly',
    })
    const block = contexts[0]?.content[0]
    if (block?.type !== 'text') throw new Error('expected one text wrap-up block')
    expect(block.text).toContain('<goal_complete>')
    expect(block.text).toContain('"pause cleanly"')
    expect(block.text).toContain("Do not call any more tools in this run; further work waits for the user's next instruction.")
  })

  it('completes without a wrap-up instruction under direct human authority', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'user' })
    const created = ctx.goals.create(root.agent, { objective: 'finish now' })
    const complete = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'complete',
    }, root.agent)
    expect(resultGoal(complete)).toMatchObject({ phase: 'complete' })
    expect(complete.concludesTurn).toBeUndefined()
    expect(complete.additionalContexts).toBeUndefined()
  })

  it('rearms a restored active goal only after a new direct human prompt', async () => {
    const { ctx, root } = await harness()
    let turn = openTurn(root, { kind: 'user' })
    const created = ctx.goals.create(root.agent, { objective: 'continue later' })
    closeTurn(root, turn)
    await agentEvents(ctx, root.agent).serial('agent/created', { source: 'resume' })
    expect(ctx.goals.get(root.agent)?.activation).toBe('disarmed')
    turn = openTurn(root, { kind: 'user' }, '继续')
    const resumed = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'resume',
    }, root.agent)
    expect(resultGoal(resumed)).toMatchObject({ phase: 'active', revision: 2 })
    expect(resultJson(resumed)['activation']).toBe('armed')
    closeTurn(root, turn)
  })

  it('returns structured domain and conditional-argument failures', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'user' })
    const invalidCreate = await execute(ctx, 'create_goal', { objective: ' ' }, root.agent)
    expect(invalidCreate.error?.info?.code).toBe('GOAL_INVALID_OBJECTIVE')
    const created = ctx.goals.create(root.agent, { objective: 'valid' })
    const invalidEdit = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'edit', objective: ' ',
      blocked_reason: 'ignored',
    }, root.agent)
    expect(invalidEdit.error?.info?.code).toBe('GOAL_INVALID_OBJECTIVE')
    const invalidCap = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'edit', max_goal_rounds: -1,
      blocked_reason: 'ignored',
    }, root.agent)
    expect(invalidCap.error?.info?.code).toBe('GOAL_INVALID_MAX_ROUNDS')
    const stale = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision + 1, action: 'complete',
      objective: 'ignored', max_goal_rounds: 12, blocked_reason: 'ignored',
    }, root.agent)
    expect(stale.error?.info?.code).toBe('GOAL_STALE_REVISION')
    const wrongType = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'complete', max_goal_rounds: '12',
    }, root.agent)
    expect(wrongType.isError).toBe(true)
    expect(ctx.goals.get(root.agent)).toMatchObject({ objective: 'valid', revision: created.revision, phase: 'active' })
    const blockedWithoutReason = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'blocked',
    }, root.agent)
    expect(blockedWithoutReason.error?.info?.code).toBe('GOAL_TOOL_INVALID_UPDATE')
    const blockedWithEmptyReason = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'blocked', blocked_reason: ' ',
    }, root.agent)
    expect(blockedWithEmptyReason.error?.info?.code).toBe('GOAL_TOOL_INVALID_UPDATE')
    const malformedRef = await execute(ctx, 'update_goal', {
      goal_id: '', revision: 0, action: 'edit', objective: 'x',
    }, root.agent)
    expect(malformedRef.error?.info?.code).toBe('GOAL_TOOL_INVALID_UPDATE')
  })

  it.each(['edit', 'pause', 'resume', 'complete', 'blocked'] as const)(
    'ignores populated fields unused by action %s without changing other goal values',
    async (action) => {
      const { ctx, root } = await harness()
      openTurn(root, { kind: 'user' })
      const goal = ctx.goals.create(root.agent, { objective: 'keep this objective', maxGoalRounds: 4 })
      if (action === 'resume') ctx.goals.disarm(root.agent)
      const changesBefore = root.session.snapshotEvents().filter(event => event.type === 'goal/change').length
      const result = await execute(ctx, 'update_goal', {
        goal_id: goal.id,
        revision: goal.revision,
        action,
        objective: 'replacement objective',
        max_goal_rounds: 12,
        blocked_reason: 'a concrete blocker',
      }, root.agent)
      const expected = {
        objective: action === 'edit' ? 'replacement objective' : 'keep this objective',
        maxGoalRounds: action === 'edit' ? 12 : 4,
        revision: goal.revision + 1,
        phase: action === 'pause' ? 'paused' : action === 'complete' || action === 'blocked' ? action : 'active',
      }
      expect(resultGoal(result)).toMatchObject(expected)
      expect(ctx.goals.get(root.agent)).toMatchObject(expected)
      expect(ctx.goals.get(root.agent)?.blockedReason).toEqual(action === 'blocked'
        ? { code: 'model-reported', message: 'a concrete blocker' }
        : undefined)
      expect(root.session.snapshotEvents().filter(event => event.type === 'goal/change')).toHaveLength(changesBefore + 1)
    },
  )

  it('accepts empty fillers in fields unused by the selected action', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'user' })
    let goal = ctx.goals.create(root.agent, { objective: 'valid' })

    const edited = await execute(ctx, 'update_goal', {
      goal_id: goal.id,
      revision: goal.revision,
      action: 'edit',
      objective: 'edited',
      max_goal_rounds: 0,
      blocked_reason: '',
    }, root.agent)
    expect(resultGoal(edited)).toMatchObject({ objective: 'edited' })
    goal = ctx.goals.get(root.agent)!

    const capped = await execute(ctx, 'update_goal', {
      goal_id: goal.id,
      revision: goal.revision,
      action: 'edit',
      objective: '',
      max_goal_rounds: 8,
      blocked_reason: '',
    }, root.agent)
    expect(resultGoal(capped)).toMatchObject({ objective: 'edited', maxGoalRounds: 8 })
    goal = ctx.goals.get(root.agent)!

    const paused = await execute(ctx, 'update_goal', {
      goal_id: goal.id,
      revision: goal.revision,
      action: 'pause',
      objective: '',
      max_goal_rounds: 0,
      blocked_reason: '',
    }, root.agent)
    expect(resultGoal(paused)).toMatchObject({ phase: 'paused', objective: 'edited' })
    goal = ctx.goals.get(root.agent)!
    goal = ctx.goals.resume(root.agent, { id: goal.id, revision: goal.revision })
    goal = ctx.goals.disarm(root.agent)!

    const resumed = await execute(ctx, 'update_goal', {
      goal_id: goal.id,
      revision: goal.revision,
      action: 'resume',
      objective: '',
      max_goal_rounds: 0,
      blocked_reason: '',
    }, root.agent)
    expect(resultGoal(resumed)).toMatchObject({ phase: 'active', objective: 'edited' })
    goal = ctx.goals.get(root.agent)!

    const blocked = await execute(ctx, 'update_goal', {
      goal_id: goal.id,
      revision: goal.revision,
      action: 'blocked',
      objective: '',
      max_goal_rounds: 0,
      blocked_reason: 'actual blocker',
    }, root.agent)
    expect(resultGoal(blocked)).toMatchObject({ phase: 'blocked' })
    goal = ctx.goals.resume(root.agent, { id: goal.id, revision: goal.revision + 1 })

    const complete = await execute(ctx, 'update_goal', {
      goal_id: goal.id,
      revision: goal.revision,
      action: 'complete',
      objective: '',
      max_goal_rounds: 0,
      blocked_reason: '',
    }, root.agent)
    expect(resultGoal(complete)).toMatchObject({ phase: 'complete', objective: 'edited' })
  })

  it('allows exact goal rounds to complete but not edit or pause', async () => {
    const { ctx, root } = await harness()
    const humanTurn = openTurn(root, { kind: 'user' })
    const created = ctx.goals.create(root.agent, { objective: 'round-owned' })
    closeTurn(root, humanTurn)
    openTurn(root, { kind: 'goal', goalId: created.id, revision: created.revision, round: 1 })
    const edit = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'edit', objective: 'forbidden',
    }, root.agent)
    expect(edit.error?.info?.code).toBe('GOAL_TOOL_AUTHORITY_REQUIRED')
    const complete = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'complete',
      objective: 'ignored', max_goal_rounds: 12, blocked_reason: 'ignored',
    }, root.agent)
    expect(resultGoal(complete)).toMatchObject({
      phase: 'complete', revision: 2, roundsStarted: 1,
      objective: 'round-owned', maxGoalRounds: created.maxGoalRounds,
    })
  })

  it('enforces the configured model self-block lower bound across admitted rounds', async () => {
    const { ctx, root } = await harness({ blockedAfterConsecutiveRounds: 3 })
    let turn = openTurn(root, { kind: 'user' })
    const created = ctx.goals.create(root.agent, { objective: 'blocked eventually' })
    closeTurn(root, turn)
    const ref: GoalRef = { id: brandString<GoalId>(created.id), revision: created.revision }

    for (let round = 1; round <= 2; round += 1) {
      turn = openTurn(root, { kind: 'goal', goalId: ref.id, revision: ref.revision, round })
      const result = await execute(ctx, 'update_goal', {
        goal_id: ref.id,
        revision: ref.revision,
        action: 'blocked',
        blocked_reason: 'The required credential is still unavailable.',
      }, root.agent)
      expect(result.error?.info?.code).toBe('GOAL_TOOL_BLOCK_THRESHOLD')
      closeTurn(root, turn)
    }
    openTurn(root, { kind: 'goal', goalId: ref.id, revision: ref.revision, round: 3 })
    const blocked = await execute(ctx, 'update_goal', {
      goal_id: ref.id,
      revision: ref.revision,
      action: 'blocked',
      blocked_reason: 'The required credential is still unavailable.',
    }, root.agent)
    expect(resultGoal(blocked)).toMatchObject({
      phase: 'blocked',
      blockedReason: { code: 'model-reported', message: 'The required credential is still unavailable.' },
      roundsStarted: 3,
    })
    expect(blocked.concludesTurn).toBeUndefined()
    const contexts = blocked.additionalContexts ?? []
    expect(contexts).toHaveLength(1)
    const block = contexts[0]?.content[0]
    if (block?.type !== 'text') throw new Error('expected one text wrap-up block')
    expect(block.text).toContain('<goal_blocked>')
    expect(block.text).toContain('The required credential is still unavailable.')
    expect(block.text).toContain("Do not call any more tools in this run; further work waits for the user's next instruction.")
  })

  it('lets direct human authority block before the model threshold', async () => {
    const { ctx, root } = await harness({ blockedAfterConsecutiveRounds: 9 })
    openTurn(root, { kind: 'user' })
    const created = ctx.goals.create(root.agent, { objective: 'human stop' })
    const blocked = await execute(ctx, 'update_goal', {
      goal_id: created.id,
      revision: created.revision,
      action: 'blocked',
      blocked_reason: 'The user asked to stop until a prerequisite is available.',
    }, root.agent)
    expect(resultGoal(blocked)).toMatchObject({
      phase: 'blocked',
      blockedReason: {
        code: 'model-reported',
        message: 'The user asked to stop until a prerequisite is available.',
      },
      roundsStarted: 0,
    })
    expect(blocked.concludesTurn).toBeUndefined()
    expect(blocked.additionalContexts).toBeUndefined()
  })
})
