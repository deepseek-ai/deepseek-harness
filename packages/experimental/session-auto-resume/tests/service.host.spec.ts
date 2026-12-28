/** Startup resumption follows the stored markers, the previous run's settle state, and user decisions. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { SessionId, SessionSeq, type SessionEvent, type TurnEndReason } from '@deepseek-ai/dsh-session'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { autoResumeDomain, CONTINUATION_TEXT, turnProjection, wasInterrupted } from '../src/domain.ts'
import SessionAutoResumeService from '../src/index.ts'
import type SessionAutoResume from '../src/index.ts'
import type { SessionAutoResumeRunId, SessionAutoResumeView } from '../src/types.ts'
import { MemoryMediaPool } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { DEFAULT_CONFIG, harness, liveAgent, stored, type HarnessOptions, type LiveAgent } from './helpers/harness.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  vi.useRealTimers()
})

async function start(options: HarnessOptions) {
  const run = await harness(options)
  contexts.push(run.ctx)
  return run
}

function statuses(view: SessionAutoResumeView | undefined): Record<string, string> {
  return Object.fromEntries((view?.items ?? []).map(item => [item.sessionId, item.status]))
}

function frames(service: SessionAutoResume) {
  const controller = new AbortController()
  const seen: SessionAutoResumeView[] = []
  const done = (async () => { for await (const view of service.watch(controller.signal)) seen.push(view) })()
  return {
    seen,
    latest: (): SessionAutoResumeView => {
      const view = seen.at(-1)
      if (view === undefined) throw new Error('no frame yet')
      return view
    },
    stop: async () => { controller.abort(); await done },
  }
}

/** Hold the service's next domain open until `barrier` settles; a rejected barrier fails the open. */
function holdOpen(ctx: Context, barrier: Promise<unknown>) {
  const open = ctx.storageDomain.open.bind(ctx.storageDomain)
  return vi.spyOn(ctx.storageDomain, 'open').mockImplementationOnce(async (definition) => { await barrier; return await open(definition) })
}

const sid = (id: string) => SessionId(id)
const disposed: TurnEndReason = { kind: 'aborted', reason: { kind: 'disposed' } }

const event = (type: SessionEvent['type'], data: unknown): SessionEvent => ({ type, seq: SessionSeq(0), time: 0, data } as SessionEvent)
const turnStart = event('turn/start', { turn: 1 })
const turnEnd = (reason: TurnEndReason): SessionEvent => event('turn/end', { turn: 1, reason })
const fold = (...events: SessionEvent[]) => events.reduce(turnProjection.apply, turnProjection.init())

describe('turn projection', () => {
  it.each([
    ['an open Turn', [turnStart], true],
    ['an interrupted Turn', [turnStart, turnEnd({ kind: 'interrupted' })], true],
    ['a Turn cancelled by Agent disposal', [turnStart, turnEnd(disposed)], true],
    ['a completed Turn', [turnStart, turnEnd({ kind: 'completed' })], false],
    ['a failed Turn', [turnStart, turnEnd({ kind: 'error', error: { message: 'boom', code: 'UNKNOWN' } })], false],
    ['a blocked Turn', [turnStart, turnEnd({ kind: 'blocked' })], false],
    ['a Turn the user cancelled', [turnStart, turnEnd({ kind: 'aborted', reason: { kind: 'user' } })], false],
    ['a log without Turns', [], false],
  ])('classifies %s', (_name, events, expected) => {
    expect(wasInterrupted(fold(...events))).toBe(expected)
  })

  it('keeps the latest title and the same state for events that change nothing', () => {
    const open = fold(turnStart)
    expect(turnProjection.apply(open, event('user/message', {}))).toBe(open)
    expect(turnProjection.apply(open, turnStart)).toBe(open)
    const titled = turnProjection.apply(open, event('session/title', { title: 'Alpha', messageSeqs: [], source: { kind: 'fallback' } }))
    expect(titled).toEqual({ latestTurn: 'open', title: 'Alpha' })
    expect(turnProjection.apply(titled, event('session/title', { title: 'Alpha', messageSeqs: [], source: { kind: 'fallback' } }))).toBe(titled)
    const ended = turnProjection.apply(titled, turnEnd({ kind: 'completed' }))
    expect(turnProjection.apply(ended, turnEnd({ kind: 'blocked' }))).toBe(ended)
    expect(turnProjection.stateSchema.parse(ended)).toEqual({ latestTurn: 'ended', title: 'Alpha' })
  })
})

