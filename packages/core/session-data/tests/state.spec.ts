/**
 * The State Map of `ctx.sessionData`: registration sharing and generations,
 * keyed reads with meta, handles pinned to their generation, the event drive,
 * and failing transitions.
 */
import { Context, FiberState } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createLiveSession, createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionStateRegistration } from '@deepseek-ai/dsh-session-data'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'

const id = (raw: string): SessionId => brandString<SessionId>(raw)

/** Counts every event from `start`, persisted at `stateVersion` 1. */
function counting(key: string, start = 0): SessionStateRegistration<string, number> {
  return { key, init: () => start, apply: state => state + 1, stateVersion: 1, stateSchema: z.number().int() }
}

async function memoryContext(): Promise<Context> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.use(MemorySessionDataService)
  return ctx
}

/** A Session of `ctx` holding `turns` appended turn starts and nothing else; unpublished, so nothing drives it. */
async function sessionOf(ctx: Context, raw: string, turns: number): Promise<Session> {
  const session = await createUnpublishedSession(ctx, { id: id(raw) })
  for (let turn = 1; turn <= turns; turn += 1) session.append('turn/start', { turn })
  return session
}

/** A live Session of `ctx` whose appends publish `session/event`, which the service's prepended listener drives. */
async function liveSessionOf(ctx: Context, raw: string, turns: number): Promise<Session> {
  await ctx.use(SessionStore)
  const session = await createLiveSession(ctx, { id: id(raw) })
  for (let turn = 1; turn <= turns; turn += 1) session.append('turn/start', { turn })
  return session
}

