/**
 * Unit tests for the backend-shared storage validation helpers and the
 * stable error vocabulary.
 */

import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SESSION_FORMAT_VERSION, type SessionId } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import {
  SessionAlreadyExistsError,
  SessionAlreadyOwnedError,
  SessionFormatUnsupportedError,
  SessionHandleClosedError,
  SessionOwnershipLostError,
  SessionPersistence,
  SessionPersistenceCorruptionError,
  SessionPersistenceNotFoundError,
  SessionReadOnlyError,
  SESSION_FORK_INHERITED_COUNT_MISMATCH,
  assertContiguous,
  assertStoredId,
  assertVersion,
  checkForkSource,
  materializeAppendBatch,
  sessionFormatVersionRefusal,
  validateStoredEvents,
} from '../src/index.ts'
import type { SessionLocation } from '../src/index.ts'
import { meta } from './contract.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

const LOCATION: SessionLocation = { kind: 'jsonl', path: '/store/session.jsonl' }

/** A stored user/message event with a well-formed identified message. */
function userMessage(seq: number): SessionEvent {
  return {
    type: 'user/message',
    seq,
    time: seq + 1,
    data: {
      id: 'stored-user',
      role: 'user',
      content: [{ type: 'text', text: 'hi' }],
      source: { kind: 'user' },
    },
    surfaceOp: 'append',
  } as unknown as SessionEvent
}

describe('assertStoredId', () => {
  it('accepts a bound header and names both ids on a mismatch', () => {
    const m = meta('bound')
    expect(() => { assertStoredId(m.id, m) }).not.toThrow()
    expect(() => { assertStoredId(brandString<SessionId>('requested'), m) })
      .toThrow('stored session identity mismatch: requested "requested", header contains "bound"')
  })
})

describe('assertVersion', () => {
  it('accepts the current format version', () => {
    expect(() => { assertVersion(meta('current')) }).not.toThrow()
  })

  it('refuses a newer version with the upgrade direction and the artifact location', () => {
    const newer = { ...meta('newer'), version: SESSION_FORMAT_VERSION + 42 }
    let refusal: unknown
    try {
      assertVersion(newer, LOCATION)
    } catch (error) {
      refusal = error
    }
    expect(refusal).toBeInstanceOf(SessionFormatUnsupportedError)
    expect((refusal as Error).message).toContain('written by a newer harness — upgrade the harness to open it')
    expect((refusal as Error).message).toContain(`(raw log: ${LOCATION.path})`)
    expect((refusal as SessionFormatUnsupportedError).location).toBe(LOCATION)
  })

  it('refuses an older version without a location suffix when the backend has no artifact', () => {
    const older = { ...meta('older'), version: SESSION_FORMAT_VERSION - 1 }
    let refusal: unknown
    try {
      assertVersion(older)
    } catch (error) {
      refusal = error
    }
    expect(refusal).toBeInstanceOf(SessionFormatUnsupportedError)
    expect((refusal as Error).message).toBe(sessionFormatVersionRefusal('older', SESSION_FORMAT_VERSION - 1))
    expect((refusal as Error).message).toContain('this build ships no upgrade path for it')
    expect((refusal as Error).message).not.toContain('raw log')
    expect((refusal as SessionFormatUnsupportedError).location).toBeUndefined()
  })
})

describe('sessionFormatVersionRefusal', () => {
  it('states the direction for newer and older stored versions', () => {
    expect(sessionFormatVersionRefusal('s', SESSION_FORMAT_VERSION + 1))
      .toBe(`session "s" uses log format v${SESSION_FORMAT_VERSION + 1}, but this harness reads only v${SESSION_FORMAT_VERSION}: the log was written by a newer harness — upgrade the harness to open it`)
    expect(sessionFormatVersionRefusal('s', SESSION_FORMAT_VERSION - 1))
      .toBe(`session "s" uses log format v${SESSION_FORMAT_VERSION - 1}, older than the supported v${SESSION_FORMAT_VERSION}, and this build ships no upgrade path for it`)
  })
})

