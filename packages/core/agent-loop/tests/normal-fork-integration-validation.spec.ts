/** Fork creation stores the supplied seed without reading the parent through persistence. */
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import { buildForkSeed } from '@deepseek-ai/dsh-session'
import * as persistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { createDetachedSession, createLiveSession, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'

async function fixture(cold: boolean) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-fork-load-cancel-'))
  const ctx = new Context()
  onTestFinished(async () => { try { await ctx.fiber.dispose() } finally { await rm(root, { recursive: true, force: true }) } })
  await mountAgentLoopTestDependencies(ctx)
  // A cold parent is a log the mounted provider builds in memory before the backend mounts; it is then stored as a closed record.
  const detached = cold ? await createDetachedSession(ctx, { id: SessionId('parent') }) : undefined
  await ctx.plugin(persistence, { root, compression: 'none' })
  await ctx.plugin(AgentLoop, {})
  const parent = detached ?? await createLiveSession(ctx, { id: SessionId('parent') })
  parent.append('turn/start', { turn: 1 })
  parent.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  if (cold) {
    const writer = await ctx.sessionPersistence.create(parent.header)
    await writer.append(parent.snapshotEvents())
    await writer.close()
  } else {
    await ctx.sessions.flush(parent)
  }
  const seed = buildForkSeed(parent.snapshotEvents(), SessionSeq(1))
  const childId = SessionId('child')
  let caller = ctx
  await ctx.plugin(Object.assign((inner: Context) => { caller = inner }, { inject: ['agents'] }))
  return { ctx, parent, caller, childId, seed }
}

it('stores a cold fork from the supplied history and persists the child before publishing it', async () => {
  const { ctx, parent, caller, childId, seed } = await fixture(true)
  const open = vi.spyOn(ctx.sessionPersistence, 'open')
  onTestFinished(() => { open.mockRestore() })
  const data = await parent.readonlyView().fork(childId, { at: SessionSeq(1) })
  const child = await caller.agents.createFromData(data)
  try {
    expect(open).not.toHaveBeenCalledWith(parent.id, expect.anything(), expect.anything())
    expect(child.agent.session.snapshotEvents()).toEqual(seed)
    const reader = await ctx.sessionPersistence.open(childId, 'read')
    try { expect((await reader.read()).events).toEqual(child.agent.session.snapshotEvents()) }
    finally { await reader.close() }
    expect(child.agent.session.inheritedEventCount).toBe(2)
  } finally { await child.dispose() }
})

it('creates from an empty cold prefix without fork metadata', async () => {
  const { ctx, parent, caller, childId } = await fixture(true)
  const data = await ctx.sessionData.create(childId, {}, {
    seed: [], parentSource: { sessionId: parent.id, endSeq: SessionLogOffset(0) },
  })
  const child = await caller.agents.createFromData(data)
  try {
    expect(child.agent.session.inheritedEventCount).toBe(0)
    expect(child.agent.session.header.isSeeded).toBe(false)
    const reader = await ctx.sessionPersistence.open(childId, 'read')
    try { expect((await reader.read()).events).toEqual(child.agent.session.snapshotEvents()) }
    finally { await reader.close() }
  } finally { await child.dispose() }
})

it('creates a fork from the supplied history when no persistence backend is mounted', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  const parent = await createDetachedSession(ctx, { id: SessionId('parent') })
  const detach = ctx.sessions.enter(parent)
  ctx.sessions.announce(parent)
  parent.append('turn/start', { turn: 1 })
  parent.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const seed = buildForkSeed(parent.snapshotEvents(), SessionSeq(1))
  detach()
  const childId = SessionId('child')
  const data = await parent.readonlyView().fork(childId, { at: SessionSeq(1) })
  const child = await ctx.agents.createFromData(data)
  try {
    expect(child.agent.session.snapshotEvents()).toEqual(seed)
    expect(ctx.agents.get(childId)?.id).toBe(childId)
  } finally { await child.dispose() }
})
