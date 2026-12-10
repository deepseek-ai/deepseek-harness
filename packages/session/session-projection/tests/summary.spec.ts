/**
 * Session-summary key set: `summaryKeys()` derives the keys a summary read may
 * carry from the live registrations (a registered wire key whose unit did not
 * declare `summary: false`), and the existing key-taking read faces serve
 * exactly that set. The complete faces stay complete: a checkpoint replay and
 * `getProjectionsFromCache` serve every wire key when read without a key subset.
 */

import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { buildSessionHeader, type SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { createLiveSession, MemorySessionDataService, restoreCheckpoint } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { CheckpointRows, DecodedSessionLog } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'
import { brandString } from '@deepseek-ai/dsh-brand'

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    'test/summary-kept': { text: string } | null
    'test/summary-excluded': SessionProjectionSummaryExcluded<number>
    'test/summary-excluded-nullable': SessionProjectionSummaryExcluded<string[]> | null
  }
}

const keptUnit = () => ({
  key: 'test/summary-kept',
  stateSchema: z.union([z.object({ text: z.string() }), z.null()]),
  init: () => null,
  apply: (state: { text: string } | null, event) => (event.type === 'turn/start'
    ? { text: `turn-${String(event.data.turn)}` }
    : state),
  wire: {
    viewSchema: z.union([z.object({ text: z.string() }), z.null()]),
    view: state => state,
  },
  stateVersion: 1,
}) satisfies ProjectionDefinition<'test/summary-kept', { text: string } | null>

const excludedUnit = () => ({
  key: 'test/summary-excluded',
  stateSchema: z.number().int().nonnegative(),
  init: () => 0,
  apply: (state: number) => state + 1,
  wire: { viewSchema: z.number().int().nonnegative(), view: state => state, summary: false },
  stateVersion: 1,
}) satisfies ProjectionDefinition<'test/summary-excluded', number>

const excludedNullableUnit = () => ({
  key: 'test/summary-excluded-nullable',
  stateSchema: z.array(z.string()).nullable(),
  init: () => null,
  apply: (state: string[] | null, event) => (event.type === 'turn/start'
    ? [`turn-${String(event.data.turn)}`]
    : state),
  wire: { viewSchema: z.array(z.string()).nullable(), view: state => state, summary: false },
  stateVersion: 1,
}) satisfies ProjectionDefinition<'test/summary-excluded-nullable', string[] | null>

async function mount(): Promise<{ ctx: Context; registry: SessionProjectionRegistry }> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  return { ctx, registry: ctx.sessionProjections }
}

/** A decoded stored log of `length` events: closed turns, numbered from 1. */
function storedLog(raw: string, length: number): DecodedSessionLog {
  const events: SessionEvent[] = []
  for (let seq = 0; seq < length; seq++) {
    const turn = Math.floor(seq / 2) + 1
    events.push(seq % 2 === 0
      ? { type: 'turn/start', seq: SessionSeq(seq), time: seq, data: { turn } }
      : { type: 'turn/end', seq: SessionSeq(seq), time: seq, data: { turn, reason: { kind: 'completed' } } })
  }
  return { header: buildSessionHeader(brandString<SessionId>(raw)), events, inheritedEventCount: SessionLogOffset(0), eventState: 'detached' }
}

/**
 * Serve the stored states of `session` from `sessionData` as a provider decodes them from the cache:
 * the zero-I/O read of `getProjectionsFromCache` then views exactly the selected rows.
 */
function serveStoredStates(ctx: Context, session: Session): void {
  vi.spyOn(ctx.sessionData, 'getStatesFromCache').mockImplementation((_header, keys) => session.readonlyView().getStates(keys))
}

