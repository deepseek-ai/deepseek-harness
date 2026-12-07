/**
 * Checkpoint rows in the State Map of `ctx.sessionData`: rows a provider hands
 * to `restoreFromCheckpoint` seed the cells of opened data through the
 * registered definitions, and the base service decodes no rows without a log.
 */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { buildSessionHeader, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionData, SessionStateRegistration, SessionStoredStateRows } from '@deepseek-ai/dsh-session-data'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'

const id = (raw: string): SessionId => brandString<SessionId>(raw)

function turnStart(seq: number): SessionEvent {
  return { type: 'turn/start', seq: SessionSeq(seq), time: seq, data: { turn: seq + 1 } }
}

/** Counts every event from `start`, persisted at `stateVersion` 1. */
function counting(key: string, start = 0): SessionStateRegistration<string, number> {
  return { key, init: () => start, apply: state => state + 1, stateVersion: 1, stateSchema: z.number().int() }
}

async function memoryContext(): Promise<Context> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(MemorySessionDataService)
  return ctx
}

/** The Memory provider of `ctx`, for decoded-log replays. */
function provider(ctx: Context): MemorySessionDataService {
  const service = ctx.get('sessionData')
  if (!(service instanceof MemorySessionDataService)) throw new Error('Memory provider is not mounted')
  return service
}

/** Replay `turns` turn starts under `raw`, seeding the cells from `checkpoint` as a read open does. */
function replay(ctx: Context, raw: string, turns: number, checkpoint: SessionStoredStateRows): SessionData {
  return provider(ctx).replayDecodedLog({
    header: buildSessionHeader(id(raw)),
    events: Array.from({ length: turns }, (_, seq) => turnStart(seq)),
    inheritedEventCount: SessionLogOffset(0),
    eventState: 'detached',
  }, { checkpoint })
}

const rows = (seq: number, val: unknown, ver = 1): SessionStoredStateRows => ({ 'test/restored': { ver, seq: SessionSeq(seq), val } })

describe('checkpoint rows', () => {
  it('seed the cell from a row of the live generation and fold only the events past it', async () => {
    const ctx = await memoryContext()
    const apply = vi.fn((state: number, _event: SessionEvent) => state + 1)
    await ctx.sessionData.register({ ...counting('test/restored'), apply })
    const data = replay(ctx, 'rows-seeded', 5, rows(2, 100))
    // The row folded to the log end during the restore; the read serves the cell without folding again.
    expect(apply.mock.calls.map(([, event]) => event.seq)).toEqual([3, 4])
    expect(data.getState('test/restored')).toEqual({ value: 102, meta: { seq: 4, stateVersion: 1, registered: true, error: false } })
    expect(apply).toHaveBeenCalledTimes(2)
    // A row at the log end seeds the cell as it is.
    expect(replay(ctx, 'rows-current', 3, rows(2, 100)).getState('test/restored')?.value).toBe(100)
    expect(apply).toHaveBeenCalledTimes(2)
  })

  it('skip a row whose version differs, whose state fails the schema, whose key is not live, or whose key has no schema', async () => {
    const ctx = await memoryContext()
    await ctx.sessionData.register(counting('test/restored'))
    const released = await ctx.sessionData.register(counting('test/released'))
    await released.dispose()
    const unpersisted = vi.fn((state: number, _event: SessionEvent) => state + 1)
    await ctx.sessionData.register({ key: 'test/unpersisted', init: () => 0, apply: unpersisted })
    const data = replay(ctx, 'rows-skipped', 3, {
      ...rows(2, 100, 2),
      'test/released': { ver: 1, seq: SessionSeq(2), val: 100 },
      'test/unknown': { ver: 1, seq: SessionSeq(2), val: 100 },
      'test/unpersisted': { ver: 1, seq: SessionSeq(2), val: 100 },
    })
    // Every skipped key folds from init on its first read; the released key has no live generation at all.
    expect(unpersisted).not.toHaveBeenCalled()
    expect(data.getState('test/restored')?.value).toBe(3)
    expect(data.getState('test/released')).toBeUndefined()
    expect(data.getState('test/unpersisted')?.value).toBe(3)
    expect(unpersisted).toHaveBeenCalledTimes(3)
    const drifted = replay(ctx, 'rows-drifted', 3, rows(2, 'not a number'))
    expect(drifted.getState('test/restored')?.value).toBe(3)
  })

  it('skip a row past the log end', async () => {
    const ctx = await memoryContext()
    const apply = vi.fn((state: number, _event: SessionEvent) => state + 1)
    await ctx.sessionData.register({ ...counting('test/restored'), apply })
    const overreaching = replay(ctx, 'rows-overreach', 2, rows(5, 100))
    expect(apply).not.toHaveBeenCalled()
    expect(overreaching.getState('test/restored')).toEqual({ value: 2, meta: { seq: 1, stateVersion: 1, registered: true, error: false } })
    expect(apply.mock.calls.map(([, event]) => event.seq)).toEqual([0, 1])
  })

  it('drop a row its key cannot fold through the log, key by key, and refold that key from init on its first read', async () => {
    const ctx = await memoryContext()
    const poisoned = new Error('poisoned row')
    // Folding from the stored `-1` state throws; folding from `init` does not.
    const apply = vi.fn((state: number, _event: SessionEvent) => {
      if (state < 0) throw poisoned
      return state + 1
    })
    await ctx.sessionData.register({ ...counting('test/restored'), apply })
    const other = vi.fn((state: number, _event: SessionEvent) => state + 1)
    await ctx.sessionData.register({ ...counting('test/other'), apply: other })
    const data = replay(ctx, 'rows-poisoned', 3, {
      ...rows(1, -1),
      'test/other': { ver: 1, seq: SessionSeq(1), val: 50 },
    })
    // The restore met the failure at seq 2 and dropped the row; the other key kept its seeded cell.
    expect(apply.mock.calls.map(([state, event]) => [state, event.seq])).toEqual([[-1, 2]])
    expect(other.mock.calls.map(([, event]) => event.seq)).toEqual([2])
    expect(data.getStates(['test/restored', 'test/other'])).toEqual({
      asOfSeq: 2,
      states: { 'test/restored': 3, 'test/other': 51 },
      meta: {
        'test/restored': { seq: 2, stateVersion: 1, registered: true, error: false },
        'test/other': { seq: 2, stateVersion: 1, registered: true, error: false },
      },
    })
    expect(apply.mock.calls.map(([state, event]) => [state, event.seq])).toEqual([[-1, 2], [0, 0], [1, 1], [2, 2]])
  })

  it('leave a key whose fold from init throws to report the failure on its read, with or without a row', async () => {
    const ctx = await memoryContext()
    const failure = new Error('cannot fold')
    await ctx.sessionData.register({ ...counting('test/restored'), apply: () => { throw failure } })
    for (const [raw, checkpoint] of [['rows-broken', rows(0, 9)], ['rows-broken-bare', {}]] as const) {
      const data = replay(ctx, raw, 2, checkpoint)
      expect(data.getState('test/restored')).toEqual({
        value: 0, meta: { seq: -1, stateVersion: 1, registered: true, error: true }, error: failure,
      })
    }
  })

  it('decode nothing without a log on the base service', async () => {
    const ctx = await memoryContext()
    await ctx.sessionData.register(counting('test/restored'))
    expect(ctx.sessionData.getStatesFromCache(buildSessionHeader(id('cached-none')))).toBeUndefined()
    expect(ctx.sessionData.getStatesFromCache(buildSessionHeader(id('cached-none')), ['test/restored'], { acceptLowerFormatVersion: true }))
      .toBeUndefined()
  })
})
