/**
 * `sidechat.deleteUnused`: deletes a side conversation when its post-fork Host log contains no usage event
 * (`isSideUsageEvent`), treating cold-restore `session/end-seed` markers, model changes, renames, and non-user
 * injections as unused; leaves archived, held, or undeletable side conversations alone; and refuses non-side or
 * missing Sessions.
 */
import { Context, Service, type Fiber } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { buildForkSeed, SessionLogOffset, type Session, type SessionEvent, type SessionId } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { SessionAlreadyOwnedError } from '@deepseek-ai/dsh-session-persistence'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionQueryEngine, { SessionQueryError } from '@deepseek-ai/dsh-session-query'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import { WorkspaceSessionReleaseTimeoutError, WorkspaceUnknownSessionError } from '@deepseek-ai/dsh-workspace'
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

async function createDeleteHarness(options: { canDelete?: boolean } = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt)
  await new PointSessionQuery(ctx).init()
  const archived: SessionId[] = []
  const deleted: SessionId[] = []
  // Runs while the deletion releases holders and takes write locks, between the first check and the precondition.
  const waiting = { run: (): void => {} }
  const deleteSession = vi.fn(async (sessionId: SessionId, options: { precondition?: () => Promise<boolean> } = {}) => {
    if (deleted.includes(sessionId)) throw new WorkspaceUnknownSessionError(sessionId, 'delete')
    waiting.run()
    if (options.precondition !== undefined && !(await options.precondition())) return []
    deleted.push(sessionId)
    return [sessionId]
  })
  ctx.provide('workspaceRegistry', {
    list: () => [],
    archivedSessionIds: archived,
    canDeleteSessions: options.canDelete ?? true,
    deleteSession,
  } as never)
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'p', model: 'm', reasoningEffort: undefined }),
  } as never)
  ctx.provide('sessionController', {
    resolveAgent: () => Promise.resolve({ error: new Error('not resumable') }),
  } as never)
  const sidechatFiber: Fiber = ctx.plugin(SidechatController)
  await sidechatFiber.await()
  return { ctx, sidechatFiber, archived, deleteSession, waiting }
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

