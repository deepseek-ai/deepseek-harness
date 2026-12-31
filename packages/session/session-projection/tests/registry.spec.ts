/**
 * SessionProjectionRegistry unit drive: eager apply on committed events with
 * lazy cell build (registration after events, session after registration),
 * the Object.is no-change gates (same state or raw view reference ⇒ zero
 * change-feed work), snapshot consistency (asOfSeq = last event seq; values
 * from the watermark cache), duplicate-key rejection, stateVersion validation,
 * and effect-tied removal of registrations and change listeners (HMR safety).
 */

import {
  checkpointRowsOf, createLiveSession, createUnpublishedSession, MemorySessionDataService, prepareStoredSession, restoreCheckpoint,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import type { DecodedSessionLog } from '@deepseek-ai/dsh-agent-loop-testkit'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import {
  buildSessionHeader,
  SESSION_FORMAT_VERSION,
  type SessionId,
  SessionLogOffset,
  SessionSeq,
  type SessionSeqCursor,
} from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface } from '@deepseek-ai/dsh-session'
import SessionStore, { type Session } from '@deepseek-ai/dsh-session-store'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { ProjectionDefinition, ProjectionStateMeta } from '@deepseek-ai/dsh-session-projection'
import { brandString } from '@deepseek-ai/dsh-brand'

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    'test/marks': { marks: string[] }
    'test/stable-view': { marks: string[] }
  }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    'test/mark': { marks: string[] }
  }
}

interface MarksView {
  marks: string[]
}
type MarksState = MarksView | null
interface StableViewState {
  revision: number
  value: MarksView
}
const marksViewSchema: z.ZodType<MarksView> = z.object({ marks: z.array(z.string()) })
const RESTORE_HEADER: SessionHeader = {
  version: SESSION_FORMAT_VERSION,
  id: brandString<SessionId>('projection-restore'),
  createdAt: 0,
  isSeeded: false,
}
/** A decoded log of independently owned test events under {@link RESTORE_HEADER}, as a replay resumes it. */
const restoreLog = (events: readonly SessionEvent[]): DecodedSessionLog =>
  ({ header: RESTORE_HEADER, events, inheritedEventCount: SessionLogOffset(0), eventState: 'detached' })
/** The meta of a live, never-failed key at `seq` under stateVersion 1. */
const liveMeta = (seq: number): ProjectionStateMeta =>
  ({ seq: seq as SessionSeqCursor, stateVersion: 1, registered: true, error: false })
/** Whole-value unit: latest test/mark event wins; unrelated events return the same reference. */
const marksUnit = (): Omit<ProjectionDefinition<'test/marks', MarksState>, 'wire'>
  & { wire: NonNullable<ProjectionDefinition<'test/marks', MarksState>['wire']> } => ({
  key: 'test/marks',
  stateSchema: marksViewSchema.nullable(),
  init: () => null,
  apply: (state, event) => (event.type === 'test/mark' ? (event).data : state),
  wire: {
    viewSchema: marksViewSchema,
    view: state => state ?? { marks: [] },
  },
  stateVersion: 1,
})

/** Host-only counting unit over every event — state changes on each apply. */
const countUnit = (): ProjectionDefinition<'test/count', number> => ({
  key: 'test/count',
  stateSchema: z.number().int().nonnegative(),
  init: () => 0,
  apply: state => state + 1,
  stateVersion: 1,
})

const stableViewUnit = (
  view: (state: StableViewState) => StableViewState['value'],
) => ({
  key: 'test/stable-view',
  stateSchema: z.object({
    revision: z.number().int().nonnegative(),
    value: marksViewSchema,
  }),
  init: () => ({ revision: 0, value: { marks: [] } }),
  apply: (state, event) => {
    if (event.type === 'turn/start') return { ...state, revision: state.revision + 1 }
    if (event.type === 'test/mark') return { revision: state.revision + 1, value: event.data }
    return state
  },
  wire: {
    viewSchema: marksViewSchema,
    view,
  },
  stateVersion: 1,
}) satisfies ProjectionDefinition<'test/stable-view', StableViewState>

/** Host-only unit whose initial state proves the exact inherited cut. */
const cutUnit = (): ProjectionDefinition<'test/cut', number> => ({
  key: 'test/cut',
  stateSchema: z.number().int().nonnegative(),
  init: (_header, inheritedEventCount) => inheritedEventCount,
  apply: state => state,
  stateVersion: 1,
})

async function harness(): Promise<{ ctx: Context; session: SessionInterface }> {
  const ctx = new Context()
  await ctx.use(SessionStore)
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionProjectionRegistry)
  return { ctx, session: await createLiveSession(ctx, { id: brandString<SessionId>('registry-drive-harness') }) }
}

const mark = (session: SessionInterface, marks: string[]): SessionEvent =>
  session.append('test/mark', { marks })

const STATE_SEQUENCES = [
  [0, 0, 0, 0],
  [0, 0, 0, 1],
  [0, 0, 1, 0],
  [0, 0, 1, 1],
  [0, 0, 1, 2],
  [0, 1, 0, 0],
  [0, 1, 0, 1],
  [0, 1, 0, 2],
  [0, 1, 1, 0],
  [0, 1, 1, 1],
  [0, 1, 1, 2],
  [0, 1, 2, 0],
  [0, 1, 2, 1],
  [0, 1, 2, 2],
  [0, 1, 2, 3],
] as const

function identitySequences(length: number): number[][] {
  const sequences: number[][] = []
  const visit = (sequence: number[], highest: number): void => {
    if (sequence.length === length) {
      sequences.push(sequence)
      return
    }
    for (let value = 0; value <= highest + 1; value++) {
      visit([...sequence, value], Math.max(highest, value))
    }
  }
  visit([0], 0)
  return sequences
}

function sameIdentities(left: readonly unknown[], right: readonly unknown[]): boolean {
  return left.length === right.length && left.every((value, index) => Object.is(value, right[index]))
}

function sequenceName(sequence: readonly number[], prefix: string): string {
  return sequence.map(value => `${prefix}${String(value + 1)}`).join(',')
}

