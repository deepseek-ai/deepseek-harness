/**
 * The goal tools' `goalToolTurn` projection answers every authority question
 * exactly as a scan of the open turn's events does, for arbitrary event orders,
 * fork children with an inherited prefix, and checkpoint restores.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import {
  checkpointRowsOf, createUnpublishedSession, MemorySessionDataService, restoreCheckpoint,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import type { CheckpointRows, DecodedSessionLog } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { GoalId } from '@deepseek-ai/dsh-goal/types'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed, MessageSource } from '@deepseek-ai/dsh-llm'
import {
  SESSION_FORMAT_VERSION,
  type SessionEvent,
  type SessionId,
  SessionLogOffset,
  SessionSeq,
} from '@deepseek-ai/dsh-session'
import SessionStore, { type Session } from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { goalToolTurnProjectionDefinition } from '@deepseek-ai/dsh-tool-goal/src/projection.ts'
import type { GoalToolTurnState } from '@deepseek-ai/dsh-tool-goal/src/projection.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'test': { kind: 'test' } & ContextFormed
  }
}

interface Bench {
  readonly ctx: Context
  readonly handle: ProjectionHandle<GoalToolTurnState>
}

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

/** Mount the registry, the agent turn boundary that the scan used, and the goal-tool unit. */
async function bench(): Promise<Bench> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  const handle = await ctx.sessionProjections.register(goalToolTurnProjectionDefinition)
  return { ctx, handle }
}

/** One goal view identity the tools compare against an admitted round. */
interface GoalQuery {
  readonly id: GoalId
  readonly revision: number
  readonly roundsStarted: number
}

const GOAL_IDS = ['goal-a', 'goal-b', 'goal-c'].map(id => brandString<GoalId>(id))
const QUERIES: readonly GoalQuery[] = GOAL_IDS.flatMap(id => [1, 2].flatMap(revision =>
  [0, 1, 2].map(roundsStarted => ({ id, revision, roundsStarted }))))

/** Answers of the replaced open-turn scan over committed events from `turnBoundaryOf`. */
interface ScanAnswer {
  readonly directHuman: boolean
  readonly matches: readonly boolean[]
}

/** A Session plus every event it committed, in seq order: its seed and the events `append` returned. */
interface RecordedLog {
  readonly session: Session
  readonly events: SessionEvent[]
}

/** Start recording a Session whose log is exactly `seed`. */
function recordedLog(session: Session, seed: readonly SessionEvent[] = []): RecordedLog {
  return { session, events: [...seed] }
}

/** Run the replaced scan over recorded events: events after the open `turn/start`, or null with no open turn. */
function scan(ctx: Context, log: RecordedLog): ScanAnswer | null {
  const { events } = log
  const start = ctx.agents.turnBoundaryOf(log.session).openTurnStartSeq
  if (start === null) return null
  const some = (predicate: (event: SessionEvent) => boolean): boolean => {
    for (let seq = start + 1; seq < events.length; seq += 1) {
      const event = events[seq]
      if (event !== undefined && predicate(event)) return true
    }
    return false
  }
  return {
    directHuman: some(event => event.type === 'user/message' && event.data.source.kind === 'user'),
    matches: QUERIES.map(goal => some(event => event.type === 'user/message'
      && event.data.source.kind === 'goal'
      && event.data.source.goalId === goal.id
      && event.data.source.revision === goal.revision
      && event.data.source.round === goal.roundsStarted)),
  }
}

/** Answer the same questions from projection state, as the tools do. */
function answer(state: GoalToolTurnState): ScanAnswer | null {
  if (state === null) return null
  return {
    directHuman: state.directHuman,
    matches: QUERIES.map(goal => state.goalRounds.some(round => round.goalId === goal.id
      && round.revision === goal.revision && round.round === goal.roundsStarted)),
  }
}

/** Require a complete recording, projection answers equal to the scan, and a duplicate-free round list. */
function expectScanEquivalent(fixture: Bench, log: RecordedLog): void {
  expect(log.events.map(event => event.seq)).toEqual(Array.from({ length: log.session.seq }, (_, seq) => seq))
  const state = fixture.handle.stateOf(log.session)
  expect(answer(state)).toEqual(scan(fixture.ctx, log))
  if (state === null) return
  const keys = state.goalRounds.map(round => JSON.stringify([round.goalId, round.revision, round.round]))
  expect(new Set(keys).size).toBe(keys.length)
}

