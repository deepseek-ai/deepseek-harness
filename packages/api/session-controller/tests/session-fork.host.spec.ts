/** Session Controller fork boundaries, lineage, and inherited model routing. */
import {
  prepareStoredSession,
  MemorySessionDataService,
  createLiveSession,
  createUnpublishedSession,
  mountAgentLoopTestDependencies,
  mountAgentLoopTestHarness,
  registerTestAgent,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'

import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent, AgentHandle, CreateAgentFromDataOptions, CreateAgentOptions } from '@deepseek-ai/dsh-agent'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { type ToolCallId, createMessage, createUserMessage, type ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { TOOL_OUTCOME_UNKNOWN, SESSION_FORMAT_VERSION, SessionLogOffset, SessionSeq, buildSessionHeader, checkSessionLog } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import { appendInheritedSeedMarker } from '@deepseek-ai/dsh-session-data'
import type { SessionData, SessionDataCreateOptions } from '@deepseek-ai/dsh-session-data'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { PersistedSessionData } from '@deepseek-ai/dsh-session-data-persisted/src/data.ts'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionPersistenceRevision, SessionPersistenceSnapshot } from '@deepseek-ai/dsh-session-persistence'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import type { Workspace } from '@deepseek-ai/dsh-workspace'
import {
  createServiceBackedSession, createSessionTestRemote, installSessionReadTestServices, testSessionPersistence,
} from './test-remote.ts'

const sid = (id: string): SessionId => id as SessionId
const message = (text: string) => createUserMessage({
  content: [{ type: 'text', text }], source: { kind: 'user' },
})

function request<P>(payload: P): P {
  return payload
}

/** Reads stored sources like the persisted service but keeps created children in memory: the persistence doubles here only serve reads. */
class InMemoryChildSessionData extends PersistedSessionDataService {
  protected override async createData(header: SessionHeader, options: SessionDataCreateOptions): Promise<SessionData> {
    const log = checkSessionLog(header.id, header, options.seed, options.inheritedEventCount, 'snapshot')
    if (options.parentSource !== undefined) appendInheritedSeedMarker(log)
    return new PersistedSessionData(log, this)
  }
}

/** Deletion state read by the fake registry. */
const registryByCtx = new WeakMap<Context, {
  readonly deletingSessionIds: SessionId[]
  onCheck: ((checks: number) => void) | undefined
  checks: number
}>()
/** Spy recording deleteSession calls made by the fork. */
const deleteSessionByCtx = new WeakMap<Context, ReturnType<typeof vi.fn>>()

async function composed(workspaces: readonly Workspace[] = []): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(InMemoryChildSessionData)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '' })
  await ctx.plugin(AgentRegistry)
  await installSessionReadTestServices(ctx)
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
    archivedSessionIds: [],
    isSessionBlocked: () => false,
  } as never)
  ctx.agents.setFactory({
    createAgent: async (ownerCtx: Context, options: CreateAgentOptions): Promise<AgentHandle> => {
      const session = await createLiveSession(ctx, {
        id: options.sessionId,
        ...options.seed === undefined ? {} : { seed: [...options.seed] },
        ...options.meta === undefined ? {} : { meta: options.meta },
        ...options.inheritedEventCount === undefined
          ? {}
          : { inheritedEventCount: options.inheritedEventCount },
      })
      const agent = {} as Agent
      const agentCtx = ownerCtx
      Object.assign(agent, { id: session.id, session, status: 'idle', ctx: agentCtx })
      await options.setup?.(agentCtx, agent)
      await registerTestAgent(ctx, agent)
      return { agent, dispose: () => Promise.resolve() }
    },
    resume: () => Promise.reject(new Error('fork test sources are live')),
    createFromData: async (ownerCtx: Context, data: SessionData, options: CreateAgentFromDataOptions): Promise<AgentHandle> => {
      const session = prepareStoredSession(ctx, data, { mode: options.mode })
      ctx.effect(function* () {
        yield ctx.sessions.enter(session)
        ctx.sessions.announce(session)
      }, 'fork-test.createFromData()')
      const agent = {} as Agent
      Object.assign(agent, { id: session.id, session, status: 'idle', ctx: ownerCtx })
      await options.setup?.(ownerCtx, agent)
      await registerTestAgent(ctx, agent)
      return { agent, dispose: () => data.close() }
    },
  })
  return ctx
}

/** Tail turn appended after the completed ones: left open, or closed as aborted (a stopped turn). */
type Tail = 'none' | 'open' | 'aborted'

