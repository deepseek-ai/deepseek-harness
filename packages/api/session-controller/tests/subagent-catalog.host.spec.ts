import { prepareStoredSession, createLiveSession, MemorySessionDataService, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { buildSessionHeader, SESSION_FORMAT_VERSION, SessionSeq, type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import type { Session as SessionInterface, SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createSessionTestController,
  installSessionReadTestServices,
  testSessionPersistence,
} from './test-remote.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

const defaults = {
  defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
  cwd: '/tmp',
}

const PARENT = brandString<SessionId>('catalog-parent')
const CHILD = brandString<SessionId>('catalog-child')
const header: SessionHeader = {
  version: SESSION_FORMAT_VERSION,
  id: PARENT,
  createdAt: 1,
  isSeeded: false,
  cwd: '/workspace',
}
const events: SessionEvent[] = [{
  type: 'subagent/catalog',
  seq: SessionSeq(0),
  time: 1,
  data: {
    version: 0,
    childId: CHILD,
    childCreatedAt: 2,
    mode: 'continuable',
    label: 'worker',
  },
}]

const contexts: Context[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

/** Publish through this test's own Memory provider; the bench's persistence double only lists and inspects stored records. */
async function liveSession(
  ctx: Context, options: { readonly id: SessionId; readonly meta?: { readonly createdAt?: number; readonly cwd?: string } },
): Promise<SessionInterface> {
  const fixtures = ctx.isolate('sessionData')
  await fixtures.plugin(MemorySessionDataService)
  return createLiveSession(fixtures, options)
}

async function bench() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  ctx.provide('sessionPersistence', testSessionPersistence(ctx, {
    list: () => Promise.resolve([header]),
    inspect: (sessionId: SessionId) => Promise.resolve(
      sessionId === PARENT ? { meta: header, events } : undefined,
    ),
  }) as never)
  await installSessionReadTestServices(ctx)
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime)
  const controller = await createSessionTestController(ctx, defaults)
  return { ctx, controller }
}

describe('SessionController subagent catalog', () => {
  it('pushes complete catalog values through the shared control stream', async () => {
    const { ctx, controller } = await bench()
    const signal = new AbortController()
    const stream = controller.control(signal.signal)[Symbol.asyncIterator]()
    try {
      await stream.next()
      const parent = await liveSession(ctx, { id: PARENT, meta: { createdAt: 7, cwd: '/workspace' } })
      parent.append('subagent/catalog', {
        version: 0, childId: CHILD, childCreatedAt: 8, mode: 'continuable', label: 'worker',
      })
      let frame = await stream.next()
      let catalog = frame.done || frame.value.type !== 'projection'
        ? undefined : frame.value.changes.find(change => change.key === 'subagentCatalog')?.val
      while (!frame.done && !(Array.isArray(catalog) && catalog.length === 1)) {
        frame = await stream.next()
        catalog = frame.done || frame.value.type !== 'projection'
          ? undefined : frame.value.changes.find(change => change.key === 'subagentCatalog')?.val
      }
      expect(frame.value).toMatchObject({ type: 'projection', sessionId: PARENT })
      expect(catalog).toMatchObject([{ id: CHILD, createdAt: 8, mode: 'continuable', label: 'worker' }])
    } finally {
      signal.abort()
      await stream.return?.()
    }
  })

  it.each([false, true])('reads an uncached parent catalog without loading an Agent (explicit current format: %s)', async (withFormat) => {
    const { ctx, controller } = await bench()
    const stored = await ctx.sessionPersistence.stat(PARENT)
    if (stored === undefined) throw new Error('parent fixture is missing')
    const stat = vi.spyOn(ctx.sessionPersistence, 'stat').mockResolvedValueOnce(withFormat
      ? { ...stored, formatStatus: 'current' }
      : stored)
    const observe = vi.spyOn(ctx.sessionQuery, 'observeSession')
    const open = vi.spyOn(ctx.sessionPersistence, 'open')
    const resume = vi.spyOn(ctx.agents, 'resume').mockRejectedValue(new Error('unexpected Agent resume'))
    const signal = new AbortController().signal

    await expect(controller.projections({ sessionId: PARENT }, signal)).resolves.toMatchObject({
      kind: 'sequenced', values: { subagentCatalog: [{ id: CHILD, mode: 'continuable', label: 'worker' }] },
    })
    expect(stat).toHaveBeenCalledWith(PARENT, { signal })
    expect(observe).toHaveBeenCalledWith(PARENT, { signal, projectionMode: 'all' })
    expect(open).toHaveBeenCalledWith(PARENT, 'read', { signal })
    expect(resume).not.toHaveBeenCalled()
    expect(ctx.sessions.get(PARENT)).toBeUndefined()
    expect(ctx.agents.get(PARENT)).toBeUndefined()
  })

  it('uses disk migration status instead of the normalized header version to defer a cold catalog read', async () => {
    const { ctx, controller } = await bench()
    const stored = await ctx.sessionPersistence.stat(PARENT)
    if (stored === undefined) throw new Error('parent fixture is missing')
    vi.spyOn(ctx.sessionPersistence, 'stat').mockResolvedValueOnce({
      ...stored,
      formatStatus: 'migration-required',
    })
    const observe = vi.spyOn(ctx.sessionQuery, 'observeSession')
    const open = vi.spyOn(ctx.sessionPersistence, 'open')

    expect(stored.header.version).toBe(SESSION_FORMAT_VERSION)
    await expect(controller.projections({ sessionId: PARENT }, new AbortController().signal))
      .resolves.toEqual({ kind: 'migration-required', values: {} })

    expect(observe).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
    expect(ctx.sessions.get(PARENT)).toBeUndefined()
    expect(ctx.agents.get(PARENT)).toBeUndefined()
  })

  it('serves a live parent from its maintained registry state without folding its log', async () => {
    const { ctx, controller } = await bench()
    const parent = await liveSession(ctx, { id: PARENT, meta: { createdAt: 7, cwd: '/workspace' } })
    parent.append('turn/start', { turn: 1 })
    parent.append('subagent/catalog', {
      version: 0,
      childId: CHILD,
      childCreatedAt: 8,
      mode: 'one-shot',
      label: 'live worker',
    })
    const snapshot = vi.spyOn(ctx.sessionProjections, 'snapshot')
    const hydrate = vi.spyOn(ctx.sessionProjections, 'hydrate')

    const result = await controller.projections({ sessionId: PARENT }, new AbortController().signal)
    expect(result).toMatchObject({ kind: 'sequenced', values: { subagentCatalog: [{
      id: CHILD,
      mode: 'one-shot',
      label: 'live worker',
    }] } })
    expect(snapshot).toHaveBeenCalledWith(parent)
    expect(hydrate).not.toHaveBeenCalled()
  })

  it('reports Agent availability through Session summaries independently of projections', async () => {
    const { ctx, controller } = await bench()
    const parent = await liveSession(ctx, { id: PARENT, meta: { createdAt: 1, cwd: '/workspace' } })
    parent.append('subagent/catalog', {
      version: 0, childId: CHILD, childCreatedAt: 8, mode: 'one-shot',
    })
    const summaries: boolean[] = []
    ctx.on('api-session/added', (summary) => { summaries.push(summary.agentAvailable) })
    const dispose = ctx.agents.register({ id: PARENT, session: parent, status: 'idle', ctx } as Agent)
    await dispose
    expect(summaries).toEqual([true])
    const available = await controller.list({}, new AbortController().signal)
    expect(available.items.find(item => item.sessionId === PARENT)?.agentAvailable).toBe(true)
    await dispose()
    expect(summaries).toEqual([true, false])
    const unavailable = await controller.list({}, new AbortController().signal)
    expect(unavailable.items.find(item => item.sessionId === PARENT)?.agentAvailable).toBe(false)
    const result = await controller.projections({ sessionId: PARENT }, new AbortController().signal)
    expect(result).toMatchObject({ kind: 'sequenced', asOfSeq: 0, values: { subagentCatalog: [{ id: CHILD, createdAt: 8, mode: 'one-shot' }] } })
  })

  it('does not republish a Session when its Agent outlives the Session registration', async () => {
    const { ctx } = await bench()
    // Entering without announce() is the lifecycle precondition under test: only a published Session can notify the catalog.
    const fixtures = ctx.isolate('sessionData')
    await fixtures.plugin(MemorySessionDataService)
    const provider = fixtures.get('sessionData')
    if (provider === undefined) throw new Error('Memory provider was not mounted')
    const id = brandString<SessionId>('detached')
    const data = await provider.create(buildSessionHeader(id, { cwd: '/workspace' }))
    const session = prepareStoredSession(ctx, data, { mode: 'create' })
    await data.flush()
    const detach = ctx.sessions.enter(session)
    let entered = true
    try {
      const disposeAgent = ctx.agents.register({ id: session.id, session, status: 'idle', ctx } as Agent)
      await disposeAgent
      const added = vi.fn()
      ctx.on('api-session/added', added)
      detach()
      entered = false
      await disposeAgent()
      expect(added).not.toHaveBeenCalled()
    } finally {
      if (entered) detach()
      await data.close()
    }
  })

  it('reads registered projections without a subagent provider or catalog key', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await installSessionReadTestServices(ctx)
    const controller = await createSessionTestController(ctx, defaults)
    const session = await createLiveSession(ctx, { id: PARENT, meta: { cwd: '/workspace' } })
    const expected = ctx.sessionProjections.snapshot(session)
    expect(expected.values.subagentCatalog).toBeUndefined()
    await expect(controller.projections({ sessionId: PARENT }, new AbortController().signal))
      .resolves.toEqual({ kind: 'sequenced', ...expected })
    expect(ctx.agents.get(PARENT)).toBeUndefined()
  })

  it('validates the parent id and keeps not-found distinct from cancellation', async () => {
    const { controller } = await bench()
    const signal = new AbortController().signal
    await expect(controller.projections({ sessionId: brandString<SessionId>('') }, signal)).rejects.toMatchObject({
      code: 'gateway/bad-request',
    })
    await expect(controller.projections({ sessionId: brandString<SessionId>('missing') }, signal)).resolves.toEqual(null)
    const aborted = new AbortController()
    aborted.abort()
    await expect(controller.projections({ sessionId: PARENT }, aborted.signal)).rejects.toMatchObject({
      code: 'gateway/cancelled',
    })
  })

  it('reports a live snapshot failure without falling back to stored metadata', async () => {
    const { ctx, controller } = await bench()
    const parent = await liveSession(ctx, { id: PARENT, meta: { cwd: '/workspace' } })
    const failure = new Error('projection snapshot failed')
    const snapshot = vi.spyOn(ctx.sessionProjections, 'snapshot').mockImplementationOnce(() => {
      throw failure
    })
    const stat = vi.spyOn(ctx.sessionPersistence, 'stat')
    await expect(controller.projections({ sessionId: PARENT }, new AbortController().signal)).rejects.toMatchObject({
      code: 'gateway/internal',
      cause: failure,
    })
    expect(snapshot).toHaveBeenCalledWith(parent)
    expect(stat).not.toHaveBeenCalled()
  })
})
