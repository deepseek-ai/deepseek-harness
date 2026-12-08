/** Projection state over Session data: handles and snapshots read by key, shared-key registration lifetimes, and restored cells. */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { buildSessionHeader, checkSessionLog, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import type { SessionStateDefinition } from '@deepseek-ai/dsh-session-data'
import SessionStore, { Session } from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { createLiveSession, createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    testDataCount: number
    testReleased: number
    testShared: number
    testFunctionOwner: number
    testFunctionReuser: number
    testStoreFold: number
    testDetached: number
    testRestore: number
    testRestoreFailure: number
  }
}

type CountKey = 'testDataCount' | 'testReleased' | 'testShared' | 'testFunctionOwner' | 'testFunctionReuser' | 'testStoreFold'
  | 'testDetached' | 'testRestore' | 'testRestoreFailure'

/** Registered units start from this state, so a registry read differs from an in-memory evaluation from zero. */
const REGISTERED_START = 100

const id = (raw: string): SessionId => brandString<SessionId>(raw)

function turnStart(seq: number): SessionEvent {
  return { type: 'turn/start', seq: SessionSeq(seq), time: seq, data: { turn: seq + 1 } }
}

/** Counts `turn/start` events from the registered start state. */
function countTurns(): (state: number, event: SessionEvent) => number {
  return (state, event) => event.type === 'turn/start' ? state + 1 : state
}

function countDefinition<K extends CountKey>(key: K, apply: (state: number, event: SessionEvent) => number = countTurns()) {
  return {
    key,
    stateVersion: 1,
    stateSchema: z.number(),
    init: () => REGISTERED_START,
    apply,
    wire: { viewSchema: z.number(), view: (state: number) => state },
  }
}

async function registryContext(): Promise<Context> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  return ctx
}

/** Writable array data bound to the `sessionData` service of `ctx`, over `turns` turn starts. */
function detachedData(ctx: Context, raw: string, turns = 2): ArraySessionData {
  return new ArraySessionData(checkSessionLog(
    id(raw), buildSessionHeader(id(raw)), Array.from({ length: turns }, (_, seq) => turnStart(seq)), undefined, 'snapshot',
  ), ctx.sessionData)
}

