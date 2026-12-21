/** Array-backed Session data and its integration with Session construction. */
import { prepareStoredSession, createLiveSession, createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { Context, symbols } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { buildSessionHeader, checkSessionLog, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { CheckSessionLogResult, Session as SessionInterface, SessionEvent, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import {
  appendInheritedSeedMarker, ArraySessionData, buildForkCreation, ReadonlyArraySessionData, SESSION_DATA_READONLY,
  SESSION_DATA_SERVICE_UNAVAILABLE, SessionDataService,
} from '@deepseek-ai/dsh-session-data'
import type { ReadonlySessionData, SessionData, SessionStateDefinition } from '@deepseek-ai/dsh-session-data'
import SessionStore, { Session } from '@deepseek-ai/dsh-session-store'

const id = (raw: string): SessionId => brandString<SessionId>(raw)

function turn(seq: number, closed = true): SessionEvent[] {
  const start: SessionEvent = { type: 'turn/start', seq: SessionSeq(seq), time: seq, data: { turn: 1 } }
  if (!closed) return [start]
  return [start, { type: 'turn/end', seq: SessionSeq(seq + 1), time: seq + 1, data: { turn: 1, reason: { kind: 'completed' } } }]
}

/** The Memory `sessionData` service that the detached data of this file binds. */
const bound = new MemorySessionDataService(new Context())

function detached(raw: string, events: SessionEvent[] = turn(0), service: SessionDataService = bound): ArraySessionData {
  return new ArraySessionData(checkSessionLog(id(raw), buildSessionHeader(id(raw)), events, undefined, 'snapshot'), service)
}

const countEvents: SessionStateDefinition<'eventCount', number> = {
  key: 'eventCount',
  init: (_header: SessionHeader, _inheritedEventCount: SessionLogOffset) => 0,
  apply: (state, _event) => state + 1,
}

/** A context whose Memory `sessionData` service has `countEvents` registered. */
async function countingContext(): Promise<Context> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(MemorySessionDataService)
  await ctx.sessionData.register(countEvents)
  return ctx
}

/** The registered event count of `data`, read by key. */
function eventCount(data: ReadonlySessionData): number | undefined {
  return data.getState('eventCount')?.value as number | undefined
}

/** Read-only data that reports how many of its events storage holds, as data opened for reading does. */
class StoredReadonlyData extends ReadonlyArraySessionData {
  constructor(log: CheckSessionLogResult, readonly persistedEventCount: SessionLogOffset) {
    super(log, bound)
  }
}

/** Array data that exposes the service it bound at construction. */
class BoundData extends ArraySessionData {
  get boundService(): SessionDataService {
    return this.service
  }
}

/** The service instance behind a Cordis service proxy, which differs per access. */
function original(service: SessionDataService): SessionDataService {
  return (service as SessionDataService & { readonly [symbols.original]?: SessionDataService })[symbols.original] ?? service
}

/** A `sessionData` double with no storage. */
class UnusedDataService extends SessionDataService {
  protected override createData(): Promise<SessionData> {
    return Promise.reject(new Error('not created'))
  }

  open(): Promise<never> {
    return Promise.reject(new Error('not stored'))
  }
}

describe('ArraySessionData', () => {
  it('exposes the checked header, inherited cut, and events without copying them', () => {
    const log = checkSessionLog(id('array-data'), buildSessionHeader(id('array-data'), { isSeeded: true }), turn(0), SessionLogOffset(2), 'snapshot')
    const data: ReadonlySessionData = new ArraySessionData(log, bound)
    expect(data.header).toBe(log.header)
    expect(data.inheritedEventCount).toBe(2)
    expect(data.seq).toBe(2)
    expect(data.isEmpty).toBe(false)
    expect(data.eventAt(SessionSeq(1))).toBe(log.events[1])
    expect(data.eventAt(SessionSeq(2))).toBeUndefined()
    expect(data.persistedEventCount).toBeUndefined()
  })

  it('refuses to create or open once its plugin unloaded, before creating anything', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    const service = ctx.sessionData
    await ctx.fiber.dispose()
    expect(ctx.get('sessionData')).toBeUndefined()
    // The retained instance still answers, but it has expired with its plugin.
    const expired = {
      name: 'HarnessError',
      code: SESSION_DATA_SERVICE_UNAVAILABLE,
      message: 'session "unresolved" data needs a live "sessionData" service; this one has unloaded',
    }
    await expect(service.create(id('unresolved'))).rejects.toMatchObject(expired)
    await expect(service.open(id('unresolved'), { mode: 'read' })).rejects.toMatchObject(expired)
    expect(() => (service as MemorySessionDataService).replayDecodedLog({
      header: buildSessionHeader(id('unresolved')), events: [], inheritedEventCount: SessionLogOffset(0), eventState: 'detached',
    })).toThrow(expect.objectContaining(expired))
  })

  it('expires with an in-place restart of its plugin, while the restarted instance creates', async () => {
    const ctx = new Context()
    const fiber = await ctx.plugin(MemorySessionDataService)
    const first = ctx.sessionData
    await fiber.restart()
    expect(original(ctx.sessionData)).not.toBe(original(first))
    await expect(first.create(id('restarted'))).rejects.toMatchObject({ code: SESSION_DATA_SERVICE_UNAVAILABLE })
    const data = await ctx.sessionData.create(id('restarted'))
    expect(data).toBeInstanceOf(ArraySessionData)
    await ctx.fiber.dispose()
  })

  it('binds the service it is constructed with, and a service mounted later never adopts it', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.sessionData.register(countEvents)
    const service = original(ctx.sessionData)
    const data = new BoundData(checkSessionLog(id('service-unloaded'), undefined, turn(0), undefined, 'snapshot'), ctx.sessionData)
    expect(original(data.boundService)).toBe(service)
    expect(eventCount(data)).toBe(2)
    await ctx.fiber.dispose()
    expect(original(data.boundService)).toBe(service)
    // The unloaded service keeps the released generation's cell readable without advancing it.
    data.append(turn(2))
    expect(data.getState('eventCount')).toEqual({ value: 2, meta: { seq: 1, stateVersion: undefined, registered: false, error: false } })
    const replacement = new Context()
    await replacement.plugin(MemorySessionDataService)
    await replacement.sessionData.register(countEvents)
    const fresh = new BoundData(checkSessionLog(id('service-fresh'), undefined, turn(0), undefined, 'snapshot'), replacement.sessionData)
    expect(original(fresh.boundService)).toBe(original(replacement.sessionData))
    expect(original(fresh.boundService)).not.toBe(service)
    expect(original(data.boundService)).toBe(service)
    expect(fresh.getState('eventCount')?.meta.registered).toBe(true)
    expect(data.getState('eventCount')?.meta.registered).toBe(false)
    await replacement.fiber.dispose()
  })

  it('serves no state while its service has none registered', () => {
    const data = detached('unregistered')
    expect(data.getState('eventCount')).toBeUndefined()
    expect(data.readonlyView().getState('eventCount')).toBeUndefined()
    expect(data.getStates()).toEqual({ asOfSeq: 1, states: {}, meta: {} })
    expect(data.readonlyView().getStates(['eventCount'])).toEqual({ asOfSeq: 1, states: {}, meta: {} })
  })

  it('reports that it holds no event until the first append, also through its view', () => {
    const data = detached('emptiness', [])
    const view = data.readonlyView()
    expect([data.seq, data.isEmpty, view.seq, view.isEmpty]).toEqual([0, true, 0, true])
    data.append(turn(0))
    expect([data.seq, data.isEmpty, view.seq, view.isEmpty]).toEqual([2, false, 2, false])
  })

  it('reuses the full-log snapshot until an append and slices ranges', () => {
    const data = detached('snapshots')
    const full = data.snapshotEvents()
    expect(data.snapshotEvents()).toBe(full)
    expect(Object.isFrozen(full)).toBe(true)
    expect(data.snapshotEvents(SessionLogOffset(1))).toEqual([full[1]])
    data.append(turn(2))
    expect(data.snapshotEvents()).not.toBe(full)
    expect(data.seq).toBe(4)
  })

  it('treats flush and close as no-ops', async () => {
    const data = detached('no-handle')
    await expect(data.flush()).resolves.toBeUndefined()
    await expect(data.close()).resolves.toBeUndefined()
    await expect(data.close()).resolves.toBeUndefined()
  })

  it('rejects forks, which the array data does not implement', async () => {
    const data = detached('no-services')
    await expect(data.fork(id('child'), { at: SessionSeq(1) })).rejects.toMatchObject({
      code: SESSION_DATA_SERVICE_UNAVAILABLE,
      message: 'session "no-services" array data does not implement fork',
    })
    const readonly = new ReadonlyArraySessionData(checkSessionLog(id('no-services-readonly'), undefined, turn(0), undefined, 'snapshot'), bound)
    await expect(readonly.fork(id('child'), { at: SessionSeq(1) })).rejects.toMatchObject({ code: SESSION_DATA_SERVICE_UNAVAILABLE })
  })

  it('rejects an append to a read-only instance and leaves its log and states unchanged', async () => {
    const ctx = await countingContext()
    const readonly = new ReadonlyArraySessionData(checkSessionLog(id('read-only'), undefined, turn(0), undefined, 'snapshot'), ctx.sessionData)
    const full = readonly.snapshotEvents()
    expect(eventCount(readonly)).toBe(2)
    expect(() => { readonly.append(turn(2)) }).toThrow(expect.objectContaining({
      name: 'HarnessError', code: SESSION_DATA_READONLY, message: 'session "read-only" data is read-only',
    }))
    expect(() => { readonly.append([]) }).toThrow(expect.objectContaining({ code: SESSION_DATA_READONLY }))
    expect(readonly.seq).toBe(2)
    expect(readonly.snapshotEvents()).toBe(full)
    expect(eventCount(readonly)).toBe(2)
    expect(readonly.readonlyView().seq).toBe(2)
    expect(readonly.readonlyView()).toBe(readonly)
    await expect(readonly.flush()).resolves.toBeUndefined()
    await expect(readonly.close()).resolves.toBeUndefined()
  })

  it('makes an instance writable through the writable flag alone', async () => {
    /** The read-only class with only its flag overridden, as `ArraySessionData` is. */
    class FlagOnlyWritableData extends ReadonlyArraySessionData {
      protected override get writable(): boolean {
        return true
      }
    }
    const ctx = await countingContext()
    const log = (raw: string): CheckSessionLogResult => checkSessionLog(id(raw), undefined, turn(0), undefined, 'snapshot')
    const flagOnly = new FlagOnlyWritableData(log('flag-only'), ctx.sessionData)
    const writable = new ArraySessionData(log('writable'), ctx.sessionData)
    expect(writable).toBeInstanceOf(ReadonlyArraySessionData)
    for (const data of [flagOnly, writable]) {
      const full = data.snapshotEvents()
      expect(eventCount(data)).toBe(2)
      data.append(turn(2))
      expect(data.seq).toBe(4)
      expect(data.snapshotEvents()).not.toBe(full)
      expect(data.readonlyView().seq).toBe(4)
      expect(eventCount(data)).toBe(4)
      await expect(data.flush()).resolves.toBeUndefined()
      await expect(data.close()).resolves.toBeUndefined()
    }
    expect(flagOnly.snapshotEvents()).toEqual(writable.snapshotEvents())
  })

  it('derives one view that forwards every read to its source', async () => {
    const ctx = await countingContext()
    const data = detached('viewed', turn(0), ctx.sessionData)
    const view = data.readonlyView()
    expect(data.readonlyView()).toBe(view)
    expect(view).not.toBe(data)
    for (const method of ['append', 'flush', 'close', 'readonlyView']) expect(view).not.toHaveProperty(method)
    expect(view.header).toBe(data.header)
    expect([view.inheritedEventCount, view.seq, view.isEmpty]).toEqual([0, 2, false])
    expect(view.eventAt(SessionSeq(1))).toBe(data.eventAt(SessionSeq(1)))
    const full = view.snapshotEvents()
    expect(eventCount(view)).toBe(2)
    expect(eventCount(data)).toBe(2)
    expect(view.getStates(['eventCount'])).toEqual(data.getStates(['eventCount']))
    data.append(turn(2))
    expect(data.readonlyView()).toBe(view)
    expect(view.seq).toBe(4)
    expect(view.eventAt(SessionSeq(3))).toBe(data.eventAt(SessionSeq(3)))
    await data.close()
    const readEvents = vi.spyOn(data, 'readEvents')
    expect(await view.readEvents(SessionLogOffset(2), SessionLogOffset(4))).toEqual(data.snapshotEvents(SessionLogOffset(2)))
    expect(readEvents).toHaveBeenCalledExactlyOnceWith(SessionLogOffset(2), SessionLogOffset(4))
    expect(view.snapshotEvents()).not.toBe(full)
    expect(view.snapshotEvents()).toBe(data.snapshotEvents())
    expect(eventCount(view)).toBe(4)
    expect(eventCount(data)).toBe(4)
    const child = detached('view-child')
    const fork = vi.spyOn(data, 'fork').mockResolvedValue(child)
    const options = { at: SessionSeq(1) }
    expect(await view.fork(id('view-child'), options)).toBe(child)
    expect(fork).toHaveBeenCalledExactlyOnceWith('view-child', options)
  })
})

