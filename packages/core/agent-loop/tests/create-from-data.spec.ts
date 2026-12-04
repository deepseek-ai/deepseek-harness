/** Agent creation from handed-over SessionData: markers, write timing, announcement source, and data ownership. */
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

async function loop(persistent = false): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  if (persistent) {
    const root = await mkdtemp(join(tmpdir(), 'dsh-create-from-data-'))
    roots.push(root)
    await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  }
  await ctx.plugin(AgentLoop, { agents: [] })
  return ctx
}

/** Record data writes and the lifecycle notifications in one order. */
function recordOrder(ctx: Context, data: SessionData): string[] {
  const order: string[] = []
  const flush = data.flush.bind(data)
  vi.spyOn(data, 'flush').mockImplementation(async () => {
    order.push(`flush@${data.seq}`)
    await flush()
  })
  ctx.on('session/created', (session) => { if (session.id === data.header.id) order.push('session/created') })
  ctx.on('agent/created', ({ agent, source }) => { if (agent.id === data.header.id) order.push(`agent/created:${source}`) })
  return order
}

describe('AgentLoop.createFromData', () => {
  it('stores a new seed and its marker before publication and announces startup', async () => {
    const ctx = await loop()
    const data = await ctx.sessionData.create(buildSessionHeader(id('created')), { seed: completedTurn() })
    const order = recordOrder(ctx, data)
    const handle = await ctx.agents.createFromData(data, { mode: 'create' })
    expect(handle.agent.session.snapshotEvents().map(event => event.type)).toEqual(['turn/start', 'turn/end', 'session/end-seed'])
    expect(order).toEqual(['flush@3', 'session/created', 'agent/created:startup'])
    await handle.dispose()
  })

  it('stores the resume marker before initialization and announces resume', async () => {
    const ctx = await loop(true)
    const stored = await ctx.sessionData.create(buildSessionHeader(id('restored')), { seed: completedTurn() })
    await stored.flush()
    await stored.close()
    const data = await ctx.sessionData.open(id('restored'), { mode: 'write' })
    const order = recordOrder(ctx, data)
    const handle = await ctx.agents.createFromData(data, { mode: 'restore', agentOptions: {} })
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

  it('closes the data and keeps the construction failure when the identity is taken', async () => {
    const ctx = await loop()
    await createLiveSession(ctx, { id: id('taken') })
    const data = await ctx.sessionData.create(buildSessionHeader(id('taken')))
    const close = vi.spyOn(data, 'close').mockRejectedValue(new Error('close failed'))
    await expect(ctx.agents.createFromData(data, { mode: 'create' })).rejects.toThrow('session "taken" already exists')
    expect(close).toHaveBeenCalledOnce()
  })

  it.each(['create', 'createAgent', 'resume'] as const)('keeps a %s preparation failure when closing acquired data also fails', async (entry) => {
    const ctx = await loop(true)
    const sessionId = id(`failed-${entry}`)
    const data = await ctx.sessionData.create(buildSessionHeader(sessionId))
    const release = data.close.bind(data)
    const failure = new Error('preparation failed')
    vi.spyOn(ctx.sessions, 'prepare').mockImplementation(() => { throw failure })
    vi.spyOn(ctx.sessionData, 'create').mockResolvedValue(data)
    vi.spyOn(ctx.sessionData, 'open').mockResolvedValue(data)
    const close = vi.spyOn(data, 'close').mockRejectedValue(new Error('close failed'))
    try {
      let start: () => Promise<unknown>
      if (entry === 'create') start = () => ctx.agentLoop.create(sessionId)
      else if (entry === 'createAgent') start = () => ctx.agents.create({ sessionId })
      else start = () => ctx.agents.resume({ resumeSessionId: sessionId })
      const pending = start()
      await expect(pending).rejects.toBe(failure)
      expect(close).toHaveBeenCalledOnce()
      expect(ctx.sessions.get(sessionId)).toBeUndefined()
    } finally {
      close.mockRestore()
      await release()
    }
  })

  it.each([
    ['an Error reason', new Error('stopped'), 'stopped'],
    ['another reason', 'stopped', 'agent "aborted-%s" creation aborted'],
  ] as const)('rejects an already cancelled creation with %s and closes the data', async (_label, reason, message) => {
    const ctx = await loop()
    const sessionId = id(`aborted-${typeof reason}`)
    const data = await ctx.sessionData.create(buildSessionHeader(sessionId))
    const close = vi.spyOn(data, 'close')
    await expect(ctx.agents.createFromData(data, { mode: 'create', signal: AbortSignal.abort(reason) }))
      .rejects.toThrow(message.replace('%s', typeof reason))
    expect(close).toHaveBeenCalled()
    expect(ctx.sessions.get(sessionId)).toBeUndefined()
  })

  it('stores no resume marker for an already cancelled restore and closes the data', async () => {
    const ctx = await loop(true)
    const stored = await ctx.sessionData.create(buildSessionHeader(id('restore-aborted')), { seed: completedTurn() })
    await stored.flush()
    await stored.close()
    const data = await ctx.sessionData.open(id('restore-aborted'), { mode: 'write' })
    const flush = vi.spyOn(data, 'flush')
    const close = vi.spyOn(data, 'close')
    await expect(ctx.agents.createFromData(data, { mode: 'restore', signal: AbortSignal.abort(new Error('stopped')) }))
      .rejects.toThrow('stopped')
    expect(flush).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledOnce()
    expect(data.seq).toBe(3)
    expect(data.snapshotEvents().at(-1)).toMatchObject({ type: 'session/end-seed', data: {} })
    expect(ctx.sessions.get(id('restore-aborted'))).toBeUndefined()
    const reader = await ctx.sessionPersistence.open(id('restore-aborted'), 'read')
    try {
      expect((await reader.read()).events).toEqual(completedTurn())
    } finally {
      await reader.close()
    }
  })
})

describe('AgentLoop.createAgent', () => {
  it('snapshots session id and metadata before deferred creation', async () => {
    const ctx = await loop()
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
