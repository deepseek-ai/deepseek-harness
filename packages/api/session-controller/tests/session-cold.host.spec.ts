/**
 * Cold-session and degenerate-composition paths of the Session Controller:
 * metadata-only listing, Agent-free history reads, subagent ownership
 * isolation, and prompt failure mapping.
 */
import { AgentModel, modelSelectionProjectionDefinition } from '@deepseek-ai/dsh-agent'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'

import { SESSION_FORMAT_VERSION, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import { describe, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { Context } from '@deepseek-ai/cordis'
import SessionStore from '@deepseek-ai/dsh-session-store'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import { subagentIdentityProjectionDefinition } from '@deepseek-ai/dsh-subagent/src/projection.ts'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { createUserMessage, type MessageId } from '@deepseek-ai/dsh-llm'
import { snapshotSubagentDescriptor } from '@deepseek-ai/dsh-subagent'
import {
  createInboxStub, createLiveSession, mountAgentLoopTestDependencies, mountAgentLoopTestHarness,
  registerTestAgent,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import type { Agent, Inbox } from '@deepseek-ai/dsh-agent'
import type { Session, SessionEvent, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import AttachmentStore from '@deepseek-ai/dsh-attachment'
import type { SessionPromptRequest, SessionRequestId } from '../src/types.ts'
import {
  type SessionPersistenceRevision,
  type SessionPersistenceSnapshot,
  type SessionHandle, SessionAccess,
} from '@deepseek-ai/dsh-session-persistence'
import {
  createSessionTestRemote,
  mountTestPersistence,
  storeSession,
  testSessionPersistence,
} from './test-remote.ts'

const sid = (id: string): SessionId => id as SessionId

/**
 * An Agent a mocked resume publishes over a Session that subagent routing owns, under the identity
 * of a stored ordinary log: the race the controller re-checks after the resume settles.
 */
function subagentOwnedAgent(ctx: Context, meta: SessionHeader, parentSession: SessionId): Agent {
  const header: SessionHeader = { ...meta, parentSession, origin: 'subagent' }
  const session = { id: meta.id, header } as Partial<Session> as Session
  return { id: meta.id, session, status: 'idle', ctx } as Agent
}

function request<P>(payload: P): P {
  return payload
}

let nextRequestId = 1
function promptRequest(
  payload: Omit<SessionPromptRequest, 'requestId'>,
): SessionPromptRequest {
  return {
    ...payload,
    requestId: `cold-${String(nextRequestId++)}` as SessionRequestId,
  }
}

function inboxFor(): Inbox {
  return createInboxStub()
}

function header(id: string, createdAt: number, extra: Partial<SessionHeader> = {}): SessionHeader {
  return { version: SESSION_FORMAT_VERSION, id: sid(id), createdAt, isSeeded: false, cwd: '/proj', ...extra }
}

function providePersistence(ctx: Context, persistence: Record<string, unknown>): () => void {
  return ctx.provide('sessionPersistence', testSessionPersistence(ctx, persistence) as never)
}

function statSnapshot(
  meta: SessionHeader,
  metrics: Partial<Pick<SessionPersistenceSnapshot, 'eventCount' | 'sizeBytes'>> = {},
): SessionPersistenceSnapshot {
  return { header: meta, revision: brandString<SessionPersistenceRevision>(`test:${meta.id}:stat`), ...metrics }
}

/** A stored log with one human prompt at time 1200: proven non-blank. */
function conversationEvents(): SessionEvent[] {
  return [
    { type: 'turn/start', seq: SessionSeq(0), time: 800, data: { turn: 1 } },
    {
      type: 'user/message', seq: SessionSeq(1), time: 1200,
      data: createUserMessage({ content: [{ type: 'text', text: 'worked' }], source: { kind: 'user' } }),
      surfaceOp: 'append',
    },
  ] as SessionEvent[]
}

describe('sessions.list cold merge', () => {
  it('preserves listed format status and prefers live readiness without extra persistence reads', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SessionStore)
      await ctx.plugin(PersistedSessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(AgentRegistry)
      const historical = header('format-historical', 100)
      const current = header('format-current', 200)
      const unknown = header('format-unknown', 300)
      const shared = (await createLiveSession(ctx, { id: sid('format-shared'), meta: { createdAt: 400, cwd: '/proj' } })).header
      const liveOnly = await createLiveSession(ctx, { id: sid('format-live'), meta: { cwd: '/proj' } })
      const snapshots: SessionPersistenceSnapshot[] = [
        { ...statSnapshot(historical), formatStatus: 'migration-required' },
        { ...statSnapshot(current), formatStatus: 'current' },
        statSnapshot(unknown),
        { ...statSnapshot(shared), formatStatus: 'migration-required' },
      ]
      const list = vi.fn(async () => snapshots)
      const stat = vi.fn()
      const open = vi.fn()
      ctx.provide('sessionPersistence', { list, stat, open } as never)
      const remote = await createSessionTestRemote(ctx, {
        defaultModelSelection: () => ({ provider: 'p', model: 'm' }),
        cwd: '/tmp',
      })
      const observe = vi.spyOn(ctx.sessionQuery, 'observeSession')
      try {
        const response = await remote.list(request({}))
        if (!response.ok) throw new Error('list failed')
        const byId = new Map(response.value.items.map(item => [item.sessionId, item]))
        expect(byId.get(historical.id)).toMatchObject({ formatStatus: 'migration-required' })
        expect(byId.get(current.id)).toMatchObject({ formatStatus: 'current' })
        expect(byId.get(unknown.id)).toMatchObject({ sessionId: unknown.id })
        expect(byId.get(unknown.id)).not.toHaveProperty('formatStatus')
        expect(byId.get(shared.id)).toMatchObject({ formatStatus: 'current' })
        expect(byId.get(liveOnly.id)).toMatchObject({ formatStatus: 'current' })
        expect(list).toHaveBeenCalledTimes(1)
        expect(stat).not.toHaveBeenCalled()
        expect(open).not.toHaveBeenCalled()
        expect(observe).not.toHaveBeenCalled()
      } finally {
        observe.mockRestore()
      }
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('uses a predecessor title hint with zero cold stat or body reads', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    const metas = [header('legacy-title', 100), header('uncached', 200)]
    const stat = vi.fn(async (id: SessionId) => statSnapshot(
      metas.find(meta => meta.id === id)!,
      { sizeBytes: 1 },
    ))
    const inspect = vi.fn(async (id: SessionId) => ({
      meta: metas.find(meta => meta.id === id)!,
      events: conversationEvents(),
    }))
    providePersistence(ctx, {
      list: () => Promise.resolve(metas),
      stat,
      inspect,
    })
    const remote = await createSessionTestRemote(ctx, {
      defaultModelSelection: () => ({ provider: 'p', model: 'm' }),
      cwd: '/tmp',
    })
    // The current-format read misses; only the lower-format read (`acceptLowerFormatVersion: true`, title only) serves.
    vi.spyOn(ctx.sessionProjections, 'getProjectionsFromCache').mockImplementation((meta, keys, options) =>
      options?.acceptLowerFormatVersion === true && meta.id === sid('legacy-title') && Array.isArray(keys) && keys.length === 1 && keys[0] === 'title'
        ? { asOfSeq: SessionSeq(2), values: { title: 'Cached predecessor title' }, meta: {} }
        : undefined)
    const observe = vi.spyOn(ctx.sessionQuery, 'observeSession')

    const response = await remote.list(request({}))

    if (!response.ok) throw new Error('list failed')
    expect(response.value.items).toEqual([
      expect.objectContaining({
        sessionId: sid('uncached'),
        blank: false,
        updatedAt: 200,
      }),
      expect.objectContaining({
        sessionId: sid('legacy-title'),
        blank: false,
        updatedAt: 100,
        projections: { kind: 'cached', asOfSeq: 2, values: { title: 'Cached predecessor title' } },
      }),
    ])
    expect(stat).not.toHaveBeenCalled()
    expect(inspect).not.toHaveBeenCalled()
    expect(observe).not.toHaveBeenCalled()
  })

  it('serves cold rows from current cached projections without body access', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    const metas: SessionHeader[] = [
      header('cached-blank', 100),
      header('cached-conversation', 200),
      header('uncached', 300, { parentSession: sid('session-parent'), origin: 'subagent' }),
      header('seeded-cold', 450, { isSeeded: true }),
      { version: SESSION_FORMAT_VERSION, id: sid('missing-cwd'), createdAt: 800, isSeeded: false },
    ]
    const inspect = vi.fn()
    providePersistence(ctx, {
      list: () => Promise.resolve(metas),
      inspect,
    })
    const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })
    const cacheCalls: string[] = []
    vi.spyOn(ctx.sessionProjections, 'getProjectionsFromCache').mockImplementation((meta, _keys, options) => {
      // The predecessor read serves nothing here; only the current-format read is counted.
      if (options?.acceptLowerFormatVersion === true) return undefined
      cacheCalls.push(String(meta.id))
      if (meta.id === sid('cached-blank')) {
        return { asOfSeq: SessionSeq(0), values: { sessionListMetadata: { blank: true, lastPromptAt: null } }, meta: {} }
      }
      if (meta.id === sid('cached-conversation')) {
        return { asOfSeq: SessionSeq(1), values: { sessionListMetadata: { blank: false, lastPromptAt: 1000 } }, meta: {} }
      }
      if (meta.id === sid('seeded-cold')) {
        return {
          asOfSeq: SessionSeq(5),
          values: { title: 'Forked title', sessionListMetadata: { blank: false, lastPromptAt: 1200 } },
          meta: {},
        }
      }
      return undefined
    })

    const response = await remote.list(request({}))
    expect(response.ok).toBe(true)
    if (!response.ok) throw new Error('unreachable')
    const byId = Object.fromEntries(response.value.items.map(item => [item.sessionId, item]))
    expect(byId['cached-blank']).toMatchObject({ blank: true, updatedAt: 100, running: false })
    expect(byId['cached-conversation']).toMatchObject({ blank: false, updatedAt: 1000 })
    // A cache miss leaves blankness unknown; the row stays visible without a body read.
    expect(byId['uncached']).toMatchObject({
      blank: false,
      updatedAt: 300,
      parentSessionId: 'session-parent',
      origin: 'subagent',
    })
    expect(byId['missing-cwd']).toBeUndefined()
    // A cold seeded header reads the cache by header alone, like any other
    // cold row: the cache binds the lifecycle, and a listing never seeds a fold.
    expect(byId['seeded-cold']).toMatchObject({
      blank: false,
      updatedAt: 1200,
      projections: {
        kind: 'cached',
        asOfSeq: 5,
        values: { title: 'Forked title', sessionListMetadata: { blank: false, lastPromptAt: 1200 } },
      },
    })
    expect(cacheCalls).toContain('seeded-cold')
    expect(inspect).not.toHaveBeenCalled()
  })

})

describe('attached updatedAt tracks human prompts', () => {
  it('ignores pickup and non-prompt work after the latest human message', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })
    await new Promise(resolve => setTimeout(resolve, 0))

    // Old work, resumed just now: the log tail would report the pickup.
    const worked = 1_000_000
    const resumed = await createLiveSession(ctx, {
      id: sid('resumed-untouched'),
      seed: [
        { type: 'turn/start', seq: SessionSeq(0), time: worked, data: { turn: 1 } },
        {
          type: 'user/message', seq: SessionSeq(1), time: worked,
          data: createUserMessage({ content: [{ type: 'text', text: 'worked' }], source: { kind: 'user' } }),
          surfaceOp: 'append',
        },
        { type: 'turn/end', seq: SessionSeq(2), time: worked + 1, data: { turn: 1, reason: { kind: 'completed' } } },
      ],
      meta: { cwd: '/proj', createdAt: 500 },
    })
    await registerTestAgent(ctx, { id: resumed.id, session: resumed, status: 'idle', ctx } as Agent)
    const boundary = resumed.snapshotEvents().at(-1)
    expect(boundary?.type).toBe('session/end-seed')
    expect(boundary?.time).toBeGreaterThan(worked)

    const listed = await remote.list(request({}))
    if (!listed.ok) throw new Error('list failed')
    const summary = listed.value.items.find(item => item.sessionId === 'resumed-untouched')
    // The resumed log's last human prompt, not its creation time or the later pickup.
    expect(summary?.updatedAt).toBe(worked)

    // A lifecycle boundary is not a human update.
    resumed.append('turn/start', { turn: 2 })
    const afterBoundary = await remote.list(request({}))
    if (!afterBoundary.ok) throw new Error('list failed')
    expect(afterBoundary.value.items.find(item => item.sessionId === 'resumed-untouched')?.updatedAt)
      .toBe(worked)

    const prompt = resumed.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'new prompt' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const after = await remote.list(request({}))
    if (!after.ok) throw new Error('list failed')
    const moved = after.value.items.find(item => item.sessionId === 'resumed-untouched')
    expect(moved?.updatedAt).toBe(prompt.time)
  })
})