async function liveAgent(
  ctx: Context,
  id: string,
  turns: number,
  tail: Tail = 'none',
  lineage: { parentSession?: SessionId; origin?: 'subagent' | 'side' } = {},
): Promise<Session> {
  const session = await createServiceBackedSession(ctx, sid(id), { cwd: '/proj', ...lineage })
  for (let turn = 1; turn <= turns; turn++) {
    session.append('turn/start', { turn })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `prompt ${String(turn)}` }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  if (tail !== 'none') {
    session.append('turn/start', { turn: turns + 1 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'open prompt' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    if (tail === 'aborted') session.append('turn/end', {
      turn: turns + 1,
      reason: { kind: 'aborted', reason: { kind: 'user' } },
    })
  }
  await registerTestAgent(ctx, { id: session.id, session, status: 'idle', ctx } as Agent)
  return session
}

const remote = async (ctx: Context) => await createSessionTestRemote(ctx, {
  defaultModelSelection: () => ({ provider: 'default-provider', model: 'default-model' }),
  cwd: '/tmp',
})

describe('sessions.fork', () => {
  it.each([
    { allowMigration: undefined, status: 'current' },
    { allowMigration: false, status: 'current' },
    { allowMigration: false, status: undefined },
    { allowMigration: undefined, status: 'migration-required' },
    { allowMigration: true, status: 'migration-required' },
  ] as const)('forks cold history with allowMigration=$allowMigration and format=$status', async ({ allowMigration, status }) => {
    const ctx = await composed()
    try {
      const data = await ctx.sessionData.create(buildSessionHeader(sid('current-cold'), { cwd: '/proj' }))
      let source: Session
      try {
        source = prepareStoredSession(ctx, data, { mode: 'create' })
        await data.flush()
      } catch (error: unknown) {
        await data.close().catch((_closeError: unknown) => {
          // The preparation or flush failure stays primary when releasing the unreleased data also fails.
        })
        throw error
      }
      const detach = ctx.effect(() => ctx.sessions.enter(source))
      ctx.sessions.announce(source)
      source.append('turn/start', { turn: 1 })
      source.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      await detach()
      const snapshot: SessionPersistenceSnapshot = {
        header: source.header,
        revision: brandString<SessionPersistenceRevision>('test:cold-source'),
        ...status === undefined ? {} : { formatStatus: status },
      }
      ctx.provide('sessionPersistence', testSessionPersistence(ctx, {
        list: () => Promise.resolve([source.header]),
        stat: () => Promise.resolve(snapshot),
        inspect: () => Promise.resolve({ meta: source.header, events: source.snapshotEvents() }),
      }) as never)
      const open = vi.spyOn(ctx.sessionPersistence, 'open')

      const response = await (await remote(ctx)).fork({
        sessionId: source.id,
        ...allowMigration === undefined ? {} : { allowMigration },
      })

      if (!response.ok) throw response.error
      expect(open).toHaveBeenCalledWith(source.id, 'read', {})
      expect(ctx.sessions.get(source.id)).toBeUndefined()
      expect(ctx.sessions.get(response.value.sessionId)?.inheritedEventCount).toBe(2)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('refuses a source whose deletion is in progress and removes a child published after the deletion froze its set', async () => {
    const ctx = await composed()
    try {
      const source = await liveAgent(ctx, 'delete-source', 1)
      const registry = registryByCtx.get(ctx)!
      const sessionsBefore = ctx.sessions.list().map(session => session.id)
      registry.deletingSessionIds.push(source.id)
      const refused = await (await remote(ctx)).fork(request({ sessionId: source.id }))
      expect(refused.ok ? undefined : refused.error).toMatchObject({
        code: 'session/deleting', details: { sessionId: source.id },
      })
      expect(ctx.sessions.list().map(session => session.id)).toEqual(sessionsBefore)
      expect(deleteSessionByCtx.get(ctx)).not.toHaveBeenCalled()

      registry.deletingSessionIds.length = 0
      registry.checks = 0
      registry.onCheck = (checks) => { if (checks === 2) registry.deletingSessionIds.push(source.id) }
      const raced = await (await remote(ctx)).fork(request({ sessionId: source.id }))
      expect(raced.ok ? undefined : raced.error).toMatchObject({
        code: 'session/deleting', details: { sessionId: source.id },
      })
      const deleted = deleteSessionByCtx.get(ctx)!
      expect(deleted).toHaveBeenCalledOnce()
      const childId = deleted.mock.calls[0]![0] as SessionId
      expect(childId).not.toBe(source.id)
      expect(ctx.sessions.get(childId)).toBeDefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('reports the deletion refusal when removing the late child fails, logging the failure', async () => {
    const ctx = await composed()
    try {
      const source = await liveAgent(ctx, 'delete-source', 1)
      const registry = registryByCtx.get(ctx)!
      registry.onCheck = (checks) => { if (checks === 2) registry.deletingSessionIds.push(source.id) }
      deleteSessionByCtx.get(ctx)!.mockRejectedValueOnce(new Error('cleanup refused'))
      const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
      const raced = await (await remote(ctx)).fork(request({ sessionId: source.id }))
      expect(raced.ok ? undefined : raced.error).toMatchObject({
        code: 'session/deleting', details: { sessionId: source.id },
      })
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('cleanup refused'))
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('reports required migration before creating a fork when the caller disallows it', async () => {
    const ctx = await composed()
    try {
      const sourceId = sid('requires-migration')
      const memoryCtx = new Context()
      onTestFinished(() => memoryCtx.fiber.dispose())
      await memoryCtx.plugin(MemorySessionDataService)
      const source = await createUnpublishedSession(memoryCtx, { id: sourceId, meta: { cwd: '/proj' } })
      const snapshot: SessionPersistenceSnapshot = {
        header: source.header,
        revision: brandString<SessionPersistenceRevision>('test:requires-migration'),
        formatStatus: 'migration-required',
      }
      const stat = vi.fn(async () => snapshot)
      ctx.provide('sessionPersistence', testSessionPersistence(ctx, { stat }) as never)
      const open = vi.spyOn(ctx.sessionPersistence, 'open')
      const observe = vi.spyOn(ctx.sessionQuery, 'observeSession')
      const create = vi.spyOn(ctx.agents, 'createFromData')

      await expect((await remote(ctx)).fork({ sessionId: sourceId, allowMigration: false })).resolves.toMatchObject({
        ok: false, error: { code: 'session/migration-required', details: { sessionId: sourceId } },
      })
      expect(stat).toHaveBeenCalledExactlyOnceWith(sourceId)
      expect(open).not.toHaveBeenCalled()
      expect(observe).not.toHaveBeenCalled()
      expect(create).not.toHaveBeenCalled()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('shares the whole selected prefix of a live observation, which carries no persisted count', async () => {
    const ctx = await composed()
    try {
      const source = await createServiceBackedSession(ctx, sid('unreported-source'), { cwd: '/proj' })
      source.append('turn/start', { turn: 1 })
      source.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      const observe = ctx.sessionQuery.observeSession.bind(ctx.sessionQuery)
      vi.spyOn(ctx.sessionQuery, 'observeSession').mockImplementation(async (...args) => {
        const observation = await observe(...args)
        expect(observation.persistedEventCount).toBeUndefined()
        return observation
      })
      const create = vi.spyOn(ctx.sessionData, 'create')

      const result = await (await remote(ctx)).fork({ sessionId: source.id, allowMigration: false })

      if (!result.ok) throw result.error
      expect(create.mock.calls[0]?.[1]).toMatchObject({ parentSource: { sessionId: source.id, endSeq: 2 } })
      expect(ctx.sessions.get(result.value.sessionId)?.inheritedEventCount).toBe(2)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('forks a resident Session without consulting disk metadata or requiring a live Agent', async () => {
    const ctx = await composed()
    try {
      const source = await createServiceBackedSession(ctx, sid('persisted-source'), { cwd: '/proj' })
      source.append('turn/start', { turn: 1 })
      source.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      const stat = vi.fn(() => Promise.reject(new Error('unexpected metadata read')))
      ctx.provide('sessionPersistence', testSessionPersistence(ctx, { stat }) as never)

      const result = await (await remote(ctx)).fork({ sessionId: source.id, allowMigration: false })

      if (!result.ok) throw result.error
      expect(stat).not.toHaveBeenCalled()
      expect(ctx.agents.get(source.id)).toBeUndefined()
      expect(ctx.sessions.get(result.value.sessionId)?.inheritedEventCount).toBe(2)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('forks a source attached while its historical format stat is pending', async () => {
    const ctx = await composed()
    try {
      const sourceId = sid('attached-during-stat')
      const memoryCtx = new Context()
      onTestFinished(() => memoryCtx.fiber.dispose())
      await memoryCtx.plugin(MemorySessionDataService)
      const source = await createUnpublishedSession(memoryCtx, { id: sourceId, meta: { cwd: '/proj' } })
      const snapshot: SessionPersistenceSnapshot = {
        header: source.header,
        revision: brandString<SessionPersistenceRevision>('test:attaching-source'),
        formatStatus: 'migration-required',
      }
      const entered = Promise.withResolvers<undefined>()
      const finish = Promise.withResolvers<SessionPersistenceSnapshot | undefined>()
      const stat = vi.fn(() => {
        entered.resolve(undefined)
        return finish.promise
      })
      ctx.provide('sessionPersistence', testSessionPersistence(ctx, { stat }) as never)
      const operation = (await remote(ctx)).fork({ sessionId: sourceId, allowMigration: false })
      try {
        await entered.promise
        const live = await createServiceBackedSession(ctx, sourceId, source.header)
        live.append('turn/start', { turn: 1 })
        live.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
        finish.resolve(snapshot)

        const result = await operation
        if (!result.ok) throw result.error
        expect(stat).toHaveBeenCalledExactlyOnceWith(sourceId)
        expect(ctx.sessions.get(result.value.sessionId)?.inheritedEventCount).toBe(2)
      } finally {
        finish.resolve(undefined)
        await Promise.allSettled([operation])
      }
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('reports a stat failure without treating it as required migration or opening the source', async () => {
    const ctx = await composed()
    try {
      const sourceId = sid('failed-source-stat')
      const stat = vi.fn(() => Promise.reject(new Error('source metadata unavailable')))
      ctx.provide('sessionPersistence', testSessionPersistence(ctx, { stat }) as never)
      const observe = vi.spyOn(ctx.sessionQuery, 'observeSession')
      const create = vi.spyOn(ctx.agents, 'createFromData')

      await expect((await remote(ctx)).fork({ sessionId: sourceId, allowMigration: false })).resolves.toMatchObject({
        ok: false, error: { code: 'gateway/internal', message: 'source metadata unavailable' },
      })

      expect(stat).toHaveBeenCalledExactlyOnceWith(sourceId)
      expect(observe).not.toHaveBeenCalled()
      expect(create).not.toHaveBeenCalled()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('keeps the completed manual compaction checkpoint when atSeq is omitted', async () => {
    const ctx = new Context()
    try {
      await mountAgentLoopTestDependencies(ctx)
      const harness = await mountAgentLoopTestHarness(ctx)
      await ctx.plugin(TokenMeter)
      await installSessionReadTestServices(ctx)
      const compact = new BasicCompactionEngine(ctx, { auto: false })
      const adapter = new MockAdapter([
        textResponse('reply'), textResponse('checkpoint'), textResponse('continued'),
      ])
      ctx.llm.registerAdapter(['mock'], adapter)
      ctx.provide('workspaceRegistry', { deletingSessionIds: [], list: () => [], archivedSessionIds: [], isSessionBlocked: () => false } as never)
      const source = await harness.create(sid('manual-compaction-source'), { provider: 'mock', model: 'mock' })
      const originalPrompt = 'older conversation history '.repeat(60)
      source.followup(message(originalPrompt))
      await source.whenIdle()
      expect(await compact.compactNow(source, new AbortController().signal)).not.toBeNull()
      const compacted = source.session.snapshotEvents()
      expect(compacted.at(-1)).toMatchObject({ type: 'compaction/end', data: { turn: null } })
      source.inbox.append('next-turn', message('queued after compaction'))

      const response = await (await createSessionTestRemote(ctx, {
        defaultModelSelection: () => ({ provider: 'mock', model: 'mock' }), cwd: '/tmp',
      })).fork({ sessionId: source.id })

      if (!response.ok) throw response.error
      const child = ctx.agents.get(response.value.sessionId)!
      expect(child.session.inheritedEventCount).toBe(compacted.length)
      expect(child.session.snapshotEvents().slice(0, child.session.inheritedEventCount)).toEqual(compacted)
      expect(child.session.deriveMessages()).toEqual(source.session.deriveMessages())
      child.followup(message('continue from checkpoint'))
      await child.whenIdle()
      const requestText = JSON.stringify(adapter.requests.at(-1)?.messages)
      expect(requestText).toContain('checkpoint')
      expect(requestText).toContain('continue from checkpoint')
      expect(requestText).not.toContain(originalPrompt)
      expect(requestText).not.toContain('queued after compaction')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it.each(['turn-end', 'omitted'] as const)(
    'excludes the next user input when forking at %s', async (anchor) => {
      const ctx = new Context()
      try {
        await mountAgentLoopTestDependencies(ctx)
        const harness = await mountAgentLoopTestHarness(ctx)
        const adapter = new MockAdapter(Array.from({ length: 4 }, () => textResponse('reply')))
        ctx.llm.registerAdapter(['mock'], adapter)
        ctx.provide('workspaceRegistry', { deletingSessionIds: [], list: () => [], archivedSessionIds: [], isSessionBlocked: () => false } as never)
        const source = await harness.create(sid('source'), { provider: 'mock', model: 'mock' })
        source.followup(message('A'))
        await source.whenIdle()
        const boundary = source.session.snapshotEvents().at(-1)!.seq
        if (anchor === 'turn-end') {
          source.followup(message('B'))
          await source.whenIdle()
        } else {
          source.inbox.append('next-turn', message('B'))
        }
        const original = source.session.snapshotEvents()
        const atSeq = anchor === 'omitted' ? undefined : boundary
        const response = await (await createSessionTestRemote(ctx, {
          defaultModelSelection: () => ({ provider: 'mock', model: 'mock' }), cwd: '/tmp',
        })).fork({ sessionId: source.id, ...(atSeq === undefined ? {} : { atSeq }) })
        if (!response.ok) throw response.error
        const child = ctx.agents.get(response.value.sessionId)!
        const requestCount = adapter.requests.length
        child.followup(message('C'))
        await child.whenIdle()
        const userTexts = child.session.deriveMessages().flatMap(item => item.role === 'user'
          ? item.content.flatMap(part => part.type === 'text' ? [part.text] : []) : [])
        expect(userTexts).toEqual(['A', 'C'])
        expect(adapter.requests.slice(requestCount)).toHaveLength(1)
        expect(child.session.inheritedEventCount).toBe(boundary + 1)
        expect(source.session.snapshotEvents()).toEqual(original)
      } finally {
        await ctx.fiber.dispose()
      }
    },
  )

  it('cuts exactly at a completed turn and retains cwd without source lineage', async () => {
    const ctx = await composed()
    const source = await liveAgent(ctx, 'session-source', 2)
    const response = await (await remote(ctx)).fork(request({ sessionId: source.id, atSeq: 2 }))
    expect(response.ok ? null : response.error).toBeNull()
    if (!response.ok) return
    const child = ctx.sessions.get(response.value.sessionId)
    expect(child?.snapshotEvents().map(event => event.type)).toEqual([
      'turn/start', 'user/message', 'turn/end', 'session/end-seed',
    ])
    expect(child?.header.parentSession).toBeUndefined()
    expect(child?.header.cwd).toBe('/proj')
    expect(child?.header.origin).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('records a requested side origin and its source on the child header', async () => {
    const ctx = await composed()
    const source = await liveAgent(ctx, 'session-source', 2)
    const response = await (await remote(ctx)).fork(request({ sessionId: source.id, atSeq: 2, origin: 'side' }))
    expect(response.ok ? null : response.error).toBeNull()
    if (!response.ok) return
    expect(ctx.sessions.get(response.value.sessionId)?.header).toMatchObject({ origin: 'side', parentSession: source.id, isSeeded: true })
    await ctx.fiber.dispose()
  })

  /** A Workspace stub that records attachments; `accounted` lists the Sessions it already owns. */
  function attachingWorkspace(accounted: SessionId[]) {
    const attachSession = vi.fn<(sessionId: SessionId) => Promise<void>>().mockResolvedValue(undefined)
    const workspace = {
      sessionIds: accounted,
      attachSession,
    } as unknown as Workspace
    return { attachSession, workspace }
  }

  it('attaches a subagent fork to its nearest workspace-owning ancestor', async () => {
    const accounted: SessionId[] = []
    const { attachSession, workspace } = attachingWorkspace(accounted)
    const ctx = await composed([workspace])
    const owner = await liveAgent(ctx, 'session-owner', 1)
    accounted.push(owner.id)
    const child = await liveAgent(ctx, 'session-child', 1, 'none', {
      parentSession: owner.id,
      origin: 'subagent',
    })
    const grandchild = await liveAgent(ctx, 'session-grandchild', 1, 'none', {
      parentSession: child.id,
      origin: 'subagent',
    })
    vi.spyOn(ctx.sessionQuery, 'traceSession').mockResolvedValue({
      target: { header: grandchild.header, live: true, persisted: false },
      ancestors: [
        { header: child.header, live: true, persisted: false },
        { header: owner.header, live: true, persisted: false },
      ],
      descendants: [],
      complete: true,
      root: { header: owner.header, live: true, persisted: false },
    })

    const response = await (await remote(ctx)).fork(request({ sessionId: grandchild.id }))

    expect(response.ok ? undefined : response.error).toBeUndefined()
    if (!response.ok) return
    expect(attachSession).toHaveBeenCalledWith(response.value.sessionId)
    expect(ctx.sessions.get(response.value.sessionId)?.header).toMatchObject({
      cwd: '/proj',
    })
    expect(ctx.sessions.get(response.value.sessionId)?.header.origin).toBeUndefined()
    expect(ctx.sessions.get(response.value.sessionId)?.header.parentSession).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('attaches a fork of an unattached side conversation to its source workspace', async () => {
    const accounted: SessionId[] = []
    const { attachSession, workspace } = attachingWorkspace(accounted)
    const ctx = await composed([workspace])
    const owner = await liveAgent(ctx, 'session-owner', 1)
    accounted.push(owner.id)
    // A side conversation whose own Workspace attachment did not happen still forks into its source's Workspace.
    const side = await liveAgent(ctx, 'session-side', 1, 'none', { parentSession: owner.id, origin: 'side' })
    vi.spyOn(ctx.sessionQuery, 'traceSession').mockResolvedValue({
      target: { header: side.header, live: true, persisted: false },
      ancestors: [{ header: owner.header, live: true, persisted: false }],
      descendants: [],
      complete: true,
      root: { header: owner.header, live: true, persisted: false },
    })

    const response = await (await remote(ctx)).fork(request({ sessionId: side.id }))

    expect(response.ok ? undefined : response.error).toBeUndefined()
    if (!response.ok) return
    expect(attachSession).toHaveBeenCalledWith(response.value.sessionId)
    await ctx.fiber.dispose()
  })

  it('forks a persisted subagent without resuming its Agent', async () => {
    const ctx = await composed()
    const sourceId = sid('session-cold-subagent')
    const parentId = sid('session-cold-parent')
    const header: SessionHeader = {
      version: SESSION_FORMAT_VERSION,
      id: sourceId,
      createdAt: 1,
      cwd: '/proj',
      parentSession: parentId,
      isSeeded: false,
      origin: 'subagent',
    }
    const events = [
      {
        type: 'turn/start',
        seq: SessionSeq(0),
        time: 1,
        data: {
          turn: 1,
          trigger: { kind: 'message', source: { kind: 'user' } },
        } as SessionEvent<'turn/start'>['data'],
      },
      {
        type: 'user/message',
        seq: SessionSeq(1),
        time: 2,
        data: createUserMessage({ content: [{ type: 'text', text: 'work' }], source: { kind: 'user' } }),
        surfaceOp: 'append',
      },
      { type: 'turn/end', seq: SessionSeq(2), time: 3, data: { turn: 1, reason: { kind: 'completed' } } },
    ] satisfies SessionEvent[]
    ctx.provide('sessionPersistence', testSessionPersistence(ctx, {
      list: () => Promise.resolve([header]),
      inspect: () => Promise.resolve({
        meta: header,
        inheritedEventCount: SessionLogOffset(0),
        events,
      }),
    }) as never)
    const resume = vi.spyOn(ctx.agents, 'resume')

    const response = await (await remote(ctx)).fork(request({ sessionId: sourceId }))

    expect(response.ok ? undefined : response.error).toBeUndefined()
    if (!response.ok) return
    expect(resume).not.toHaveBeenCalled()
    expect(ctx.agents.get(sourceId)).toBeUndefined()
    expect(ctx.sessions.get(response.value.sessionId)?.header).toMatchObject({
      cwd: '/proj',
    })
    expect(ctx.sessions.get(response.value.sessionId)?.header.origin).toBeUndefined()
    expect(ctx.sessions.get(response.value.sessionId)?.header.parentSession).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('uses the latest completed prefix only when atSeq is omitted', async () => {
    const ctx = await composed()
    const source = await liveAgent(ctx, 'session-tail', 2, 'open')
    const proxy = await remote(ctx)
    const omitted = await proxy.fork(request({ sessionId: source.id }))
    expect(omitted.ok).toBe(true)
    if (omitted.ok) {
      expect(ctx.sessions.get(omitted.value.sessionId)?.snapshotEvents().map(event => event.type))
        .toEqual([
          'turn/start', 'user/message', 'turn/end',
          'turn/start', 'user/message', 'turn/end',
          'session/end-seed',
        ])
    }
    const pastEnd = await proxy.fork(request({ sessionId: source.id, atSeq: 999 }))
    expect(pastEnd).toMatchObject({
      ok: false,
      error: { code: 'session/fork-unavailable', details: { sessionId: source.id } },
    })
    if (!pastEnd.ok) expect(pastEnd.error.message).toMatch(/does not exist/)
    await ctx.fiber.dispose()
  })

  it('rejects an omitted boundary when no turn has completed', async () => {
    const ctx = await composed()
    const source = await liveAgent(ctx, 'session-never-completed', 0, 'open')
    const response = await (await remote(ctx)).fork(request({ sessionId: source.id }))
    expect(response).toMatchObject({
      ok: false,
      error: { code: 'session/fork-unavailable', details: { sessionId: source.id } },
    })
    if (!response.ok) expect(response.error.message).toMatch(/no completed turn/)
    await ctx.fiber.dispose()
  })

  it.each([false, true])('inherits standalone tail events with the next turn open: %s', async (openNextTurn) => {
    const ctx = await composed()
    try {
      const source = await liveAgent(ctx, 'session-standalone-tail', 1)
      source.append('session/title', { title: 'After the turn', messageSeqs: [], source: { kind: 'user' } })
      const inherited = source.snapshotEvents()
      if (openNextTurn) source.append('turn/start', { turn: 2 })

      const response = await (await remote(ctx)).fork({ sessionId: source.id })

      if (!response.ok) throw response.error
      const child = ctx.sessions.get(response.value.sessionId)!
      expect(child.inheritedEventCount).toBe(inherited.length)
      expect(child.snapshotEvents().slice(0, child.inheritedEventCount)).toEqual(inherited)
      expect(child.snapshotEvents().slice(child.inheritedEventCount).map(event => event.type))
        .toEqual(['session/end-seed'])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it.each(['subagent', 'side'] as const)('refuses a side conversation of a %s Session without creating a child', async (origin) => {
    const ctx = await composed()
    try {
      const source = await liveAgent(ctx, `session-${origin}-source`, 1, 'none', { parentSession: sid('session-parent'), origin })
      const before = ctx.sessions.list().length

      const response = await (await remote(ctx)).fork(request({ sessionId: source.id, origin: 'side' }))

      expect(response).toMatchObject({ ok: false, error: { code: 'gateway/bad-request' } })
      expect(ctx.sessions.list()).toHaveLength(before)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('validates the request before the migration preflight reads storage', async () => {
    const ctx = await composed()
    try {
      const stat = vi.fn(() => Promise.reject(new Error('unexpected metadata read')))
      ctx.provide('sessionPersistence', testSessionPersistence(ctx, { stat }) as never)
      // @ts-expect-error -- a forged wire request can name an origin outside the typed request.
      await expect((await remote(ctx)).fork(request({ sessionId: sid('cold'), allowMigration: false, origin: 'subagent' })))
        .resolves.toMatchObject({ ok: false, error: { code: 'gateway/bad-request' } })
      await expect((await remote(ctx)).fork(request({ sessionId: sid('cold'), allowMigration: false, atSeq: -1 })))
        .resolves.toMatchObject({ ok: false, error: { code: 'gateway/bad-request' } })
      expect(stat).not.toHaveBeenCalled()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('rejects invalid fork anchors before reading or creating a Session', async () => {
    const ctx = await composed()
    const proxy = await remote(ctx)

    for (const atSeq of [-1, 0.5]) {
      await expect(proxy.fork(request({ sessionId: sid('missing'), atSeq })))
        .resolves.toMatchObject({ ok: false, error: { code: 'gateway/bad-request' } })
    }
    // @ts-expect-error -- a forged wire request can name an origin outside the typed request.
    await expect(proxy.fork(request({ sessionId: sid('missing'), origin: 'subagent' })))
      .resolves.toMatchObject({ ok: false, error: { code: 'gateway/bad-request' } })
    expect(ctx.sessions.list()).toEqual([])
    await ctx.fiber.dispose()
  })

  it('cuts before an aborted turn/end and synthesizes a forked closer', async () => {
    const ctx = await composed()
    const source = await liveAgent(ctx, 'session-aborted', 1, 'aborted')
    const anchor = (source.snapshotEvents().at(-1)?.seq ?? 0) - 1
    const response = await (await remote(ctx)).fork(request({ sessionId: source.id, atSeq: anchor }))
    expect(response.ok ? undefined : response.error).toBeUndefined()
    if (!response.ok) return
    const child = ctx.sessions.get(response.value.sessionId)
    expect(child?.snapshotEvents().map(event => event.type)).toEqual([
      'turn/start', 'user/message', 'turn/end',
      'turn/start', 'user/message', 'session/end-seed', 'turn/end',
    ])
    const closer = child?.snapshotEvents().at(-1)
    expect(closer?.type === 'turn/end' && closer.data.reason).toEqual({ kind: 'forked' })
    await ctx.fiber.dispose()
  })

  it('cuts exactly inside a live open turn and preserves the source', async () => {
    const ctx = await composed()
    const source = await liveAgent(ctx, 'session-open', 1, 'open')
    const boundary = source.snapshotEvents().at(-1)?.seq ?? 0
    const response = await (await remote(ctx)).fork(request({ sessionId: source.id, atSeq: boundary }))
    expect(response.ok ? undefined : response.error).toBeUndefined()
    if (!response.ok) return
    const child = ctx.sessions.get(response.value.sessionId)
    expect(child?.snapshotEvents().map(event => event.type)).toEqual([
      'turn/start', 'user/message', 'turn/end',
      'turn/start', 'user/message', 'session/end-seed', 'turn/end',
    ])
    const closer = child?.snapshotEvents().at(-1)
    expect(closer?.type === 'turn/end' && closer.data.reason).toEqual({ kind: 'forked' })
    expect(child?.inheritedEventCount).toBe(boundary + 1)
    expect(source.snapshotEvents().at(-1)?.type).toBe('user/message')
    await ctx.fiber.dispose()
  })

  it('does not extend an explicit boundary through standalone tail events', async () => {
    const ctx = await composed()
    const source = await liveAgent(ctx, 'session-exact', 1)
    const boundary = source.snapshotEvents().at(-1)?.seq ?? 0
    source.append('session/title', { title: 'after boundary', messageSeqs: [], source: { kind: 'fallback' } })

    const response = await (await remote(ctx)).fork(request({ sessionId: source.id, atSeq: boundary }))

    expect(response.ok ? undefined : response.error).toBeUndefined()
    if (!response.ok) return
    expect(ctx.sessions.get(response.value.sessionId)?.snapshotEvents().map(event => event.type)).toEqual([
      'turn/start', 'user/message', 'turn/end', 'session/end-seed',
    ])
    await ctx.fiber.dispose()
  })

  it('repairs a cold open-step cut without resuming its Agent', async () => {
    const ctx = await composed()
    const sourceId = sid('session-cold-mid-turn')
    const callId = brandString<ToolCallId>('cold-dangling')
    const header: SessionHeader = { version: SESSION_FORMAT_VERSION, id: sourceId, createdAt: 1, cwd: '/proj', isSeeded: false }
    const events = [
      { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
      { type: 'step/start', seq: 1, time: 2, data: { turn: 1, step: 1 } },
      {
        type: 'user/message',
        seq: 2,
        time: 3,
        data: createUserMessage({ content: [{ type: 'text', text: 'work' }], source: { kind: 'user' } }),
        surfaceOp: 'append',
      },
      {
        type: 'assistant/message',
        seq: 3,
        time: 4,
        data: {
          stream: [],
          turn: 1,
          step: 1,
          message: createMessage({
            role: 'assistant',
            content: [{ type: 'tool-call', id: callId, name: 'read', arguments: '{}' }],
            source: { kind: 'model', provider: 'mock', model: 'mock' },
          }),
        },
        surfaceOp: 'append',
      },
      { type: 'tool/call', seq: 4, time: 5, data: { turn: 1, step: 1, callId, name: 'read', arguments: '{}' } },
      { type: 'step/end', seq: 5, time: 6, data: { turn: 1, step: 1 } },
      {
        type: 'turn/end',
        seq: 6,
        time: 7,
        data: { turn: 1, reason: { kind: 'error', error: { message: 'scheduler failed', code: 'UNKNOWN' } } },
      },
    ] as SessionEvent[]
    ctx.provide('sessionPersistence', testSessionPersistence(ctx, {
      list: () => Promise.resolve([header]),
      inspect: () => Promise.resolve({ meta: header, events }),
    }) as never)
    const resume = vi.spyOn(ctx.agents, 'resume')

    const response = await (await remote(ctx)).fork(request({ sessionId: sourceId, atSeq: 4 }))

    expect(response.ok ? undefined : response.error).toBeUndefined()
    if (!response.ok) return
    expect(resume).not.toHaveBeenCalled()
    const child = ctx.sessions.get(response.value.sessionId)
    expect(child?.snapshotEvents().map(event => event.type)).toEqual([
      'turn/start', 'step/start', 'user/message', 'assistant/message',
      'tool/call', 'session/end-seed', 'tool/result', 'step/end', 'turn/end',
    ])
    expect(child?.inheritedEventCount).toBe(5)
    expect(child?.snapshotEvents().at(-3)).toMatchObject({
      type: 'tool/result',
      data: {
        turn: 1,
        step: 1,
        message: { source: { callId } },
        error: { code: TOOL_OUTCOME_UNKNOWN },
      },
      sourceEventSeqs: [4],
    })
    const closer = child?.snapshotEvents().at(-1)
    expect(closer?.type === 'turn/end' && closer.data.reason).toEqual({ kind: 'forked' })
    expect(child?.deriveMessages().at(-1)).toMatchObject({ source: { kind: 'tool', callId } })
    await ctx.fiber.dispose()
  })

  it('inherits model selection through the completed turn and excludes later changes', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountAgentLoopTestDependencies(ctx)
    const harness = await mountAgentLoopTestHarness(ctx)
    ctx.provide('workspaceRegistry', { deletingSessionIds: [], list: () => [], archivedSessionIds: [], isSessionBlocked: () => false } as never)
    const { session: source } = await harness.create(sid('session-routed'))
    source.append('turn/start', { turn: 1 })
    source.append('request/header', {
      header: {
        config: {
          provider: 'inherited-provider',
          model: 'inherited-model',
          reasoningEffort: brandString<ReasoningEffortId>('high'),
        },
      },
      reason: 'initial',
    })
    const boundary = source.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const inherited = source.snapshotEvents()
    source.append('session/title', {
      title: 'Title after the selected turn', messageSeqs: [], source: { kind: 'user' },
    })
    source.append('turn/start', { turn: 2 })
    source.append('request/header', {
      header: { config: { provider: 'later-provider', model: 'later-model' } },
      reason: 'change',
    })
    source.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    const response = await (await remote(ctx)).fork(request({ sessionId: source.id, atSeq: boundary.seq }))
    expect(response.ok ? undefined : response.error).toBeUndefined()
    if (!response.ok) return
    const child = ctx.agents.get(response.value.sessionId)
    if (child === undefined) throw new Error('fork did not publish the child agent')
    expect(child.session.snapshotEvents().slice(0, child.session.inheritedEventCount)).toEqual(inherited)
    expect(child.model.current()).toEqual({
      provider: 'inherited-provider', model: 'inherited-model', reasoningEffort: 'high',
    })
  })
})