describe('running markers', () => {
  it('marks ordinary Sessions while a Turn is open or was cancelled by disposal', async () => {
    const run = await start({})
    const session = await createLiveSession(run.ctx, { id: sid('tracked') })
    const child = await createLiveSession(run.ctx, { id: sid('child'), meta: { origin: 'subagent' } })
    child.append('turn/start', { turn: 1 })
    const unmarked = await createLiveSession(run.ctx, { id: sid('unmarked') })
    unmarked.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    session.append('turn/start', { turn: 1 })
    await vi.waitFor(async () => { expect((await stored(run.pool)).running).toEqual(['tracked']) })
    session.append('turn/end', { turn: 1, reason: disposed })
    session.append('turn/start', { turn: 2 })
    session.append('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } })
    await vi.waitFor(async () => { expect((await stored(run.pool)).running).toEqual([]) })
    session.append('turn/start', { turn: 3 })
    session.append('session/title', { title: 'Unrelated event', messageSeqs: [], source: { kind: 'fallback' } })
    session.append('turn/end', { turn: 3, reason: disposed })
    await vi.waitFor(async () => { expect((await stored(run.pool)).running).toEqual(['tracked']) })
  })

  it('records the Session title in its marker and follows title changes', async () => {
    const run = await start({})
    const session = await createLiveSession(run.ctx, { id: sid('titled') })
    const title = (text: string) => { session.append('session/title', { title: text, messageSeqs: [], source: { kind: 'fallback' } }) }
    title('Before the Turn')
    await new Promise(resolve => setTimeout(resolve, 20))
    // A title change of an unmarked Session writes no marker.
    expect((await stored(run.pool)).running).toEqual([])
    session.append('turn/start', { turn: 1 })
    await vi.waitFor(async () => { expect((await stored(run.pool)).markers).toEqual({ titled: { title: 'Before the Turn' } }) })
    title('Renamed')
    await vi.waitFor(async () => { expect((await stored(run.pool)).markers).toEqual({ titled: { title: 'Renamed' } }) })
  })

  it('keeps an undecided marker undecided when its title changes', async () => {
    const run = await start({ seed: { running: ['a'], settled: false }, logs: { a: 'open' } })
    await vi.waitFor(async () => { expect((await stored(run.pool)).markers).toEqual({ a: { awaitingDecision: true } }) })
    run.ctx.sessions.get(sid('a'))!.append('session/title', { title: 'Alpha', messageSeqs: [], source: { kind: 'fallback' } })
    await vi.waitFor(async () => { expect((await stored(run.pool)).markers).toEqual({ a: { title: 'Alpha', awaitingDecision: true } }) })
  })

  it('marks a Turn that starts while the service starts', async () => {
    const opened = Promise.withResolvers<undefined>()
    let held: ReturnType<typeof holdOpen> | undefined
    let session: Awaited<ReturnType<typeof createLiveSession>> | undefined
    const run = await harness({
      expectActive: false,
      beforeService: async (ctx) => {
        session = await createLiveSession(ctx, { id: sid('early') })
        session.append('session/title', { title: 'Early', messageSeqs: [], source: { kind: 'fallback' } })
        held = holdOpen(ctx, opened.promise)
      },
    })
    contexts.push(run.ctx)
    await vi.waitFor(() => { expect(held?.mock.calls).toHaveLength(1) })
    session!.append('turn/start', { turn: 1 })
    opened.resolve(undefined)
    await run.fiber.await()
    await vi.waitFor(async () => { expect((await stored(run.pool)).markers).toEqual({ early: { title: 'Early' } }) })
  })

  it('logs a failed marker write and keeps serving later writes', async () => {
    const run = await start({})
    const warn = vi.spyOn(run.ctx.logger, 'warn')
    run.pool.failNextWrites = 1
    const session = await createLiveSession(run.ctx, { id: sid('flaky') })
    session.append('turn/start', { turn: 1 })
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('session-auto-resume: storage write failed', expect.any(Error)) })
    session.append('turn/start', { turn: 2 })
    await vi.waitFor(async () => { expect((await stored(run.pool)).running).toEqual(['flaky']) })
  })

  it('stops writing once the service stops', async () => {
    const restore = Promise.withResolvers<never>()
    const run = await start({
      seed: { running: ['pending'], settled: true },
      logs: { pending: 'open' },
      beforeService: (_ctx, { resolveAgent }) => { resolveAgent.mockImplementation(() => restore.promise) },
    })
    await vi.waitFor(() => { expect(run.resolveAgent).toHaveBeenCalled() })
    const stopping = run.fiber.dispose()
    restore.reject(new Error('stopped'))
    await stopping
    expect((await stored(run.pool)).running).toEqual(['pending'])
  })
})