describe('cold history recovery view', () => {
  it('serves the stored interrupted prefix verbatim without activating the session', async () => {
    // Semantic crash repair is the resuming agent loop's job (it appends the
    // closers durably through its write handle); a cold history read shows the
    // stored prefix exactly as persisted.
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    const sessionId = sid('session-interrupted')
    const meta = header(sessionId, 1000)
    const events = [{ type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } }] as SessionEvent[]
    providePersistence(ctx, {
      list: () => Promise.resolve([structuredClone(meta)]),
      inspect: () => Promise.resolve({ meta: structuredClone(meta), events: structuredClone(events) }),
    })
    const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })

    const history = await remote.events({
      address: { kind: 'session', sessionId },
      throughSeq: 0,
      beforeSeq: 1,
      maxMessages: 10,
    })
    if (!history.ok) throw new Error('history failed')
    expect(history.value.records.map(record => record.event)).toMatchInlineSnapshot(`
      [
        {
          "data": {
            "turn": 1,
          },
          "seq": 0,
          "time": 1,
          "type": "turn/start",
        },
      ]
    `)
    expect(ctx.sessions.get(sessionId)).toBeUndefined()
    await ctx.fiber.dispose()
  })
})

describe('Remote Agent and Session lookup policy', () => {
  it('resumes a cold session before mutating a restored queue row', async () => {
    const ctx = new Context()
    await mountAgentLoopTestDependencies(ctx)
    await mountAgentLoopTestHarness(ctx)
    const sessionId = sid('session-cold-queue-mutation')
    const meta = header(sessionId, 1000)
    const message = createUserMessage({
      content: [{ type: 'text', text: 'survives restart' }],
      source: { kind: 'user' },
    })
    const events: SessionEvent[] = [{
      type: 'agent/inbox/spliced',
      seq: SessionSeq(0),
      time: 1001,
      data: { target: 'next-turn', start: 0, inserted: [message] },
    }]
    providePersistence(ctx, {
      list: () => Promise.resolve([meta]),
      inspect: () => Promise.resolve({ meta, events }),
      open: (_id: SessionId, access: SessionAccess): Promise<SessionHandle> => Promise.resolve({
        id: sessionId,
        header: meta,
        inheritedEventCount: SessionLogOffset(0),
        access,
        read: () => Promise.resolve({ eventState: 'detached', events: structuredClone(events) }),
        append: (appended) => { events.push(...appended); return Promise.resolve() },
        flush: () => Promise.resolve(),
        close: () => Promise.resolve(),
        [Symbol.asyncDispose]: () => Promise.resolve(),
      }),
    })
    const resume = vi.spyOn(ctx.agents, 'resume')
    const remote = await createSessionTestRemote(ctx, {
      defaultModelSelection: () => ({ provider: 'p', model: 'm' }),
      cwd: '/tmp',
    })

    const response = await remote.updateQueue(request({
      sessionId,
      itemId: message.id,
      action: { kind: 'remove' },
    }))

    expect(response).toEqual({ ok: true, value: { accepted: true } })
    expect(resume).toHaveBeenCalledOnce()
    const resumedAgent = ctx.agents.get(sessionId)
    expect(resumedAgent?.inbox.nextTurn).toEqual([])
    expect(resumedAgent?.session.snapshotEvents().at(-1)).toMatchObject({
      type: 'agent/inbox/spliced',
      data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [], outcome: 'canceled' },
    })
    await ctx.fiber.dispose()
  })

  it('keeps queue-item-not-found for a cold session when no persistence backend is composed', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const remote = await createSessionTestRemote(ctx, {
      defaultModelSelection: () => ({ provider: 'p', model: 'm' }),
      cwd: '/tmp',
    })

    const response = await remote.updateQueue(request({
      sessionId: sid('session-no-persistence'),
      itemId: brandString<MessageId>('queued-item'),
      action: { kind: 'remove' },
    }))

    expect(response.ok).toBe(false)
    if (!response.ok) expect(response.error.code).toBe('session/queue-item-not-found')
  })

  it('deduplicates a cold resume across Agent and Session parameters', async () => {
    const ctx = new Context()
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const sessionId = sid('session-remote-cold')
    const meta = header(sessionId, 1000)
    const inspect = vi.fn(() => Promise.resolve({ meta, events: [] as SessionEvent[] }))
    providePersistence(ctx, {
      list: () => Promise.resolve([meta]),
      inspect,
    })
    const resumedSession = { id: sessionId, header: meta, events: [] } as unknown as import('@deepseek-ai/dsh-session').Session
    const resumedAgent = { id: sessionId, session: resumedSession, status: 'idle', ctx } as Agent
    const release = Promise.withResolvers<undefined>()
    const resume = vi.spyOn(ctx.agents, 'resume').mockImplementation(async () => {
      await release.promise
      return { agent: resumedAgent, dispose: () => Promise.resolve() }
    })
    const defaultAgentLookup = ctx.typert.lookups.get('agent')
    const defaultSessionLookup = ctx.typert.lookups.get('session')
    await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })
    await vi.waitFor(() => {
      expect(ctx.typert.lookups.get('agent')).not.toBe(defaultAgentLookup)
      expect(ctx.typert.lookups.get('session')).not.toBe(defaultSessionLookup)
    })
    const agentLookup = ctx.typert.lookups.get('agent')
    const sessionLookup = ctx.typert.lookups.get('session')
    if (agentLookup === undefined || sessionLookup === undefined) throw new Error('core lookup providers were not mounted')

    const resolvedAgent = Promise.resolve(agentLookup.resolve(sessionId))
    const resolvedSession = Promise.resolve(sessionLookup.resolve(sessionId))
    await vi.waitFor(() => { expect(resume).toHaveBeenCalledOnce() })
    release.resolve(undefined)

    await expect(resolvedAgent).resolves.toBe(resumedAgent)
    await expect(resolvedSession).resolves.toBe(resumedSession)
    expect(inspect).toHaveBeenCalledOnce()
  })

  it('preserves the subagent ownership fence for cold and live Remote lookups', async () => {
    const ctx = new Context()
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await mountTestPersistence(ctx)
    const coldId = sid('session-remote-cold-child')
    const coldMeta = await storeSession(ctx, header(coldId, 1000, {
      parentSession: sid('session-parent'),
      origin: 'subagent',
    }))
    const open = vi.spyOn(ctx.sessionPersistence, 'open')
    const liveSession = await createLiveSession(ctx, {
      id: sid('session-remote-live-child'),
      meta: { cwd: '/proj', parentSession: sid('session-parent'), origin: 'subagent' },
    })
    const liveAgent = { id: liveSession.id, session: liveSession, status: 'idle', ctx } as Agent
    await registerTestAgent(ctx, liveAgent)
    const resume = vi.spyOn(ctx.agents, 'resume')
    const defaultAgentLookup = ctx.typert.lookups.get('agent')
    const defaultSessionLookup = ctx.typert.lookups.get('session')
    await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })
    await vi.waitFor(() => {
      expect(ctx.typert.lookups.get('agent')).not.toBe(defaultAgentLookup)
      expect(ctx.typert.lookups.get('session')).not.toBe(defaultSessionLookup)
    })
    const agentLookup = ctx.typert.lookups.get('agent')
    const sessionLookup = ctx.typert.lookups.get('session')
    if (agentLookup === undefined || sessionLookup === undefined) throw new Error('core lookup providers were not mounted')
    const ownershipFailure = {
      code: 'session/agent-busy',
      details: { reason: 'use subagent delivery for this child session' },
    }

    // The live rejection settles while the cold lookup still reads its log, so both are awaited together.
    await Promise.all([
      expect(Promise.resolve(agentLookup.resolve(coldId))).rejects.toMatchObject(ownershipFailure),
      expect(Promise.resolve(sessionLookup.resolve(liveSession.id))).rejects.toMatchObject(ownershipFailure),
    ])
    expect(resume).not.toHaveBeenCalled()
    expect(open).toHaveBeenCalledOnce()
    expect(open).toHaveBeenCalledWith(coldMeta.id, 'read', expect.anything())
  })

  it('reapplies the subagent ownership fence after a successful resume publishes the Agent', async () => {
    const ctx = new Context()
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await mountTestPersistence(ctx)
    const sessionId = sid('session-remote-resumed-child')
    const meta = await storeSession(ctx, header(sessionId, 1000))
    vi.spyOn(ctx.agents, 'resume').mockImplementationOnce(async () => {
      const published = subagentOwnedAgent(ctx, meta, sid('session-parent'))
      await registerTestAgent(ctx, published)
      return { agent: published, dispose: () => Promise.resolve() }
    })
    const defaultLookup = ctx.typert.lookups.get('agent')
    await createSessionTestRemote(ctx, {
      defaultModelSelection: () => ({ provider: 'p', model: 'm' }),
      cwd: '/tmp',
    })
    await vi.waitFor(() => { expect(ctx.typert.lookups.get('agent')).not.toBe(defaultLookup) })
    const lookup = ctx.typert.lookups.get('agent')
    if (lookup === undefined) throw new Error('Agent lookup provider was not mounted')

    const resolution = lookup.resolve(sessionId)

    await expect(resolution).rejects.toMatchObject({ code: 'session/agent-busy' })
  })
})

