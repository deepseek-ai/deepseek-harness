/**
 * The state registry behind `ctx.sessionProjections`: retention sharing and
 * generations, keyed reads with meta, handles pinned to their generation, the
 * event drive, and failing transitions.
 */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { ProjectionStateRegistry } from '../src/state.ts'
import type { SessionStateRegistration, StateCell } from '../src/state.ts'

const id = (raw: string): SessionId => brandString<SessionId>(raw)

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

/** A Session of `ctx` holding `turns` appended turn starts and nothing else. */
async function sessionOf(ctx: Context, raw: string, turns: number): Promise<Session> {
  const session = await createUnpublishedSession(ctx, { id: id(raw) })
  for (let turn = 1; turn <= turns; turn += 1) session.append('turn/start', { turn })
  return session
}

/** Append one turn start and drive every live key through it, as the `session/event` listener does. */
function drive(registry: ProjectionStateRegistry, session: Session, turn: number) {
  const event = session.append('turn/start', { turn })
  return registry.advance(session.readonlyView(), event)
}

describe('retain and handleFor', () => {
  it('installs the key synchronously on the effect, builds a handle of the generation, and releases through the disposer', async () => {
    const ctx = await memoryContext()
    const registry = new ProjectionStateRegistry()
    const session = await sessionOf(ctx, 'retain-sync', 2)
    const { entry, dispose } = registry.retain(ctx, counting('test/count'))
    expect(entry).toBe(registry.entries.get('test/count'))
    expect(registry.getState(session.readonlyView(), 'test/count')).toEqual({
      value: 2, meta: { seq: 1, stateVersion: 1, registered: true, error: false },
    })
    const handle = registry.handleFor<number>(entry)
    expect(handle.stateOf(session)).toBe(2)
    expect(handle.stateOf(session.readonlyView())).toBe(2)
    expect(handle.readerFor(session)()).toBe(2)
    await dispose()
    expect(registry.getState(session.readonlyView(), 'test/count')?.meta.registered).toBe(false)
    // The effect disposer is single-shot: a second release changes nothing.
    await dispose()
    expect(entry.refs).toBe(0)
  })

  it('releases the registration with the owning fiber', async () => {
    const ctx = await memoryContext()
    const registry = new ProjectionStateRegistry()
    const session = await sessionOf(ctx, 'retain-fiber', 1)
    const owner = await ctx.plugin(Object.assign(function registrant() {}, { inject: ['sessionData'] }))
    const { entry } = registry.retain(owner.ctx, counting('test/owned'))
    const handle = registry.handleFor<number>(entry)
    expect(handle.stateOf(session)).toBe(1)
    await owner.dispose()
    expect(registry.getState(session.readonlyView(), 'test/owned')?.meta.registered).toBe(false)
    // The retained handle keeps reading its generation after the release.
    session.append('turn/start', { turn: 2 })
    expect(handle.stateOf(session)).toBe(2)
  })

  it('shares the first definition between registrants of one key and releases it with the last', async () => {
    const ctx = await memoryContext()
    const registry = new ProjectionStateRegistry()
    const session = await sessionOf(ctx, 'retain-shared', 1)
    const first = registry.retain(ctx, counting('test/shared', 100))
    // The second registrant's definition is not consulted: the live generation stays the first's.
    const second = registry.retain(ctx, counting('test/shared', 500))
    expect(second.entry).toBe(first.entry)
    expect(registry.getState(session.readonlyView(), 'test/shared')?.value).toBe(101)
    await first.dispose()
    expect(registry.getState(session.readonlyView(), 'test/shared')?.meta.registered).toBe(true)
    session.append('turn/start', { turn: 2 })
    expect(registry.handleFor<number>(second.entry).stateOf(session)).toBe(102)
    await second.dispose()
    expect(registry.getState(session.readonlyView(), 'test/shared')?.meta.registered).toBe(false)
  })

  it('refuses to share a key across a stateVersion change, synchronously, without touching the live generation', async () => {
    const ctx = await memoryContext()
    const registry = new ProjectionStateRegistry()
    const session = await sessionOf(ctx, 'retain-version', 1)
    registry.retain(ctx, counting('test/versioned'))
    expect(() => registry.retain(ctx, { ...counting('test/versioned'), stateVersion: 2 }))
      .toThrow(/"test\/versioned" is already registered at stateVersion 1; refusing to share it with stateVersion 2/)
    expect(registry.getState(session.readonlyView(), 'test/versioned')).toEqual({
      value: 1, meta: { seq: 0, stateVersion: 1, registered: true, error: false },
    })
    expect(registry.entries.get('test/versioned')?.refs).toBe(1)
  })

  it('starts a new generation from init when a released key registers again', async () => {
    const ctx = await memoryContext()
    const registry = new ProjectionStateRegistry()
    const session = await sessionOf(ctx, 'retain-generation', 2)
    const first = registry.retain(ctx, counting('test/generation'))
    const firstHandle = registry.handleFor<number>(first.entry)
    expect(firstHandle.stateOf(session)).toBe(2)
    await first.dispose()
    session.append('turn/start', { turn: 3 })
    // The released generation is served frozen at the seq it reached.
    expect(registry.getState(session.readonlyView(), 'test/generation')).toEqual({
      value: 2, meta: { seq: 1, stateVersion: 1, registered: false, error: false },
    })
    const second = registry.retain(ctx, counting('test/generation', 1000))
    expect(second.entry).not.toBe(first.entry)
    expect(registry.getState(session.readonlyView(), 'test/generation')).toEqual({
      value: 1003, meta: { seq: 2, stateVersion: 1, registered: true, error: false },
    })
    // The retained first handle still reads its own generation, advanced on demand.
    expect(firstHandle.stateOf(session)).toBe(3)
    expect(registry.handleFor<number>(second.entry).stateOf(session)).toBe(1003)
  })
})

