import { memoryContext } from './context.ts'
import { fixtureRestored, fixtureSession } from './fixtures.ts'
import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  SESSION_FORMAT_VERSION,
  type SessionId,
  SessionLogOffset,
  SessionSeq,
  type OptionalSessionSeq,
  type SessionLogOffset as SessionLogOffsetType,
  type SessionHeader,
  type SessionSeq as SessionSeqType,
  type SessionSeqCursor,
} from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'

describe('Session log positions', () => {
  it('admits non-negative safe integers into distinct sequence roles', () => {
    const seq = SessionSeq(3)
    const offset = SessionLogOffset(4)

    expect(seq).toBe(3)
    expect(offset).toBe(4)
    expectTypeOf(seq).toEqualTypeOf<SessionSeqType>()
    expectTypeOf(offset).toEqualTypeOf<SessionLogOffsetType>()
    expectTypeOf(seq).not.toEqualTypeOf<SessionLogOffsetType>()
    expectTypeOf<SessionSeqCursor>().toEqualTypeOf<SessionSeqType | -1>()
    expectTypeOf<OptionalSessionSeq>().toEqualTypeOf<SessionSeqType | null>()
  })

  it.each([-1, -0, 0.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN])(
    'rejects invalid Session sequence positions (%s)',
    (value) => {
      expect(() => SessionSeq(value)).toThrow(/SessionSeq must be a non-negative safe integer/)
      expect(() => SessionLogOffset(value)).toThrow(/SessionLogOffset must be a non-negative safe integer/)
    },
  )

  it('keeps event identities separate from log offsets', async () => {
    const ctx = await memoryContext()
    const session = (await fixtureSession(ctx, brandString<SessionId>('typed-positions')))
    const event = session.append('turn/start', { turn: 1 })

    expect(event.seq).toBe(0)
    expect(session.firstLiveSeq).toBe(0)
    expect(session.seq).toBe(1)
    expectTypeOf(event.seq).toEqualTypeOf<SessionSeqType>()
    expectTypeOf(session.firstLiveSeq).toEqualTypeOf<SessionLogOffsetType>()
    expectTypeOf(session.seq).toEqualTypeOf<SessionLogOffsetType>()
  })

  it('rejects a negative-zero seq at the restored event boundary', async () => {
    const ctx = await memoryContext()
    const id = brandString<SessionId>('negative-zero-event')
    expect(() => fixtureRestored(
      ctx, id,
      [{ type: 'turn/start', seq: -0, time: 1, data: { turn: 1 } }] as never,
      { version: SESSION_FORMAT_VERSION, id, createdAt: 1, isSeeded: false },
      SessionLogOffset(0),
      'detached',
    )).toThrow(/invalid event envelope/)
  })

  it('keeps fork lineage outside the logical header integer fields', async () => {
    const ctx = await memoryContext()
    const source = (await fixtureSession(ctx, brandString<SessionId>('source')))
    source.append('turn/start', { turn: 1 })
    source.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const id = brandString<SessionId>('child')
    const header: SessionHeader = {
      version: SESSION_FORMAT_VERSION,
      id,
      createdAt: 1,
      isSeeded: true,
    }

    const child = (await fixtureSession(ctx, id, source.snapshotEvents(), header, source.seq))

    expect(child.header.isSeeded).toBe(true)
    expect('seedLength' in child.header).toBe(false)
    expect(child.inheritedEventCount).toBe(2)
    expect(child.ownEvents().map(event => event.type)).toEqual(['session/end-seed'])
    expect(child.isOwnSeq(SessionSeq(1))).toBe(false)
    expect(child.isOwnSeq(SessionSeq(2))).toBe(true)
    expect(child.isOwnSeq(SessionSeq(3))).toBe(false)

    const fresh = (await fixtureSession(ctx, brandString<SessionId>('fresh')))
    expect(fresh.header.isSeeded).toBe(false)
    expect(fresh.inheritedEventCount).toBe(0)
  })

  it('appends child-owned setup after the constructor-owned inherited marker', async () => {
    const ctx = await memoryContext()
    const parent = (await fixtureSession(ctx, brandString<SessionId>('suffix-parent')))
    parent.append('turn/start', { turn: 1 })
    parent.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const id = brandString<SessionId>('suffix-child')

    const child = (await fixtureSession(ctx, id, parent.snapshotEvents(), {
      version: SESSION_FORMAT_VERSION,
      id,
      createdAt: 1,
      isSeeded: true,
    }, parent.seq))
    child.append('request/context', { provider: 'provider', model: 'model' })

    expect(child.ownEvents().map(event => event.type)).toEqual([
      'session/end-seed',
      'request/context',
    ])
    expect(child.isOwnSeq(SessionSeq(1))).toBe(false)
    expect(child.isOwnSeq(SessionSeq(2))).toBe(true)
    expect(child.isOwnSeq(SessionSeq(3))).toBe(true)
  })

  it('accepts child closers after the inherited marker and rejects a later inherited marker', async () => {
    const ctx = await memoryContext()
    const id = brandString<SessionId>('marked-fork')
    const header: SessionHeader = { version: SESSION_FORMAT_VERSION, id, createdAt: 1, isSeeded: true }
    const seed = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
      { type: 'session/end-seed', seq: SessionSeq(1), time: 2, data: { inherited: true } },
      { type: 'turn/end', seq: SessionSeq(2), time: 3, data: { turn: 1, reason: { kind: 'forked' } } },
    ] as const
    const child = (await fixtureSession(ctx, id, seed, header, SessionLogOffset(1)))
    expect(child.snapshotEvents()).toEqual(seed)
    expect(child.ownEvents().map(event => event.type)).toEqual(['session/end-seed', 'turn/end'])
    expect(child.firstLiveSeq).toBe(3)
    await expect(fixtureSession(ctx, id, [...seed, {
      type: 'session/end-seed', seq: SessionSeq(3), time: 4, data: { inherited: true },
    }], header, SessionLogOffset(1))).rejects.toThrow('final inherited marker')
  })

  it('requires a separately supplied inherited cut for a seeded header', async () => {
    const ctx = await memoryContext()
    const id = brandString<SessionId>('missing-cut')
    await expect(fixtureSession(ctx, id, [], {
      version: SESSION_FORMAT_VERSION,
      id,
      createdAt: 1,
      isSeeded: true,
    })).rejects.toThrow(/seeded session requires an inherited event count/)
  })

  it('requires an explicit constructor seed for seeded lineage', async () => {
    const ctx = await memoryContext()
    const id = brandString<SessionId>('missing-seed')
    await expect(fixtureSession(ctx, id, undefined, {
      version: SESSION_FORMAT_VERSION,
      id,
      createdAt: 1,
      isSeeded: true,
    }, SessionLogOffset(0))).rejects.toThrow(/seeded session requires an explicit constructor seed/)
  })

  it('requires the exact cut to agree with lineage and log length', async () => {
    const ctx = await memoryContext()
    const unseededId = brandString<SessionId>('unseeded-nonzero-cut')
    await expect(fixtureSession(ctx, unseededId, [], {
      version: SESSION_FORMAT_VERSION, id: unseededId, createdAt: 1, isSeeded: false,
    }, SessionLogOffset(1))).rejects.toThrow(/unseeded session inherited event count must be 0/)

    const seededId = brandString<SessionId>('seeded-oversized-cut')
    await expect(fixtureSession(ctx, seededId, [], {
      version: SESSION_FORMAT_VERSION, id: seededId, createdAt: 1, isSeeded: true,
    }, SessionLogOffset(1))).rejects.toThrow(/inherited event count exceeds its event log/)

    const shortCutId = brandString<SessionId>('seeded-short-cut')
    const seed = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
      { type: 'turn/end', seq: SessionSeq(1), time: 2, data: { turn: 1, reason: { kind: 'completed' } } },
    ] as const
    await expect(fixtureSession(ctx, shortCutId, seed, {
      version: SESSION_FORMAT_VERSION, id: shortCutId, createdAt: 1, isSeeded: true,
    }, SessionLogOffset(1))).rejects.toThrow(/constructor seed must equal its inherited prefix/)
  })

  it.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1])(
    'revalidates a supplied inherited event count (%s)',
    async (value) => {
      const ctx = await memoryContext()
      const id = brandString<SessionId>(`bad-inherited-count-${value}`)
      await expect(fixtureSession(ctx, id, [], {
        version: SESSION_FORMAT_VERSION,
        id,
        createdAt: 1,
        isSeeded: true,
      }, value as SessionLogOffsetType)).rejects.toThrow(/SessionLogOffset must be a non-negative safe integer/)
    },
  )
})
