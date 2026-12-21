import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import LlmRuntime, { createUserMessage, LlmError  } from '@deepseek-ai/dsh-llm'
import type { FinishReason, LlmFailure, ResolvedRetryPolicy } from '@deepseek-ai/dsh-llm'
import { type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { MockAdapter, maxTokensResponse, textResponse } from './mock-adapter.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

async function harness(adapter: MockAdapter): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})
  ctx.llm.registerAdapter(['mock'], adapter)
  return ctx
}

function fail(message: string, code: string): () => never {
  return () => {
    throw LlmError.fromFailure({ message: message, code: code })
  }
}

function assistantEvents(events: readonly { type: string }[]): string[] {
  return events.flatMap(event =>
    event.type === 'assistant/message' || event.type === 'assistant/attempt' ? [event.type] : [])
}

describe('agent/request-finish', () => {
  it('does not offer middleware failures to request-finish listeners', async () => {
    const adapter = new MockAdapter([textResponse('unused')])
    const ctx = await harness(adapter)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('request-finish-narrow'), { provider: 'mock', model: 'mock' })
    let recoveries = 0
    ctx.on('agent/request', () => {
      throw LlmError.fromFailure({ message: 'middleware failed', code: 'MIDDLEWARE' })
    })
    ctx.on('agent/request-finish', async () => {
      recoveries += 1
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    expect(recoveries).toBe(0)
    expect(adapter.requests).toHaveLength(0)
  })

  it('lets each failed request return a retry action before its turn closes', async () => {
    const adapter = new MockAdapter([
      fail('busy', 'RATE_LIMIT'),
      fail('unavailable', 'SERVICE_UNAVAILABLE'),
      textResponse('ok'),
    ])
    const ctx = await harness(adapter)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('request-finish-retry'), { provider: 'mock', model: 'mock' })
    const seen: {
      turn: number
      step: number
      failure: LlmFailure
      retryPolicy: ResolvedRetryPolicy | undefined
    }[] = []
    const statuses: string[] = []
    ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject === agent) statuses.push(status)
    })
    const kinds: string[] = []
    ctx.on('agent/request-finish', async ({ agent: subject, turn, step, reason, retryPolicy }, next) => {
      expect(subject).toBe(agent)
      kinds.push(reason.kind)
      if (reason.kind !== 'error' && reason.kind !== 'aborted') return next()
      seen.push({ turn, step, failure: reason.failure, retryPolicy })
      return { kind: 'retry' }
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    expect(seen.map(item => ({
      turn: item.turn,
      step: item.step,
      code: item.failure.code,
    }))).toEqual([
      {
        turn: 1,
        step: 1,
        code: 'RATE_LIMIT',
      },
      {
        turn: 1,
        step: 1,
        code: 'SERVICE_UNAVAILABLE',
      },
    ])
    expect(kinds).toEqual(['error', 'error', 'stop'])
    expect(agent.session.snapshotEvents().filter(event => event.type === 'turn/start')).toHaveLength(1)
    expect(seen.map(item => item.retryPolicy)).toEqual([
      expect.objectContaining({ mode: 'normal' }),
      expect.objectContaining({ mode: 'normal' }),
    ])
    expect(statuses).toEqual(['running', 'idle'])
    expect(agent.session.snapshotEvents().flatMap(event =>
      event.type === 'request/header' ? [event.data.reason] : [])).toEqual(['initial'])
  })

  it('lets cancellation win over a retry action', async () => {
    const adapter = new MockAdapter([fail('busy', 'RATE_LIMIT'), textResponse('unused')])
    const ctx = await harness(adapter)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('request-finish-cancel'), { provider: 'mock', model: 'mock' })
    ctx.on('agent/request-finish', async ({ agent: subject }) => {
      subject.cancel({ kind: 'user' })
      return { kind: 'retry' }
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    expect(adapter.requests).toHaveLength(1)
    expect(agent.session.snapshotEvents().filter(event => event.type === 'turn/start')).toHaveLength(1)
    expect(agent.session.snapshotEvents().find(event => event.type === 'turn/end')).toMatchObject({
      type: 'turn/end',
      data: { reason: { kind: 'aborted', reason: { kind: 'user' } } },
    })
  })

  it('does not retry when a listener fails before returning its action for a failed request', async () => {
    const adapter = new MockAdapter([fail('busy', 'RATE_LIMIT'), textResponse('unused')])
    const ctx = await harness(adapter)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('request-finish-listener-failed'), {
      provider: 'mock',
      model: 'mock',
    })
    ctx.on('agent/request-finish', async () => {
      throw new Error('recovery failed')
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    expect(adapter.requests).toHaveLength(1)
    expect(agent.session.snapshotEvents().filter(event => event.type === 'turn/start')).toHaveLength(1)
    expect(agent.session.snapshotEvents().find(event => event.type === 'turn/end')).toMatchObject({
      type: 'turn/end',
      data: { reason: { kind: 'error' } },
    })
  })

  it('offers stop and max-tokens finishes and keeps each reply by default', async () => {
    const adapter = new MockAdapter([textResponse('done'), maxTokensResponse('cut')])
    const ctx = await harness(adapter)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('request-finish-kinds'), { provider: 'mock', model: 'mock' })
    const seen: { reason: FinishReason; logged: string[] }[] = []
    ctx.on('agent/request-finish', ({ agent: subject, reason }, next) => {
      seen.push({ reason, logged: assistantEvents(subject.session.snapshotEvents()) })
      return next()
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'second' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    // A reply that is not a failure is logged only after the listeners return.
    expect(seen).toEqual([
      { reason: { kind: 'stop' }, logged: [] },
      { reason: { kind: 'max-tokens' }, logged: ['assistant/message'] },
    ])
    expect(assistantEvents(agent.session.snapshotEvents())).toEqual(['assistant/message', 'assistant/message'])
    expect(agent.session.snapshotEvents().flatMap(event =>
      event.type === 'turn/end' ? [event.data.reason.kind] : [])).toEqual(['completed', 'max-tokens'])
  })

  it("gives listeners each attempt's stream id, config, usage and times", async () => {
    const adapter = new MockAdapter([fail('busy', 'RATE_LIMIT'), textResponse('done')])
    const ctx = await harness(adapter)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('request-finish-payload'), { provider: 'mock', model: 'mock' })
    const streamIds: string[] = []
    ctx.on('agent/assistant-stream', ({ frame }) => {
      if (frame.type === 'start') streamIds.push(frame.attemptId)
    })
    const seen: {
      attemptId: string
      config: unknown
      header: unknown
      usage: unknown
      startTime: number
      endTime: number
    }[] = []
    ctx.on('agent/request-finish', async ({ agent: subject, attemptId, config, reason, usage, startTime, endTime }) => {
      seen.push({ attemptId, config, header: subject.session.requestHeader()?.config, usage, startTime, endTime })
      return reason.kind === 'error' ? { kind: 'retry' } : undefined
    })

    const before = Date.now()
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    const after = Date.now()

    expect(seen.map(entry => entry.usage)).toEqual([undefined, { inputTokens: 10, outputTokens: 4 }])
    expect(seen.map(entry => entry.attemptId)).toEqual(streamIds)
    expect(new Set(streamIds).size).toBe(2)
    for (const entry of seen) {
      expect(entry.config).toMatchObject({ provider: 'mock', model: 'mock' })
      expect(entry.config).toEqual(entry.header)
    }
    // Each attempt ends no earlier than it starts, and the resent request starts after the discarded one ended.
    const times = seen.flatMap(entry => [entry.startTime, entry.endTime])
    expect(times).toEqual([...times].sort((a, b) => a - b))
    expect(Math.min(...times)).toBeGreaterThanOrEqual(before)
    expect(Math.max(...times)).toBeLessThanOrEqual(after)
  })

  it('logs a failed request as an attempt before its listeners run', async () => {
    const adapter = new MockAdapter([fail('busy', 'RATE_LIMIT')])
    const ctx = await harness(adapter)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('request-finish-failed-order'), { provider: 'mock', model: 'mock' })
    const logged: string[][] = []
    ctx.on('agent/request-finish', ({ agent: subject }, next) => {
      logged.push(assistantEvents(subject.session.snapshotEvents()))
      return next()
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    expect(logged).toEqual([['assistant/attempt']])
  })

  it('discards a reply as an attempt and resends when a listener retries a finish that is not a failure', async () => {
    const adapter = new MockAdapter([maxTokensResponse('cut'), textResponse('whole')])
    const ctx = await harness(adapter)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('request-finish-retry-cut'), { provider: 'mock', model: 'mock' })
    const ends: unknown[] = []
    ctx.on('agent/assistant-stream', ({ frame }) => {
      if (frame.type === 'end') ends.push(frame.outcome)
    })
    ctx.on('agent/request-finish', async ({ reason }, next) => {
      return reason.kind === 'max-tokens' ? { kind: 'retry' } : next()
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    expect(adapter.requests).toHaveLength(2)
    const events = agent.session.snapshotEvents()
    expect(assistantEvents(events)).toEqual(['assistant/attempt', 'assistant/message'])
    expect(ends).toEqual([
      expect.objectContaining({ kind: 'committed', eventType: 'assistant/attempt' }),
      expect.objectContaining({ kind: 'committed', eventType: 'assistant/message' }),
    ])
    expect(events.filter(event => event.type === 'turn/start')).toHaveLength(1)
    expect(events.find(event => event.type === 'turn/end')).toMatchObject({
      type: 'turn/end',
      data: { reason: { kind: 'completed' } },
    })
  })

  it('logs a reply once when a listener discards it, before the listener returns and the request is sent again', async () => {
    const adapter = new MockAdapter([maxTokensResponse('cut'), textResponse('whole')])
    const ctx = await harness(adapter)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('request-finish-discard'), { provider: 'mock', model: 'mock' })
    const seen: { before: string[]; logged: string[]; requests: number }[] = []
    ctx.on('agent/request-finish', async ({ agent: subject, reason, discardAttempt }, next) => {
      if (reason.kind !== 'max-tokens') return next()
      const before = assistantEvents(subject.session.snapshotEvents())
      discardAttempt()
      discardAttempt()
      seen.push({ before, logged: assistantEvents(subject.session.snapshotEvents()), requests: adapter.requests.length })
      return { kind: 'retry' }
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    expect(seen).toEqual([{ before: [], logged: ['assistant/attempt'], requests: 1 }])
    expect(adapter.requests).toHaveLength(2)
    expect(assistantEvents(agent.session.snapshotEvents())).toEqual(['assistant/attempt', 'assistant/message'])
  })

  it('sends the request again after a listener discarded the reply, although the listeners return no action', async () => {
    const adapter = new MockAdapter([maxTokensResponse('cut'), textResponse('whole')])
    const ctx = await harness(adapter)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('request-finish-discard-no-action'), { provider: 'mock', model: 'mock' })
    ctx.on('agent/request-finish', async ({ reason, discardAttempt }, next) => {
      if (reason.kind === 'max-tokens') discardAttempt()
      return next()
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    expect(adapter.requests).toHaveLength(2)
    const events = agent.session.snapshotEvents()
    expect(assistantEvents(events)).toEqual(['assistant/attempt', 'assistant/message'])
    expect(events.find(event => event.type === 'turn/end')).toMatchObject({
      type: 'turn/end',
      data: { reason: { kind: 'completed' } },
    })
  })

  it('leaves a failed attempt to the returned action when a listener discards it', async () => {
    const adapter = new MockAdapter([fail('busy', 'RATE_LIMIT'), textResponse('unused')])
    const ctx = await harness(adapter)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('request-finish-discard-failed'), { provider: 'mock', model: 'mock' })
    ctx.on('agent/request-finish', async ({ discardAttempt }, next) => {
      discardAttempt()
      return next()
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    expect(adapter.requests).toHaveLength(1)
    const events = agent.session.snapshotEvents()
    expect(assistantEvents(events)).toEqual(['assistant/attempt'])
    expect(events.find(event => event.type === 'turn/end')).toMatchObject({
      type: 'turn/end',
      data: { reason: { kind: 'error' } },
    })
  })

  it('fails the turn without resending when a listener throws after discarding the reply', async () => {
    const adapter = new MockAdapter([maxTokensResponse('cut'), textResponse('unused')])
    const ctx = await harness(adapter)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('request-finish-discard-throws'), { provider: 'mock', model: 'mock' })
    ctx.on('agent/request-finish', async ({ discardAttempt }) => {
      discardAttempt()
      throw new Error('recovery failed')
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    expect(adapter.requests).toHaveLength(1)
    const events = agent.session.snapshotEvents()
    expect(assistantEvents(events)).toEqual(['assistant/attempt'])
    expect(events.find(event => event.type === 'turn/end')).toMatchObject({
      type: 'turn/end',
      data: { reason: { kind: 'error' } },
    })
  })

  it('does not resend when the turn is cancelled after a listener discarded the reply', async () => {
    const adapter = new MockAdapter([maxTokensResponse('cut'), textResponse('unused')])
    const ctx = await harness(adapter)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('request-finish-discard-cancel'), { provider: 'mock', model: 'mock' })
    ctx.on('agent/request-finish', async ({ agent: subject, discardAttempt }) => {
      discardAttempt()
      subject.cancel({ kind: 'user' })
      return { kind: 'retry' as const }
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    expect(adapter.requests).toHaveLength(1)
    const events = agent.session.snapshotEvents()
    expect(assistantEvents(events)).toEqual(['assistant/attempt'])
    expect(events.find(event => event.type === 'turn/end')).toMatchObject({
      type: 'turn/end',
      data: { reason: { kind: 'aborted', reason: { kind: 'user' } } },
    })
  })

  it('stops the listener when the turn is cancelled while the discarded reply is logged', async () => {
    const adapter = new MockAdapter([maxTokensResponse('cut'), textResponse('unused')])
    const ctx = await harness(adapter)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('request-finish-cancel-at-attempt'), { provider: 'mock', model: 'mock' })
    let ran = false
    ctx.on('session/event', (_session, event) => {
      if (event.type === 'assistant/attempt') agent.cancel({ kind: 'user' })
    })
    ctx.on('agent/request-finish', async ({ discardAttempt }) => {
      discardAttempt()
      ran = true
      return { kind: 'retry' as const }
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    expect(ran).toBe(false)
    expect(adapter.requests).toHaveLength(1)
    const events = agent.session.snapshotEvents()
    expect(assistantEvents(events)).toEqual(['assistant/attempt'])
    expect(events.find(event => event.type === 'turn/end')).toMatchObject({
      type: 'turn/end',
      data: { reason: { kind: 'aborted', reason: { kind: 'user' } } },
    })
  })

  it('does not discard a reply once the turn is cancelled', async () => {
    const adapter = new MockAdapter([textResponse('whole'), textResponse('unused')])
    const ctx = await harness(adapter)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('request-finish-discard-after-cancel'), { provider: 'mock', model: 'mock' })
    ctx.on('agent/request-finish', async ({ agent: subject, discardAttempt }) => {
      subject.cancel({ kind: 'user' })
      discardAttempt()
      return { kind: 'retry' as const }
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    expect(adapter.requests).toHaveLength(1)
    const events = agent.session.snapshotEvents()
    expect(assistantEvents(events)).toEqual(['assistant/message'])
    expect(events.find(event => event.type === 'assistant/message')).toMatchObject({ data: { interrupted: true } })
  })

  it('keeps the received text as an interrupted message when cancellation lands during a listener', async () => {
    const adapter = new MockAdapter([textResponse('whole'), textResponse('unused')])
    const ctx = await harness(adapter)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('request-finish-cancel-reply'), { provider: 'mock', model: 'mock' })
    ctx.on('agent/request-finish', async ({ agent: subject }) => {
      subject.cancel({ kind: 'user' })
      return { kind: 'retry' }
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    expect(adapter.requests).toHaveLength(1)
    const events = agent.session.snapshotEvents()
    expect(assistantEvents(events)).toEqual(['assistant/message'])
    expect(events.find(event => event.type === 'assistant/message')).toMatchObject({
      data: { interrupted: true, message: { content: [{ type: 'text', text: 'whole' }] } },
    })
    expect(events.find(event => event.type === 'turn/end')).toMatchObject({
      type: 'turn/end',
      data: { reason: { kind: 'aborted', reason: { kind: 'user' } } },
    })
  })

  it('records the reply as an attempt when a listener throws for a finish that is not a failure', async () => {
    const adapter = new MockAdapter([textResponse('whole'), textResponse('unused')])
    const ctx = await harness(adapter)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('request-finish-listener-throws'), { provider: 'mock', model: 'mock' })
    ctx.on('agent/request-finish', async () => {
      throw new Error('listener failed')
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    expect(adapter.requests).toHaveLength(1)
    const events = agent.session.snapshotEvents()
    expect(assistantEvents(events)).toEqual(['assistant/attempt'])
    expect(events.find(event => event.type === 'turn/end')).toMatchObject({
      type: 'turn/end',
      data: { reason: { kind: 'error' } },
    })
  })
})
