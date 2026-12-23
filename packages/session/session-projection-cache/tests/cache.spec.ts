/**
 * SessionProjectionCache behavior: mandatory-point writes (turn/end, detach),
 * count/interval throttling between them, fail-soft durability (a failed
 * write logs and stays stale, never throws into the event path), and the
 * synchronous cached listing read served through the persisted Session data
 * provider and the projection registry. The durable medium is the
 * `session_projcache` storage domain in per-record layout: one
 * version-stamped document per session under the json backend root at
 * `<root>/session_projcache/sessions/<id>.json`. Reads never touch the
 * medium — they come from the domain's in-memory tables, which writes mutate
 * only after durability.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import {
  checkSessionLog,
  SESSION_FORMAT_VERSION,
  type SessionId,
  SessionLogOffset,
  SessionSeq,
  type SessionSeqCursor,
} from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface } from '@deepseek-ai/dsh-session'
import { ReadonlyArraySessionData } from '@deepseek-ai/dsh-session-data'
import SessionStore, { type Session } from '@deepseek-ai/dsh-session-store'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { ProjectionDefinition, ProjectionKeySelection, ProjectionStateMeta } from '@deepseek-ai/dsh-session-projection'
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'
import Storage from '@deepseek-ai/dsh-storage'
import {
  apply as storageJsonApply, Config as storageJsonConfig, inject as storageJsonInject, name as storageJsonName,
} from '@deepseek-ai/dsh-storage-json'
import {
  apply as storageDomainApply, Config as storageDomainConfig, inject as storageDomainInject, name as storageDomainName,
} from '@deepseek-ai/dsh-storage-domain'
import SessionProjectionCache from '../src/index.ts'
import { checkpointRecord, projectionCacheDomainSpec } from '../src/spec.ts'
import type { CheckpointRecord } from '../src/spec.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import type {} from '@deepseek-ai/dsh-session-persistence'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    'cache-test/marks': { marks: string[] }
    'cache-test/secondary-marks': { marks: string[] }
    'cache-test/marks3': { marks: string[] }
    'cache-test/summary-excluded': SessionProjectionSummaryExcluded<{ n: number }>
    title: string | null
  }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    'cache-test/mark': { marks: string[] }
  }

  interface OutOfBandSessionEventMap {
    'cache-test/mark': true
  }
}

type MarksState = { marks: string[] } | null
const marksUnit = (stateVersion = 1) => ({
  key: 'cache-test/marks',
  stateSchema: z.object({ marks: z.array(z.string()) }).nullable(),
  init: () => null,
  apply: (state, event) => (event.type === 'cache-test/mark' ? (event).data : state),
  wire: {
    viewSchema: z.object({ marks: z.array(z.string()) }),
    view: state => state ?? { marks: [] },
  },
  stateVersion,
}) satisfies ProjectionDefinition<'cache-test/marks', MarksState>

const marks3Unit = {
  key: 'cache-test/marks3',
  stateSchema: z.object({ marks: z.array(z.string()) }).nullable(),
  init: () => null,
  apply: state => state,
  wire: {
    viewSchema: z.object({ marks: z.array(z.string()) }),
    view: state => state ?? { marks: [] },
  },
  stateVersion: 1,
} satisfies ProjectionDefinition<'cache-test/marks3', MarksState>

const secretUnit = {
  key: 'cache-test/secret',
  stateSchema: z.string(),
  init: () => '',
  apply: state => state,
  stateVersion: 1,
} satisfies ProjectionDefinition<'cache-test/secret', string>

const secondaryMarksUnit = {
  key: 'cache-test/secondary-marks',
  stateSchema: z.object({ marks: z.array(z.string()) }).nullable(),
  init: () => null,
  apply: (state, event) => event.type === 'cache-test/mark' ? event.data : state,
  wire: {
    viewSchema: z.object({ marks: z.array(z.string()) }),
    view: state => state ?? { marks: [] },
  },
  stateVersion: 1,
} satisfies ProjectionDefinition<'cache-test/secondary-marks', MarksState>

/** A summary-excluded unit: its rows must never reach the summary block. */
const summaryExcludedUnit = {
  key: 'cache-test/summary-excluded',
  stateSchema: z.object({ n: z.number() }),
  init: () => ({ n: 0 }),
  apply: state => state,
  wire: { viewSchema: z.object({ n: z.number() }), view: state => state, summary: false },
  stateVersion: 1,
} satisfies ProjectionDefinition<'cache-test/summary-excluded', { n: number }>

/** Mirrors the shipped title unit's storage face (stateVersion 1, bare-string state) and its latest-wins fold. */
const titleUnit = {
  key: 'title',
  stateSchema: z.string().nullable(),
  init: () => null,
  apply: (state, event) => (event.type === 'session/title' ? event.data.title : state),
  wire: { viewSchema: z.string().nullable(), view: state => state },
  stateVersion: 1,
} satisfies ProjectionDefinition<'title', string | null>

/** One session's record document on the per-record medium. */
const recordPath = (root: string, id: Session['id']): string =>
  join(root, projectionCacheDomainSpec.name, 'sessions', `${String(id)}.json`)

/** Header shape for cached snapshot calls. */
const headerOf = (id: SessionId, createdAt = 0, cwd?: string): SessionHeader =>
  ({ version: SESSION_FORMAT_VERSION, id, createdAt, isSeeded: false, ...cwd === undefined ? {} : { cwd } })

/** Read-only data over a stored log under `header` with the given inherited cut, as a read open builds it. */
const dataOf = (ctx: Context, header: SessionHeader, events: SessionEvent[], inheritedEventCount: SessionLogOffset) =>
  new ReadonlyArraySessionData(checkSessionLog(header.id, header, events, inheritedEventCount, 'detached'), ctx.sessionData)

/** The zero-I/O listing read: the stored rows the cache accepts for `header`, decoded and viewed. */
const cachedSnapshot = (
  ctx: Context, header: SessionHeader, keys?: ProjectionKeySelection, options?: { acceptLowerFormatVersion?: boolean },
) => ctx.sessionProjections.getProjectionsFromCache(header, keys, options)

