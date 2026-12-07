/**
 * The Host half: each side conversation is recorded on its source when its
 * Agent is first created and the source's `sideConversations` projection lists
 * it; a resumed side conversation and a fork of the source add nothing; a cold
 * source is resumed through the Session Controller; a source that cannot be
 * resumed is logged.
 */
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent, SessionStartSource } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import SessionStore, { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import { buildForkSeed, SessionLogOffset, type Session, type SessionId } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { checkpointRowsOf, createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import SidechatController from '../src/index.ts'
import { FORKED_RECORD, sideConversationsProjection } from '../src/projection.ts'

const sid = (id: string): SessionId => brandString<SessionId>(id)

interface Harness {
  ctx: Context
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
  // The fork's services; `fork.host.spec.ts` exercises them.
  ctx.provide('sessionQuery', {} as never)
  ctx.provide('agentDefaultModel', {} as never)
  ctx.provide('workspaceRegistry', {} as never)
  const warnings: string[] = []
  vi.spyOn(ctx.logger, 'warn').mockImplementation((message: string) => { warnings.push(message) })
  await ctx.plugin(SidechatController)
  onTestFinished(() => ctx.fiber.dispose())
  return { ctx, resumable, resolved, warnings }
}

const sides = (ctx: Context, session: Session): unknown => ctx.sessionProjections.getProjections(session).values.sideConversations

/** Create a Session and announce its Agent the way the loop does for a fresh creation or a resume. */
async function started(ctx: Context, id: string, meta: { origin?: 'side' | 'subagent'; parentSession?: SessionId }, source: SessionStartSource = 'startup'): Promise<Session> {
  const session = ctx.sessions.get(sid(id)) ?? await createLiveSession(ctx, { id: sid(id), meta: { cwd: '/proj', ...meta } })
  const agent = { id: session.id, session, status: 'idle', ctx } as Agent
  void ctx.serial('agent/created', { agent, source })
  return session
}

/** Let the announcement return and the queued record land. */
const settled = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0) })

describe('side conversation Host half', () => {
  it('records each side conversation on its resident source and projects the list, which a fork does not inherit', async () => {
    const { ctx, resolved } = await harness()
    const main = await createLiveSession(ctx, { id: sid('main'), meta: { cwd: '/proj' } })
    main.append('turn/start', { turn: 1 })
    main.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(sides(ctx, main)).toEqual([])

    const first = await started(ctx, 'side-1', { origin: 'side', parentSession: main.id })
    await started(ctx, 'agent', { origin: 'subagent', parentSession: main.id })
    await started(ctx, 'fork', { parentSession: main.id })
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
    await settled()
    expect(sides(ctx, main)).toEqual([first.id, second.id])
    expect(sides(ctx, forked)).toEqual([])

    // Resuming, clearing, or compacting a recorded side conversation, or creating its Agent again, adds no record.
    for (const source of ['resume', 'clear', 'compact', 'startup'] as const) await started(ctx, 'side-1', { origin: 'side', parentSession: main.id }, source)
    await settled()
    expect(main.snapshotEvents().map(pluginRecordOf).filter(candidate => candidate?.type === FORKED_RECORD)).toHaveLength(2)
    expect(resolved).toEqual([])
  })

  it('resumes a cold source through the Session Controller, and logs a source that cannot be resumed', async () => {
    const { ctx, resumable, resolved, warnings } = await harness()
    const cold = sid('cold-main')
    resumable.set(cold, async () => ctx.sessions.get(cold) ?? await createLiveSession(ctx, { id: cold, meta: { cwd: '/proj' } }))
    const side = await started(ctx, 'cold-side', { origin: 'side', parentSession: cold })
    await settled()
    expect(resolved).toEqual([cold])
    const main = ctx.sessions.get(cold)
    expect(main).toBeDefined()
    if (main === undefined) return
    expect(sides(ctx, main)).toEqual([side.id])

    await started(ctx, 'orphan-side', { origin: 'side', parentSession: sid('gone') })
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
    await started(ctx, 'checkpoint-side', { origin: 'side', parentSession: main.id })
    await settled()
    const row = checkpointRowsOf(ctx, main).sideConversations
    expect(row?.ver).toBe(sideConversationsProjection.stateVersion)
    const restored = sideConversationsProjection.stateSchema.parse(JSON.parse(JSON.stringify(row?.val)))
    expect(restored).toEqual({ self: main.id, ids: [sid('checkpoint-side')] })
    expect(sideConversationsProjection.wire.view(restored)).toEqual([sid('checkpoint-side')])
    expect(() => sideConversationsProjection.stateSchema.parse({ self: '', ids: [] })).toThrow()
    expect(() => sideConversationsProjection.stateSchema.parse({ self: main.id, ids: [], extra: true })).toThrow()
  })
})