describe('disposal', () => {
  it('removes the service and its Session observer', async () => {
    const run = await harness({})
    const listeners = () => run.ctx.events._hooks['session/event']?.length ?? 0
    const before = listeners()
    await run.fiber.dispose()
    expect(run.ctx.get('sessionAutoResume')).toBeUndefined()
    expect(listeners()).toBe(before - 1)
    await run.ctx.fiber.dispose()
  })

  it('ends open view streams when the service stops', async () => {
    const run = await harness({})
    const watch = frames(run.service)
    await vi.waitFor(() => { expect(watch.seen).toHaveLength(1) })
    await run.fiber.dispose()
    await watch.stop()
    expect(watch.seen).toHaveLength(1)
    await run.ctx.fiber.dispose()
  })

  it('closes the domain and resumes nothing when the service stops during startup', async () => {
    const opened = Promise.withResolvers<undefined>()
    let held: ReturnType<typeof holdOpen> | undefined
    const run = await harness({
      seed: { running: ['a'], settled: true },
      logs: { a: 'open' },
      expectActive: false,
      beforeService: (ctx) => {
        held = holdOpen(ctx, opened.promise)
      },
    })
    contexts.push(run.ctx)
    await vi.waitFor(() => { expect(held?.mock.calls).toHaveLength(1) })
    const stopping = run.fiber.dispose()
    await vi.waitFor(() => { expect(run.fiber.isDisposed).toBe(true) })
    opened.resolve(undefined)
    await stopping
    await vi.waitFor(async () => {
      const domain = await run.ctx.storageDomain.open(autoResumeDomain)
      await domain.close()
    })
    expect(run.agents.get('a')?.followup).toBeUndefined()
    expect((await stored(run.pool)).running).toEqual(['a'])
  })

  it('fails to start when the projection registration is refused', async () => {
    const run = await start({})
    await run.fiber.dispose()
    // Another registration of the same key at a different version is refused.
    await run.ctx.sessionProjections.register({ ...turnProjection, stateVersion: 99 })
    const fiber = run.ctx.plugin(SessionAutoResumeService, DEFAULT_CONFIG)
    await expect(fiber.await()).rejects.toThrow(/stateVersion/u)
    // The domain was never opened, so it opens again.
    const domain = await run.ctx.storageDomain.open(autoResumeDomain)
    await domain.close()
  })

  it('drops the writes of events observed during a start that fails', async () => {
    const opening = Promise.withResolvers<never>()
    let held: ReturnType<typeof holdOpen> | undefined
    const run = await harness({
      expectActive: false,
      beforeService: (ctx) => { held = holdOpen(ctx, opening.promise) },
    })
    contexts.push(run.ctx)
    const warn = vi.spyOn(run.ctx.logger, 'warn')
    await vi.waitFor(() => { expect(held?.mock.calls).toHaveLength(1) })
    const early = await createLiveSession(run.ctx, { id: sid('early') })
    early.append('turn/start', { turn: 1 })
    opening.reject(new Error('storage offline'))
    await expect(run.fiber.await()).rejects.toThrow('storage offline')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(warn).not.toHaveBeenCalled()
    expect((await stored(run.pool)).running).toEqual([])
  })

  it('fails to start when the domain cannot open', async () => {
    const run = await start({})
    await run.fiber.dispose()
    const held = await run.ctx.storageDomain.open(autoResumeDomain)
    const fiber = run.ctx.plugin(SessionAutoResumeService, DEFAULT_CONFIG)
    await expect(fiber.await()).rejects.toThrow(/already open/u)
    await held.close()
  })
})

