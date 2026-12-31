/** Shared Session fixtures: independent writable logs, Store-published live Sessions, and decoded-log replay. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context, FiberState } from '@deepseek-ai/cordis'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import {
  buildSessionHeader,
  deriveEventMessage,
  MESSAGE_PROJECTION_EVENT_TYPES,
  SESSION_FORMAT_VERSION,
  SessionId,
  SessionLogOffset,
  SessionSeq,
} from '@deepseek-ai/dsh-session'
import type {
  Session as SessionInterface,
  SessionEvent,
  SessionHeader,
  SessionMessageProjection,
} from '@deepseek-ai/dsh-session'
import { ArraySessionData, SessionDataService } from '@deepseek-ai/dsh-session-data'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionStore, { Session } from '@deepseek-ai/dsh-session-store'
import {
  MemorySessionDataService,
  createDetachedSession,
  createLiveSession,
  createUnpublishedSession,
  mountAgentLoopTestDependencies,
  replaySessionFixture,
} from '../src/index.ts'
import type { ReplaySessionFixtureOptions } from '../src/index.ts'

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    'testkit/message-edit': { seq: SessionSeq; text: string }
  }
}

/** Test-only plugin event that rewrites one earlier user message. */
const editProjection: SessionMessageProjection<'testkit/message-edit'> = {
  type: 'testkit/message-edit',
  project(event, context) {
    const source = context.events[event.data.seq - context.baseSeq]
    if (source === undefined) throw new Error(`projection source seq ${event.data.seq} is not committed`)
    const original = deriveEventMessage(source, context.messages)
    if (original === null) throw new Error(`projection source seq ${event.data.seq} produces no message`)
    return new Map([[source.seq, deepFreeze({ ...original, content: [{ type: 'text' as const, text: event.data.text }] })]])
  },
}

const id = (raw: string): SessionId => SessionId(raw)

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

function prompt(text: string): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