describe('projection state over Session data', () => {
  it('reads a registered unit through its handle and through data snapshots keyed by the read-only view', async () => {
    const ctx = await registryContext()
    const definition = countDefinition('testDataCount')
    const handle = await ctx.sessionProjections.register(definition)
    const session = await createLiveSession(ctx, { id: id('data-keyed') })
    session.append('turn/start', { turn: 1 })
    const view = session.readonlyView()
    expect(handle.stateOf(session)).toBe(REGISTERED_START + 1)
    expect(ctx.sessionProjections.getProjections(view, ['testDataCount']).values).toEqual({ testDataCount: REGISTERED_START + 1 })
    const data = detachedData(ctx, 'data-and-view')
    expect(ctx.sessionProjections.getProjections(data.readonlyView(), ['testDataCount']).values).toEqual({ testDataCount: REGISTERED_START + 2 })
    data.append([turnStart(2)])
    expect(ctx.sessionProjections.getProjections(data.readonlyView(), ['testDataCount']).values).toEqual({ testDataCount: REGISTERED_START + 3 })
    // A state registered on `sessionData` alone is read by key; the projection registry does not serve it.
    const ownTurns: SessionStateDefinition<'turnCount', number> = {
      key: 'turnCount',
      init: () => 0,
      apply: (count, event) => event.type === 'turn/start' ? count + 1 : count,
    }
    await ctx.sessionData.register(ownTurns)
    expect(data.readonlyView().getState('turnCount')?.value).toBe(3)
    expect(ctx.sessionProjections.getProjections(data.readonlyView()).meta).not.toHaveProperty('turnCount')
  })

  it('serves data snapshots only while the key has a live registrant', async () => {
    const ctx = await registryContext()
    const data = detachedData(ctx, 'unregistered')
    const view = data.readonlyView()
    const definition = countDefinition('testReleased')
    expect(ctx.sessionProjections.getProjections(view, ['testReleased']).values).toEqual({})
    const handle = await ctx.sessionProjections.register(definition)
    expect(ctx.sessionProjections.getProjections(view).values).toEqual({ testReleased: REGISTERED_START + 2 })
    await handle.dispose()
    expect(ctx.sessionProjections.getProjections(view).values).toEqual({})
    await ctx.sessionProjections.register(definition)
    expect(ctx.sessionProjections.getProjections(view).values).toEqual({ testReleased: REGISTERED_START + 2 })
  })

  it('keeps a unit readable through data snapshots until the last registration of its key releases', async () => {
    const ctx = await registryContext()
    const data = detachedData(ctx, 'counted-registration')
    const definition = countDefinition('testShared')
    const registered = { testShared: REGISTERED_START + 2 }
    const handles = [
      await ctx.sessionProjections.register(definition),
      await ctx.sessionProjections.register(definition),
      await ctx.sessionProjections.register({ ...definition }),
    ]
    for (const handle of handles) {
      expect(ctx.sessionProjections.getProjections(data.readonlyView()).values).toEqual(registered)
      await handle.dispose()
    }
    expect(ctx.sessionProjections.getProjections(data.readonlyView()).values).toEqual({})
  })

  it('shares one unit per key regardless of definition object and folds it with the first registrant transition', async () => {
    const ctx = await registryContext()
    const data = detachedData(ctx, 'shared-unit')
    const view = data.readonlyView()
    const definition = countDefinition('testShared')
    const first = await ctx.sessionProjections.register(definition)
    const sameKey = countDefinition('testShared', () => REGISTERED_START + 20)
    const second = await ctx.sessionProjections.register(sameKey)
    expect(ctx.sessionProjections.getProjections(view).values).toEqual({ testShared: REGISTERED_START + 2 })
    await first.dispose()
    expect(ctx.sessionProjections.getProjections(view).values).toEqual({ testShared: REGISTERED_START + 2 })
    data.append([turnStart(2)])
    expect(ctx.sessionProjections.getProjections(view).values).toEqual({ testShared: REGISTERED_START + 3 })
    expect(second.stateOf(Session.fromData(data, { mode: 'restore' }))).toBe(REGISTERED_START + 3)
    await second.dispose()
    expect(ctx.sessionProjections.getProjections(view).values).toEqual({})
  })

  it('registers the same apply function under two keys as independent units', async () => {
    const ctx = await registryContext()
    const apply = countTurns()
    const owner = await ctx.sessionProjections.register(countDefinition('testFunctionOwner', apply))
    const reuser = await ctx.sessionProjections.register(countDefinition('testFunctionReuser', apply))
    const data = detachedData(ctx, 'apply-owner')
    const view = data.readonlyView()
    expect(ctx.sessionProjections.getProjections(view).values).toEqual({
      testFunctionOwner: REGISTERED_START + 2,
      testFunctionReuser: REGISTERED_START + 2,
    })
    data.append([turnStart(2)])
    expect(ctx.sessionProjections.getProjections(view).values).toEqual({
      testFunctionOwner: REGISTERED_START + 3,
      testFunctionReuser: REGISTERED_START + 3,
    })
    expect(reuser.stateOf(Session.fromData(detachedData(ctx, 'apply-reuser-restored'), { mode: 'restore' }))).toBe(REGISTERED_START + 2)
    await owner.dispose()
    expect(ctx.sessionProjections.getProjections(view).values).toEqual({ testFunctionReuser: REGISTERED_START + 3 })
    await reuser.dispose()
    expect(ctx.sessionProjections.getProjections(view).values).toEqual({})
  })

  it('reads the same registered generation through the handle and through the data of a Session in the store', async () => {
    const ctx = await registryContext()
    const definition = countDefinition('testStoreFold')
    const handle = await ctx.sessionProjections.register(definition)
    const session = await createLiveSession(ctx, { id: id('store-fold') })
    session.append('turn/start', { turn: 1 })
    expect(session.readonlyView().getState('testStoreFold')?.value).toBe(REGISTERED_START + 1)
    expect(handle.stateOf(session)).toBe(REGISTERED_START + 1)
  })

  it('lets every registry fold detached data on its own', async () => {
    const first = await registryContext()
    const second = await registryContext()
    const definition = countDefinition('testDetached')
    const firstHandle = await first.sessionProjections.register(definition)
    const secondHandle = await second.sessionProjections.register(definition)
    const detached = await createUnpublishedSession(first, { id: id('detached-shared'), seed: [turnStart(0), turnStart(1)] })
    expect(firstHandle.stateOf(detached)).toBe(REGISTERED_START + 2)
    expect(secondHandle.stateOf(detached)).toBe(REGISTERED_START + 2)
    const view = detached.readonlyView()
    expect(first.sessionProjections.getProjections(view).values).toEqual({ testDetached: REGISTERED_START + 2 })
    expect(second.sessionProjections.getProjections(view).values).toEqual({ testDetached: REGISTERED_START + 2 })
  })

  it('reads every registered unit from the restored row or from the log', async () => {
    const ctx = await registryContext()
    const definition = countDefinition('testRestore')
    await ctx.sessionProjections.register(definition)
    const data = detachedData(ctx, 'restored')
    expect(ctx.sessionProjections.getProjections(data.readonlyView())).toEqual({
      asOfSeq: 1,
      values: { testRestore: REGISTERED_START + 2 },
      meta: { testRestore: { seq: 1, stateVersion: 1, registered: true, error: false } },
    })
    const provider = ctx.get('sessionData')
    if (!(provider instanceof MemorySessionDataService)) throw new Error('the registry context mounts the Memory provider')
    const fromRow = provider.replayDecodedLog({
      header: buildSessionHeader(id('restored-row')), events: [turnStart(0), turnStart(1)], inheritedEventCount: SessionLogOffset(0), eventState: 'detached',
    }, { checkpoint: { testRestore: { ver: 1, seq: SessionSeq(0), val: 10 } } })
    expect(ctx.sessionProjections.getProjections(fromRow.readonlyView(), ['testRestore']).values).toEqual({ testRestore: 11 })
  })

  it('reports a unit stopped while folding from init through meta and keeps the stopped cell', async () => {
    const ctx = await registryContext()
    const failure = new Error('fold failed')
    const apply = vi.fn((_state: number, _event: SessionEvent): number => { throw failure })
    await ctx.sessionProjections.register(countDefinition('testRestoreFailure', apply))
    await ctx.sessionProjections.register(countDefinition('testRestore'))
    const data = detachedData(ctx, 'restore-failure')
    const snapshot = ctx.sessionProjections.getProjections(data.readonlyView())
    expect(snapshot).toEqual({
      asOfSeq: 1,
      values: { testRestoreFailure: REGISTERED_START, testRestore: REGISTERED_START + 2 },
      meta: {
        testRestoreFailure: { seq: -1, stateVersion: 1, registered: true, error: true },
        testRestore: { seq: 1, stateVersion: 1, registered: true, error: false },
      },
      error: failure,
    })
    // The stopped cell is kept at its prefix: later reads reuse it without folding again.
    expect(apply).toHaveBeenCalledOnce()
    expect(ctx.sessionProjections.getProjections(data.readonlyView(), ['testRestoreFailure'])).toMatchObject({
      values: { testRestoreFailure: REGISTERED_START }, error: failure,
    })
    expect(ctx.sessionProjections.getProjections(data.readonlyView())).toEqual(snapshot)
    expect(apply).toHaveBeenCalledOnce()
  })
})