/** The meta a cached block reports for one served row: the row's own seq and version, never failed. */
const rowMeta = (seq: number, stateVersion = 1): ProjectionStateMeta =>
  ({ seq: seq as SessionSeqCursor, stateVersion, registered: true, error: false })

interface HarnessOptions {
  root?: string
  config?: { writeEveryEvents: number; writeIntervalMs: number }
  stateVersion?: number
  /** Mount the JSONL persistence backend under `<root>/sessions`, so Sessions can be stored and reopened. */
  persistence?: boolean
}

const contexts: Context[] = []
const roots: string[] = []

async function harness(options: HarnessOptions = {}) {
  const root = options.root ?? await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
  roots.push(root)
  const ctx = new Context()
  contexts.push(ctx)
  // The cache opens its domain through the storage stack; the json backend
  // lands the per-record tree under this tmp root.
  await ctx.plugin(Storage)
  await ctx.plugin({ name: storageJsonName, inject: storageJsonInject, apply: storageJsonApply, Config: storageJsonConfig }, { root })
  await ctx.plugin({ name: storageDomainName, inject: storageDomainInject, apply: storageDomainApply, Config: storageDomainConfig }, { backend: 'json' })
  await ctx.plugin(SessionStore)
  if (options.persistence === true) await ctx.plugin(JsonlPersistence, { root: join(root, 'sessions'), compression: 'none' })
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.sessionProjections.register(marksUnit(options.stateVersion))
  const fiber = await ctx.plugin(SessionProjectionCache, options.config ?? { writeEveryEvents: 100, writeIntervalMs: 60_000 })
  return { ctx, root, fiber, cache: ctx.sessionProjectionCache }
}

const mark = (session: SessionInterface, marks: string[]): SessionEvent =>
  session.append('cache-test/mark', { marks })

const endTurn = (session: SessionInterface): SessionEvent =>
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

/** Resolve after this Session's next durable cache replacement. */
function whenWritten(ctx: Context, id: SessionId): Promise<void> {
  return new Promise((resolve) => {
    const dispose = ctx.on('domain/changed', (change) => {
      if (change.domain !== projectionCacheDomainSpec.name
        || change.table !== 'sessions' || change.key !== id || change.operation !== 'put') return
      dispose()
      resolve()
    })
  })
}

/** Register the secondary unit on its own fiber, so a test can release it before a Session detaches. */
function releasableSecondaryUnit(ctx: Context) {
  return ctx.plugin(Object.assign(async (inner: Context) => {
    await inner.sessionProjections.register(secondaryMarksUnit)
  }, { inject: ['sessionProjections'] }))
}

/** Create a Session owned by its own fiber; disposing `owner` detaches it. */
async function ownedSession(ctx: Context, id: SessionId) {
  let session: SessionInterface | undefined
  const owner = await ctx.plugin(Object.assign(async (inner: Context) => {
    session = await createLiveSession(inner, { id })
  }, { inject: ['sessions'] }))
  if (session === undefined) throw new Error('session was not created')
  return { session, owner }
}

/** The stored record for one session id (undefined = absent or unreadable). */
async function storedRecord(root: string, id: Session['id']): Promise<CheckpointRecord | undefined> {
  try {
    const document = JSON.parse(await readFile(recordPath(root, id), 'utf8')) as { record: unknown }
    return checkpointRecord.parse(document.record)
  } catch {
    return undefined
  }
}

/** The stored rows for one session id (undefined = absent or unreadable). */
async function storedRows(root: string, id: Session['id']): Promise<CheckpointRecord['rows'] | undefined> {
  return (await storedRecord(root, id))?.rows
}

/** Pre-seed one session's record document with a stored checkpoint record. */
async function seedRecord(
  root: string,
  id: string,
  rows: CheckpointRecord['rows'],
  identity: CheckpointRecord['identity'] = {
    formatVersion: SESSION_FORMAT_VERSION,
    createdAt: 0,
    isSeeded: false,
    inheritedEventCount: SessionLogOffset(0),
  },
): Promise<void> {
  const path = recordPath(root, brandString<SessionId>(id))
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify({ version: projectionCacheDomainSpec.version, record: { identity, rows } }))
}

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })))
})