describe('subagent ownership fence', () => {
  it('reads a cold child without an Agent and rejects generic resume or adoption', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const sessionId = sid('session-child')
    const meta = header('session-child', 1000, {
      parentSession: sid('session-parent'),
      origin: 'subagent',
    })
    const events = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1, trigger: { kind: 'message', source: { kind: 'user' } } } },
      {
        type: 'user/message',
        seq: SessionSeq(1),
        time: 2,
        data: createUserMessage({ content: [{ type: 'text', text: 'work' }], source: { kind: 'user' } }),
        surfaceOp: 'append',
      },
      {
        type: 'subagent/descriptor',
        seq: SessionSeq(2),
        time: 3,
        data: snapshotSubagentDescriptor({
          mode: 'continuable',
          provider: 'spawn',
          label: 'child',
        }),
      },
      { type: 'turn/end', seq: SessionSeq(3), time: 4, data: { turn: 1, reason: { kind: 'completed' } } },
    ] as SessionEvent[]
    const inspect = vi.fn(() => Promise.resolve({ meta, events }))
    providePersistence(ctx, {
      list: () => Promise.resolve([meta]),
      inspect,
    })
    const resume = vi.spyOn(ctx.agents, 'resume')
    const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })
    await ctx.sessionProjections.register(subagentIdentityProjectionDefinition)

    const history = await ctx.sessionController.events({
      address: {
        kind: 'subagent',
        parentSessionId: meta.parentSession as SessionId,
        childSessionId: sessionId,
        mode: 'continuable',
      },
      throughSeq: 3,
    }, new AbortController().signal)
    expect(history.records.map(record => record.event.type))
      .toEqual(events.map(event => event.type))
    expect(ctx.agents.get(sessionId)).toBeUndefined()

    const prompt = await remote.prompt(promptRequest({
      sessionId,
      mode: 'queue',
      content: [{ type: 'text', text: 'follow up' }],
    }))
    expect(prompt.ok).toBe(false)
    if (!prompt.ok) {
      expect(prompt.error).toMatchObject({
        code: 'session/agent-busy',
        details: { reason: 'use subagent delivery for this child session' },
      })
    }

    const create = await remote.create(request({ sessionId, cwd: '/proj' }))
    expect(create.ok).toBe(false)
    if (!create.ok) expect(create.error.code).toBe('session/agent-busy')
    expect(resume).not.toHaveBeenCalled()
    expect(ctx.agents.get(sessionId)).toBeUndefined()
    // One log open serves all three cold reads: the observation cache reuses
    // the prepared Session while the stat revision is unchanged.
    expect(inspect).toHaveBeenCalledTimes(1)
  })

  it('no longer treats a descriptor-only cold child without origin as subagent-owned', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const sessionId = sid('session-legacy-child')
    const meta = header('session-legacy-child', 1000, {
      parentSession: sid('session-parent'),
    })
    const events = [
      {
        type: 'subagent/descriptor',
        seq: SessionSeq(0),
        time: 1,
        data: { version: 2, mode: 'continuable', provider: 'spawn', label: 'child' },
      },
    ] as SessionEvent[]
    providePersistence(ctx, {
      list: () => Promise.resolve([meta]),
      inspect: () => Promise.resolve({ meta, events })    })
    // Stores whose headers predate `origin` classify a child only through the
    // descriptor event; the pre-release decision stops recognizing them, so
    // the ownership fence lets generic resume reach the registry instead of
    // answering `agent-busy`.
    const resume = vi.spyOn(ctx.agents, 'resume')
      .mockRejectedValue(new Error('registry unavailable in this bench'))
    const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })

    const prompt = await remote.prompt(promptRequest({
      sessionId,
      mode: 'queue',
      content: [{ type: 'text', text: 'follow up' }],
    }))
    expect(resume).toHaveBeenCalledTimes(1)
    expect(prompt.ok).toBe(false)
    if (!prompt.ok) expect(prompt.error.code).toBe('gateway/internal')
  })

  it('rejects origin-marked and runtime-owned live children from generic controls', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const parentSession = await createLiveSession(ctx, { id: sid('session-parent'), meta: { cwd: '/proj' } })
    const parent = { id: parentSession.id, session: parentSession, status: 'idle', ctx } as Agent
    await registerTestAgent(ctx, parent)

    const originSession = await createLiveSession(ctx, {
      id: sid('session-origin-child'),
      meta: { cwd: '/proj', parentSession: parent.id, origin: 'subagent' },
    })
    const cancel = vi.fn()
    const updateInbox = vi.fn(() => 'applied' as const)
    const originChild = {
      id: originSession.id,
      session: originSession,
      status: 'idle',
      ctx,
      cancel,
      updateInbox,
    } as unknown as Agent
    await registerTestAgent(ctx, originChild)

    const startingSession = await createLiveSession(ctx, {
      id: sid('session-starting-child'),
      meta: { cwd: '/proj', parentSession: parent.id, origin: 'subagent' },
    })
    const startingChild = { id: startingSession.id, session: startingSession, status: 'idle', ctx } as Agent
    ctx.agents.enter(startingChild)
    const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })

    const stopped = await remote.cancel(request({ sessionId: originChild.id }))
    expect(stopped.ok).toBe(false)
    if (!stopped.ok) expect(stopped.error.code).toBe('session/agent-busy')
    expect(cancel).not.toHaveBeenCalled()

    const queued = await remote.updateQueue(request({
      sessionId: originChild.id,
      itemId: brandString<MessageId>('queued-item'),
      action: { kind: 'remove' },
    }))
    expect(queued.ok).toBe(false)
    if (!queued.ok) expect(queued.error.code).toBe('session/agent-busy')
    expect(updateInbox).not.toHaveBeenCalled()

    const resumed = await remote.resumeQueue(request({ sessionId: originChild.id }))
    expect(resumed.ok).toBe(false)
    if (!resumed.ok) expect(resumed.error.code).toBe('session/agent-busy')

    const selection = await remote.selectModel(request({
      sessionId: startingChild.id,
      provider: 'p',
      model: 'm',
    }))
    expect(selection.ok).toBe(false)
    if (!selection.ok) expect(selection.error.code).toBe('session/agent-busy')

    const create = await remote.create(request({ sessionId: originChild.id, cwd: '/proj' }))
    expect(create.ok).toBe(false)
    if (!create.ok) expect(create.error.code).toBe('session/agent-busy')

    expect(ctx.agents.get(originChild.id)).toBe(originChild)
  })

  it('does not classify an ordinary fork from an inherited ancestor descriptor', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const session = await createLiveSession(ctx, {
      id: sid('session-ordinary-fork'),
      seed: [{
        type: 'subagent/descriptor',
        seq: SessionSeq(0),
        time: 1,
        data: { version: 2, mode: 'continuable', provider: 'spawn', label: 'ancestor' },
      }],
      meta: { cwd: '/proj', parentSession: sid('session-source'), isSeeded: true },
      inheritedEventCount: SessionLogOffset(1),
    })
    const followup = vi.fn()
    const agent: Agent = {
      id: session.id, session, model: await modelFor(ctx, session),
      options: { provider: 'p', model: 'm' },
      inbox: inboxFor(), status: 'idle', ctx, followup,
      cancel: vi.fn(), whenIdle: () => Promise.resolve(),
      wake: () => {},
      runMaintenance: async () => { throw new Error('unexpected maintenance') },
      send: vi.fn(), inject: vi.fn(), steer: vi.fn(),
    }
    await registerTestAgent(ctx, agent)
    const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })

    const response = await remote.prompt(promptRequest({
      sessionId: agent.id,
      mode: 'queue',
      content: [{ type: 'text', text: 'ordinary work' }],
    }))
    expect(response.ok).toBe(true)
    expect(followup).toHaveBeenCalledOnce()
  })

  it('canonicalizes a supplied browser zone on the exact prompt and rejects invalid names', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const session = await createLiveSession(ctx, { id: sid('session-browser-zone'), meta: { cwd: '/proj' } })
    const followup = vi.fn()
    const agent: Agent = {
      id: session.id, session, model: await modelFor(ctx, session),
      options: { provider: 'p', model: 'm' },
      inbox: inboxFor(), status: 'idle', ctx, followup,
      cancel: vi.fn(), whenIdle: () => Promise.resolve(),
      wake: () => {},
      runMaintenance: async () => { throw new Error('unexpected maintenance') },
      send: vi.fn(), inject: vi.fn(), steer: vi.fn(),
    }
    await registerTestAgent(ctx, agent)
    const remote = await createSessionTestRemote(ctx, {
      defaultModelSelection: () => ({ provider: 'p', model: 'm' }),
      cwd: '/tmp',
    })

    const alias = 'US/Pacific'
    const canonical = new Intl.DateTimeFormat('en-US', { timeZone: alias })
      .resolvedOptions().timeZone
    const zonedRequest = promptRequest({
      sessionId: agent.id,
      mode: 'queue' as const,
      content: [{ type: 'text' as const, text: 'zoned work' }],
      clientTimeZone: alias,
    })
    await expect(remote.prompt(zonedRequest)).resolves.toMatchObject({ ok: true })
    expect(followup).toHaveBeenNthCalledWith(1, expect.objectContaining({
      source: { kind: 'user', rpcId: zonedRequest.requestId, clientTimeZone: canonical },
    }))

    const utcRequest = promptRequest({
      sessionId: agent.id,
      mode: 'queue' as const,
      content: [{ type: 'text' as const, text: 'UTC work' }],
      clientTimeZone: 'UTC',
    })
    await expect(remote.prompt(utcRequest)).resolves.toMatchObject({ ok: true })
    expect(followup).toHaveBeenNthCalledWith(2, expect.objectContaining({
      source: { kind: 'user', rpcId: utcRequest.requestId, clientTimeZone: 'UTC' },
    }))

    const unzonedRequest = promptRequest({
      sessionId: agent.id,
      mode: 'queue' as const,
      content: [{ type: 'text' as const, text: 'headless work' }],
    })
    await expect(remote.prompt(unzonedRequest)).resolves.toMatchObject({ ok: true })
    expect(followup).toHaveBeenNthCalledWith(3, expect.objectContaining({
      source: { kind: 'user', rpcId: unzonedRequest.requestId },
    }))

    for (const clientTimeZone of ['', ' UTC', 'CST', 'Not/A_Real_Zone']) {
      const invalid = await remote.prompt(promptRequest({
        sessionId: agent.id,
        mode: 'queue' as const,
        content: [{ type: 'text' as const, text: 'invalid zone' }],
        clientTimeZone,
      }))
      expect(invalid).toMatchObject({
        ok: false,
        error: {
          code: 'session/invalid-time-zone',
          message: 'clientTimeZone must be UTC or a valid IANA Area/Location name',
          details: { value: clientTimeZone },
        },
      })
    }
    expect(followup).toHaveBeenCalledTimes(3)
  })
})

