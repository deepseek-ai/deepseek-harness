/** Fork creation failures release unaccepted child Agents and their storage ownership. @module */
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { AgentRegistry } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionId as SessionIdType } from '@deepseek-ai/dsh-session'
import { createTestAgent, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import * as persistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import * as fork from '../src/index.ts'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { startTestActivation } from '../../subagent/tests/local-activation.ts'
import { mountWorkingDirectoryFixture } from '../../subagent/tests/working-directory-fixture.ts'

async function fixture(script: ConstructorParameters<typeof MockAdapter>[0] = [textResponse('parent reply'), textResponse('child reply')]) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-fork-source-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(persistence, { root, compression: 'none' })
  await ctx.plugin(AgentLoop, {})
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime, { maxActiveSubagents: 1 })
  await ctx.plugin(fork, { providerName: 'fork' })
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  const parent = await createTestAgent(ctx, SessionId('source'), { provider: 'mock', model: 'mock' })
  parent.followup(createUserMessage({ content: [{ type: 'text', text: 'parent history' }], source: { kind: 'user' } }))
  await parent.whenIdle()
  await ctx.sessions.flush(parent.session)
  return { ctx, parent, adapter }
}

it('reuses capacity and releases write ownership after fork setup fails', async () => {
  const { ctx, parent } = await fixture()
  const failure = new Error('child setup failed')
  const childIds: SessionIdType[] = []
  // oxlint-disable-next-line typescript/unbound-method -- Called with the consumer-traced registry below.
  const create = AgentRegistry.prototype.createFromData
  const created = vi.spyOn(ctx.agents, 'createFromData').mockImplementation(function (this: AgentRegistry, data, options) {
    return create.call(this, data, { ...options, setup: async (childCtx, child) => {
      childIds.push(child.id)
      const { inheritedEventCount } = child.session
      expect(child.session.header.parentSession).toBe(parent.id)
      expect(inheritedEventCount).toBeGreaterThan(0)
      const events = await child.session.readEvents()
      expect(events.slice(0, inheritedEventCount)).toEqual(await parent.session.readEvents(undefined, inheritedEventCount))
      expect(events.slice(inheritedEventCount)).toMatchObject([{ type: 'session/end-seed', data: { inherited: true } }])
      await options?.setup?.(childCtx, child)
      throw failure
    } })
  })
  onTestFinished(() => { created.mockRestore() })
  for (let attempt = 0; attempt < 2; attempt++) {
    await expect(startTestActivation(ctx, 'fork', { parent, prompt: [{ type: 'text', text: 'child task' }] })).rejects.toBe(failure)
    expect(ctx.agents.list().map(agent => agent.id)).toEqual([parent.id])
  }
  expect(created).toHaveBeenCalledTimes(2)
  for (const childId of childIds) {
    const stored = await ctx.sessionPersistence.open(childId, 'write')
    await stored.close()
  }
})

it('transfers delegated creation to its owner', async () => {
  const { ctx, parent } = await fixture()
  const created = vi.spyOn(ctx.agents, 'createFromData')
  onTestFinished(() => { created.mockRestore() })
  const run = await startTestActivation(ctx, 'fork', { parent, prompt: [{ type: 'text', text: 'child task' }] })
  expect((await run.result).stopReason).toBe('completed')
  await run.dispose()
  expect(created).toHaveBeenCalledOnce()
  expect(run.localAgent.session.header.parentSession).toBe(parent.id)
  expect(run.localAgent.session.inheritedEventCount).toBeGreaterThan(0)
  expect(ctx.agents.get(run.id)).toBeUndefined()
  const stored = await ctx.sessionPersistence.open(run.id, 'write')
  await stored.close()
})

it('forks the live log before the open step of the next turn', async () => {
  const { ctx, parent, adapter } = await fixture([textResponse('parent reply'), 'hang', textResponse('child reply')])
  parent.followup(createUserMessage({ content: [{ type: 'text', text: 'parent in-flight prompt' }], source: { kind: 'user' } }))
  await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
  const live = parent.session.snapshotEvents()
  const selected = live.slice(0, live.findLast(event => event.type === 'step/start')?.seq)
  const reading = vi.spyOn(parent.session, 'readEvents')
  onTestFinished(() => { reading.mockRestore() })
  const flushing = vi.spyOn(ctx.sessions, 'flush')
  const opening = vi.spyOn(ctx.sessionPersistence, 'open')
  const run = await startTestActivation(ctx, 'fork', { parent, prompt: [{ type: 'text', text: 'child task' }] })
  try {
    expect(reading).not.toHaveBeenCalled()
    expect(flushing).not.toHaveBeenCalledWith(parent.session)
    expect(opening).not.toHaveBeenCalledWith(parent.id, expect.anything(), expect.anything())
    expect((await run.result).stopReason).toBe('completed')
    expect(run.localAgent.session.inheritedEventCount).toBe(selected.length)
    expect(run.localAgent.session.snapshotEvents().slice(0, selected.length)).toEqual(selected)
    expect(JSON.stringify(adapter.requests.at(-1)?.messages)).toContain('parent history')
    expect(JSON.stringify(adapter.requests.at(-1)?.messages)).not.toContain('parent in-flight prompt')
    const reader = await ctx.sessionPersistence.open(run.id, 'read')
    try { expect((await reader.read()).events.slice(0, selected.length)).toEqual(selected) } finally { await reader.close() }
  } finally {
    await run.dispose()
    flushing.mockRestore()
    opening.mockRestore()
    parent.cancel({ kind: 'user' })
    await parent.whenIdle()
  }
})

it('releases capacity when fork creation is canceled while child storage is pending', async () => {
  const { ctx, parent } = await fixture()
  const release = Promise.withResolvers<undefined>()
  const entered = Promise.withResolvers<undefined>()
  const create = ctx.sessionPersistence.create.bind(ctx.sessionPersistence)
  const startingAgent = vi.spyOn(ctx.agents, 'createFromData')
  const creating = vi.spyOn(ctx.sessionPersistence, 'create').mockImplementationOnce(async (header, options) => {
    entered.resolve(undefined)
    await release.promise
    return create(header, options)
  })
  const controller = new AbortController()
  const reason = new Error('caller canceled fork')
  const starting = startTestActivation(ctx, 'fork', { parent, prompt: [{ type: 'text', text: 'canceled task' }], signal: controller.signal })
  const rejected = expect(starting).rejects.toBe(reason)
  try {
    await entered.promise
    expect(ctx.agents.list().map(agent => agent.id)).toEqual([parent.id])
    controller.abort(reason)
    await rejected
    expect(startingAgent).not.toHaveBeenCalled()
    expect(creating.mock.calls[0]?.[1]?.signal?.reason).toBe(reason)
    expect(ctx.subagents.capacityOf(parent).running).toBe(0)
    expect(ctx.agents.list().map(agent => agent.id)).toEqual([parent.id])
    const retried = await startTestActivation(ctx, 'fork', { parent, prompt: [{ type: 'text', text: 'retry task' }] })
    try { expect((await retried.result).stopReason).toBe('completed') } finally { await retried.dispose() }
  } finally {
    release.resolve(undefined)
    await Promise.allSettled([starting, rejected])
    creating.mockRestore()
    startingAgent.mockRestore()
  }
})
