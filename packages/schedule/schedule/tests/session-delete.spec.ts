/** Schedule clean-up for permanently deleted Sessions. @module */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { SESSION_FORMAT_VERSION, type SessionHeader, type SessionId } from '@deepseek-ai/dsh-session'
import type {
  SessionDeletionReservation,
  SessionPersistenceRevision,
  SessionPersistenceSnapshot,
} from '@deepseek-ai/dsh-session-persistence'
import { WorkspaceRegistry, WorkspaceSessionDeleteFailedError } from '@deepseek-ai/dsh-workspace'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { brandString } from '@deepseek-ai/dsh-brand'
import { agentFor, boundTask, gatedScheduleBackend, harness, seededTask, seedTasks, taskTable } from './harness.ts'
import { MemoryMediaPool } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { createAfterScheduleRecord } from '../src/domain.ts'
import type { ScheduleId } from '../src/types.ts'

const tests: Awaited<ReturnType<typeof harness>>[] = []
afterEach(async () => {
  await Promise.all(tests.splice(0).map(test => test.ctx.fiber.dispose()))
})

const sid = (value: string): SessionId => brandString<SessionId>(value)
const rule = (id: string) => createAfterScheduleRecord(brandString<ScheduleId>(id), id, 3_600, Date.now(), id)

/** Stored header of one Session; `parent` records a subagent child. */
function storedHeader(value: string, parent?: SessionId): SessionHeader {
  return {
    version: SESSION_FORMAT_VERSION, id: sid(value), createdAt: 1, isSeeded: false,
    ...(parent === undefined ? {} : { parentSession: parent, origin: 'subagent' }),
  }
}

/** Session persistence whose root removal fails until the fault is cleared. */
class DeletionPersistence {
  readonly stored = new Map<SessionId, SessionHeader>()
  failing = true

  constructor(headers: readonly SessionHeader[]) {
    for (const header of headers) this.stored.set(header.id, header)
  }

  list(): Promise<SessionPersistenceSnapshot[]> {
    return Promise.resolve([...this.stored.values()].map(header => this.snapshot(header)))
  }

  stat(sessionId: SessionId): Promise<SessionPersistenceSnapshot | undefined> {
    const header = this.stored.get(sessionId)
    return Promise.resolve(header === undefined ? undefined : this.snapshot(header))
  }

  capabilities(): { readonly delete: boolean } {
    return { delete: true }
  }

  reserveDeletion(sessionId: SessionId): Promise<SessionDeletionReservation> {
    const release = async (): Promise<void> => {}
    return Promise.resolve({
      delete: async (): Promise<void> => {
        if (this.failing && sessionId === sid('root')) throw new Error('root removal failed')
        this.stored.delete(sessionId)
      },
      release,
      [Symbol.asyncDispose]: release,
    })
  }

  private snapshot(header: SessionHeader): SessionPersistenceSnapshot {
    return { header, revision: brandString<SessionPersistenceRevision>(`rev-${header.id}`) }
  }
}

/** Dispatch a deletion that has already settled with `deleted` gone. */
async function settledDeletion(ctx: Context, deleted: readonly SessionId[]): Promise<void> {
  await ctx.parallel('workspace/session-deleting', { sessionIds: deleted, settled: Promise.resolve({ deleted, remaining: [] }) })
}

