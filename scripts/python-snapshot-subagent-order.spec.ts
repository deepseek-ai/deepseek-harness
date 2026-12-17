import { getEventListeners } from 'node:events'
import { Context } from '@deepseek-ai/cordis'
import { agentEvents, type Agent, type PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { LlmAttemptId, ToolCallId } from '@deepseek-ai/dsh-llm/types'
import { type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as fixture from './fixtures/python-snapshot-subagent-order.mjs'

const config = { parentSessionId: 'advanced-parent', prompt: 'direct child prompt', callId: 'direct-child' }
const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

async function harness() {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(MemorySessionDataService)
  const store = ctx.plugin(SessionStore)
  await store
  const fiber = ctx.plugin(fixture, config)
  await fiber
  cleanups.push(() => fiber.dispose())
  const parent = await createLiveSession(ctx, { id: brandString<SessionId>(config.parentSessionId) })
  const other = await createLiveSession(ctx, { id: brandString<SessionId>('other-parent') })
  const session = await createLiveSession(ctx, { id: brandString<SessionId>('direct-child'), meta: { parentSession: parent.id } })
  // The dispatcher needs only the subject identity; the fixture reads its Session.
  const agent = { id: session.id, session } as Agent
  const controller = new AbortController()
  const messages = [createUserMessage({ content: [{ type: 'text', text: config.prompt }], source: { kind: 'user' } })]
  const decision: PreStepDecision = { kind: 'enter', messages }
  const next = vi.fn(async () => decision)
  const recordResult = (owner = parent) => {
    const callId = brandString<ToolCallId>(config.callId)
    owner.append('turn/start', { turn: 1 })
    owner.append('step/start', { turn: 1, step: 1 })
    owner.append('tool/call', { turn: 1, step: 1, callId, name: 'subagent', arguments: '{}' })
    owner.append('tool/result', {
      turn: 1, step: 1,
      message: createToolResultMessage({ callId, content: [{ type: 'text', text: 'started subagent child' }], isError: false }),
    }, { surfaceOp: 'append' })
  }
  const stream = (owner = parent) => {
    ctx.emit('agent/assistant-stream', {
      agent: { id: owner.id, session: owner } as Agent,
      frame: { type: 'start', attemptId: brandString<LlmAttemptId>('parent-request'), revision: 1, turn: 1, step: 2 },
    })
  }
  const start = () => { recordResult(); stream() }
  const step = (overrides = {}) => agentEvents(ctx, agent).waterfall('agent/pre-step', {
    modelSelection: { provider: 'mock', model: 'mock' },
    turn: 1, step: 1, messages, signal: controller.signal, ...overrides,
  }, next)
  return { ctx, fiber, parent, other, agent, controller, decision, next, start, recordResult, stream, step }
}

describe('advanced Python snapshot subagent ordering', () => {
  it('waits for the parent to start its next model request after the direct tool result', async () => {
    const h = await harness()
    const pending = h.step()
    h.recordResult(h.other)
    h.stream()
    h.recordResult()
    h.stream(h.other)
    await Promise.resolve()
    expect(h.next).not.toHaveBeenCalled()
    h.stream()
    expect(await pending).toBe(h.decision)
    expect(h.next).toHaveBeenCalledOnce()
  })

  it('retains a start recorded before the child reaches its first step', async () => {
    const h = await harness()
    h.start()
    expect(await h.step()).toBe(h.decision)
    expect(h.next).toHaveBeenCalledOnce()
    expect(getEventListeners(h.controller.signal, 'abort')).toHaveLength(0)
  })

  it.each(['prompt', 'parent', 'turn', 'step'] as const)('does not hold an unrelated %s', async (difference) => {
    const h = await harness()
    const overrides = { prompt: { messages: [] }, turn: { turn: 2 }, step: { step: 2 }, parent: {} }[difference]
    if (difference === 'parent') {
      const session = await createLiveSession(h.ctx, { id: brandString<SessionId>('unrelated-child'), meta: { parentSession: h.other.id } })
      Object.assign(h.agent, { session })
    }
    expect(await h.step(overrides)).toBe(h.decision)
    expect(h.next).toHaveBeenCalledOnce()
  })

  it.each([false, true])('rejects cancellation and detaches the waiter (already aborted: %s)', async (alreadyAborted) => {
    const h = await harness()
    const reason = new Error('cancelled child')
    if (alreadyAborted) h.controller.abort(reason)
    const pending = h.step()
    const rejected = expect(pending).rejects.toBe(reason)
    h.controller.abort(reason)
    await rejected
    h.start()
    expect(h.next).not.toHaveBeenCalled()
    expect(getEventListeners(h.controller.signal, 'abort')).toHaveLength(0)
  })

  it('does not admit a cancelled child when start and cancellation share a tick', async () => {
    const h = await harness()
    const reason = new Error('cancelled after parent request')
    const pending = h.step()
    const rejected = expect(pending).rejects.toBe(reason)
    h.start()
    h.controller.abort(reason)
    await rejected
    expect(h.next).not.toHaveBeenCalled()
    expect(getEventListeners(h.controller.signal, 'abort')).toHaveLength(0)
  })

  it('settles pending waits before disposal completes and removes both listeners', async () => {
    const h = await harness()
    const pending = h.step()
    const rejected = expect(pending).rejects.toThrow('subagent snapshot barrier disposed')
    await h.fiber.dispose()
    await rejected
    h.start()
    expect(h.next).not.toHaveBeenCalled()
    expect(getEventListeners(h.controller.signal, 'abort')).toHaveLength(0)
    expect(await h.step()).toBe(h.decision)
  })
})