describe('sessionData.register', () => {
  it('returns the effect disposer as a thenable of the handle and installs the key synchronously', async () => {
    const ctx = await memoryContext()
    const session = await sessionOf(ctx, 'register-sync', 2)
    const registration = ctx.sessionData.register(counting('test/count'))
    expect(registration).toBeTypeOf('function')
    expect(Object.prototype.toString.call(registration)).toBe('[object Promise]')
    // The key is live before the handoff settles.
    expect(session.readonlyView().getState('test/count')).toEqual({
      value: 2, meta: { seq: 1, stateVersion: 1, registered: true, error: false },
    })
    const handle = await registration
    expect(handle.stateOf(session)).toBe(2)
    expect(handle.stateOf(session.readonlyView())).toBe(2)
    expect(handle.readerFor(session)()).toBe(2)
    await registration()
    expect(session.readonlyView().getState('test/count')?.meta.registered).toBe(false)
  })

  it('releases the registration with the owning fiber', async () => {
    const ctx = await memoryContext()
    const session = await sessionOf(ctx, 'register-fiber', 1)
    const owner = ctx.use(Object.assign(function registrant() {}, { inject: ['sessionData'] }))
    await owner
    const handle = await owner.ctx.sessionData.register(counting('test/owned'))
    expect(handle.stateOf(session)).toBe(1)
    await owner.dispose()
    expect(session.readonlyView().getState('test/owned')?.meta.registered).toBe(false)
    // The retained handle keeps reading its generation after the release.
    session.append('turn/start', { turn: 2 })
    expect(handle.stateOf(session)).toBe(2)
  })

  it('shares the first definition between registrants of one key and releases it with the last', async () => {
    const ctx = await memoryContext()
    const session = await sessionOf(ctx, 'register-shared', 1)
    const first = await ctx.sessionData.register(counting('test/shared', 100))
    // The second registrant's definition is not consulted: the live generation stays the first's.
    const second = await ctx.sessionData.register(counting('test/shared', 500))
    expect(session.readonlyView().getState('test/shared')?.value).toBe(101)
    await first.dispose()
    expect(session.readonlyView().getState('test/shared')?.meta.registered).toBe(true)
    session.append('turn/start', { turn: 2 })
    expect(second.stateOf(session)).toBe(102)
    await second.dispose()
    await second.dispose()
    expect(session.readonlyView().getState('test/shared')?.meta.registered).toBe(false)
  })

  it('refuses to share a key across a stateVersion change, synchronously, without touching the live generation', async () => {
    const ctx = await memoryContext()
    const session = await sessionOf(ctx, 'register-version', 1)
    await ctx.sessionData.register(counting('test/versioned'))
    expect(() => ctx.sessionData.register({ ...counting('test/versioned'), stateVersion: 2 }))
      .toThrow(/"test\/versioned" is already registered at stateVersion 1; refusing to share it with stateVersion 2/)
    expect(session.readonlyView().getState('test/versioned')).toEqual({
      value: 1, meta: { seq: 0, stateVersion: 1, registered: true, error: false },
    })
  })

  it('refuses a persisted form whose version is not a non-negative integer or that is not paired with a schema', async () => {
    const ctx = await memoryContext()
    const session = await sessionOf(ctx, 'register-invalid', 1)
    expect(() => ctx.sessionData.register({ ...counting('test/negative'), stateVersion: -1 }))
      .toThrow('session state "test/negative" stateVersion must be a non-negative integer, got -1')
    expect(() => ctx.sessionData.register({ ...counting('test/fraction'), stateVersion: 1.5 }))
      .toThrow('session state "test/fraction" stateVersion must be a non-negative integer, got 1.5')
    expect(() => ctx.sessionData.register({ key: 'test/unschemaed', init: () => 0, apply: state => state, stateVersion: 1 }))
      .toThrow('session state "test/unschemaed" stateVersion 1 requires a stateSchema')
    expect(() => ctx.sessionData.register({ key: 'test/unversioned', init: () => 0, apply: state => state, stateSchema: z.number() }))
      .toThrow('session state "test/unversioned" stateSchema requires a stateVersion')
    // A refused registration installs nothing.
    expect(session.readonlyView().getStates().states).toEqual({})
  })

  it('starts a new generation from init when a released key registers again', async () => {
    const ctx = await memoryContext()
    const session = await sessionOf(ctx, 'register-generation', 2)
    const first = await ctx.sessionData.register(counting('test/generation'))
    expect(first.stateOf(session)).toBe(2)
    await first.dispose()
    session.append('turn/start', { turn: 3 })
    // The released generation is served frozen at the seq it reached.
    expect(session.readonlyView().getState('test/generation')).toEqual({
      value: 2, meta: { seq: 1, stateVersion: 1, registered: false, error: false },
    })
    const second = await ctx.sessionData.register(counting('test/generation', 1000))
    expect(session.readonlyView().getState('test/generation')).toEqual({
      value: 1003, meta: { seq: 2, stateVersion: 1, registered: true, error: false },
    })
    // The retained first handle still reads its own generation, advanced on demand.
    expect(first.stateOf(session)).toBe(3)
    expect(second.stateOf(session)).toBe(1003)
  })

  it('rejects the handoff when the registrant unloads before it completes, and drops an unobserved rejection whose owner is gone', async () => {
    const ctx = await memoryContext()
    const error = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
    onTestFinished(() => { error.mockRestore() })
    const owner = ctx.use(Object.assign(function registrant() {}, { inject: ['sessionData'] }))
    await owner
    // Register and unload within one tick, before the handoff's microtask runs.
    const registration = owner.ctx.sessionData.register(counting('test/unloaded'))
    const rejected = expect(Promise.resolve(registration)).rejects.toThrow('fiber is not live')
    await owner.dispose()
    await rejected
    // The rejection was observed, so the owner's log stays clean.
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(error).not.toHaveBeenCalled()
    // A registration nobody awaits keeps its effect on the active owner without any report.
    const active = ctx.use(Object.assign(function quietRegistrant(inner: Context) {
      void inner.sessionData.register(counting('test/unobserved'))
    }, { inject: ['sessionData'] }))
    await active
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(active.state).toBe(FiberState.ACTIVE)
    expect(error).not.toHaveBeenCalled()
    // An unobserved rejection whose owner is gone is dropped.
    const leaving = ctx.use(Object.assign(function leavingRegistrant() {}, { inject: ['sessionData'] }))
    await leaving
    void leaving.ctx.sessionData.register(counting('test/unobserved-gone'))
    await leaving.dispose()
    await new Promise<void>(resolve => setImmediate(resolve))
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(error).not.toHaveBeenCalled()
  })

  it('exposes catch and finally beside then, each marking the result observed', async () => {
    const ctx = await memoryContext()
    const session = await sessionOf(ctx, 'result-members', 1)
    const registration = ctx.sessionData.register(counting('test/members'))
    const settled = vi.fn()
    const handle = await registration.finally(settled)
    expect(settled).toHaveBeenCalledOnce()
    expect(handle.stateOf(session)).toBe(1)
    const caught = vi.fn()
    await expect(registration.catch(caught)).resolves.toBe(handle)
    expect(caught).not.toHaveBeenCalled()
    await registration()
  })

  it('reports an unobserved rejection in the owner log when the owner stays active', async () => {
    const ctx = await memoryContext()
    const error = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
    onTestFinished(() => { error.mockRestore() })
    const owner = ctx.use(Object.assign(function activeRegistrant() {}, { inject: ['sessionData'] }))
    await owner
    // The owner's fiber stays active; only the handoff's own activity check (the one after the
    // effect installed the registration) reports a disposal, so the rejection has no observer.
    const fiber = owner.ctx.fiber
    const original = fiber.assertLive.bind(fiber)
    let checks = 0
    const assertLive = vi.spyOn(fiber, 'assertLive').mockImplementation(() => {
      checks += 1
      if (checks === 2) throw new Error('fiber inactive during handoff')
      original()
    })
    onTestFinished(() => { assertLive.mockRestore() })
    void owner.ctx.sessionData.register(counting('test/unobserved-active'))
    // The report is scheduled once the handoff rejects, one macrotask after this one.
    await new Promise<void>(resolve => setImmediate(resolve))
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(error).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'fiber inactive during handoff' }))
  })
})