describe('validateStoredEvents', () => {
  it('adopts and freezes the events in place, returning the same array', () => {
    const m = meta('adopted')
    const events = [
      { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
      userMessage(1),
    ] as SessionEvent[]
    const validated = validateStoredEvents(m, events)
    expect(validated).toBe(events)
    expect(Object.isFrozen(validated[1]!.data)).toBe(true)
  })

  it('adopts a merge-extended turn/end reason outside the closed built-in set', () => {
    const m = meta('extended-reason')
    const events = [
      { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
      { type: 'turn/end', seq: 1, time: 2, data: { turn: 1, reason: { kind: 'plugin/custom-outcome' } } },
    ] as SessionEvent[]
    expect(validateStoredEvents(m, events)).toBe(events)
  })

  it('refuses an unknown event type before adopting anything', () => {
    const m = meta('unknown-type')
    const events = [
      { type: 'mystery/event', seq: 0, time: 1, data: {} },
    ] as unknown as SessionEvent[]
    expect(() => validateStoredEvents(m, events)).toThrow(SessionFormatUnsupportedError)
    expect(() => validateStoredEvents(m, events)).toThrow(
      'session "unknown-type" contains event type "mystery/event" (seq 0) unknown to this harness',
    )
    // With an artifact, the refusal points at the raw log.
    let refusal: unknown
    try {
      validateStoredEvents(m, events, LOCATION)
    } catch (error) {
      refusal = error
    }
    expect((refusal as Error).message).toContain(`(raw log: ${LOCATION.path})`)
    expect((refusal as SessionFormatUnsupportedError).location).toBe(LOCATION)
  })

  it('retains an unknown event type its writer marked ignorable', () => {
    const m = meta('ignorable-unknown')
    const events = [
      { type: 'foreign/telemetry', seq: 0, time: 1, data: {}, ignorable: true },
    ] as unknown as SessionEvent[]
    expect(validateStoredEvents(m, events)).toBe(events)
    expect(events[0]).toMatchObject({ type: 'foreign/telemetry', ignorable: true })
  })

  it('refuses the retired request/header "fallback" reason while accepting current headers', () => {
    const m = meta('retired-reason')
    const retired = [
      {
        type: 'request/header',
        seq: 0,
        time: 1,
        data: { header: { config: { provider: 'mock', model: 'legacy' } }, reason: 'fallback' },
      },
    ] as unknown as SessionEvent[]
    expect(() => validateStoredEvents(m, retired)).toThrow(SessionFormatUnsupportedError)
    expect(() => validateStoredEvents(m, retired)).toThrow(
      'session "retired-reason" contains a request/header event (seq 0) with the unsupported legacy reason "fallback"',
    )

    const current = [
      {
        type: 'request/header',
        seq: 0,
        time: 1,
        data: { header: { config: { provider: 'mock', model: 'current' } }, reason: 'initial' },
      },
    ] as unknown as SessionEvent[]
    expect(validateStoredEvents(m, current)).toBe(current)
  })

  it('wraps a record validation failure as corruption with its cause', () => {
    const m = meta('damaged')
    const events = [
      {
        type: 'user/message',
        seq: 0,
        time: 1,
        // No identified message: adoption refuses the record.
        data: { role: 'user', content: [], source: { kind: 'user' } },
        surfaceOp: 'append',
      },
    ] as unknown as SessionEvent[]
    let failure: unknown
    try {
      validateStoredEvents(m, events)
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(SessionPersistenceCorruptionError)
    expect((failure as Error).message).toContain('stored session "damaged" failed validation')
    expect((failure as Error).message).toContain('lacks an identified message')
    expect((failure as Error).cause).toBeInstanceOf(Error)
  })

  it('passes an adoption-side format refusal through unwrapped', () => {
    // The adoption step may itself refuse a record as unsupported rather than
    // damaged; such a refusal must reach the caller as-is, never rebranded as
    // corruption.
    const m = meta('adoption-refusal')
    const passthrough = new SessionFormatUnsupportedError('refused during adoption')
    const trap = {
      type: 'user/message',
      seq: 0,
      time: 1,
      get data(): never {
        throw passthrough
      },
    } as unknown as SessionEvent
    expect(() => validateStoredEvents(m, [trap])).toThrow(passthrough)
  })
})

describe('materializeAppendBatch', () => {
  it('returns a detached lossless-JSON snapshot of the batch', () => {
    const original = [
      { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
    ] as SessionEvent[]
    const batch = materializeAppendBatch(original)
    expect(batch).not.toBe(original)
    expect(batch).toEqual(original)
    // The snapshot is detached: mutating the caller's batch afterwards cannot
    // change what a backend persists.
    ;(original[0]!.data as { turn: number }).turn = 99
    expect((batch[0]!.data as { turn: number }).turn).toBe(1)
  })

  it('rejects every non-JSON value, not only BigInt', () => {
    // Every value `snapshotJsonValue` refuses must be refused here — a backend
    // passing this helper cannot accept values that corrupt the durable
    // round-trip.
    const cyclic: Record<string, unknown> = { type: 'text', text: 'x' }
    cyclic['self'] = cyclic
    const badValues: unknown[] = [
      1n,                  // BigInt
      undefined,           // dropped by JSON.stringify
      Infinity,            // → null
      () => 0,             // function
      Symbol('s'),         // symbol
      new Map(),           // exotic object
      cyclic,              // circular ref
    ]
    for (const bad of badValues) {
      const events = [
        { type: 'turn/start', seq: 0, time: 1, data: { turn: 1, extra: bad } },
      ] as unknown as SessionEvent[]
      expect(() => materializeAppendBatch(events)).toThrow(TypeError)
      expect(() => materializeAppendBatch(events)).toThrow(/losslessly JSON-serializable/)
    }
  })
})

describe('assertContiguous', () => {
  it('accepts a batch continuing exactly at the cursor', () => {
    const events = [
      { type: 'turn/start', seq: 6, time: 1, data: { turn: 2 } },
      { type: 'turn/end', seq: 7, time: 2, data: { turn: 2, reason: { kind: 'completed' } } },
    ] as SessionEvent[]
    expect(() => { assertContiguous(brandString<SessionId>('ok'), events, 6) }).not.toThrow()
    expect(() => { assertContiguous(brandString<SessionId>('ok'), [], 6) }).not.toThrow()
  })

  it('names the expected seq for a stale batch and for a mid-batch gap', () => {
    const stale = [
      { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
    ] as SessionEvent[]
    expect(() => { assertContiguous(brandString<SessionId>('stale'), stale, 6) })
      .toThrow('append seq mismatch for "stale": expected 6 at index 0, got 0')

    const gapped = [
      { type: 'turn/start', seq: 6, time: 1, data: { turn: 2 } },
      { type: 'turn/end', seq: 8, time: 2, data: { turn: 2, reason: { kind: 'completed' } } },
    ] as SessionEvent[]
    expect(() => { assertContiguous(brandString<SessionId>('gapped'), gapped, 6) })
      .toThrow('append seq mismatch for "gapped": expected 7 at index 1, got 8')
  })
})

describe('checkForkSource', () => {
  const child = brandString<SessionId>('child')
  const seeded = { ...meta(child), isSeeded: true }
  const marker = (seq: number): SessionEvent[] => [
    { type: 'session/end-seed', seq, time: 1, data: { inherited: true } },
  ] as SessionEvent[]

  it('accepts a seeded fork whose inherited count equals the shared prefix and whose continuation starts there', () => {
    expect(checkForkSource(child, seeded, 2, { endSeq: 2, continuation: marker(2) })).toBeUndefined()
    expect(checkForkSource(child, seeded, 0, { endSeq: 0, continuation: marker(0) })).toBeUndefined()
  })

  it('accepts an unseeded child, which inherits nothing and may omit the count', () => {
    expect(checkForkSource(child, meta(child), undefined, { endSeq: 0, continuation: [] })).toBeUndefined()
    expect(checkForkSource(child, meta(child), 0, { endSeq: 0, continuation: [] })).toBeUndefined()
  })

  it.each([
    [3, 2, 'session "child": fork inherits 3 events but shares 2 with its parent'],
    [1, 2, 'session "child": fork inherits 1 events but shares 2 with its parent'],
    [undefined, 2, 'session "child": fork inherits undefined events but shares 2 with its parent'],
  ] as const)('reports a seeded inherited count of %s against a shared prefix of %i', (inherited, endSeq, message) => {
    expect(checkForkSource(child, seeded, inherited, { endSeq, continuation: marker(endSeq) })).toBe(message)
  })

  it('throws for a continuation that does not start at the shared prefix end', () => {
    expect(() => checkForkSource(child, seeded, 2, { endSeq: 2, continuation: marker(3) }))
      .toThrow('append seq mismatch for "child": expected 2 at index 0, got 3')
  })

  it('names the stable code every backend raises the mismatch with', () => {
    expect(SESSION_FORK_INHERITED_COUNT_MISMATCH).toBe('SESSION_FORK_INHERITED_COUNT_MISMATCH')
  })
})

describe('error vocabulary', () => {
  it('carries stable names, messages, and the session id', () => {
    const id = brandString<SessionId>('errored')
    const notFound = new SessionPersistenceNotFoundError(id)
    expect(notFound.name).toBe('SessionPersistenceNotFoundError')
    expect(notFound.sessionId).toBe(id)
    expect(notFound.message).toBe('session "errored" not found')

    const exists = new SessionAlreadyExistsError(id)
    expect(exists.name).toBe('SessionAlreadyExistsError')
    expect(exists.message).toBe('session "errored" already exists')

    const owned = new SessionAlreadyOwnedError(id)
    expect(owned.name).toBe('SessionAlreadyOwnedError')
    expect(owned.message).toBe('session "errored" is already owned by an active write handle')

    const readOnly = new SessionReadOnlyError(id, 'append')
    expect(readOnly.name).toBe('SessionReadOnlyError')
    expect(readOnly.message).toBe('session "errored": append is not available on a read handle')

    const lost = new SessionOwnershipLostError(id)
    expect(lost.name).toBe('SessionOwnershipLostError')
    expect(lost.message).toBe('session "errored": write ownership was lost; close this handle and reopen')

    const closed = new SessionHandleClosedError(id, 'flush')
    expect(closed.name).toBe('SessionHandleClosedError')
    expect(closed.message).toBe('session "errored": flush on a closed handle')

    const cause = new Error('detail')
    const corruption = new SessionPersistenceCorruptionError('bad log', { cause })
    expect(corruption.name).toBe('SessionPersistenceCorruptionError')
    expect(corruption.cause).toBe(cause)
  })
})

describe('session-persistence/flush coalescing', () => {
  class ProbePersistence extends SessionPersistence {
    constructor(ctx: Context, located = true) { super(ctx, located ? { kind: 'probe', root: '/store' } : undefined) }
    notify(id: string): void { this.notifyFlushed(brandString<SessionId>(id)) }
    override create(): Promise<never> { return Promise.reject(new Error('unused')) }
    override open(): Promise<never> { return Promise.reject(new Error('unused')) }
    override async flush(): Promise<void> {}
    override stat(): Promise<undefined> { return Promise.resolve(undefined) }
    override list(): Promise<readonly []> { return Promise.resolve([]) }
    override capabilities(): { readonly delete: boolean } { return { delete: false } }
    override reserveDeletion(): Promise<never> { return Promise.reject(new Error('unused')) }
  }

  it('coalesces writes over the window, contains throwing observers, and drains on demand or teardown', async () => {
    vi.useFakeTimers()
    try {
      const ctx = new Context()
      const warns: string[] = []
      vi.spyOn(ctx.logger, 'warn').mockImplementation((msg: unknown) => { warns.push(String(msg)) })
      const batches: (readonly SessionId[])[] = []
      ctx.on('session-persistence/flush', (ids) => { batches.push(ids) })
      ctx.on('session-persistence/flush', () => { throw new Error('sync observer failure') })
      let probe!: ProbePersistence
      const fiber = ctx.use({
        name: 'probe-persistence',
        apply(inner: Context) { probe = new ProbePersistence(inner) },
      })
      await fiber
      expect(probe.persistenceId).toBe('["probe","/store"]')
      probe.notify('a')
      probe.notify('b')
      probe.notify('a')
      expect(batches).toEqual([])
      // The coalescing window is 200 ms.
      await vi.advanceTimersByTimeAsync(200)
      expect(batches).toEqual([['a', 'b']])
      expect(warns.some(w => w.includes('sync observer failure'))).toBe(true)

      // An explicit drain cancels the timer and emits immediately.
      probe.notify('c')
      probe.drainFlushed()
      expect(batches).toEqual([['a', 'b'], ['c']])

      // Teardown drains any remaining buffered IDs.
      probe.notify('d')
      await fiber.dispose()
      expect(batches).toEqual([['a', 'b'], ['c'], ['d']])
    } finally {
      vi.useRealTimers()
    }
  })

  it('contains rejected asynchronous observers without an unhandled rejection', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    onTestFinished(() => { process.off('unhandledRejection', unhandled) })
    const ctx = new Context()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const batches: (readonly SessionId[])[] = []
    // oxlint-disable-next-line typescript/no-misused-promises -- deliberate rejection exercises notification containment
    ctx.on('session-persistence/flush', () => Promise.reject(new Error('async observer failure')))
    ctx.on('session-persistence/flush', (ids) => { batches.push(ids) })
    let probe!: ProbePersistence
    const fiber = ctx.use({ name: 'probe-persistence', apply(inner: Context) { probe = new ProbePersistence(inner) } })
    await fiber
    probe.notify('a')
    probe.drainFlushed()
    expect(batches).toEqual([['a']])
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith('session-persistence/flush listener rejected: Error: async observer failure')
    })
    await new Promise(resolve => setImmediate(resolve))
    expect(unhandled).not.toHaveBeenCalled()
    await fiber.dispose()
  })

  it('records nothing and opens no window while no observer listens', async () => {
    vi.useFakeTimers()
    try {
      const ctx = new Context()
      let probe!: ProbePersistence
      const fiber = ctx.use({ name: 'probe-persistence', apply(inner: Context) { probe = new ProbePersistence(inner, false) } })
      await fiber
      // A backend without a location shares no derived cache identity.
      expect(probe.persistenceId).toBeUndefined()
      probe.notify('a')
      expect(vi.getTimerCount()).toBe(0)
      const batches: (readonly SessionId[])[] = []
      ctx.on('session-persistence/flush', (ids) => { batches.push(ids) })
      probe.drainFlushed()
      expect(batches).toEqual([])
      probe.notify('b')
      await fiber.dispose()
      expect(batches).toEqual([['b']])
    } finally {
      vi.useRealTimers()
    }
  })
})