describe('getState and getStates', () => {
  it('advance a live key to the log end and report the seq, version, and registration in meta', async () => {
    const ctx = await memoryContext()
    const registry = new ProjectionStateRegistry()
    const session = await sessionOf(ctx, 'read-meta', 3)
    registry.retain(ctx, counting('test/meta'))
    registry.retain(ctx, { key: 'test/unpersisted', init: () => 'x', apply: state => state })
    const view = session.readonlyView()
    expect(registry.getStates(view)).toEqual({
      asOfSeq: 2,
      states: { 'test/meta': 3, 'test/unpersisted': 'x' },
      meta: {
        'test/meta': { seq: 2, stateVersion: 1, registered: true, error: false },
        'test/unpersisted': { seq: 2, stateVersion: undefined, registered: true, error: false },
      },
    })
    expect(registry.getStates(view, ['test/meta']).states).toEqual({ 'test/meta': 3 })
    expect(registry.getStates(view, new Set(['test/unpersisted'])).states).toEqual({ 'test/unpersisted': 'x' })
    expect(registry.getState(view, 'test/unknown')).toBeUndefined()
    session.append('turn/start', { turn: 4 })
    expect(registry.getStates(view).asOfSeq).toBe(3)
    expect(registry.getState(view, 'test/meta')?.value).toBe(4)
  })

  it('report -1 for an empty log and build the cell lazily for data created after the registration', async () => {
    const ctx = await memoryContext()
    const registry = new ProjectionStateRegistry()
    registry.retain(ctx, counting('test/lazy', 10))
    const session = await sessionOf(ctx, 'read-lazy', 0)
    expect(registry.getStates(session.readonlyView())).toEqual({
      asOfSeq: -1,
      states: { 'test/lazy': 10 },
      meta: { 'test/lazy': { seq: -1, stateVersion: 1, registered: true, error: false } },
    })
    session.append('turn/start', { turn: 1 })
    expect(registry.getState(session.readonlyView(), 'test/lazy')?.value).toBe(11)
  })

  it('serve a released key only where a cell exists, frozen at the seq it reached', async () => {
    const ctx = await memoryContext()
    const registry = new ProjectionStateRegistry()
    const read = await sessionOf(ctx, 'released-read', 2)
    const untouched = await sessionOf(ctx, 'released-untouched', 2)
    const released = registry.retain(ctx, counting('test/released'))
    expect(registry.handleFor<number>(released.entry).stateOf(read)).toBe(2)
    await released.dispose()
    read.append('turn/start', { turn: 3 })
    expect(registry.getState(read.readonlyView(), 'test/released')).toEqual({
      value: 2, meta: { seq: 1, stateVersion: 1, registered: false, error: false },
    })
    // A Session the released generation never folded has no cell to serve.
    expect(registry.getState(untouched.readonlyView(), 'test/released')).toBeUndefined()
    expect(registry.getStates(untouched.readonlyView()).states).toEqual({})
    // Materializing builds live cells only.
    registry.materializeCells(untouched.readonlyView())
    expect(registry.getStates(untouched.readonlyView()).states).toEqual({})
    registry.retain(ctx, counting('test/materialized', 50))
    registry.materializeCells(untouched.readonlyView())
    expect(registry.getStates(untouched.readonlyView()).states).toEqual({ 'test/materialized': 52 })
  })
})

