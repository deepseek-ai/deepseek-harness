/**
 * `sidechat.fork` through the production Session Controller: a side
 * conversation cuts at its source's latest stored event once a turn has
 * started, a running turn included; the inherited pending input is canceled
 * before the child's preset mounts, any inherited todo list, goal, or plan mode
 * is dropped once the preset's projections are mounted, a cold read's repairs
 * stay out of the inherited prefix, and a subagent, a side conversation, or a
 * source without a started turn is refused.
 */
import { Context, Service } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent, AgentHandle, AgentOptions, CreateAgentFromDataOptions } from '@deepseek-ai/dsh-agent'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness, prepareStoredSession, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { agentPresetProjectionDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import { brandString } from '@deepseek-ai/dsh-brand'
import { GoalId, goalProjectionDefinition } from '@deepseek-ai/dsh-goal'
import { type ToolCallId, createMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import PlanModeController, { planProjectionDefinition } from '@deepseek-ai/dsh-plan-mode'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import type { Session, SessionEvent, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionData } from '@deepseek-ai/dsh-session-data'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionQueryEngine from '@deepseek-ai/dsh-session-query'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as ToolTodo from '@deepseek-ai/dsh-tool-todo'
import type { TodoItem } from '@deepseek-ai/dsh-tool-todo'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { Workspace, WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createServiceBackedSession, createSessionTestController } from '../../../api/session-controller/tests/test-remote.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import SidechatController from '../src/index.ts'

const SIDECHAT_WITHDRAWAL_TEXT =
  'The earlier side-conversation read-only default no longer applies; handle requests under this session\'s normal permissions and instructions.'
const SIDECHAT_POLICY_TEXT = [
  'This is a side conversation forked from the main conversation at the point above.',
  'Messages and tool calls here do not appear in the main conversation, though workspace edits affect the shared files.',
  'Answer the user\'s side question directly using read-only inspection by default; do not modify files or run mutating commands unless the user explicitly asks.',
].join('\n')

const sid = (id: string): SessionId => brandString<SessionId>(id)
const wid = (id: string): WorkspaceId => brandString<WorkspaceId>(id)
const message = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
/** The standing todo list a source shows at its cut. */
const PLAN: TodoItem[] = [{ content: 'Ship the fix', status: 'in_progress' }, { content: 'Write the note', status: 'pending' }]

/** Concrete point-read query; the fork never searches. */
class TestSessionQuery extends SessionQueryEngine {
  initialize(): Promise<void> {
    return this[Service.init]()
  }

  override searchSessions(): Promise<never> {
    return Promise.reject(new Error('session search is not configured in this test'))
  }

  override searchEvents(): Promise<never> {
    return Promise.reject(new Error('event search is not configured in this test'))
  }
}

/** The Workspace fields the fork reads and calls. */
type ForkWorkspace = Pick<Workspace, 'id' | 'sessionIds' | 'attachSession'>

/** Sessions whose Agent's inbox the fork cleared, in creation order. */
const cleared = new WeakMap<Context, SessionId[]>()
const archivedByCtx = new WeakMap<Context, SessionId[]>()
/** Sessions the fake Workspace registry reports as being deleted. */
const deletingByCtx = new WeakMap<Context, SessionId[]>()

const modelSetters = new WeakMap<Context, (next: { provider: string; model: string; reasoningEffort: string | undefined }) => void>()

/** Called when the fixture's Agent clears its inbox, so a test can order the clear against the child's events. */
const clearObservers = new WeakMap<Context, () => void>()

/** The data-backed creations the Agent factory received, in order. */
const creations = new WeakMap<Context, { data: SessionData; options: CreateAgentFromDataOptions }[]>()

/**
 * The Session, projection, query, model, and Workspace services the Host half injects, the production Session
 * Controller whose Host fork `sidechat.fork` calls, and a factory that publishes the forked data in place.
 */
async function composed(workspaces: readonly ForkWorkspace[] = []): Promise<Context> {
  const ctx = new Context()
  const clears: SessionId[] = []
  cleared.set(ctx, clears)
  const created: { data: SessionData; options: CreateAgentFromDataOptions }[] = []
  creations.set(ctx, created)
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  // Sources and forked children are stored through the JSONL backend on a root the context's disposal removes.
  const root = await mkdtemp(join(tmpdir(), 'dsh-sidechat-fork-'))
  ctx.effect(() => () => rm(root, { recursive: true, force: true }), 'fork.host.spec composed()')
  await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt)
  await new TestSessionQuery(ctx).initialize()
  let currentModel: { provider: string; model: string; reasoningEffort: string | undefined } = {
    provider: 'default-provider', model: 'default-model', reasoningEffort: 'medium',
  }
  modelSetters.set(ctx, (next) => { currentModel = next })
  const archivedSessionIds: SessionId[] = []
  archivedByCtx.set(ctx, archivedSessionIds)
  const deletingSessionIds: SessionId[] = []
  deletingByCtx.set(ctx, deletingSessionIds)
  ctx.provide('workspaceRegistry', { list: () => workspaces, archivedSessionIds, deletingSessionIds } as never)
  ctx.provide('agentDefaultModel', { currentSelection: () => currentModel } as never)
  ctx.provide('typertGateway', {} as never)
  ctx.agents.setFactory({
    createAgent: () => Promise.reject(new Error('unexpected createAgent')),
    resume: () => Promise.reject(new Error('fork test sources are live')),
    createFromData: async (ownerCtx: Context, data: SessionData, options: CreateAgentFromDataOptions): Promise<AgentHandle> => {
      created.push({ data, options })
      const session = prepareStoredSession(ctx, data, { mode: options.mode })
      ctx.effect(function* () {
        yield ctx.sessions.enter(session)
        ctx.sessions.announce(session)
      }, 'fork.host.spec createFromData()')
      const agent = {} as Agent
      Object.assign(agent, {
        id: session.id,
        session,
        status: 'idle',
        ctx: ownerCtx,
        inbox: { nextStep: [], clear: () => { clears.push(session.id); clearObservers.get(ctx)?.() } },
        inject: () => {},
      })
      await options.setup?.(ownerCtx, agent)
      await registerTestAgent(ctx, agent)
      return { agent, dispose: () => data.close() }
    },
  })
  await createSessionTestController(ctx, {
    cwd: root, defaultModelSelection: () => ({ provider: currentModel.provider, model: currentModel.model }),
  })
  await ctx.plugin(SidechatController)
  return ctx
}

/** Tail turn appended after the completed ones: none, or left open. */
type Tail = 'none' | 'open'

async function liveAgent(
  ctx: Context,
  id: string,
  turns: number,
  tail: Tail = 'none',
  lineage: { parentSession?: SessionId; origin?: 'subagent' | 'side'; withPlanAndTodo?: 'active' | 'pending' } = {},
): Promise<Session> {
  const { withPlanAndTodo, ...meta } = lineage
  const session = await createServiceBackedSession(ctx, sid(id), { cwd: '/proj', ...meta })
  for (let turn = 1; turn <= turns; turn++) {
    session.append('turn/start', { turn })
    session.append('user/message', message(`prompt ${String(turn)}`), { surfaceOp: 'append' })
    if (withPlanAndTodo === 'active') {
      session.append('todo/write', { todos: [{ content: 'Done step', status: 'completed' }] })
      session.append('plan/mode', { active: true })
    } else if (withPlanAndTodo === 'pending') {
      session.append('todo/write', { todos: PLAN })
    }
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  if (tail === 'open') {
    session.append('turn/start', { turn: turns + 1 })
    session.append('user/message', message('open prompt'), { surfaceOp: 'append' })
    if (withPlanAndTodo === 'pending') {
      const commandId = brandString<SessionEvent<'command/run'>['data']['commandId']>('cmd-plan')
      session.append('command/run', { commandId, name: 'plan', args: '', source: { kind: 'user' } })
      session.append('command/done', { commandId, kind: 'success', text: 'Entering plan mode.' })
    }
  }
  const stub: Partial<Agent> = {
    id: session.id,
    session,
    status: 'idle',
    ctx,
    inbox: { nextStep: [] } as never,
    inject: () => {},
  }
  await registerTestAgent(ctx, stub as Agent)
  return session
}

const failure = (promise: Promise<unknown>) => promise.then(() => undefined, (error: unknown) => remoteErrorOf(error))

describe('sidechat.fork', () => {
  it.each([
    { turns: 1, tail: 'none', withPlanAndTodo: undefined, own: ['session/end-seed', 'session/title'] },
    { turns: 1, tail: 'open', withPlanAndTodo: undefined, own: ['session/end-seed', 'turn/end', 'session/title'] },
    { turns: 0, tail: 'open', withPlanAndTodo: undefined, own: ['session/end-seed', 'turn/end', 'session/title'] },
    { turns: 1, tail: 'none', withPlanAndTodo: 'active', own: ['session/end-seed', 'session/title', 'todo/write', 'plan/mode'] },
    { turns: 1, tail: 'open', withPlanAndTodo: 'pending', own: ['session/end-seed', 'turn/end', 'session/title', 'todo/write', 'plan/mode'] },
  ] as const)('cuts at the last event with $turns completed turn(s), a $tail tail, and $withPlanAndTodo state', async ({ turns, tail, withPlanAndTodo, own: ownTypes }) => {
    const ctx = await composed()
    if (withPlanAndTodo !== undefined) {
      ctx.provide('tools', { register: () => () => {} } as never)
      await ctx.plugin(ToolTodo, { allowParallelInProgress: true })
      await ctx.sessionProjections.register(planProjectionDefinition)
    }
    const source = await liveAgent(ctx, 'session-latest', turns, tail, withPlanAndTodo === undefined ? {} : { withPlanAndTodo })
    const inherited = source.snapshotEvents()
    const { sessionId } = await ctx.sidechat.fork({ sessionId: source.id })
    const child = ctx.sessions.get(sessionId)!
    expect(child.header).toMatchObject({ origin: 'side', parentSession: source.id, isSeeded: true, cwd: '/proj' })
    expect(child.inheritedEventCount).toBe(inherited.length)
    expect(child.snapshotEvents().slice(0, inherited.length)).toEqual(inherited)
    const own = child.snapshotEvents().slice(inherited.length)
    expect(own.map(event => event.type)).toEqual(ownTypes)
    const closer = own.find(event => event.type === 'turn/end')
    if (tail === 'open') expect(closer?.type === 'turn/end' && closer.data.reason).toEqual({ kind: 'forked' })
    if (withPlanAndTodo !== undefined) {
      expect(own.slice(-2)).toMatchObject([
        { type: 'todo/write', data: { todos: [] } },
        { type: 'plan/mode', data: { active: false } },
      ])
    }
    expect(cleared.get(ctx)).toEqual([sessionId])
    // An unused fork does not touch its source log until the child records post-fork usage.
    expect(source.snapshotEvents()).toEqual(inherited)
    expect(ctx.sessionProjections.getProjections(source).values.sideConversations).toEqual([])
    child.append('turn/start', { turn: turns + 1 })
    await vi.waitFor(() => { expect(ctx.sessionProjections.getProjections(source).values.sideConversations).toEqual([sessionId]) })
    expect(source.snapshotEvents().slice(0, inherited.length)).toEqual(inherited)
    expect(source.snapshotEvents().slice(inherited.length).map(event => event.type)).toEqual(['plugin:client-ui-sidechat/forked'])
  })

  it('rejects a source before its first turn starts, a subagent, a side conversation, and an unknown Session', async () => {
    const ctx = await composed()
    const unstarted = await liveAgent(ctx, 'session-unstarted', 0)
    unstarted.append('session/title', { title: 'Named before any turn', messageSeqs: [], source: { kind: 'user' } })
    const unavailable = await failure(ctx.sidechat.fork({ sessionId: unstarted.id }))
    expect(unavailable).toMatchObject({ code: 'session/fork-unavailable', details: { sessionId: unstarted.id } })
    expect(unavailable?.message).toContain('no started turn')
    const subagent = await liveAgent(ctx, 'session-subagent', 1, 'none', { origin: 'subagent', parentSession: unstarted.id })
    const fromSubagent = await failure(ctx.sidechat.fork({ sessionId: subagent.id }))
    expect(fromSubagent?.code).toBe('gateway/bad-request')
    expect(fromSubagent?.message).toContain('subagent')
    const side = await liveAgent(ctx, 'session-side', 1, 'none', { origin: 'side', parentSession: unstarted.id })
    const fromSide = await failure(ctx.sidechat.fork({ sessionId: side.id }))
    expect(fromSide?.code).toBe('gateway/bad-request')
    expect(fromSide?.message).toContain('another side conversation')
    expect(await failure(ctx.sidechat.fork({ sessionId: sid('missing') }))).toMatchObject({
      code: 'session/not-found', details: { sessionId: sid('missing') },
    })
    expect(ctx.sessions.list().map(session => session.id)).toEqual([unstarted.id, subagent.id, side.id])
  })

  it('refuses a source whose deletion is in progress before storing a child', async () => {
    const ctx = await composed()
    const source = await liveAgent(ctx, 'session-source', 1)
    deletingByCtx.get(ctx)!.push(source.id)
    expect(await failure(ctx.sidechat.fork({ sessionId: source.id }))).toMatchObject({
      code: 'session/deleting', details: { sessionId: source.id },
    })
    expect(ctx.sessions.list().map(session => session.id)).toEqual([source.id])
  })

  it('attaches the child to the source\'s Workspace and reports a published child whose attachment failed', async () => {
    const attached: SessionId[] = []
    const workspace = {
      id: wid('ws-1'), sessionIds: [sid('session-in-workspace')],
      attachSession: (id: SessionId) => { attached.push(id); return id === attached[0] ? Promise.resolve() : Promise.reject(new Error('full')) },
    } satisfies ForkWorkspace
    const ctx = await composed([workspace])
    const source = await liveAgent(ctx, 'session-in-workspace', 1)
    const { sessionId } = await ctx.sidechat.fork({ sessionId: source.id })
    expect(attached).toEqual([sessionId])
    const refused = await failure(ctx.sidechat.fork({ sessionId: source.id }))
    expect(refused).toMatchObject({ code: 'session/workspace-attach-failed', details: { sessionId: attached[1], workspaceId: 'ws-1' } })
    expect(ctx.sessions.get(attached[1]!)).toBeDefined()
  })

  it('composes the child from the source\'s Agent preset, cancels inherited input before mounting it, and drops inherited state after mounting', async () => {
    const ctx = await composed()
    ctx.provide('tools', { register: () => () => {} } as never)
    await ctx.plugin(ToolTodo, { allowParallelInProgress: true })
    await ctx.sessionProjections.register(planProjectionDefinition)
    const order: string[] = []
    const presets = {
      resolve: vi.fn((id?: string) => Promise.resolve({ id: id ?? 'default-preset' })),
      mount: vi.fn((_agentCtx: Context, id: string) => { order.push(`mount ${id}`); return Promise.resolve({ id }) }),
    }
    ctx.provide('agentPresets', presets as never)
    await ctx.sessionProjections.register(agentPresetProjectionDefinition)
    const source = await liveAgent(ctx, 'session-preset', 1, 'none', { withPlanAndTodo: 'active' })
    source.append('agent-preset/selected', { agentPreset: 'reviewer' })
    clearObservers.set(ctx, () => { order.push('clear') })
    ctx.on('session/event', (session, event) => {
      if (session.header.origin === 'side') order.push(`${event.type} ${JSON.stringify(event.data)}`)
    })
    const { sessionId } = await ctx.sidechat.fork({ sessionId: source.id })
    expect(ctx.sessions.get(sessionId)!.header).toMatchObject({ agentPreset: 'reviewer' })
    expect(order).toEqual([
      'clear',
      'session/title {"title":"Side conversation","messageSeqs":[],"source":{"kind":"user"}}',
      'mount reviewer',
      'todo/write {"todos":[]}',
      'plan/mode {"active":false}',
    ])
    // A source that records no preset selection resolves the configured default preset.
    const plain = await liveAgent(ctx, 'session-no-preset', 1)
    const second = await ctx.sidechat.fork({ sessionId: plain.id })
    expect(ctx.sessions.get(second.sessionId)!.header).toMatchObject({ agentPreset: 'default-preset' })
  })

  it('attaches a side conversation of an unattached subagent-created source through the lineage, and reports a lineage read failure', async () => {
    const attached: SessionId[] = []
    const workspace = { id: wid('ws-root'), sessionIds: [sid('session-root')], attachSession: (id: SessionId) => { attached.push(id); return Promise.resolve() } }
    const ctx = await composed([workspace])
    const root = await liveAgent(ctx, 'session-root', 1)
    const child = await liveAgent(ctx, 'session-child-of-root', 1, 'none', { parentSession: root.id })
    const { sessionId } = await ctx.sidechat.fork({ sessionId: child.id })
    expect(attached).toEqual([sessionId])
    // A lineage without an attached ancestor leaves the side conversation unattached.
    const loose = await liveAgent(ctx, 'session-loose', 1)
    const orphan = await liveAgent(ctx, 'session-child-of-loose', 1, 'none', { parentSession: loose.id })
    await ctx.sidechat.fork({ sessionId: orphan.id })
    expect(attached).toEqual([sessionId])
    vi.spyOn(ctx.sessionQuery, 'traceSession').mockRejectedValueOnce(new Error('lineage unavailable'))
    const unreadable = await failure(ctx.sidechat.fork({ sessionId: child.id }))
    expect(unreadable?.code).toBe('gateway/internal')
    expect(unreadable?.message).toContain('lineage unavailable')
  })

  it('reports a source the query cannot read', async () => {
    const ctx = await composed()
    vi.spyOn(ctx.sessionQuery, 'observeSession').mockRejectedValueOnce(new Error('storage offline'))
    const offline = await failure(ctx.sidechat.fork({ sessionId: sid('unreadable') }))
    expect(offline?.code).toBe('gateway/internal')
    expect(offline?.message).toContain('storage offline')

    const source = await liveAgent(ctx, 'session-events-fail', 1)
    const observe = ctx.sessionQuery.observeSession.bind(ctx.sessionQuery)
    vi.spyOn(ctx.sessionQuery, 'observeSession').mockImplementationOnce(async (id) => {
      const raw = await observe(id)
      return {
        ...raw,
        data: { ...raw.data, readEvents: () => Promise.reject(new Error('log read failed')) },
      }
    })
    const readFailed = await failure(ctx.sidechat.fork({ sessionId: source.id }))
    expect(readFailed?.code).toBe('gateway/internal')
    expect(readFailed?.message).toContain('log read failed')
  })

  it('refuses an observation without projections, which Agent composition requires, before storing a child', async () => {
    const ctx = await composed()
    const source = await liveAgent(ctx, 'session-unprojected-observation', 1)
    const observe = ctx.sessionQuery.observeSession.bind(ctx.sessionQuery)
    vi.spyOn(ctx.sessionQuery, 'observeSession').mockImplementationOnce(async (id) => {
      const { projections: _projections, ...observation } = await observe(id)
      return observation
    })
    const create = vi.spyOn(ctx.sessionPersistence, 'create')
    // The default observation always carries projections, so this is a defect and keeps its own error.
    // An exact message: a `gateway/internal` wrapper would prefix it with the fork failure.
    const refusal = await ctx.sidechat.fork({ sessionId: source.id }).then(() => undefined, (error: unknown) => error)
    expect(refusal).toHaveProperty('message', 'api-session: Agent activation requires a projected Session observation')
    expect(refusal).not.toHaveProperty('code')
    expect(create).not.toHaveBeenCalled()
  })

  it('reports a creation the Agent factory refused', async () => {
    const ctx = await composed()
    const source = await liveAgent(ctx, 'session-refused', 1)
    vi.spyOn(ctx.agents, 'createFromData').mockRejectedValueOnce(new Error('factory closed'))
    const refused = await failure(ctx.sidechat.fork({ sessionId: source.id }))
    expect(refused?.code).toBe('gateway/internal')
    expect(refused?.message).toContain('factory closed')
    expect(ctx.sessions.list().map(session => session.id)).toEqual([source.id])
  })

  it('cuts a cold source at the last stored event, before the closers the read appended', async () => {
    const ctx = await composed()
    const sourceId = sid('session-cold-interrupted')
    const callId = brandString<ToolCallId>('cold-interrupted')
    const header: SessionHeader = { version: SESSION_FORMAT_VERSION, id: sourceId, createdAt: 1, cwd: '/proj', isSeeded: false }
    const stored = [
      { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
      { type: 'step/start', seq: 1, time: 2, data: { turn: 1, step: 1 } },
      { type: 'user/message', seq: 2, time: 3, data: message('work'), surfaceOp: 'append' },
      {
        type: 'assistant/message', seq: 3, time: 4, surfaceOp: 'append',
        data: {
          stream: [], turn: 1, step: 1,
          message: createMessage({
            role: 'assistant',
            content: [{ type: 'tool-call', id: callId, name: 'read', arguments: '{}' }],
            source: { kind: 'model', provider: 'mock', model: 'mock' },
          }),
        },
      },
      { type: 'tool/call', seq: 4, time: 5, data: { turn: 1, step: 1, callId, name: 'read', arguments: '{}' } },
    ] as SessionEvent[]
    // The source is a stored, closed record; the cold read appends the open turn's closers in memory.
    const writer = await ctx.sessionPersistence.create(header)
    await writer.append(stored)
    await writer.flush()
    await writer.close()
    const create = vi.spyOn(ctx.sessionPersistence, 'create')

    const { sessionId } = await ctx.sidechat.fork({ sessionId: sourceId })

    expect(create.mock.calls.at(-1)?.[1]).toMatchObject({
      inheritedEventCount: stored.length, parentSource: { sessionId: sourceId, endSeq: stored.length },
    })
    const child = ctx.sessions.get(sessionId)!
    expect(child.inheritedEventCount).toBe(stored.length)
    expect(child.snapshotEvents().slice(0, stored.length)).toEqual(stored)
    expect(child.snapshotEvents().slice(stored.length).map(event => event.type)).toEqual([
      'session/end-seed', 'tool/result', 'step/end', 'turn/end', 'session/title',
    ])
    expect(child.snapshotEvents().some(event => event.type === 'turn/end' && event.data.reason.kind === 'interrupted')).toBe(false)
  })

  it('cancels the inherited input, empties the inherited todo list, leaves the inherited plan mode, and keeps input injected at creation, through the real agent loop', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountAgentLoopTestDependencies(ctx)
    const harness = await mountAgentLoopTestHarness(ctx)
    await ctx.plugin(ToolTodo, { allowParallelInProgress: true })
    await ctx.plugin(PlanModeController, { section: 'Plan; do not edit.' })
    // The source's turn writes its plan through the real tool; the side child's turn answers in text.
    const adapter = new MockAdapter([
      toolCallResponse('plan', 'todo_write', { todos: PLAN }),
      textResponse('reply'),
      textResponse('reply'),
      textResponse('branched reply'),
    ])
    ctx.llm.registerAdapter(['mock'], adapter)
    await new TestSessionQuery(ctx).initialize()
    ctx.provide('workspaceRegistry', { list: () => [], archivedSessionIds: [], deletingSessionIds: [], isSessionBlocked: () => false } as never)
    ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'mock', model: 'mock' }) } as never)
    ctx.provide('typertGateway', {} as never)
    await createSessionTestController(ctx, { cwd: tmpdir(), defaultModelSelection: () => ({ provider: 'mock', model: 'mock' }) })
    await ctx.plugin(SidechatController)
    const source = await harness.create(sid('source-queued'), { provider: 'mock', model: 'mock' })
    source.followup(message('A'))
    await source.whenIdle()
    expect(ctx.sessionProjections.getProjections(source.session, ['todos']).values.todos).toEqual(PLAN)
    // `/plan` between turns commits plan mode at once and queues its user-switch notice for the next step.
    expect(ctx.planMode.set(source, true)).toBe('committed')
    expect(source.inbox.nextStep.map(item => item.source.kind)).toEqual(['plan-mode'])
    source.inbox.append('next-turn', message('B'))
    const original = source.session.snapshotEvents()
    // A SessionStart hook injects context for every created Agent, the side child included.
    ctx.on('agent/created', ({ agent }) => {
      if (agent.id === source.id) return
      agent.inject(createUserMessage({ content: [{ type: 'text', text: 'preamble' }], source: { kind: 'test' } }))
    })

    const { sessionId } = await ctx.sidechat.fork({ sessionId: source.id })

    const child = ctx.agents.get(sessionId)!
    expect(child.session.inheritedEventCount).toBe(original.length)
    expect(child.session.snapshotEvents().slice(0, original.length)).toEqual(original)
    expect(child.session.snapshotEvents().slice(original.length)).toMatchObject([
      { type: 'session/end-seed', data: { inherited: true } },
      { type: 'agent/inbox/spliced', data: { target: 'next-step', start: 0, removedCount: 1, inserted: [], outcome: 'canceled' } },
      { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [], outcome: 'canceled' } },
      { type: 'session/title', data: { title: 'Side conversation', messageSeqs: [], source: { kind: 'user' } } },
      { type: 'todo/write', data: { todos: [] } },
      { type: 'plan/mode', data: { active: false } },
      { type: 'agent/inbox/spliced', data: { target: 'next-step', start: 0, inserted: [{ source: { kind: 'test' } }] } },
    ])
    expect(child.inbox.nextTurn).toEqual([])
    expect(child.inbox.nextStep.map(item => item.source.kind)).toEqual(['test'])
    // The side conversation shows no todo list and is out of plan mode while the source keeps both.
    expect(ctx.sessionProjections.getProjections(child.session, ['todos']).values.todos).toEqual([])
    expect(ctx.sessionProjections.getProjections(source.session, ['todos']).values.todos).toEqual(PLAN)
    expect(ctx.sessionProjections.getProjections(child.session, ['plan']).values.plan).toEqual({ active: false, pending: false })
    expect(ctx.sessionProjections.getProjections(source.session, ['plan']).values.plan).toEqual({ active: true, pending: false })
    const requestCount = adapter.requests.length
    child.followup(message('C'))
    await child.whenIdle()
    const userTexts = child.session.deriveMessages().flatMap(item => item.role === 'user'
      ? item.content.flatMap(part => part.type === 'text' ? [part.text] : []) : [])
    expect(userTexts).toEqual(['A', 'preamble', 'C'])
    expect(adapter.requests.slice(requestCount)).toHaveLength(1)
    // The child's request tells the model plan mode is inactive and admits `sidechat:policy`, without the source's queued switch notice.
    const systemTexts = adapter.requests.at(-1)?.messages.flatMap(item => item.role === 'system'
      ? item.content.flatMap(part => part.type === 'text' ? [part.text] : []) : []) ?? []
    expect(systemTexts).toEqual(expect.arrayContaining([
      expect.stringContaining('Plan mode is inactive. The plan-mode instructions no longer apply.'),
      SIDECHAT_POLICY_TEXT,
    ]))
    expect(source.inbox.nextTurn).toHaveLength(1)
    expect(source.inbox.nextStep).toHaveLength(1)
    // The source lists its side conversation once the record lands, and its queue stays.
    await vi.waitFor(() => { expect(ctx.sessionProjections.getProjections(source.session).values.sideConversations).toEqual([sessionId]) })
    expect(source.session.snapshotEvents().slice(0, original.length)).toEqual(original)
    expect(source.session.snapshotEvents().slice(original.length).map(event => event.type)).toEqual(['plugin:client-ui-sidechat/forked'])

    // An ordinary fork from the side conversation withdraws `sidechat:policy` on its first turn.
    const branchedId = (await ctx.sessionController.fork({ sessionId: child.id })).sessionId
    const branched = ctx.agents.get(branchedId)!
    expect(branched.session.header.origin).toBeUndefined()
    expect(branched.inbox.nextStep.map(item => item.source)).toMatchObject([{ kind: 'test' }])
    branched.followup(message('D'))
    await branched.whenIdle()
    const branchedUserTexts = branched.session.deriveMessages().flatMap(item => item.role === 'user'
      ? item.content.flatMap(part => part.type === 'text' ? [part.text] : []) : [])
    expect(branchedUserTexts).toEqual(['A', 'preamble', 'C', 'preamble', 'D'])
    const branchedSystemTexts = adapter.requests.at(-1)?.messages.flatMap(item => item.role === 'system'
      ? item.content.flatMap(part => part.type === 'text' ? [part.text] : []) : []) ?? []
    expect(branchedSystemTexts).toContain(SIDECHAT_WITHDRAWAL_TEXT)
  })

  it('clears an inherited goal and leaves a pending /plan selection without touching the source', async () => {
    const ctx = await composed()
    await ctx.sessionProjections.register(planProjectionDefinition)
    await ctx.sessionProjections.register(goalProjectionDefinition)
    const source = await liveAgent(ctx, 'session-goal-pending-plan', 1, 'open')
    const goalId = GoalId('goal-main-1')
    source.append('goal/change', {
      kind: 'goal/change',
      version: 1,
      operation: 'create',
      goal: { id: goalId, revision: 1, objective: 'Finish the main task', phase: 'active', maxGoalRounds: 5 },
      roundsStarted: 0,
      createdAt: 100,
      updatedAt: 100,
    })
    const planCommandId = brandString<SessionEvent<'command/run'>['data']['commandId']>('cmd-pending-plan')
    source.append('command/run', { commandId: planCommandId, name: 'plan', args: '', source: { kind: 'user' } })
    source.append('command/done', { commandId: planCommandId, kind: 'success', text: 'Plan mode will start on the next step.' })
    expect(ctx.sessionProjections.getProjections(source, ['plan', 'goal']).values).toMatchObject({
      plan: { active: false, pending: true },
      goal: { goal: { id: goalId, revision: 1, phase: 'active' } },
    })

    const { sessionId } = await ctx.sidechat.fork({ sessionId: source.id })
    const child = ctx.sessions.get(sessionId)!
    const own = child.snapshotEvents().slice(child.inheritedEventCount)
    expect(own.map(event => event.type)).toEqual(['session/end-seed', 'turn/end', 'session/title', 'plan/mode', 'goal/change'])
    expect(own[3]).toMatchObject({
      type: 'plan/mode',
      data: { active: false },
    })
    expect(own[4]).toMatchObject({
      type: 'goal/change',
      data: { operation: 'clear', cleared: { id: goalId, revision: 2 } },
    })
    expect(ctx.sessionProjections.getProjections(child, ['plan', 'goal']).values).toEqual({
      plan: { active: false, pending: false },
      goal: null,
    })
    expect(ctx.sessionProjections.getProjections(source, ['plan', 'goal']).values).toMatchObject({
      plan: { active: false, pending: true },
      goal: { goal: { id: goalId, revision: 1, phase: 'active' } },
    })
  })

  it('assigns an unnumbered initial title first and numbered titles thereafter within each source, and pins via sessionTitle.rename', async () => {
    const ctx = await composed()
    const warnings: string[] = []
    vi.spyOn(ctx.logger, 'warn').mockImplementation((msg: string) => { warnings.push(msg) })

    const unprojectedSource = await liveAgent(ctx, 'session-unprojected', 1)
    unprojectedSource.append('session/title', { title: 'Draft', messageSeqs: [], source: { kind: 'user' } })
    const [unprojFirst, unprojSecond] = await Promise.all([
      ctx.sidechat.fork({ sessionId: unprojectedSource.id }),
      ctx.sidechat.fork({ sessionId: unprojectedSource.id, titlePrefix: '   ' }),
    ])
    expect(ctx.sessions.get(unprojFirst.sessionId)!.snapshotEvents().at(-1)).toMatchObject({
      type: 'session/title', data: { title: 'Side conversation', source: { kind: 'user' } },
    })
    expect(ctx.sessions.get(unprojSecond.sessionId)!.snapshotEvents().at(-1)).toMatchObject({
      type: 'session/title', data: { title: 'Side conversation (1)', source: { kind: 'user' } },
    })

    // An unrelated conversation's side child or title never shifts this source's numbering.
    const unrelated = await liveAgent(ctx, 'session-other', 1)
    unrelated.append('session/title', { title: '侧边对话', messageSeqs: [], source: { kind: 'user' } })
    await liveAgent(ctx, 'session-other-side', 1, 'none', { origin: 'side', parentSession: unrelated.id })

    const source = await liveAgent(ctx, 'session-titled', 1)
    source.append('session/title', { title: 'Release checklist', messageSeqs: [], source: { kind: 'user' } })

    // Verify live agentOptions getters reflect dynamic default-model changes.
    const [first, second] = await Promise.all([
      ctx.sidechat.fork({ sessionId: source.id, titlePrefix: ' 侧边对话 ' }),
      ctx.sidechat.fork({ sessionId: source.id, titlePrefix: '侧边对话' }),
    ])
    const capturedOptions: AgentOptions | undefined = creations.get(ctx)!.at(-1)?.options.agentOptions
    expect(capturedOptions).toMatchObject({
      provider: 'default-provider', model: 'default-model', reasoningEffort: 'medium',
    })
    modelSetters.get(ctx)!({ provider: 'next-provider', model: 'next-model', reasoningEffort: undefined })
    expect(capturedOptions).toMatchObject({
      provider: 'next-provider', model: 'next-model', reasoningEffort: undefined,
    })
    expect(ctx.sessions.get(first.sessionId)!.snapshotEvents().at(-1)).toMatchObject({
      type: 'session/title',
      data: { title: '侧边对话', messageSeqs: [], source: { kind: 'user' } },
    })
    expect(ctx.sessions.get(second.sessionId)!.snapshotEvents().at(-1)).toMatchObject({
      type: 'session/title',
      data: { title: '侧边对话 (1)', messageSeqs: [], source: { kind: 'user' } },
    })

    // Archiving an unused resident side conversation frees its title slot.
    archivedByCtx.get(ctx)!.push(second.sessionId)
    const afterUnusedSecondClosed = await ctx.sidechat.fork({ sessionId: source.id, titlePrefix: '侧边对话' })
    expect(ctx.sessions.get(afterUnusedSecondClosed.sessionId)!.snapshotEvents().at(-1)).toMatchObject({
      type: 'session/title',
      data: { title: '侧边对话 (1)', source: { kind: 'user' } },
    })
    archivedByCtx.get(ctx)!.push(first.sessionId, afterUnusedSecondClosed.sessionId)
    const reclaimedBase = await ctx.sidechat.fork({ sessionId: source.id, titlePrefix: '侧边对话' })
    expect(ctx.sessions.get(reclaimedBase.sessionId)!.snapshotEvents().at(-1)).toMatchObject({
      type: 'session/title',
      data: { title: '侧边对话', source: { kind: 'user' } },
    })
    archivedByCtx.get(ctx)!.length = 0

    // Unrecorded untitled resident side children and archived-but-recorded side children both advance the source's count.
    await liveAgent(ctx, 'session-resident-unrecorded', 0, 'none', {
      origin: 'side', parentSession: source.id,
    })
    const recordedUsed = await liveAgent(ctx, 'session-recorded-archived', 1, 'none', {
      origin: 'side', parentSession: source.id,
    })
    await vi.waitFor(() => {
      expect(ctx.sessionProjections.getProjections(source).values.sideConversations).toContain(recordedUsed.id)
    })
    archivedByCtx.get(ctx)!.push(recordedUsed.id)
    const renameCalls: string[] = []
    let rejectNextRename = false
    ctx.provide('sessionTitle', {
      rename: (target: Session, raw: string) => {
        renameCalls.push(raw)
        if (rejectNextRename) {
          rejectNextRename = false
          throw new Error('empty normalized title')
        }
        target.append('session/title', { title: raw.trim(), messageSeqs: [], source: { kind: 'user' } })
      },
    } as never)
    const viaService = await ctx.sidechat.fork({ sessionId: source.id, titlePrefix: '侧边对话' })
    expect(renameCalls).toEqual(['侧边对话 (6)'])
    expect(ctx.sessions.get(viaService.sessionId)!.snapshotEvents().at(-1)).toMatchObject({
      type: 'session/title',
      data: { title: '侧边对话 (6)', source: { kind: 'user' } },
    })
    rejectNextRename = true
    const rejectedTitleChild = await ctx.sidechat.fork({ sessionId: source.id, titlePrefix: '侧边对话' })
    expect(ctx.sessions.get(rejectedTitleChild.sessionId)).toBeDefined()
    expect(warnings.some(entry => entry.includes('initial title for') && entry.includes('empty normalized title'))).toBe(true)
  })
})
