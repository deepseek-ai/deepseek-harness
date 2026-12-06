/** Incremental state evaluation on array-backed Session data. */
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { checkSessionLog, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import { ArraySessionData, ReadonlyArraySessionData } from '@deepseek-ai/dsh-session-data'
import type { SessionStateDefinition } from '@deepseek-ai/dsh-session-data'

const id = (raw: string): SessionId => raw as SessionId

/** A context whose Memory `sessionData` service binds the data of this file. */
const bound = new Context()
new MemorySessionDataService(bound)

function closedTurn(seq: number): SessionEvent[] {
  return [
    { type: 'turn/start', seq: SessionSeq(seq), time: seq, data: { turn: 1 } },
    { type: 'turn/end', seq: SessionSeq(seq + 1), time: seq + 1, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
}

function data(raw: string, events: SessionEvent[] = closedTurn(0)): ArraySessionData {
  return new ArraySessionData(checkSessionLog(id(raw), undefined, events, undefined, 'snapshot'), bound.sessionData)
}

describe('ReadonlySessionData.evaluateState', () => {
  it('starts from init with the header and inherited cut and applies every committed event in order', () => {
    const session = data('initial')
    const init = vi.fn((_header: SessionHeader, _inheritedEventCount: SessionLogOffset): number => 0)
    const apply = vi.fn((state: number, _event: SessionEvent): number => state + 1)
    const definition: SessionStateDefinition<'eventCount', number> = { key: 'eventCount', init, apply }

    expect(session.evaluateState(definition)).toBe(2)
    expect(init).toHaveBeenCalledTimes(1)
    expect(init).toHaveBeenCalledWith(session.header, session.inheritedEventCount)
    expect(apply.mock.calls).toEqual([[0, session.eventAt(SessionSeq(0))], [1, session.eventAt(SessionSeq(1))]])
  })

  it('advances only the events appended since the previous read', () => {
    const session = data('incremental')
    const apply = vi.fn((state: number, _event: SessionEvent): number => state + 1)
    const definition: SessionStateDefinition<'eventCount', number> = { key: 'eventCount', init: () => 0, apply }

    expect(session.evaluateState(definition)).toBe(2)
    expect(session.evaluateState(definition)).toBe(2)
    expect(apply).toHaveBeenCalledTimes(2)
    session.append(closedTurn(2))
    expect(session.evaluateState(definition)).toBe(4)
    expect(apply.mock.calls.slice(2)).toEqual([[2, session.eventAt(SessionSeq(2))], [3, session.eventAt(SessionSeq(3))]])
  })

  it('keeps one fold per definition object', () => {
    const session = data('definitions')
    const first: SessionStateDefinition<'first', string[]> = { key: 'first', init: () => [], apply: (state, event) => [...state, event.type] }
    const second: SessionStateDefinition<'first', number> = { key: 'first', init: () => 0, apply: state => state + 1 }

    expect(session.evaluateState(first)).toEqual(['turn/start', 'turn/end'])
    expect(session.evaluateState(second)).toBe(2)
    expect(session.evaluateState(first)).toEqual(['turn/start', 'turn/end'])
  })

  it('evaluates an empty log from init', () => {
    const session = data('empty', [])
    const definition: SessionStateDefinition<'route', string | null> = {
      key: 'route',
      init: header => header.id,
      apply: (state, event) => event.type === 'request/context' ? 'context' : state,
    }
    expect(session.evaluateState(definition)).toBe('empty')
    session.append(closedTurn(0))
    expect(session.evaluateState(definition)).toBe('empty')
  })

  it('shares the folds of writable data with its read-only view', () => {
    const session = data('view')
    const apply = vi.fn((state: number, _event: SessionEvent): number => state + 1)
    const definition: SessionStateDefinition<'eventCount', number> = { key: 'eventCount', init: () => 0, apply }
    const view = session.readonlyView()

    expect(view.evaluateState(definition)).toBe(2)
    session.append(closedTurn(2))
    expect(view.evaluateState(definition)).toBe(4)
    expect(session.evaluateState(definition)).toBe(4)
    expect(apply).toHaveBeenCalledTimes(4)
  })

  it('evaluates on read-only array data', () => {
    const readonly = new ReadonlyArraySessionData(checkSessionLog(id('read-only'), undefined, closedTurn(0), undefined, 'snapshot'), bound.sessionData)
    const types: SessionStateDefinition<'types', string[]> = { key: 'types', init: () => [], apply: (state, event) => [...state, event.type] }
    expect(readonly.readonlyView()).toBe(readonly)
    expect(readonly.evaluateState(types)).toEqual(['turn/start', 'turn/end'])
  })
})
