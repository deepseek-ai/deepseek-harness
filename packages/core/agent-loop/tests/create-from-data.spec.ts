/** Agent startup, Session data acquisition, cancellation and publication order. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createLiveSession, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { buildSessionHeader, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionData } from '@deepseek-ai/dsh-session-data'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { afterEach, describe, expect, it, vi } from 'vitest'

const id = (raw: string): SessionId => brandString<SessionId>(raw)
const contexts: Context[] = []
const roots: string[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

function completedTurn(): SessionEvent[] {
  return [
    { type: 'turn/start', seq: SessionSeq(0), time: 0, data: { turn: 1 } },
    { type: 'turn/end', seq: SessionSeq(1), time: 1, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
}

async function loop(persistent = false) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  if (persistent) {
    const root = await mkdtemp(join(tmpdir(), 'dsh-create-from-data-'))
    roots.push(root)
    await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  }
  const factory = await ctx.plugin(AgentLoop, {})
  return { ctx, factory }
}

/** Record data writes and the lifecycle notifications in one order. */
function recordOrder(ctx: Context) {
  const order: string[] = []
  ctx.on('session/created', () => { order.push('session/created') })
  ctx.on('agent/created', ({ source }) => { order.push(`agent/created:${source}`) })
  const observe = (data: SessionData): SessionData => {
    const flush = data.flush.bind(data)
    vi.spyOn(data, 'flush').mockImplementation(async () => {
      order.push(`flush@${data.seq}`)
      await flush()
    })
    return data
  }
  return { order, observe }
}