describe('workspace/session-deleting', () => {
  it('removes tasks that deliver to a deleted Session and drops deleted reservations without notifying', async () => {
    const gone = sid('gone')
    const kept = sid('kept')
    const observer = sid('observer')
    const test = await harness({
      beforeService: (_ctx, facility) => seedTasks(facility, [
        boundTask(gone, rule('active'), { involvedSessionIds: [gone, observer] }),
        boundTask(gone, rule('paused'), { status: 'paused' }),
        seededTask(rule('reserved-once'), { kind: 'new_once', sessionId: gone, create: {} }),
        boundTask(kept, rule('other')),
        seededTask(rule('fresh-reserved'), { kind: 'new', create: {} }, { pendingDelivery: { targetSessionId: gone } }),
        seededTask(rule('fresh-elsewhere'), { kind: 'new', create: {} }, { pendingDelivery: { targetSessionId: kept } }),
        seededTask(rule('fresh-idle'), { kind: 'new', create: {} }),
      ]),
    })
    tests.push(test)
    const watcher = await agentFor(test.ctx, 'observer')
    test.ctx.effect(() => test.ctx.agents.enter(watcher))
    const changed = vi.fn()
    test.ctx.on('schedule/changed', changed)

    await settledDeletion(test.ctx, [gone, sid('unrelated')])

    const table = taskTable(test.ctx)
    await vi.waitFor(() => { expect([...table.keys()].sort()).toEqual(['fresh-elsewhere', 'fresh-idle', 'fresh-reserved', 'other']) })
    expect(table.get(brandString<ScheduleId>('fresh-reserved'))?.pendingDelivery).toBeUndefined()
    expect(table.get(brandString<ScheduleId>('fresh-elsewhere'))?.pendingDelivery).toEqual({ targetSessionId: kept })
    expect(changed).toHaveBeenCalled()
    await vi.waitFor(() => { expect(test.flush).not.toHaveBeenCalled() })
    expect(watcher.inject).not.toHaveBeenCalled()
  })

  it('leaves the table untouched and silent when no task names a deleted Session', async () => {
    const test = await harness({
      beforeService: (_ctx, facility) => seedTasks(facility, [boundTask(sid('kept'), rule('other'))]),
    })
    tests.push(test)
    const changed = vi.fn()
    test.ctx.on('schedule/changed', changed)
    await settledDeletion(test.ctx, [sid('gone')])
    // A deletion that left its only member in place removes nothing.
    await test.ctx.parallel('workspace/session-deleting', {
      sessionIds: [sid('kept')], settled: Promise.resolve({ deleted: [], remaining: [sid('kept')] }),
    })
    // A management call queues behind the clean-up, so the clean-up has run once it returns.
    expect(await test.service.deleteInactive()).toEqual({ deleted: 0 })
    expect([...taskTable(test.ctx).keys()]).toEqual(['other'])
    expect(changed).not.toHaveBeenCalled()
  })

  it('keeps a survivor\'s tasks through a failed deletion, then removes them on the retry', async () => {
    const root = sid('root')
    const child = sid('child')
    const persistence = new DeletionPersistence([storedHeader('root'), storedHeader('child', root)])
    const test = await harness({
      persistence,
      beforeService: (_ctx, facility) => seedTasks(facility, [
        boundTask(root, rule('root-task')),
        boundTask(child, rule('child-task')),
      ]),
    })
    tests.push(test)
    await test.ctx.plugin(WorkspaceRegistry)

    await expect(test.ctx.workspaceRegistry.deleteSession(root))
      .rejects.toBeInstanceOf(WorkspaceSessionDeleteFailedError)
    // The child's removal succeeded, so the deletion announces only that member.
    await vi.waitFor(() => { expect([...taskTable(test.ctx).keys()]).toEqual(['root-task']) })

    persistence.failing = false
    await test.ctx.workspaceRegistry.deleteSession(root)
    await vi.waitFor(() => { expect([...taskTable(test.ctx).keys()]).toEqual([]) })
  })

  it('retries the clean-up batch in the next queue slot when the batch write fails', async () => {
    const pool = new MemoryMediaPool()
    let failing = true
    const backend = gatedScheduleBackend(pool, {
      deleteRecords: async (table) => {
        if (failing && table === 'tasks') throw new Error('batch unavailable')
      },
    })
    const gone = sid('gone')
    const test = await harness({
      pool,
      backend,
      beforeService: (_ctx, facility) => seedTasks(facility, [boundTask(gone, rule('active'))]),
    })
    tests.push(test)
    const warn = vi.spyOn(test.ctx.logger, 'warn').mockImplementation(() => undefined)

    await settledDeletion(test.ctx, [gone])
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('removing the tasks of deleted Sessions failed'))
    })
    expect([...taskTable(test.ctx).keys()]).toEqual(['active'])

    // A queued slot retries the batch before its own work; a second refusal keeps the Session queued.
    expect(await test.service.deleteInactive()).toEqual({ deleted: 0 })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('failed again'))
    expect([...taskTable(test.ctx).keys()]).toEqual(['active'])

    failing = false
    expect(await test.service.deleteInactive()).toEqual({ deleted: 0 })
    expect([...taskTable(test.ctx).keys()]).toEqual([])
  })

  it('keeps the task and reports when a delivery cannot remove its deleted Session', async () => {
    const pool = new MemoryMediaPool()
    const backend = gatedScheduleBackend(pool, {
      deleteRecords: async (table) => {
        if (table === 'tasks') throw new Error('batch unavailable')
      },
    })
    const gone = sid('gone')
    const test = await harness({
      pool,
      backend,
      persistence: { stat: async () => undefined },
      beforeService: (_ctx, facility) => seedTasks(facility, [boundTask(gone, rule('once'))]),
    })
    tests.push(test)
    const warn = vi.spyOn(test.ctx.logger, 'warn').mockImplementation(() => undefined)
    test.resolve.mockRejectedValue(
      new RemoteError('session/not-found', `Session ${gone} does not exist`, { sessionId: gone }),
    )

    await expect(test.service.run({ id: brandString<ScheduleId>('once') })).rejects.toThrow('does not exist')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('removing tasks of deleted session(s)'))
    expect([...taskTable(test.ctx).keys()]).toEqual(['once'])
  })

  it('removes the task when a run finds its target Session gone', async () => {
    const gone = sid('gone')
    const test = await harness({
      persistence: { stat: async () => undefined },
      beforeService: (_ctx, facility) => seedTasks(facility, [boundTask(gone, rule('once'))]),
    })
    tests.push(test)
    test.resolve.mockRejectedValue(
      new RemoteError('session/not-found', `Session ${gone} does not exist`, { sessionId: gone }),
    )

    await expect(test.service.run({ id: brandString<ScheduleId>('once') })).rejects.toThrow('does not exist')
    expect([...taskTable(test.ctx).keys()]).toEqual([])
  })

  it('keeps the task when a delivery reports a missing target that persistence still stores', async () => {
    const existing = sid('existing')
    const test = await harness({
      beforeService: (_ctx, facility) => seedTasks(facility, [boundTask(existing, rule('once'))]),
    })
    tests.push(test)
    test.resolve.mockRejectedValue(
      new RemoteError('session/not-found', `Session ${existing} cannot be resumed`, { sessionId: existing }),
    )

    await expect(test.service.run({ id: brandString<ScheduleId>('once') })).rejects.toThrow('cannot be resumed')
    expect([...taskTable(test.ctx).keys()]).toEqual(['once'])
  })

  it('keeps the task when checking a missing target Session fails', async () => {
    const gone = sid('gone')
    const test = await harness({
      persistence: { stat: async () => { throw new Error('stat offline') } },
      beforeService: (_ctx, facility) => seedTasks(facility, [boundTask(gone, rule('once'))]),
    })
    tests.push(test)
    const warn = vi.spyOn(test.ctx.logger, 'warn').mockImplementation(() => undefined)
    test.resolve.mockRejectedValue(
      new RemoteError('session/not-found', `Session ${gone} does not exist`, { sessionId: gone }),
    )

    await expect(test.service.run({ id: brandString<ScheduleId>('once') })).rejects.toThrow('does not exist')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('checking deleted target session'))
    expect([...taskTable(test.ctx).keys()]).toEqual(['once'])
  })

  it('removes tasks when a due delivery finds the target Session deleted', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime('2026-09-16T00:00:00Z')
      const gone = sid('gone')
      const test = await harness({
        persistence: { stat: async () => undefined },
        beforeService: (_ctx, facility) => seedTasks(facility, [boundTask(gone, rule('due'))]),
      })
      tests.push(test)
      const agent = await agentFor(test.ctx, gone)
      test.resolve.mockResolvedValue({ agent })
      test.flush.mockRejectedValue(
        new RemoteError('session/not-found', `Session ${gone} does not exist`, { sessionId: gone }),
      )
      vi.spyOn(test.ctx.logger, 'warn').mockImplementation(() => undefined)

      await vi.advanceTimersByTimeAsync(3_600_000)
      await vi.waitFor(() => { expect([...taskTable(test.ctx).keys()]).toEqual([]) })
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a task creating a new Session when a delivery reports a missing target', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime('2026-09-16T00:00:00Z')
      const test = await harness({
        beforeService: (_ctx, facility) => seedTasks(facility, [seededTask(rule('new-due'), { kind: 'new', create: {} })]),
      })
      tests.push(test)
      const agent = await agentFor(test.ctx, 'created')
      test.resolve.mockResolvedValue({ agent })
      test.flush.mockRejectedValue(new RemoteError('session/not-found', 'Session missing', { sessionId: sid('missing') }))
      const warn = vi.spyOn(test.ctx.logger, 'warn').mockImplementation(() => undefined)

      await vi.advanceTimersByTimeAsync(3_600_000)
      await vi.waitFor(() => { expect(warn).toHaveBeenCalled() })
      expect([...taskTable(test.ctx).keys()]).toEqual(['new-due'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('withdraws the listener with the plugin', async () => {
    const test = await harness()
    tests.push(test)
    const listeners = () => test.ctx.events._hooks['workspace/session-deleting']?.length ?? 0
    const armed = listeners()
    await test.fiber.dispose()
    expect(listeners()).toBe(armed - 1)
  })
})
