/**
 * Persisted SessionData: creation, opens, read-only and writable instances, handle ownership, and forks.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, FiberState } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { buildSessionHeader, checkSessionLog, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import { SESSION_DATA_CORRUPT, SESSION_DATA_READONLY, SESSION_DATA_SERVICE_UNAVAILABLE } from '@deepseek-ai/dsh-session-data'
import type { SessionStateDefinition } from '@deepseek-ai/dsh-session-data'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import type { SessionHandle, SessionHandleReadResult } from '@deepseek-ai/dsh-session-persistence'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Mock } from 'vitest'
import { z } from 'zod'
import { PersistedSessionData, ReadonlyPersistedSessionData } from '@deepseek-ai/dsh-session-data-persisted/src/data.ts'
import PersistedSessionDataService from '../src/index.ts'

const id = (raw: string): SessionId => brandString<SessionId>(raw)
const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

function turn(seq: number, closed = true): SessionEvent[] {
  const start: SessionEvent = { type: 'turn/start', seq: SessionSeq(seq), time: seq, data: { turn: 1 } }
  if (!closed) return [start]
  return [start, { type: 'turn/end', seq: SessionSeq(seq + 1), time: seq + 1, data: { turn: 1, reason: { kind: 'completed' } } }]
}

interface StubHandle extends SessionHandle {
  readonly appended: SessionEvent[][]
  readonly read: Mock<SessionHandle['read']>
  readonly append: Mock<SessionHandle['append']>
  readonly close: Mock<SessionHandle['close']>
}

function stubHandle(header: SessionHeader, read: () => Promise<SessionHandleReadResult>, inheritedEventCount = 0): StubHandle {
  const appended: SessionEvent[][] = []
  return {
    id: header.id,
    header,
    inheritedEventCount: SessionLogOffset(inheritedEventCount),
    access: 'write',
    appended,
    read: vi.fn(read),
    append: vi.fn((events: readonly SessionEvent[]) => { appended.push([...events]); return Promise.resolve() }),
    flush: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => Promise.resolve()),
    [Symbol.asyncDispose]: () => Promise.resolve(),
  }
}

/** A context over the store, without the persisted service. */
async function context(persistence?: Record<string, unknown>): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.use(SessionStore)
  if (persistence !== undefined) ctx.provide('sessionPersistence', persistence as never)
  return ctx
}

/** Persisted service of `context(persistence)`. */
async function service(persistence?: Record<string, unknown>): Promise<{ ctx: Context; data: PersistedSessionDataService }> {
  const ctx = await context(persistence)
  await ctx.use(PersistedSessionDataService)
  return { ctx, data: ctx.sessionData as PersistedSessionDataService }
}

/** A bare persisted `sessionData` service on a context without a store, for data constructed by hand. */
function bareService(): PersistedSessionDataService {
  const ctx = new Context()
  contexts.push(ctx)
  return new PersistedSessionDataService(ctx)
}

/** Writable or read-only persisted data over `events`, bound to the persisted `sessionData` service of `ctx`, created bare if absent. */
function persistedData(
  kind: 'writable' | 'read-only', ctx: Context, raw: string, events: SessionEvent[] = turn(0), stored = events.length,
): ReadonlyPersistedSessionData {
  const service = ctx.get('sessionData') ?? new PersistedSessionDataService(ctx)
  const log = checkSessionLog(id(raw), undefined, events, undefined, 'snapshot')
  return kind === 'writable'
    ? new PersistedSessionData(log, service)
    : new ReadonlyPersistedSessionData(log, service, { persistedEventCount: SessionLogOffset(stored) })
}

const kinds = ['writable', 'read-only'] as const

async function jsonlRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-data-persisted-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

