/** Remote fork failures release any Agent created during setup. @module */
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { AgentRegistry } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionId as SessionIdType } from '@deepseek-ai/dsh-session'
import * as persistence from '@deepseek-ai/dsh-session-persistence-sqlite'
import { MemorySessionDataService, createUnpublishedSession, mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SqliteSessionHandle } from '../../../session/session-persistence-sqlite/src/sqlite.ts'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { createSessionTestRemote } from './test-remote.ts'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-remote-fork-source-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(persistence, { root, compression: 'none' })
  const harness = await mountAgentLoopTestHarness(ctx)
  ctx.llm.registerAdapter(['mock'], new MockAdapter([textResponse('parent reply')]))
  ctx.provide('workspaceRegistry', { deletingSessionIds: [], list: () => [], archivedSessionIds: [], isSessionBlocked: () => false } as never)
  const parent = await harness.create(SessionId('source'), { provider: 'mock', model: 'mock' })
  parent.followup(createUserMessage({ content: [{ type: 'text', text: 'parent history' }], source: { kind: 'user' } }))
  await parent.whenIdle()
  await ctx.sessions.flush(parent.session)
  const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'mock', model: 'mock' }), cwd: tmpdir() })
  return { ctx, parent, remote, root }
}

it('releases child storage when the creation setup fails', async () => {
  const { ctx, parent, remote } = await fixture()
  const failure = new Error('child setup failed')
  let childId: SessionIdType | undefined
  // oxlint-disable-next-line typescript/unbound-method -- Called with the consumer-traced registry below.
  const createFromData = AgentRegistry.prototype.createFromData
  const storedCreate = vi.spyOn(ctx.sessionPersistence, 'create')
  const created = vi.spyOn(ctx.agents, 'createFromData').mockImplementation(async function (this: AgentRegistry, data, options) {
    childId = data.header.id
    expect(storedCreate.mock.calls.at(-1)?.[1]?.parentSource).toMatchObject({ sessionId: parent.id, endSeq: parent.session.seq })
    expect(await data.readEvents()).toEqual([...parent.session.snapshotEvents(), expect.objectContaining({ type: 'session/end-seed', seq: parent.session.seq })])
    return createFromData.call(this, data, { ...options, setup: () => { throw failure } })
  })
  onTestFinished(() => { created.mockRestore() })
  const result = await remote.fork({ sessionId: parent.id })
  expect(result.ok).toBe(false)
  if (result.ok) throw new Error('Expected failed Remote fork')
  expect(result.error.code).toBe('gateway/internal')
  expect(result.error.message).toContain(failure.message)
  expect(created).toHaveBeenCalledOnce()
  expect(ctx.agents.list().map(agent => agent.id)).toEqual([parent.id])
  if (childId === undefined) throw new Error('Expected fork identity')
  const stored = await ctx.sessionPersistence.open(childId, 'write')
  await stored.close()
})

it('publishes the identity of the Session data handed to the creation factory', async () => {
  const { ctx, parent, remote } = await fixture()
  const created = vi.spyOn(ctx.agents, 'createFromData')
  onTestFinished(() => { created.mockRestore() })
  const result = await remote.fork({ sessionId: parent.id })
  if (!result.ok) throw result.error
  expect(result.value.sessionId).toBe(created.mock.calls[0]?.[0].header.id)
  expect(ctx.agents.get(result.value.sessionId)?.id).toBe(result.value.sessionId)
  expect(created).toHaveBeenCalledOnce()
})