/** Deterministic Mulberry32 generator so failures reproduce. */
function generator(seed: number): (bound: number) => number {
  let value = seed >>> 0
  return (bound) => {
    value = (value + 0x6D2B79F5) >>> 0
    let mixed = Math.imul(value ^ (value >>> 15), value | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296) * bound)
  }
}

/** Append and record one turn start. */
function startTurn(log: RecordedLog, turn: number): void {
  log.events.push(log.session.append('turn/start', { turn }))
}

/** Append and record one completed turn end. */
function endTurn(log: RecordedLog, turn: number): void {
  log.events.push(log.session.append('turn/end', { turn, reason: { kind: 'completed' } }))
}

/** Append and record one accepted user message with `source`. */
function appendMessage(log: RecordedLog, source: MessageSource): void {
  log.events.push(log.session.append('user/message', createUserMessage({ content: [], source }), { surfaceOp: 'append' }))
}

/** Append and record one random turn boundary or message source. */
function appendRandom(log: RecordedLog, next: (bound: number) => number): void {
  const choice = next(8)
  if (choice === 0) {
    startTurn(log, log.session.seq + 1)
    return
  }
  if (choice === 1) {
    endTurn(log, log.session.seq)
    return
  }
  const sources: MessageSource[] = [
    { kind: 'user' },
    { kind: 'test' },
    {
      kind: 'goal',
      goalId: GOAL_IDS[next(2)] ?? GOAL_IDS[0]!,
      revision: 1 + next(2),
      round: 1 + next(2),
    },
  ]
  appendMessage(log, sources[next(sources.length)] ?? { kind: 'test' })
}

/** JSON round trip, as the persisted projection cache stores rows. */
function persisted(rows: CheckpointRows): CheckpointRows {
  return JSON.parse(JSON.stringify(rows)) as CheckpointRows
}

/** The complete decoded log of a recorded Session, as a checkpoint replay resumes it. */
function logOf(log: RecordedLog): DecodedSessionLog {
  return {
    header: log.session.header,
    events: log.events,
    inheritedEventCount: log.session.inheritedEventCount,
    eventState: 'shared-frozen',
  }
}

/**
 * Create a seeded fork child inheriting the recorded `prefix`. The seed carries the
 * child's inherited-cut marker, so construction appends nothing and the seed is its whole log.
 */
async function forkOf(ctx: Context, parent: Session, prefix: readonly SessionEvent[], id: string): Promise<RecordedLog> {
  const forkId = brandString<SessionId>(id)
  const marker: SessionEvent<'session/end-seed'> = {
    type: 'session/end-seed',
    seq: SessionSeq(prefix.length),
    time: prefix.at(-1)?.time ?? Date.now(),
    data: { inherited: true },
  }
  const seed = [...prefix, marker]
  return recordedLog(await createUnpublishedSession(ctx, {
    id: forkId,
    seed,
    header: {
      version: SESSION_FORMAT_VERSION,
      id: forkId,
      createdAt: Date.now(),
      parentSession: parent.id,
      isSeeded: true,
    },
    inheritedEventCount: SessionLogOffset(prefix.length),
  }), seed)
}