describe('getState and getStates', () => {
  it('advance a live key to the log end and report the seq, version, and registration in meta', async () => {
    const ctx = await memoryContext()
    const session = await sessionOf(ctx, 'read-meta', 3)
    await ctx.sessionData.register(counting('test/meta'))
    await ctx.sessionData.register({ key: 'test/unpersisted', init: () => 'x', apply: state => state })
    const view = session.readonlyView()
    expect(view.getStates()).toEqual({
      asOfSeq: 2,
      states: { 'test/meta': 3, 'test/unpersisted': 'x' },
      meta: {
        'test/meta': { seq: 2, stateVersion: 1, registered: true, error: false },
        'test/unpersisted': { seq: 2, stateVersion: undefined, registered: true, error: false },
      },
    })
    expect(view.getStates(['test/meta']).states).toEqual({ 'test/meta': 3 })
    expect(view.getStates(new Set(['test/unpersisted'])).states).toEqual({ 'test/unpersisted': 'x' })
    expect(view.getState('test/unknown')).toBeUndefined()
    session.append('turn/start', { turn: 4 })
    expect(view.getStates().asOfSeq).toBe(3)
    expect(view.getState('test/meta')?.value).toBe(4)
    // The service reads are the same reads, keyed by the data's view.
    expect(ctx.sessionData.getState(session.readonlyView(), 'test/meta')?.value).toBe(4)
    expect(ctx.sessionData.getStates(session.readonlyView(), ['test/meta']).states).toEqual({ 'test/meta': 4 })
  })

  it('report -1 for an empty log and build the cell lazily for data created after the registration', async () => {
    const ctx = await memoryContext()
    await ctx.sessionData.register(counting('test/lazy', 10))
    const session = await sessionOf(ctx, 'read-lazy', 0)
    expect(session.readonlyView().getStates()).toEqual({
      asOfSeq: -1,
      states: { 'test/lazy': 10 },
      meta: { 'test/lazy': { seq: -1, stateVersion: 1, registered: true, error: false } },
    })
    session.append('turn/start', { turn: 1 })
    expect(session.readonlyView().getState('test/lazy')?.value).toBe(11)
  })

  it('serve a released key only where a cell exists, frozen at the seq it reached', async () => {
    const ctx = await memoryContext()
    const read = await sessionOf(ctx, 'released-read', 2)
    const untouched = await sessionOf(ctx, 'released-untouched', 2)
    const handle = await ctx.sessionData.register(counting('test/released'))
    expect(handle.stateOf(read)).toBe(2)
    await handle.dispose()
    read.append('turn/start', { turn: 3 })
    expect(read.readonlyView().getState('test/released')).toEqual({
      value: 2, meta: { seq: 1, stateVersion: 1, registered: false, error: false },
    })
    // A Session the released generation never folded has no cell to serve.
    expect(untouched.readonlyView().getState('test/released')).toBeUndefined()
    expect(untouched.readonlyView().getStates().states).toEqual({})
  })
})