describe('degenerate composition (no persistence, no factory)', () => {
  it('lists no cold rows and reports an absent point source as not found', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })

    const listed = await remote.list(request({}))
    expect(listed.ok).toBe(true)
    if (listed.ok) expect(listed.value.items).toEqual([])

    // No persistence means cold history cannot inspect a transcript.
    const response = await remote.events({
      address: { kind: 'session', sessionId: sid('session-ghost') },
      throughSeq: -1,
    })
    expect(response.ok).toBe(false)
    if (!response.ok) {
      expect(response.error.code).toBe('session/not-found')
    }
  })

  it('maps a missing direct persistence read to session-not-found', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const inspect = vi.fn()
    const stat = vi.fn(() => Promise.resolve(undefined))
    providePersistence(ctx, {
      list: () => Promise.resolve([]),
      stat,
      inspect,
    })
    const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })

    const response = await remote.events({
      address: { kind: 'session', sessionId: sid('session-missing') },
      throughSeq: -1,
    })
    expect(response.ok).toBe(false)
    if (!response.ok) expect(response.error.code).toBe('session/not-found')
    // Absence is decided by the stat preflight; the log itself is never opened.
    expect(stat).toHaveBeenCalledOnce()
    expect(inspect).not.toHaveBeenCalled()
  })
})