describe('create', () => {
  it('returns persisted data without a handle when no persistence backend is mounted', async () => {
    const { data } = await service()
    const created = await data.create(buildSessionHeader(id('memory-only')), { seed: turn(0) })
    expect(created).toBeInstanceOf(PersistedSessionData)
    expect(created.seq).toBe(2)
    expect([created.isEmpty, created.readonlyView().isEmpty]).toEqual([false, false])
    await expect(created.flush()).resolves.toBeUndefined()
    created.append(turn(2))
    await expect(created.flush()).resolves.toBeUndefined()
    await expect(created.close()).resolves.toBeUndefined()
    await expect(created.close()).resolves.toBeUndefined()
    expect(created.seq).toBe(4)
    const child = await created.fork(id('memory-only-child'), { at: SessionSeq(1) })
    expect(child).toBeInstanceOf(PersistedSessionData)
    expect(child.header.isSeeded).toBe(true)
  })

  it('creates storage without the seed and stores it on flush', async () => {
    const header = buildSessionHeader(id('seeded-create'))
    const handle = stubHandle(header, () => Promise.reject(new Error('unused')))
    const create = vi.fn(() => Promise.resolve(handle))
    const { data } = await service({ create })
    const created = await data.create(header, { seed: turn(0) })
    expect(create).toHaveBeenCalledExactlyOnceWith(created.header, { inheritedEventCount: 0 })
    expect(handle.appended).toEqual([])
    await created.flush()
    expect(handle.appended.map(events => events.map(event => event.seq))).toEqual([[0, 1]])
    await created.flush()
    expect(handle.appended).toHaveLength(1)
    created.append(turn(2))
    await created.flush()
    expect(handle.appended.map(events => events.map(event => event.seq))).toEqual([[0, 1], [2, 3]])
  })

  it('still returns data bound to itself when it unloads while storage creates the handle', async () => {
    const header = buildSessionHeader(id('create-during-unload'))
    const handle = stubHandle(header, () => Promise.reject(new Error('unused')))
    const creating = Promise.withResolvers<typeof handle>()
    const { ctx, data } = await service({ create: () => creating.promise })
    const pending = data.create(header, { seed: turn(0) })
    // The refusal precedes the write; what storage created afterwards is handed to the caller, never left behind.
    await ctx.fiber.dispose()
    creating.resolve(handle)
    const created = await pending
    expect(created).toBeInstanceOf(PersistedSessionData)
    expect(handle.close).not.toHaveBeenCalled()
    await created.flush()
    expect(handle.appended.map(events => events.map(event => event.seq))).toEqual([[0, 1]])
    await created.close()
    expect(handle.close).toHaveBeenCalledOnce()
  })

  it('skips storage for already cancelled creation and write opens', async () => {
    const create = vi.fn()
    const open = vi.fn()
    const { data } = await service({ create, open })
    const signal = AbortSignal.abort('stopped')
    const header = buildSessionHeader(id('cancelled'))
    await expect(data.create(header, { signal })).rejects.toBe('stopped')
    await expect(data.create(header.id, {}, { signal })).rejects.toBe('stopped')
    await expect(data.open(header.id, { mode: 'write', signal })).rejects.toBe('stopped')
    expect(create).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
  })

  it('closes a writer even if the provider cancels before returning its promise', async () => {
    const header = buildSessionHeader(id('sync-cancel'))
    const handle = stubHandle(header, () => Promise.reject(new Error('unused')))
    const caller = new AbortController()
    const { data } = await service({ create: () => {
      caller.abort('cancelled during create')
      return Promise.resolve(handle)
    } })
    await expect(data.create(header, { signal: caller.signal })).rejects.toBe(caller.signal.reason)
    await expect.poll(() => handle.close.mock.calls.length).toBe(1)
  })

  it('validates the complete marked fork log, hands storage the events after the parent prefix, and forwards cancellation', async () => {
    const header = buildSessionHeader(id('fork-create'), { isSeeded: true })
    const handle = stubHandle(header, () => Promise.reject(new Error('unused')))
    const create = vi.fn(() => Promise.resolve(handle))
    const { data } = await service({ create })
    const signal = new AbortController().signal
    const created = await data.create(header, {
      seed: turn(0), inheritedEventCount: SessionLogOffset(2), parentSource: { sessionId: id('parent'), endSeq: SessionLogOffset(2) }, signal,
    })
    expect(created.snapshotEvents().map(event => event.type)).toEqual(['turn/start', 'turn/end', 'session/end-seed'])
    expect(create).toHaveBeenCalledExactlyOnceWith(created.header, {
      inheritedEventCount: 2,
      parentSource: { sessionId: 'parent', endSeq: 2, continuation: created.snapshotEvents().slice(2) },
      signal,
    })
    await created.flush()
    expect(handle.appended).toEqual([])
  })

  it('rejects an invalid seed or fork log before creating storage', async () => {
    const create = vi.fn()
    const { data } = await service({ create })
    await expect(data.create(buildSessionHeader(id('gap')), { seed: [{ ...turn(0)[0]!, seq: SessionSeq(4) }] })).rejects.toThrow('seed must be contiguous')
    const surfaceless = [{ type: 'fixture/unknown', seq: SessionSeq(0), time: 0, data: {}, surfaceOp: 'append' }] as never
    await expect(data.create(buildSessionHeader(id('fork-invalid'), { isSeeded: true }), {
      seed: surfaceless, inheritedEventCount: SessionLogOffset(1), parentSource: { sessionId: id('parent'), endSeq: SessionLogOffset(1) },
    })).rejects.toThrow()
    expect(create).not.toHaveBeenCalled()
  })
})