describe('SessionProjectionCache write policy', () => {
  it('writes a durable checkpoint at turn/end (mandatory point)', async () => {
    const { ctx, root } = await harness()
    // The interval cannot substitute for the mandatory turn/end trigger.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const id = brandString<SessionId>('turn-end')
    const created = whenWritten(ctx, id)
    const session = await createLiveSession(ctx, { id })
    mark(session, ['a'])
    // The mark is throttled, so the creation cut has no marks folded.
    await created
    expect((await storedRows(root, session.id))?.['cache-test/marks']?.seq).toBe(-1)
    const written = whenWritten(ctx, id)
    const end = endTurn(session)
    await written
    expect((await storedRows(root, session.id))?.['cache-test/marks'])
      .toEqual({ ver: 1, seq: end.seq, val: { marks: ['a'] } })
  })

  it('writes a checkpoint at session creation, capturing the seed-derived cut', async () => {
    const { ctx, root } = await harness()
    // A forked child seeded with its ancestor's title-like event: no
    // conversation follows, yet the creation write must capture the fold so
    // a crash or a live-held fork still lists the derived value.
    const id = brandString<SessionId>('seeded')
    const created = whenWritten(ctx, id)
    const session = await createLiveSession(ctx, {
      id,
      seed: [{ type: 'cache-test/mark', seq: 0, time: 1, data: { marks: ['seed'] } }] as SessionEvent[],
    })
    await created
    expect((await storedRows(root, session.id))?.['cache-test/marks']?.val)
      .toEqual({ marks: ['seed'] })
  })

  it('writes at session disposal (detach, the live-to-cold moment)', async () => {
    const { ctx, root } = await harness()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const id = brandString<SessionId>('detach')
    const created = whenWritten(ctx, id)
    // Sessions dispose with their owning fiber: create in a child plugin.
    let session: SessionInterface | undefined
    const owner = await ctx.plugin(Object.assign(async (inner: Context) => {
      session = await createLiveSession(inner, { id })
    }, { inject: ['sessions'] }))
    if (session === undefined) throw new Error('session was not created')
    await created
    mark(session, ['live'])
    const written = whenWritten(ctx, id)
    await owner.dispose()
    await written
    expect((await storedRows(root, id))?.['cache-test/marks']?.val).toEqual({ marks: ['live'] })
  })

  it('writes the last state of a unit released before the detach write', async () => {
    const { ctx, root } = await harness()
    const unitOwner = await releasableSecondaryUnit(ctx)
    const id = brandString<SessionId>('released-exact')
    const created = whenWritten(ctx, id)
    const { session, owner } = await ownedSession(ctx, id)
    await created
    mark(session, ['a'])
    const ended = whenWritten(ctx, id)
    const end = endTurn(session)
    await ended
    // A plugin unloading ahead of the Sessions it describes releases its unit first.
    await unitOwner.dispose()
    const detached = whenWritten(ctx, id)
    await owner.dispose()
    await detached
    expect(await storedRows(root, id)).toEqual({
      'cache-test/marks': { ver: 1, seq: end.seq, val: { marks: ['a'] } },
      'cache-test/secondary-marks': { ver: 1, seq: end.seq, val: { marks: ['a'] } },
    })
  })

  it('keeps a released unit at the event it reached while later events advance the live units', async () => {
    const { ctx, root } = await harness()
    const unitOwner = await releasableSecondaryUnit(ctx)
    const id = brandString<SessionId>('released-behind')
    const created = whenWritten(ctx, id)
    const { session, owner } = await ownedSession(ctx, id)
    await created
    mark(session, ['a'])
    const ended = whenWritten(ctx, id)
    const end = endTurn(session)
    await ended
    await unitOwner.dispose()
    const later = mark(session, ['b'])
    const detached = whenWritten(ctx, id)
    await owner.dispose()
    await detached
    expect(await storedRows(root, id)).toEqual({
      'cache-test/marks': { ver: 1, seq: later.seq, val: { marks: ['b'] } },
      'cache-test/secondary-marks': { ver: 1, seq: end.seq, val: { marks: ['a'] } },
    })
  })

  it('drops a stored row whose unit this process never registered', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
    roots.push(root)
    const meta = headerOf(brandString<SessionId>('carried'), 9)
    await seedRecord(root, meta.id, {
      'cache-test/marks': { ver: 1, seq: -1, val: null },
      'cache-test/secret': { ver: 1, seq: -1, val: 'written by another composition' },
    }, {
      formatVersion: SESSION_FORMAT_VERSION,
      createdAt: 9,
      isSeeded: false,
      inheritedEventCount: SessionLogOffset(0),
    })
    const { ctx } = await harness({ root })
    const events: SessionEvent[] = [{ type: 'cache-test/mark', seq: SessionSeq(0), time: 0, data: { marks: ['cold'] } }]
    const written = whenWritten(ctx, meta.id)
    // A seeded creation closes the seed with its `session/end-seed` marker, so the creation cut sits at seq 1.
    await createLiveSession(ctx, { id: meta.id, seed: events, meta: { createdAt: 9 } })
    await written
    expect(await storedRows(root, meta.id)).toEqual({
      'cache-test/marks': { ver: 1, seq: 1, val: { marks: ['cold'] } },
    })
  })

  it('never keeps a stored row of another lifecycle under the same Session id', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
    roots.push(root)
    const id = brandString<SessionId>('recreated')
    // Same id and cut as the Session created below, but another creation time.
    await seedRecord(root, id, {
      'cache-test/secondary-marks': { ver: 1, seq: -1, val: { marks: ['foreign'] } },
    }, {
      formatVersion: SESSION_FORMAT_VERSION,
      createdAt: 1,
      isSeeded: false,
      inheritedEventCount: SessionLogOffset(0),
    })
    const { ctx } = await harness({ root })
    const created = whenWritten(ctx, id)
    await createLiveSession(ctx, { id })
    await created
    expect(await storedRows(root, id)).toEqual({
      'cache-test/marks': { ver: 1, seq: -1, val: null },
    })
  })

  it('flushes when the in-turn event count reaches the configured threshold', async () => {
    const { ctx, root } = await harness({ config: { writeEveryEvents: 3, writeIntervalMs: 60_000 } })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const id = brandString<SessionId>('count')
    const created = whenWritten(ctx, id)
    const session = await createLiveSession(ctx, { id })
    mark(session, ['1'])
    mark(session, ['2'])
    await created
    expect((await storedRows(root, id))?.['cache-test/marks'])
      .toEqual({ ver: 1, seq: -1, val: null }) // still the creation cut
    const written = whenWritten(ctx, id)
    mark(session, ['3'])
    await written
    expect((await storedRows(root, id))?.['cache-test/marks']?.val).toEqual({ marks: ['3'] })
  })

  it('flushes on the configured interval when the count threshold is not reached', async () => {
    const { ctx, cache } = await harness({ config: { writeEveryEvents: 100, writeIntervalMs: 20 } })
    const write = vi.spyOn(cache, 'write').mockResolvedValue()
    vi.useFakeTimers()
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('interval') })
    write.mockClear()
    mark(session, ['slow'])
    await vi.advanceTimersByTimeAsync(19)
    expect(write).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(write).toHaveBeenCalledExactlyOnceWith(session)
  })

  it('write() on a never-dirty session checkpoints directly and rejects a non-JSON unit state', async () => {
    const { ctx, root } = await harness()
    // Never dirtied: no events — write() still lands the init-derived cut.
    const clean = await createLiveSession(ctx, { id: brandString<SessionId>('clean-write') })
    await ctx.sessionProjectionCache.write(clean)
    expect((await storedRows(root, clean.id))?.['cache-test/marks']).toEqual({ ver: 1, seq: -1, val: null })
    // A unit whose state violates the plain-JSON contract fails the write loud.
    await ctx.sessionProjections.register({
      key: 'cache-test/marks2',
      stateSchema: z.custom<Map<string, string>>(() => true),
      init: () => new Map<string, string>(),
      apply: state => state,
      stateVersion: 1,
    })
    await expect(ctx.sessionProjectionCache.write(clean)).rejects.toThrow('not losslessly JSON-serializable')
  })

  it('plugin disposal clears armed interval timers and leaves cleaned sessions alone', async () => {
    vi.useFakeTimers()
    const { ctx, root, fiber } = await harness({ config: { writeEveryEvents: 100, writeIntervalMs: 5000 } })
    const armed = await createLiveSession(ctx, { id: brandString<SessionId>('armed') })
    const cleaned = await createLiveSession(ctx, { id: brandString<SessionId>('cleaned') })
    mark(armed, ['pending']) // timer armed, no write yet
    mark(cleaned, ['done'])
    endTurn(cleaned) // mandatory write; markClean leaves {pending: 0, timer: undefined} in the map
    await vi.advanceTimersByTimeAsync(0)
    await fiber.dispose()
    // The armed timer died with the plugin: advancing time writes nothing.
    await vi.advanceTimersByTimeAsync(10_000)
    // Only the creation cut exists: the armed mark never wrote.
    expect((await storedRows(root, armed.id))?.['cache-test/marks']?.seq).toBe(-1)
  })

  it('contains a durable write failure: logs a warning, event path unharmed, next write self-heals', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
    roots.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(Storage)
    await ctx.plugin({ name: storageJsonName, inject: storageJsonInject, apply: storageJsonApply, Config: storageJsonConfig }, { root })
    await ctx.plugin({ name: storageDomainName, inject: storageDomainInject, apply: storageDomainApply, Config: storageDomainConfig }, { backend: 'json' })
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.sessionProjections.register(marksUnit())
    await ctx.plugin(SessionProjectionCache, { writeEveryEvents: 100, writeIntervalMs: 60_000 })
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    // A directory where the record document must land makes the atomic
    // rename fail — including the creation write, so no row ever lands.
    const blocker = recordPath(root, brandString<SessionId>('fail-soft'))
    await mkdir(blocker, { recursive: true })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('fail-soft') })
    mark(session, ['x'])
    endTurn(session)
    // The failed creation/turn-end writes are fire-and-forget: wait for the
    // warn (the write actually failed), then assert no row landed — the
    // property under test is that a failed write leaves no partial row.
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('turn/end write for "fail-soft" failed'))
    }, { timeout: 5_000 })
    expect(await storedRows(root, session.id)).toBeUndefined()
    // Self-heal: once the blocker clears, the next mandatory point writes.
    await rm(recordPath(root, session.id), { recursive: true })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    mark(session, ['y'])
    const written = whenWritten(ctx, session.id)
    endTurn(session)
    await written
    expect((await storedRows(root, session.id))?.['cache-test/marks']?.val).toEqual({ marks: ['y'] })
  })
})

