/** Fork creation from a parent's stored prefix: SQLite sharing, JSONL copying, and creation ownership. @module */
import { Context } from '@deepseek-ai/cordis'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import { SessionId, SessionSeq, SessionLogOffset, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import * as plugin from '../src/index.ts'
import * as sqlitePersistence from '@deepseek-ai/dsh-session-persistence-sqlite'
import { eventLines, generationLogPath, toHeaderLine } from '../src/format.ts'
import { JsonlSessionHandle, type JsonlHandleStorage } from '../src/storage.ts'

const parentId = SessionId('parent'), childId = SessionId('child')
const header = (id: typeof parentId, isSeeded = false): SessionHeader => ({ version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded })
const first: SessionEvent<'turn/start'> = { type: 'turn/start', seq: SessionSeq(0), time: 0, data: { turn: 1 } }
const marker: SessionEvent<'session/end-seed'> = { type: 'session/end-seed', seq: SessionSeq(1), time: 0, data: { inherited: true } }
const options = { inheritedEventCount: SessionLogOffset(1), parentSource: { sessionId: parentId,
  endSeq: SessionLogOffset(1), continuation: [marker] } }
/** Read every stored event of one Session through a read handle. */
async function stored(storage: SessionPersistence, id: SessionId): Promise<readonly SessionEvent[]> {
  const reader = await storage.open(id, 'read')
  try { return (await reader.read()).events } finally { await reader.close() }
}
async function fixture(storage: 'sqlite' | 'jsonl' = 'sqlite') {
  const root = await mkdtemp(join(tmpdir(), 'dsh-fork-event-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(storage === 'sqlite' ? sqlitePersistence : plugin, { root, compression: 'none' })
  const writer = await ctx.sessionPersistence.create(header(parentId)); await writer.append([first]); await writer.close()
  return { ctx, root, storage: ctx.sessionPersistence }
}

async function closingParent() {
  const { storage } = await fixture('jsonl')
  const id = SessionId('closing-parent')
  const writer = await storage.create(header(id)) as JsonlSessionHandle
  const backend = storage as typeof storage & JsonlHandleStorage
  const persist = backend.persistBatch.bind(backend)
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const waiting = Promise.withResolvers<undefined>()
  let failure: Error | undefined
  const storing = vi.spyOn(backend, 'persistBatch').mockImplementation(async (...args) => {
    if (args[0].id === id) {
      entered.resolve(undefined)
      await release.promise
      if (failure !== undefined) throw failure
    }
    await persist(...args)
  })
  const completed: SessionEvent<'turn/end'> = {
    type: 'turn/end', seq: SessionSeq(1), time: 0, data: { turn: 1, reason: { kind: 'completed' } },
  }
  writer.enqueueLive(first, () => {})
  writer.enqueueLive(completed, () => {})
  const closing = writer.close()
  const closed = closing.then(() => undefined, (error: unknown) => error)
  onTestFinished(async () => {
    release.resolve(undefined)
    await closed
    storing.mockRestore()
  })
  await entered.promise
  expect(writer.closeCompletion).toBe(closing)
  const observed = vi.spyOn(writer, 'closeCompletion', 'get').mockImplementation(() => {
    waiting.resolve(undefined)
    return closing
  })
  onTestFinished(() => { observed.mockRestore() })
  return { storage, id, closing, closed, release, waiting, storing, observedCount: () => observed.mock.calls.length,
    fail: (error: Error) => { failure = error },
    events: [first, completed],
    options: { inheritedEventCount: SessionLogOffset(2), parentSource: { sessionId: id,
      endSeq: SessionLogOffset(2), continuation: [{ ...marker, seq: SessionSeq(2) }] } },
  }
}

it('reads a closing JSONL parent only after its final drain', async () => {
  const f = await closingParent()
  const operation = f.storage.open(f.id, 'read').then(async (reader) => {
    try { return (await reader.read()).events } finally { await reader.close() }
  })
  const outcome = operation.then(events => ({ status: 'fulfilled', events }),
    (error: unknown) => ({ status: 'rejected', error }))
  try {
    const stage = await Promise.race([f.waiting.promise.then(() => 'waiting'), outcome.then(() => 'completed')])
    expect(stage).toBe('waiting')
    f.release.resolve(undefined)
    await f.closing
    expect(await operation).toEqual(f.events)
  } finally {
    f.release.resolve(undefined)
    await outcome
  }
})

it('forks a closing JSONL parent only after its final drain stored the inherited prefix', async () => {
  const f = await closingParent()
  const creation = f.storage.create(header(childId, true), f.options)
  const outcome = creation.then(() => 'created', (error: unknown) => error)
  try {
    // Neither parent event is stored yet: the fork waits for the close instead of failing or copying early.
    const stage = await Promise.race([f.waiting.promise.then(() => 'waiting'), outcome])
    expect(stage).toBe('waiting')
    // The creating process already observes the child, as for any JSONL creation; it holds no event yet.
    expect((await f.storage.stat(childId))?.eventCount ?? 0).toBe(0)
    f.release.resolve(undefined)
    await f.closing
    const child = await creation
    await child.close()
    expect(await stored(f.storage, childId)).toEqual([...f.events, { ...marker, seq: SessionSeq(2) }])
  } finally {
    f.release.resolve(undefined)
    await outcome
  }
})

it('stores no JSONL child when the closing parent fails to store the inherited prefix', async () => {
  const f = await closingParent()
  const failure = new Error('parent drain failed')
  f.fail(failure)
  const creation = f.storage.create(header(childId, true), f.options).then(() => undefined, (error: unknown) => error)
  await f.waiting.promise
  f.release.resolve(undefined)
  expect(await f.closed).toBe(failure)
  expect(await creation).toBe(failure)
  expect(await f.storage.stat(childId)).toBeUndefined()
})

it('stores the routed live events of an open JSONL parent before copying its prefix', async () => {
  const { storage } = await fixture('jsonl')
  const id = SessionId('live-parent')
  const writer = await storage.create(header(id)) as JsonlSessionHandle
  const completed: SessionEvent<'turn/end'> = {
    type: 'turn/end', seq: SessionSeq(1), time: 0, data: { turn: 1, reason: { kind: 'completed' } },
  }
  // Both events are accepted and still in the writer's live buffer; nothing is on disk.
  writer.enqueueLive(first, () => {})
  writer.enqueueLive(completed, () => {})
  try {
    const child = await storage.create(header(childId, true), {
      inheritedEventCount: SessionLogOffset(2),
      parentSource: { sessionId: id, endSeq: SessionLogOffset(2), continuation: [{ ...marker, seq: SessionSeq(2) }] },
    })
    await child.close()
    expect(await stored(storage, childId)).toEqual([first, completed, { ...marker, seq: SessionSeq(2) }])
    // The parent keeps its writer and continues after the fork.
    const next: SessionEvent<'turn/start'> = { type: 'turn/start', seq: SessionSeq(2), time: 0, data: { turn: 2 } }
    await writer.append([next])
    expect(await stored(storage, id)).toEqual([first, completed, next])
    expect(await stored(storage, childId)).toEqual([first, completed, { ...marker, seq: SessionSeq(2) }])
  } finally { await writer.close() }
})

it('joins a JSONL parent close that begins while settleWriter is draining its live buffer', async () => {
  const { storage } = await fixture('jsonl')
  const id = SessionId('concurrent-close-parent')
  const writer = await storage.create(header(id)) as JsonlSessionHandle
  const backend = storage as typeof storage & JsonlHandleStorage
  const persist = backend.persistBatch.bind(backend)
  const release = Promise.withResolvers<undefined>()
  let closing: Promise<void> | undefined
  const storing = vi.spyOn(backend, 'persistBatch').mockImplementation(async (...args) => {
    if (args[0].id === id && closing === undefined) {
      closing = writer.close()
      await release.promise
    }
    await persist(...args)
  })
  onTestFinished(async () => {
    release.resolve(undefined)
    await closing?.catch(() => {})
    storing.mockRestore()
    await writer.close()
  })
  const completed: SessionEvent<'turn/end'> = {
    type: 'turn/end', seq: SessionSeq(1), time: 0, data: { turn: 1, reason: { kind: 'completed' } },
  }
  writer.enqueueLive(first, () => {})
  writer.enqueueLive(completed, () => {})
  const creation = storage.create(header(childId, true), {
    inheritedEventCount: SessionLogOffset(2),
    parentSource: { sessionId: id, endSeq: SessionLogOffset(2), continuation: [{ ...marker, seq: SessionSeq(2) }] },
  })
  release.resolve(undefined)
  const child = await creation
  await closing
  await child.close()
  expect(await stored(storage, childId)).toEqual([first, completed, { ...marker, seq: SessionSeq(2) }])
})

it('propagates a non-close flush failure when settling an unmaterialized JSONL parent', async () => {
  const { storage } = await fixture('jsonl')
  const id = SessionId('unmaterialized-parent')
  const writer = await storage.create(header(id)) as JsonlSessionHandle
  const backend = storage as typeof storage & JsonlHandleStorage
  const failure = new Error('parent header flush failed')
  const persistHeader = vi.spyOn(backend, 'persistHeader').mockRejectedValueOnce(failure)
  onTestFinished(async () => {
    persistHeader.mockRestore()
    await writer.close()
  })
  await expect(storage.create(header(childId, true), {
    inheritedEventCount: SessionLogOffset(0),
    parentSource: { sessionId: id, endSeq: SessionLogOffset(0), continuation: [{ ...marker, seq: SessionSeq(0) }] },
  })).rejects.toBe(failure)
  expect(await storage.stat(childId)).toBeUndefined()
})

it('does not materialize a pending JSONL fork child during a service-wide flush before the parent prefix is verified', async () => {
  const f = await closingParent()
  const creation = f.storage.create(header(childId, true), {
    inheritedEventCount: SessionLogOffset(3),
    parentSource: { sessionId: f.id, endSeq: SessionLogOffset(3), continuation: [{ ...marker, seq: SessionSeq(3) }] },
  })
  const outcome = creation.then(() => undefined, (error: unknown) => error)
  try {
    await f.waiting.promise
    expect((await f.storage.stat(childId))?.eventCount ?? 0).toBe(0)
    const flushing = f.storage.flush()
    f.release.resolve(undefined)
    await Promise.all([flushing, f.closing])
    expect(await outcome).toMatchObject({ name: 'HarnessError', code: 'SESSION_FORK_PREFIX_NOT_PERSISTED' })
    expect(await f.storage.stat(childId)).toBeUndefined()
    const valid = await f.storage.create(header(childId, true), f.options)
    await valid.close()
    expect(await stored(f.storage, childId)).toEqual([...f.events, { ...marker, seq: SessionSeq(2) }])
  } finally {
    f.release.resolve(undefined)
    await outcome
  }
})

it.each(['sqlite', 'jsonl'] as const)('refuses a self-referential fork when the Session does not exist yet (%s)', async (backend) => {
  const { storage } = await fixture(backend)
  await expect(storage.create(header(childId), {
    inheritedEventCount: SessionLogOffset(0),
    parentSource: { sessionId: childId, endSeq: SessionLogOffset(0), continuation: [] },
  })).rejects.toThrow(/not found|does not exist/i)
  expect(await storage.stat(childId)).toBeUndefined()
  await expect(storage.create(header(childId, true), {
    inheritedEventCount: SessionLogOffset(1),
    parentSource: { sessionId: childId, endSeq: SessionLogOffset(1), continuation: [marker] },
  })).rejects.toThrow(/not found|does not exist/i)
  expect(await storage.stat(childId)).toBeUndefined()
})

it('leaves no JSONL child when creation is cancelled before its first write', async () => {
  const { storage } = await fixture('jsonl')
  const abort = new AbortController()
  const reason = new Error('fork cancelled')
  abort.abort(reason)
  await expect(storage.create(header(childId, true), { ...options, signal: abort.signal })).rejects.toBe(reason)
  expect(await storage.stat(childId)).toBeUndefined()
  const child = await storage.create(header(childId, true), options)
  await child.close()
})

it.each(['sqlite', 'jsonl'] as const)('refuses competing child creation and retains the committed fork after close (%s)', async (backend) => {
  const { storage } = await fixture(backend)
  const attempts = await Promise.allSettled([
    storage.create(header(childId, true), options), storage.create(header(childId, true), options),
  ])
  expect(attempts.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  const firstChild = attempts.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])[0]!
  await expect(storage.create(header(childId, true), options)).rejects.toThrow('already exists')
  expect((await firstChild.read()).events).toEqual([first, marker])
  await firstChild.close()
  await expect(storage.create(header(childId, true), options)).rejects.toThrow('already exists')
  const reader = await storage.open(childId, 'read')
  try { expect((await reader.read()).events).toEqual([first, marker]) } finally { await reader.close() }
})

it('shares an imported JSONL parent through its SQLite root segment', async () => {
  const { root, storage } = await fixture()
  const id = SessionId('legacy')
  const parentHeader = header(id)
  const path = generationLogPath(root, undefined, id, SESSION_FORMAT_VERSION, 'none')
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, JSON.stringify(toHeaderLine(parentHeader)) + '\n' + eventLines([first]) + '\n')
  const parent = await storage.open(id, 'read')
  await parent.close()
  const child = await storage.create(header(childId, true), { ...options, parentSource: { ...options.parentSource, sessionId: id } })
  await child.close()
  expect((await storage.stat(childId))?.eventCount).toBe(2)
  const db = new DatabaseSync(join(root, '.segments/sessions.sqlite'))
  try {
    expect(db.prepare('SELECT base_seq FROM segments WHERE segment_id = (SELECT head_segment_id FROM sessions WHERE session_id = ?)').get(childId)).toEqual({ base_seq: 1 })
  } finally { db.close() }
})

it.each(['sqlite', 'jsonl'] as const)('forks an empty parent after its durability checkpoint (%s)', async (backend) => {
  const { storage } = await fixture(backend)
  const pendingId = SessionId('pending')
  const parent = await storage.create(header(pendingId))
  await parent.flush(); await parent.close()
  const child = await storage.create(header(childId, true), {
    inheritedEventCount: SessionLogOffset(0), parentSource: { sessionId: pendingId, endSeq: SessionLogOffset(0),
      continuation: [{ ...marker, seq: SessionSeq(0) }] },
  })
  await child.close()
  const reader = await storage.open(childId, 'read')
  expect((await reader.read()).events).toEqual([{ ...marker, seq: SessionSeq(0) }])
  await reader.close()
})

it.each(['sqlite', 'jsonl'] as const)('materializes an empty child from a zero-length parent prefix (%s)', async (backend) => {
  const { storage } = await fixture(backend)
  const child = await storage.create(header(childId), {
    parentSource: { sessionId: parentId, endSeq: SessionLogOffset(0), continuation: [] },
  })
  await child.close()
  const reader = await storage.open(childId, 'read')
  try { expect((await reader.read()).events).toEqual([]) } finally { await reader.close() }
})

it.each(['sqlite', 'jsonl'] as const)('refuses an absent parent even for an empty prefix and releases child ownership (%s)', async (backend) => {
  const { storage } = await fixture(backend)
  await expect(storage.create(header(childId, true), {
    inheritedEventCount: SessionLogOffset(0), parentSource: {
      sessionId: SessionId('absent'), endSeq: SessionLogOffset(0), continuation: [{ ...marker, seq: SessionSeq(0) }],
    },
  })).rejects.toBeInstanceOf(SessionPersistenceNotFoundError)
  expect(await storage.stat(childId)).toBeUndefined()
  const child = await storage.create(header(childId, true), options)
  await child.close()
  expect(await stored(storage, childId)).toEqual([first, marker])
})

it.each(['sqlite', 'jsonl'] as const)('refuses a prefix longer than the parent stores and releases child ownership (%s)', async (backend) => {
  const { storage } = await fixture(backend)
  // The stored parent holds one event.
  await expect(storage.create(header(childId, true), {
    inheritedEventCount: SessionLogOffset(2),
    parentSource: { sessionId: parentId, endSeq: SessionLogOffset(2), continuation: [{ ...marker, seq: SessionSeq(2) }] },
  })).rejects.toMatchObject({
    code: 'SESSION_FORK_PREFIX_NOT_PERSISTED', message: 'Parent Session "parent" is not persisted through 2 events',
  })
  expect(await storage.stat(childId)).toBeUndefined()
  const child = await storage.create(header(childId, true), options)
  await child.close()
  expect(await stored(storage, childId)).toEqual([first, marker])
})

it.each(['sqlite', 'jsonl'] as const)('copies or shares the stored parent prefix, not events the parent adds later (%s)', async (backend) => {
  const { storage } = await fixture(backend)
  const child = await storage.create(header(childId, true), options)
  await child.close()
  const parent = await storage.open(parentId, 'write')
  const later: SessionEvent<'turn/end'> = {
    type: 'turn/end', seq: SessionSeq(1), time: 0, data: { turn: 1, reason: { kind: 'completed' } },
  }
  try { await parent.append([later]) } finally { await parent.close() }
  expect(await stored(storage, parentId)).toEqual([first, later])
  expect(await stored(storage, childId)).toEqual([first, marker])
})

it.each(['sqlite', 'jsonl'] as const)('refuses a fork whose inherited count differs from its shared prefix before reading the parent (%s)', async (backend) => {
  const { storage } = await fixture(backend)
  const open = vi.spyOn(storage, 'open')
  onTestFinished(() => { open.mockRestore() })
  await expect(storage.create(header(childId, true), {
    inheritedEventCount: SessionLogOffset(2),
    parentSource: { sessionId: parentId, endSeq: SessionLogOffset(1), continuation: [marker] },
  })).rejects.toMatchObject({
    name: 'HarnessError', code: 'SESSION_FORK_INHERITED_COUNT_MISMATCH',
    message: 'session "child": fork inherits 2 events but shares 1 with its parent',
  })
  await expect(storage.create(header(childId, true), {
    inheritedEventCount: SessionLogOffset(1),
    parentSource: { sessionId: parentId, endSeq: SessionLogOffset(1), continuation: [{ ...marker, seq: SessionSeq(2) }] },
  })).rejects.toThrow('append seq mismatch for "child": expected 1 at index 0, got 2')
  expect(open).not.toHaveBeenCalled()
  expect(await storage.stat(childId)).toBeUndefined()
})

it('materializes a JSONL parent created in this process before forking its empty prefix', async () => {
  const { storage } = await fixture('jsonl')
  const pendingId = SessionId('unmaterialized')
  const parent = await storage.create(header(pendingId))
  try {
    const child = await storage.create(header(childId, true), {
      inheritedEventCount: SessionLogOffset(0),
      parentSource: { sessionId: pendingId, endSeq: SessionLogOffset(0), continuation: [{ ...marker, seq: SessionSeq(0) }] },
    })
    await child.close()
    expect(await stored(storage, childId)).toEqual([{ ...marker, seq: SessionSeq(0) }])
    // The fork stored the parent's header, so the parent is a stored, empty Session other handles can read.
    expect(await stored(storage, pendingId)).toEqual([])
    await expect(storage.create(header(SessionId('beyond'), true), {
      inheritedEventCount: SessionLogOffset(1),
      parentSource: { sessionId: pendingId, endSeq: SessionLogOffset(1), continuation: [marker] },
    })).rejects.toMatchObject({ code: 'SESSION_FORK_PREFIX_NOT_PERSISTED' })
  } finally { await parent.close() }
})

it('releases JSONL child ownership when initial materialization fails', async () => {
  const { storage } = await fixture('jsonl')
  const failure = new Error('initial JSONL write failed')
  const persist = vi.spyOn(JsonlSessionHandle.prototype, 'append').mockRejectedValueOnce(failure)
  onTestFinished(() => { persist.mockRestore() })
  await expect(storage.create(header(childId, true), options)).rejects.toBe(failure)
  expect(await storage.stat(childId)).toBeUndefined()
  const child = await storage.create(header(childId, true), options)
  await child.close()
  const reader = await storage.open(childId, 'read')
  try { expect((await reader.read()).events).toEqual([first, marker]) } finally { await reader.close() }
})

it('retains both JSONL creation and handle-close failures', async () => {
  const { storage } = await fixture('jsonl')
  const failure = new Error('initial JSONL write failed')
  const closeFailure = new Error('write lock release failed')
  const persist = vi.spyOn(JsonlSessionHandle.prototype, 'append').mockRejectedValueOnce(failure)
  const closing = vi.spyOn(JsonlSessionHandle.prototype, 'close').mockImplementationOnce(async function (this: JsonlSessionHandle) {
    closing.mockRestore()
    await this.close()
    throw closeFailure
  })
  onTestFinished(() => { persist.mockRestore(); closing.mockRestore() })
  await expect(storage.create(header(childId, true), options)).rejects.toMatchObject({ errors: [failure, closeFailure] })
  expect(await storage.stat(childId)).toBeUndefined()
  const child = await storage.create(header(childId, true), options)
  await child.close()
})