describe('Agent startup from Session data', () => {
  it('stores a new seed and its marker before publication and announces startup', async () => {
    const { ctx } = await loop()
    const { order, observe } = recordOrder(ctx)
    const data = await ctx.sessionData.create(id('created'), undefined, { seed: completedTurn() })
    const handle = await ctx.agents.createFromData(observe(data))
    expect(handle.agent.session.snapshotEvents().map(event => event.type)).toEqual(['turn/start', 'turn/end', 'session/end-seed'])
    expect(order).toEqual(['flush@3', 'session/created', 'agent/created:startup'])
    await handle.dispose()
  })

  it('announces a fork as startup with one inherited marker', async () => {
    const { ctx } = await loop(true)
    const parent = await ctx.agents.create()
    parent.agent.session.append('turn/start', { turn: 1 })
    parent.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const { order, observe } = recordOrder(ctx)
    const data = await parent.agent.session.readonlyView().fork(id('forked'), { at: SessionSeq(1) })
    const child = await ctx.agents.createFromData(observe(data))
    expect(order).toEqual(['flush@3', 'session/created', 'agent/created:startup'])
    expect(child.agent.session.snapshotEvents().slice(2)).toMatchObject([{ type: 'session/end-seed', data: { inherited: true } }])
    await child.dispose()
    await parent.dispose()
  })

  it('stores the resume marker before initialization and announces resume', async () => {
    const { ctx } = await loop(true)
    const stored = await ctx.sessionData.create(buildSessionHeader(id('restored')), { seed: completedTurn() })
    await stored.flush()
    await stored.close()
    const { order, observe } = recordOrder(ctx)
    const open = ctx.sessionData.open.bind(ctx.sessionData)
    vi.spyOn(ctx.sessionData, 'open').mockImplementationOnce(() => open(id('restored'), { mode: 'write' }).then(observe))
    const handle = await ctx.agents.resume({ resumeSessionId: id('restored') })
    expect(handle.agent.session.snapshotEvents().map(event => event.type)).toEqual(['turn/start', 'turn/end', 'session/end-seed'])
    expect(order.slice(0, 2)).toEqual(['flush@3', 'flush@3'])
    expect(order.slice(2)).toEqual(['session/created', 'agent/created:resume'])
    await handle.dispose()
    const reader = await ctx.sessionPersistence.open(id('restored'), 'read')
    try {
      expect((await reader.read()).events.map(event => event.type)).toEqual(['turn/start', 'turn/end', 'session/end-seed'])
    } finally {
      await reader.close()
    }
  })

  it('closes the writer rejected for legacy restore before retrying by ID', async () => {
    const { ctx } = await loop(true)
    const sessionId = id('legacy-restore')
    const stored = await ctx.sessionData.create(sessionId, {}, { seed: completedTurn() })
    await stored.flush()
    await stored.close()
    const data = await ctx.sessionData.open(sessionId, { mode: 'write' })
    const close = vi.spyOn(data, 'close')
    const { order } = recordOrder(ctx)
    const legacy = { mode: 'restore', signal: new AbortController().signal }

    const message: unknown = expect.stringContaining('ctx.agents.resume')
    await expect(ctx.agents.createFromData(data, legacy)).rejects.toMatchObject({ code: 'AGENT_INVALID_OPTIONS', message })
    expect(order).toEqual([])
    expect(close).toHaveBeenCalledOnce()
    const handle = await ctx.agents.resume({ resumeSessionId: sessionId })
    expect(order).toEqual(['session/created', 'agent/created:resume'])
    expect(handle.agent.session.snapshotEvents().map(event => event.type)).toEqual(['turn/start', 'turn/end', 'session/end-seed'])
    await handle.dispose()
  })

  it('reports a synchronous close failure without masking an identity conflict', async () => {
    const { ctx } = await loop()
    await createLiveSession(ctx, { id: id('taken') })
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    const close = vi.fn(() => { throw new Error('close failed') })
    const data = await ctx.sessionData.create(id('taken'))
    vi.spyOn(data, 'close').mockImplementation(close)
    await expect(ctx.agents.createFromData(data)).rejects.toThrow('session "taken" already exists')
    expect(close).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/"taken".*close failed/))
  })

  it.each(['agentLoop.create', 'agents.create', 'agents.resume'] as const)('keeps a %s preparation failure when closing acquired data also fails', async (entry) => {
    const { ctx } = await loop(true)
    const sessionId = id(`failed-${entry}`)
    const data = await ctx.sessionData.create(buildSessionHeader(sessionId))
    const release = data.close.bind(data)
    const failure = new Error('preparation failed')
    vi.spyOn(ctx.sessions, 'prepare').mockImplementation(() => { throw failure })
    vi.spyOn(ctx.sessionData, 'create').mockResolvedValue(data)
    vi.spyOn(ctx.sessionData, 'open').mockResolvedValue(data)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    const close = vi.spyOn(data, 'close').mockRejectedValue(new Error('close failed'))
    try {
      let start: () => Promise<unknown>
      if (entry === 'agentLoop.create') start = () => ctx.agentLoop.create(sessionId)
      else if (entry === 'agents.create') start = () => ctx.agents.create({ sessionId })
      else start = () => ctx.agents.resume({ resumeSessionId: sessionId })
      const pending = start()
      await expect(pending).rejects.toBe(failure)
      expect(close).toHaveBeenCalledOnce()
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`"${sessionId}"`))
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('close failed'))
      expect(ctx.sessions.get(sessionId)).toBeUndefined()
    } finally {
      close.mockRestore()
      await release()
    }
  })

  it('waits for the supplied writer to close when startup is already cancelled', async () => {
    const { ctx } = await loop()
    const data = await ctx.sessionData.create(id('cancelled'))
    const release = Promise.withResolvers<undefined>()
    const close = vi.spyOn(data, 'close').mockReturnValueOnce(release.promise)
    const prepare = vi.spyOn(ctx.sessions, 'prepare')
    const rejected = vi.fn()
    const result = ctx.agents.createFromData(data, { signal: AbortSignal.abort('stopped') }).catch(rejected)
    try {
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(close).toHaveBeenCalledOnce()
      expect(prepare).not.toHaveBeenCalled()
      expect(rejected).not.toHaveBeenCalled()
    } finally {
      release.resolve(undefined)
      await result
    }
    expect(rejected).toHaveBeenCalledWith(expect.objectContaining({ cause: 'stopped' }))
  })

  it('closes an acquired writer when the caller cancels during Session preparation', async () => {
    const { ctx } = await loop()
    const { order } = recordOrder(ctx)
    const caller = new AbortController()
    const reason = new Error('cancel before setup')
    const prepare = ctx.sessions.prepare.bind(ctx.sessions)
    const closed = vi.fn()
    vi.spyOn(ctx.sessions, 'prepare').mockImplementationOnce((data, options) => {
      const session = prepare(data, options)
      const close = data.close.bind(data)
      vi.spyOn(data, 'close').mockImplementation(async () => {
        await close()
        closed()
      })
      caller.abort(reason)
      return session
    })
    const data = await ctx.sessionData.create(id('prepared'))
    await expect(ctx.agents.createFromData(data, { signal: caller.signal })).rejects.toBe(reason)
    expect(closed).toHaveBeenCalledOnce()
    expect(order).toEqual([])
  })

  it.each(['caller', 'owner', 'factory'])('closes a late writer after %s cancellation of a pending create', async (source) => {
    const { ctx, factory } = await loop(true)
    const { order } = recordOrder(ctx)
    const sessionId = id('late-writer')
    const caller = new AbortController()
    const create = ctx.sessionPersistence.create.bind(ctx.sessionPersistence)
    const release = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<AbortSignal>()
    const closed = vi.fn()
    vi.spyOn(ctx.sessionPersistence, 'create').mockImplementationOnce(async (header, options) => {
      const handle = await create(header)
      const close = handle.close.bind(handle)
      vi.spyOn(handle, 'close').mockImplementation(async () => {
        await close()
        closed()
      })
      entered.resolve(options!.signal!)
      await release.promise
      return handle
    })
    let ownerCtx = ctx
    const owner = await ctx.plugin(Object.assign((inner: Context) => { ownerCtx = inner }, { inject: ['agents'] }))
    const starting = ownerCtx.agents.create({ sessionId, signal: caller.signal })
    const result = starting.catch((error: unknown) => error)
    try {
      const signal = await entered.promise
      if (source === 'owner') await owner.dispose()
      else if (source === 'factory') await factory.dispose()
      else caller.abort(new Error('caller left'))
      expect(await result).toBe(signal.reason)
      expect(signal.aborted).toBe(true)
      if (source === 'owner') expect(signal.reason).toMatchObject({ message: `agent "${sessionId}" setup aborted: owner disposed during setup` })
      expect(closed).not.toHaveBeenCalled()
    } finally {
      release.resolve(undefined)
    }
    await expect.poll(() => closed.mock.calls.length).toBe(1)
    expect(order).toEqual([])
    expect(ctx.sessions.get(sessionId)).toBeUndefined()
    expect(ctx.agents.get(sessionId)).toBeUndefined()
  })

  it('stores no resume marker when resume is cancelled before opening the data', async () => {
    const { ctx } = await loop(true)
    const stored = await ctx.sessionData.create(buildSessionHeader(id('restore-aborted')), { seed: completedTurn() })
    await stored.flush()
    await stored.close()
    const open = vi.spyOn(ctx.sessionData, 'open')
    await expect(ctx.agents.resume({ resumeSessionId: id('restore-aborted'), signal: AbortSignal.abort(new Error('stopped')) }))
      .rejects.toThrow('stopped')
    expect(open).not.toHaveBeenCalled()
    expect(ctx.sessions.get(id('restore-aborted'))).toBeUndefined()
    const reader = await ctx.sessionPersistence.open(id('restore-aborted'), 'read')
    try {
      expect((await reader.read()).events).toEqual(completedTurn())
    } finally {
      await reader.close()
    }
  })
})

