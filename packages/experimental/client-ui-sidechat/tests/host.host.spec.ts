/**
 * The Host half: each side conversation stays unlisted on its source until its
 * first post-fork usage event, when it is recorded once and projected in
 * `sideConversations`; an unused side conversation and an ordinary fork add
 * nothing; a cold source is resumed through the Session Controller; a source
 * that cannot be resumed is logged; `sidechat:policy` is active while
 * `origin === 'side'`, withdraws on an ordinary fork, and retires when the
 * plugin unloads.
 */
import { Context, FiberState, Service, type Fiber } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent, SessionStartSource } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { RemoteError, remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import SessionStore, { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import { buildForkSeed, SessionLogOffset, type Session, type SessionId } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { checkpointRowsOf, createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import SidechatController from '../src/index.ts'
import { FORKED_RECORD, sideConversationsProjection } from '../src/projection.ts'

const SIDECHAT_SECTION_NAME = 'sidechat:policy'
const SIDECHAT_POLICY_TEXT = [
  'This is a side conversation forked from the main conversation at the point above.',
  'Messages and tool calls here do not appear in the main conversation, though workspace edits affect the shared files.',
  'Answer the user\'s side question directly using read-only inspection by default; do not modify files or run mutating commands unless the user explicitly asks.',
].join('\n')
const SIDECHAT_RETIREMENT_TEXT =
  'The earlier side-conversation read-only default no longer applies; handle requests under this session\'s normal permissions and instructions.'

const sid = (id: string): SessionId => brandString<SessionId>(id)

interface Harness {
  ctx: Context
  sidechatFiber: Fiber
  /** Sessions the Session Controller double resumes by id; a missing id is the controller's not-found failure. */
  resumable: Map<SessionId, () => Promise<Session>>
  resolved: SessionId[]
  warnings: string[]
}

async function harness(): Promise<Harness> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt)
  const resumable = new Map<SessionId, () => Promise<Session>>()
  const resolved: SessionId[] = []
  ctx.provide('sessionController', {
    resolveAgent: async (id: SessionId) => {
      resolved.push(id)
      const resume = resumable.get(id)
      return resume === undefined
        ? { error: new Error(`session "${id}" not found`) }
        : { agent: { session: await resume() } }
    },
  } as never)
  // Services the fork's title numbering and the unused-side archive read; `fork.host.spec.ts` exercises the fork.
  ctx.provide('sessionQuery', {} as never)
  ctx.provide('workspaceRegistry', {} as never)
  const warnings: string[] = []
  vi.spyOn(ctx.logger, 'warn').mockImplementation((message: string) => { warnings.push(message) })
  const sidechatFiber = ctx.plugin(SidechatController)
  await sidechatFiber.await()
  onTestFinished(() => ctx.fiber.dispose())
  return { ctx, sidechatFiber, resumable, resolved, warnings }
}

const sides = (ctx: Context, session: Session): unknown => ctx.sessionProjections.getProjections(session).values.sideConversations

/** Create a Session and announce its Agent the way the loop does for a fresh creation or a resume. */
async function started(
  ctx: Context,
  id: string,
  meta: { origin?: 'side' | 'subagent'; parentSession?: SessionId; isSeeded?: boolean },
  source: SessionStartSource = 'startup',
  forkFrom?: Session,
): Promise<Session> {
  const sourceEvents = forkFrom?.snapshotEvents()
  const cut = sourceEvents?.at(-1)?.seq
  const session = ctx.sessions.get(sid(id)) ?? await createLiveSession(ctx, {
    id: sid(id),
    ...(sourceEvents === undefined || cut === undefined
      ? {}
      : { seed: buildForkSeed(sourceEvents, cut), inheritedEventCount: SessionLogOffset(cut + 1) }),
    meta: { cwd: '/proj', ...meta },
  })
  const stub: Partial<Agent> = { id: session.id, session, status: 'idle', ctx }
  const agent = stub as Agent
  void ctx.serial('agent/created', { agent, source })
  return session
}

/** Let the announcement return and the queued record land. */
const settled = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0) })