describe('buildForkCreation', () => {
  const open = [...turn(0), ...turn(2, false)]

  it('builds the seeded child header, the child log, the inherited cut, and the parent source', () => {
    const source = detached('fork-source', open)
    const signal = new AbortController().signal
    const { header, options } = buildForkCreation(source, id('fork-child'), {
      at: SessionSeq(1), meta: { cwd: '/child', agentPreset: 'minimal' }, signal,
    })
    expect(header).toMatchObject({ id: 'fork-child', isSeeded: true, cwd: '/child', agentPreset: 'minimal' })
    expect(options.signal).toBe(signal)
    expect(options).toEqual({
      signal,
      seed: expect.any(Array) as SessionEvent[],
      inheritedEventCount: 2,
      parentSource: { sessionId: 'fork-source', endSeq: 2 },
    })
    expect(options.seed?.slice(0, 2)).toEqual(source.snapshotEvents(SessionLogOffset(0), SessionLogOffset(2)))
    expect(options.seed?.slice(2).map(event => event.type)).toEqual(['session/end-seed'])
  })

  it('inherits only the source cwd unless meta overrides it', () => {
    const sourceId = id('fork-meta-source')
    const source = new ArraySessionData(checkSessionLog(
      sourceId,
      buildSessionHeader(sourceId, {
        cwd: '/source',
        parentSession: id('source-parent'),
        origin: 'side',
        delegationDepth: 2,
        agentPreset: 'source-preset',
      }),
      open,
      undefined,
      'snapshot',
    ), bound)
    const inherited = buildForkCreation(source, id('fork-meta-child'), { at: SessionSeq(1) })
    expect(inherited.header).toMatchObject({ cwd: '/source', isSeeded: true })
    expect(inherited.header.parentSession).toBeUndefined()
    expect(inherited.header.origin).toBeUndefined()
    expect(inherited.header.delegationDepth).toBeUndefined()
    expect(inherited.header.agentPreset).toBeUndefined()
    const overridden = buildForkCreation(source, id('fork-meta-override'), {
      at: SessionSeq(1),
      meta: { cwd: '/child', agentPreset: 'child-preset' },
    })
    expect(overridden.header).toMatchObject({ cwd: '/child', agentPreset: 'child-preset', isSeeded: true })
    expect(overridden.header.parentSession).toBeUndefined()
    const withoutSourceCwd = buildForkCreation(detached('fork-no-cwd', open), id('fork-no-cwd-child'), { at: SessionSeq(1) })
    expect(withoutSourceCwd.header.cwd).toBeUndefined()
  })

  it('closes a turn left open at a stored fork point with the shared prefix ending there', () => {
    const log = checkSessionLog(id('fork-cold'), undefined, open, undefined, 'snapshot')
    const stored = buildForkCreation(new StoredReadonlyData(log, SessionLogOffset(3)), id('fork-open'), { at: SessionSeq(2) })
    expect(stored.options.parentSource).toEqual({ sessionId: 'fork-cold', endSeq: 3 })
    expect(stored.options.inheritedEventCount).toBe(3)
    expect(stored.options.seed?.slice(3).map(event => event.type)).toContain('turn/end')
  })

  it('rejects a fork point that data opened for reading holds only in memory', () => {
    const log = (raw: string): CheckSessionLogResult => checkSessionLog(id(raw), undefined, open, undefined, 'snapshot')
    expect(() => buildForkCreation(new StoredReadonlyData(log('fork-repaired'), SessionLogOffset(2)), id('at-count'), { at: SessionSeq(2) }))
      .toThrow(expect.objectContaining({
        name: 'SessionForkError', code: 'INVALID_BOUNDARY', message: 'fork boundary 2 is not stored in session "fork-repaired" (last stored seq: 1)',
      }))
    expect(() => buildForkCreation(new StoredReadonlyData(log('fork-unstored'), SessionLogOffset(0)), id('nothing-stored'), { at: SessionSeq(0) }))
      .toThrow(expect.objectContaining({
        name: 'SessionForkError', code: 'INVALID_BOUNDARY', message: 'fork boundary 0 is not stored in session "fork-unstored" (last stored seq: none)',
      }))
    // The last stored event is still a fork point.
    const last = buildForkCreation(new StoredReadonlyData(log('fork-last-stored'), SessionLogOffset(2)), id('last-stored'), { at: SessionSeq(1) })
    expect(last.options).toMatchObject({ inheritedEventCount: 2, parentSource: { sessionId: 'fork-last-stored', endSeq: 2 } })
  })

  it('rejects fork points outside the contiguous log', () => {
    expect(() => buildForkCreation(detached('fork-bounds', open), id('beyond'), { at: SessionSeq(9) })).toThrow(expect.objectContaining({
      name: 'SessionForkError', code: 'INVALID_BOUNDARY', message: 'fork boundary 9 does not exist in session "fork-bounds" (last seq: 2)',
    }))
    expect(() => buildForkCreation(detached('fork-empty', []), id('none'), { at: SessionSeq(0) })).toThrow(expect.objectContaining({
      name: 'SessionForkError', code: 'INVALID_BOUNDARY', message: 'fork boundary 0 does not exist in session "fork-empty" (last seq: none)',
    }))
    const events = turn(0)
    const corrupt = new ArraySessionData({ header: buildSessionHeader(id('fork-corrupt')), inheritedEventCount: SessionLogOffset(0), events }, bound)
    events[1] = { ...events[1]!, seq: SessionSeq(7) }
    expect(() => buildForkCreation(corrupt, id('mismatch'), { at: SessionSeq(1) })).toThrow(expect.objectContaining({
      name: 'SessionForkError', code: 'INVALID_BOUNDARY', message: 'fork boundary 1 does not match a contiguous event seq in session "fork-corrupt"',
    }))
  })
})

