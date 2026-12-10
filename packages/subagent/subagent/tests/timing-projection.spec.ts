import { mountWorkingDirectoryFixture } from './working-directory-fixture.ts'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { SessionId, type SessionEvent, type TurnEndReason } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SubagentRuntime from '../src/index.ts'
import { SUBAGENT_DESCRIPTOR_VERSION } from '../src/descriptor.ts'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { subagentIdentityProjectionDefinition, subagentTimingProjectionDefinition, type TimingState } from '../src/projection.ts'

function event(
  type: SessionEvent['type'],
  seq: number,
  time: number,
  reason: TurnEndReason = { kind: 'completed' },
): SessionEvent {
  return {
    type,
    seq,
    time,
    data: type === 'turn/end' ? { turn: 1, reason } : {},
  } as SessionEvent
}

function fold(events: SessionEvent[]) {
  let state: TimingState = subagentTimingProjectionDefinition.init()
  for (const item of events) state = subagentTimingProjectionDefinition.apply(state, item)
  return subagentTimingProjectionDefinition.wire.view(state)
}

describe('subagent timing projection', () => {
  it('preserves historical one-shot identity without inventing a label', () => {
    const descriptor = {
      ...event('subagent/descriptor', 1, 110),
      data: { version: SUBAGENT_DESCRIPTOR_VERSION, mode: 'one-shot', provider: 'spawn' },
    } as SessionEvent
    const state = subagentIdentityProjectionDefinition.apply(subagentIdentityProjectionDefinition.init(), descriptor)
    expect(subagentIdentityProjectionDefinition.wire.view(state)).toEqual({ mode: 'one-shot', seq: 1 })
  })

  it('waits for the session projection registry and releases its projections on unload', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await mountWorkingDirectoryFixture(ctx)
    const pending = ctx.plugin(SubagentRuntime)
    expect(ctx.get('subagents')).toBeUndefined()
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    const serviceFiber = await pending

    const before = ctx.sessionProjections.getProjections(await createLiveSession(ctx, { id: SessionId('subagent-timing-before-unload') })).values
    expect(before.subagentTiming).toEqual({ settledMs: 0 })
    // The identity unit registers alongside timing; an empty log serves its
    // serializable null sentinel.
    expect(before.subagent).toBeNull()
    await serviceFiber.dispose()
    const after = ctx.sessionProjections.getProjections(await createLiveSession(ctx, { id: SessionId('subagent-timing-after-unload') })).values
    expect(after.subagentTiming).toBeUndefined()
    expect(after.subagent).toBeUndefined()
  })

  it('resets inherited seed timing at the child descriptor and sums later completed turns', () => {
    expect(fold([
      event('turn/start', 0, 100),
      event('subagent/descriptor', 1, 110),
      event('turn/end', 2, 300),
      event('turn/start', 3, 1_000),
      event('subagent/descriptor', 4, 1_100),
      event('turn/end', 5, 4_100),
      event('turn/start', 6, 10_000),
      event('turn/end', 7, 12_000),
    ])).toEqual({ settledMs: 5_100, lastTurnCompleted: true, lastTurnEndedAt: 12_000 })
  })

  it('exposes an open turn start and never subtracts time for reversed boundaries', () => {
    expect(fold([
      event('turn/start', 0, 1_000),
      event('subagent/descriptor', 1, 1_100),
      event('turn/end', 2, 900),
      event('turn/start', 3, 2_000),
      event('assistant/attempt', 4, 2_500),
    ])).toEqual({ settledMs: 0, active: { since: 2_000, through: 2_500 } })
  })

  it('publishes only the latest closed turn completion and end time and clears both when another turn opens', () => {
    const closed = fold([
      event('turn/start', 0, 100),
      event('subagent/descriptor', 1, 110),
      event('turn/end', 2, 200),
      event('turn/start', 3, 300),
      event('turn/end', 4, 400, { kind: 'interrupted' }),
    ])
    expect(closed).toEqual({ settledMs: 200, lastTurnCompleted: false, lastTurnEndedAt: 400 })
    expect(subagentTimingProjectionDefinition.wire.viewSchema.parse(closed)).toEqual(closed)

    const reopened = fold([
      event('turn/start', 0, 100),
      event('subagent/descriptor', 1, 110),
      event('turn/end', 2, 200),
      event('turn/start', 3, 300),
    ])
    expect(reopened).toEqual({ settledMs: 100, active: { since: 300, through: 300 } })
    expect(subagentTimingProjectionDefinition.wire.viewSchema.parse(reopened)).toEqual(reopened)
  })

  it('ignores completed pre-descriptor turns and unrelated events', () => {
    const initial = subagentTimingProjectionDefinition.init()
    expect(subagentTimingProjectionDefinition.apply(
      initial,
      event('assistant/attempt', 0, 1),
    )).toBe(initial)
    expect(subagentTimingProjectionDefinition.apply(
      initial,
      event('turn/end', 1, 2),
    )).toBe(initial)
    const descriptor = subagentTimingProjectionDefinition.apply(
      initial,
      event('subagent/descriptor', 2, 3),
    )
    expect(subagentTimingProjectionDefinition.apply(
      descriptor,
      event('turn/end', 3, 4),
    )).toBe(descriptor)
    expect(fold([
      event('turn/start', 0, 100),
      event('turn/end', 1, 200),
      event('subagent/descriptor', 2, 300),
    ])).toEqual({ settledMs: 0 })
  })

  it('accepts pre-existing v3 checkpoints without lastTurnEndedAt and matches full replay across subsequent turns', () => {
    const v3Closed = subagentTimingProjectionDefinition.stateSchema.parse({
      descriptorSeen: true,
      settledMs: 4_000,
      lastTurnCompleted: true,
    })
    expect(subagentTimingProjectionDefinition.wire.view(v3Closed)).toEqual({
      settledMs: 4_000,
      lastTurnCompleted: true,
    })

    const suffix = [
      event('turn/start', 3, 10_000),
      event('turn/end', 4, 12_500),
    ]
    let fromCheckpoint: TimingState = v3Closed
    for (const item of suffix) fromCheckpoint = subagentTimingProjectionDefinition.apply(fromCheckpoint, item)
    expect(subagentTimingProjectionDefinition.wire.view(fromCheckpoint)).toEqual(fold([
      event('turn/start', 0, 1_000),
      event('subagent/descriptor', 1, 1_100),
      event('turn/end', 2, 5_000),
      ...suffix,
    ]))
  })
})