describe('SessionProjectionCache listing read', () => {
  it('rejects a nonzero inherited cut for an unseeded header on the fold face', async () => {
    const { ctx, cache } = await harness()
    const header = headerOf(brandString<SessionId>('invalid-unseeded-cut'))
    // The identity is projected from the data's header and cut; an unseeded header with a cut is contradictory.
    const data = new ReadonlyArraySessionData({ header, inheritedEventCount: SessionLogOffset(1), events: [] }, ctx.sessionData)
    expect(() => cache.checkpointRowsFor(data))
      .toThrow('unseeded projection-cache identity inherited event count must be 0')
  })

  it('serves rows with differing watermarks as one block at the lowest served watermark', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
    roots.push(root)
    await seedRecord(root, 'watermark-lower', {
      'cache-test/marks': { ver: 1, seq: SessionSeq(4), val: { marks: ['primary'] } },
      'cache-test/secondary-marks': { ver: 1, seq: SessionSeq(2), val: { marks: ['secondary'] } },
    })
    await seedRecord(root, 'watermark-higher', {
      'cache-test/marks': { ver: 1, seq: SessionSeq(4), val: { marks: ['primary'] } },
      'cache-test/secondary-marks': { ver: 1, seq: SessionSeq(6), val: { marks: ['secondary'] } },
    })
    const { ctx } = await harness({ root })
    await ctx.sessionProjections.register(secondaryMarksUnit)

    // The block carries one watermark: the seq every served value has folded
    // through at least, so the lower of the two rows names the block.
    for (const [id, asOfSeq] of [['watermark-lower', 2], ['watermark-higher', 4]] as const) {
      expect(cachedSnapshot(ctx, headerOf(brandString<SessionId>(id)))).toEqual({
        asOfSeq,
        values: {
          'cache-test/marks': { marks: ['primary'] },
          'cache-test/secondary-marks': { marks: ['secondary'] },
        },
        meta: {
          'cache-test/marks': rowMeta(4),
          'cache-test/secondary-marks': rowMeta(id === 'watermark-lower' ? 2 : 6),
        },
      })
    }
  })

  it('serves a seeded lifecycle by header alone while the fold face serves only the exact cut', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
    roots.push(root)
    const id = brandString<SessionId>('cut-identity')
    await seedRecord(
      root,
      id,
      { 'cache-test/marks': { ver: 1, seq: SessionSeq(1), val: { marks: ['seed'] } } },
      {
        formatVersion: SESSION_FORMAT_VERSION,
        createdAt: 0,
        isSeeded: true,
        inheritedEventCount: SessionLogOffset(2),
      },
    )
    const { ctx, cache } = await harness({ root })
    const seededHeader = { ...headerOf(id), isSeeded: true }
    const log: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 0, data: { turn: 1 } },
      { type: 'cache-test/mark', seq: SessionSeq(1), time: 1, data: { marks: ['logged'] } },
    ]

    // The listing knows only the header: the record's lifecycle matches, so
    // its rows are viewed without any cut.
    expect(cachedSnapshot(ctx, seededHeader))
      .toEqual({ asOfSeq: 1, values: { 'cache-test/marks': { marks: ['seed'] } }, meta: { 'cache-test/marks': rowMeta(1) } })
    // An unseeded header names another lifecycle even though the id matches.
    expect(cachedSnapshot(ctx, headerOf(id))).toBeUndefined()
    // The fold face holds the exact cut: only data at the matching cut receives the rows.
    expect(cache.checkpointRowsFor(dataOf(ctx, seededHeader, log, SessionLogOffset(2))))
      .toEqual({ 'cache-test/marks': { ver: 1, seq: 1, val: { marks: ['seed'] } } })
    expect(cache.checkpointRowsFor(dataOf(ctx, seededHeader, log, SessionLogOffset(1)))).toBeUndefined()
  })

  it('serves a seeded lifecycle\'s lower-format rows by header alone with acceptLowerFormatVersion', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
    roots.push(root)
    const id = brandString<SessionId>('seeded-predecessor')
    await seedRecord(
      root,
      id,
      {
        'cache-test/marks': { ver: 1, seq: SessionSeq(3), val: { marks: ['fork'] } },
        title: { ver: 1, seq: SessionSeq(3), val: 'forked title' },
      },
      {
        formatVersion: SESSION_FORMAT_VERSION - 1,
        createdAt: 0,
        isSeeded: true,
        inheritedEventCount: SessionLogOffset(5),
      },
    )
    const { ctx } = await harness({ root })
    await ctx.sessionProjections.register(titleUnit)
    const seededHeader = { ...headerOf(id), isSeeded: true }

    // An older format generation never serves the current-format block; the
    // keys the caller selects survive the format edge, for a seeded lifecycle
    // as for an unseeded one.
    expect(cachedSnapshot(ctx, seededHeader)).toBeUndefined()
    expect(cachedSnapshot(ctx, seededHeader, ['title'], { acceptLowerFormatVersion: true }))
      .toEqual({ asOfSeq: 3, values: { title: 'forked title' }, meta: { title: rowMeta(3) } })
    // An unseeded header names another lifecycle: no rows either.
    expect(cachedSnapshot(ctx, headerOf(id), ['title'], { acceptLowerFormatVersion: true })).toBeUndefined()
  })

  it('serves a creation-time checkpoint at the before-first-event cursor', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
    roots.push(root)
    await seedRecord(root, 'before-first-event', {
      'cache-test/marks': { ver: 1, seq: -1, val: null },
    })
    const { ctx } = await harness({ root })

    expect(cachedSnapshot(ctx, headerOf(brandString<SessionId>('before-first-event'))))
      .toEqual({ asOfSeq: -1, values: { 'cache-test/marks': { marks: [] } }, meta: { 'cache-test/marks': rowMeta(-1) } })
  })

  it.each([
    ['a lower', SESSION_FORMAT_VERSION - 1, false, true],
    ['the current', SESSION_FORMAT_VERSION, true, true],
    ['a higher', SESSION_FORMAT_VERSION + 1, false, false],
  ])('serves a record written under %s Session format version as acceptLowerFormatVersion allows', async (_name, formatVersion, current, lowerAccepted) => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
    roots.push(root)
    const id = brandString<SessionId>('format-identity')
    await seedRecord(
      root,
      id,
      { 'cache-test/marks': { ver: 1, seq: SessionSeq(0), val: { marks: ['stored'] } } },
      {
        formatVersion,
        createdAt: 0,
        isSeeded: false,
        inheritedEventCount: SessionLogOffset(0),
      },
    )
    const { ctx } = await harness({ root })
    const block = { asOfSeq: 0, values: { 'cache-test/marks': { marks: ['stored'] } }, meta: { 'cache-test/marks': rowMeta(0) } }

    // Omitted or `false` accepts only the header's format version; `true` also accepts a lower one; a higher one is never served.
    expect(cachedSnapshot(ctx, headerOf(id))).toEqual(current ? block : undefined)
    expect(cachedSnapshot(ctx, headerOf(id), undefined, { acceptLowerFormatVersion: false })).toEqual(current ? block : undefined)
    expect(cachedSnapshot(ctx, headerOf(id), undefined, { acceptLowerFormatVersion: true })).toEqual(lowerAccepted ? block : undefined)
    // A lifecycle mismatch refuses the record under either setting.
    expect(cachedSnapshot(ctx, headerOf(id, 777), undefined, { acceptLowerFormatVersion: false })).toBeUndefined()
    expect(cachedSnapshot(ctx, headerOf(id, 777), undefined, { acceptLowerFormatVersion: true })).toBeUndefined()
  })

  it('keeps host-only checkpoint state out of cached wire snapshots', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
    roots.push(root)
    await seedRecord(root, 'host-state', {
      'cache-test/marks': { ver: 1, seq: SessionSeq(4), val: { marks: ['wire'] } },
      'cache-test/secret': { ver: 1, seq: SessionSeq(4), val: 'private prompt text' },
    })
    const { ctx } = await harness({ root })
    await ctx.sessionProjections.register(secretUnit)
    const header = headerOf(brandString<SessionId>('host-state'))

    // The host-only row reaches `meta` only: its position is reported, its state never viewed.
    expect(cachedSnapshot(ctx, header)).toEqual({
      asOfSeq: 4,
      values: { 'cache-test/marks': { marks: ['wire'] } },
      meta: { 'cache-test/marks': rowMeta(4), 'cache-test/secret': rowMeta(4) },
    })
    expect(JSON.stringify(cachedSnapshot(ctx, header)))
      .not.toContain('private prompt text')
  })

  it('serves lifecycle-matching rows as a cached block and refuses unrelated ones', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
    roots.push(root)
    await seedRecord(root, 'listed', {
      'cache-test/marks': { ver: 1, seq: SessionSeq(4), val: { marks: ['t'] } },
    })
    const { ctx } = await harness({ root })
    const id = brandString<SessionId>('listed')
    // Matching header: the values at the stored row's own watermark.
    expect(cachedSnapshot(ctx, headerOf(id)))
      .toEqual({ asOfSeq: 4, values: { 'cache-test/marks': { marks: ['t'] } }, meta: { 'cache-test/marks': rowMeta(4) } })
    // A recreated id (different createdAt): the record is unrelated — no block.
    expect(cachedSnapshot(ctx, headerOf(id, 777))).toBeUndefined()
    // Unknown id: no block.
    expect(cachedSnapshot(ctx, headerOf(brandString<SessionId>('never-cached'))))
      .toBeUndefined()
  })

  it('views every served wire row of one record in one cached block', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
    roots.push(root)
    await seedRecord(root, 'multi-row', {
      'cache-test/marks': { ver: 1, seq: SessionSeq(4), val: { marks: ['a'] } },
      'cache-test/marks3': { ver: 1, seq: SessionSeq(4), val: { marks: ['b'] } },
    })
    const { ctx } = await harness({ root })
    await ctx.sessionProjections.register(marks3Unit)
    const block = cachedSnapshot(ctx, headerOf(brandString<SessionId>('multi-row')))
    expect(block?.values).toEqual({
      'cache-test/marks': { marks: ['a'] },
      'cache-test/marks3': { marks: ['b'] },
    })
    expect(block?.asOfSeq).toBe(4)
  })

  it('skips a released unit in a cached block even when its row is stored', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
    roots.push(root)
    await seedRecord(root, 'released-row', {
      'cache-test/marks': { ver: 1, seq: SessionSeq(4), val: { marks: ['a'] } },
      'cache-test/marks3': { ver: 1, seq: SessionSeq(4), val: { marks: ['b'] } },
    })
    const { ctx } = await harness({ root })
    const released = await ctx.sessionProjections.register(marks3Unit)
    await released.dispose()
    expect(cachedSnapshot(ctx, headerOf(brandString<SessionId>('released-row')))).toEqual({
      asOfSeq: 4,
      values: { 'cache-test/marks': { marks: ['a'] } },
      meta: { 'cache-test/marks': rowMeta(4) },
    })
  })

  it('returns undefined when the stored record version is not accepted', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
    roots.push(root)
    // Version 2 is neither current nor declared compatible, so the document
    // is discarded at open and the record reads as absent.
    const path = recordPath(root, brandString<SessionId>('all-stale'))
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, JSON.stringify({
      version: 2,
      record: {
        identity: {
          formatVersion: SESSION_FORMAT_VERSION,
          createdAt: 0,
          isSeeded: false,
          inheritedEventCount: 0,
        },
        rows: { 'cache-test/marks': { ver: 1, seq: 4, val: { marks: ['old'] } } },
      },
    }))
    const { ctx } = await harness({ root })
    expect(cachedSnapshot(ctx, headerOf(brandString<SessionId>('all-stale'))))
      .toBeUndefined()
  })

  it('serves a pre-lineage record (accepted old version) to an unseeded caller only', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
    roots.push(root)
    // A document stamped with an accepted older version whose identity
    // predates the lineage fields: absent lineage reads as unseeded.
    const path = recordPath(root, brandString<SessionId>('pre-lineage'))
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, JSON.stringify({
      version: 4,
      record: {
        identity: { formatVersion: SESSION_FORMAT_VERSION, createdAt: 0 },
        rows: { 'cache-test/marks': { ver: 1, seq: 4, val: { marks: ['kept'] } } },
      },
    }))
    const { ctx, cache } = await harness({ root })
    const id = brandString<SessionId>('pre-lineage')
    // Unseeded caller: the absent lineage is exactly its identity — served.
    expect(cachedSnapshot(ctx, headerOf(id)))
      .toEqual({ asOfSeq: 4, values: { 'cache-test/marks': { marks: ['kept'] } }, meta: { 'cache-test/marks': rowMeta(4) } })
    // Seeded caller: the lineage-less record cannot vouch for a seeded lifecycle — refused.
    expect(cachedSnapshot(ctx, { ...headerOf(id), isSeeded: true }))
      .toBeUndefined()
    // The fold face reads the absent lineage as the unseeded cut 0: unseeded data
    // at cut 0 receives the row, seeded data at another cut does not.
    const log: SessionEvent[] = [0, 1, 2, 3, 4].map(seq => ({
      type: 'cache-test/mark', seq: SessionSeq(seq), time: seq, data: { marks: [`m${seq}`] },
    }))
    expect(cache.checkpointRowsFor(dataOf(ctx, headerOf(id), log, SessionLogOffset(0))))
      .toEqual({ 'cache-test/marks': { ver: 1, seq: 4, val: { marks: ['kept'] } } })
    expect(cache.checkpointRowsFor(dataOf(ctx, { ...headerOf(id), isSeeded: true }, log, SessionLogOffset(1))))
      .toBeUndefined()
  })

  it('refuses an accepted predecessor record without a Session format generation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
    roots.push(root)
    const id = brandString<SessionId>('pre-format-identity')
    const path = recordPath(root, id)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, JSON.stringify({
      version: 6,
      record: {
        identity: { createdAt: 0, isSeeded: false, inheritedEventCount: 0 },
        rows: { 'cache-test/marks': { ver: 1, seq: 4, val: { marks: ['unbound'] } } },
      },
    }))
    const { ctx } = await harness({ root })

    expect(cachedSnapshot(ctx, headerOf(id))).toBeUndefined()
  })

  it('returns undefined when every stored row is version-mismatched', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
    roots.push(root)
    // A current document whose rows all fail the live unit's stateVersion:
    // the listing view is empty, so no block is served.
    await seedRecord(root, 'row-stale', {
      'cache-test/marks': { ver: 99, seq: SessionSeq(4), val: { marks: ['old'] } },
    })
    const { ctx } = await harness({ root })
    expect(cachedSnapshot(ctx, headerOf(brandString<SessionId>('row-stale'))))
      .toBeUndefined()
  })

  it('binds identity on cwd too: a matching cwd serves, a moved session does not', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
    roots.push(root)
    await seedRecord(root, 'homed', {
      'cache-test/marks': { ver: 1, seq: SessionSeq(2), val: { marks: ['w'] } },
    }, {
      formatVersion: SESSION_FORMAT_VERSION,
      createdAt: 0,
      cwd: '/work',
      isSeeded: false,
      inheritedEventCount: SessionLogOffset(0),
    })
    const { ctx } = await harness({ root })
    const id = brandString<SessionId>('homed')
    expect(cachedSnapshot(ctx, headerOf(id, 0, '/work'))?.values['cache-test/marks'])
      .toEqual({ marks: ['w'] })
    expect(cachedSnapshot(ctx, headerOf(id, 0, '/elsewhere'))).toBeUndefined()
    expect(cachedSnapshot(ctx, headerOf(id, 0))).toBeUndefined()
  })

  it('returns undefined for a malformed record document (refold from the log on the caller side)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
    roots.push(root)
    const path = recordPath(root, brandString<SessionId>('malformed'))
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, 'not json at all')
    const { ctx } = await harness({ root })
    expect(cachedSnapshot(ctx, headerOf(brandString<SessionId>('malformed'))))
      .toBeUndefined()
  })
})

