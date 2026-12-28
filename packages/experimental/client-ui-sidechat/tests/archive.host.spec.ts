/**
 * `sidechat.archiveUnused`: archives a side conversation when its post-fork Host log contains no usage event
 * (`isSideUsageEvent`); preserves cold-restore `session/end-seed` markers, model changes, renames, and non-user
 * injections; and refuses non-side or missing Sessions.
 */
import { Context, Service, type Fiber } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { buildForkSeed, SessionLogOffset, type Session, type SessionEvent, type SessionId } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionQueryEngine, { SessionQueryError } from '@deepseek-ai/dsh-session-query'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import { WorkspaceActiveSessionError, WorkspaceUnknownSessionError } from '@deepseek-ai/dsh-workspace'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import SidechatController from '../src/index.ts'

const sid = (id: string): SessionId => brandString<SessionId>(id)
const userPrompt = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
const systemInjection = (text: string) => createUserMessage({
  content: [{ type: 'text', text }],
  source: { kind: 'system' } as never,
})

class PointSessionQuery extends SessionQueryEngine {
  init(): Promise<void> {
    return this[Service.init]()
  }

  override searchSessions(): Promise<never> {
    return Promise.reject(new Error('unused in point query tests'))
  }

  override searchEvents(): Promise<never> {
    return Promise.reject(new Error('unused in point query tests'))
  }
}

async function createArchiveHarness() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt)
  await new PointSessionQuery(ctx).init()
  const archived: SessionId[] = []
  const archiveSession = vi.fn((sessionId: SessionId) => {
    if (!archived.includes(sessionId)) archived.push(sessionId)
    return Promise.resolve()
  })
  ctx.provide('workspaceRegistry', {
    list: () => [],
    archivedSessionIds: archived,
    archiveSession,
  } as never)
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'p', model: 'm', reasoningEffort: undefined }),
  } as never)
  ctx.provide('sessionController', {
    resolveAgent: () => Promise.resolve({ error: new Error('not resumable') }),
  } as never)
  const sidechatFiber: Fiber = ctx.plugin(SidechatController)
  await sidechatFiber.await()
  return { ctx, sidechatFiber, archived, archiveSession }
}

async function seedSideSession(ctx: Context, id: string): Promise<Session> {
  const parent = await createLiveSession(ctx, { id: sid(`${id}-parent`) })
  parent.append('turn/start', { turn: 1 })
  parent.append('user/message', userPrompt('parent prompt'), { surfaceOp: 'append' })
  const boundary = parent.snapshotEvents().at(-1)!.seq
  const seed = buildForkSeed(parent.snapshotEvents(), boundary)
  const child = await createLiveSession(ctx, {
    id: sid(id),
    seed,
    inheritedEventCount: SessionLogOffset(boundary + 1),
    meta: {
      isSeeded: true,
      origin: 'side',
      parentSession: parent.id,
    },
  })
  child.append('session/title', { title: 'Side conversation', messageSeqs: [], source: { kind: 'user' } })
  return child
}