describe('settle state', () => {
  it('records an unsettled run at startup and a settled run after the interval', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const run = await start({ config: { settleMs: 1000 } })
    expect((await stored(run.pool)).settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)
    await vi.waitFor(async () => { expect((await stored(run.pool)).settled).toBe(true) })
  })

  it('restarts the settle interval when a restoration begins', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const run = await start({ seed: { running: ['a'], settled: false }, logs: { a: 'open' }, config: { settleMs: 1000 } })
    const watch = frames(run.service)
    await vi.waitFor(() => { expect(statuses(watch.latest())).toEqual({ a: 'awaiting-decision' }) })
    await vi.advanceTimersByTimeAsync(1000)
    await vi.waitFor(async () => { expect((await stored(run.pool)).settled).toBe(true) })
    run.service.decide({ resume: [sid('a')], dismiss: [] })
    await vi.waitFor(async () => { expect((await stored(run.pool)).settled).toBe(false) })
    await vi.advanceTimersByTimeAsync(1000)
    await vi.waitFor(async () => { expect((await stored(run.pool)).settled).toBe(true) })
    await watch.stop()
  })

  it('does not restore a Session until the unsettled state is stored', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const run = await start({ seed: { running: ['a'], settled: false }, logs: { a: 'open' }, config: { settleMs: 1000 } })
    const watch = frames(run.service)
    await vi.waitFor(() => { expect(statuses(watch.latest())).toEqual({ a: 'awaiting-decision' }) })
    await vi.advanceTimersByTimeAsync(1000)
    await vi.waitFor(async () => { expect((await stored(run.pool)).settled).toBe(true) })
    run.pool.failNextWrites = 2
    run.service.decide({ resume: [sid('a')], dismiss: [] })
    await vi.waitFor(() => { expect(statuses(watch.latest())).toEqual({ a: 'failed' }) })
    expect(watch.latest().items[0]?.error).toBe('the restoration start could not be stored')
    expect(run.agents.get('a')?.followup).not.toHaveBeenCalled()
    expect((await stored(run.pool)).running).toEqual(['a'])
    await watch.stop()
  })

  it('does not restart the settle interval for a Session that needs no continuation', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const run = await start({ seed: { running: ['done'], settled: false }, logs: { done: { kind: 'completed' } }, config: { settleMs: 1000 } })
    const watch = frames(run.service)
    await vi.waitFor(() => { expect(statuses(watch.latest())).toEqual({ done: 'awaiting-decision' }) })
    await vi.advanceTimersByTimeAsync(1000)
    await vi.waitFor(async () => { expect((await stored(run.pool)).settled).toBe(true) })
    run.service.decide({ resume: [sid('done')], dismiss: [] })
    await vi.waitFor(async () => { expect((await stored(run.pool)).running).toEqual([]) })
    expect((await stored(run.pool)).settled).toBe(true)
    await watch.stop()
  })

  it('keeps an unsettled flag when a restoration begins before the interval ends', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const run = await start({ seed: { running: ['a'], settled: true }, logs: { a: 'open' }, config: { settleMs: 1000 } })
    await vi.waitFor(async () => { expect(Object.keys((await stored(run.pool)).runs)).toHaveLength(1) })
    expect((await stored(run.pool)).settled).toBe(false)
  })

  it('leaves the run unsettled when the service stops first', async () => {
    const pool = new MemoryMediaPool()
    const run = await harness({ pool, config: { settleMs: 60_000 } })
    await run.ctx.fiber.dispose()
    expect((await stored(pool)).settled).toBe(false)
  })
})