describe('appendInheritedSeedMarker', () => {
  it('appends one tagged marker at the cut of a seeded log only', () => {
    vi.useFakeTimers({ now: 1234 })
    try {
      const seeded = checkSessionLog(id('seeded'), buildSessionHeader(id('seeded'), { isSeeded: true }), turn(0), SessionLogOffset(2), 'snapshot')
      appendInheritedSeedMarker(seeded)
      expect(seeded.events.at(-1)).toEqual({ type: 'session/end-seed', seq: 2, time: 1234, data: { inherited: true } })
      expect(Object.isFrozen(seeded.events.at(-1))).toBe(true)
      appendInheritedSeedMarker(seeded)
      expect(seeded.events).toHaveLength(3)
      const plain = checkSessionLog(id('plain'), undefined, turn(0), undefined, 'snapshot')
      appendInheritedSeedMarker(plain)
      expect(plain.events).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('Session over SessionData', () => {
  it('creates data from identity and metadata or from a complete header', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    const byMeta = await ctx.sessionData.create(id('created-by-meta'), { cwd: '/work', createdAt: 42 })
    expect(byMeta.header).toEqual(buildSessionHeader(id('created-by-meta'), { cwd: '/work', createdAt: 42 }))
    expect(Object.isFrozen(byMeta.header)).toBe(true)
    const header = buildSessionHeader(id('created-by-header'), { cwd: '/other' })
    const byHeader = await ctx.sessionData.create(header)
    expect(byHeader.header).toEqual(header)
    expect(byHeader.header).not.toBe(header)
    const seeded = await ctx.sessionData.create(id('created-with-options'), undefined, { seed: turn(0) })
    expect(seeded.snapshotEvents().map(event => event.type)).toEqual(['turn/start', 'turn/end'])
  })

  it('reads events, registered state, and views through its data', async () => {
    const ctx = await countingContext()
    const data = detached('session-over-data', turn(0), ctx.sessionData)
    const session = Session.fromData(data, { mode: 'restore' })
    const readEvents = vi.spyOn(data, 'readEvents')
    expect(await session.readEvents(SessionLogOffset(0), SessionLogOffset(2)))
      .toEqual(data.snapshotEvents(SessionLogOffset(0), SessionLogOffset(2)))
    expect(readEvents).toHaveBeenCalledExactlyOnceWith(SessionLogOffset(0), SessionLogOffset(2))
    expect(eventCount(session.readonlyView())).toBe(data.seq)
    expect(session.readonlyView()).toBe(data.readonlyView())
  })

  it('constructs restored data with the store interpreters and rejects a duplicate identity', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    const live = await createLiveSession(ctx, { id: id('store-data') })
    expect(() => prepareStoredSession(ctx, detached('store-data'), { mode: 'create' }))
      .toThrow('session "store-data" already exists')
    const prepared = prepareStoredSession(ctx, detached('store-new'), { mode: 'restore' })
    expect(ctx.sessions.get(prepared.id)).toBeUndefined()
    ctx.effect(function* () {
      yield ctx.sessions.enter(prepared)
      ctx.sessions.announce(prepared)
    })
    expect(ctx.sessions.get(prepared.id)).toBe(prepared)
    expect(prepared.snapshotEvents().at(-1)?.type).toBe('session/end-seed')
    expect(live.id).toBe('store-data')
    await ctx.fiber.dispose()
  })

  it('marks created data only when it holds events and marks restored data even when empty', async () => {
    const marker = (seq: number) => ({ type: 'session/end-seed', seq, data: {} })
    const logOf = (session: SessionInterface) => session.snapshotEvents().map(({ type, seq, data }) => ({ type, seq, data }))
    expect(Session.fromData(detached('create-empty', []), { mode: 'create' }).snapshotEvents()).toEqual([])
    expect(logOf(Session.fromData(detached('create-events'), { mode: 'create' })).slice(2)).toEqual([marker(2)])
    expect(logOf(Session.fromData(detached('restore-empty', []), { mode: 'restore' }))).toEqual([marker(0)])
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    expect(prepareStoredSession(ctx, detached('store-create-empty', []), { mode: 'create' }).snapshotEvents()).toEqual([])
    expect(logOf(prepareStoredSession(ctx, detached('store-create-events'), { mode: 'create' })).slice(2)).toEqual([marker(2)])
    expect(logOf(prepareStoredSession(ctx, detached('store-restore-empty', []), { mode: 'restore' }))).toEqual([marker(0)])
    await ctx.fiber.dispose()
  })

  it('names the abstract service sessionData', () => {
    const ctx = new Context()
    const service = new UnusedDataService(ctx)
    expect(service.name).toBe('sessionData')
    expect(ctx.get('sessionData')).toBeInstanceOf(UnusedDataService)
  })

  it('reads the same half-open ranges and defaults as snapshotEvents', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    const session = await createUnpublishedSession(ctx, { id: id('read-events-ranges') })
    for (let turn = 1; turn <= 3; turn++) session.append('turn/start', { turn })
    for (const [from, to] of [[undefined, undefined], [1, undefined], [0, 2], [2, 2]] as const) {
      const fromSeq = from === undefined ? undefined : SessionLogOffset(from)
      const toSeq = to === undefined ? undefined : SessionLogOffset(to)
      const read = await session.readEvents(fromSeq, toSeq)
      expect(read).toEqual(session.snapshotEvents(fromSeq, toSeq))
      expect(Object.isFrozen(read)).toBe(true)
    }
  })

  it('captures the read range when the call starts', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    const session = await createUnpublishedSession(ctx, { id: id('read-events-capture') })
    session.append('turn/start', { turn: 1 })
    const pending = session.readEvents()
    session.append('turn/start', { turn: 2 })
    expect((await pending).map(event => event.seq)).toEqual([0])
  })
})
