/** Session-log validation retains construction errors and ownership without replaying the surface. */
import { brandString } from '@deepseek-ai/dsh-brand'
import { buildSessionHeader, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { validateSessionLog } from '@deepseek-ai/dsh-session-store'
import { createUnpublishedSession, replaySessionFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { describe, expect, it } from 'vitest'
import { memoryContext } from './context.ts'
import { memoryDataProvider } from './fixtures.ts'

const id = brandString<SessionId>('checked-log')
const event = (): SessionEvent => ({ type: 'turn/start', seq: SessionSeq(0), time: 0, data: { turn: 1 } })

describe('checkSessionLog', () => {
  it('copies borrowed inputs but adopts restored inputs without adding a lifecycle marker', async () => {
    const ctx = await memoryContext()
    const provider = memoryDataProvider(ctx, 'checkSessionLog ownership test')
    const header = buildSessionHeader(id)
    const events = [event()]
    const copied = await provider.create(header, { seed: events })
    expect(copied.header).toEqual(header)
    expect(copied.header).not.toBe(header)
    expect(Object.isFrozen(copied.header)).toBe(true)
    expect(copied.snapshotEvents()).toEqual(events)
    expect(copied.snapshotEvents()[0]).not.toBe(events[0])
    expect(Object.isFrozen(copied.snapshotEvents()[0]?.data)).toBe(true)
    expect(copied.inheritedEventCount).toBe(0)
    for (const mode of ['detached', 'shared-frozen'] as const) {
      const restoredHeader = { ...header }
      const restored = provider.replayDecodedLog({
        header: restoredHeader,
        events,
        inheritedEventCount: SessionLogOffset(0),
        eventState: mode,
      })
      expect(restored.header).toBe(restoredHeader)
      expect(Object.isFrozen(restoredHeader)).toBe(true)
      expect(restored.snapshotEvents()[0]).toBe(events[0])
      expect(restored.snapshotEvents()).toHaveLength(1)
    }
  })

  it.each(['snapshot', 'detached', 'shared-frozen'] as const)('reports event and cut errors before surface replay in %s mode', async (mode) => {
    const ctx = await memoryContext()
    const provider = memoryDataProvider(ctx, 'checkSessionLog validation test')
    const [unknownSurface] = JSON.parse('[{"type":"fixture/unknown","seq":0,"time":0,"data":{},"surfaceOp":"append"}]') as [SessionEvent]
    const cases = [
      {
        events: [unknownSurface, { ...event(), seq: SessionSeq(2) }], cut: SessionLogOffset(0),
        message: 'seed event at index 1 has seq 2 (expected 1); seed must be contiguous from 0',
      },
      {
        events: [unknownSurface], cut: SessionLogOffset(1),
        message: 'unseeded session inherited event count must be 0',
      },
    ]
    for (const { events, cut, message } of cases) {
      const header = buildSessionHeader(id)
      if (mode === 'snapshot') {
        await expect(provider.create(header, { seed: events, inheritedEventCount: cut })).rejects.toThrow(message)
        await expect(createUnpublishedSession(ctx, {
          id, header, seed: events, inheritedEventCount: cut,
        })).rejects.toThrow(message)
      } else {
        expect(() => provider.replayDecodedLog({
          header, events, inheritedEventCount: cut, eventState: mode,
        })).toThrow(message)
        expect(() => replaySessionFixture(ctx, {
          id, events, header, inheritedEventCount: cut, eventState: mode,
        })).toThrow(message)
      }
      expect(() => { validateSessionLog(header, events, cut, mode === 'snapshot' ? undefined : mode) }).toThrow(message)
    }
  })

  it('leaves surface admission to Session construction and complete-log validation', async () => {
    const ctx = await memoryContext()
    const provider = memoryDataProvider(ctx, 'checkSessionLog surface test')
    const header = buildSessionHeader(id)
    const events = JSON.parse('[{"type":"fixture/unknown","seq":0,"time":0,"data":{},"surfaceOp":"append"}]') as SessionEvent[]
    expect((await provider.create(header, { seed: events })).snapshotEvents()).toEqual(events)
    await expect(createUnpublishedSession(ctx, { id, header, seed: events })).rejects
      .toThrow('invalid seed event at index 0')
    expect(() => { validateSessionLog(header, events) }).toThrow('invalid seed event at index 0')
  })
})
