import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionLogOffset, type SessionEvent, type SessionEventMap, type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { createUnpublishedSession, MemorySessionDataService, restoreCheckpoint } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { InboxSettlement } from '@deepseek-ai/dsh-agent'
import {
  admittingProjectionDefinition as admittingProjection,
  inboxProjectionDefinition as projection,
  type AdmittingProjectionState,
  type InboxProjectionState,
} from '../src/inbox.ts'

/** A fresh Memory-backed provider owned by the calling test. */
async function memoryFixtureContext(): Promise<Context> {
  const fixtureCtx = new Context()
  onTestFinished(() => fixtureCtx.fiber.dispose())
  await fixtureCtx.use(MemorySessionDataService)
  return fixtureCtx
}

function message(text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

const a = message('a')
const b = message('b')
const c = message('c')
const edited = { ...a, content: [{ type: 'text' as const, text: 'a edited' }] }

function state(parts: {
  nextTurn?: typeof a[]
  nextStep?: typeof a[]
  pending?: typeof a[]
  interrupted?: typeof a[]
} = {}): InboxProjectionState {
  return {
    queues: {
      'next-turn': parts.nextTurn ?? [],
      'next-step': parts.nextStep ?? [],
    },
    claim: { pending: parts.pending ?? [], interrupted: parts.interrupted ?? [] },
  }
}

function admitState(parts: {
  nextTurn?: typeof a[]
  nextStep?: typeof a[]
  admitting?: typeof a[]
  settled?: InboxSettlement[]
} = {}): AdmittingProjectionState {
  return {
    queues: {
      'next-turn': parts.nextTurn ?? [],
      'next-step': parts.nextStep ?? [],
    },
    view: {
      admitting: parts.admitting ?? [],
      settled: parts.settled ?? [],
    },
  }
}

/** Committed events with real seqs, independent of any prior state. */
async function scratch(ctx: Context) {
  return createUnpublishedSession(ctx, { id: brandString<SessionId>('inbox-transition') })
}

async function splice(ctx: Context, data: Partial<SessionEventMap['agent/inbox/spliced']> & Pick<SessionEventMap['agent/inbox/spliced'], 'target'>) {
  return (await scratch(ctx)).append('agent/inbox/spliced', { start: 0, inserted: [], ...data })
}

async function stepStart(ctx: Context) {
  return (await scratch(ctx)).append('step/start', { turn: 1, step: 1 })
}

async function turnEnd(ctx: Context, reason: SessionEventMap['turn/end']['reason']) {
  return (await scratch(ctx)).append('turn/end', { turn: 1, reason })
}

function fold(events: readonly SessionEvent[], initial = projection.init()) {
  return events.reduce((current, event) => projection.apply(current, event), initial)
}

function foldAdmitting(events: readonly SessionEvent[], initial = admittingProjection.init()) {
  return events.reduce((current, event) => admittingProjection.apply(current, event), initial)
}

interface TransitionRow {
  name: string
  from: InboxProjectionState
  event: SessionEvent
  to: InboxProjectionState
}

interface EventRow {
  name: string
  from: InboxProjectionState
  event: SessionEvent
}

// Parameterized rows carry committed fixture events, so the tables are built once when this module loads.
// This builder only mints those independent memory logs and is released before any test runs.
const rowsCtx = new Context()
await rowsCtx.use(MemorySessionDataService)
const transitionRows: TransitionRow[] = [
  {
    name: 'insert into next-turn extends the queue and leaves an unrelated claim alone',
    from: state({ nextTurn: [a], pending: [c] }),
    event: await splice(rowsCtx, { target: 'next-turn', start: 1, inserted: [b] }),
    to: state({ nextTurn: [a, b], pending: [c] }),
  },
  {
    name: 'insert into next-step extends that queue only',
    from: state({ nextTurn: [a] }),
    event: await splice(rowsCtx, { target: 'next-step', inserted: [b] }),
    to: state({ nextTurn: [a], nextStep: [b] }),
  },
  {
    name: 'removal without an outcome records a pending claim',
    from: state({ nextTurn: [a, b], pending: [c] }),
    event: await splice(rowsCtx, { target: 'next-turn', removedCount: 2 }),
    to: state({ pending: [c, a, b] }),
  },
  {
    name: 'canceled removal discards the message from the queue and clears both claim lists',
    from: state({ nextTurn: [a, b], pending: [a], interrupted: [b] }),
    event: await splice(rowsCtx, { target: 'next-turn', removedCount: 2, outcome: 'canceled' }),
    to: state(),
  },
  {
    name: 'canceled replacement under the same identity keeps the claim lists',
    from: state({ nextTurn: [a], interrupted: [a] }),
    event: await splice(rowsCtx, { target: 'next-turn', removedCount: 1, inserted: [edited], outcome: 'canceled' }),
    to: state({ nextTurn: [edited], interrupted: [a] }),
  },
  {
    name: 'canceled replacement under a new identity discards the claim',
    from: state({ nextTurn: [a], interrupted: [a] }),
    event: await splice(rowsCtx, { target: 'next-turn', removedCount: 1, inserted: [b], outcome: 'canceled' }),
    to: state({ nextTurn: [b] }),
  },
  {
    name: 'step/start settles the pending claim and keeps interrupted',
    from: state({ nextTurn: [b], pending: [a], interrupted: [c] }),
    event: await stepStart(rowsCtx),
    to: state({ nextTurn: [b], interrupted: [c] }),
  },
  {
    name: 'turn/end interrupted moves the pending claim to interrupted',
    from: state({ pending: [a], interrupted: [c] }),
    event: await turnEnd(rowsCtx, { kind: 'interrupted' }),
    to: state({ interrupted: [a] }),
  },
  {
    name: 'turn/end with any other reason drops both claim lists',
    from: state({ nextTurn: [b], pending: [a], interrupted: [c] }),
    event: await turnEnd(rowsCtx, { kind: 'aborted', reason: { kind: 'user' } }),
    to: state({ nextTurn: [b] }),
  },
  {
    name: 'an inherited seed cut keeps the parent queue and drops parent claims',
    from: state({ nextTurn: [b], pending: [a], interrupted: [c] }),
    event: (await scratch(rowsCtx)).append('session/end-seed', { inherited: true }),
    to: state({ nextTurn: [b] }),
  },
]

const unchangedRows: EventRow[] = [
  { name: 'step/start without a pending claim', from: state({ interrupted: [a] }), event: await stepStart(rowsCtx) },
  { name: 'turn/end without any claim', from: state({ nextTurn: [a] }), event: await turnEnd(rowsCtx, { kind: 'completed' }) },
  { name: 'an inherited seed cut without claims', from: state({ nextTurn: [a] }), event: (await scratch(rowsCtx)).append('session/end-seed', { inherited: true }) },
  { name: 'a resume seed marker', from: state({ interrupted: [a] }), event: (await scratch(rowsCtx)).append('session/end-seed', {}) },
  { name: 'an unrelated event', from: state({ nextTurn: [a], pending: [b] }), event: (await scratch(rowsCtx)).append('turn/start', { turn: 1 }) },
]

const rejectionRows: EventRow[] = [
  { name: 'start past the queue end', from: state({ nextTurn: [a] }), event: await splice(rowsCtx, { target: 'next-turn', start: 2 }) },
  { name: 'removal past the queue end', from: state({ nextTurn: [a] }), event: await splice(rowsCtx, { target: 'next-turn', removedCount: 2 }) },
  { name: 'a negative start', from: state(), event: await splice(rowsCtx, { target: 'next-turn', start: -1 }) },
  { name: 'an identity already pending in the other queue', from: state({ nextStep: [a] }), event: await splice(rowsCtx, { target: 'next-turn', inserted: [a] }) },
]
await rowsCtx.fiber.dispose()

describe('inbox projection transitions', () => {
  it.each(transitionRows)('$name', ({ from, event, to }) => {
    expect(projection.apply(from, event)).toEqual(to)
  })

  it.each(unchangedRows)('$name returns the same state reference', ({ from, event }) => {
    expect(projection.apply(from, event)).toBe(from)
  })

  it('reuses the queue object across claim-settlement changes so the wire view does not republish', async () => {
    const ctx = await memoryFixtureContext()
    const from = state({ nextTurn: [], pending: [a] })
    const settled = projection.apply(from, await stepStart(ctx))
    expect(settled).not.toBe(from)
    expect(projection.wire.view(settled)).toBe(projection.wire.view(from))
  })

  it.each(rejectionRows)('rejects $name with the event seq', ({ from, event }) => {
    expect(() => projection.apply(from, event)).toThrow(`invalid persisted inbox splice at session seq ${event.seq}`)
  })
})

describe('admitting projection transitions', () => {
  it('reuses the admitting wire view across pure queue insertions and in-place edits', async () => {
    const ctx = await memoryFixtureContext()
    const initial = admitState()
    const queued = admittingProjection.apply(initial, await splice(ctx, { target: 'next-turn', inserted: [a] }))
    expect(admittingProjection.wire.view(queued)).toBe(admittingProjection.wire.view(initial))
    const replaced = admittingProjection.apply(
      queued,
      await splice(ctx, { target: 'next-turn', removedCount: 1, inserted: [edited], outcome: 'canceled' }),
    )
    expect(admittingProjection.wire.view(replaced)).toBe(admittingProjection.wire.view(initial))
  })

  it('tracks step claims, committed user/message settlements, returnClaims, canceled settlements, and 16-entry cap', async () => {
    const ctx = await memoryFixtureContext()
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('admitting-settled-cap') })
    const items = Array.from({ length: 18 }, (_, i) => createUserMessage({
      content: [{ type: 'text', text: `m${i}` }],
      source: { kind: 'user', rpcId: `rpc-${i}` as never },
    }))
    for (const item of items) {
      session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [item] })
      session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
      session.append('user/message', item, { surfaceOp: 'append' })
    }
    // Unmatched user/message leaves admitting view unchanged.
    session.append('user/message', c, { surfaceOp: 'append' })
    const folded = foldAdmitting(session.snapshotEvents())
    expect(folded.view.admitting).toEqual([])
    expect(folded.view.settled).toHaveLength(16)
    expect(folded.view.settled[0]).toMatchObject({ id: items[2]!.id, rpcId: 'rpc-2', outcome: 'committed' })
    expect(folded.view.settled[15]).toMatchObject({ id: items[17]!.id, rpcId: 'rpc-17', outcome: 'committed' })
    expect(admittingProjection.stateSchema.parse(JSON.parse(JSON.stringify(folded)))).toEqual(folded)

    // Returning a claimed message to next-turn clears it from admitting; unmatched user/message while admitting is non-empty is a no-op.
    session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [b] })
    session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
    session.append('user/message', c, { surfaceOp: 'append' })
    expect(foldAdmitting(session.snapshotEvents()).view.admitting).toEqual([b])
    session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [b] })
    expect(foldAdmitting(session.snapshotEvents()).view.admitting).toEqual([])
    session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [], outcome: 'canceled' })

    // Canceled queue splice records canceled settlement; re-inserting clears stale settlement; inherited seed resets view.
    session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [a] })
    const cancelEvent = session.append('agent/inbox/spliced', { target: 'next-step', start: 0, removedCount: 1, inserted: [], outcome: 'canceled' })
    const afterCancel = foldAdmitting(session.snapshotEvents())
    expect(afterCancel.view.settled.at(-1)).toEqual({ id: a.id, outcome: 'canceled', seq: cancelEvent.seq })
    session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [a] })
    expect(foldAdmitting(session.snapshotEvents()).view.settled.some(entry => entry.id === a.id)).toBe(false)
    const resumeSeed = session.append('session/end-seed', {})
    expect(admittingProjection.apply(afterCancel, resumeSeed)).toBe(afterCancel)
    session.append('session/end-seed', { inherited: true })
    const cleared = foldAdmitting(session.snapshotEvents())
    expect(cleared.view).toEqual({ admitting: [], settled: [] })
    const secondInherited = session.append('session/end-seed', { inherited: true })
    expect(admittingProjection.apply(cleared, secondInherited)).toBe(cleared)
  })
})