describe('startup', () => {
  it('resumes interrupted Sessions after a settled run with the logged continuation message', async () => {
    const run = await start({
      seed: { running: { a: { title: 'Release notes' }, b: {} }, settled: true },
      logs: { a: disposed, b: 'open' },
    })
    const watch = frames(run.service)
    await vi.waitFor(() => { expect(statuses(watch.latest())).toEqual({ a: 'resumed', b: 'resumed' }) })
    expect(watch.latest()).toMatchObject({ previousRun: 'settled', selectionLimit: 10, items: [{ sessionId: 'a', title: 'Release notes' }, { sessionId: 'b' }] })
    expect(watch.latest().items[1]).not.toHaveProperty('title')
    const message = run.agents.get('a')?.followup.mock.calls[0]?.[0]
    expect(message?.content).toEqual([{ type: 'text', text: CONTINUATION_TEXT }])
    expect(message?.source).toEqual({ kind: 'session-auto-resume' })
    expect(run.flush).toHaveBeenCalledTimes(2)
    await watch.stop()
  })

  it('keeps each run report across restarts until the user closes it', async () => {
    const first = await harness({
      seed: { running: { a: { title: 'Alpha' }, b: {} }, settled: true },
      logs: { a: 'open', b: 'open' },
      beforeService: (ctx, { resolveAgent }) => {
        resolveAgent.mockImplementation(async (sessionId) => {
          if (sessionId === 'b') return { error: new RemoteError('session/agent-busy', 'busy', { reason: 'busy' }) }
          return { agent: await liveAgent(ctx, sessionId) }
        })
      },
    })
    await vi.waitFor(async () => {
      const reports = Object.values((await stored(first.pool)).runs)
      expect(reports).toHaveLength(1)
      expect(reports[0]?.items).toEqual([
        { sessionId: 'a', title: 'Alpha', status: 'resumed' },
        { sessionId: 'b', status: 'failed', error: 'busy', errorCode: 'session/agent-busy' },
      ])
    })
    await first.ctx.fiber.dispose()

    const second = await start({ pool: first.pool, config: { unsettledPolicy: 'off' } })
    const watch = frames(second.service)
    await vi.waitFor(() => { expect(watch.latest().earlierRuns).toHaveLength(1) })
    const [report] = watch.latest().earlierRuns
    expect(report?.items.map(item => item.status)).toEqual(['resumed', 'failed'])
    expect(typeof report?.startedAt).toBe('number')
    expect(watch.latest().items).toEqual([])
    second.service.decide({ resume: [], dismiss: [], acknowledge: [report!.runId, brandString<SessionAutoResumeRunId>('unknown-run')] })
    await vi.waitFor(() => { expect(watch.latest().earlierRuns).toEqual([]) })
    await vi.waitFor(async () => { expect((await stored(second.pool)).runs).toEqual({}) })
    await watch.stop()
  })

  it('lists earlier reports oldest first', async () => {
    const pool = new MemoryMediaPool()
    const one = await harness({ pool, seed: { running: ['a'], settled: true }, logs: { a: 'open' } })
    await vi.waitFor(async () => { expect(Object.keys((await stored(pool)).runs)).toHaveLength(1) })
    await one.ctx.fiber.dispose()
    await new Promise(resolve => setTimeout(resolve, 2))
    const two = await harness({ pool, seed: { running: ['b'], settled: true }, logs: { b: 'open' } })
    await vi.waitFor(async () => { expect(Object.keys((await stored(pool)).runs)).toHaveLength(2) })
    await two.ctx.fiber.dispose()
    const three = await start({ pool, logs: {} })
    const watch = frames(three.service)
    await vi.waitFor(() => { expect(watch.latest().earlierRuns).toHaveLength(2) })
    expect(watch.latest().earlierRuns.map(run => run.items[0]?.sessionId)).toEqual(['a', 'b'])
    await watch.stop()
  })

  it('removes a settled Session from the stored report when the user closes it', async () => {
    const run = await start({ seed: { running: ['a'], settled: true }, logs: { a: 'open' } })
    const watch = frames(run.service)
    await vi.waitFor(() => { expect(statuses(watch.latest())).toEqual({ a: 'resumed' }) })
    await vi.waitFor(async () => { expect(Object.keys((await stored(run.pool)).runs)).toHaveLength(1) })
    run.service.decide({ resume: [], dismiss: [sid('a')] })
    await vi.waitFor(async () => { expect((await stored(run.pool)).runs).toEqual({}) })
    // Closing an empty report writes nothing more: a write would consume the injected failure and warn.
    await new Promise(resolve => setTimeout(resolve, 20))
    const warn = vi.spyOn(run.ctx.logger, 'warn')
    run.pool.failNextWrites = 1
    run.service.decide({ resume: [], dismiss: [] })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(warn).not.toHaveBeenCalled()
    expect(run.pool.failNextWrites).toBe(1)
    run.pool.failNextWrites = 0
    await watch.stop()
  })

  it('waits for a decision after an unsettled run', async () => {
    const run = await start({
      seed: { running: ['a', 'b', 'c'], settled: false },
      logs: { a: 'open', b: 'open', c: 'open' },
    })
    const watch = frames(run.service)
    await vi.waitFor(() => {
      expect(statuses(watch.latest())).toEqual({ a: 'awaiting-decision', b: 'awaiting-decision', c: 'awaiting-decision' })
    })
    expect(watch.latest().previousRun).toBe('unsettled')
    expect(watch.latest().selectionLimit).toBe(10)
    expect(run.resolveAgent).not.toHaveBeenCalled()
    run.service.decide({ resume: [sid('a'), sid('missing')], dismiss: [sid('b'), sid('missing')] })
    await vi.waitFor(() => { expect(statuses(watch.latest())).toEqual({ a: 'resumed', c: 'awaiting-decision' }) })
    expect((await stored(run.pool)).running.sort()).toEqual(['a', 'c'])
    run.service.decide({ resume: [sid('a')], dismiss: [sid('a')] })
    await vi.waitFor(() => { expect(statuses(watch.latest())).toEqual({ c: 'awaiting-decision' }) })
    expect(run.resolveAgent).toHaveBeenCalledTimes(1)
    await watch.stop()
  })

  it('skips and forgets at restoration a Session whose latest Turn was not interrupted', async () => {
    const ended: Record<string, TurnEndReason> = {
      done: { kind: 'completed' },
      blocked: { kind: 'blocked' },
      cancelled: { kind: 'aborted', reason: { kind: 'user' } },
    }
    let warn: unknown
    const run = await start({
      seed: { running: { ...Object.fromEntries(Object.keys(ended).map(id => [id, {}])), gone: {}, resumed: { title: 'Kept' } }, settled: true },
      logs: { ...ended, resumed: { kind: 'interrupted' } },
      beforeService: (ctx, { resolveAgent }) => {
        warn = vi.spyOn(ctx.logger, 'warn')
        const original = resolveAgent.getMockImplementation()!
        resolveAgent.mockImplementation((sessionId) => {
          if (sessionId !== 'gone') return original(sessionId)
          return Promise.resolve({ error: new RemoteError('session/not-found', 'session "gone" not found', { sessionId }) })
        })
      },
    })
    const watch = frames(run.service)
    await vi.waitFor(() => { expect(statuses(watch.latest())).toEqual({ resumed: 'resumed' }) })
    expect(watch.latest().items).toEqual([{ sessionId: 'resumed', title: 'Kept', status: 'resumed' }])
    await vi.waitFor(async () => { expect((await stored(run.pool)).running).toEqual(['resumed']) })
    expect(run.resolveAgent).toHaveBeenCalledTimes(5)
    for (const id of Object.keys(ended)) expect(run.agents.get(id)?.followup).not.toHaveBeenCalled()
    expect(run.agents.get('resumed')?.followup).toHaveBeenCalledOnce()
    // A missing Session is forgotten silently: no warning and no failed report item.
    expect(warn).not.toHaveBeenCalled()
    await vi.waitFor(async () => { expect(Object.values((await stored(run.pool)).runs)[0]?.items).toEqual([{ sessionId: 'resumed', title: 'Kept', status: 'resumed' }]) })
    await watch.stop()
  })

  it('lists a stale marker for a decision and forgets it when the user continues it', async () => {
    const run = await start({ seed: { running: { done: { title: 'Done' } }, settled: false }, logs: { done: { kind: 'completed' } } })
    const watch = frames(run.service)
    await vi.waitFor(() => { expect(watch.latest().items).toEqual([{ sessionId: 'done', title: 'Done', status: 'awaiting-decision' }]) })
    run.service.decide({ resume: [sid('done')], dismiss: [] })
    await vi.waitFor(() => { expect(watch.latest().items).toEqual([]) })
    await vi.waitFor(async () => { expect((await stored(run.pool)).running).toEqual([]) })
    expect(run.agents.get('done')?.followup).not.toHaveBeenCalled()
    await watch.stop()
  })

  it('forgets a Session the policy turns off', async () => {
    const off = await start({ seed: { running: ['a'], settled: false }, logs: { a: 'open' }, config: { unsettledPolicy: 'off' } })
    await vi.waitFor(async () => { expect((await stored(off.pool)).running).toEqual([]) })
    expect(off.resolveAgent).not.toHaveBeenCalled()
  })

  it('logs a startup scan that stops on a failure and keeps the markers', async () => {
    let warn: unknown
    const run = await start({
      seed: { running: ['a'], settled: true },
      logs: { a: 'open' },
      beforeService: (ctx) => {
        warn = vi.spyOn(ctx.logger, 'warn')
        vi.spyOn(ctx.agents, 'get').mockImplementation(() => { throw new Error('registry broken') })
      },
    })
    expect(warn).toHaveBeenCalledWith('session-auto-resume: startup scan stopped; interrupted Sessions stay marked for the next start', new Error('registry broken'))
    expect(run.resolveAgent).not.toHaveBeenCalled()
    expect((await stored(run.pool)).running).toEqual(['a'])
  })

  it('skips a Session still running in this process', async () => {
    const run = await start({
      seed: { running: ['busy'], settled: true },
      logs: { busy: 'open' },
      beforeService: async (ctx) => { await liveAgent(ctx, 'busy', 'running') },
    })
    const watch = frames(run.service)
    await vi.waitFor(() => { expect(watch.seen.length).toBeGreaterThan(0) })
    expect(watch.latest().items).toEqual([])
    expect(run.resolveAgent).not.toHaveBeenCalled()
    expect((await stored(run.pool)).running).toEqual(['busy'])
    await watch.stop()
  })

  it('leaves a Session someone continued while it awaited a decision', async () => {
    const run = await start({ seed: { running: ['waiting'], settled: false }, logs: { waiting: 'open' } })
    const watch = frames(run.service)
    await vi.waitFor(() => { expect(statuses(watch.latest())).toEqual({ waiting: 'awaiting-decision' }) })
    run.ctx.sessions.get(sid('waiting'))!.append('turn/start', { turn: 2 })
    await vi.waitFor(() => { expect(watch.latest().items).toEqual([]) })
    expect(run.resolveAgent).not.toHaveBeenCalled()
    await vi.waitFor(async () => { expect((await stored(run.pool)).markers).toEqual({ waiting: {} }) })
    await watch.stop()
  })

  it('drops a queued Session that starts a Turn before a restoration slot frees', async () => {
    const restore = Promise.withResolvers<undefined>()
    const run = await start({
      seed: { running: ['first', 'second'], settled: true },
      logs: { first: 'open', second: 'open' },
      config: { concurrency: 1 },
      beforeService: (ctx, { resolveAgent }) => {
        resolveAgent.mockImplementation(async (sessionId) => {
          await restore.promise
          return { agent: await liveAgent(ctx, sessionId) }
        })
      },
    })
    const watch = frames(run.service)
    await vi.waitFor(() => { expect(statuses(watch.latest())).toEqual({ first: 'resuming', second: 'queued' }) })
    run.ctx.sessions.get(sid('second'))!.append('turn/start', { turn: 2 })
    restore.resolve(undefined)
    await vi.waitFor(() => { expect(statuses(watch.latest())).toEqual({ first: 'resumed' }) })
    expect(run.resolveAgent).toHaveBeenCalledTimes(1)
    await watch.stop()
  })

  it('asks again for a Session nobody decided, even after a settled run, until the user decides', async () => {
    const first = await harness({ seed: { running: ['a'], settled: false }, logs: { a: 'open' } })
    await vi.waitFor(async () => { expect((await stored(first.pool)).markers).toEqual({ a: { awaitingDecision: true } }) })
    await first.ctx.fiber.dispose()
    const second = await start({ pool: first.pool, seed: { settled: true }, logs: { a: 'open' } })
    const watch = frames(second.service)
    await vi.waitFor(() => { expect(statuses(watch.latest())).toEqual({ a: 'awaiting-decision' }) })
    expect(watch.latest().previousRun).toBe('settled')
    expect(second.resolveAgent).not.toHaveBeenCalled()
    second.service.decide({ resume: [sid('a')], dismiss: [] })
    await vi.waitFor(() => { expect(statuses(watch.latest())).toEqual({ a: 'resumed' }) })
    expect((await stored(second.pool)).markers).toEqual({ a: {} })
    await watch.stop()
  })

  it('forgets an undecided Session when the selected policy is off', async () => {
    const first = await harness({ seed: { running: ['a'], settled: false }, logs: { a: 'open' } })
    await vi.waitFor(async () => { expect((await stored(first.pool)).markers).toEqual({ a: { awaitingDecision: true } }) })
    await first.ctx.fiber.dispose()
    const second = await start({ pool: first.pool, logs: { a: 'open' }, config: { unsettledPolicy: 'off' } })
    await vi.waitFor(async () => { expect((await stored(second.pool)).running).toEqual([]) })
  })

  it.each(['turn', 'running'])('does not deliver when the Session is continued during restoration (%s)', async (via) => {
    const restore = Promise.withResolvers<undefined>()
    let agent: LiveAgent | undefined
    const run = await start({
      seed: { running: ['a'], settled: true },
      logs: { a: 'open' },
      beforeService: (ctx, { resolveAgent }) => {
        resolveAgent.mockImplementation(async (sessionId) => {
          await restore.promise
          agent = await liveAgent(ctx, sessionId, via === 'running' ? 'running' : 'idle')
          return { agent }
        })
      },
    })
    const watch = frames(run.service)
    await vi.waitFor(() => { expect(statuses(watch.latest())).toEqual({ a: 'resuming' }) })
    if (via === 'turn') run.ctx.sessions.get(sid('a'))!.append('turn/start', { turn: 2 })
    restore.resolve(undefined)
    await vi.waitFor(() => { expect(watch.latest().items).toEqual([]) })
    expect(agent?.followup).not.toHaveBeenCalled()
    await watch.stop()
  })

  it('skips delivery when the service stops while the restoration start is stored', async () => {
    const gate = Promise.withResolvers<undefined>()
    const unsettling = Promise.withResolvers<undefined>()
    const run = await start({
      seed: { running: ['a'], settled: false },
      logs: { a: 'open' },
      config: { settleMs: 10 },
      beforeService: (ctx) => {
        const open = ctx.storageDomain.open.bind(ctx.storageDomain)
        vi.spyOn(ctx.storageDomain, 'open').mockImplementationOnce(async (definition) => {
          const domain = await open(definition)
          const { global } = domain as never as Domain<typeof autoResumeDomain>
          const set = global.set.bind(global)
          let unsettled = 0
          // The startup write passes; the restoration's write waits for the gate.
          vi.spyOn(global, 'set').mockImplementation(async (value) => {
            if (!value.settled && ++unsettled > 1) { unsettling.resolve(undefined); await gate.promise }
            await set(value)
          })
          return domain
        })
      },
    })
    await vi.waitFor(async () => { expect((await stored(run.pool)).settled).toBe(true) })
    run.service.decide({ resume: [sid('a')], dismiss: [] })
    await unsettling.promise
    const stopping = run.fiber.dispose()
    gate.resolve(undefined)
    await stopping
    expect(run.agents.get('a')?.followup).not.toHaveBeenCalled()
    expect((await stored(run.pool)).running).toEqual(['a'])
  })

  it('skips delivery when the service stops during restoration and keeps the marker', async () => {
    const restore = Promise.withResolvers<undefined>()
    let agent: LiveAgent | undefined
    const run = await start({
      seed: { running: ['a'], settled: true },
      logs: { a: 'open' },
      beforeService: (ctx, { resolveAgent }) => {
        resolveAgent.mockImplementation(async (sessionId) => {
          await restore.promise
          agent = await liveAgent(ctx, sessionId)
          return { agent }
        })
      },
    })
    await vi.waitFor(() => { expect(run.resolveAgent).toHaveBeenCalled() })
    const stopping = run.fiber.dispose()
    restore.resolve(undefined)
    await stopping
    expect(agent?.followup).not.toHaveBeenCalled()
    expect((await stored(run.pool)).running).toEqual(['a'])
  })

  it('keeps the marker of a Session whose writer another process holds', async () => {
    const run = await start({
      seed: { running: ['a'], settled: true },
      logs: { a: 'open' },
      beforeService: (_ctx, { resolveAgent }) => {
        resolveAgent.mockResolvedValue({ error: new RemoteError('session/writer-held', 'writer held', { sessionId: sid('a') }) })
      },
    })
    const watch = frames(run.service)
    await vi.waitFor(() => { expect(statuses(watch.latest())).toEqual({ a: 'failed' }) })
    expect(watch.latest().items[0]).toMatchObject({ errorCode: 'session/writer-held' })
    await vi.waitFor(async () => { expect((await stored(run.pool)).running).toEqual(['a']) })
    await watch.stop()
  })

  it('reports restoration failures, forgets their markers, and bounds concurrency', async () => {
    let active = 0
    let peak = 0
    const ids = ['refused', 'thrown', 'plain', 'coded']
    const run = await start({
      seed: { running: ids, settled: true },
      logs: Object.fromEntries(ids.map(id => [id, 'open'])),
      config: { concurrency: 1 },
      beforeService: (_ctx, { resolveAgent }) => {
        resolveAgent.mockImplementation(async (sessionId) => {
          active++
          peak = Math.max(peak, active)
          await Promise.resolve()
          active--
          if (sessionId === 'refused') return { error: new RemoteError('session/agent-busy', 'session "refused" is busy', { reason: 'busy' }) }
          if (sessionId === 'thrown') throw new Error('restore exploded')
          if (sessionId === 'plain') throw 'plain failure'
          throw Object.assign(new Error('numeric code'), { code: 7 })
        })
      },
    })
    const watch = frames(run.service)
    await vi.waitFor(() => {
      expect(statuses(watch.latest())).toEqual({ refused: 'failed', thrown: 'failed', plain: 'failed', coded: 'failed' })
    })
    expect(watch.latest().items.map(item => [item.error, item.errorCode])).toEqual([
      ['session "refused" is busy', 'session/agent-busy'],
      ['restore exploded', undefined],
      ['plain failure', undefined],
      ['numeric code', undefined],
    ])
    expect(peak).toBe(1)
    await vi.waitFor(async () => { expect((await stored(run.pool)).running).toEqual([]) })
    run.service.decide({ resume: [], dismiss: [sid('refused'), sid('thrown')] })
    await vi.waitFor(() => { expect(Object.keys(statuses(watch.latest()))).toEqual(['plain', 'coded']) })
    await watch.stop()
  })

  it('reports a continuation message persistence did not acknowledge and keeps its marker', async () => {
    const run = await start({ seed: { running: ['a'], settled: true }, logs: { a: 'open' }, flushed: false })
    const watch = frames(run.service)
    await vi.waitFor(() => { expect(statuses(watch.latest())).toEqual({ a: 'resumed' }) })
    expect(watch.latest().items[0]).toEqual({
      sessionId: 'a', status: 'resumed', errorCode: 'SESSION_AUTO_RESUME_UNFLUSHED',
      error: 'session persistence did not acknowledge the continuation message of session "a"',
    })
    expect(run.agents.get('a')?.followup).toHaveBeenCalledOnce()
    expect((await stored(run.pool)).running).toEqual(['a'])
    await watch.stop()
  })
})