describe('session projection summary keys', () => {
  it('derives the summary set from the registered units and their marks', async () => {
    const { ctx, registry } = await mount()
    try {
      await registry.register(keptUnit())
      await registry.register(excludedUnit())
      await registry.register(excludedNullableUnit())
      const keys = registry.summaryKeys()
      expect([...keys]).toEqual(['test/summary-kept'])
      expect(keys.has('test/summary-excluded')).toBe(false)
      // The set is stable while the key table is unchanged.
      expect(registry.summaryKeys()).toBe(keys)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('refuses a second registration of one key with a different summary membership', async () => {
    const { ctx, registry } = await mount()
    try {
      await registry.register(keptUnit())
      await expect(Promise.resolve(registry.register({
        ...keptUnit(),
        wire: { ...keptUnit().wire, summary: false },
      }))).rejects.toThrow(/test\/summary-kept.*already registered with summary=true/)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('rebuilds the summary set only when a registration or its disposal changes the key table', async () => {
    const { ctx, registry } = await mount()
    try {
      const empty = registry.summaryKeys()
      expect([...empty]).toEqual([])
      const fiber = await ctx.plugin(Object.assign(async (hostCtx: Context) => {
        await hostCtx.sessionProjections.register(keptUnit())
      }, { inject: ['sessionProjections'] }))
      const registered = registry.summaryKeys()
      expect(registered).not.toBe(empty)
      expect([...registered]).toEqual(['test/summary-kept'])
      expect(registry.summaryKeys()).toBe(registered)
      await fiber.dispose()
      const disposed = registry.summaryKeys()
      expect(disposed).not.toBe(registered)
      expect([...disposed]).toEqual([])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('serves a summary-shaped block through the key-taking checkpoint face', async () => {
    const { ctx, registry } = await mount()
    try {
      await registry.register(keptUnit())
      await registry.register(excludedUnit())
      await registry.register(excludedNullableUnit())
      // Every row sits at the log end, so the replay serves the stored values as they are.
      const checkpoint: CheckpointRows = {
        'test/summary-kept': { ver: 1, seq: SessionSeq(5), val: { text: 'kept' } },
        'test/summary-excluded': { ver: 1, seq: SessionSeq(5), val: 7 },
        'test/summary-excluded-nullable': { ver: 1, seq: SessionSeq(5), val: ['a'] },
      }
      const restored = restoreCheckpoint(ctx, checkpoint, storedLog('summary-checkpoint', 6))
      const summary = registry.summaryKeys()
      const summaryValues = Object.entries(restored.snapshot.values).filter(([key]) => (summary as ReadonlySet<string>).has(key))
      expect(Object.fromEntries(summaryValues)).toEqual({
        'test/summary-kept': { text: 'kept' },
      })
      // Without the key subset the complete face still serves the marked keys.
      expect(restored.snapshot.values).toEqual({
        'test/summary-kept': { text: 'kept' },
        'test/summary-excluded': 7,
        'test/summary-excluded-nullable': ['a'],
      })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('serves cached summary cells through the key-taking cached face', async () => {
    const { ctx, registry } = await mount()
    try {
      await registry.register(keptUnit())
      await registry.register(excludedUnit())
      const session = await createLiveSession(ctx, { id: brandString<SessionId>('summary-cached'), meta: { cwd: '/workspace' } })
      session.append('turn/start', { turn: 1 })
      serveStoredStates(ctx, session)

      // The derived set is passed as a set: no key-list copy inside either read.
      expect(registry.getProjections(session, registry.summaryKeys()).values).toEqual({
        'test/summary-kept': { text: 'turn-1' },
      })
      expect(registry.getProjectionsFromCache(session.header, registry.summaryKeys())?.values).toEqual({
        'test/summary-kept': { text: 'turn-1' },
      })
      expect(registry.getProjectionsFromCache(session.header)?.values).toEqual({
        'test/summary-kept': { text: 'turn-1' },
        'test/summary-excluded': 1,
      })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('reports an empty summary set while the complete face still serves only marked units', async () => {
    const { ctx, registry } = await mount()
    try {
      await registry.register(excludedUnit())
      await registry.register(excludedNullableUnit())
      const session = await createLiveSession(ctx, { id: brandString<SessionId>('summary-empty'), meta: { cwd: '/workspace' } })
      session.append('turn/start', { turn: 1 })
      serveStoredStates(ctx, session)

      expect([...registry.summaryKeys()]).toEqual([])
      expect(registry.getProjectionsFromCache(session.header, [])?.values).toEqual({})
      expect(registry.getProjectionsFromCache(session.header)?.values).toEqual({
        'test/summary-excluded': 1,
        'test/summary-excluded-nullable': ['turn-1'],
      })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('keeps the marked nullable entry nullable through the mark', async () => {
    const { ctx, registry } = await mount()
    try {
      await registry.register(excludedNullableUnit())
      const before = await createLiveSession(ctx, { id: brandString<SessionId>('summary-nullable'), meta: { cwd: '/workspace' } })
      expect(registry.getProjections(before).values['test/summary-excluded-nullable']).toBeNull()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('serves the init cell of an empty log and refolds a version-mismatched checkpoint row', async () => {
    const { ctx, registry } = await mount()
    try {
      await registry.register(keptUnit())
      const session = await createLiveSession(ctx, { id: brandString<SessionId>('summary-unmaterialized'), meta: { cwd: '/workspace' } })
      serveStoredStates(ctx, session)
      expect(registry.getProjectionsFromCache(session.header, registry.summaryKeys())?.values).toEqual({
        'test/summary-kept': null,
      })
      // A version-mismatched row is discarded: the key refolds from init over the log.
      const checkpoint: CheckpointRows = {
        'test/summary-kept': { ver: 2, seq: SessionSeq(1), val: { text: 'stale' } },
      }
      expect(restoreCheckpoint(ctx, checkpoint, storedLog('summary-stale', 2)).snapshot.values).toEqual({
        'test/summary-kept': { text: 'turn-1' },
      })
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