describe('open for writing', () => {
  it.each(['write', 'read'] as const)('refuses a %s open once unloaded, before opening a handle', async (mode) => {
    const open = vi.fn()
    const { ctx, data } = await service({ open })
    await ctx.fiber.dispose()
    const opening = mode === 'write' ? data.open(id('unresolved'), { mode: 'write' }) : data.open(id('unresolved'), { mode: 'read' })
    await expect(opening).rejects.toMatchObject({
      code: SESSION_DATA_SERVICE_UNAVAILABLE,
      message: 'session "unresolved" data needs a live "sessionData" service; this one has unloaded',
    })
    expect(open).not.toHaveBeenCalled()
  })

  it('reports a missing backend as SessionPersistenceNotFoundError and preserves a stored absence unchanged', async () => {
    const { data } = await service()
    const absent = data.open(id('absent'), { mode: 'write' })
    await expect(absent).rejects.toBeInstanceOf(SessionPersistenceNotFoundError)
    await expect(absent).rejects.toThrow('session "absent" not found')
    const missing = new SessionPersistenceNotFoundError(id('absent'))
    const stored = await service({ open: vi.fn(() => Promise.reject(missing)) })
    await expect(stored.data.open(id('absent'), { mode: 'write' })).rejects.toBe(missing)
  })

  it('passes other backend rejections through unchanged', async () => {
    const failure = { reason: 'not an Error' }
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- The backend rejection is passed through as thrown.
    const { data } = await service({ open: vi.fn(() => Promise.reject(failure)) })
    await expect(data.open(id('broken'), { mode: 'write' })).rejects.toBe(failure)
  })

  it('stores interrupted-turn closers before returning data that owns the handle', async () => {
    const header = buildSessionHeader(id('interrupted'))
    const handle = stubHandle(header, () => Promise.resolve({ eventState: 'detached', events: turn(0, false) }))
    const open = vi.fn(() => Promise.resolve(handle))
    const { data } = await service({ open })
    const signal = new AbortController().signal
    const opened = await data.open(id('interrupted'), { mode: 'write', signal })
    expect(open).toHaveBeenCalledExactlyOnceWith('interrupted', 'write', { signal })
    expect(handle.read).toHaveBeenCalledExactlyOnceWith(0, undefined, { signal })
    expect(opened).toBeInstanceOf(PersistedSessionData)
    expect(handle.appended).toHaveLength(1)
    expect(opened.seq).toBe(1 + handle.appended[0]!.length)
    await opened.flush()
    expect(handle.appended).toHaveLength(1)
    await opened.close()
    await opened.close()
    expect(handle.close).toHaveBeenCalledOnce()
  })

  it('stops waiting for a cancelled write open and reports failure to close the late handle', async () => {
    const header = buildSessionHeader(id('late-open'))
    const handle = stubHandle(header, () => Promise.reject(new Error('unexpected read')))
    handle.close.mockRejectedValueOnce(new Error('close failed'))
    const opening = Promise.withResolvers<SessionHandle>()
    const { ctx, data } = await service({ open: () => opening.promise })
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    const caller = new AbortController()
    const pending = data.open(header.id, { mode: 'write', signal: caller.signal })
    caller.abort(new Error('cancelled'))
    try {
      await expect(pending).rejects.toBe(caller.signal.reason)
      expect(handle.close).not.toHaveBeenCalled()
    } finally {
      opening.resolve(handle)
    }
    await expect.poll(() => warn.mock.calls.flat().join(' ')).toMatch(/"late-open".*close failed/)
    expect(handle.close).toHaveBeenCalledOnce()
    expect(handle.read).not.toHaveBeenCalled()
  })

  it('releases the handle and keeps the open failure when reading fails', async () => {
    const header = buildSessionHeader(id('unreadable'))
    const failure = new Error('read failed')
    const handle = stubHandle(header, () => Promise.reject(failure))
    handle.close.mockRejectedValue(new Error('close failed'))
    const { data } = await service({ open: vi.fn(() => Promise.resolve(handle)) })
    await expect(data.open(id('unreadable'), { mode: 'write' })).rejects.toBe(failure)
    expect(handle.read).toHaveBeenCalledWith(0, undefined, {})
    expect(handle.close).toHaveBeenCalledOnce()
  })

  it('rejects a read that completes after cancellation', async () => {
    const header = buildSessionHeader(id('cancelled-read'))
    const controller = new AbortController()
    const handle = stubHandle(header, () => {
      controller.abort(new Error('cancelled'))
      return Promise.resolve({ eventState: 'detached', events: [] })
    })
    const { data } = await service({ open: vi.fn(() => Promise.resolve(handle)) })
    await expect(data.open(id('cancelled-read'), { mode: 'write', signal: controller.signal })).rejects.toThrow('cancelled')
    expect(handle.close).toHaveBeenCalledOnce()
  })
})