describe('flush failure', () => {
  it('reports a continuation message whose flush failed as continued and keeps its marker', async () => {
    const run = await start({
      seed: { running: ['a'], settled: true },
      logs: { a: 'open' },
      flushed: false,
      beforeService: (ctx) => { ctx.on('session/flush', () => { throw new Error('disk full') }) },
    })
    const watch = frames(run.service)
    await vi.waitFor(() => { expect(statuses(watch.latest())).toEqual({ a: 'resumed' }) })
    expect(watch.latest().items[0]?.errorCode).toBe('SESSION_AUTO_RESUME_UNFLUSHED')
    expect(run.agents.get('a')?.followup).toHaveBeenCalledOnce()
    expect((await stored(run.pool)).running).toEqual(['a'])
    await watch.stop()
  })
})

describe('startup failure', () => {
  it('closes the domain when the startup write fails', async () => {
    const pool = new MemoryMediaPool()
    const run = await harness({ pool, expectActive: false, beforeService: () => { pool.failNextWrites = 1 } })
    contexts.push(run.ctx)
    await expect(run.fiber.await()).rejects.toThrow()
    // The teardown closes the domain after the failed start, so it opens again in the same facility.
    await vi.waitFor(async () => {
      const domain = await run.ctx.storageDomain.open(autoResumeDomain)
      await domain.close()
    })
  })
})