describe('Fresh Agent startup', () => {
  it('publishes the generated identity after setup commits', async () => {
    const { ctx } = await loop()
    const order: string[] = []
    ctx.on('session/created', () => { order.push('session') })
    ctx.on('agent/created', ({ source }) => { order.push(source) })
    const handle = await ctx.agents.create({
      meta: { cwd: '/work' },
      setup(_ctx, agent) {
        expect(agent.session.header).toMatchObject({ id: agent.id, cwd: '/work' })
        expect(ctx.agents.get(agent.id)).toBeUndefined()
        order.push('setup')
        return { commit() { order.push('commit') } }
      },
    })
    expect(order).toEqual(['session', 'setup', 'commit', 'startup'])
    expect(ctx.agents.get(handle.agent.id)).toBe(handle.agent)
    await handle.dispose()
  })

  it('snapshots session id and metadata before deferred creation', async () => {
    const { ctx } = await loop()
    const options = {
      sessionId: id('snapshot-before'),
      meta: { cwd: '/before' },
      signal: new AbortController().signal,
    }
    const creating = ctx.agents.create(options)
    options.sessionId = id('snapshot-after')
    options.meta.cwd = '/after'
    const handle = await creating
    expect(handle.agent.id).toBe('snapshot-before')
    expect(handle.agent.session.header).toMatchObject({ id: 'snapshot-before', cwd: '/before' })
    expect(ctx.sessions.get(id('snapshot-after'))).toBeUndefined()
    await handle.dispose()
  })
})