it('waits for parent durability and retains the selected cut while the parent continues', async () => {
  const { ctx, parent, remote, root } = await fixture()
  parent.session.append('session/title', { title: 'selected title', messageSeqs: [], source: { kind: 'user' } })
  const selected = parent.session.snapshotEvents()
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  // oxlint-disable-next-line typescript/unbound-method -- Called with the handle receiver below.
  const flush = SqliteSessionHandle.prototype.flush
  const flushing = vi.spyOn(SqliteSessionHandle.prototype, 'flush').mockImplementation(async function (this: SqliteSessionHandle, options) {
    if (this.id === parent.id) {
      entered.resolve(undefined)
      await release.promise
    }
    return flush.call(this, options)
  })
  const forked = remote.fork({ sessionId: parent.id })
  try {
    await entered.promise
    // The sharing backend drains the parent writer before the child row commits or publishes.
    expect(ctx.agents.list().map(agent => agent.id)).toEqual([parent.id])
    expect(await ctx.sessionPersistence.list()).toHaveLength(1)
    parent.session.append('session/title', { title: 'later title', messageSeqs: [], source: { kind: 'user' } })
    release.resolve(undefined)
    const result = await forked
    if (!result.ok) throw result.error
    const child = ctx.sessions.get(result.value.sessionId)!
    expect(child.snapshotEvents().slice(0, selected.length)).toEqual(selected)
    expect(child.snapshotEvents()).toHaveLength(selected.length + 1)
    expect(child.snapshotEvents().at(-1)).toMatchObject({ type: 'session/end-seed', seq: selected.length })
    const reader = await ctx.sessionPersistence.open(child.id, 'read')
    try { expect((await reader.read()).events).toEqual(child.snapshotEvents()) } finally { await reader.close() }
    const db = new DatabaseSync(join(root, '.segments/sessions.sqlite'))
    try {
      expect(db.prepare('SELECT base_seq FROM segments WHERE segment_id = (SELECT head_segment_id FROM sessions WHERE session_id = ?)').get(child.id))
        .toEqual({ base_seq: selected.length })
    } finally { db.close() }
  } finally {
    release.resolve(undefined)
    await Promise.allSettled([forked])
    flushing.mockRestore()
  }
})

it('does not publish a child after a parent flush failure and allows a later fork', async () => {
  const { ctx, parent, remote } = await fixture()
  const failure = new Error('parent write failed')
  parent.session.append('session/title', { title: 'unflushed title', messageSeqs: [], source: { kind: 'user' } })
  const flushing = vi.spyOn(SqliteSessionHandle.prototype, 'flush').mockImplementation(async function (this: SqliteSessionHandle) {
    if (this.id === parent.id) throw failure
  })
  const creating = vi.spyOn(ctx.sessionPersistence, 'create')
  try {
    const result = await remote.fork({ sessionId: parent.id })
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('Expected failed Remote fork')
    expect(result.error.code).toBe('gateway/internal')
    expect(result.error.message).toContain(failure.message)
    expect(creating).toHaveBeenCalledOnce()
    expect(ctx.agents.list().map(agent => agent.id)).toEqual([parent.id])
    expect((await ctx.sessionPersistence.list()).map(entry => entry.header.id)).toEqual([parent.id])
    flushing.mockRestore()
    const retried = await remote.fork({ sessionId: parent.id })
    if (!retried.ok) throw retried.error
    expect(ctx.agents.get(retried.value.sessionId)).toBeDefined()
    expect(creating).toHaveBeenCalledTimes(2)
  } finally {
    flushing.mockRestore()
    creating.mockRestore()
  }
})