async function claimedInput(ctx: Context) {
  const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('inbox-claim') })
  const queued = message('queued')
  session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [queued] })
  session.append('turn/start', { turn: 1 })
  session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
  return { session, message: queued }
}

describe('inbox settlement replay', () => {
  it('recovers claims after the last started step when a turn is interrupted', async () => {
    const { session } = await claimedInput(await memoryFixtureContext())
    session.append('step/start', { turn: 1, step: 1 })
    session.append('step/end', { turn: 1, step: 1 })
    const next = message('next step')
    session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [next] })
    session.append('agent/inbox/spliced', { target: 'next-step', start: 0, removedCount: 1, inserted: [] })
    session.append('turn/end', { turn: 1, reason: { kind: 'interrupted' } })
    expect(fold(session.snapshotEvents()).claim.interrupted).toEqual([next])
  })

  it('recovers the same claim from a checkpoint and a full replay', async () => {
    const { session, message } = await claimedInput(await memoryFixtureContext())
    const before = session.snapshotEvents()
    const checkpoint = projection.stateSchema.parse(JSON.parse(JSON.stringify(fold(before))))
    session.append('turn/end', { turn: 1, reason: { kind: 'interrupted' } })

    const events = session.snapshotEvents()
    const state = fold(events.slice(before.length), checkpoint)
    expect(state).toEqual(fold(events))
    expect(state.claim).toEqual({ pending: [], interrupted: [message] })
    expect(projection.wire.view(state)).toEqual({
      'next-turn': [],
      'next-step': [],
    })
    expect(foldAdmitting(events).view).toEqual({
      admitting: [],
      settled: [{ id: message.id, outcome: 'canceled', seq: events[events.length - 1]!.seq }],
    })
    expect(projection.stateSchema.parse(JSON.parse(JSON.stringify(state)))).toEqual(state)
  })

  it.each([1, 2] as const)('rebuilds queues and claims from inbox checkpoint version %s', async (version) => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.use(SessionStore)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.sessionProjections.register(projection)
    const { session, message } = await claimedInput(ctx)
    session.append('turn/end', { turn: 1, reason: { kind: 'interrupted' } })
    const returned = session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] })
    const events = session.snapshotEvents()
    const oldQueues = { 'next-turn': [message], 'next-step': [] }
    const oldValByVersion = {
      1: oldQueues,
      2: { queues: oldQueues, settlement: { pending: [], dropped: null } },
    } as const
    const oldRows = {
      inbox: {
        ver: version,
        seq: events[0]!.seq,
        val: oldValByVersion[version],
      },
    }

    // An older row version is unusable, so the key refolds from init over the whole log.
    const restored = restoreCheckpoint(ctx, oldRows, {
      header: session.header, events, inheritedEventCount: SessionLogOffset(0), eventState: 'shared-frozen',
    })
    expect(restored.checkpoint).toEqual({ inbox: { ver: 3, seq: returned.seq, val: fold(events) } })
    expect(restored.snapshot.values).toEqual({ inbox: oldQueues })
  })

  it('reuses projection state across no-op splices and empty-admitting boundaries', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.use(MemorySessionDataService)
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('noop-inbox-folds') })
    const noopSplice = session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [] })
    const emptyTurnEnd = session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    const admittingInit = admittingProjection.init()
    expect(admittingProjection.apply(admittingInit, noopSplice).view).toBe(admittingInit.view)
    expect(admittingProjection.apply(admittingInit, emptyTurnEnd)).toBe(admittingInit)
    const wire = admittingProjection.wire.view(admittingInit)
    expect(admittingProjection.wire.view(admittingInit)).toBe(wire)
    expect(admittingProjection.wire.viewSchema.parse(wire)).toEqual(wire)
  })
})
