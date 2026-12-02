/** Session-log validation retains construction errors and ownership without replaying the surface. */
import { brandString } from '@deepseek-ai/dsh-brand'
import { describe, expect, it } from 'vitest'
import { buildSessionHeader, checkSessionLog, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { Session, validateSessionLog } from '@deepseek-ai/dsh-session-store'

const id = brandString<SessionId>('checked-log')
const event = (): SessionEvent => ({ type: 'turn/start', seq: SessionSeq(0), time: 0, data: { turn: 1 } })

describe('checkSessionLog', () => {
  it('copies borrowed inputs but adopts restored inputs without adding a lifecycle marker', () => {
    const header = buildSessionHeader(id)
    const events = [event()]
    const copied = checkSessionLog(id, header, events, undefined, 'snapshot')
    expect(copied.header).toEqual(header)
    expect(copied.header).not.toBe(header)
    expect(Object.isFrozen(copied.header)).toBe(true)
    expect(copied.events).toEqual(events)
    expect(copied.events[0]).not.toBe(events[0])
    expect(Object.isFrozen(copied.events[0]?.data)).toBe(true)
    expect(copied.inheritedEventCount).toBe(0)
    for (const mode of ['detached', 'shared-frozen'] as const) {
      const restoredHeader = { ...header }
      const restored = checkSessionLog(id, restoredHeader, events, SessionLogOffset(0), mode)
      expect(restored.header).toBe(restoredHeader)
      expect(Object.isFrozen(restoredHeader)).toBe(true)
      expect(restored.events[0]).toBe(events[0])
      expect(restored.events).toHaveLength(1)
    }
  })

  it.each(['snapshot', 'detached', 'shared-frozen'] as const)('reports event and cut errors before surface replay in %s mode', (mode) => {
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
      expect(() => checkSessionLog(id, header, events, cut, mode)).toThrow(message)
      expect(() => { validateSessionLog(header, events, cut, mode === 'snapshot' ? undefined : mode) }).toThrow(message)
      const construct = () => mode === 'snapshot'
        ? Session.create(id, events, header, cut)
        : Session.fromRestore(id, events, header, cut, mode)
      expect(construct).toThrow(message)
    }
  })

  it('leaves surface admission to Session construction and complete-log validation', () => {
    const header = buildSessionHeader(id)
    const events = JSON.parse('[{"type":"fixture/unknown","seq":0,"time":0,"data":{},"surfaceOp":"append"}]') as SessionEvent[]
    expect(checkSessionLog(id, header, events, undefined, 'snapshot').events).toEqual(events)
    expect(() => Session.create(id, events, header)).toThrow('invalid seed event at index 0')
    expect(() => { validateSessionLog(header, events) }).toThrow('invalid seed event at index 0')
  })
})