describe('open for reading', () => {
  it('releases the read handle and keeps closers in memory', async () => {
    const header = buildSessionHeader(id('cold'))
    const handle = stubHandle(header, () => Promise.resolve({ eventState: 'detached', events: turn(0, false) }))
    const open = vi.fn(() => Promise.resolve(handle))
    const { data } = await service({ open })
    const signal = new AbortController().signal
    const opened = await data.open(id('cold'), { mode: 'read', signal })
    expect(open).toHaveBeenCalledExactlyOnceWith('cold', 'read', { signal })
    expect(handle.read).toHaveBeenCalledExactlyOnceWith(0, undefined, { signal })
    expect(handle.close).toHaveBeenCalledOnce()
    expect(handle.appended).toEqual([])
    if (!(opened instanceof ReadonlyPersistedSessionData)) throw new Error('a read open returns persisted data')
    expect(opened).not.toBeInstanceOf(PersistedSessionData)
    expect(opened.persistedEventCount).toBe(1)
    const repaired = opened.seq
    expect(repaired).toBeGreaterThan(1)
    expect(() => { opened.append(turn(repaired)) }).toThrow(expect.objectContaining({
      code: SESSION_DATA_READONLY, message: 'session "cold" data is read-only',
    }))
    expect(opened.seq).toBe(repaired)
    expect(opened.readonlyView()).toBe(opened)
    expect(opened.readonlyView().seq).toBe(repaired)
    expect(opened.isEmpty).toBe(false)
    // A reader owns no handle: flush and close leave storage untouched.
    await opened.flush()
    await opened.close()
    expect(handle.appended).toEqual([])
    expect(handle.close).toHaveBeenCalledOnce()
  })

  it('seeds the opened data from the rows the projection cache accepts for it, and only on a read open', async () => {
    const header = buildSessionHeader(id('cold-seeded'))
    const events = [...turn(0), ...turn(2)]
    const handle = stubHandle(header, () => Promise.resolve({ eventState: 'detached', events }))
    const { ctx, data } = await service({ open: () => Promise.resolve(handle) })
    const apply = vi.fn((state: number, _event: SessionEvent) => state + 1)
    await data.register({ key: 'eventCount', init: () => 0, apply, stateVersion: 1, stateSchema: z.number() })
    const checkpointRowsFor = vi.fn(() => ({ eventCount: { ver: 1, seq: SessionSeq(1), val: 50 } }))
    ctx.provide('sessionProjectionCache', { checkpointRowsFor } as never)
    const opened = await data.open(id('cold-seeded'), { mode: 'read' })
    expect(checkpointRowsFor).toHaveBeenCalledExactlyOnceWith(opened)
    // Seeded at seq 1 and folded to the log end during the open: only the two later events fold on top of the row.
    expect(apply.mock.calls.map(([, event]) => event.seq)).toEqual([2, 3])
    expect(opened.getState('eventCount')).toEqual({ value: 52, meta: { seq: 3, stateVersion: 1, registered: true, error: false } })
    expect(apply).toHaveBeenCalledTimes(2)
    // A write open never seeds: it folds from init, on the first read.
    const writable = await data.open(id('cold-seeded'), { mode: 'write' })
    expect(checkpointRowsFor).toHaveBeenCalledOnce()
    expect(apply).toHaveBeenCalledTimes(2)
    expect(writable.getState('eventCount')?.value).toBe(4)
    await writable.close()
  })

  it('leaves keys without a row to fold on their first read, also without a cache record', async () => {
    const header = buildSessionHeader(id('cold-settled'))
    const handle = stubHandle(header, () => Promise.resolve({ eventState: 'detached', events: [...turn(0), ...turn(2)] }))
    const { ctx, data } = await service({ open: () => Promise.resolve(handle) })
    const countApply = vi.fn((state: number, _event: SessionEvent) => state + 1)
    await data.register({ key: 'eventCount', init: () => 0, apply: countApply })
    await data.register({ key: 'turnCount', init: () => 0, apply: (state: number, event) => event.type === 'turn/start' ? state + 1 : state })
    ctx.provide('sessionProjectionCache', { checkpointRowsFor: () => undefined } as never)
    const opened = await data.open(id('cold-settled'), { mode: 'read' })
    expect(countApply).not.toHaveBeenCalled()
    const snapshot = opened.getStates(['eventCount', 'turnCount'])
    expect(snapshot).toEqual({
      asOfSeq: 3,
      states: { eventCount: 4, turnCount: 2 },
      meta: {
        eventCount: { seq: 3, stateVersion: undefined, registered: true, error: false },
        turnCount: { seq: 3, stateVersion: undefined, registered: true, error: false },
      },
    })
    expect(countApply).toHaveBeenCalledTimes(4)
  })

  it('drops a cache row its key cannot fold through the log and refolds that key from init', async () => {
    const header = buildSessionHeader(id('cold-bad-row'))
    const events = [...turn(0), ...turn(2)]
    const handle = stubHandle(header, () => Promise.resolve({ eventState: 'detached', events }))
    const { ctx, data } = await service({ open: () => Promise.resolve(handle) })
    // A claim-style state: the row claims turn 7, which the log's next turn/start (turn 1) contradicts.
    const claimApply = vi.fn((state: { turn: number | null }, event: SessionEvent) => {
      if (event.type !== 'turn/start') return state
      if (state.turn !== null && event.data.turn < state.turn) throw new Error(`turn ${String(event.data.turn)} precedes claimed turn ${String(state.turn)}`)
      return { turn: event.data.turn }
    })
    const claimSchema = z.object({ turn: z.number().nullable() })
    await data.register({ key: 'claim', init: () => ({ turn: null }), apply: claimApply, stateVersion: 1, stateSchema: claimSchema })
    const countApply = vi.fn((state: number, _event: SessionEvent) => state + 1)
    await data.register({ key: 'eventCount', init: () => 0, apply: countApply, stateVersion: 1, stateSchema: z.number() })
    ctx.provide('sessionProjectionCache', { checkpointRowsFor: () => ({
      claim: { ver: 1, seq: SessionSeq(1), val: { turn: 7 } },
      eventCount: { ver: 1, seq: SessionSeq(1), val: 50 },
    }) } as never)
    const opened = await data.open(id('cold-bad-row'), { mode: 'read' })
    // The open validated both rows: the claim row failed at seq 2 and was dropped; the count row folded to the end.
    expect(claimApply.mock.calls.map(([, event]) => event.seq)).toEqual([2])
    expect(countApply.mock.calls.map(([, event]) => event.seq)).toEqual([2, 3])
    // The claim key folds from init on its first read; the count key serves its validated cell.
    expect(opened.getState('claim')).toEqual({ value: { turn: 1 }, meta: { seq: 3, stateVersion: 1, registered: true, error: false } })
    expect(opened.getState('eventCount')).toEqual({ value: 52, meta: { seq: 3, stateVersion: 1, registered: true, error: false } })
    expect(claimApply.mock.calls.map(([, event]) => event.seq)).toEqual([2, 0, 1, 2, 3])
  })

  it('opens a log a registered key cannot fold even from init, and reports the failure on that key\'s read', async () => {
    const header = buildSessionHeader(id('cold-bad-log'))
    const handle = stubHandle(header, () => Promise.resolve({ eventState: 'detached', events: turn(0) }))
    const { ctx, data } = await service({ open: () => Promise.resolve(handle) })
    const failure = new Error('cannot fold')
    await data.register({ key: 'broken', init: () => 0, apply: () => { throw failure }, stateVersion: 1, stateSchema: z.number() })
    await data.register({ key: 'eventCount', init: () => 0, apply: state => state + 1 })
    const checkpointRowsFor = vi.fn(() => ({ broken: { ver: 1, seq: SessionSeq(0), val: 9 } }))
    ctx.provide('sessionProjectionCache', { checkpointRowsFor } as never)
    // The row does not fold through the log, so it is dropped; the key folds from init on its read,
    // fails at the first event, and serves its init state beside the failure. Other keys read normally.
    const opened = await data.open(id('cold-bad-log'), { mode: 'read' })
    expect(opened.getState('broken')).toEqual({
      value: 0, meta: { seq: -1, stateVersion: 1, registered: true, error: true }, error: failure,
    })
    const snapshot = opened.getStates(['broken', 'eventCount'])
    expect(snapshot.states).toEqual({ broken: 0, eventCount: 2 })
    expect(snapshot.error).toBe(failure)
    // Without a row the open is the same: nothing folds until a read.
    checkpointRowsFor.mockReturnValue(undefined as never)
    const again = await data.open(id('cold-bad-log'), { mode: 'read' })
    expect(again.getState('broken')?.meta).toEqual({ seq: -1, stateVersion: 1, registered: true, error: true })
  })

  it('decodes a header\'s stored rows without opening the log, forwarding the key selection and format option', async () => {
    const { ctx, data } = await service()
    await data.register({ key: 'eventCount', init: () => 0, apply: state => state + 1, stateVersion: 1, stateSchema: z.number() })
    await data.register({ key: 'title', init: () => null, apply: state => state, stateVersion: 1, stateSchema: z.string().nullable() })
    const header = buildSessionHeader(id('cached-rows'))
    // Without a cache the provider serves nothing.
    expect(data.getStatesFromCache(header)).toBeUndefined()
    const rows = {
      eventCount: { ver: 1, seq: SessionSeq(4), val: 5 },
      title: { ver: 1, seq: SessionSeq(2), val: 'stored' },
      stale: { ver: 1, seq: SessionSeq(4), val: 'unregistered' },
    }
    const checkpointRowsForHeader = vi.fn((meta: SessionHeader, options?: { acceptLowerFormatVersion?: boolean }) =>
      meta.id === header.id && options?.acceptLowerFormatVersion !== true ? rows : undefined)
    ctx.provide('sessionProjectionCache', { checkpointRowsForHeader } as never)
    expect(data.getStatesFromCache(header)).toEqual({
      asOfSeq: 2,
      states: { eventCount: 5, title: 'stored' },
      meta: {
        eventCount: { seq: 4, stateVersion: 1, registered: true, error: false },
        title: { seq: 2, stateVersion: 1, registered: true, error: false },
      },
    })
    expect(data.getStatesFromCache(header, ['eventCount'])).toEqual({
      asOfSeq: 4, states: { eventCount: 5 }, meta: { eventCount: { seq: 4, stateVersion: 1, registered: true, error: false } },
    })
    expect(data.getStatesFromCache(header, ['title'], { acceptLowerFormatVersion: true })).toBeUndefined()
    expect(checkpointRowsForHeader).toHaveBeenLastCalledWith(header, { acceptLowerFormatVersion: true })
    expect(data.getStatesFromCache(buildSessionHeader(id('other')))).toBeUndefined()
  })

  it('reports the read failure when reading and releasing both fail', async () => {
    const header = buildSessionHeader(id('cold-unreadable'))
    const failure = new Error('read failed')
    const handle = stubHandle(header, () => Promise.reject(failure))
    handle.close.mockRejectedValue(new Error('close failed'))
    const { data } = await service({ open: vi.fn(() => Promise.resolve(handle)) })
    await expect(data.open(id('cold-unreadable'), { mode: 'read' })).rejects.toBe(failure)
    expect(handle.read).toHaveBeenCalledWith(0, undefined, undefined)
    expect(handle.close).toHaveBeenCalledOnce()
  })

  it('reports a close failure after a successful read without returning data', async () => {
    const header = buildSessionHeader(id('cold-close-failure'))
    const handle = stubHandle(header, () => Promise.resolve({ eventState: 'detached', events: turn(0) }))
    const failure = new Error('close failed')
    handle.close.mockRejectedValue(failure)
    const { data } = await service({ open: vi.fn(() => Promise.resolve(handle)) })
    await expect(data.open(header.id, { mode: 'read' })).rejects.toBe(failure)
    expect(handle.close).toHaveBeenCalledOnce()
    expect(handle.appended).toEqual([])
  })

  it('reports a stored log that fails validation as SESSION_DATA_CORRUPT', async () => {
    const header = buildSessionHeader(id('cold-corrupt'))
    const gap = [{ ...turn(0)[0]!, seq: SessionSeq(2) }]
    const handle = stubHandle(header, () => Promise.resolve({ eventState: 'detached', events: gap }))
    const { data } = await service({ open: vi.fn(() => Promise.resolve(handle)) })
    const rejected = data.open(id('cold-corrupt'), { mode: 'read' })
    await expect(rejected).rejects.toMatchObject({ code: SESSION_DATA_CORRUPT, cause: expect.any(Error) as Error })
    await expect(rejected).rejects.toThrow('seq 2')
  })

  it('reports a non-Error validation failure as SESSION_DATA_CORRUPT', async () => {
    const header = buildSessionHeader(id('cold-thrown'))
    const handle = stubHandle(header, () => Promise.resolve({ eventState: 'detached', events: turn(0) }))
    const ctx = new Context()
    contexts.push(ctx)
    // Message interpreters come from the store; one that throws a non-Error value fails validation.
    ctx.provide('sessions', { get messageProjections() { throw 'interpreters unavailable' } } as never)
    ctx.provide('sessionPersistence', { open: vi.fn(() => Promise.resolve(handle)) } as never)
    await ctx.use(PersistedSessionDataService)
    await expect(ctx.sessionData.open(id('cold-thrown'), { mode: 'read' })).rejects.toMatchObject({
      code: SESSION_DATA_CORRUPT, message: 'unknown error', cause: 'interpreters unavailable',
    })
  })
})