describe('SessionProjectionCache cold-read seeding', () => {
  /** A stored-log-safe title event: `session/title` is log-only and admitted by the persistence format. */
  const titleEvent = (seq: number, title: string): SessionEvent =>
    ({ type: 'session/title', seq: SessionSeq(seq), time: seq, data: { title, messageSeqs: [], source: { kind: 'user' } } })

  /** One session's event log: turn/start, one title per entry, turn/end. */
  const storedLog = (titles: string[]): SessionEvent[] => {
    const events: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 0, data: { turn: 1 } },
    ]
    for (const title of titles) events.push(titleEvent(events.length, title))
    events.push({
      type: 'turn/end',
      seq: SessionSeq(events.length),
      time: events.length,
      data: { turn: 1, reason: { kind: 'completed' } },
    })
    return events
  }

  /** Store `events` under `header` through the persistence backend without any cache write. */
  async function storeLog(ctx: Context, header: SessionHeader, events: readonly SessionEvent[]): Promise<void> {
    const handle = await ctx.sessionPersistence.create(header, { inheritedEventCount: SessionLogOffset(0) })
    try {
      await handle.append(events)
    } finally {
      await handle.close()
    }
  }

  it('a read open seeds the data from matching rows and refolds a malformed row from the exact log', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
    roots.push(root)
    // Records land on disk before the domain opens, so the in-memory table
    // picks them up at init.
    await seedRecord(root, 'prepared-seeded', {
      title: { ver: 1, seq: SessionSeq(1), val: 'cached' },
    })
    await seedRecord(root, 'prepared-fallback', {
      title: { ver: 1, seq: SessionSeq(1), val: { not: 'a title' } },
      'cache-test/secondary-marks': { ver: 1, seq: SessionSeq(1), val: { marks: ['cached secondary'] } },
    })
    const { ctx } = await harness({ root, persistence: true })
    await ctx.sessionProjections.register(titleUnit)
    await ctx.sessionProjections.register(secondaryMarksUnit)
    const events = storedLog(['fresh'])

    // A matching row seeds the read-open data: the logged title stays unseen.
    const seeded = headerOf(brandString<SessionId>('prepared-seeded'))
    await storeLog(ctx, seeded, events)
    const seededData = await ctx.sessionData.open(seeded.id, { mode: 'read' })
    expect(ctx.sessionProjections.getProjections(seededData, ['title', 'cache-test/secondary-marks'])).toEqual({
      asOfSeq: 2,
      values: { title: 'cached', 'cache-test/secondary-marks': { marks: [] } },
      meta: { title: rowMeta(2), 'cache-test/secondary-marks': rowMeta(2) },
    })

    // A malformed row cannot seed its key, which refolds from init over the
    // exact log; the other key still seeds from its row.
    const fallback = headerOf(brandString<SessionId>('prepared-fallback'))
    await storeLog(ctx, fallback, events)
    const fallbackData = await ctx.sessionData.open(fallback.id, { mode: 'read' })
    expect(ctx.sessionProjections.getProjections(fallbackData, ['title', 'cache-test/secondary-marks'])).toEqual({
      asOfSeq: 2,
      values: { title: 'fresh', 'cache-test/secondary-marks': { marks: ['cached secondary'] } },
      meta: { title: rowMeta(2), 'cache-test/secondary-marks': rowMeta(2) },
    })

    // No row at all: fold from init over the exact log.
    const bare = headerOf(brandString<SessionId>('prepared-bare'))
    await storeLog(ctx, bare, events)
    const bareData = await ctx.sessionData.open(bare.id, { mode: 'read' })
    expect(ctx.sessionProjections.getProjections(bareData, ['title', 'cache-test/secondary-marks'])).toEqual({
      asOfSeq: 2,
      values: { title: 'fresh', 'cache-test/secondary-marks': { marks: [] } },
      meta: { title: rowMeta(2), 'cache-test/secondary-marks': rowMeta(2) },
    })
  })

  it('a read open applies only the events after each cached watermark', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
    roots.push(root)
    // A cached row covering the prefix through seq 2 (three applies folded).
    await seedRecord(root, 'cold-snap', {
      'cache-test/count': { ver: 1, seq: SessionSeq(2), val: 3 },
    }, {
      formatVersion: SESSION_FORMAT_VERSION,
      createdAt: 9,
      isSeeded: false,
      inheritedEventCount: SessionLogOffset(0),
    })
    const { ctx } = await harness({ root, persistence: true })
    const apply = vi.fn((_state: number, _event: SessionEvent) => 1)
    const count = {
      key: 'cache-test/count' as const,
      stateSchema: z.number().int().nonnegative(),
      init: () => 0,
      apply,
      stateVersion: 1,
    } satisfies ProjectionDefinition<'cache-test/count', number>
    await ctx.sessionProjections.register(count)
    const meta = headerOf(brandString<SessionId>('cold-snap'), 9)
    const events = Array.from({ length: 5 }, (_, seq) => titleEvent(seq, `t${seq}`))
    await storeLog(ctx, meta, events)
    const data = await ctx.sessionData.open(meta.id, { mode: 'read' })
    // The read open validates the seeded row by folding it to the log end: only seqs 3 and 4 on top of the row.
    expect(apply.mock.calls.map(call => call[1].seq)).toEqual([3, 4])
    const snapshot = ctx.sessionProjections.getProjections(data)
    // Host-only unit: reported in `meta` but not served; no further apply.
    expect(Object.keys(snapshot.values)).not.toContain('cache-test/count')
    expect(snapshot.meta['cache-test/count']).toEqual(rowMeta(4))
    expect(data.getState(count.key)?.value).toBe(1)
    expect(apply).toHaveBeenCalledTimes(2)
    expect(snapshot.asOfSeq).toBe(4)
    // No cached row yet: the open folds nothing; the first read folds from init over the full log.
    const fresh = headerOf(brandString<SessionId>('cold-fresh'), 10)
    await storeLog(ctx, fresh, events)
    const freshData = await ctx.sessionData.open(fresh.id, { mode: 'read' })
    expect(apply).toHaveBeenCalledTimes(2)
    expect(freshData.getState(count.key)?.value).toBe(1)
    expect(apply).toHaveBeenCalledTimes(7) // 2 tail + 5 full
  })
})