describe('SidechatController.archiveUnused', () => {
  it('waits for an admitted archive before completing unload', async () => {
    const h = await createArchiveHarness()
    const child = await seedSideSession(h.ctx, 'archive-on-unload')
    const started = Promise.withResolvers<undefined>()
    const archive = Promise.withResolvers<undefined>()
    h.archiveSession.mockImplementationOnce(() => {
      started.resolve(undefined)
      return archive.promise
    })
    const result = h.ctx.sidechat.archiveUnused({ sessionId: child.id })
    await started.promise
    const order: string[] = []
    const unloading = h.sidechatFiber.dispose().then(() => order.push('unloaded'))
    await new Promise<void>(resolve => setImmediate(resolve))
    order.push('release archive')
    archive.resolve(undefined)
    await expect(result).resolves.toEqual({ archived: true })
    await unloading
    expect(order).toEqual(['release archive', 'unloaded'])
  })

  it('archives an unused side conversation even after cold-restore end-seed markers, model changes, renames, and system injections', async () => {
    const h = await createArchiveHarness()
    const child = await seedSideSession(h.ctx, 'unused-restored')
    child.append('model/selection', { provider: 'deepseek', model: 'deepseek-reasoner' })
    child.append('session/title', { title: 'Renamed note', messageSeqs: [], source: { kind: 'user' } })
    child.append('agent/inbox/spliced', {
      target: 'next-step',
      start: 0,
      inserted: [systemInjection('startup note')],
    })
    // Simulates `session-store` `mode === 'restore'` when waking a cold side conversation.
    child.append('session/end-seed', {})

    await expect(h.ctx.sidechat.archiveUnused({ sessionId: child.id })).resolves.toEqual({ archived: true })
    expect(h.archiveSession).toHaveBeenCalledExactlyOnceWith(child.id)
    // Repeating on an already archived conversation is an idempotent no-op.
    await expect(h.ctx.sidechat.archiveUnused({ sessionId: child.id })).resolves.toEqual({ archived: false })
    expect(h.archiveSession).toHaveBeenCalledOnce()
  })

  it.each([
    ['post-fork turn/start', (session: Session) => { session.append('turn/start', { turn: 2 }) }],
    ['post-fork user/message', (session: Session) => {
      session.append('user/message', userPrompt('hi'), { surfaceOp: 'append' })
    }],
    ['post-fork command/run', (session: Session) => {
      const commandId = brandString<SessionEvent<'command/run'>['data']['commandId']>('cmd-1')
      session.append('command/run', {
        commandId,
        name: 'plan',
        args: '',
        source: { kind: 'user' },
      })
    }],
    ['post-fork compaction/start', (session: Session) => {
      const compactionId = brandString<SessionEvent<'compaction/start'>['data']['compactionId']>('cmp-1')
      session.append('compaction/start', { compactionId, turn: 1 })
    }],
    ['post-fork user inbox splice', (session: Session) => {
      session.append('agent/inbox/spliced', {
        target: 'next-turn',
        start: 0,
        inserted: [userPrompt('queued')],
      })
    }],
  ] as const)('preserves a side conversation with %s', async (_label, mutate) => {
    const h = await createArchiveHarness()
    const child = await seedSideSession(h.ctx, 'used-side')
    mutate(child)
    await expect(h.ctx.sidechat.archiveUnused({ sessionId: child.id })).resolves.toEqual({ archived: false })
    expect(h.archiveSession).not.toHaveBeenCalled()
  })

  it('skips unseeded or truncated side logs without archiving', async () => {
    const h = await createArchiveHarness()
    const unseeded = await createLiveSession(h.ctx, { id: sid('unseeded-side'), meta: { origin: 'side' } })
    unseeded.append('session/title', { title: 'Side', messageSeqs: [], source: { kind: 'user' } })
    await expect(h.ctx.sidechat.archiveUnused({ sessionId: unseeded.id })).resolves.toEqual({ archived: false })

    const observeSpy = vi.spyOn(h.ctx.sessionQuery, 'observeSession').mockResolvedValueOnce({
      source: 'live',
      header: { id: sid('truncated'), origin: 'side' } as never,
      inheritedEventCount: SessionLogOffset(5),
      cursor: 2 as never,
      events: [],
      data: {} as never,
      retain() { return this },
      [Symbol.dispose]() {},
    })
    await expect(h.ctx.sidechat.archiveUnused({ sessionId: sid('truncated') })).resolves.toEqual({ archived: false })
    observeSpy.mockRestore()
    expect(h.archiveSession).not.toHaveBeenCalled()
  })

  it('maps missing Sessions, non-side origins, active-session refusals, unload, and read/archive errors', async () => {
    const h = await createArchiveHarness()

    await expect(h.ctx.sidechat.archiveUnused({ sessionId: sid('missing') })).rejects.toSatisfy(
      (err: unknown) => remoteErrorOf(err)?.code === 'session/not-found',
    )

    const ordinary = await createLiveSession(h.ctx, { id: sid('main-session') })
    await expect(h.ctx.sidechat.archiveUnused({ sessionId: ordinary.id })).rejects.toSatisfy(
      (err: unknown) => remoteErrorOf(err)?.code === 'gateway/bad-request',
    )

    vi.spyOn(h.ctx.sessionQuery, 'observeSession').mockRejectedValueOnce(
      new SessionQueryError('disk io failed', 'SESSION_QUERY_PERSISTENCE_FAILED'),
    )
    await expect(h.ctx.sidechat.archiveUnused({ sessionId: sid('io-err') })).rejects.toSatisfy(
      (err: unknown) => remoteErrorOf(err)?.code === 'gateway/internal',
    )

    vi.spyOn(h.ctx.sessionQuery, 'observeSession').mockResolvedValueOnce({
      source: 'live',
      header: { id: sid('read-fail'), origin: 'side' } as never,
      inheritedEventCount: SessionLogOffset(0),
      cursor: 0 as never,
      events: [],
      data: { readEvents: () => Promise.reject(new Error('corrupt slice')) } as never,
      retain() { return this },
      [Symbol.dispose]() {},
    })
    await expect(h.ctx.sidechat.archiveUnused({ sessionId: sid('read-fail') })).rejects.toSatisfy(
      (err: unknown) => remoteErrorOf(err)?.code === 'gateway/internal',
    )

    const child = await seedSideSession(h.ctx, 'race-child')
    h.archiveSession.mockRejectedValueOnce(new WorkspaceActiveSessionError(child.id, []))
    await expect(h.ctx.sidechat.archiveUnused({ sessionId: child.id })).resolves.toEqual({ archived: false })

    h.archiveSession.mockRejectedValueOnce(new WorkspaceUnknownSessionError(child.id, 'archive'))
    await expect(h.ctx.sidechat.archiveUnused({ sessionId: child.id })).rejects.toSatisfy(
      (err: unknown) => remoteErrorOf(err)?.code === 'session/not-found',
    )

    h.archiveSession.mockRejectedValueOnce(new Error('storage write failed'))
    await expect(h.ctx.sidechat.archiveUnused({ sessionId: child.id })).rejects.toSatisfy(
      (err: unknown) => remoteErrorOf(err)?.code === 'gateway/internal',
    )

    const sidechat = h.ctx.sidechat
    await h.sidechatFiber.dispose()
    await expect(sidechat.archiveUnused({ sessionId: child.id })).rejects.toSatisfy(
      (err: unknown) => remoteErrorOf(err)?.code === 'gateway/cancelled',
    )
  })
})