describe('PersistedSessionData', () => {
  it('runs flush and close in call order and keeps later operations after a failure', async () => {
    const header = buildSessionHeader(id('serial'))
    const handle = stubHandle(header, () => Promise.reject(new Error('unused')))
    const order: string[] = []
    const appendGate = Promise.withResolvers<undefined>()
    handle.append.mockImplementationOnce(async () => {
      order.push('append-start')
      await appendGate.promise
      order.push('append-end')
      throw new Error('append failed')
    })
    handle.close.mockImplementation(() => { order.push('close'); return Promise.resolve() })
    const data = new PersistedSessionData({ header, inheritedEventCount: SessionLogOffset(0), events: turn(0) }, bareService(), { handle })
    const flushed = data.flush()
    const closed = data.close()
    await Promise.resolve()
    appendGate.resolve(undefined)
    await expect(flushed).rejects.toThrow('append failed')
    await closed
    expect(order).toEqual(['append-start', 'append-end', 'close'])
    expect(data.close()).toBe(closed)
  })

  it('stores only the suffix after the count its handle already stores', async () => {
    const header = buildSessionHeader(id('stored-count'))
    const handle = stubHandle(header, () => Promise.reject(new Error('unused')))
    const log = { header, inheritedEventCount: SessionLogOffset(0), events: [...turn(0), ...turn(2)] }
    const data = new PersistedSessionData(log, bareService(), { handle, storedCount: 2 })
    expect(data.persistedEventCount).toBeUndefined()
    await data.flush()
    expect(handle.appended.map(events => events.map(event => event.seq))).toEqual([[2, 3]])
  })
})

