/** The Session projection that records which preset a Session runs. */

import { describe, expect, it } from 'vitest'
import { SESSION_FORMAT_VERSION, type SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import { agentPresetProjectionDefinition, agentPresetSelectableProjectionDefinition } from '../src/session.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

/** A header carrying the creation-time preset, if any. */
function header(agentPreset?: string): SessionHeader {
  return {
    version: SESSION_FORMAT_VERSION,
    id: brandString<SessionId>('s'),
    createdAt: 1,
    isSeeded: false,
    delegationDepth: 0,
    ...agentPreset === undefined ? {} : { agentPreset },
  }
}

/** One logged selection, as `agentPreset.select` appends it. */
function selected(agentPreset: string, seq: SessionSeq): SessionEvent {
  return { type: 'agent-preset/selected', seq, time: seq, data: { agentPreset } }
}

describe('agent preset selection projection', () => {
  it('starts from the creation header, including no configured preset', () => {
    expect(agentPresetProjectionDefinition.init(header('standard'))).toBe('standard')
    expect(agentPresetProjectionDefinition.init(header())).toBeNull()
  })

  it('starts from the header and keeps the latest selected preset', () => {
    const definition = agentPresetProjectionDefinition
    let state = definition.init(header('standard'))
    expect(state).toBe('standard')

    state = definition.apply(state, selected('minimal', SessionSeq(0)))
    state = definition.apply(state, {
      type: 'turn/end', seq: SessionSeq(1), time: 1, data: { turn: 1, reason: { kind: 'completed' } },
    })
    state = definition.apply(state, selected('cordis', SessionSeq(2)))

    expect(definition.wire.view(state)).toBe('cordis')
    expect(definition.stateSchema.parse(state)).toBe('cordis')
  })
})

/** One turn boundary event. */
function turn(type: 'turn/start' | 'turn/end', seq: SessionSeq): SessionEvent {
  return type === 'turn/start'
    ? { type, seq, time: seq, data: { turn: 1 } }
    : { type, seq, time: seq, data: { turn: 1, reason: { kind: 'completed' } } }
}

describe('agent preset selectable projection', () => {
  const definition = agentPresetSelectableProjectionDefinition
  type State = Parameters<typeof definition.apply>[0]
  const fold = (agentPreset: string | undefined, events: SessionEvent[]): State =>
    events.reduce<State>((state, event) => definition.apply(state, event), definition.init(header(agentPreset)))

  it('fixes a header-recorded preset at the first turn', () => {
    expect(definition.wire.view(fold('standard', []))).toBe(true)
    expect(definition.wire.view(fold('standard', [turn('turn/start', SessionSeq(0))]))).toBe(false)
  })

  it('keeps a Session that records no preset selectable across its turns', () => {
    const state = fold(undefined, [turn('turn/start', SessionSeq(0)), turn('turn/end', SessionSeq(1))])

    expect(state).toBe('unrecorded')
    expect(definition.wire.view(state)).toBe(true)
  })

  it('stays selectable after a selection until a turn starts, and never reopens', () => {
    const recorded = fold(undefined, [
      turn('turn/start', SessionSeq(0)), turn('turn/end', SessionSeq(1)),
      selected('minimal', SessionSeq(2)), selected('chat', SessionSeq(3)),
    ])
    expect(definition.wire.view(recorded)).toBe(true)

    const started = definition.apply(recorded, turn('turn/start', SessionSeq(4)))
    expect(definition.wire.view(started)).toBe(false)
    expect(definition.apply(started, selected('standard', SessionSeq(5)))).toBe(started)
    expect(definition.stateSchema.parse(started)).toBe('started')
  })

  it('returns the same state for events it does not fold', () => {
    const state = definition.init(header())

    expect(definition.apply(state, turn('turn/end', SessionSeq(0)))).toBe(state)
  })
})
