/** Checkpoint-row helpers: rows of a Session, a checkpoint replay, and the Memory provider's seeded replay. */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { buildSessionHeader, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { Session } from '@deepseek-ai/dsh-session-store'
import { describe, expect, it, onTestFinished } from 'vitest'
import { z } from 'zod'
import {
  checkpointRowsOf,
  createUnpublishedSession,
  MemorySessionDataService,
  mountAgentLoopTestDependencies,
  restoreCheckpoint,
} from '../src/index.ts'
import type { CheckpointRows, DecodedSessionLog } from '../src/index.ts'

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    'testkit/turns': number
  }
}

const id = (raw: string): SessionId => brandString<SessionId>(raw)

type TurnsUnit = ProjectionDefinition<'testkit/turns', number>

/** Client-visible unit counting `turn/start` events; `folded` records every seq its `apply` saw. */
function turnsUnit(folded: number[]): Omit<TurnsUnit, 'wire'> & { wire: NonNullable<TurnsUnit['wire']> } {
  return {
    key: 'testkit/turns',
    stateSchema: z.number().int().nonnegative(),
    init: () => 0,
    apply: (state, event) => {
      folded.push(event.seq)
      return event.type === 'turn/start' ? state + 1 : state
    },
    wire: { viewSchema: z.number(), view: state => state },
    stateVersion: 1,
  }
}

async function harness(): Promise<{ ctx: Context; folded: number[] }> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  const folded: number[] = []
  await ctx.sessionProjections.register(turnsUnit(folded))
  return { ctx, folded }
}

function logOf(session: Session): DecodedSessionLog {
  return {
    header: session.header,
    events: session.snapshotEvents(),
    inheritedEventCount: session.inheritedEventCount,
    eventState: 'shared-frozen',
  }
}

function turn(session: Session, turnNumber: number): void {
  session.append('turn/start', { turn: turnNumber })
  session.append('turn/end', { turn: turnNumber, reason: { kind: 'completed' } })
}

describe('checkpointRowsOf', () => {
  it('encodes the persisted states of a Session or its data as rows', async () => {
    const { ctx } = await harness()
    const session = await createUnpublishedSession(ctx, { id: id('rows-of') })
    turn(session, 1)
    const rows = checkpointRowsOf(ctx, session)
    expect(rows).toEqual({ 'testkit/turns': { ver: 1, seq: SessionSeq(1), val: 1 } })
    expect(checkpointRowsOf(ctx, session.readonlyView())).toEqual(rows)
    // A key registered without a persisted form has no row.
    await ctx.sessionData.register({ key: 'testkit/unpersisted', init: () => 0, apply: state => state })
    expect(Object.keys(checkpointRowsOf(ctx, session))).toEqual(['testkit/turns'])
  })
})