describe('ReadonlyPersistedSessionData', () => {
  it('rejects an append and leaves its log unchanged', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const data = persistedData('read-only', ctx, 'read-only')
    expect(() => { data.append(turn(2)) }).toThrow(expect.objectContaining({
      name: 'HarnessError', code: SESSION_DATA_READONLY, message: 'session "read-only" data is read-only',
    }))
    expect(data.seq).toBe(2)
    expect(data.persistedEventCount).toBe(2)
    await expect(data.flush()).resolves.toBeUndefined()
    await expect(data.close()).resolves.toBeUndefined()
  })

  it('becomes writable through the writable flag alone, with the same handle ownership', async () => {
    /** The read-only class with only its flag overridden, as `PersistedSessionData` is. */
    class FlagOnlyWritableData extends ReadonlyPersistedSessionData {
      protected override get writable(): boolean {
        return true
      }
    }
    const stored = async (Data: typeof ReadonlyPersistedSessionData, raw: string): Promise<number[][]> => {
      const header = buildSessionHeader(id(raw))
      const handle = stubHandle(header, () => Promise.reject(new Error('unused')))
      const data = new Data({ header, inheritedEventCount: SessionLogOffset(0), events: turn(0) }, bareService(), { handle })
      data.append(turn(2))
      await data.flush()
      data.append(turn(4))
      await data.flush()
      await data.close()
      await data.close()
      expect(handle.close).toHaveBeenCalledOnce()
      return handle.appended.map(events => events.map(event => event.seq))
    }
    expect(new PersistedSessionData(checkSessionLog(id('persisted'), undefined, undefined, undefined, 'snapshot'), bareService())).toBeInstanceOf(ReadonlyPersistedSessionData)
    expect(await stored(FlagOnlyWritableData, 'flag-only')).toEqual([[0, 1, 2, 3], [4, 5]])
    expect(await stored(PersistedSessionData, 'writable')).toEqual([[0, 1, 2, 3], [4, 5]])
  })
})