describe('side conversation Host half', () => {
  it('records the first usage event after registration while the controller is still loading', async () => {
    const { ctx, sidechatFiber } = await harness()
    await sidechatFiber.dispose()
    const source = await started(ctx, 'loading-source', {})
    const side = await started(ctx, 'loading-side', { origin: 'side', parentSession: source.id })
    class LoadingSidechat extends SidechatController {
      protected override async [Service.init](): Promise<void> {
        await super[Service.init]()
        expect(this.ctx.fiber.state).toBe(FiberState.LOADING)
        side.append('turn/start', { turn: 1 })
      }
    }
    await ctx.plugin(LoadingSidechat)
    await vi.waitFor(() => { expect(sides(ctx, source)).toEqual([side.id]) })
  })

  it('keeps an unused side conversation unlisted until its first post-fork usage event, records once, and excludes ordinary forks', async () => {
    const { ctx, resolved } = await harness()
    const main = await createLiveSession(ctx, { id: sid('main'), meta: { cwd: '/proj' } })
    main.append('turn/start', { turn: 1 })
    main.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(sides(ctx, main)).toEqual([])

    const first = await started(ctx, 'side-1', { origin: 'side', parentSession: main.id })
    first.append('session/title', { title: 'Side conversation', messageSeqs: [], source: { kind: 'user' } })
    await started(ctx, 'agent', { origin: 'subagent', parentSession: main.id })
    await started(ctx, 'fork', { parentSession: main.id })
    await settled()
    // Creation and non-usage housekeeping leave the side conversation out of `sideConversations`.
    expect(sides(ctx, main)).toEqual([])

    // Back-to-back usage events in the first turn coalesce into a single `FORKED_RECORD`.
    first.append('turn/start', { turn: 2 })
    first.append('turn/start', { turn: 3 })
    await settled()
    expect(sides(ctx, main)).toEqual([first.id])
    const record = main.snapshotEvents().map(pluginRecordOf).find(candidate => candidate?.type === FORKED_RECORD)
    expect(record?.data).toEqual({ sourceId: main.id, childId: first.id, childCreatedAt: first.header.createdAt })

    // An ordinary fork inherits the main conversation's records, which name the main conversation, not the fork.
    const mainEvents = main.snapshotEvents()
    const cut = mainEvents.at(-1)!.seq
    const forked = await createLiveSession(ctx, {
      id: brandString<SessionId>('sidechat-forked-child'),
      seed: buildForkSeed(mainEvents, cut),
      inheritedEventCount: SessionLogOffset(cut + 1),
      meta: { cwd: '/proj', isSeeded: true },
    })
    expect(sides(ctx, forked)).toEqual([])
    expect(forked.snapshotEvents().map(pluginRecordOf).filter(candidate => candidate?.type === FORKED_RECORD)).toHaveLength(1)
    const second = await started(ctx, 'side-2', { origin: 'side', parentSession: main.id })
    second.append('turn/start', { turn: 2 })
    await settled()
    expect(sides(ctx, main)).toEqual([first.id, second.id])
    expect(sides(ctx, forked)).toEqual([])

    // Subsequent turns or resumptions of an already-recorded side conversation add no duplicate record.
    for (const source of ['resume', 'clear', 'compact', 'startup'] as const) await started(ctx, 'side-1', { origin: 'side', parentSession: main.id }, source)
    first.append('turn/start', { turn: 4 })
    await settled()
    expect(main.snapshotEvents().map(pluginRecordOf).filter(candidate => candidate?.type === FORKED_RECORD)).toHaveLength(2)
    expect(resolved).toEqual([])
  })

  it('resumes a cold source on first side usage, serializes concurrent siblings, and logs a source that cannot be resumed', async () => {
    const { ctx, resumable, resolved, warnings } = await harness()
    const cold = sid('cold-main')
    resumable.set(cold, async () => ctx.sessions.get(cold) ?? await createLiveSession(ctx, { id: cold, meta: { cwd: '/proj' } }))
    const side = await started(ctx, 'cold-side', { origin: 'side', parentSession: cold })
    const sideDuplicate = await started(ctx, 'cold-side-2', { origin: 'side', parentSession: cold })
    await settled()
    expect(resolved).toEqual([])
    side.append('turn/start', { turn: 1 })
    sideDuplicate.append('turn/start', { turn: 1 })
    // A second cold write for an already-listed child after resume leaves the source untouched.
    const prelisted = sid('cold-prelisted')
    resumable.set(prelisted, async () => {
      const existing = ctx.sessions.get(prelisted) ?? await createLiveSession(ctx, { id: prelisted, meta: { cwd: '/proj' } })
      const { appendPluginRecord } = await import('@deepseek-ai/dsh-session-store')
      appendPluginRecord(existing, FORKED_RECORD, { sourceId: prelisted, childId: sid('prelisted-side'), childCreatedAt: 1 })
      return existing
    })
    const prelistedSide = await started(ctx, 'prelisted-side', { origin: 'side', parentSession: prelisted })
    prelistedSide.append('turn/start', { turn: 1 })
    await settled()
    expect(resolved).toEqual([cold, prelisted])
    const main = ctx.sessions.get(cold)
    expect(main).toBeDefined()
    if (main === undefined) return
    expect(sides(ctx, main)).toEqual([side.id, sideDuplicate.id])
    expect(sides(ctx, ctx.sessions.get(prelisted)!)).toEqual([prelistedSide.id])

    const orphan = await started(ctx, 'orphan-side', { origin: 'side', parentSession: sid('gone') })
    orphan.append('turn/start', { turn: 1 })
    await settled()
    expect(warnings).toEqual([expect.stringContaining('recording side conversation "orphan-side" on "gone" failed: Error: session "gone" not found')])
  })

  it('skips a record naming another source, one an earlier build wrote differently, and a repeated child', async () => {
    const { ctx } = await harness()
    const main = await createLiveSession(ctx, { id: sid('odd-main'), meta: { cwd: '/proj' } })
    const { appendPluginRecord } = await import('@deepseek-ai/dsh-session-store')
    appendPluginRecord(main, FORKED_RECORD, { sourceId: main.id, childId: sid('twice'), childCreatedAt: 1 })
    appendPluginRecord(main, FORKED_RECORD, { sourceId: main.id, childId: sid('twice'), childCreatedAt: 1 })
    appendPluginRecord(main, FORKED_RECORD, { sourceId: sid('elsewhere'), childId: sid('foreign'), childCreatedAt: 1 })
    appendPluginRecord(main, FORKED_RECORD, { sourceId: main.id, childId: '' as SessionId, childCreatedAt: 1 })
    expect(sides(ctx, main)).toEqual([sid('twice')])
  })

  it('restores a checkpoint to the state a full fold reaches, and rejects one from another build', async () => {
    const { ctx } = await harness()
    const main = await createLiveSession(ctx, { id: sid('checkpoint-main'), meta: { cwd: '/proj' } })
    const checkpointSide = await started(ctx, 'checkpoint-side', { origin: 'side', parentSession: main.id })
    checkpointSide.append('turn/start', { turn: 1 })
    await settled()
    const row = checkpointRowsOf(ctx, main).sideConversations
    expect(row?.ver).toBe(sideConversationsProjection.stateVersion)
    const restored = sideConversationsProjection.stateSchema.parse(JSON.parse(JSON.stringify(row?.val)))
    expect(restored).toEqual({ self: main.id, ids: [sid('checkpoint-side')] })
    expect(sideConversationsProjection.wire.view(restored)).toEqual([sid('checkpoint-side')])
    expect(() => sideConversationsProjection.stateSchema.parse({ self: '', ids: [] })).toThrow()
    expect(() => sideConversationsProjection.stateSchema.parse({ self: main.id, ids: [], extra: true })).toThrow()
  })

  it('emits sidechat:policy on side conversations, withdraws it on ordinary forks, and retires it on plugin disposal', async () => {
    const { ctx, sidechatFiber } = await harness()
    const updatesOf = async (session?: Session) => (await ctx.systemPrompt.assemble(
      session === undefined ? {} : { session },
    )).systemUpdates(false).map(entry => entry.message)
    const commitUpdates = async (session: Session, turn: number) => {
      const updates = (await ctx.systemPrompt.assemble({ session })).systemUpdates(false)
      session.append('turn/start', { turn })
      for (const { message, intent } of updates) {
        session.append('system/message', { turn, step: 1, message }, intent)
      }
      session.append('turn/end', { turn, reason: { kind: 'completed' } })
      return updates.map(entry => entry.message)
    }

    expect(await updatesOf()).toEqual([])

    const main = await started(ctx, 'plain-main', {})
    const mainInitial = await commitUpdates(main, 1)
    expect(mainInitial).toHaveLength(1)
    expect(mainInitial[0]?.source).toMatchObject({ kind: 'system-prompt' })
    expect(mainInitial[0]?.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')).not.toContain(SIDECHAT_POLICY_TEXT)
    expect(await updatesOf(main)).toEqual([])

    const subagent = await started(ctx, 'plain-subagent', { origin: 'subagent', parentSession: main.id, isSeeded: true }, 'startup', main)
    expect(await updatesOf(subagent)).toEqual([])

    const side = await started(ctx, 'fresh-side', { origin: 'side', parentSession: main.id, isSeeded: true }, 'startup', main)
    const admitted = await commitUpdates(side, 2)
    expect(admitted).toHaveLength(1)
    expect(admitted[0]).toMatchObject({
      content: [{ type: 'text', text: SIDECHAT_POLICY_TEXT }],
      source: {
        kind: 'system-prompt',
        sections: [{ name: SIDECHAT_SECTION_NAME, state: 'active', contentIndex: 0 }],
      },
    })

    // Once committed in the side log, later steps and seeded side children emit no duplicate delta.
    expect(await updatesOf(side)).toEqual([])
    const seededSide = await started(ctx, 'already-side', { origin: 'side', parentSession: main.id, isSeeded: true }, 'startup', side)
    expect(await updatesOf(seededSide)).toEqual([])

    // An ordinary fork (`origin === undefined`) cut from committed side history withdraws `sidechat:policy` once.
    const promoted = await started(ctx, 'branched-main', { isSeeded: true }, 'startup', side)
    const withdrawn = await commitUpdates(promoted, 3)
    expect(withdrawn).toHaveLength(1)
    expect(withdrawn[0]).toMatchObject({
      content: [
        { type: 'text', text: SIDECHAT_RETIREMENT_TEXT },
        { type: 'text', text: '' },
      ],
      source: {
        kind: 'system-prompt',
        sections: [{ name: SIDECHAT_SECTION_NAME, state: 'active', noticeIndex: [0], contentIndex: 1 }],
      },
    })
    expect(await updatesOf(promoted)).toEqual([])

    const secondOrdinaryFork = await started(ctx, 'branched-main-2', { isSeeded: true }, 'startup', promoted)
    expect(await updatesOf(secondOrdinaryFork)).toEqual([])

    // A new side conversation forked from the promoted main conversation re-admits active guidance without a stale replacement notice.
    const sideFromPromoted = await started(
      ctx,
      'side-from-promoted',
      { origin: 'side', parentSession: promoted.id, isSeeded: true },
      'startup',
      promoted,
    )
    const reentered = await updatesOf(sideFromPromoted)
    expect(reentered).toHaveLength(1)
    expect(reentered[0]?.content).toEqual([{ type: 'text', text: SIDECHAT_POLICY_TEXT }])
    expect(reentered[0]?.source).toMatchObject({
      kind: 'system-prompt',
      sections: [{ name: SIDECHAT_SECTION_NAME, state: 'active', contentIndex: 0 }],
    })
    expect(reentered[0]?.source.sections?.[0]).not.toHaveProperty('noticeIndex')

    // Unloading the plugin retires any committed `sidechat:policy` section on the next turn.
    await sidechatFiber.dispose()
    const retired = await updatesOf(side)
    expect(retired).toHaveLength(1)
    expect(retired[0]).toMatchObject({
      content: [{ type: 'text', text: SIDECHAT_RETIREMENT_TEXT }],
      source: {
        kind: 'system-prompt',
        sections: [{ name: SIDECHAT_SECTION_NAME, state: 'retired', noticeIndex: [0] }],
      },
    })
  })

  it('rejects requests through the previous controller after the same fiber restarts', async () => {
    const { ctx, sidechatFiber } = await harness()
    const previous = ctx.sidechat
    await sidechatFiber.restart()
    const request = { sessionId: sid('stale') }
    await expect(previous.fork(request)).rejects.toMatchObject({ code: 'gateway/cancelled' })
    await expect(previous.archiveUnused(request)).rejects.toMatchObject({ code: 'gateway/cancelled' })
  })

  it('rejects new work on unload and keeps projections registered until in-flight forks and cold-source records drain', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SystemPrompt)
    const resumeGate = Promise.withResolvers<Session>()
    const resolved: SessionId[] = []
    // The Host fork is the Session Controller's; these gates hold it in flight. `fork.host.spec.ts` exercises the fork itself.
    const successGate = Promise.withResolvers<undefined>()
    const forkGate = Promise.withResolvers<never>()
    let forkCalls = 0
    ctx.provide('sessionController', {
      resolveAgent: async (id: SessionId) => {
        resolved.push(id)
        return { agent: { session: await resumeGate.promise } }
      },
      forkSession: async (id: SessionId) => {
        forkCalls++
        if (id !== sid('drain-success')) return forkGate.promise
        await successGate.promise
        const created = await started(ctx, 'drain-success-side', { origin: 'side', parentSession: id })
        return { sessionId: created.id }
      },
    } as never)
    ctx.provide('sessionQuery', {} as never)
    ctx.provide('workspaceRegistry', { list: () => [], archivedSessionIds: [] } as never)

    const pluginFiber = ctx.plugin(SidechatController)
    await pluginFiber.await()
    const controller = ctx.sidechat
    const successMain = await createLiveSession(ctx, { id: sid('drain-success'), meta: { cwd: '/proj' } })
    successMain.append('turn/start', { turn: 1 })
    successMain.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const main = await createLiveSession(ctx, { id: sid('drain-main'), meta: { cwd: '/proj' } })
    const coldSource = sid('drain-cold')

    // Start one succeeding fork, one failing fork with a second fork queued behind it, and one cold first-turn record.
    const succeedingFork = controller.fork({ sessionId: successMain.id })
    const firstFork = controller.fork({ sessionId: main.id }).then(() => undefined, (err: unknown) => remoteErrorOf(err))
    const queuedFork = controller.fork({ sessionId: main.id }).then(() => undefined, (err: unknown) => remoteErrorOf(err))
    const admittedSide = await started(ctx, 'drain-side-1', { origin: 'side', parentSession: coldSource })
    admittedSide.append('turn/start', { turn: 1 })
    await settled()
    expect(forkCalls).toBe(2)
    expect(resolved).toEqual([coldSource])

    // Begin unloading: new fork calls and later usage events are refused immediately while the projections stay live.
    let disposed = false
    const disposing = pluginFiber.dispose().then(() => { disposed = true })
    const lateFork = await controller.fork({ sessionId: sid('late-source') }).then(() => undefined, (err: unknown) => remoteErrorOf(err))
    expect(lateFork).toMatchObject({ code: 'gateway/cancelled' })
    const lateSide = await started(ctx, 'drain-side-late', { origin: 'side', parentSession: sid('late-cold') })
    lateSide.append('turn/start', { turn: 1 })
    await settled()
    expect(resolved).toEqual([coldSource])
    expect(disposed).toBe(false)
    expect(Object.hasOwn(ctx.sessionProjections.getProjections(main).values, 'sideConversations')).toBe(true)

    // A cold-source record still needs the projection after both forks settle.
    successGate.resolve(undefined)
    forkGate.reject(new RemoteError('gateway/internal', 'fork source unavailable: source closed', {}))
    const { sessionId: createdDuringUnload } = await succeedingFork
    expect(await firstFork).toMatchObject({ code: 'gateway/internal' })
    expect(await queuedFork).toMatchObject({ code: 'gateway/cancelled' })
    expect(forkCalls).toBe(2)
    await settled()
    expect(disposed).toBe(false)

    const resumedCold = await createLiveSession(ctx, { id: coldSource, meta: { cwd: '/proj' } })
    resumeGate.resolve(resumedCold)
    await disposing
    expect(disposed).toBe(true)
    expect(Object.hasOwn(ctx.sessionProjections.getProjections(main).values, 'sideConversations')).toBe(false)
    // An unused fork that settled during unload writes no record to its source.
    expect(ctx.sessions.get(createdDuringUnload)).toBeDefined()
    expect(successMain.snapshotEvents().map(pluginRecordOf).find(r => r?.type === FORKED_RECORD)).toBeUndefined()
    expect(resumedCold.snapshotEvents().map(pluginRecordOf).find(r => r?.type === FORKED_RECORD)?.data).toEqual({
      sourceId: coldSource,
      childId: admittedSide.id,
      childCreatedAt: admittedSide.header.createdAt,
    })
  })
})
