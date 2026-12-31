import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { expect, it, vi } from 'vitest'
import { createAfterScheduleRecord } from '../src/domain.ts'
import type { ScheduleId } from '../src/types.ts'
import { ScheduleRuntime } from '../src/runtime.ts'
import type { ScheduleTask } from '../src/storage.ts'
import { boundTask } from './harness.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

it('acknowledges the real synchronous inbox splice after flush without claiming model execution', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-09-16T00:00:02.000Z'))
  const ctx = new Context()
  try {
    await mountAgentLoopTestDependencies(ctx)
    const loop = await mountAgentLoopTestHarness(ctx)
    const agent = await loop.create(brandString<SessionId>('delivery-owner'))
    // Maintenance holds model execution while the production followup still records inbox input.
    const releaseMaintenance = Promise.withResolvers<undefined>()
    const maintenance = agent.runMaintenance(() => releaseMaintenance.promise)
    try {
      const resolve = vi.fn(async (_sessionId: SessionId) => ({ agent }))
      ctx.provide('sessionController', { resolveAgent: resolve } as never)
      const record = createAfterScheduleRecord(brandString<ScheduleId>('receipt'), 'Inbox only', 1, Date.now() - 2000, 'Inbox only')
      const seeded = boundTask(agent.session.id, record)
      const tasks: ScheduleTask[] = [seeded]
      const flushStarted = Promise.withResolvers<undefined>()
      const releaseFlush = Promise.withResolvers<undefined>()
      let eventsAtFlush: readonly SessionEvent[] = []
      ctx.on('session/flush', (session) => {
        eventsAtFlush = session.snapshotEvents()
        flushStarted.resolve(undefined)
        return releaseFlush.promise
      })
      const commit = vi.fn(async (task: ScheduleTask) => { tasks[0] = task })
      const runtime = new ScheduleRuntime(ctx, () => tasks, work => work(), commit, () => {}, {
        retention: { days: 30, records: 200 }, newSessionIntervalMs: 3_600_000,
      }, async sessionId => (await resolve(sessionId)).agent, () => ctx.get('sessionController'), async () => undefined, async () => {})
      try {
        runtime.requestDrive()
        await flushStarted.promise
        expect(resolve).toHaveBeenCalledWith(agent.session.id)
        const inserted = eventsAtFlush.flatMap(event => event.type === 'agent/inbox/spliced' ? event.data.inserted : [])
        expect(inserted).toHaveLength(1)
        expect(inserted[0]?.source).toEqual({ kind: 'schedule' })
        expect(agent.inbox.nextTurn).toEqual(inserted)
        expect(commit).not.toHaveBeenCalled()
        expect(tasks).toEqual([seeded])
        vi.setSystemTime(new Date('2026-09-16T00:00:03.000Z'))
        releaseFlush.resolve(undefined)
        await runtime.dispose()
        expect(commit).toHaveBeenCalledTimes(1)
        const receipt = {
          scheduledAt: record.scheduledAt, deliveredAt: '2026-09-16T00:00:03.000Z', messageId: inserted[0]!.id,
          targetSessionId: agent.session.id,
        }
        expect(tasks).toEqual([{
          ...seeded, status: 'ended', updatedAt: receipt.deliveredAt, lastDelivery: receipt,
          deliveryHistory: {
            records: [{ ...receipt, prompt: 'Inbox only' }], earlierRecordsUnavailable: false, earlierRecordsPruned: false,
          },
        }])
        expect(agent.inbox.nextTurn).toEqual(inserted)
        expect(agent.session.snapshotEvents().some(event => event.type === 'assistant/message')).toBe(false)
      } finally {
        releaseFlush.resolve(undefined)
        await runtime.dispose()
      }
    } finally {
      agent.cancel({ kind: 'user' })
      releaseMaintenance.resolve(undefined)
      await maintenance
    }
  } finally {
    await ctx.fiber.dispose()
    vi.useRealTimers()
  }
})