describe('SessionProjectionCache summary reads', () => {
  it('serves the summary block from stored rows and excludes the marked unit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
    roots.push(root)
    await seedRecord(root, 'summary-watermark', {
      'cache-test/marks': { ver: 1, seq: SessionSeq(5), val: { marks: ['primary'] } },
      'cache-test/summary-excluded': { ver: 1, seq: SessionSeq(1), val: { n: 3 } },
    })
    const { ctx } = await harness({ root })
    await ctx.sessionProjections.register(summaryExcludedUnit)
    const summaryKeys = ctx.sessionProjections.summaryKeys()

    // The summary watermark follows the served rows only: the marked row sits
    // at seq 1, and its absence must not drag the summary block down.
    expect(cachedSnapshot(ctx, headerOf(brandString<SessionId>('summary-watermark')), summaryKeys)).toEqual({
      asOfSeq: 5,
      values: { 'cache-test/marks': { marks: ['primary'] } },
      meta: { 'cache-test/marks': rowMeta(5) },
    })
    expect(cachedSnapshot(ctx, headerOf(brandString<SessionId>('summary-watermark')))).toEqual({
      asOfSeq: 1,
      values: {
        'cache-test/marks': { marks: ['primary'] },
        'cache-test/summary-excluded': { n: 3 },
      },
      meta: {
        'cache-test/marks': rowMeta(5),
        'cache-test/summary-excluded': rowMeta(1),
      },
    })
    // No record for this id: a key-subset read reports absence like the complete face.
    expect(cachedSnapshot(ctx, headerOf(brandString<SessionId>('summary-absent')), summaryKeys)).toBeUndefined()
  })
})