async function modelFor(ctx: Context, session: Session): Promise<AgentModel> {
  const projection = await ctx.sessionProjections.register(modelSelectionProjectionDefinition)
  return new AgentModel(() => projection.stateOf(session), session, { provider: 'p', model: 'm' })
}

describe('sessions.prompt synchronous rejection', () => {
  it('rejects whitespace-only text parts before delivery or Session events', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const session = await createLiveSession(ctx, { id: sid('session-empty-prompt') })
    const options = { provider: 'p', model: 'm' }
    const followup = vi.fn()
    const steer = vi.fn()
    await registerTestAgent(ctx, {
      id: session.id,
      options,
      whenIdle: vi.fn(() => Promise.resolve()),
      runMaintenance: async () => { throw new Error('unexpected maintenance') },
      send: vi.fn(),
      inject: vi.fn(),
      wake: vi.fn(),
      cancel: vi.fn(),
      session,
      model: await modelFor(ctx, session),
      inbox: inboxFor(),
      status: 'idle',
      ctx,
      followup,
      steer,
    } satisfies Agent)
    const savedImage = {
      attachmentId: 'accepted-image',
      mediaType: 'image/png' as const,
      bytes: 1,
      width: 1,
      height: 1,
    }
    const saveImages = vi.fn(() => Promise.resolve([savedImage]))
    ctx.provide('attachments', Object.setPrototypeOf(
      { saveImages },
      AttachmentStore.prototype,
    ) as never)
    ctx.provide('llm', {
      listModels: async () => [{ id: 'm', name: 'Model' }],
      listProviders: () => [{ id: 'p', name: 'Provider' }],
      resolveModelInfo: () => Promise.resolve({
        provider: 'p', id: 'm', name: 'Model', inputModalities: ['text', 'image'],
      }),
    } as never)
    const remote = await createSessionTestRemote(ctx, {
      defaultModelSelection: () => ({ provider: 'p', model: 'm' }),
      cwd: '/tmp',
    })
    const initialEvents = session.snapshotEvents()
    const rejectedContent: readonly SessionPromptRequest['content'][] = [
      [{ type: 'text', text: '' }],
      [{ type: 'text', text: ' \t\n' }, { type: 'text', text: '' }],
    ]

    for (const [index, content] of rejectedContent.entries()) {
      const response = await remote.prompt(promptRequest({
        sessionId: session.id,
        mode: index === 1 ? 'steer' : 'queue',
        content,
      }))
      expect(response).toMatchObject({
        ok: false,
        error: {
          code: 'gateway/bad-request',
          message: 'prompt content must include non-whitespace text or an attachment',
          details: {},
        },
      })
    }
    expect(followup).not.toHaveBeenCalled()
    expect(steer).not.toHaveBeenCalled()
    expect(session.snapshotEvents()).toEqual(initialEvents)

    const queued = await remote.prompt(promptRequest({
      sessionId: session.id,
      mode: 'queue',
      content: [{ type: 'text', text: ' queued ' }],
    }))
    const steered = await remote.prompt(promptRequest({
      sessionId: session.id,
      mode: 'steer',
      content: [{ type: 'text', text: 'steered' }],
    }))
    const imageQueued = await remote.prompt(promptRequest({
      sessionId: session.id,
      mode: 'queue',
      content: [{ type: 'image', mediaType: 'image/png', data: 'AQ==' }],
    }))
    expect(queued).toMatchObject({ ok: true, value: { accepted: true } })
    expect(steered).toMatchObject({ ok: true, value: { accepted: true } })
    expect(imageQueued).toMatchObject({ ok: true, value: { accepted: true } })
    expect(followup).toHaveBeenCalledWith(expect.objectContaining({
      content: [{ type: 'text', text: ' queued ' }],
    }))
    expect(steer).toHaveBeenCalledWith(expect.objectContaining({
      content: [{ type: 'text', text: 'steered' }],
    }))
    expect(saveImages).toHaveBeenCalledOnce()
    expect(followup).toHaveBeenCalledWith(expect.objectContaining({
      content: [{ type: 'image', attachment: savedImage }],
    }))
    await ctx.fiber.dispose()
  })

  it('maps a synchronous send throw (disposed/invalid input) to agent-busy with the reason attached', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const session = await createLiveSession(ctx, { id: sid('session-throwing') })
    // A live structural stub whose delivery verbs throw synchronously, the
    // shape a disposed loop presents at this gateway boundary.
    await registerTestAgent(ctx, {
      id: session.id,
      session,
      model: await modelFor(ctx, session),
      inbox: inboxFor(),
      status: 'idle',
      ctx,
      options: { provider: 'p', model: 'm' },
      cancel: vi.fn(), whenIdle: () => Promise.resolve(),
      wake: () => {},
      runMaintenance: async () => { throw new Error('unexpected maintenance') },
      send: vi.fn(), inject: vi.fn(),
      followup: () => { throw new Error('agent "session-throwing" lifecycle disposed') },
      steer: () => { throw new Error('agent "session-throwing" lifecycle disposed') },
    })
    const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })

    for (const mode of ['queue', 'steer'] as const) {
      const response = await remote.prompt(promptRequest({
        sessionId: session.id, mode, content: [{ type: 'text' as const, text: 'x' }],
      }))
      expect(response.ok).toBe(false)
      if (!response.ok) {
        expect(response.error.code).toBe('session/agent-busy')
        expect(response.error.message).toBe('prompt rejected: Error: agent "session-throwing" lifecycle disposed')
        expect(response.error.details).toEqual({
          reason: 'Error: agent "session-throwing" lifecycle disposed',
        })
      }
    }
  })

  it('classifies a raced cold-resume ID collision as agent-busy', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await mountTestPersistence(ctx)
    const sessionId = sid('race-resume')
    const meta = await storeSession(ctx, header('race-resume', 1000))
    // The raced winner: a live parent-owned subagent publishes the identity
    // while the generic cold resume is in flight, so the resume collides.
    const parentSession = await createLiveSession(ctx, { id: sid('race-parent'), meta: { cwd: '/proj' } })
    const parent = { id: parentSession.id, session: parentSession, status: 'idle', ctx } as Agent
    await registerTestAgent(ctx, parent)
    const child = subagentOwnedAgent(ctx, meta, parent.id)
    vi.spyOn(ctx.agents, 'resume').mockImplementationOnce(async () => {
      // The parent's `enter()` wins the identity between the pre-resume
      // re-check and publication; the generic resume then collides.
      await registerTestAgent(ctx, child)
      throw new Error('session id already published')
    })
    const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })

    const selection = await remote.selectModel(request({ sessionId, provider: 'p', model: 'm' }))
    expect(selection.ok).toBe(false)
    if (!selection.ok) {
      expect(selection.error).toMatchObject({
        code: 'session/agent-busy',
        details: { reason: 'use subagent delivery for this child session' },
      })
    }
  })

  it('leaves a child Session the subagent runtime attached before registering its Agent to subagent routing', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await mountTestPersistence(ctx)
    const sessionId = sid('attached-child')
    await createLiveSession(ctx, { id: sessionId, meta: { cwd: '/proj', parentSession: sid('race-parent'), origin: 'subagent' } })
    const resume = vi.spyOn(ctx.agents, 'resume')
    const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })

    const selection = await remote.selectModel(request({ sessionId, provider: 'p', model: 'm' }))

    expect(selection).toMatchObject({
      ok: false,
      error: { code: 'session/agent-busy', details: { reason: 'use subagent delivery for this child session' } },
    })
    expect(resume).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })
})
