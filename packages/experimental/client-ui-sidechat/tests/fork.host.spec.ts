/**
 * `sidechat.fork`: a side conversation cuts at its source's latest stored
 * event once a turn has started, a running turn included; the inherited
 * pending input is canceled before the child's preset mounts, any inherited
 * todo list, goal, or plan mode is dropped once the preset's projections are
 * mounted, a cold read's repairs stay out of the inherited prefix, and a
 * subagent, a side conversation, or a source without a started turn is refused.
 */
import { Context, Service } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent, AgentHandle, CreateAgentOptions } from '@deepseek-ai/dsh-agent'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLiveSession, mountAgentLoopTestDependencies, mountAgentLoopTestHarness, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { agentPresetProjectionDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import { brandString } from '@deepseek-ai/dsh-brand'
import { GoalId, goalProjectionDefinition } from '@deepseek-ai/dsh-goal'
import { type ToolCallId, createMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import PlanModeController, { planProjectionDefinition } from '@deepseek-ai/dsh-plan-mode'
import { buildForkSeed, SESSION_FORMAT_VERSION, SessionLogOffset } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import type { Session, SessionEvent, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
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

/** The Session, projection, query, model, and Workspace services the Host half injects, with a factory that creates Sessions in place. */
/** Sessions whose Agent's inbox the fork cleared, in creation order. */
const cleared = new WeakMap<Context, SessionId[]>()
/** Sessions whose Agent the fake factory disposed, in order. */
const released = new WeakMap<Context, SessionId[]>()
/** Sessions whose Agent the fake `subagents` service drained, in order. */
const drained = new WeakMap<Context, SessionId[]>()
/** Sessions whose Agent disposal the fake factory refuses. */
const refusing = new WeakMap<Context, Set<SessionId>>()
/** Harness knobs: make `drainDescendants` reject. */
const refuseDrain = new WeakMap<Context, boolean>()
const archivedByCtx = new WeakMap<Context, SessionId[]>()
/** Deletion state read by the fake registry. */
const registryByCtx = new WeakMap<Context, {
  readonly deletingSessionIds: SessionId[]
  onCheck: ((checks: number) => void) | undefined
  checks: number
}>()
/** Spy recording deleteSession calls made by the fork. */
const deleteSessionByCtx = new WeakMap<Context, ReturnType<typeof vi.fn>>()

const modelSetters = new WeakMap<Context, (next: { provider: string; model: string; reasoningEffort: string | undefined }) => void>()

async function composed(workspaces: readonly ForkWorkspace[] = []): Promise<Context> {
  const ctx = new Context()
  const clears: SessionId[] = []
  cleared.set(ctx, clears)
  released.set(ctx, [])
  drained.set(ctx, [])
  refusing.set(ctx, new Set())
  refuseDrain.set(ctx, false)
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  // Sources and the fake factory's children are stored through the JSONL backend on a root the context's disposal removes.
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
  const registry = { deletingSessionIds: [] as SessionId[], onCheck: undefined as ((checks: number) => void) | undefined, checks: 0 }
  registryByCtx.set(ctx, registry)
  const deleteSession = vi.fn(async () => [] as SessionId[])
  deleteSessionByCtx.set(ctx, deleteSession)
  ctx.provide('workspaceRegistry', {
    get deletingSessionIds() {
      registry.checks += 1
      registry.onCheck?.(registry.checks)
      return registry.deletingSessionIds
    },
    deleteSession,
    list: () => workspaces,
    archivedSessionIds,
  } as never)
  ctx.provide('agentDefaultModel', { currentSelection: () => currentModel } as never)
  ctx.provide('sessionController', { resolveAgent: () => Promise.resolve({ error: new Error('not resumable') }) } as never)
  ctx.provide('subagents', {
    drainDescendants: (agents: readonly Agent[]) => {
      if (refuseDrain.get(ctx) === true) return Promise.reject(new Error('drain refused'))
      for (const agent of agents) drained.get(ctx)?.push(agent.id)
      return Promise.resolve()
    },
  } as never)
  ctx.agents.setFactory({
    createAgent: async (ownerCtx: Context, options: CreateAgentOptions): Promise<AgentHandle> => {
      const session = await createLiveSession(ctx, {
        id: options.sessionId,
        ...options.seed === undefined ? {} : { seed: [...options.seed] },
        ...options.meta === undefined ? {} : { meta: options.meta },
        ...options.inheritedEventCount === undefined ? {} : { inheritedEventCount: options.inheritedEventCount },
      })
      const agent = {} as Agent
      Object.assign(agent, {
        id: session.id,
        session,
        status: 'idle',
        ctx: ownerCtx,
        inbox: { nextStep: [], clear: () => { clears.push(session.id) } },
        inject: () => {},
      })
      await options.setup?.(ownerCtx, agent)
      await registerTestAgent(ctx, agent)
      return {
        agent,
        dispose: () => {
          released.get(ctx)?.push(session.id)
          return refusing.get(ctx)?.has(session.id) === true
            ? Promise.reject(new Error(`disposal of "${session.id}" refused`))
            : Promise.resolve()
        },
      }
    },
    resume: () => Promise.reject(new Error('fork test sources are live')),
    createFromData: () => Promise.reject(new Error('unexpected createFromData')),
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
  const session = await createLiveSession(ctx, { id: sid(id), meta: { cwd: '/proj', ...meta } })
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
  it('resolves the fork Remote with only the new Session identity', async () => {
    const ctx = await composed()
    const source = await liveAgent(ctx, 'session-remote-result', 1)
    const result = await ctx.sidechat.fork({ sessionId: source.id })
    expect(Object.keys(result)).toEqual(['sessionId'])
    expect(JSON.parse(JSON.stringify(result))).toEqual({ sessionId: result.sessionId })
  })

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

  it('refuses a source whose deletion is in progress and removes a child published after the deletion froze its set', async () => {
    const ctx = await composed()
    const source = await liveAgent(ctx, 'session-source', 1)
    const registry = registryByCtx.get(ctx)!
    registry.deletingSessionIds.push(source.id)
    expect(await failure(ctx.sidechat.fork({ sessionId: source.id }))).toMatchObject({
      code: 'session/deleting', details: { sessionId: source.id },
    })
    expect(ctx.sessions.list().map(session => session.id)).toEqual([source.id])
    expect(deleteSessionByCtx.get(ctx)).not.toHaveBeenCalled()

    registry.deletingSessionIds.length = 0
    registry.checks = 0
    registry.onCheck = (checks) => { if (checks === 2) registry.deletingSessionIds.push(source.id) }
    expect(await failure(ctx.sidechat.fork({ sessionId: source.id }))).toMatchObject({
      code: 'session/deleting', details: { sessionId: source.id },
    })
    const deleted = deleteSessionByCtx.get(ctx)!
    expect(deleted).toHaveBeenCalledOnce()
    const childId = deleted.mock.calls[0]![0] as SessionId
    expect(childId).not.toBe(source.id)
    expect(ctx.sessions.get(childId)).toBeDefined()
  })

  it('reports the deletion refusal when removing the late child fails, logging the failure', async () => {
    const ctx = await composed()
    const source = await liveAgent(ctx, 'session-source', 1)
    const registry = registryByCtx.get(ctx)!
    registry.onCheck = (checks) => { if (checks === 2) registry.deletingSessionIds.push(source.id) }
    deleteSessionByCtx.get(ctx)!.mockRejectedValueOnce(new Error('cleanup refused'))
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    expect(await failure(ctx.sidechat.fork({ sessionId: source.id }))).toMatchObject({
      code: 'session/deleting', details: { sessionId: source.id },
    })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('cleanup refused'))
  })

  it('attaches the child to the source\'s Workspace and reports a published child whose attachment failed', async () => {
    const attached: SessionId[] = []
    const workspace = {
      id: wid('ws-1'), sessionIds: [sid('session-in-workspace')],
      attachSession: (id: SessionId) => {
        attached.push(id)
        if (id === attached[0]) return Promise.resolve()
        // A child whose unattached Agent also fails to dispose still reports the attachment failure.
        refusingSet?.add(id)
        return Promise.reject(new Error('full'))
      },
    } satisfies ForkWorkspace
    const ctx = await composed([workspace])
    const refusingSet = refusing.get(ctx)
    const source = await liveAgent(ctx, 'session-in-workspace', 1)
    const { sessionId } = await ctx.sidechat.fork({ sessionId: source.id })
    expect(attached).toEqual([sessionId])
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const refused = await failure(ctx.sidechat.fork({ sessionId: source.id }))
    expect(refused).toMatchObject({ code: 'session/workspace-attach-failed', details: { sessionId: attached[1], workspaceId: 'ws-1' } })
    expect(ctx.sessions.get(attached[1]!)).toBeDefined()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`releasing unattached side conversation "${attached[1]}" failed`))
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
    const create = vi.spyOn(ctx.agents, 'create').mockImplementation(async (options) => {
      const childSession = await createLiveSession(ctx, { id: options.sessionId, seed: [...options.seed!] })
      ctx.on('session/event', (session, event) => {
        if (session === childSession) order.push(`${event.type} ${JSON.stringify(event.data)}`)
      })
      const stub: Partial<Agent> = {
        inbox: { nextStep: [], clear: () => { order.push('clear') } } as never,
        inject: () => {},
        session: childSession,
      }
      const agent = stub as Agent
      await options.setup?.(ctx, agent)
      return { agent, dispose: () => Promise.resolve() }
    })
    await ctx.sidechat.fork({ sessionId: source.id })
    expect(create.mock.calls[0]?.[0].meta).toMatchObject({ agentPreset: 'reviewer' })
    expect(order).toEqual([
      'clear',
      'session/title {"title":"Side conversation","messageSeqs":[],"source":{"kind":"user"}}',
      'mount reviewer',
      'todo/write {"todos":[]}',
      'plan/mode {"active":false}',
    ])
    // An observation without projections resolves the configured default preset.
    const observe = ctx.sessionQuery.observeSession.bind(ctx.sessionQuery)
    vi.spyOn(ctx.sessionQuery, 'observeSession').mockImplementationOnce(async (id) => {
      const { projections: _projections, ...observation } = await observe(id)
      return observation
    })
    await ctx.sidechat.fork({ sessionId: source.id })
    expect(create.mock.calls[1]?.[0].meta).toMatchObject({ agentPreset: 'default-preset' })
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

  it('reports a creation the Agent factory refused', async () => {
    const ctx = await composed()
    const source = await liveAgent(ctx, 'session-refused', 1)
    vi.spyOn(ctx.agents, 'create').mockRejectedValueOnce(new Error('factory closed'))
    const refused = await failure(ctx.sidechat.fork({ sessionId: source.id }))
    expect(refused?.code).toBe('gateway/internal')
    expect(refused?.message).toContain('factory closed')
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
    const create = vi.spyOn(ctx.agents, 'create')

    const { sessionId } = await ctx.sidechat.fork({ sessionId: sourceId })

    expect(create.mock.calls[0]?.[0]).toMatchObject({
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
    ctx.provide('workspaceRegistry', { deletingSessionIds: [], list: () => [], archivedSessionIds: [] } as never)
    ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'mock', model: 'mock' }) } as never)
    ctx.provide('sessionController', { resolveAgent: () => Promise.resolve({ error: new Error('not resumable') }) } as never)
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
    const sideEvents = child.session.snapshotEvents()
    const sideCut = sideEvents.at(-1)!.seq
    const branched = await ctx.agents.create({
      sessionId: sid('branched-from-side'),
      agentOptions: { provider: 'mock', model: 'mock' },
      seed: buildForkSeed(sideEvents, sideCut),
      inheritedEventCount: SessionLogOffset(sideCut + 1),
      meta: { cwd: '/proj', isSeeded: true },
    })
    expect(branched.agent.session.header.origin).toBeUndefined()
    expect(branched.agent.inbox.nextStep.map(item => item.source)).toMatchObject([{ kind: 'test' }])
    branched.agent.followup(message('D'))
    await branched.agent.whenIdle()
    const branchedUserTexts = branched.agent.session.deriveMessages().flatMap(item => item.role === 'user'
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
    let capturedOptions: CreateAgentOptions['agentOptions'] | undefined
    const realCreate = ctx.agents.create.bind(ctx.agents)
    vi.spyOn(ctx.agents, 'create').mockImplementationOnce((options) => {
      capturedOptions = options.agentOptions
      return realCreate(options)
    })

    const [first, second] = await Promise.all([
      ctx.sidechat.fork({ sessionId: source.id, titlePrefix: ' 侧边对话 ' }),
      ctx.sidechat.fork({ sessionId: source.id, titlePrefix: '侧边对话' }),
    ])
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

  it('releases a held side conversation Agent when its Session is deleted, and only once', async () => {
    const ctx = await composed()
    const source = await liveAgent(ctx, 'release-source', 1)
    const { sessionId } = await ctx.sidechat.fork({ sessionId: source.id })
    expect(released.get(ctx)).toEqual([])

    // A deletion that does not name the side conversation leaves its Agent held.
    await ctx.parallel('workspace/session-release', { sessionIds: [source.id] })
    expect(drained.get(ctx)).toEqual([])
    expect(released.get(ctx)).toEqual([])

    await ctx.parallel('workspace/session-release', { sessionIds: [sessionId] })
    expect(drained.get(ctx)).toEqual([sessionId])
    expect(released.get(ctx)).toEqual([sessionId])

    // A second release of the same Session finds no handle to dispose.
    await ctx.parallel('workspace/session-release', { sessionIds: [sessionId] })
    expect(drained.get(ctx)).toEqual([sessionId])
    expect(released.get(ctx)).toEqual([sessionId])
  })

  it('forgets an Agent disposed elsewhere, and reports a release whose disposal failed', async () => {
    const ctx = await composed()
    const source = await liveAgent(ctx, 'disposed-source', 1)
    const first = await ctx.sidechat.fork({ sessionId: source.id })
    // A disposal for an Agent this plugin does not hold leaves its set alone.
    ctx.emit('agent/disposed', { agent: ctx.agents.get(source.id)! })
    ctx.emit('agent/disposed', { agent: ctx.agents.get(first.sessionId)! })
    await ctx.parallel('workspace/session-release', { sessionIds: [first.sessionId] })
    expect(drained.get(ctx)).toEqual([])
    expect(released.get(ctx)).toEqual([])

    const second = await ctx.sidechat.fork({ sessionId: source.id })
    refusing.get(ctx)?.add(second.sessionId)
    const failed = await ctx.parallel('workspace/session-release', { sessionIds: [second.sessionId] })
      .then(() => undefined, (error: unknown) => error)
    expect(failed).toBeInstanceOf(AggregateError)
    expect(released.get(ctx)).toEqual([second.sessionId])

    // A refused descendant drain is reported without skipping the disposal.
    const third = await ctx.sidechat.fork({ sessionId: source.id })
    refuseDrain.set(ctx, true)
    const undrained = await ctx.parallel('workspace/session-release', { sessionIds: [third.sessionId] })
      .then(() => undefined, (error: unknown) => error)
    expect(undrained).toBeInstanceOf(AggregateError)
    const reasons: string[] = (undrained as AggregateError).errors
      .flatMap((error: unknown): unknown[] => error instanceof AggregateError ? Array.from<unknown>(error.errors) : [error])
      .map((error: unknown) => String(error))
    expect(reasons).toEqual(['Error: drain refused'])
    expect(released.get(ctx)).toEqual([second.sessionId, third.sessionId])
  })

  it('releases held side conversation Agents on unload and logs a disposal it could not finish', async () => {
    const ctx = await composed()
    const source = await liveAgent(ctx, 'unload-source', 1)
    const { sessionId } = await ctx.sidechat.fork({ sessionId: source.id })
    refusing.get(ctx)?.add(sessionId)
    const warn = vi.spyOn(ctx.logger, 'warn')
    await ctx.fiber.dispose()
    expect(released.get(ctx)).toEqual([sessionId])
    expect(warn.mock.calls.flat().join(' ')).toContain('sidechat: releasing side conversation Agents on unload failed')
  })
})