describe('fork', () => {
  const open = [...turn(0), ...turn(2, false)]

  it('inherits the source cwd unless meta overrides it', async () => {
    const { data } = await service()
    const sourceId = id('fork-meta-source')
    const source = await data.create(buildSessionHeader(sourceId, {
      cwd: '/source',
      parentSession: id('source-parent'),
      origin: 'side',
    }), { seed: turn(0) })
    const inherited = await source.fork(id('fork-meta-child'), { at: SessionSeq(1) })
    expect(inherited.header).toMatchObject({ cwd: '/source', isSeeded: true })
    expect(inherited.header.parentSession).toBeUndefined()
    expect(inherited.header.origin).toBeUndefined()
    const overridden = await source.fork(id('fork-meta-override'), { at: SessionSeq(1), meta: { cwd: '/child' } })
    expect(overridden.header).toMatchObject({ cwd: '/child', isSeeded: true })
    await inherited.close()
    await overridden.close()
    await source.close()
  })

  it.each(kinds)('creates a seeded child of %s data through the sessionData service of its context', async (kind) => {
    const { ctx, data: persistedService } = await service()
    const create = vi.spyOn(persistedService, 'create')
    const source = persistedData(kind, ctx, `fork-source-${kind}`, open)
    const child = await source.readonlyView().fork(id(`fork-child-${kind}`), { at: SessionSeq(1), meta: { cwd: '/child', agentPreset: 'minimal' } })
    expect(create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: `fork-child-${kind}`, isSeeded: true, cwd: '/child', agentPreset: 'minimal' }),
      { seed: expect.any(Array) as SessionEvent[], inheritedEventCount: 2, parentSource: { sessionId: `fork-source-${kind}`, endSeq: 2 } },
    )
    expect(child).toBeInstanceOf(PersistedSessionData)
    expect(child.snapshotEvents().map(event => event.type)).toEqual(['turn/start', 'turn/end', 'session/end-seed'])
    expect(child.inheritedEventCount).toBe(2)
    expect(source.seq).toBe(3)
  })

  it('closes a turn left open at a stored fork point with the shared prefix ending there', async () => {
    const { ctx, data: persistedService } = await service()
    const create = vi.spyOn(persistedService, 'create')
    const child = await persistedData('read-only', ctx, 'fork-cold', open, 3).fork(id('fork-open'), { at: SessionSeq(2) })
    expect(create.mock.calls[0]?.[1]).toMatchObject({ inheritedEventCount: 3, parentSource: { sessionId: 'fork-cold', endSeq: 3 } })
    expect(child.snapshotEvents().slice(3).map(event => event.type)).toContain('turn/end')
  })

  it('rejects a fork point that read-only data holds only in memory before creating storage', async () => {
    const { ctx, data: persistedService } = await service()
    const create = vi.spyOn(persistedService, 'create')
    // The stored log ends before the fork point: the event at seq 2 exists in memory only.
    await expect(persistedData('read-only', ctx, 'fork-repaired', open, 2).fork(id('fork-repair-child'), { at: SessionSeq(2) })).rejects.toMatchObject({
      name: 'SessionForkError', code: 'INVALID_BOUNDARY', message: 'fork boundary 2 is not stored in session "fork-repaired" (last stored seq: 1)',
    })
    expect(create).not.toHaveBeenCalled()
  })

  it.each(kinds)('rejects a fork point outside %s data before creating storage', async (kind) => {
    const { ctx, data: persistedService } = await service()
    const create = vi.spyOn(persistedService, 'create')
    await expect(persistedData(kind, ctx, 'fork-bounds', open).fork(id('beyond'), { at: SessionSeq(9) })).rejects.toMatchObject({
      name: 'SessionForkError', code: 'INVALID_BOUNDARY', message: 'fork boundary 9 does not exist in session "fork-bounds" (last seq: 2)',
    })
    await expect(persistedData(kind, ctx, 'fork-empty', []).fork(id('none'), { at: SessionSeq(0) })).rejects.toMatchObject({
      name: 'SessionForkError', code: 'INVALID_BOUNDARY', message: 'fork boundary 0 does not exist in session "fork-empty" (last seq: none)',
    })
    expect(create).not.toHaveBeenCalled()
  })

})