describe('SessionProjectionCache permanent deletion', () => {
  it('removes the records of deleted Sessions after the detach write their release queued', async () => {
    const { ctx, root, cache } = await harness()
    const deleted = brandString<SessionId>('deleted')
    const kept = brandString<SessionId>('kept')
    const createdDeleted = whenWritten(ctx, deleted)
    const createdKept = whenWritten(ctx, kept)
    const { session, owner } = await ownedSession(ctx, deleted)
    const other = await createLiveSession(ctx, { id: kept })
    await createdDeleted
    await createdKept
    mark(session, ['gone'])
    // Releasing the live Session queues its detach write; the deletion lands after it.
    await owner.dispose()
    const settled = Promise.withResolvers<{ readonly deleted: readonly SessionId[]; readonly remaining: readonly SessionId[] }>()
    await ctx.parallel('workspace/session-deleting', {
      sessionIds: [deleted, brandString<SessionId>('never-cached'), kept],
      settled: settled.promise,
    })
    expect(await storedRecord(root, deleted)).toBeDefined()
    settled.resolve({ deleted: [deleted, brandString<SessionId>('never-cached')], remaining: [kept] })
    await vi.waitFor(async () => { expect(await storedRecord(root, deleted)).toBeUndefined() })
    expect(cache.checkpointRowsForHeader(session.header)).toBeUndefined()
    expect(await storedRecord(root, kept)).toBeDefined()
    expect(cache.checkpointRowsForHeader(other.header)).toBeDefined()
  })

  it('logs a failed record removal without rejecting and skips a deletion that removed nothing', async () => {
    const { ctx, cache } = await harness()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    await ctx.parallel('workspace/session-deleting', {
      sessionIds: [brandString<SessionId>('kept')],
      settled: Promise.resolve({ deleted: [], remaining: [brandString<SessionId>('kept')] }),
    })
    const settled = Promise.withResolvers<{ readonly deleted: readonly SessionId[]; readonly remaining: readonly SessionId[] }>()
    await ctx.parallel('workspace/session-deleting', { sessionIds: [brandString<SessionId>('gone')], settled: settled.promise })
    const internals: { requireTable(): unknown } = cache as never
    vi.spyOn(internals, 'requireTable').mockImplementation(() => { throw new Error('domain closed') })
    settled.resolve({ deleted: [brandString<SessionId>('gone')], remaining: [] })
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('domain closed')) })
    expect(warn).toHaveBeenCalledOnce()
  })
})
