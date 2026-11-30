/**
 * The Host half: each side conversation is recorded on its source and the
 * source's `sideConversations` projection lists it; a fork of the source does
 * not inherit the list; a cold source is resumed through the Session
 * Controller; a source that cannot be resumed is logged.
 */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import SessionStore, { pluginRecordOf } from '@deepseek-ai/dsh-session'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { apply, inject, name } from '../src/index.ts'
import { FORKED_RECORD, sideConversationsProjection } from '../src/projection.ts'

const sid = (id: string): SessionId => brandString<SessionId>(id)

interface Harness {
  ctx: Context
  /** Sessions the Session Controller double resumes by id; a missing id is the controller's not-found failure. */
  resumable: Map<SessionId, () => Session>
  resolved: SessionId[]
  warnings: string[]
}

async function harness(): Promise<Harness> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  const resumable = new Map<SessionId, () => Session>()
  const resolved: SessionId[] = []
  ctx.provide('sessionController', {
    resolveAgent: (id: SessionId) => {
      resolved.push(id)
      const resume = resumable.get(id)
      return Promise.resolve(resume === undefined
        ? { error: new Error(`session "${id}" not found`) }
        : { agent: { session: resume() } })
    },
  } as never)
  const warnings: string[] = []
  vi.spyOn(ctx.logger, 'warn').mockImplementation((message: string) => { warnings.push(message) })
  await ctx.plugin({ name, inject, apply })
  onTestFinished(() => ctx.fiber.dispose())
  return { ctx, resumable, resolved, warnings }
}

const sides = (ctx: Context, session: Session): unknown => ctx.sessionProjections.snapshot(session).values.sideConversations

/** Let the announcement return and the queued record land. */
const settled = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0) })

describe('side conversation Host half', () => {
  it('records each side conversation on its resident source and projects the list, which a fork does not inherit', async () => {
    const { ctx, resolved } = await harness()
    const main = ctx.sessions.create(sid('main'), { meta: { cwd: '/proj' } })
    main.append('turn/start', { turn: 1 })
    main.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(sides(ctx, main)).toEqual([])

    const first = ctx.sessions.create(sid('side-1'), { meta: { cwd: '/proj', origin: 'side', parentSession: main.id } })
    ctx.sessions.create(sid('agent'), { meta: { cwd: '/proj', origin: 'subagent', parentSession: main.id } })
    ctx.sessions.create(sid('fork'), { meta: { cwd: '/proj', parentSession: main.id } })
    await settled()
    expect(sides(ctx, main)).toEqual([first.id])
    const record = main.snapshotEvents().map(pluginRecordOf).find(candidate => candidate?.type === FORKED_RECORD)
    expect(record?.data).toEqual({ sourceId: main.id, childId: first.id, childCreatedAt: first.header.createdAt })

    // An ordinary fork inherits the main conversation's records, which name the main conversation, not the fork.
    const forked = ctx.sessions.fork(main)
    expect(sides(ctx, forked)).toEqual([])
    expect(forked.snapshotEvents().map(pluginRecordOf).filter(candidate => candidate?.type === FORKED_RECORD)).toHaveLength(1)
    const second = ctx.sessions.create(sid('side-2'), { meta: { cwd: '/proj', origin: 'side', parentSession: main.id } })
    await settled()
    expect(sides(ctx, main)).toEqual([first.id, second.id])
    expect(sides(ctx, forked)).toEqual([])
    expect(resolved).toEqual([])
  })

  it('resumes a cold source through the Session Controller, and logs a source that cannot be resumed', async () => {
    const { ctx, resumable, resolved, warnings } = await harness()
    const cold = sid('cold-main')
    resumable.set(cold, () => ctx.sessions.get(cold) ?? ctx.sessions.create(cold, { meta: { cwd: '/proj' } }))
    const side = ctx.sessions.create(sid('cold-side'), { meta: { cwd: '/proj', origin: 'side', parentSession: cold } })
    await settled()
    expect(resolved).toEqual([cold])
    const main = ctx.sessions.get(cold)
    expect(main).toBeDefined()
    if (main === undefined) return
    expect(sides(ctx, main)).toEqual([side.id])

    ctx.sessions.create(sid('orphan-side'), { meta: { cwd: '/proj', origin: 'side', parentSession: sid('gone') } })
    await settled()
    expect(warnings).toEqual([expect.stringContaining('recording side conversation "orphan-side" on "gone" failed: Error: session "gone" not found')])
  })

  it('skips a record naming another source, one an earlier build wrote differently, and a repeated child', async () => {
    const { ctx } = await harness()
    const main = ctx.sessions.create(sid('odd-main'), { meta: { cwd: '/proj' } })
    const { appendPluginRecord } = await import('@deepseek-ai/dsh-session')
    appendPluginRecord(main, FORKED_RECORD, { sourceId: main.id, childId: sid('twice'), childCreatedAt: 1 })
    appendPluginRecord(main, FORKED_RECORD, { sourceId: main.id, childId: sid('twice'), childCreatedAt: 1 })
    appendPluginRecord(main, FORKED_RECORD, { sourceId: sid('elsewhere'), childId: sid('foreign'), childCreatedAt: 1 })
    appendPluginRecord(main, FORKED_RECORD, { sourceId: main.id, childId: '' as SessionId, childCreatedAt: 1 })
    expect(sides(ctx, main)).toEqual([sid('twice')])
  })

  it('restores a checkpoint to the state a full fold reaches, and rejects one from another build', async () => {
    const { ctx } = await harness()
    const main = ctx.sessions.create(sid('checkpoint-main'), { meta: { cwd: '/proj' } })
    ctx.sessions.create(sid('checkpoint-side'), { meta: { cwd: '/proj', origin: 'side', parentSession: main.id } })
    await settled()
    const row = ctx.sessionProjections.checkpoint(main).sideConversations
    expect(row?.ver).toBe(sideConversationsProjection.stateVersion)
    const restored = sideConversationsProjection.stateSchema.parse(JSON.parse(JSON.stringify(row?.val)))
    expect(restored).toEqual({ self: main.id, ids: [sid('checkpoint-side')] })
    expect(sideConversationsProjection.wire.view(restored)).toEqual([sid('checkpoint-side')])
    expect(() => sideConversationsProjection.stateSchema.parse({ self: '', ids: [] })).toThrow()
    expect(() => sideConversationsProjection.stateSchema.parse({ self: main.id, ids: [], extra: true })).toThrow()
  })
})