describe('session/event drive', () => {
  it('folds every live key through the event once, skipping a cell a read already advanced', async () => {
    const ctx = await memoryContext()
    const session = await liveSessionOf(ctx, 'advance-once', 1)
    const apply = vi.fn((state: number, _event: SessionEvent) => state + 1)
    const handle = await ctx.sessionData.register({ ...counting('test/driven'), apply })
    const released = await ctx.sessionData.register(counting('test/released-driven'))
    await released.dispose()
    // The first drive builds the cell over the prefix, then applies the event.
    session.append('turn/start', { turn: 2 })
    expect(apply.mock.calls.map(([, event]) => event.seq)).toEqual([0, 1])
    expect(handle.stateOf(session)).toBe(2)
    // A batch enters the log whole before its members drive in order: a read during the first
    // member's dispatch folds the second already, and the drive on it applies nothing more.
    const seen: [seq: number, state: number][] = []
    ctx.on('session/event', (_session: Session, event: SessionEvent) => {
      seen.push([event.seq, handle.stateOf(session)])
    })
    session.append([['turn/start', { turn: 3 }], ['turn/start', { turn: 4 }]])
    expect(seen).toEqual([[2, 4], [3, 4]])
    expect(apply.mock.calls.map(([, event]) => event.seq)).toEqual([0, 1, 2, 3])
    // The released generation never meets the drive.
    expect(session.readonlyView().getState('test/released-driven')).toBeUndefined()
  })

  it('records a failed transition on its key, keeps the accepted prefix, warns once, and advances the other keys', async () => {
    const ctx = await memoryContext()
    const session = await liveSessionOf(ctx, 'apply-failure', 1)
    const failure = new Error('transition failed')
    const apply = vi.fn((state: number, event: SessionEvent) => {
      if (event.seq === 1) throw failure
      return state + 1
    })
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    onTestFinished(() => { warn.mockRestore() })
    const beforeApply = vi.fn((state: number, _event: SessionEvent) => state + 1)
    const afterApply = vi.fn((state: number, _event: SessionEvent) => state + 1)
    const before = await ctx.sessionData.register({ ...counting('test/before'), apply: beforeApply })
    const broken = await ctx.sessionData.register({ key: 'test/broken', init: () => 0, apply })
    const after = await ctx.sessionData.register({ ...counting('test/after'), apply: afterApply })
    // The drive warns once for the key whose transition threw, with the seq it stopped at; the event
    // stays committed and every other key reaches it.
    session.append('turn/start', { turn: 2 })
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      `session "apply-failure" state "test/broken" stopped at seq 0: ${String(failure)}`,
    )
    expect(session.seq).toBe(2)
    expect(beforeApply.mock.calls.map(([, event]) => event.seq)).toEqual([0, 1])
    expect(afterApply.mock.calls.map(([, event]) => event.seq)).toEqual([0, 1])
    // The failed key keeps the prefix it accepted (event 0), reports the thrown value, and folds no
    // later event: a further event neither retries nor warns again.
    expect(apply.mock.calls.map(([, event]) => event.seq)).toEqual([0, 1])
    const view = session.readonlyView()
    expect(view.getState('test/broken')).toEqual({
      value: 1, meta: { seq: 0, stateVersion: undefined, registered: true, error: true }, error: failure,
    })
    session.append('turn/start', { turn: 3 })
    expect(apply).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledOnce()
    expect(view.getState('test/broken')?.meta.seq).toBe(0)
    // A keyed read serves the prefix beside the failure; the snapshot carries the first failure at
    // its top level; a handle read throws it, as the fold did.
    const snapshot = view.getStates(['test/before', 'test/broken', 'test/after'])
    expect(snapshot.states).toEqual({ 'test/before': 3, 'test/broken': 1, 'test/after': 3 })
    expect(snapshot.meta['test/broken']?.error).toBe(true)
    expect(snapshot.error).toBe(failure)
    expect(view.getStates(['test/before'])).not.toHaveProperty('error')
    expect(() => broken.stateOf(session)).toThrow(failure)
    expect(() => broken.readerFor(session)()).toThrow(failure)
    expect(after.stateOf(session)).toBe(3)
    expect(before.stateOf(session)).toBe(3)
  })

  it('stops a key built mid-stream at the accepted prefix of the log, leaving the driven event unapplied', async () => {
    const ctx = await memoryContext()
    const session = await liveSessionOf(ctx, 'late-build-failure', 2)
    const failure = new Error('late fold failed')
    const late = vi.fn((state: number, event: SessionEvent) => {
      if (event.seq === 1) throw failure
      return state + 1
    })
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    onTestFinished(() => { warn.mockRestore() })
    await ctx.sessionData.register({ ...counting('test/cut'), apply: late })
    // The prefix fold stops at seq 1; the stop is reported at the seq the key accepted, not the driven seq.
    session.append('turn/start', { turn: 3 })
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('"test/cut" stopped at seq 0: Error: late fold failed'))
    expect(late.mock.calls.map(([, event]) => event.seq)).toEqual([0, 1])
    expect(session.readonlyView().getState('test/cut')).toEqual({
      value: 1, meta: { seq: 0, stateVersion: 1, registered: true, error: true }, error: failure,
    })
  })

  it('stops a key during a read that advances its cell ahead of the drive, and retries nothing later', async () => {
    const ctx = await memoryContext()
    const session = await sessionOf(ctx, 'read-path-failure', 0)
    const failure = new Error('read-path fold failed')
    const apply = vi.fn((state: number, event: SessionEvent) => {
      if (event.seq === 1) throw failure
      return state + 1
    })
    const count = await ctx.sessionData.register({ ...counting('test/read-stop'), apply })
    expect(count.stateOf(session)).toBe(0)
    session.append('turn/start', { turn: 1 })
    expect(count.stateOf(session)).toBe(1)
    session.append('turn/start', { turn: 2 })
    expect(() => count.stateOf(session)).toThrow(failure)
    // A stopped cell stays where it is: a later read retries nothing.
    session.append('turn/start', { turn: 3 })
    expect(() => count.stateOf(session)).toThrow(failure)
    expect(apply.mock.calls.map(([, event]) => event.seq)).toEqual([0, 1])
    expect(session.readonlyView().getState('test/read-stop')?.meta).toEqual({
      seq: 0, stateVersion: 1, registered: true, error: true,
    })
  })
})