describe('SidechatController.deleteUnused', () => {
  it('waits for an admitted deletion before completing unload', async () => {
    const h = await createDeleteHarness()
    const child = await seedSideSession(h.ctx, 'delete-on-unload')
    const started = Promise.withResolvers<undefined>()
    const deletion = Promise.withResolvers<undefined>()
    h.deleteSession.mockImplementationOnce(async (sessionId: SessionId) => {
      started.resolve(undefined)
      await deletion.promise
      return [sessionId]
    })
    const result = h.ctx.sidechat.deleteUnused({ sessionId: child.id })
    await started.promise
    const order: string[] = []
    const unloading = h.sidechatFiber.dispose().then(() => order.push('unloaded'))
    await new Promise<void>(resolve => setImmediate(resolve))
    order.push('release deletion')
    deletion.resolve(undefined)
    await expect(result).resolves.toEqual({ deleted: true })
    await unloading
    expect(order).toEqual(['release deletion', 'unloaded'])
  })

  it('deletes an unused side conversation even after cold-restore end-seed markers, model changes, renames, and system injections', async () => {
    const h = await createDeleteHarness()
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

    await expect(h.ctx.sidechat.deleteUnused({ sessionId: child.id })).resolves.toEqual({ deleted: true })
    expect(h.deleteSession).toHaveBeenCalledOnce()
    expect(h.deleteSession.mock.calls[0]?.[0]).toBe(child.id)
    expect(typeof h.deleteSession.mock.calls[0]?.[1]?.precondition).toBe('function')
    // A repeat reaches the registry, which no longer knows the deleted conversation.
    await expect(h.ctx.sidechat.deleteUnused({ sessionId: child.id })).rejects.toSatisfy(
      (err: unknown) => remoteErrorOf(err)?.code === 'session/not-found',
    )
  })

  it('leaves an unused side conversation alone when it is archived or the backend cannot delete Sessions', async () => {
    const h = await createDeleteHarness()
    const child = await seedSideSession(h.ctx, 'unused-archived')
    h.archived.push(child.id)
    await expect(h.ctx.sidechat.deleteUnused({ sessionId: child.id })).resolves.toEqual({ deleted: false })
    expect(h.deleteSession).not.toHaveBeenCalled()

    const undeletable = await createDeleteHarness({ canDelete: false })
    const other = await seedSideSession(undeletable.ctx, 'unused-undeletable')
    await expect(undeletable.ctx.sidechat.deleteUnused({ sessionId: other.id })).resolves.toEqual({ deleted: false })
    expect(undeletable.deleteSession).not.toHaveBeenCalled()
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
    const h = await createDeleteHarness()
    const child = await seedSideSession(h.ctx, 'used-side')
    mutate(child)
    await expect(h.ctx.sidechat.deleteUnused({ sessionId: child.id })).resolves.toEqual({ deleted: false })
    expect(h.deleteSession).not.toHaveBeenCalled()
  })

  it('keeps a side conversation that is used, archived, or busy by the time the registry records the deletion', async () => {
    const h = await createDeleteHarness()
    const used = await seedSideSession(h.ctx, 'used-while-waiting')
    h.waiting.run = () => { used.append('user/message', userPrompt('sent from another window'), { surfaceOp: 'append' }) }
    await expect(h.ctx.sidechat.deleteUnused({ sessionId: used.id })).resolves.toEqual({ deleted: false })

    const archived = await seedSideSession(h.ctx, 'archived-while-waiting')
    h.waiting.run = () => { h.archived.push(archived.id) }
    await expect(h.ctx.sidechat.deleteUnused({ sessionId: archived.id })).resolves.toEqual({ deleted: false })

    const busy = await seedSideSession(h.ctx, 'busy-while-waiting')
    h.waiting.run = () => {}
    h.ctx.on('workspace/session-activity', ({ sessionId }, next) =>
      sessionId === busy.id ? Promise.resolve([{ kind: 'turn' as never }]) : next())
    await expect(h.ctx.sidechat.deleteUnused({ sessionId: busy.id })).resolves.toEqual({ deleted: false })
    expect(h.deleteSession).toHaveBeenCalledTimes(3)
  })

  it('skips unseeded or truncated side logs without deleting', async () => {
    const h = await createDeleteHarness()
    const unseeded = await createLiveSession(h.ctx, { id: sid('unseeded-side'), meta: { origin: 'side' } })
    unseeded.append('session/title', { title: 'Side', messageSeqs: [], source: { kind: 'user' } })
    await expect(h.ctx.sidechat.deleteUnused({ sessionId: unseeded.id })).resolves.toEqual({ deleted: false })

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
    await expect(h.ctx.sidechat.deleteUnused({ sessionId: sid('truncated') })).resolves.toEqual({ deleted: false })
    observeSpy.mockRestore()
    expect(h.deleteSession).not.toHaveBeenCalled()
  })

  it('maps missing Sessions, non-side origins, held Sessions, unload, and read/delete errors', async () => {
    const h = await createDeleteHarness()

    await expect(h.ctx.sidechat.deleteUnused({ sessionId: sid('missing') })).rejects.toSatisfy(
      (err: unknown) => remoteErrorOf(err)?.code === 'session/not-found',
    )

    const ordinary = await createLiveSession(h.ctx, { id: sid('main-session') })
    await expect(h.ctx.sidechat.deleteUnused({ sessionId: ordinary.id })).rejects.toSatisfy(
      (err: unknown) => remoteErrorOf(err)?.code === 'gateway/bad-request',
    )

    vi.spyOn(h.ctx.sessionQuery, 'observeSession').mockRejectedValueOnce(
      new SessionQueryError('disk io failed', 'SESSION_QUERY_PERSISTENCE_FAILED'),
    )
    await expect(h.ctx.sidechat.deleteUnused({ sessionId: sid('io-err') })).rejects.toSatisfy(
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
    await expect(h.ctx.sidechat.deleteUnused({ sessionId: sid('read-fail') })).rejects.toSatisfy(
      (err: unknown) => remoteErrorOf(err)?.code === 'gateway/internal',
    )

    const child = await seedSideSession(h.ctx, 'race-child')
    // A failed log read inside the registry's precondition rejects with its own Remote error.
    h.waiting.run = () => {
      vi.spyOn(h.ctx.sessionQuery, 'observeSession').mockRejectedValueOnce(
        new SessionQueryError('disk io failed', 'SESSION_QUERY_PERSISTENCE_FAILED'),
      )
    }
    await expect(h.ctx.sidechat.deleteUnused({ sessionId: child.id })).rejects.toSatisfy(
      (err: unknown) => remoteErrorOf(err)?.code === 'gateway/internal',
    )
    h.waiting.run = () => {}
    h.deleteSession.mockRejectedValueOnce(new SessionAlreadyOwnedError(child.id))
    await expect(h.ctx.sidechat.deleteUnused({ sessionId: child.id })).resolves.toEqual({ deleted: false })
    h.deleteSession.mockRejectedValueOnce(new WorkspaceSessionReleaseTimeoutError(child.id, [child.id], 3000))
    await expect(h.ctx.sidechat.deleteUnused({ sessionId: child.id })).resolves.toEqual({ deleted: false })

    h.deleteSession.mockRejectedValueOnce(new WorkspaceUnknownSessionError(child.id, 'delete'))
    await expect(h.ctx.sidechat.deleteUnused({ sessionId: child.id })).rejects.toSatisfy(
      (err: unknown) => remoteErrorOf(err)?.code === 'session/not-found',
    )

    h.deleteSession.mockRejectedValueOnce(new Error('storage write failed'))
    await expect(h.ctx.sidechat.deleteUnused({ sessionId: child.id })).rejects.toSatisfy(
      (err: unknown) => remoteErrorOf(err)?.code === 'gateway/internal',
    )

    const sidechat = h.ctx.sidechat
    await h.sidechatFiber.dispose()
    await expect(sidechat.deleteUnused({ sessionId: child.id })).rejects.toSatisfy(
      (err: unknown) => remoteErrorOf(err)?.code === 'gateway/cancelled',
    )
  })
})