describe('with the JSONL backend', () => {
  it('releases the write handle on close so the Session reopens for writing, while views stay readable', async () => {
    const { ctx, data } = await service()
    await ctx.use(JsonlPersistence, { root: await jsonlRoot(), compression: 'none' })
    const created = await data.create(buildSessionHeader(id('reopen')), { seed: turn(0) })
    await created.flush()
    const view = created.readonlyView()
    await created.close()
    expect(await view.readEvents()).toHaveLength(2)
    const reopened = await data.open(id('reopen'), { mode: 'write' })
    expect(reopened.snapshotEvents().map(event => event.seq)).toEqual([0, 1])
    await reopened.close()
  })

  it('resolves the persistence backend in its own domain at each call, including after a reload', async () => {
    const { ctx, data } = await service()
    const root = await jsonlRoot()
    const absent = await data.create(buildSessionHeader(id('before-backend')), { seed: turn(0) })
    const first = ctx.use(JsonlPersistence, { root, compression: 'none' })
    await first
    // Data created without a backend owns no handle, so a backend mounted later stores nothing for it.
    await absent.flush()
    await absent.close()
    expect((await ctx.sessionPersistence.list()).map(entry => entry.header.id)).toEqual([])
    const stored = await data.create(buildSessionHeader(id('reloaded')), { seed: turn(0) })
    await stored.flush()
    await stored.close()
    await first.dispose()
    await expect(data.open(id('reloaded'), { mode: 'read' })).rejects.toBeInstanceOf(SessionPersistenceNotFoundError)
    await ctx.use(JsonlPersistence, { root, compression: 'none' })
    const reopened = await data.open(id('reloaded'), { mode: 'read' })
    expect(reopened.persistedEventCount).toBe(2)
  })

  it('refuses to fork data of a reloaded service, while the replacement neither adopts the data nor is reached by it', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.use(SessionStore)
    await ctx.use(JsonlPersistence, { root: await jsonlRoot(), compression: 'none' })
    const firstService = ctx.use(PersistedSessionDataService)
    await firstService
    const first = ctx.sessionData
    const created = await ctx.sessionData.create(buildSessionHeader(id('service-reload')), { seed: turn(0) })
    await created.flush()
    await firstService.dispose()
    const reloaded = ctx.use(PersistedSessionDataService)
    await reloaded
    expect(reloaded.state).toBe(FiberState.ACTIVE)
    expect(ctx.sessionData).not.toBe(first)
    // The data keeps the State Map of the service that created it: a key registered on the
    // replacement never reaches it, while data the replacement creates serves that key.
    const countEvents: SessionStateDefinition<'eventCount', number> = { key: 'eventCount', init: () => 0, apply: state => state + 1 }
    await ctx.sessionData.register(countEvents)
    expect(created.getState('eventCount')).toBeUndefined()
    const fresh = await ctx.sessionData.create(buildSessionHeader(id('service-reload-fresh')), { seed: turn(0) })
    expect(fresh.getState('eventCount')).toEqual({ value: 2, meta: { seq: 1, stateVersion: undefined, registered: true, error: false } })
    await fresh.close()
    // The fork enters through the bound service's `create`, which has expired with its plugin; the replacement is never asked.
    const firstCreate = vi.spyOn(first, 'create')
    const reloadedCreate = vi.spyOn(ctx.sessionData, 'create')
    const persistenceCreate = vi.spyOn(ctx.sessionPersistence, 'create')
    await expect(created.readonlyView().fork(id('service-reload-child'), { at: SessionSeq(1) })).rejects.toMatchObject({
      code: SESSION_DATA_SERVICE_UNAVAILABLE,
      message: 'session "service-reload-child" data needs a live "sessionData" service; this one has unloaded',
    })
    expect(firstCreate).toHaveBeenCalledOnce()
    expect(reloadedCreate).not.toHaveBeenCalled()
    expect(persistenceCreate).not.toHaveBeenCalled()
    expect((await ctx.sessionPersistence.list()).map(entry => entry.header.id)).toEqual(['service-reload'])
    // The replacement opens the stored Session as its own data, which forks through it.
    const reopened = await ctx.sessionData.open(id('service-reload'), { mode: 'read' })
    const child = await reopened.fork(id('service-reload-child'), { at: SessionSeq(1) })
    expect(reloadedCreate).toHaveBeenCalledOnce()
    expect(child).toBeInstanceOf(PersistedSessionData)
    await child.close()
    await created.close()
  })

  it('refuses to fork data of a service whose fiber restarted in place', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.use(SessionStore)
    await ctx.use(JsonlPersistence, { root: await jsonlRoot(), compression: 'none' })
    const fiber = ctx.use(PersistedSessionDataService)
    await fiber
    const first = ctx.sessionData
    const created = await ctx.sessionData.create(buildSessionHeader(id('service-restart')), { seed: turn(0) })
    await created.flush()
    // A restart (the configuration reload path) keeps the fiber and constructs a new service instance on it.
    await fiber.restart()
    expect(fiber.state).toBe(FiberState.ACTIVE)
    expect(ctx.sessionData).not.toBe(first)
    const persistenceCreate = vi.spyOn(ctx.sessionPersistence, 'create')
    await expect(created.fork(id('service-restart-child'), { at: SessionSeq(1) })).rejects.toMatchObject({ code: SESSION_DATA_SERVICE_UNAVAILABLE })
    expect(persistenceCreate).not.toHaveBeenCalled()
    // The restarted instance opens the stored Session as its own data once the expired data released the write handle.
    await created.close()
    const restarted = await ctx.sessionData.open(id('service-restart'), { mode: 'write' })
    const child = await restarted.fork(id('service-restart-child'), { at: SessionSeq(1) })
    expect(child).toBeInstanceOf(PersistedSessionData)
    await child.close()
    await restarted.close()
  })

  it('refuses to fork data of an unloaded service that nothing replaced, before storage is touched', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.use(SessionStore)
    await ctx.use(JsonlPersistence, { root: await jsonlRoot(), compression: 'none' })
    const service = ctx.use(PersistedSessionDataService)
    await service
    const created = await ctx.sessionData.create(buildSessionHeader(id('service-gone')), { seed: turn(0) })
    await created.flush()
    await service.dispose()
    expect(ctx.get('sessionData')).toBeUndefined()
    // The persistence backend is still mounted: without the check the child would be stored by an expired service.
    const persistenceCreate = vi.spyOn(ctx.sessionPersistence, 'create')
    await expect(created.fork(id('service-gone-child'), { at: SessionSeq(1) })).rejects.toMatchObject({
      code: SESSION_DATA_SERVICE_UNAVAILABLE,
      message: 'session "service-gone-child" data needs a live "sessionData" service; this one has unloaded',
    })
    expect(persistenceCreate).not.toHaveBeenCalled()
    expect((await ctx.sessionPersistence.list()).map(entry => entry.header.id)).toEqual(['service-gone'])
    await created.close()
  })

  it('stores nothing for a created Session that closes before any event is written', async () => {
    const { ctx, data } = await service()
    await ctx.use(JsonlPersistence, { root: await jsonlRoot(), compression: 'none' })
    const created = await data.create(buildSessionHeader(id('never-written')))
    expect([created.seq, created.isEmpty, created.readonlyView().isEmpty]).toEqual([0, true, true])
    await created.close()
    expect((await ctx.sessionPersistence.list()).map(entry => entry.header.id)).not.toContain('never-written')
  })
})