describe('advance', () => {
  it('folds every live key through the event once, skipping a cell a read already advanced', async () => {
    const ctx = await memoryContext()
    const registry = new ProjectionStateRegistry()
    const session = await sessionOf(ctx, 'advance-once', 1)
    const apply = vi.fn((state: number, _event: SessionEvent) => state + 1)
    const handle = registry.handleFor<number>(registry.retain(ctx, { ...counting('test/driven'), apply }).entry)
    const released = registry.retain(ctx, counting('test/released-driven'))
    await released.dispose()
    // The first drive builds the cell over the prefix, then applies the event.
    expect(drive(registry, session, 2)).toEqual([])
    expect(apply.mock.calls.map(([, event]) => event.seq)).toEqual([0, 1])
    expect(handle.stateOf(session)).toBe(2)
    // A read ahead of the drive folds the event first; the drive applies nothing more.
    const event = session.append('turn/start', { turn: 3 })
    expect(handle.stateOf(session)).toBe(3)
    expect(registry.advance(session.readonlyView(), event)).toEqual([])
    expect(apply).toHaveBeenCalledTimes(3)
    // The released generation never meets the drive.
    expect(registry.getState(session.readonlyView(), 'test/released-driven')).toBeUndefined()
  })

  it('records a failed transition on its key, keeps the accepted prefix, and advances the other keys', async () => {
    const ctx = await memoryContext()
    const registry = new ProjectionStateRegistry()
    const session = await sessionOf(ctx, 'apply-failure', 1)
    const failure = new Error('transition failed')
    const apply = vi.fn((state: number, event: SessionEvent) => {
      if (event.seq === 1) throw failure
      return state + 1
    })
    const beforeApply = vi.fn((state: number, _event: SessionEvent) => state + 1)
    const afterApply = vi.fn((state: number, _event: SessionEvent) => state + 1)
    const before = registry.handleFor<number>(registry.retain(ctx, { ...counting('test/before'), apply: beforeApply }).entry)
    const broken = registry.handleFor<number>(registry.retain(ctx, { key: 'test/broken', init: () => 0, apply }).entry)
    const after = registry.handleFor<number>(registry.retain(ctx, { ...counting('test/after'), apply: afterApply }).entry)
    // The drive reports the key whose transition threw, with the seq it stopped at; every other
    // key reaches the event.
    expect(drive(registry, session, 2)).toEqual([{ key: 'test/broken', seq: 0, error: failure }])
    expect(beforeApply.mock.calls.map(([, event]) => event.seq)).toEqual([0, 1])
    expect(afterApply.mock.calls.map(([, event]) => event.seq)).toEqual([0, 1])
    // The failed key keeps the prefix it accepted (event 0), reports the thrown value, and folds no
    // later event: a further drive neither retries nor reports it again.
    expect(apply.mock.calls.map(([, event]) => event.seq)).toEqual([0, 1])
    const view = session.readonlyView()
    expect(registry.getState(view, 'test/broken')).toEqual({
      value: 1, meta: { seq: 0, stateVersion: undefined, registered: true, error: true }, error: failure,
    })
    expect(drive(registry, session, 3)).toEqual([])
    expect(apply).toHaveBeenCalledTimes(2)
    expect(registry.getState(view, 'test/broken')?.meta.seq).toBe(0)
    // A keyed read serves the prefix beside the failure; the snapshot carries the first failure at
    // its top level; a handle read throws it, as the fold did.
    const snapshot = registry.getStates(view, ['test/before', 'test/broken', 'test/after'])
    expect(snapshot.states).toEqual({ 'test/before': 3, 'test/broken': 1, 'test/after': 3 })
    expect(snapshot.meta['test/broken']?.error).toBe(true)
    expect(snapshot.error).toBe(failure)
    expect(registry.getStates(view, ['test/before'])).not.toHaveProperty('error')
    expect(() => broken.stateOf(session)).toThrow(failure)
    expect(() => broken.readerFor(session)()).toThrow(failure)
    expect(after.stateOf(session)).toBe(3)
    expect(before.stateOf(session)).toBe(3)
  })

  it('stops a key built mid-stream at the accepted prefix of the log, leaving the driven event unapplied', async () => {
    const ctx = await memoryContext()
    const registry = new ProjectionStateRegistry()
    const session = await sessionOf(ctx, 'late-build-failure', 2)
    const failure = new Error('late fold failed')
    const late = vi.fn((state: number, event: SessionEvent) => {
      if (event.seq === 1) throw failure
      return state + 1
    })
    registry.retain(ctx, { ...counting('test/cut'), apply: late })
    // The prefix fold stops at seq 1; the stop is reported at the seq the key accepted, not the driven seq.
    expect(drive(registry, session, 3)).toEqual([{ key: 'test/cut', seq: 0, error: failure }])
    expect(late.mock.calls.map(([, event]) => event.seq)).toEqual([0, 1])
    expect(registry.getState(session.readonlyView(), 'test/cut')).toEqual({
      value: 1, meta: { seq: 0, stateVersion: 1, registered: true, error: true }, error: failure,
    })
  })

  it('stops a key during a read that advances its cell ahead of the drive, which then reports nothing', async () => {
    const ctx = await memoryContext()
    const registry = new ProjectionStateRegistry()
    const session = await sessionOf(ctx, 'read-path-failure', 0)
    const failure = new Error('read-path fold failed')
    const apply = vi.fn((state: number, event: SessionEvent) => {
      if (event.seq === 1) throw failure
      return state + 1
    })
    const count = registry.handleFor<number>(registry.retain(ctx, { ...counting('test/read-stop'), apply }).entry)
    expect(count.stateOf(session)).toBe(0)
    session.append('turn/start', { turn: 1 })
    expect(count.stateOf(session)).toBe(1)
    const boom = session.append('turn/start', { turn: 2 })
    expect(() => count.stateOf(session)).toThrow(failure)
    // The drive meets a cell already stopped: it retries nothing and reports nothing.
    expect(registry.advance(session.readonlyView(), boom)).toEqual([])
    expect(apply.mock.calls.map(([, event]) => event.seq)).toEqual([0, 1])
    expect(registry.getState(session.readonlyView(), 'test/read-stop')?.meta).toEqual({
      seq: 0, stateVersion: 1, registered: true, error: true,
    })
  })

  it('advances a seeded cell through a prefix on request and stops it where the transition throws', async () => {
    const ctx = await memoryContext()
    const registry = new ProjectionStateRegistry()
    const session = await sessionOf(ctx, 'advance-cell', 4)
    const failure = new Error('seeded fold failed')
    const apply = vi.fn((state: number, event: SessionEvent) => {
      if (event.seq === 3) throw failure
      return state + 1
    })
    const { entry } = registry.retain(ctx, { ...counting('test/seeded'), apply })
    const view = session.readonlyView()
    const cell: StateCell = { state: 100, observedSeq: SessionSeq(0) }
    entry.cells.set(view, cell)
    registry.advanceCell(entry.def, cell, view, SessionSeq(2))
    expect(cell).toEqual({ state: 102, observedSeq: 2 })
    expect(apply.mock.calls.map(([, event]) => event.seq)).toEqual([1, 2])
    // The log end lies past the failing event: the cell stops at the prefix it accepted.
    expect(registry.getState(view, 'test/seeded')).toEqual({
      value: 102, meta: { seq: 2, stateVersion: 1, registered: true, error: true }, error: failure,
    })
    // A stopped cell stays where it is.
    registry.advanceCell(entry.def, cell, view, SessionSeq(3))
    expect(apply).toHaveBeenCalledTimes(3)
  })
})