/** New independently owned events for one completed turn. */
function completedTurn(): SessionEvent[] {
  return [
    { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
    { type: 'turn/end', seq: SessionSeq(1), time: 2, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
}

function decodedHeader(sessionId: SessionId, isSeeded = false): SessionHeader {
  return { version: SESSION_FORMAT_VERSION, id: sessionId, createdAt: 9, cwd: '/workspace/fixture', isSeeded }
}

/** New independently owned decoded log: one completed turn carrying a user message. */
function decodedLog(sessionId: SessionId): { header: SessionHeader; events: SessionEvent[] } {
  return {
    header: decodedHeader(sessionId),
    events: [
      { type: 'turn/start', seq: SessionSeq(0), time: 10, data: { turn: 1 } },
      { type: 'user/message', seq: SessionSeq(1), time: 11, data: prompt('hello'), surfaceOp: 'append' },
      { type: 'turn/end', seq: SessionSeq(2), time: 12, data: { turn: 1, reason: { kind: 'completed' } } },
    ],
  }
}

/** One core event type whose model-visible effect always requires an interpreter. */
function requiredProjectionEvent(): SessionEvent {
  const type = [...MESSAGE_PROJECTION_EVENT_TYPES][0]
  if (type === undefined) throw new Error('no required message projection type is declared')
  return { type, seq: SessionSeq(0), time: 1, data: {} } as SessionEvent
}

/** Fresh Memory-mounted Context for each test; the fixtures hold no provider of their own. */
let memory: Context = new Context()
const contexts: Context[] = []
function track(ctx: Context): Context {
  contexts.push(ctx)
  return ctx
}

beforeEach(async () => {
  memory = track(new Context())
  await memory.use(MemorySessionDataService)
})

async function storeContext(): Promise<Context> {
  const ctx = track(new Context())
  await ctx.use(SessionStore)
  await ctx.use(MemorySessionDataService)
  return ctx
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

describe('createUnpublishedSession', () => {
  it('creates an empty writable log with a synthesized current-format header', async () => {
    const sessionId = id('unpublished-empty')
    const session = await createUnpublishedSession(memory, { id: sessionId })

    expect(session).toBeInstanceOf(Session)
    expect(session.id).toBe(sessionId)
    expect(Object.isFrozen(session.header)).toBe(true)
    expect(session.header).toEqual({
      version: SESSION_FORMAT_VERSION,
      id: sessionId,
      createdAt: session.header.createdAt,
      isSeeded: false,
    })
    expect(Number.isSafeInteger(session.header.createdAt)).toBe(true)
    expect(session.seq).toBe(0)
    expect(session.firstLiveSeq).toBe(0)
    expect(session.firstLifecycleSeq).toBe(0)
    expect(session.inheritedEventCount).toBe(0)
    expect(await session.readEvents()).toEqual([])

    const opened = session.append('turn/start', { turn: 1 })
    expect(opened.type).toBe('turn/start')
    expect(opened.seq).toBe(SessionSeq(0))
    expect(opened.time).toEqual(expect.any(Number))
    expect(opened.data).toEqual({ turn: 1 })
    expect(Object.isFrozen(opened)).toBe(true)
    expect(Object.isFrozen(opened.data)).toBe(true)
    expect(session.seq).toBe(1)
    expect(await session.readEvents()).toEqual([opened])
    expect(await session.readEvents(SessionLogOffset(1))).toEqual([])
    expect(session.deriveEventMessage(opened)).toBeNull()
  })

  it('derives the model-visible surface from appended messages', async () => {
    const session = await createUnpublishedSession(memory, { id: id('unpublished-surface') })
    session.append('turn/start', { turn: 1 })
    const written = prompt('hello surface')
    const appended = session.append('user/message', written, { surfaceOp: 'append' })

    expect(appended.seq).toBe(SessionSeq(1))
    expect(appended.surfaceOp).toBe('append')
    expect(session.surface.nodes).toEqual([SessionSeq(1)])
    const [derived] = session.deriveMessages()
    expect(derived?.id).toBe(written.id)
    expect(derived?.role).toBe('user')
    expect(derived?.content).toEqual([{ type: 'text', text: 'hello surface' }])
    expect(session.deriveEventMessage(appended)?.id).toBe(written.id)
  })

  it('replays a borrowed seed through the provider and stays writable after it', async () => {
    const seed = completedTurn()
    expect(Object.isFrozen(seed[0])).toBe(false)
    const session = await createUnpublishedSession(memory, { id: id('unpublished-seed'), seed })

    const stored = await session.readEvents()
    expect(stored.map(event => event.type)).toEqual(['turn/start', 'turn/end', 'session/end-seed'])
    expect(stored[0]).toEqual(seed[0])
    expect(stored[0]).not.toBe(seed[0])
    expect(Object.isFrozen(stored[0])).toBe(true)
    expect(stored[2]?.data).toEqual({})
    expect(Object.isFrozen(stored[2])).toBe(true)
    expect(Object.isFrozen(seed[0])).toBe(false)
    expect(seed).toHaveLength(2)
    expect(session.seq).toBe(3)
    expect(session.firstLiveSeq).toBe(2)
    expect(session.firstLifecycleSeq).toBe(2)

    const reopened = session.append('turn/start', { turn: 2 })
    expect(reopened.seq).toBe(SessionSeq(3))
    expect(await session.readEvents(SessionLogOffset(3))).toEqual([reopened])
  })

  it('folds meta into the synthesized header', async () => {
    const sessionId = id('unpublished-meta')
    const session = await createUnpublishedSession(memory, {
      id: sessionId,
      meta: {
        cwd: '/workspace/project',
        parentSession: id('parent'),
        createdAt: 1234,
        origin: 'subagent',
        delegationDepth: 1,
        agentPreset: 'reviewer',
      },
    })

    expect(session.header).toEqual({
      version: SESSION_FORMAT_VERSION,
      id: sessionId,
      createdAt: 1234,
      cwd: '/workspace/project',
      parentSession: id('parent'),
      isSeeded: false,
      origin: 'subagent',
      delegationDepth: 1,
      agentPreset: 'reviewer',
    })
  })

  it('uses an explicit borrowed header as storage metadata and validates its id', async () => {
    const sessionId = id('unpublished-header')
    const header: SessionHeader = { version: SESSION_FORMAT_VERSION, id: sessionId, createdAt: 42, cwd: '/explicit/cwd', isSeeded: false }
    const session = await createUnpublishedSession(memory, { id: sessionId, header, meta: { cwd: '/ignored/cwd', createdAt: 7 } })

    expect(session.header).toEqual(header)
    expect(session.header).not.toBe(header)
    expect(Object.isFrozen(session.header)).toBe(true)
    expect(Object.isFrozen(header)).toBe(false)

    await expect(createUnpublishedSession(memory, { id: id('expected'), header }))
      .rejects.toThrow('session header id "unpublished-header" does not match session id "expected"')
    expect(Object.isFrozen(header)).toBe(false)
    await expect(createUnpublishedSession(memory, { id: sessionId, meta: { cwd: 'relative/cwd' } })).rejects.toThrow('absolute path')
  })

  it('constructs a seeded child from an explicit header and inherited cut', async () => {
    const childId = id('unpublished-fork-child')
    const session = await createUnpublishedSession(memory, {
      id: childId,
      header: buildSessionHeader(childId, { isSeeded: true, createdAt: 77 }),
      seed: completedTurn(),
      inheritedEventCount: SessionLogOffset(2),
    })

    const stored = await session.readEvents()
    expect(stored.map(event => event.type)).toEqual(['turn/start', 'turn/end', 'session/end-seed'])
    expect(stored[2]?.data).toEqual({ inherited: true })
    expect(session.header.isSeeded).toBe(true)
    expect(session.header.createdAt).toBe(77)
    expect(session.inheritedEventCount).toBe(2)
    expect(session.firstLiveSeq).toBe(2)
    expect(session.firstLifecycleSeq).toBe(2)
    expect(session.isOwnSeq(SessionSeq(1))).toBe(false)
    expect(session.isOwnSeq(SessionSeq(2))).toBe(true)

    await expect(createUnpublishedSession(memory, {
      id: id('unpublished-fork-without-cut'),
      header: buildSessionHeader(id('unpublished-fork-without-cut'), { isSeeded: true }),
      seed: completedTurn(),
    })).rejects.toThrow('seeded session requires an inherited event count')
  })

  it('applies supplied message projections and replays them from a seed', async () => {
    const session = await createUnpublishedSession(memory, { id: id('unpublished-projection'), projections: [editProjection] })
    const original = prompt('original text')
    const source = session.append('user/message', original, { surfaceOp: 'append' })
    session.append('testkit/message-edit', { seq: source.seq, text: 'projected text' })

    expect(session.deriveMessages()[0]?.content).toEqual([{ type: 'text', text: 'projected text' }])
    expect(session.surface.contentGeneration).toBe(1)
    expect((await session.readEvents())[0]?.data).toEqual(original)

    const history = await session.readEvents()
    const replayed = await createUnpublishedSession(memory, { id: id('unpublished-projection-replay'), seed: history, projections: [editProjection] })
    expect(replayed.deriveMessages()[0]?.content).toEqual([{ type: 'text', text: 'projected text' }])
    expect((await replayed.readEvents())[0]?.data).toEqual(original)
  })

  it('refuses a seeded event that requires a missing message projection', async () => {
    await expect(createUnpublishedSession(memory, { id: id('unpublished-required-projection'), seed: [requiredProjectionEvent()] }))
      .rejects.toThrow('requires a message projection')
  })

  it('never enters a Store or publishes session events', async () => {
    const ctx = await storeContext()
    const published: string[] = []
    ctx.on('session/created', session => published.push(`created:${session.id}`))
    ctx.on('session/event', (_session, event) => published.push(`event:${event.type}`))
    ctx.on('session/disposed', session => published.push(`disposed:${session.id}`))
    const enter = vi.spyOn(SessionStore.prototype, 'enter')
    const announce = vi.spyOn(SessionStore.prototype, 'announce')

    const session = await createUnpublishedSession(memory, { id: id('unpublished-isolated') })
    session.append('turn/start', { turn: 1 })

    expect(published).toEqual([])
    expect(enter).not.toHaveBeenCalled()
    expect(announce).not.toHaveBeenCalled()
    expect(ctx.sessions.get(session.id)).toBeUndefined()
    expect(ctx.sessions.list()).toEqual([])
  })

  it('keeps repeated calls on the same mounted provider isolated', async () => {
    const create = vi.spyOn(MemorySessionDataService.prototype, 'create')
    const first = await createUnpublishedSession(memory, { id: id('unpublished-lifecycle') })
    const second = await createUnpublishedSession(memory, { id: id('unpublished-lifecycle') })

    expect(create).toHaveBeenCalledTimes(2)

    expect(first).not.toBe(second)
    const opened = first.append('turn/start', { turn: 1 })
    expect(await first.readEvents()).toEqual([opened])
    expect(second.seq).toBe(0)
    expect(first.surface.nodes).toEqual([])
  })

  it('propagates creation failures from the mounted provider without retaining state', async () => {
    const create = vi.spyOn(MemorySessionDataService.prototype, 'create')
    await expect(createUnpublishedSession(memory, { id: id('unpublished-invalid-seed'), seed: [{ type: 'turn/start', seq: SessionSeq(5), time: 1, data: { turn: 1 } }] }))
      .rejects.toThrow('seed event at index 0 has seq 5 (expected 0); seed must be contiguous from 0')
    const next = await createUnpublishedSession(memory, { id: id('unpublished-after-failure') })
    expect(create).toHaveBeenCalledTimes(2)
    expect(next.seq).toBe(0)
  })

  it('requires the calling Context to mount MemorySessionDataService', async () => {
    const bare = track(new Context())
    const message = 'createUnpublishedSession requires ctx.sessionData mounted as MemorySessionDataService in the calling test setup'
    await expect(createUnpublishedSession(bare, { id: id('unpublished-no-provider') })).rejects.toThrow(message)
    expect(bare.get('sessionData')).toBeUndefined()

    const persisted = track(new Context())
    await persisted.use(PersistedSessionDataService)
    await expect(createUnpublishedSession(persisted, { id: id('unpublished-wrong-provider') })).rejects.toThrow(message)
  })

  it('uses the provider of each calling Context and releases no resources the returned logs need', async () => {
    const other = track(new Context())
    await other.use(MemorySessionDataService)
    expect(Object.is(memory.get('sessionData'), other.get('sessionData'))).toBe(false)
    const [first, second] = await Promise.all([
      createUnpublishedSession(memory, { id: id('unpublished-owner-a') }),
      createUnpublishedSession(other, { id: id('unpublished-owner-b') }),
    ])
    expect(first).not.toBe(second)
    await other.fiber.dispose()
    second.append('turn/start', { turn: 1 })
    expect(second.seq).toBe(1)
    expect(first.seq).toBe(0)
  })
})

describe('createDetachedSession', () => {
  it('creates an unentered Session over the persisted provider without a backend and closes its data on unload', async () => {
    const ctx = new Context()
    await ctx.use(SessionStore)
    await ctx.use(PersistedSessionDataService)
    const created = vi.fn()
    ctx.on('session/created', created)
    const closes: string[] = []
    const owner = ctx.use({
      inject: ['sessionData'],
      async apply(owner: Context) {
        const session = await createDetachedSession(owner, { id: id('detached-persisted'), seed: completedTurn(), meta: { cwd: '/work' } })
        const data = await owner.sessionData.create(buildSessionHeader(id('detached-probe')))
        const close = vi.spyOn(Object.getPrototypeOf(data) as { close(): Promise<void> }, 'close')
          .mockImplementation(async function (this: { header: SessionHeader }) { closes.push(this.header.id) })
        expect(session.header.cwd).toBe('/work')
        expect(session.snapshotEvents().map(event => event.type)).toEqual(['turn/start', 'turn/end', 'session/end-seed'])
        session.append('turn/start', { turn: 2 })
        expect(session.seq).toBe(4)
        expect(ctx.sessions.get(session.id)).toBeUndefined()
        expect(close).not.toHaveBeenCalled()
      },
    })
    await owner
    expect(created).not.toHaveBeenCalled()
    await owner.dispose()
    expect(closes).toEqual([id('detached-persisted')])
    await ctx.fiber.dispose()
  })

  it('validates the explicit header id and requires a mounted provider', async () => {
    const ctx = new Context()
    await expect(createDetachedSession(ctx, { id: id('detached-missing') }))
      .rejects.toThrow('createDetachedSession requires ctx.sessionData mounted in the calling test setup')
    await ctx.use(MemorySessionDataService)
    await expect(createDetachedSession(ctx, { id: id('detached-other'), header: buildSessionHeader(id('detached-header')) }))
      .rejects.toThrow('session header id "detached-header" does not match session id "detached-other"')
    const projected = await createDetachedSession(ctx, { id: id('detached-projected'), projections: [editProjection] })
    const source = projected.append('user/message', prompt('original text'), { surfaceOp: 'append' })
    projected.append('testkit/message-edit', { seq: source.seq, text: 'projected text' })
    expect(projected.deriveMessages()[0]?.content).toEqual([{ type: 'text', text: 'projected text' }])
    await ctx.fiber.dispose()
  })
})

describe('createLiveSession', () => {
  it('publishes a Session through the Memory provider mounted by the test and accepts appends', async () => {
    const ctx = await storeContext()
    const sessionId = id('live-empty')
    const created: SessionInterface[] = []
    const appended: Array<[SessionId, SessionEvent]> = []
    ctx.on('session/created', (session) => {
      created.push(session)
      expect(ctx.sessions.get(session.id)).toBe(session)
      expect(() => session.append('turn/start', { turn: 9 })).toThrow('cannot append before session/created completes')
    })
    ctx.on('session/event', (session, event) => { appended.push([session.id, event]) })

    const session = await createLiveSession(ctx, { id: sessionId })

    expect(ctx.get('sessionData')).toBeInstanceOf(MemorySessionDataService)
    expect(created).toEqual([session])
    expect(ctx.sessions.get(sessionId)).toBe(session)
    expect(ctx.sessions.list()).toEqual([session])
    expect(session.header).toEqual({
      version: SESSION_FORMAT_VERSION,
      id: sessionId,
      createdAt: session.header.createdAt,
      isSeeded: false,
    })
    expect(session.seq).toBe(0)
    expect(appended).toEqual([])

    const opened = session.append('turn/start', { turn: 1 })
    expect(opened.seq).toBe(SessionSeq(0))
    expect(appended).toEqual([[sessionId, opened]])
    expect(session.seq).toBe(1)
  })

  it('publishes seeded history with metadata and applies Store message projections', async () => {
    const ctx = await storeContext()
    const registrations = ctx.sessions.registerMessageProjection(editProjection)
    expect(ctx.sessions.messageProjections).toEqual([editProjection])

    const sessionId = id('live-projected')
    const session = await createLiveSession(ctx, { id: sessionId, meta: { cwd: '/workspace/live', agentPreset: 'reviewer' } })
    expect(session.header).toMatchObject({ id: sessionId, cwd: '/workspace/live', agentPreset: 'reviewer', isSeeded: false })
    const original = prompt('original text')
    const source = session.append('user/message', original, { surfaceOp: 'append' })
    session.append('testkit/message-edit', { seq: source.seq, text: 'projected text' })
    expect(session.deriveMessages()[0]?.content).toEqual([{ type: 'text', text: 'projected text' }])
    expect((await session.readEvents())[0]?.data).toEqual(original)

    const history = await session.readEvents()
    const replayedId = id('live-replayed')
    const replayed = await createLiveSession(ctx, { id: replayedId, seed: history, meta: { cwd: '/workspace/live' } })
    expect(replayed.header).toMatchObject({ id: replayedId, cwd: '/workspace/live', isSeeded: false })
    expect((await replayed.readEvents()).map(event => event.type)).toEqual(['user/message', 'testkit/message-edit', 'session/end-seed'])
    expect(replayed.deriveMessages()[0]?.content).toEqual([{ type: 'text', text: 'projected text' }])
    expect(ctx.sessions.list()).toEqual([session, replayed])

    await registrations()
    expect(ctx.sessions.messageProjections).toEqual([])
  })

  it('marks the inherited cut of a seeded live child', async () => {
    const ctx = await storeContext()
    const childId = id('live-fork-child')
    const session = await createLiveSession(ctx, {
      id: childId,
      seed: completedTurn(),
      meta: { isSeeded: true },
      inheritedEventCount: SessionLogOffset(2),
    })

    const stored = await session.readEvents()
    expect(stored.map(event => event.type)).toEqual(['turn/start', 'turn/end', 'session/end-seed'])
    expect(stored[2]?.data).toEqual({ inherited: true })
    expect(session.header.isSeeded).toBe(true)
    expect(session.inheritedEventCount).toBe(2)
    expect(session.firstLiveSeq).toBe(2)
    expect(session.firstLifecycleSeq).toBe(2)
    expect(session.isOwnSeq(SessionSeq(2))).toBe(true)
  })

  it('keeps a Memory provider the test already mounted', async () => {
    const ctx = track(new Context())
    await ctx.use(SessionStore)
    await ctx.use(MemorySessionDataService)
    const mountedFibers = ctx[Context.components].get(MemorySessionDataService)?.fibers.size
    expect(mountedFibers).toBe(1)

    const session = await createLiveSession(ctx, { id: id('live-existing-provider') })

    expect(Object.getPrototypeOf(ctx.get('sessionData'))).toBe(MemorySessionDataService.prototype)
    expect(ctx[Context.components].get(MemorySessionDataService)?.fibers.size).toBe(mountedFibers)
    expect(ctx.sessions.get(session.id)).toBe(session)
  })

  it('keeps the persisted SessionData provider mounted by the AgentLoop prerequisites', async () => {
    const ctx = track(new Context())
    await mountAgentLoopTestDependencies(ctx)
    expect(Object.getPrototypeOf(ctx.get('sessionData'))).toBe(PersistedSessionDataService.prototype)

    const session = await createLiveSession(ctx, { id: id('live-persisted-in-memory') })

    expect(Object.getPrototypeOf(ctx.get('sessionData'))).toBe(PersistedSessionDataService.prototype)
    expect(session.seq).toBe(0)
    session.append('turn/start', { turn: 1 })
    expect(session.seq).toBe(1)
    expect(ctx.sessions.get(session.id)).toBe(session)
  })

  it('rejects a calling Context without a mounted SessionStore', async () => {
    const ctx = track(new Context())
    await expect(createLiveSession(ctx, { id: id('live-no-store') }))
      .rejects.toThrow('createLiveSession requires a calling Context with a mounted SessionStore (ctx.sessions)')
    expect(ctx.get('sessions')).toBeUndefined()
    expect(ctx.get('sessionData')).toBeUndefined()
  })

  it('rejects a calling Context without a mounted sessionData provider and leaves it unchanged', async () => {
    const ctx = track(new Context())
    await ctx.use(SessionStore)
    expect(ctx.get('sessionData')).toBeUndefined()

    await expect(createLiveSession(ctx, { id: id('live-no-data-service') }))
      .rejects.toThrow('createLiveSession requires ctx.sessionData; mount MemorySessionDataService in the calling test setup')

    expect(ctx.get('sessionData')).toBeUndefined()
    expect(ctx[Context.components].get(MemorySessionDataService)?.fibers.size ?? 0).toBe(0)
    expect(ctx.sessions.list()).toEqual([])
  })

  it('uses caller-supplied strongly named ids and never generates a session-<n> name', async () => {
    const ctx = await storeContext()
    const first = await createLiveSession(ctx, { id: id('named-first') })
    const second = await createLiveSession(ctx, { id: id('named-second') })
    expect([first.id, second.id]).toEqual(['named-first', 'named-second'])

    const other = await storeContext()
    const concurrent = await Promise.all([
      createLiveSession(other, { id: id('concurrent-a') }),
      createLiveSession(other, { id: id('concurrent-b') }),
      createLiveSession(other, { id: id('concurrent-c') }),
    ])
    expect(concurrent.map(session => session.id)).toEqual(['concurrent-a', 'concurrent-b', 'concurrent-c'])
  })

  it('flushes before publication, closes the data before detaching, and is owned by the calling fiber', async () => {
    const ctx = await storeContext()
    const order: string[] = []
    const flush = vi.spyOn(ArraySessionData.prototype, 'flush').mockImplementation(async function (this: ArraySessionData) {
      order.push(`flush:${this.snapshotEvents().map(event => event.type).join(',')}`)
    })
    const close = vi.spyOn(ArraySessionData.prototype, 'close').mockImplementation(async () => { order.push('close') })
    ctx.on('session/created', (session) => { order.push(`created:${session.seq}`) })
    ctx.on('session/event', (_session, event) => { order.push(`event:${event.type}`) })
    ctx.on('session/disposed', (session) => {
      order.push(`disposed:${session.seq}:${String(ctx.sessions.get(session.id) === undefined)}`)
    })

    const sessionId = id('live-owned')
    const owned: { session?: SessionInterface } = {}
    const owner = ctx.use({
      inject: ['sessions'],
      async apply(owner: Context) { owned.session = await createLiveSession(owner, { id: sessionId, seed: completedTurn() }) },
    })
    await owner
    const session = owned.session
    if (session === undefined) throw new Error('the owning plugin did not create a Session')

    expect((await session.readEvents()).map(event => event.type)).toEqual(['turn/start', 'turn/end', 'session/end-seed'])
    session.append('turn/start', { turn: 2 })
    expect(order).toEqual(['flush:turn/start,turn/end,session/end-seed', 'created:3', 'event:turn/start'])
    expect(flush).toHaveBeenCalledTimes(1)
    expect(close).not.toHaveBeenCalled()
    expect(ctx.sessions.get(sessionId)).toBe(session)

    await owner.dispose()
    expect(order).toEqual(['flush:turn/start,turn/end,session/end-seed', 'created:3', 'event:turn/start', 'close', 'disposed:4:true'])
    expect(close).toHaveBeenCalledTimes(1)
    expect(ctx.sessions.get(sessionId)).toBeUndefined()
    expect(ctx.sessions.list()).toEqual([])
    expect(() => session.append('turn/start', { turn: 3 })).toThrow('cannot append outside a SessionStore')

    const next = await createLiveSession(ctx, { id: id('live-after-owner') })
    expect(ctx.sessions.list()).toEqual([next])
  })

  it('detaches on fiber unload even when the provider close rejects', async () => {
    const ctx = await storeContext()
    const sessionId = id('live-close-failure')
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const created: SessionInterface[] = []
    const disposed: SessionInterface[] = []
    ctx.on('session/created', session => created.push(session))
    ctx.on('session/disposed', session => disposed.push(session))
    const owner = ctx.use({
      inject: ['sessions'],
      async apply(owner: Context) { await createLiveSession(owner, { id: sessionId }) },
    })
    await owner
    expect(ctx.sessions.get(sessionId)).toBe(created[0])
    vi.spyOn(ArraySessionData.prototype, 'close').mockRejectedValueOnce(new Error('provider close failed'))

    await owner.dispose()

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('closing data for session "live-close-failure" failed: Error: provider close failed'))
    expect(disposed).toEqual(created)
    expect(ctx.sessions.get(sessionId)).toBeUndefined()
    expect(ctx.sessions.list()).toEqual([])
  })

  it('waits for an in-flight flush on unload and rejects without publishing to the disposed Store', async () => {
    const ctx = await storeContext()
    const store = ctx.sessions
    const sessionId = id('live-unload-during-flush')
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const originalFlush = ArraySessionData.prototype.flush.bind(ArraySessionData.prototype)
    const flush = vi.spyOn(ArraySessionData.prototype, 'flush').mockImplementationOnce(async function (this: ArraySessionData) {
      entered.resolve(undefined)
      await release.promise
      await originalFlush.call(this)
    })
    const close = vi.spyOn(ArraySessionData.prototype, 'close')
    const events: string[] = []
    ctx.on('session/created', session => events.push(`created:${session.id}`))
    ctx.on('session/event', (_session, event) => events.push(`event:${event.type}`))
    ctx.on('session/disposed', session => events.push(`disposed:${session.id}`))

    const rejected = createLiveSession(ctx, { id: sessionId }).then(
      () => undefined,
      (error: unknown) => error,
    )
    await entered.promise
    let disposalFinished = false
    const disposing = ctx.fiber.dispose().then(() => { disposalFinished = true })
    expect(await Promise.race([
      disposing.then(() => 'disposed' as const),
      new Promise<'pending'>((resolve) => { setTimeout(() => { resolve('pending') }, 20) }),
    ])).toBe('pending')
    expect(disposalFinished).toBe(false)
    expect(close).not.toHaveBeenCalled()

    release.resolve(undefined)
    const error = await rejected
    expect(error).toBeInstanceOf(Error)
    if (error instanceof Error) expect(error.message).toContain('unloaded before publication')
    await disposing
    expect(flush).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
    expect(events).toEqual([])
    expect(store.get(sessionId)).toBeUndefined()
    expect(store.list()).toEqual([])
  })

  it('publishes for an owner disposed during loading and releases the Session when it unloads', async () => {
    const ctx = await storeContext()
    const sessionId = id('live-unload-during-create')
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const create = vi.spyOn(MemorySessionDataService.prototype, 'create').mockImplementationOnce(async function (
      this: MemorySessionDataService, ...args: Parameters<MemorySessionDataService['create']>
    ) {
      entered.resolve(undefined)
      await release.promise
      // The inherited `create` runs on the mounted provider, which creates data on its own context.
      return await SessionDataService.prototype.create.apply(this, args)
    })
    const close = vi.spyOn(ArraySessionData.prototype, 'close')
    const events: string[] = []
    ctx.on('session/created', session => events.push(`created:${session.id}`))
    ctx.on('session/event', (_session, event) => events.push(`event:${event.type}`))
    const ownerStarted = Promise.withResolvers<Context>()
    const published = Promise.withResolvers<undefined>()

    const loading = ctx.use({
      name: 'pending-live-fixture-owner',
      inject: ['sessions'],
      async apply(owner: Context) {
        ownerStarted.resolve(owner)
        await createLiveSession(owner, { id: sessionId })
        published.resolve(undefined)
      },
    })
    const owner = await ownerStarted.promise
    await entered.promise
    let disposalFinished = false
    const disposing = owner.fiber.dispose().then(() => { disposalFinished = true })
    expect(await Promise.race([
      disposing.then(() => 'disposed' as const),
      new Promise<'pending'>((resolve) => { setTimeout(() => { resolve('pending') }, 20) }),
    ])).toBe('pending')
    expect(disposalFinished).toBe(false)

    release.resolve(undefined)
    // A disposal requested during loading leaves the owner live until loading finishes, so publication proceeds.
    await published.promise
    await disposing
    expect(await loading.settle()).toMatchObject({ state: FiberState.DISPOSED })
    expect(create).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
    expect(events).toEqual([`created:${sessionId}`])
    expect(ctx.sessions.get(sessionId)).toBeUndefined()
    expect(ctx.sessions.list()).toEqual([])
  })

  it('rejects a duplicate id and releases the unused data', async () => {
    const ctx = await storeContext()
    const sessionId = id('live-duplicate')
    const original = await createLiveSession(ctx, { id: sessionId })
    const created: SessionId[] = []
    ctx.on('session/created', session => created.push(session.id))
    const close = vi.spyOn(ArraySessionData.prototype, 'close')

    await expect(createLiveSession(ctx, { id: sessionId })).rejects.toThrow(`session "${sessionId}" already exists`)
    expect(close).toHaveBeenCalledTimes(1)
    expect(created).toEqual([])
    expect(ctx.sessions.get(sessionId)).toBe(original)
    expect(ctx.sessions.list()).toEqual([original])

    close.mockRejectedValueOnce(new Error('provider close failed'))
    await expect(createLiveSession(ctx, { id: sessionId })).rejects.toThrow(`session "${sessionId}" already exists`)
    expect(close).toHaveBeenCalledTimes(2)
    expect(created).toEqual([])
    expect(ctx.sessions.list()).toEqual([original])
  })

  it('releases data when the provider cannot flush the buffered prefix', async () => {
    const ctx = await storeContext()
    const sessionId = id('live-flush-failure')
    const created: SessionId[] = []
    const disposed: SessionId[] = []
    ctx.on('session/created', session => created.push(session.id))
    ctx.on('session/disposed', session => disposed.push(session.id))
    const close = vi.spyOn(ArraySessionData.prototype, 'close')
    vi.spyOn(ArraySessionData.prototype, 'flush').mockRejectedValueOnce(new Error('provider flush failed'))

    await expect(createLiveSession(ctx, { id: sessionId, seed: completedTurn() })).rejects.toThrow('provider flush failed')

    expect(close).toHaveBeenCalledTimes(1)
    expect(created).toEqual([])
    expect(disposed).toEqual([])
    expect(ctx.sessions.get(sessionId)).toBeUndefined()
    expect(ctx.sessions.list()).toEqual([])

    const next = await createLiveSession(ctx, { id: sessionId })
    expect(ctx.sessions.list()).toEqual([next])
  })

  it('settles data close before rejecting a failed creation', async () => {
    const ctx = await storeContext()
    const sessionId = id('live-flush-failure-deferred-close')
    const closing = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const order: string[] = []
    const close = vi.spyOn(ArraySessionData.prototype, 'close').mockImplementationOnce(async () => {
      order.push('close:start')
      closing.resolve(undefined)
      await release.promise
      order.push('close:end')
    })
    vi.spyOn(ArraySessionData.prototype, 'flush').mockRejectedValueOnce(new Error('provider flush failed'))

    const rejected = createLiveSession(ctx, { id: sessionId, seed: completedTurn() }).then(
      () => undefined,
      (error: unknown) => {
        order.push('caller-rejected')
        return error
      },
    )
    await closing.promise
    expect(order).toEqual(['close:start'])
    let settlement
    try {
      settlement = await Promise.race([
        rejected.then(() => 'settled' as const),
        new Promise<'pending'>((resolve) => { setTimeout(() => { resolve('pending') }, 20) }),
      ])
    } finally {
      release.resolve(undefined)
    }
    expect(settlement).toBe('pending')

    const error = await rejected
    expect(error).toBeInstanceOf(Error)
    if (error instanceof Error) expect(error.message).toBe('provider flush failed')
    expect(order).toEqual(['close:start', 'close:end', 'caller-rejected'])
    expect(close).toHaveBeenCalledTimes(1)
    expect(ctx.sessions.get(sessionId)).toBeUndefined()
    expect(ctx.sessions.list()).toEqual([])
  })

  it('propagates provider creation failures without acquiring data or a Store entry', async () => {
    const ctx = await storeContext()
    const close = vi.spyOn(ArraySessionData.prototype, 'close')
    const created: SessionId[] = []
    ctx.on('session/created', session => created.push(session.id))

    await expect(createLiveSession(ctx, { id: id('live-invalid-seed'), seed: [{ type: 'turn/start', seq: SessionSeq(5), time: 1, data: { turn: 1 } }] }))
      .rejects.toThrow('seed event at index 0 has seq 5 (expected 0); seed must be contiguous from 0')
    await expect(createLiveSession(ctx, { id: id('live-invalid-meta'), meta: { cwd: 'relative/path' } })).rejects.toThrow('absolute path')

    expect(close).not.toHaveBeenCalled()
    expect(created).toEqual([])
    expect(ctx.sessions.list()).toEqual([])
    expect(ctx.get('sessionData')).toBeInstanceOf(MemorySessionDataService)
  })

  it('releases data when Store preparation cannot replay the log', async () => {
    const ctx = await storeContext()
    const sessionId = id('live-missing-projection')
    const created: SessionId[] = []
    ctx.on('session/created', session => created.push(session.id))
    const close = vi.spyOn(ArraySessionData.prototype, 'close')

    await expect(createLiveSession(ctx, { id: sessionId, seed: [requiredProjectionEvent()] })).rejects.toThrow('requires a message projection')

    expect(close).toHaveBeenCalledTimes(1)
    expect(created).toEqual([])
    expect(ctx.sessions.get(sessionId)).toBeUndefined()
    expect(ctx.sessions.list()).toEqual([])
  })

  it('rolls back entry and releases data when a creation listener throws', async () => {
    const ctx = await storeContext()
    const sessionId = id('live-vetoed')
    const created: SessionInterface[] = []
    const disposed: SessionInterface[] = []
    const events: SessionEvent[] = []
    ctx.on('session/created', (session) => {
      created.push(session)
      if (session.id === sessionId) throw new Error('creation observer failed')
    })
    ctx.on('session/disposed', session => disposed.push(session))
    ctx.on('session/event', (_session, event) => events.push(event))
    const close = vi.spyOn(ArraySessionData.prototype, 'close')

    await expect(createLiveSession(ctx, { id: sessionId, seed: completedTurn() })).rejects.toThrow('creation observer failed')

    expect(created.map(session => session.id)).toEqual([sessionId])
    expect(disposed.map(session => session.id)).toEqual([sessionId])
    expect(disposed[0]).toBe(created[0])
    const rolled = created[0]
    if (rolled === undefined) throw new Error('the creation listener did not observe the Session')
    expect((await rolled.readEvents()).map(event => event.type)).toEqual(['turn/start', 'turn/end', 'session/end-seed'])
    expect(() => rolled.append('turn/start', { turn: 2 })).toThrow('cannot append outside a SessionStore')
    expect(events).toEqual([])
    expect(close).toHaveBeenCalledTimes(1)
    expect(ctx.sessions.get(sessionId)).toBeUndefined()
    expect(ctx.sessions.list()).toEqual([])

    const live = await createLiveSession(ctx, { id: id('live-after-veto') })
    expect(ctx.sessions.list()).toEqual([live])
  })
})

describe('replaySessionFixture', () => {
  const optionsOf = (
    decoded: { header: SessionHeader; events: readonly SessionEvent[] },
    eventState: ReplaySessionFixtureOptions['eventState'],
  ): ReplaySessionFixtureOptions => ({
    id: decoded.header.id,
    header: decoded.header,
    events: decoded.events,
    inheritedEventCount: SessionLogOffset(0),
    eventState,
  })

  it('requires the calling Context to mount MemorySessionDataService', () => {
    const bare = track(new Context())
    const { header } = decodedLog(id('replay-no-provider'))
    expect(() => replaySessionFixture(bare, { id: header.id, header, events: [], inheritedEventCount: SessionLogOffset(0), eventState: 'detached' }))
      .toThrow('replaySessionFixture requires ctx.sessionData mounted as MemorySessionDataService in the calling test setup')
    expect(bare.get('sessionData')).toBeUndefined()
  })

  it('restores a detached decoded log, adopts its events without copying, and appends the resume marker', async () => {
    const sessionId = id('replay-detached')
    const { header, events } = decodedLog(sessionId)
    const session = replaySessionFixture(memory, optionsOf({ header, events }, 'detached'))

    expect(session).toBeInstanceOf(Session)
    expect(session.id).toBe(sessionId)
    expect(session.header).toBe(header)
    expect(Object.isFrozen(header)).toBe(true)
    expect(session.inheritedEventCount).toBe(0)
    expect(session.firstLiveSeq).toBe(3)
    expect(session.firstLifecycleSeq).toBe(3)
    expect(session.seq).toBe(4)

    const stored = await session.readEvents()
    expect(stored.map(event => event.type)).toEqual(['turn/start', 'user/message', 'turn/end', 'session/end-seed'])
    for (const [index, event] of events.entries()) expect(stored[index]).toBe(event)
    expect(Object.isFrozen(events[0])).toBe(false)
    expect(stored[3]?.type).toBe('session/end-seed')
    expect(stored[3]?.seq).toBe(SessionSeq(3))
    expect(typeof stored[3]?.time).toBe('number')
    expect(stored[3]?.data).toEqual({})
    expect(Object.isFrozen(stored[3])).toBe(true)
    expect(session.surface.nodes).toEqual([SessionSeq(1)])
    const [derived] = session.deriveMessages()
    expect(derived?.role).toBe('user')
    expect(derived?.content).toEqual([{ type: 'text', text: 'hello' }])
  })

  it('adopts a shared-frozen decoded log without copying it', async () => {
    const sessionId = id('replay-shared-frozen')
    const { header, events } = decodedLog(sessionId)
    deepFreeze(header)
    deepFreeze(events)
    const session = replaySessionFixture(memory, optionsOf({ header, events }, 'shared-frozen'))

    expect(session.header).toBe(header)
    const stored = await session.readEvents()
    expect(stored).toHaveLength(4)
    for (const [index, event] of events.entries()) expect(stored[index]).toBe(event)
    expect(Object.isFrozen(stored[0])).toBe(true)
    expect(session.deriveMessages()[0]?.content).toEqual([{ type: 'text', text: 'hello' }])
  })

  it('appends the resume marker to an empty decoded log', async () => {
    const sessionId = id('replay-empty')
    const session = replaySessionFixture(memory, {
      id: sessionId,
      header: decodedHeader(sessionId),
      events: [],
      inheritedEventCount: SessionLogOffset(0),
      eventState: 'detached',
    })

    const [marker] = await session.readEvents()
    expect(marker?.type).toBe('session/end-seed')
    expect(marker?.seq).toBe(SessionSeq(0))
    expect(typeof marker?.time).toBe('number')
    expect(marker?.data).toEqual({})
    expect(session.firstLiveSeq).toBe(0)
    expect(session.firstLifecycleSeq).toBe(0)
    expect(session.seq).toBe(1)
    expect(session.deriveMessages()).toEqual([])
  })

  it('keeps a durable resume marker instead of appending another', async () => {
    const sessionId = id('replay-resumed')
    const events = [...completedTurn(), { type: 'session/end-seed', seq: SessionSeq(2), time: 3, data: {} } satisfies SessionEvent]
    const session = replaySessionFixture(memory, {
      id: sessionId,
      header: decodedHeader(sessionId),
      events,
      inheritedEventCount: SessionLogOffset(0),
      eventState: 'detached',
    })

    const stored = await session.readEvents()
    expect(stored).toHaveLength(3)
    expect(stored[2]).toBe(events[2])
    expect(session.firstLiveSeq).toBe(3)
    expect(session.firstLifecycleSeq).toBe(3)
    expect(session.seq).toBe(3)
  })

  it('retains the durable inherited marker and the decoded fork cut', async () => {
    const childId = id('replay-fork-child')
    const events: SessionEvent[] = [
      ...completedTurn(),
      { type: 'session/end-seed', seq: SessionSeq(2), time: 3, data: { inherited: true } },
      { type: 'turn/start', seq: SessionSeq(3), time: 4, data: { turn: 2 } },
    ]
    const session = replaySessionFixture(memory, {
      id: childId,
      header: decodedHeader(childId, true),
      events,
      inheritedEventCount: SessionLogOffset(2),
      eventState: 'detached',
    })

    const stored = await session.readEvents()
    expect(stored.map(event => event.type)).toEqual(['turn/start', 'turn/end', 'session/end-seed', 'turn/start', 'session/end-seed'])
    expect(stored[2]).toBe(events[2])
    expect(stored[2]?.data).toEqual({ inherited: true })
    expect(stored[4]?.data).toEqual({})
    expect(session.inheritedEventCount).toBe(2)
    expect(session.firstLiveSeq).toBe(4)
    expect(session.firstLifecycleSeq).toBe(4)
    expect(session.isOwnSeq(SessionSeq(1))).toBe(false)
    expect(session.isOwnSeq(SessionSeq(2))).toBe(true)
    expect(session.isOwnSeq(SessionSeq(4))).toBe(true)
  })

  it('keeps the inherited marker as the final boundary of a child without own events', async () => {
    const childId = id('replay-fork-prefix-only')
    const events: SessionEvent[] = [
      ...completedTurn(),
      { type: 'session/end-seed', seq: SessionSeq(2), time: 3, data: { inherited: true } },
    ]
    const session = replaySessionFixture(memory, {
      id: childId,
      header: decodedHeader(childId, true),
      events,
      inheritedEventCount: SessionLogOffset(2),
      eventState: 'detached',
    })

    expect((await session.readEvents()).map(event => event.type)).toEqual(['turn/start', 'turn/end', 'session/end-seed'])
    expect(session.firstLiveSeq).toBe(3)
    expect(session.firstLifecycleSeq).toBe(3)
    expect(session.seq).toBe(3)
  })

  it('applies supplied projections to decoded plugin-owned events', async () => {
    const sessionId = id('replay-projected')
    const original = prompt('original text')
    const events: SessionEvent[] = [
      { type: 'user/message', seq: SessionSeq(0), time: 1, data: original, surfaceOp: 'append' },
      { type: 'testkit/message-edit', seq: SessionSeq(1), time: 2, data: { seq: SessionSeq(0), text: 'projected text' } },
    ]
    const session = replaySessionFixture(memory, {
      id: sessionId,
      header: decodedHeader(sessionId),
      events,
      inheritedEventCount: SessionLogOffset(0),
      eventState: 'detached',
      projections: [editProjection],
    })

    expect(session.deriveMessages()[0]?.content).toEqual([{ type: 'text', text: 'projected text' }])
    expect(session.surface.contentGeneration).toBe(1)
    expect((await session.readEvents())[0]?.data).toEqual(original)
  })

  it('surfaces header, envelope, sequence, inherited-cut, and surface validation failures', () => {
    const sessionId = id('replay-invalid')

    const mismatch = decodedLog(sessionId)
    expect(() => replaySessionFixture(memory, { ...optionsOf(mismatch, 'detached'), id: id('other') }))
      .toThrow('session header id "replay-invalid" does not match session id "other"')

    const gapped: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 10, data: { turn: 1 } },
      { type: 'turn/end', seq: SessionSeq(7), time: 12, data: { turn: 1, reason: { kind: 'completed' } } },
    ]
    expect(() => replaySessionFixture(memory, {
      id: sessionId, header: decodedHeader(sessionId), events: gapped, inheritedEventCount: SessionLogOffset(0), eventState: 'detached',
    })).toThrow('seed event at index 1 has seq 7 (expected 1); seed must be contiguous from 0')

    const nameless = { ...prompt('no identity'), id: '' } as UserMessage
    const malformed: SessionEvent[] = [{ type: 'user/message', seq: SessionSeq(0), time: 10, data: nameless, surfaceOp: 'append' }]
    expect(() => replaySessionFixture(memory, {
      id: sessionId, header: decodedHeader(sessionId), events: malformed, inheritedEventCount: SessionLogOffset(0), eventState: 'detached',
    })).toThrow('lacks an identified message')

    expect(() => replaySessionFixture(memory, {
      id: sessionId, header: decodedHeader(sessionId), events: [], inheritedEventCount: SessionLogOffset(1), eventState: 'detached',
    })).toThrow('unseeded session inherited event count must be 0')

    const misplaced: SessionEvent[] = [{
      type: 'user/message', seq: SessionSeq(0), time: 10, data: prompt('replaced'), surfaceOp: { op: 'replace', startSeq: SessionSeq(0), endSeq: SessionSeq(0) }, sourceEventSeqs: [SessionSeq(0)],
    }]
    expect(() => replaySessionFixture(memory, {
      id: sessionId, header: decodedHeader(sessionId), events: misplaced, inheritedEventCount: SessionLogOffset(0), eventState: 'detached',
    })).toThrow('invalid seed event at index 0: surface replace at seq 0: startSeq and endSeq must reference earlier events')
  })

  it('refuses a decoded event that requires a missing message projection', () => {
    const sessionId = id('replay-required-projection')
    expect(() => replaySessionFixture(memory, {
      id: sessionId,
      header: decodedHeader(sessionId),
      events: [requiredProjectionEvent()],
      inheritedEventCount: SessionLogOffset(0),
      eventState: 'detached',
    })).toThrow('requires a message projection')
  })

  it('replays without a Store or session events and keeps appends in memory', async () => {
    const ctx = await storeContext()
    const observed: string[] = []
    ctx.on('session/created', session => observed.push(`created:${session.id}`))
    ctx.on('session/event', (_session, event) => observed.push(`event:${event.type}`))
    ctx.on('session/disposed', session => observed.push(`disposed:${session.id}`))
    const enter = vi.spyOn(SessionStore.prototype, 'enter')
    const announce = vi.spyOn(SessionStore.prototype, 'announce')
    const sessionId = id('replay-unpublished')
    const { header, events } = decodedLog(sessionId)

    const session = replaySessionFixture(memory, optionsOf({ header, events }, 'detached'))
    const appended = session.append('turn/start', { turn: 2 })
    expect(appended.seq).toBe(SessionSeq(4))
    expect(await session.readEvents(SessionLogOffset(4), SessionLogOffset(5))).toEqual([appended])
    expect(session.deriveMessages()).toHaveLength(1)

    expect(observed).toEqual([])
    expect(enter).not.toHaveBeenCalled()
    expect(announce).not.toHaveBeenCalled()
    expect(ctx.sessions.get(sessionId)).toBeUndefined()
    expect(ctx.sessions.list()).toEqual([])
  })
})