describe('SessionProjectionRegistry drive', () => {
  it('supplies the exact inherited cut to live, restored, and hydrated projection initialization', async () => {
    const ctx = new Context()
    await ctx.use(SessionStore)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    const cut = await ctx.sessionProjections.register(cutUnit())
    const inherited: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
      { type: 'turn/end', seq: SessionSeq(1), time: 2, data: { turn: 1, reason: { kind: 'completed' } } },
    ]
    const session = await createLiveSession(ctx, {
      id: brandString<SessionId>('projection-cut'),
      seed: inherited,
      inheritedEventCount: SessionLogOffset(inherited.length),
      meta: { isSeeded: true },
    })

    expect(cut.stateOf(session)).toBe(inherited.length)
    const restored = restoreCheckpoint(ctx, {}, {
      header: session.header,
      events: inherited,
      inheritedEventCount: session.inheritedEventCount,
      eventState: 'detached',
    })
    expect(restored.checkpoint['test/cut']?.val).toBe(inherited.length)
    const prepared = await createUnpublishedSession(ctx, {
      id: brandString<SessionId>('projection-cut-prepared'),
      seed: inherited,
      header: { ...session.header, id: brandString<SessionId>('projection-cut-prepared') },
      inheritedEventCount: session.inheritedEventCount,
    })
    // The prepared Session's log ends with its `session/end-seed` marker.
    expect(ctx.sessionProjections.getProjections(prepared).asOfSeq).toBe(prepared.seq - 1)
    expect(cut.stateOf(prepared)).toBe(inherited.length)
  })

  it('drives a registered unit over committed events and snapshots the current value', async () => {
    const { ctx, session } = await harness()
    await ctx.sessionProjections.register(marksUnit())
    mark(session, ['a'])
    mark(session, ['a', 'b'])
    const snapshot = ctx.sessionProjections.getProjections(session)
    expect(snapshot.values['test/marks']).toEqual({ marks: ['a', 'b'] })
    expect(snapshot.asOfSeq).toBe(session.seq - 1)
  })

  it('serves the deprecated snapshotData(data, keys) as getProjections(data, keys)', async () => {
    const { ctx, session } = await harness()
    await ctx.sessionProjections.register(marksUnit())
    mark(session, ['a'])
    const view = session.readonlyView()
    // oxlint-disable-next-line typescript/no-deprecated -- This case pins the deprecated name's delegation.
    expect(ctx.sessionProjections.snapshotData(view, ['test/marks'])).toEqual(ctx.sessionProjections.getProjections(view, ['test/marks']))
  })

  it('builds the cell lazily from the full log for a unit registered after events flowed', async () => {
    const { ctx, session } = await harness()
    mark(session, ['pre-registration'])
    await ctx.sessionProjections.register(marksUnit())
    expect(ctx.sessionProjections.getProjections(session).values['test/marks']).toEqual({ marks: ['pre-registration'] })
    // The lazily-built cell then continues on the live drive path.
    mark(session, ['after'])
    expect(ctx.sessionProjections.getProjections(session).values['test/marks']).toEqual({ marks: ['after'] })
  })

  it('serves init-derived state and asOfSeq -1 for an empty log', async () => {
    const { ctx, session } = await harness()
    await ctx.sessionProjections.register(marksUnit())
    const snapshot = ctx.sessionProjections.getProjections(session)
    expect(snapshot.asOfSeq).toBe(-1)
    expect(snapshot.values['test/marks']).toEqual({ marks: [] })
  })

  it('notifies onChanged with the validated view and the causing seq, and skips same-reference applies', async () => {
    const { ctx, session } = await harness()
    await ctx.sessionProjections.register(marksUnit())
    const seen: { key: string; value: unknown; seq: SessionSeq; sessionId: string }[] = []
    ctx.sessionProjections.onChanged((changedSession, key, value, seq) => {
      seen.push({ key, value, seq, sessionId: String(changedSession.id) })
    })
    const event = mark(session, ['a'])
    // Non-matching event: apply returns the same reference — no notification.
    session.append('turn/start', { turn: 1 })
    expect(seen).toEqual([{ key: 'test/marks', value: { marks: ['a'] }, seq: event.seq, sessionId: String(session.id) }])
  })

  it('notifies onEventChanged once per event with every changed key in registration order', async () => {
    const { ctx, session } = await harness()
    await ctx.sessionProjections.register(marksUnit())
    await ctx.sessionProjections.register(countUnit())
    // A distinct but reference-stable view, so the two entries carry different values.
    const upper = new WeakMap<MarksView, MarksView>()
    await ctx.sessionProjections.register(stableViewUnit((state) => {
      const cached = upper.get(state.value)
      if (cached !== undefined) return cached
      const view = { marks: state.value.marks.map(item => item.toUpperCase()) }
      upper.set(state.value, view)
      return view
    }))
    const order: string[] = []
    const events: { changes: readonly { key: string; val: unknown }[]; seq: SessionSeq; sessionId: string }[] = []
    ctx.sessionProjections.onChanged((_session, key) => { order.push(`key:${key}`) })
    ctx.sessionProjections.onEventChanged((changedSession, changes, seq) => {
      order.push('event')
      events.push({ changes, seq, sessionId: String(changedSession.id) })
    })

    const event = mark(session, ['a'])
    // Host-only and same-reference view changes publish nothing.
    session.append('turn/start', { turn: 1 })

    expect(events).toEqual([{
      changes: [{ key: 'test/marks', val: { marks: ['a'] } }, { key: 'test/stable-view', val: { marks: ['A'] } }],
      seq: event.seq,
      sessionId: String(session.id),
    }])
    expect(order).toEqual(['key:test/marks', 'key:test/stable-view', 'event'])
  })

  it('still delivers the changes made before a later unit throws', async () => {
    const { ctx, session } = await harness()
    await ctx.sessionProjections.register(marksUnit())
    // A fresh invalid view on every change: its schema parse throws after test/marks was collected.
    await ctx.sessionProjections.register(stableViewUnit(() => ({ marks: 1 }) as never))
    const events: { changes: readonly { key: string; val: unknown }[]; seq: SessionSeq }[] = []
    ctx.sessionProjections.onEventChanged((_session, changes, seq) => {
      events.push({ changes, seq })
    })

    const event = mark(session, ['a'])

    expect(events).toEqual([{ changes: [{ key: 'test/marks', val: { marks: ['a'] } }], seq: event.seq }])
  })

  it('computes views for an event listener alone and stops after its disposer runs', async () => {
    const { ctx, session } = await harness()
    const view = vi.fn((state: StableViewState) => state.value)
    await ctx.sessionProjections.register(stableViewUnit(view))
    const seen: { keys: readonly string[]; seq: SessionSeq }[] = []
    const stop = ctx.sessionProjections.onEventChanged((_session, changes, seq) => {
      seen.push({ keys: changes.map(change => change.key), seq })
    })

    const event = session.append('turn/start', { turn: 1 })
    expect(view).toHaveBeenCalledOnce()
    expect(seen).toEqual([{ keys: ['test/stable-view'], seq: event.seq }])

    stop()
    mark(session, ['after-stop'])
    expect(seen).toHaveLength(1)
    expect(view).toHaveBeenCalledOnce()
  })

  it('removes event-level change listeners when their owning fiber unloads (HMR safety)', async () => {
    const { ctx, session } = await harness()
    await ctx.sessionProjections.register(marksUnit())
    const notifications: (readonly string[])[] = []
    const fiber = ctx.use(Object.assign((inner: Context) => {
      inner.sessionProjections.onEventChanged((_session, changes) => {
        notifications.push(changes.map(change => change.key))
      })
    }, { inject: ['sessionProjections'] }))
    await fiber
    mark(session, ['live'])
    await fiber.dispose()
    mark(session, ['after-dispose'])
    expect(notifications).toEqual([['test/marks']])
    expect(ctx.sessionProjections.getProjections(session).values).toEqual({ 'test/marks': { marks: ['after-dispose'] } })
  })

  it('does not compute a view while no change listener exists', async () => {
    const { ctx, session } = await harness()
    const view = vi.fn((state: StableViewState) => state.value)
    const handle = await ctx.sessionProjections.register(stableViewUnit(view))

    session.append('turn/start', { turn: 1 })
    session.append('turn/start', { turn: 2 })

    expect(handle.stateOf(session).revision).toBe(2)
    expect(view).not.toHaveBeenCalled()
  })

  it('publishes the first observed view and suppresses later same-reference views', async () => {
    const { ctx, session } = await harness()
    const view = vi.fn((state: StableViewState) => state.value)
    await ctx.sessionProjections.register(stableViewUnit(view))

    const seen: unknown[] = []
    ctx.sessionProjections.onChanged((_session, key, value) => {
      if (key === 'test/stable-view') seen.push(value)
    })

    session.append('turn/start', { turn: 1 })
    session.append('turn/start', { turn: 2 })

    expect(seen).toEqual([{ marks: [] }])
    expect(view).toHaveBeenCalledTimes(2)

    mark(session, ['changed'])
    expect(seen).toEqual([{ marks: [] }, { marks: ['changed'] }])
    expect(view).toHaveBeenCalledTimes(3)
  })

  it('publishes the first view after an unobserved state change', async () => {
    const { ctx, session } = await harness()
    const view = vi.fn((state: StableViewState) => state.value)
    await ctx.sessionProjections.register(stableViewUnit(view))
    const first: unknown[] = []
    const stop = ctx.sessionProjections.onChanged((_session, key, value) => {
      if (key === 'test/stable-view') first.push(value)
    })

    session.append('turn/start', { turn: 1 })
    stop()
    session.append('turn/start', { turn: 2 })
    expect(view).toHaveBeenCalledTimes(1)

    const resumed: unknown[] = []
    ctx.sessionProjections.onChanged((_session, key, value) => {
      if (key === 'test/stable-view') resumed.push(value)
    })
    session.append('turn/start', { turn: 3 })

    expect(first).toEqual([{ marks: [] }])
    expect(resumed).toEqual([{ marks: [] }])
    expect(view).toHaveBeenCalledTimes(2)
  })

  it('matches every four-state identity sequence across listener gaps and raw-view identities', async () => {
    const { ctx } = await harness()
    const initialState: MarksState = { marks: ['initial'] }
    const stateByEvent = new Map<string, MarksState>()
    const viewByState = new Map<MarksState, MarksView>()
    const computedViews: MarksView[] = []
    await ctx.sessionProjections.register({
      key: 'test/marks',
      stateSchema: marksViewSchema.nullable(),
      init: () => initialState,
      apply: (state, event) => {
        if (event.type !== 'test/mark') return state
        const token = event.data.marks[0]
        if (token === undefined || !stateByEvent.has(token)) return state
        return stateByEvent.get(token) as MarksState
      },
      wire: {
        viewSchema: marksViewSchema,
        view: (state) => {
          const value = viewByState.get(state)
          if (value === undefined) throw new Error('test state lacks a raw view')
          computedViews.push(value)
          return value
        },
      },
      stateVersion: 1,
    })

    const failures = new Map<string, unknown>()
    let mismatchCount = 0
    let checked = 0
    for (const stateSequence of STATE_SEQUENCES) {
      const stateCount = Math.max(...stateSequence) + 1
      for (const viewSequence of identitySequences(stateCount)) {
        for (const baselineKnown of [false, true]) {
          for (let listenerMask = 0; listenerMask < 8; listenerMask++) {
            const scenario = String(checked++)
            const states = Array.from(
              { length: stateCount },
              (_, index): MarksState => ({ marks: [`state-${scenario}-${String(index)}`] }),
            )
            const views = Array.from(
              { length: Math.max(...viewSequence) + 1 },
              (): MarksView => ({ marks: [] }),
            )
            for (let index = 0; index < stateCount; index++) {
              viewByState.set(states[index] as MarksState, views[viewSequence[index] as number] as MarksView)
            }
            for (let index = 0; index < stateSequence.length; index++) {
              stateByEvent.set(`${scenario}:${String(index)}`, states[stateSequence[index] as number] as MarksState)
            }

            const session = await createLiveSession(ctx, { id: brandString<SessionId>(`registry-identity-${scenario}`) })
            const notifications: number[] = []
            let stop: (() => void) | undefined
            const setListening = (listening: boolean): void => {
              if (listening && stop === undefined) {
                stop = ctx.sessionProjections.onChanged((changedSession, key, _value, seq) => {
                  if (changedSession === session && key === 'test/marks') notifications.push(seq)
                })
              } else if (!listening && stop !== undefined) {
                stop()
                stop = undefined
              }
            }

            setListening(baselineKnown)
            mark(session, [`${scenario}:0`])
            computedViews.length = 0
            notifications.length = 0

            const expectedViews: MarksView[] = []
            const expectedNotifications: number[] = []
            let comparable = baselineKnown
              ? views[viewSequence[stateSequence[0] as number] as number] as MarksView
              : undefined
            for (let index = 1; index < stateSequence.length; index++) {
              const listening = (listenerMask & (1 << (index - 1))) !== 0
              setListening(listening)
              const changed = stateSequence[index] !== stateSequence[index - 1]
              if (changed) {
                if (listening) {
                  const current = views[viewSequence[stateSequence[index] as number] as number] as MarksView
                  expectedViews.push(current)
                  if (comparable === undefined || !Object.is(comparable, current)) {
                    expectedNotifications.push(index)
                  }
                  comparable = current
                } else {
                  comparable = undefined
                }
              }
              mark(session, [`${scenario}:${String(index)}`])
            }
            setListening(false)

            if (!sameIdentities(computedViews, expectedViews)
              || notifications.length !== expectedNotifications.length
              || notifications.some((seq, index) => seq !== expectedNotifications[index])) {
              mismatchCount += 1
              const stateName = sequenceName(stateSequence, 'v')
              if (!failures.has(stateName) || (baselineKnown && listenerMask === 7)) {
                failures.set(stateName, {
                  state: stateName,
                  view: stateSequence.map(value => `r${String((viewSequence[value] as number) + 1)}`).join(','),
                  baseline: baselineKnown ? 'known' : 'unknown',
                  listeners: [0, 1, 2]
                    .map(index => (listenerMask & (1 << index)) === 0 ? 'off' : 'on')
                    .join(','),
                  expectedViewCalls: expectedViews.length,
                  actualViewCalls: computedViews.length,
                  expectedNotifications,
                  actualNotifications: [...notifications],
                })
              }
            }
            computedViews.length = 0
          }
        }
      }
    }

    expect({ checked, mismatchCount, failures: [...failures.values()] }).toEqual({
      checked: 960,
      mismatchCount: 0,
      failures: [],
    })
  })

  it('drives independently per session (cells are per-session watermarks)', async () => {
    const { ctx, session } = await harness()
    const other = await createLiveSession(ctx, { id: brandString<SessionId>('registry-cell-independent-other') })
    await ctx.sessionProjections.register(marksUnit())
    mark(session, ['one'])
    mark(other, ['two'])
    expect(ctx.sessionProjections.getProjections(session).values['test/marks']).toEqual({ marks: ['one'] })
    expect(ctx.sessionProjections.getProjections(other).values['test/marks']).toEqual({ marks: ['two'] })
  })

  it('updates host-only units without publishing them to wire listeners', async () => {
    const { ctx, session } = await harness()
    await ctx.sessionProjections.register(marksUnit())
    const count = await ctx.sessionProjections.register(countUnit())
    const changedKeys: string[] = []
    ctx.sessionProjections.onChanged((_session, key) => {
      changedKeys.push(key)
    })
    session.append('turn/start', { turn: 1 })
    // A client-visible unit the drive sees for the first time publishes its view; the host-only unit never does.
    expect(changedKeys).toEqual(['test/marks'])
    session.append('turn/start', { turn: 2 })
    expect(changedKeys).toEqual(['test/marks'])
    expect(count.stateOf(session)).toBe(2)
    expect(ctx.sessionProjections.getProjections(session).values).toEqual({ 'test/marks': { marks: [] } })
  })

  it('shares one unit between registrants of the same key', async () => {
    const { ctx, session } = await harness()
    await ctx.sessionProjections.register(marksUnit())

    // One definition already serves every session (cells are keyed by
    // Session), and registrants are per-session now: an agent preset mounts
    // the same tool package once per agent.
    const handle = await ctx.sessionProjections.register(marksUnit())
    expect(typeof handle.stateOf).toBe('function')
    mark(session, ['kept'])
    expect(ctx.sessionProjections.getProjections(session).values['test/marks']).toEqual({ marks: ['kept'] })
  })

  it('keeps the unit until the last registrant releases it', async () => {
    const { ctx, session } = await harness()
    const first = await ctx.sessionProjections.register(marksUnit())
    const second = await ctx.sessionProjections.register(marksUnit())
    mark(session, ['kept'])

    await first.dispose()

    // The regression this counts against: without last-release semantics, one
    // session ending strips the projection from every other live session,
    // because the first registrant owns the only disposer.
    expect(ctx.sessionProjections.getProjections(session).values['test/marks']).toEqual({ marks: ['kept'] })
    await second.dispose()
    expect(ctx.sessionProjections.getProjections(session).values).toEqual({})
  })

  it('refuses to share a key across a stateVersion change', async () => {
    const { ctx } = await harness()
    await ctx.sessionProjections.register(marksUnit())

    // The one incompatibility a runtime comparison can name: the versioned
    // contract says the cached state shape differs, so the two cannot share
    // cells. Everything else about a definition is functions.
    await expect(Promise.resolve(ctx.sessionProjections.register({ ...marksUnit(), stateVersion: 9 })))
      .rejects.toThrow(/already registered at stateVersion 1; refusing to share it with stateVersion 9/)
  })

  it('rejects a non-integer or negative stateVersion at register time', async () => {
    const { ctx } = await harness()
    await expect(Promise.resolve(ctx.sessionProjections.register({ ...marksUnit(), stateVersion: -1 }))).rejects.toThrow(/stateVersion/)
    await expect(Promise.resolve(ctx.sessionProjections.register({ ...marksUnit(), stateVersion: 1.5 }))).rejects.toThrow(/stateVersion/)
  })

  it('register() disposer releases the key from snapshots and frees it for re-registration', async () => {
    const { ctx, session } = await harness()
    const dispose = await ctx.sessionProjections.register(marksUnit())
    mark(session, ['cached'])
    await dispose.dispose()
    expect(ctx.sessionProjections.getProjections(session).values).toEqual({})
    await ctx.sessionProjections.register(marksUnit())
    // Fresh registration rebuilds from the log, not from a stale cell.
    expect(ctx.sessionProjections.getProjections(session).values['test/marks']).toEqual({ marks: ['cached'] })
  })

  it('freezes a released unit: checkpoints keep its last cell while every live face skips it', async () => {
    const { ctx, session } = await harness()
    vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const owner = ctx.use(Object.assign(async (inner: Context) => {
      await inner.sessionProjections.register(marksUnit())
    }, { inject: ['sessionProjections'] }))
    await owner
    await ctx.sessionProjections.register(countUnit())
    const released = mark(session, ['released'])
    expect(ctx.sessionProjections.summaryKeys().has('test/marks')).toBe(true)
    await owner.dispose()

    const after = mark(session, ['after'])
    const fresh = await createLiveSession(ctx, { id: brandString<SessionId>('registry-frozen-unit-fresh') })
    expect(ctx.sessionProjections.summaryKeys().has('test/marks')).toBe(false)
    expect(ctx.sessionProjections.getProjections(session).values).toEqual({})
    // oxlint-disable-next-line typescript/no-deprecated -- The deprecated key read reports a released key as absent.
    expect(ctx.sessionProjections.stateOf(session, 'test/marks')).toBeUndefined()
    // oxlint-disable-next-line typescript/no-deprecated -- Its materializing read skips the released unit.
    expect(ctx.sessionProjections.stateOf(session, 'test/count')).toBe(2)
    // No drive, snapshot, or materializing read advanced the released cell.
    const rows = checkpointRowsOf(ctx, session)
    expect(rows).toEqual({
      'test/marks': { ver: 1, seq: released.seq, val: { marks: ['released'] } },
      'test/count': { ver: 1, seq: after.seq, val: 2 },
    })
    // A Session created after the release never gets a cell for the unit.
    expect(checkpointRowsOf(ctx, fresh)).toEqual({ 'test/count': { ver: 1, seq: -1, val: 0 } })

    // A restore consults only live units: the frozen row is neither restored nor viewed.
    const events = [released, after]
    expect(restoreCheckpoint(ctx, rows, { ...restoreLog(events), eventState: 'shared-frozen' })).toEqual({
      snapshot: { asOfSeq: after.seq, values: {}, meta: { 'test/count': liveMeta(after.seq) } },
      checkpoint: { 'test/count': { ver: 1, seq: after.seq, val: 2 } },
    })
    const prepared = await createUnpublishedSession(ctx, { id: brandString<SessionId>('projection-hydrate-released'), seed: events })
    const end = prepared.seq - 1
    expect(ctx.sessionProjections.getProjections(prepared)).toEqual({ asOfSeq: end, values: {}, meta: { 'test/count': liveMeta(end) } })
    expect(checkpointRowsOf(ctx, prepared)).not.toHaveProperty('test/marks')
  })

  it('re-registering a released key refolds the Session instead of continuing the frozen cell', async () => {
    const { ctx, session } = await harness()
    const owner = ctx.use(Object.assign(async (inner: Context) => {
      await inner.sessionProjections.register(marksUnit())
    }, { inject: ['sessionProjections'] }))
    await owner
    const released = mark(session, ['released'])
    await owner.dispose()
    const after = mark(session, ['after'])
    expect(checkpointRowsOf(ctx, session)['test/marks'])
      .toEqual({ ver: 1, seq: released.seq, val: { marks: ['released'] } })

    const replacement = await ctx.sessionProjections.register(marksUnit())
    expect(replacement.stateOf(session)).toEqual({ marks: ['after'] })
    expect(checkpointRowsOf(ctx, session)['test/marks'])
      .toEqual({ ver: 1, seq: after.seq, val: { marks: ['after'] } })
    expect(ctx.sessionProjections.getProjections(session).values['test/marks']).toEqual({ marks: ['after'] })
  })

  it('removes registrations and change listeners when their owning fiber unloads (HMR safety)', async () => {
    const { ctx, session } = await harness()
    const notifications: string[] = []
    const fiber = ctx.use(Object.assign(async (inner: Context) => {
      await inner.sessionProjections.register(marksUnit())
      inner.sessionProjections.onChanged((_session, key) => {
        notifications.push(key)
      })
    }, { inject: ['sessionProjections'] }))
    await fiber
    mark(session, ['live'])
    expect(notifications).toEqual(['test/marks'])
    await fiber.dispose()
    mark(session, ['after-dispose'])
    expect(notifications).toEqual(['test/marks'])
    expect(ctx.sessionProjections.getProjections(session).values).toEqual({})
  })

  it('retains readable state during owner teardown', async () => {
    const { ctx, session } = await harness()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    let observed: MarksState | undefined
    const fiber = ctx.use(Object.assign(async (inner: Context) => {
      const handle = await inner.sessionProjections.register(marksUnit())
      inner.effect(() => () => { observed = handle.stateOf(session) })
    }, { inject: ['sessionProjections'] }))
    await fiber
    mark(session, ['live'])
    await fiber.dispose()
    expect(observed).toEqual({ marks: ['live'] })
    expect(ctx.sessionProjections.getProjections(session).values['test/marks']).toBeUndefined()
  })

  it('snapshot serves client views and excludes host-only state', async () => {
    const { ctx, session } = await harness()
    await ctx.sessionProjections.register(marksUnit())
    const count = await ctx.sessionProjections.register(countUnit())
    mark(session, ['a', 'b'])
    const values = ctx.sessionProjections.getProjections(session).values
    expect(values['test/marks']).toEqual({ marks: ['a', 'b'] })
    expect('test/count' in values).toBe(false)
    expect(count.stateOf(session)).toBe(1)
    expect('test/unregistered' in values).toBe(false)
  })

  it('snapshot with keys computes only the selected units', async () => {
    const { ctx, session } = await harness()
    mark(session, ['a'])
    await ctx.sessionProjections.register(marksUnit())
    const unselectedApply = vi.fn((state: StableViewState) => state)
    await ctx.sessionProjections.register({ ...stableViewUnit(state => state.value), apply: unselectedApply })
    expect(ctx.sessionProjections.getProjections(session, ['test/marks']).values).toEqual({ 'test/marks': { marks: ['a'] } })
    expect(unselectedApply).not.toHaveBeenCalled()
  })

  it('snapshot without keys folds host-only units into meta without serving their values', async () => {
    const { ctx, session } = await harness()
    const event = mark(session, ['a'])
    await ctx.sessionProjections.register(marksUnit())
    const hostApply = vi.fn((state: number) => state + 1)
    await ctx.sessionProjections.register({ ...countUnit(), apply: hostApply })
    const snapshot = ctx.sessionProjections.getProjections(session)
    expect(snapshot.values).toEqual({ 'test/marks': { marks: ['a'] } })
    expect(snapshot.meta).toEqual({ 'test/marks': liveMeta(event.seq), 'test/count': liveMeta(event.seq) })
    expect(snapshot.error).toBeUndefined()
    expect(hostApply).toHaveBeenCalledOnce()
    // A selection reports only its keys.
    expect(ctx.sessionProjections.getProjections(session, ['test/marks']).meta).toEqual({ 'test/marks': liveMeta(event.seq) })
  })

  it('snapshot with keys ignores an unselected unit that fails to apply; without keys it reports the stop', async () => {
    const { ctx, session } = await harness()
    const event = mark(session, ['a'])
    await ctx.sessionProjections.register(marksUnit())
    const failure = new Error('unselected unit failed')
    await ctx.sessionProjections.register({
      ...stableViewUnit(state => state.value),
      apply: (): StableViewState => { throw failure },
    })
    const selected = ctx.sessionProjections.getProjections(session, ['test/marks'])
    expect(selected.values).toEqual({ 'test/marks': { marks: ['a'] } })
    expect(selected.error).toBeUndefined()
    const whole = ctx.sessionProjections.getProjections(session)
    expect(whole.values).toEqual({ 'test/marks': { marks: ['a'] }, 'test/stable-view': { marks: [] } })
    expect(whole.meta).toEqual({
      'test/marks': liveMeta(event.seq),
      'test/stable-view': { seq: -1, stateVersion: 1, registered: true, error: true },
    })
    expect(whole.error).toBe(failure)
  })

  it('stops a unit whose transition throws at the accepted prefix while other units keep driving', async () => {
    const { ctx, session } = await harness()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    await ctx.sessionProjections.register(marksUnit())
    const failure = new Error('transition failed')
    const apply = vi.fn((state: StableViewState, event: SessionEvent): StableViewState => {
      if (event.type === 'test/mark' && event.data.marks.includes('boom')) throw failure
      if (event.type === 'test/mark') return { revision: state.revision + 1, value: event.data }
      return state
    })
    const stable = await ctx.sessionProjections.register({ ...stableViewUnit(state => state.value), apply })
    const changes: [string, unknown, SessionSeq][] = []
    ctx.sessionProjections.onChanged((_session, key, value, seq) => { changes.push([key, value, seq]) })
    const events: SessionSeq[] = []
    ctx.sessionProjections.onEventChanged((_session, _changes, seq) => { events.push(seq) })

    const accepted = mark(session, ['ok'])
    const boom = mark(session, ['boom'])
    const after = mark(session, ['after'])

    // The stopped unit published its accepted prefix only; the other unit kept publishing.
    expect(changes).toEqual([
      ['test/marks', { marks: ['ok'] }, accepted.seq],
      ['test/stable-view', { marks: ['ok'] }, accepted.seq],
      ['test/marks', { marks: ['boom'] }, boom.seq],
      ['test/marks', { marks: ['after'] }, after.seq],
    ])
    expect(events).toEqual([accepted.seq, boom.seq, after.seq])
    // The failing event is never retried.
    expect(apply.mock.calls.map(([, event]) => event.seq)).toEqual([accepted.seq, boom.seq])
    expect(warn).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(
      `session "${session.id}" state "test/stable-view" stopped at seq ${String(accepted.seq)}: Error: transition failed`,
    ))

    const snapshot = ctx.sessionProjections.getProjections(session)
    expect(snapshot.asOfSeq).toBe(after.seq)
    expect(snapshot.values).toEqual({ 'test/marks': { marks: ['after'] }, 'test/stable-view': { marks: ['ok'] } })
    expect(snapshot.meta).toEqual({
      'test/marks': liveMeta(after.seq),
      'test/stable-view': { seq: accepted.seq, stateVersion: 1, registered: true, error: true },
    })
    expect(snapshot.error).toBe(failure)
    // Host reads throw the value the transition threw.
    expect(() => stable.stateOf(session)).toThrow(failure)
    expect(() => stable.readerFor(session)()).toThrow(failure)
    // oxlint-disable-next-line typescript/no-deprecated -- The deprecated keyed read throws like the handle.
    expect(() => ctx.sessionProjections.stateOf(session, 'test/stable-view')).toThrow(failure)
    // The checkpoint keeps the stopped unit's accepted prefix at the seq it stopped at.
    expect(checkpointRowsOf(ctx, session)).toEqual({
      'test/marks': { ver: 1, seq: after.seq, val: { marks: ['after'] } },
      'test/stable-view': { ver: 1, seq: accepted.seq, val: { revision: 1, value: { marks: ['ok'] } } },
    })
    expect(apply).toHaveBeenCalledTimes(2)
  })

  it('stops a lazily built unit at the accepted prefix of the full log', async () => {
    const { ctx, session } = await harness()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const accepted = mark(session, ['ok'])
    mark(session, ['boom'])
    const failure = new Error('late fold failed')
    const count = await ctx.sessionProjections.register({
      ...countUnit(),
      apply: (state, event) => {
        if (event.type === 'test/mark' && event.data.marks.includes('boom')) throw failure
        return state + 1
      },
    })
    expect(() => count.stateOf(session)).toThrow(failure)
    // A Host-only stop shows in `meta` only: the client-visible read carries no `error` for a unit it does not serve.
    expect(ctx.sessionProjections.getProjections(session)).toEqual({
      asOfSeq: 1,
      values: {},
      meta: { 'test/count': { seq: accepted.seq, stateVersion: 1, registered: true, error: true } },
    })
    expect(warn).not.toHaveBeenCalled()
    // A unit registered mid-drive folds the prefix first; a stop there leaves the driven event unapplied too.
    const late = vi.fn((state: number, event: SessionEvent) => {
      if (event.type === 'test/mark' && event.data.marks.includes('boom')) throw failure
      return state + 1
    })
    const stop = ctx.on('session/event', () => {
      stop()
      void ctx.sessionProjections.register({ ...countUnit(), key: 'test/cut', apply: late })
    }, { prepend: true })
    mark(session, ['after'])
    expect(late.mock.calls.map(([, event]) => event.seq)).toEqual([0, 1])
    expect(ctx.sessionProjections.getProjections(session).meta['test/cut']).toEqual({ seq: 0, stateVersion: 1, registered: true, error: true })
    // The drive met this stop itself, so it is warned.
    expect(warn).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('state "test/cut" stopped at seq 0: Error: late fold failed'))
  })

  it('stops a unit during a read that advances its cell ahead of the drive', async () => {
    const { ctx, session } = await harness()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const failure = new Error('read-path fold failed')
    const apply = vi.fn((state: number, event: SessionEvent) => {
      if (event.type === 'test/mark' && event.data.marks.includes('boom')) throw failure
      return state + 1
    })
    const count = await ctx.sessionProjections.register({ ...countUnit(), apply })
    expect(count.stateOf(session)).toBe(0)
    const seen: unknown[] = []
    ctx.on('session/event', (target: Session) => {
      try {
        seen.push(count.stateOf(target))
      } catch (error: unknown) {
        seen.push(error)
      }
    }, { prepend: true })
    const accepted = mark(session, ['ok'])
    mark(session, ['boom'])
    mark(session, ['after'])
    // The read advanced the cell through `ok`, stopped it at `boom`, and the drive retried nothing;
    // only reads report a stop the drive did not meet itself.
    expect(seen).toEqual([1, failure, failure])
    expect(apply.mock.calls.map(([, event]) => event.seq)).toEqual([accepted.seq, accepted.seq + 1])
    expect(warn).not.toHaveBeenCalled()
    expect(ctx.sessionProjections.getProjections(session).meta['test/count']).toEqual({ seq: accepted.seq, stateVersion: 1, registered: true, error: true })
  })

  it('keeps a Host-only stop out of `error` while a client-visible stop sets it, on every read face', async () => {
    const { ctx, session } = await harness()
    vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const hostFailure = new Error('host-only unit stopped')
    const wireFailure = new Error('wire unit stopped')
    const host = await ctx.sessionProjections.register({
      ...countUnit(),
      apply: (state, event) => { if (event.type === 'turn/start') throw hostFailure; return state + 1 },
    })
    await ctx.sessionProjections.register({
      ...marksUnit(),
      apply: (state, event) => {
        if (event.type === 'test/mark' && event.data.marks.includes('boom')) throw wireFailure
        return event.type === 'test/mark' ? event.data : state
      },
    })
    const stopHost = session.append('turn/start', { turn: 1 })
    // Host-only stop only: `meta` reports it, `error` stays absent, the owner's read throws.
    const live = ctx.sessionProjections.getProjections(session)
    expect(live.error).toBeUndefined()
    expect(live.meta['test/count']).toMatchObject({ seq: stopHost.seq - 1, error: true })
    expect(() => host.stateOf(session)).toThrow(hostFailure)
    const events = session.snapshotEvents()
    const restored = restoreCheckpoint(ctx, {}, { ...restoreLog(events), eventState: 'shared-frozen' })
    expect(restored.snapshot.error).toBeUndefined()
    expect(restored.snapshot.meta['test/count']).toMatchObject({ error: true })
    const prepared = await createUnpublishedSession(ctx, { id: brandString<SessionId>('registry-host-only-stop'), seed: events })
    expect(ctx.sessionProjections.getProjections(prepared).error).toBeUndefined()
    expect(ctx.sessionProjections.getProjections(prepared).error).toBeUndefined()
    // A client-visible stop sets `error`.
    mark(session, ['boom'])
    expect(ctx.sessionProjections.getProjections(session).error).toBe(wireFailure)
  })

  it('checkpoints every persisted unit with its stateVersion and per-cell watermark', async () => {
    const { ctx, session } = await harness()
    await ctx.sessionProjections.register(marksUnit())
    await ctx.sessionProjections.register({ ...countUnit(), stateVersion: 7 })
    const markEvent = mark(session, ['a'])
    const rows = checkpointRowsOf(ctx, session)
    expect(rows['test/marks']).toEqual({ ver: 1, seq: markEvent.seq, val: { marks: ['a'] } })
    expect(rows['test/count']).toEqual({ ver: 7, seq: markEvent.seq, val: 1 })
    // Empty log: init-derived state at watermark -1.
    const fresh = await createLiveSession(ctx, { id: brandString<SessionId>('registry-checkpoint-empty-log') })
    expect(checkpointRowsOf(ctx, fresh)['test/marks']).toEqual({ ver: 1, seq: -1, val: null })
  })

  it('checkpoint states are detached clones — mutating them cannot corrupt the watermark cache', async () => {
    const { ctx, session } = await harness()
    await ctx.sessionProjections.register(marksUnit())
    mark(session, ['a'])
    const rows = checkpointRowsOf(ctx, session)
    // Hostile (or merely careless) consumer mutates the handed-out state.
    ;(rows['test/marks']?.val as { marks: string[] }).marks.push('INJECTED')
    // The registry's authoritative cell is untouched: snapshot and a fresh
    // checkpoint both still serve the committed value.
    expect(ctx.sessionProjections.getProjections(session).values['test/marks']).toEqual({ marks: ['a'] })
    expect(checkpointRowsOf(ctx, session)['test/marks']?.val).toEqual({ marks: ['a'] })
  })

  it('restore folds past each usable row and refolds from init on version mismatch', async () => {
    const { ctx } = await harness()
    const marksApply = vi.fn((state: MarksState, event: SessionEvent): MarksState => (event.type === 'test/mark' ? event.data : state))
    await ctx.sessionProjections.register({ ...marksUnit(), apply: marksApply })
    await ctx.sessionProjections.register(countUnit())
    const full: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 0, data: { turn: 1 } },
      { type: 'test/mark', seq: SessionSeq(1), time: 1, data: { marks: ['old'] } },
      { type: 'test/mark', seq: SessionSeq(2), time: 2, data: { marks: ['old', '2'] } },
      { type: 'test/mark', seq: SessionSeq(3), time: 3, data: { marks: ['new'] } },
      { type: 'turn/end', seq: SessionSeq(4), time: 4, data: { turn: 1, reason: { kind: 'completed' } } },
    ]
    // marks row usable (watermark 2): only the events after it fold on top of it; the
    // mismatched count row is discarded and its key refolds from init.
    const { snapshot, checkpoint } = restoreCheckpoint(ctx, {
      'test/marks': { ver: 1, seq: SessionSeq(2), val: { marks: ['old', '2'] } },
      'test/count': { ver: 99, seq: SessionSeq(2), val: 3 },
    }, restoreLog(full))
    expect(marksApply.mock.calls.map(([, event]) => event.seq)).toEqual([3, 4])
    expect(snapshot.asOfSeq).toBe(4)
    expect(snapshot.values['test/marks']).toEqual({ marks: ['new'] })
    expect('test/count' in snapshot.values).toBe(false)
    // Every folded key reports the served cut, host-only ones included.
    expect(snapshot.meta).toEqual({ 'test/marks': liveMeta(4), 'test/count': liveMeta(4) })
    // The refreshed rows sit at the served cut, ready for a durable write-back.
    expect(checkpoint['test/marks']).toEqual({ ver: 1, seq: 4, val: { marks: ['new'] } })
    expect(checkpoint['test/count']).toEqual({ ver: 1, seq: 4, val: 5 })
  })

  it('restore folds only past each row watermark and serves a current checkpoint without folding', async () => {
    const { ctx } = await harness()
    const marksApply = vi.fn((state: MarksState, event: SessionEvent): MarksState => (event.type === 'test/mark' ? event.data : state))
    await ctx.sessionProjections.register({ ...marksUnit(), apply: marksApply })
    const countApply = vi.fn((state: number, _event: SessionEvent) => state + 1)
    await ctx.sessionProjections.register({ ...countUnit(), apply: countApply })
    const rows = {
      'test/marks': { ver: 1, seq: SessionSeq(4), val: { marks: ['done'] } },
      'test/count': { ver: 1, seq: SessionSeq(2), val: 3 },
    }
    const events: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 0, data: { turn: 1 } },
      { type: 'test/mark', seq: SessionSeq(1), time: 1, data: { marks: ['logged'] } },
      { type: 'turn/end', seq: SessionSeq(2), time: 2, data: { turn: 1, reason: { kind: 'completed' } } },
      { type: 'turn/start', seq: SessionSeq(3), time: 3, data: { turn: 2 } },
      { type: 'turn/end', seq: SessionSeq(4), time: 4, data: { turn: 2, reason: { kind: 'completed' } } },
    ]
    const { snapshot, checkpoint } = restoreCheckpoint(ctx, rows, restoreLog(events))
    expect(snapshot.asOfSeq).toBe(4)
    // marks already covers the log (watermark 4): nothing re-applied, the logged mark stays unseen.
    expect(marksApply).not.toHaveBeenCalled()
    expect(snapshot.values['test/marks']).toEqual({ marks: ['done'] })
    // count folds exactly seqs 3 and 4 on top of its checkpoint, but remains host-only.
    expect(countApply.mock.calls.map(([, event]) => event.seq)).toEqual([3, 4])
    expect(checkpoint['test/count']).toEqual({ ver: 1, seq: 4, val: 5 })
    expect('test/count' in snapshot.values).toBe(false)

    // Every row current (checkpoint at the log end): nothing folds and the cut sits at the log end.
    const { snapshot: current, checkpoint: currentCheckpoint } = restoreCheckpoint(ctx, {
      'test/marks': { ver: 1, seq: SessionSeq(4), val: { marks: ['done'] } },
      'test/count': { ver: 1, seq: SessionSeq(4), val: 5 },
    }, restoreLog(events))
    expect(countApply).toHaveBeenCalledTimes(2)
    expect(current.asOfSeq).toBe(4)
    expect(current.values).toEqual({ 'test/marks': { marks: ['done'] } })
    expect(currentCheckpoint['test/count']).toEqual({ ver: 1, seq: 4, val: 5 })
  })

  it('refolds from init a version-matching row whose state no longer matches the registered schema', async () => {
    const { ctx } = await harness()
    const apply = vi.fn((state: MarksState, event: SessionEvent): MarksState => (event.type === 'test/mark' ? event.data : state))
    await ctx.sessionProjections.register({ ...marksUnit(), apply })
    const drifted = {
      'test/marks': { ver: 1, seq: SessionSeq(2), val: { marks: 'not-an-array' } },
    }
    const events: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 0, data: { turn: 1 } },
      { type: 'test/mark', seq: SessionSeq(1), time: 1, data: { marks: ['logged'] } },
      { type: 'turn/end', seq: SessionSeq(2), time: 2, data: { turn: 1, reason: { kind: 'completed' } } },
    ]
    // The drifted row is unusable, so the key refolds from init over the whole log.
    const { snapshot, checkpoint } = restoreCheckpoint(ctx, drifted, restoreLog(events))
    expect(apply.mock.calls.map(([, event]) => event.seq)).toEqual([0, 1, 2])
    expect(snapshot.values).toEqual({ 'test/marks': { marks: ['logged'] } })
    expect(checkpoint['test/marks']).toEqual({ ver: 1, seq: 2, val: { marks: ['logged'] } })
  })

  it('restore discards a row claiming events past the log end (shrunk log) and refolds from init', async () => {
    const { ctx } = await harness()
    await ctx.sessionProjections.register(countUnit())
    const rows = { 'test/count': { ver: 1, seq: SessionSeq(9), val: 10 } }
    // A log crash-repaired down to fewer events: the row overreaches the log end and is discarded.
    const events: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 0, data: { turn: 1 } },
      { type: 'turn/end', seq: SessionSeq(1), time: 1, data: { turn: 1, reason: { kind: 'completed' } } },
    ]
    const { snapshot, checkpoint } = restoreCheckpoint(ctx, rows, restoreLog(events))
    expect(snapshot.asOfSeq).toBe(1)
    expect(snapshot.values).toEqual({})
    expect(checkpoint['test/count']).toEqual({ ver: 1, seq: 1, val: 2 })
  })

  it('restore discards, key by key, a row its unit cannot fold through and refolds that key from init', async () => {
    const { ctx } = await harness()
    const poisoned = new Error('poisoned row')
    // Folding from the stored `poison` state throws; folding from `init` does not.
    const apply = vi.fn((state: MarksState, event: SessionEvent): MarksState => {
      if (state?.marks.includes('poison') === true) throw poisoned
      return event.type === 'test/mark' ? event.data : state
    })
    await ctx.sessionProjections.register({ ...marksUnit(), apply })
    const countApply = vi.fn((state: number, _event: SessionEvent) => state + 1)
    await ctx.sessionProjections.register({ ...countUnit(), apply: countApply })
    const events: SessionEvent[] = [
      { type: 'test/mark', seq: SessionSeq(0), time: 0, data: { marks: ['first'] } },
      { type: 'turn/start', seq: SessionSeq(1), time: 1, data: { turn: 1 } },
      { type: 'test/mark', seq: SessionSeq(2), time: 2, data: { marks: ['last'] } },
    ]
    const rows = {
      'test/marks': { ver: 1, seq: SessionSeq(0), val: { marks: ['poison'] } },
      'test/count': { ver: 1, seq: SessionSeq(1), val: 2 },
    }
    const full = restoreCheckpoint(ctx, rows, restoreLog(events))
    // marks: the row fold threw at seq 1, so the key refolded from init over seqs 0–2; count kept its row.
    expect(full.snapshot).toEqual({
      asOfSeq: 2,
      values: { 'test/marks': { marks: ['last'] } },
      meta: { 'test/marks': liveMeta(2), 'test/count': liveMeta(2) },
    })
    expect(full.checkpoint).toEqual({
      'test/marks': { ver: 1, seq: 2, val: { marks: ['last'] } },
      'test/count': { ver: 1, seq: 2, val: 3 },
    })
    expect(apply.mock.calls.map(([state, event]) => [state, event.seq])).toEqual([
      [{ marks: ['poison'] }, 1], [null, 0], [{ marks: ['first'] }, 1], [{ marks: ['first'] }, 2],
    ])
    expect(countApply.mock.calls.map(([, event]) => event.seq)).toEqual([2])
  })

  it('keeps a restored row whose folded state the viewSchema rejects, and throws where it is viewed', async () => {
    const { ctx } = await harness()
    // The state schema accepts any marks; the view rejects a `poison` mark, which only a stored row carries.
    const apply = vi.fn((state: MarksState, event: SessionEvent): MarksState =>
      event.type === 'test/mark' ? { marks: [...state?.marks ?? [], ...event.data.marks] } : state)
    await ctx.sessionProjections.register({
      ...marksUnit(),
      apply,
      wire: { viewSchema: marksViewSchema.refine(view => !view.marks.includes('poison')), view: state => state ?? { marks: [] } },
    })
    await ctx.sessionProjections.register(countUnit())
    const events: SessionEvent[] = [
      { type: 'test/mark', seq: SessionSeq(0), time: 0, data: { marks: ['first'] } },
      { type: 'test/mark', seq: SessionSeq(1), time: 1, data: { marks: ['last'] } },
    ]
    const rows = {
      'test/marks': { ver: 1, seq: SessionSeq(0), val: { marks: ['poison'] } },
      'test/count': { ver: 1, seq: SessionSeq(0), val: 1 },
    }
    // The State Map checks a row by `stateSchema` and `apply` only: the poisoned row folds through the log and
    // stays the key's state. The view is the definition's own responsibility, so the read that views it throws.
    const provider = ctx.get('sessionData')
    if (!(provider instanceof MemorySessionDataService)) throw new Error('harness mounts the Memory provider')
    const data = provider.replayDecodedLog(restoreLog(events), { checkpoint: rows })
    expect(apply.mock.calls.map(([state, event]) => [state?.marks, event.seq])).toEqual([[['poison'], 1]])
    expect(data.getState('test/marks')).toEqual({ value: { marks: ['poison', 'last'] }, meta: liveMeta(1) })
    expect(() => ctx.sessionProjections.getProjections(data)).toThrow()
    expect(() => ctx.sessionProjections.getProjections(data, ['test/marks'])).toThrow()
    // The other keys read normally, and the checkpoint keeps the row.
    expect(data.getState('test/count')).toEqual({ value: 2, meta: liveMeta(1) })
    expect(checkpointRowsOf(ctx, data)).toEqual({
      'test/marks': { ver: 1, seq: 1, val: { marks: ['poison', 'last'] } },
      'test/count': { ver: 1, seq: 1, val: 2 },
    })
  })

  it('restore stops a key whose fold from init throws and keeps its row at the stopped seq', async () => {
    const { ctx } = await harness()
    const failure = new Error('init fold failed')
    await ctx.sessionProjections.register({
      ...marksUnit(),
      apply: (state, event) => {
        if (event.type === 'turn/start') throw failure
        return event.type === 'test/mark' ? event.data : state
      },
    })
    await ctx.sessionProjections.register(countUnit())
    const events: SessionEvent[] = [
      { type: 'test/mark', seq: SessionSeq(0), time: 0, data: { marks: ['first'] } },
      { type: 'turn/start', seq: SessionSeq(1), time: 1, data: { turn: 1 } },
    ]
    const { snapshot, checkpoint } = restoreCheckpoint(ctx, {}, restoreLog(events))
    expect(snapshot).toEqual({
      asOfSeq: 1,
      values: { 'test/marks': { marks: ['first'] } },
      meta: { 'test/marks': { seq: 0, stateVersion: 1, registered: true, error: true }, 'test/count': liveMeta(1) },
      error: failure,
    })
    expect(checkpoint).toEqual({
      'test/marks': { ver: 1, seq: 0, val: { marks: ['first'] } },
      'test/count': { ver: 1, seq: 1, val: 2 },
    })
  })

  it('fails loud when a unit view violates its own schema (async unit output is unrepresentable)', async () => {
    const { ctx, session } = await harness()
    await ctx.sessionProjections.register({
      key: 'test/marks',
      stateSchema: z.object({ marks: z.array(z.string()) }).nullable(),
      init: () => null as MarksState,
      apply: state => state,
      wire: {
        viewSchema: z.object({ marks: z.array(z.string()) }),
        // A Promise (what an accidentally-async view would return) is not the
        // declared shape: the boundary parse rejects it before it leaves.
        view: () => Promise.resolve({ marks: [] }) as never,
      },
      stateVersion: 1,
    })
    expect(() => ctx.sessionProjections.getProjections(session)).toThrow()
  })

  it('keeps a cell built before a fresh Session is announced', async () => {
    const ctx = new Context()
    await ctx.use(SessionStore)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    const stable = await ctx.sessionProjections.register(stableViewUnit(state => state.value))
    const data = await ctx.sessionData.create(buildSessionHeader(brandString<SessionId>('projection-early-cell')))
    let session: SessionInterface
    try {
      session = prepareStoredSession(ctx, data, { mode: 'create' })
      await data.flush()
    } catch (error: unknown) {
      await data.close()
      throw error
    }
    const before = stable.stateOf(session)
    const detach = ctx.sessions.enter(session)
    onTestFinished(detach)
    ctx.sessions.announce(session)
    expect(stable.stateOf(session)).toBe(before)
  })

  it('restore rejects events that are not contiguous from seq 0', async () => {
    const { ctx } = await harness()
    await ctx.sessionProjections.register(countUnit())
    const gapped: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 0, data: { turn: 1 } },
      { type: 'turn/start', seq: SessionSeq(2), time: 2, data: { turn: 2 } },
    ]
    expect(() => restoreCheckpoint(ctx, {}, restoreLog(gapped))).toThrow('event at index 1 has seq 2 (expected 1)')
  })

  it('restore with an empty log serves the init-derived cut at seq -1', async () => {
    const { ctx } = await harness()
    const marks = await ctx.sessionProjections.register(marksUnit())
    expect(restoreCheckpoint(ctx, {}, restoreLog([]))).toEqual({
      snapshot: { asOfSeq: -1, values: { 'test/marks': { marks: [] } }, meta: { 'test/marks': liveMeta(-1) } },
      checkpoint: { 'test/marks': { ver: 1, seq: -1, val: null } },
    })
    const prepared = await createUnpublishedSession(ctx, { id: brandString<SessionId>('projection-hydrate-empty') })
    expect(ctx.sessionProjections.getProjections(prepared)).toEqual({ asOfSeq: -1, values: { 'test/marks': { marks: [] } }, meta: { 'test/marks': liveMeta(-1) } })
    expect(marks.stateOf(prepared)).toBeNull()
  })

  it('a repeated read of restored data serves the installed cells without re-applying', async () => {
    const { ctx } = await harness()
    const apply = vi.fn((state: MarksState, event: SessionEvent): MarksState => (event.type === 'test/mark' ? event.data : state))
    await ctx.sessionProjections.register({ ...marksUnit(), apply })
    await ctx.sessionProjections.register(countUnit())
    const events: SessionEvent[] = [
      { type: 'test/mark', seq: SessionSeq(0), time: 0, data: { marks: ['seed'] } },
      { type: 'turn/start', seq: SessionSeq(1), time: 1, data: { turn: 1 } },
    ]
    const provider = ctx.get('sessionData')
    if (!(provider instanceof MemorySessionDataService)) throw new Error('harness mounts the Memory provider')
    const data = provider.replayDecodedLog(restoreLog(events), {
      checkpoint: { 'test/marks': { ver: 1, seq: SessionSeq(1), val: { marks: ['seed'] } } },
    })
    const first = ctx.sessionProjections.getProjections(data)
    expect(apply).not.toHaveBeenCalled()
    const second = ctx.sessionProjections.getProjections(data)
    expect(apply).not.toHaveBeenCalled()
    expect(second).toEqual(first)
    expect(second).toEqual({
      asOfSeq: 1,
      values: { 'test/marks': { marks: ['seed'] } },
      meta: { 'test/marks': liveMeta(1), 'test/count': liveMeta(1) },
    })
  })

  it('drive skips a cell that an earlier session/event listener already advanced', async () => {
    const { ctx, session } = await harness()
    const apply = vi.fn((state: number, _event: SessionEvent) => state + 1)
    const count = await ctx.sessionProjections.register({ ...countUnit(), apply })
    await ctx.sessionProjections.register(marksUnit())
    const seen: number[] = []
    ctx.on('session/event', (target: Session) => {
      seen.push(count.stateOf(target))
    }, { prepend: true })
    const changed = vi.fn()
    ctx.sessionProjections.onChanged(changed)
    const first = mark(session, ['a'])
    const second = mark(session, ['b'])
    expect(seen).toEqual([1, 2])
    expect(apply.mock.calls.map(([, event]) => event)).toEqual([first, second])
    expect(count.stateOf(session)).toBe(2)
    expect(changed.mock.calls).toEqual([
      [session, 'test/marks', { marks: ['a'] }, first.seq],
      [session, 'test/marks', { marks: ['b'] }, second.seq],
    ])
  })

  it('publishes a batch append once, at its last event, with the batch\'s final values', async () => {
    const { ctx, session } = await harness()
    const apply = vi.fn(marksUnit().apply)
    await ctx.sessionProjections.register({ ...marksUnit(), apply })
    const changed = vi.fn()
    ctx.sessionProjections.onChanged(changed)
    const events: SessionSeq[] = []
    ctx.sessionProjections.onEventChanged((_session, _changes, seq) => { events.push(seq) })

    const [first, second] = session.append([
      ['test/mark', { marks: ['a'] }],
      ['test/mark', { marks: ['a', 'b'] }],
    ])
    // The value is the batch's final state and carries the last member's seq.
    expect(changed.mock.calls).toEqual([[session, 'test/marks', { marks: ['a', 'b'] }, second?.seq]])
    expect(events).toEqual([second?.seq])
    // Both members folded exactly once.
    expect(apply.mock.calls.map(([, event]) => event.seq)).toEqual([first?.seq, second?.seq])
    expect(ctx.sessionProjections.getProjections(session)).toMatchObject({ asOfSeq: second?.seq, values: { 'test/marks': { marks: ['a', 'b'] } } })
  })

  it('publishes a change that a read advanced past before the drive compared it', async () => {
    const { ctx, session } = await harness()
    const marks = await ctx.sessionProjections.register(marksUnit())
    const changed = vi.fn()
    ctx.sessionProjections.onChanged(changed)
    // A listener ahead of the registry reads the unit, advancing its cell through the event first.
    const seen: MarksState[] = []
    ctx.on('session/event', (target: Session) => { seen.push(marks.stateOf(target)) }, { prepend: true })

    const first = mark(session, ['a'])
    const second = mark(session, ['b'])
    expect(seen).toEqual([{ marks: ['a'] }, { marks: ['b'] }])
    // The read moved the state, not the drive's comparison point: every change still publishes.
    expect(changed.mock.calls).toEqual([
      [session, 'test/marks', { marks: ['a'] }, first.seq],
      [session, 'test/marks', { marks: ['b'] }, second.seq],
    ])
  })
})
