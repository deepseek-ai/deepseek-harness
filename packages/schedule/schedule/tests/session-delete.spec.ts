/** Schedule clean-up for permanently deleted Sessions. @module */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'
import { agentFor, boundTask, harness, seededTask, seedTasks, taskTable } from './harness.ts'
import { createAfterScheduleRecord } from '../src/domain.ts'
import type { ScheduleId } from '../src/types.ts'

const tests: Awaited<ReturnType<typeof harness>>[] = []
afterEach(async () => {
  await Promise.all(tests.splice(0).map(test => test.ctx.fiber.dispose()))
})

const sid = (value: string): SessionId => brandString<SessionId>(value)
const rule = (id: string) => createAfterScheduleRecord(brandString<ScheduleId>(id), id, 3_600, Date.now(), id)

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

    await test.ctx.parallel('workspace/session-deleting', { sessionIds: [gone, sid('unrelated')] })

    const table = taskTable(test.ctx)
    expect([...table.keys()].sort()).toEqual(['fresh-elsewhere', 'fresh-idle', 'fresh-reserved', 'other'])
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
    await test.ctx.parallel('workspace/session-deleting', { sessionIds: [sid('gone')] })
    expect([...taskTable(test.ctx).keys()]).toEqual(['other'])
    expect(changed).not.toHaveBeenCalled()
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