describe('restoreCheckpoint', () => {
  it('resumes a usable row and folds only the events after it, matching the full replay', async () => {
    const { ctx, folded } = await harness()
    const session = await createUnpublishedSession(ctx, { id: id('restore-suffix') })
    turn(session, 1)
    const rows: CheckpointRows = JSON.parse(JSON.stringify(checkpointRowsOf(ctx, session))) as CheckpointRows
    turn(session, 2)
    const full = checkpointRowsOf(ctx, session)
    folded.length = 0

    const restored = restoreCheckpoint(ctx, rows, logOf(session))
    expect(folded).toEqual([2, 3])
    expect(restored.checkpoint).toEqual(full)
    expect(restored.snapshot).toEqual({
      asOfSeq: SessionSeq(3),
      values: { 'testkit/turns': 2 },
      meta: { 'testkit/turns': { seq: SessionSeq(3), stateVersion: 1, registered: true, error: false } },
    })
  })

  it('refolds a unit from init over the whole log when its row is unusable', async () => {
    const { ctx, folded } = await harness()
    const session = await createUnpublishedSession(ctx, { id: id('restore-refold') })
    turn(session, 1)
    const full = checkpointRowsOf(ctx, session)
    const log = logOf(session)

    folded.length = 0
    expect(restoreCheckpoint(ctx, {}, log).checkpoint).toEqual(full)
    expect(folded).toEqual([0, 1])
    folded.length = 0
    expect(restoreCheckpoint(ctx, { 'testkit/turns': { ver: 0, seq: SessionSeq(1), val: 7 } }, log).checkpoint).toEqual(full)
    expect(folded).toEqual([0, 1])
    folded.length = 0
    expect(restoreCheckpoint(ctx, { 'testkit/turns': { ver: 1, seq: SessionSeq(5), val: 7 } }, log).checkpoint).toEqual(full)
    expect(folded).toEqual([0, 1])
    folded.length = 0
    expect(restoreCheckpoint(ctx, { 'testkit/turns': { ver: 1, seq: SessionSeq(1), val: 'seven' } }, log).checkpoint).toEqual(full)
    expect(folded).toEqual([0, 1])
  })

  it('validates the decoded log as a replay does', async () => {
    const { ctx } = await harness()
    expect(() => restoreCheckpoint(ctx, {}, {
      header: buildSessionHeader(id('restore-bad-seq')),
      events: [{ type: 'turn/start', seq: SessionSeq(5), time: 0, data: { turn: 1 } }],
      inheritedEventCount: SessionLogOffset(0),
      eventState: 'detached',
    })).toThrow('event at index 0 has seq 5 (expected 0)')
  })

  it('refuses a context whose sessionData is not the Memory provider', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountAgentLoopTestDependencies(ctx)
    const log: DecodedSessionLog = {
      header: buildSessionHeader(id('restore-persisted')), events: [], inheritedEventCount: SessionLogOffset(0), eventState: 'detached',
    }
    expect(() => restoreCheckpoint(ctx, {}, log)).toThrow('restoreCheckpoint needs MemorySessionDataService mounted as ctx.sessionData')
  })
})

describe('MemorySessionDataService.replayDecodedLog with a checkpoint', () => {
  it('seeds the unit cells from the rows so a Session over the data folds on from the cut', async () => {
    const { ctx, folded } = await harness()
    const source = await createUnpublishedSession(ctx, { id: id('seeded-source') })
    turn(source, 1)
    const rows = checkpointRowsOf(ctx, source)
    turn(source, 2)
    const events: readonly SessionEvent[] = source.snapshotEvents()
    const provider = ctx.get('sessionData')
    if (!(provider instanceof MemorySessionDataService)) throw new Error('harness mounts the Memory provider')
    folded.length = 0

    const data = provider.replayDecodedLog({
      header: buildSessionHeader(id('seeded-replay')), events, inheritedEventCount: SessionLogOffset(0), eventState: 'shared-frozen',
    }, { checkpoint: rows })
    expect(folded).toEqual([2, 3])
    const restored = Session.fromData(data, { mode: 'restore' })
    turn(restored, 3)
    expect(checkpointRowsOf(ctx, restored)).toEqual({ 'testkit/turns': { ver: 1, seq: SessionSeq(6), val: 3 } })
    expect(folded).toEqual([2, 3, 4, 5, 6])
  })

  it('seeds a state registered on sessionData alone, without a projection registry', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    const provider = ctx.get('sessionData')
    if (!(provider instanceof MemorySessionDataService)) throw new Error('the Memory provider is mounted')
    const folded: number[] = []
    await ctx.sessionData.register({
      key: 'testkit/turns',
      stateSchema: z.number().int().nonnegative(),
      init: () => 0,
      apply: (state: number, event) => {
        folded.push(event.seq)
        return event.type === 'turn/start' ? state + 1 : state
      },
      stateVersion: 1,
    })
    const data = provider.replayDecodedLog({
      header: buildSessionHeader(id('seeded-no-registry')),
      events: [
        { type: 'turn/start', seq: SessionSeq(0), time: 0, data: { turn: 1 } },
        { type: 'turn/end', seq: SessionSeq(1), time: 0, data: { turn: 1, reason: { kind: 'completed' } } },
      ],
      inheritedEventCount: SessionLogOffset(0),
      eventState: 'detached',
    }, { checkpoint: { 'testkit/turns': { ver: 1, seq: SessionSeq(0), val: 1 } } })
    expect(folded).toEqual([1])
    expect(data.getState('testkit/turns')).toEqual({
      value: 1,
      meta: { seq: SessionSeq(1), stateVersion: 1, registered: true, error: false },
    })
  })
})