/** Store a parent whose log ends inside turn `turns + 1`, as a process that crashed mid-turn leaves it. */
async function crashedParent(ctx: Context, id: string, turns: number): Promise<{ id: SessionIdType; stored: number }> {
  const memoryCtx = new Context()
  onTestFinished(() => memoryCtx.fiber.dispose())
  await memoryCtx.plugin(MemorySessionDataService)
  const parent = await createUnpublishedSession(memoryCtx, { id: SessionId(id) })
  for (let turn = 1; turn <= turns; turn++) {
    parent.append('turn/start', { turn })
    parent.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  parent.append('turn/start', { turn: turns + 1 })
  const writer = await ctx.sessionPersistence.create(parent.header)
  try { await writer.append(parent.snapshotEvents()) } finally { await writer.close() }
  return { id: parent.id, stored: parent.seq }
}

it('forks a crashed cold source at its last stored completed turn without inheriting the read-time closer', async () => {
  const { ctx, remote, root } = await fixture()
  const parent = await crashedParent(ctx, 'crashed-parent', 1)
  const creating = vi.spyOn(ctx.sessionPersistence, 'create')
  onTestFinished(() => { creating.mockRestore() })
  const result = await remote.fork({ sessionId: parent.id })
  if (!result.ok) throw result.error
  // The cold read closed turn 2 in memory at seq 3; the default cut stays on the stored turn/end at seq 1.
  expect(creating.mock.calls.at(-1)?.[1]).toMatchObject({ inheritedEventCount: 2, parentSource: { sessionId: parent.id, endSeq: 2 } })
  const child = ctx.sessions.get(result.value.sessionId)
  expect(child?.inheritedEventCount).toBe(2)
  expect(child?.snapshotEvents()).toMatchObject([
    { type: 'turn/start', seq: 0 },
    { type: 'turn/end', seq: 1, data: { reason: { kind: 'completed' } } },
    { type: 'session/end-seed', seq: 2, data: { inherited: true } },
  ])
  const reader = await ctx.sessionPersistence.open(result.value.sessionId, 'read')
  try { expect((await reader.read()).events).toEqual(child?.snapshotEvents()) } finally { await reader.close() }
  const db = new DatabaseSync(join(root, '.segments/sessions.sqlite'))
  try {
    expect(db.prepare('SELECT base_seq FROM segments WHERE segment_id = (SELECT head_segment_id FROM sessions WHERE session_id = ?)').get(result.value.sessionId))
      .toEqual({ base_seq: 2 })
  } finally { db.close() }
})

it('refuses the read-time closer of a crashed cold source as an explicit cut and forks inside the crashed turn', async () => {
  const { ctx, remote } = await fixture()
  const parent = await crashedParent(ctx, 'crashed-explicit', 1)
  const creating = vi.spyOn(ctx.sessionPersistence, 'create')
  onTestFinished(() => { creating.mockRestore() })
  // Seq 3 is the interrupted turn/end the cold read appended in memory; storage holds seqs 0..2.
  const closer = await remote.fork({ sessionId: parent.id, atSeq: parent.stored })
  expect(closer.ok).toBe(false)
  if (closer.ok) throw new Error('Expected refused Remote fork')
  expect(closer.error).toMatchObject({
    code: 'session/fork-unavailable',
    message: `event ${String(parent.stored)} does not exist in session "${parent.id}" (last seq: ${String(parent.stored - 1)})`,
  })
  expect(creating).not.toHaveBeenCalled()
  const inside = await remote.fork({ sessionId: parent.id, atSeq: parent.stored - 1 })
  if (!inside.ok) throw inside.error
  const child = ctx.sessions.get(inside.value.sessionId)
  expect(child?.inheritedEventCount).toBe(parent.stored)
  expect(child?.snapshotEvents().slice(parent.stored)).toMatchObject([
    { type: 'session/end-seed', seq: 3, data: { inherited: true } },
    { type: 'turn/end', seq: 4, data: { turn: 2, reason: { kind: 'forked' } } },
  ])
})

it('refuses the default fork of a cold source whose only turn crashed', async () => {
  const { ctx, remote } = await fixture()
  const parent = await crashedParent(ctx, 'crashed-only-turn', 0)
  const creating = vi.spyOn(ctx.sessionPersistence, 'create')
  onTestFinished(() => { creating.mockRestore() })
  const result = await remote.fork({ sessionId: parent.id })
  expect(result.ok).toBe(false)
  if (result.ok) throw new Error('Expected refused Remote fork')
  expect(result.error).toMatchObject({
    code: 'session/fork-unavailable', message: `session "${parent.id}" has no completed turn to fork from`,
  })
  expect(creating).not.toHaveBeenCalled()
  expect((await ctx.sessionPersistence.list()).map(entry => entry.header.id).toSorted()).toEqual([parent.id, 'source'].toSorted())
})

it('includes the crashed turn in the default fork once a write open stored its closer', async () => {
  const { ctx, remote } = await fixture()
  const parent = await crashedParent(ctx, 'crashed-reopened', 0)
  const reopened = await ctx.sessionData.open(parent.id, { mode: 'write' })
  await reopened.close()
  const result = await remote.fork({ sessionId: parent.id })
  if (!result.ok) throw result.error
  const child = ctx.sessions.get(result.value.sessionId)
  expect(child?.inheritedEventCount).toBe(2)
  expect(child?.snapshotEvents()).toMatchObject([
    { type: 'turn/start', seq: 0 },
    { type: 'turn/end', seq: 1, data: { reason: { kind: 'interrupted' } } },
    { type: 'session/end-seed', seq: 2, data: { inherited: true } },
  ])
})