describe('goal-tool open-turn projection', () => {
  it('answers like the open-turn scan for random event orders, fork children, and checkpoint suffixes', async () => {
    const fixture = await bench()
    const { ctx } = fixture
    for (let trial = 0; trial < 150; trial += 1) {
      const next = generator(trial + 1)
      const log = recordedLog(await createUnpublishedSession(ctx, { id: brandString<SessionId>(`goal-turn-${trial}`) }))
      const length = next(24)
      const cut = next(length + 1)
      let rows: CheckpointRows = persisted(checkpointRowsOf(ctx, log.session))
      for (let step = 0; step < length; step += 1) {
        if (step === cut) rows = persisted(checkpointRowsOf(ctx, log.session))
        appendRandom(log, next)
        expectScanEquivalent(fixture, log)
      }
      if (cut === length) rows = persisted(checkpointRowsOf(ctx, log.session))
      // The rows taken at `cut` seed the replay; only the events after them fold.
      const restored = restoreCheckpoint(ctx, rows, logOf(log))
      expect(restored.checkpoint['goalToolTurn']).toEqual(checkpointRowsOf(ctx, log.session)['goalToolTurn'])

      const fork = await forkOf(ctx, log.session, log.events.slice(0, cut), `goal-turn-fork-${trial}`)
      expectScanEquivalent(fixture, fork)
      const forkLength = next(8)
      for (let step = 0; step < forkLength; step += 1) {
        appendRandom(fork, next)
        expectScanEquivalent(fixture, fork)
      }
    }
  })

  it('keeps an inherited open turn and records nothing between turns', async () => {
    const fixture = await bench()
    const parent = recordedLog(await createUnpublishedSession(fixture.ctx, { id: brandString<SessionId>('goal-turn-parent') }))
    appendMessage(parent, { kind: 'user' })
    startTurn(parent, 1)
    appendMessage(parent, { kind: 'user' })
    appendMessage(parent, { kind: 'goal', goalId: GOAL_IDS[0]!, revision: 1, round: 1 })
    appendMessage(parent, { kind: 'goal', goalId: GOAL_IDS[0]!, revision: 1, round: 1 })
    const expected = {
      directHuman: true,
      goalRounds: [{ goalId: GOAL_IDS[0], revision: 1, round: 1 }],
    }
    expect(fixture.handle.stateOf(parent.session)).toEqual(expected)

    const fork = await forkOf(fixture.ctx, parent.session, parent.events, 'goal-turn-inherited')
    expect(fixture.handle.stateOf(fork.session)).toEqual(expected)
    endTurn(fork, 1)
    appendMessage(fork, { kind: 'user' })
    expect(fixture.handle.stateOf(fork.session)).toBeNull()
    startTurn(fork, 2)
    expect(fixture.handle.stateOf(fork.session)).toEqual({ directHuman: false, goalRounds: [] })
    expectScanEquivalent(fixture, fork)
  })

  it('refolds a missing or incompatible checkpoint row from the full log', async () => {
    const fixture = await bench()
    const { ctx } = fixture
    const log = recordedLog(await createUnpublishedSession(ctx, { id: brandString<SessionId>('goal-turn-rows') }))
    startTurn(log, 1)
    appendMessage(log, { kind: 'goal', goalId: GOAL_IDS[1]!, revision: 2, round: 1 })
    const rows = persisted(checkpointRowsOf(ctx, log.session))
    appendMessage(log, { kind: 'user' })
    const full = checkpointRowsOf(ctx, log.session)['goalToolTurn']
    expect(full?.val).toEqual({ directHuman: true, goalRounds: [{ goalId: GOAL_IDS[1], revision: 2, round: 1 }] })
    const restore = (checkpoint: CheckpointRows) => restoreCheckpoint(ctx, checkpoint, logOf(log)).checkpoint['goalToolTurn']

    const { goalToolTurn: row, ...missing } = rows
    expect(restore(missing)).toEqual(full)
    expect(row?.ver).toBe(1)
    expect(restore({ ...rows, goalToolTurn: { ver: 0, seq: row!.seq, val: 'not a state' } })).toEqual(full)
    expect(restore(rows)).toEqual(full)
  })

  it('skips damaged goal sources so the state stays persistable and matches no goal', async () => {
    const fixture = await bench()
    const { ctx } = fixture
    const stored = recordedLog(await createUnpublishedSession(ctx, { id: brandString<SessionId>('goal-turn-stored') }))
    startTurn(stored, 1)
    for (const field of ['id', 'revision', 'round']) {
      appendMessage(stored, { kind: 'goal', goalId: brandString<GoalId>(`goal-damaged-${field}`), revision: 1, round: 1 })
    }
    // A stored log that ends in its seed marker loads without another marker.
    stored.events.push(stored.session.append('session/end-seed', {}))
    const text = JSON.stringify(stored.events)
      .replace('"goalId":"goal-damaged-id"', '"goalId":7')
      .replace('"goalId":"goal-damaged-revision","revision":1', '"goalId":"goal-damaged-revision","revision":"1"')
      .replace('"goalId":"goal-damaged-round","revision":1,"round":1', '"goalId":"goal-damaged-round","revision":1,"round":null')
    expect(text).not.toContain('"goalId":"goal-damaged-id"')
    expect(text).toContain('"revision":"1"')
    expect(text).toContain('"round":null')
    const damaged = JSON.parse(text) as SessionEvent[]
    const loaded = recordedLog(await createUnpublishedSession(ctx, { id: brandString<SessionId>('goal-turn-loaded'), seed: damaged }), damaged)
    expect(fixture.handle.stateOf(loaded.session)).toEqual({ directHuman: false, goalRounds: [] })
    expectScanEquivalent(fixture, loaded)

    // Rows taken at the log end: the replay folds nothing past them.
    const rows = persisted(checkpointRowsOf(ctx, loaded.session))
    const restored = restoreCheckpoint(ctx, rows, logOf(loaded))
    expect(restored.checkpoint['goalToolTurn']?.val).toEqual({ directHuman: false, goalRounds: [] })
  })
})
