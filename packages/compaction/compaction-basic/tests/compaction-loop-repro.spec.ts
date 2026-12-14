import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { toolPairingBalancedAfter, toolPairingBalancedBefore } from '@deepseek-ai/dsh-compaction'
import { createUserMessage, createSystemMessage, CONTEXT_WINDOW_EXCEEDED_CODE, LlmError, markAgentLoopRequest, resolveRetryPolicy , createMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, GenerateOptions, LlmResolvedModelInfo, ResolvedRetryPolicy, StreamChunk } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'
import { type ToolCallId, LlmAdapter } from '@deepseek-ai/dsh-llm'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createUnpublishedSession, MemorySessionDataService, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { bindScopeParent, createScope } from '@deepseek-ai/dsh-scope'
import * as LlmRetry from '@deepseek-ai/dsh-llm-retry'
import { type SessionId, type SessionEvent, type SurfaceEvent } from '@deepseek-ai/dsh-session'

/**
 * CBR-001 regression through the real loop. A replacement checkpoint has a high
 * log seq at the surface head and carries no tool pair, so both adjacent cuts
 * must be safe and re-compacting that checkpoint alone must succeed. This pins
 * surface-position semantics rather than raw-log scanning.
 */

class ReproCompactionEngine extends BasicCompactionEngine {
  override async summarize(): Promise<{ summary: ContentBlock[]; provider: string; model: string }> {
    return {
      summary: [{ type: 'text', text: 'CHECKPOINT SUMMARY' }],
      provider: 'mock',
      model: 'stub',
    }
  }
}

/** Each call emits one tool-call until exhausted, then a final text answer. */
class StepwiseToolAdapter extends LlmAdapter {
  calls = 0
  constructor(private toolSteps: number) {
    super()
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      context: { contextWindow: 400 },
    })
  }

  async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    const n = this.calls
    this.calls += 1
    if (n < this.toolSteps) {
      const id = brandString<ToolCallId>(`c${n}`)
      const args = `{"i":${n}}`
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: `step ${n}` } }
      yield { type: 'block-start', index: 1, blockType: 'tool-call' }
      yield { type: 'block-end', index: 1, block: { type: 'tool-call', id, name: 'work', arguments: args } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'all done' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

/** First conversation request overflows, then the rebuilt retry succeeds. */
class OverflowRecoveryAdapter extends LlmAdapter {
  readonly conversationRequests: GenerateOptions[] = []
  readonly summaryRequests: GenerateOptions[] = []
  private readonly retryPolicy = resolveRetryPolicy({
    mode: 'normal',
    maxRetries: 1,
    backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 },
  }, 'compaction test provider retryPolicy')

  constructor(
    private readonly delivery: 'thrown' | 'in-band',
    private readonly transientAfterOverflow = false,
  ) {
    super()
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      context: { contextWindow: 4_096 },
    })
  }

  override providerRetryPolicy(_provider: string): ResolvedRetryPolicy {
    return this.retryPolicy
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    // The cache-reusing summarizer replays the conversation prefix and marks
    // its call only by the compaction instruction in the trailing user message.
    const trailing = options.messages.at(-1)?.content
      .map(block => (block.type === 'text' ? block.text : ''))
      .join('') ?? ''
    if (trailing.includes('CONTEXT CHECKPOINT COMPACTION')) {
      this.summaryRequests.push(options)
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'RECOVERY CHECKPOINT' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }

    this.conversationRequests.push(options)
    if (this.conversationRequests.length === 1) {
      if (this.delivery === 'thrown') {
        throw new LlmError('request too large for model context', CONTEXT_WINDOW_EXCEEDED_CODE)
      }
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            message: 'request too large for model context',
            code: CONTEXT_WINDOW_EXCEEDED_CODE,
          },
        },
      }
      return
    }
    if (this.transientAfterOverflow && this.conversationRequests.length === 2) {
      throw new LlmError('temporary provider outage', 'SERVER')
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'recovered' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function harness(toolSteps: number): Promise<{ ctx: Context; compact: ReproCompactionEngine }> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(TokenMeter)
  ctx.llm.registerAdapter(['mock'], new StepwiseToolAdapter(toolSteps))
  ctx.tools.register(defineContentToolFixture({
    name: 'work',
    description: 'does work',
    parameters: { i: { type: 'number' } },
    async execute() {
      return [{ type: 'text', text: 'work result' }]
    },
  }))
  // Small window so several tool steps cross the threshold and compaction
  // fires within the runaway turn after enough history can shrink.
  const compact = new ReproCompactionEngine(ctx, {
    auto: true,
    headroomTokens: 0,
    thresholdRatio: 0.5,
    quoteTokens: 50,
    maxTokens: 8192,
  })
  return { ctx, compact }
}

function waitForIdle(ctx: Context, agent: Agent): Promise<void> {
  return new Promise((resolve) => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject === agent && status === 'idle') {
        dispose()
        resolve()
      }
    })
  })
}

async function overflowHistorySeed(ctx: Context): Promise<readonly SessionEvent[]> {
  const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('overflow-history-seed') })
  for (let turn = 1; turn <= 2; turn += 1) {
    const sentinel = turn === 1 ? 'OLD HISTORY SENTINEL' : 'RECENT HISTORY'
    session.append('turn/start', {
      turn,
    })
    session.append('step/start', { turn, step: 1 })
    if (turn === 1) {
      session.append('system/message', {
        turn, step: 1, message: createMessage({ role: 'system', content: [], source: { kind: 'system-prompt', sections: [] } }),
      }, { surfaceOp: 'append' })
    }
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `${sentinel} ${'old context '.repeat(200)}` }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('assistant/message', {
      stream: [],
      turn,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: `historical response ${turn} ${'detail '.repeat(200)}` }],
        source: {
          kind: 'model',
          ...{ provider: 'mock', model: 'mock' },
        },
      }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn, step: 1 })
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  return session.snapshotEvents()
}

describe('CBR-001: a real-loop checkpoint is a valid boundary on both sides', () => {
  it('uses the recorded model selection for post-step pressure', async () => {
    const { ctx } = await harness(8)
    try {
      const agent = await ctx.agentLoop.create(brandString<SessionId>('routed-pressure'), {
        provider: 'unconfigured-agent-fallback',
        model: 'unconfigured-agent-fallback',
      })
      agent.model.select({ provider: 'mock', model: 'mock' })
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'do a routed multi-step task' }], source: { kind: 'user' } }))
      await waitForIdle(ctx, agent)

      expect(agent.session.requestHeader()?.config.model).toBe('mock')
      expect(agent.session.snapshotEvents().some(event => event.type === 'compaction/summary')).toBe(true)
      expect(agent.session.snapshotEvents().at(-1)).toMatchObject({
        type: 'turn/end',
        data: { reason: { kind: 'completed' } },
      })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('runs automatic pressure between the completed tool step and the next step', async () => {
    const { ctx } = await harness(8)
    try {
      const agent = await ctx.agentLoop.create(brandString<SessionId>('post-step-order'), { provider: 'mock', model: 'mock' })
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'do tool work' }], source: { kind: 'user' } }))
      await waitForIdle(ctx, agent)

      const events = agent.session.snapshotEvents()
      const compactStart = events.find(event => event.type === 'compaction/start')
      expect(compactStart).toBeDefined()
      const precedingResult = events.findLast(event =>
        event.type === 'tool/result' && event.seq < compactStart!.seq,
      )
      if (precedingResult?.type !== 'tool/result') throw new Error('expected a durable tool result before compaction')
      const precedingStepEnd = events.find(event =>
        event.type === 'step/end'
        && event.data.step === precedingResult.data.step
        && event.seq > precedingResult.seq,
      )
      const nextStepStart = events.find(event =>
        event.type === 'step/start'
        && event.data.step === precedingResult.data.step + 1
        && event.seq > compactStart!.seq,
      )
      expect(precedingResult.seq).toBeLessThan(compactStart!.seq)
      expect(precedingStepEnd!.seq).toBeLessThan(compactStart!.seq)
      expect(compactStart!.seq).toBeLessThan(nextStepStart!.seq)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('the head checkpoint the loop lands is a balanced cut on both sides', async () => {
    const { ctx } = await harness(8)
    try {
      const agent = await ctx.agentLoop.create(brandString<SessionId>('repro'), { provider: 'mock', model: 'mock' })
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'do a long multi-step task' }], source: { kind: 'user' } }))
      await waitForIdle(ctx, agent)

      const events = agent.session.snapshotEvents()
      // A compaction ran: at least one checkpoint landed on the surface.
      const checkpoints = events.filter(
        (e): e is SurfaceEvent =>
          e.type === 'user/message'
          && typeof (e as SurfaceEvent).surfaceOp === 'object',
      )
      expect(checkpoints.length).toBeGreaterThan(0)

      // High log position does not make a text-only checkpoint mid-step; both
      // its start and end cuts are balanced in surface order.
      const nodes = agent.session.surface.nodes
      for (const cp of checkpoints) {
        const index = nodes.indexOf(cp.seq)
        if (index === -1) continue // shadowed by a later checkpoint — no longer an edge.
        expect(toolPairingBalancedBefore(agent.session, cp.seq),
          `checkpoint seq ${cp.seq} must be a balanced region START`).toBe(true)
        expect(toolPairingBalancedAfter(agent.session, cp.seq),
          `checkpoint seq ${cp.seq} must be a balanced region END`).toBe(true)
      }
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('token pressure after loop-admitted system prompts', () => {
  let fixtureCtx!: Context
  beforeEach(async () => {
    fixtureCtx = new Context()
    await fixtureCtx.plugin(MemorySessionDataService)
  })
  afterEach(async () => {
    await fixtureCtx.fiber.dispose()
  })

  it.each([false, true])('counts accumulated prompt updates once with retry=%s', async (retry) => {
    const ctx = new Context()
    const requests: GenerateOptions[] = []
    const usage = { inputTokens: 1000, cacheReadTokens: 100, outputTokens: 10 }
    const adapter = new class extends StepwiseToolAdapter {
      override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        requests.push(options)
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'answer' } }
        yield { type: 'usage', usage }
        yield retry && requests.length === 1
          ? { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'retry me' } } }
          : { type: 'finish', reason: { kind: 'stop' } }
      }
    }(0)
    try {
      await mountAgentLoopTestDependencies(ctx)
      await ctx.plugin(AgentLoop, {})
      await ctx.plugin(TokenMeter)
      ctx.llm.registerAdapter(['mock'], adapter)
      let prompt = 'initial guidance '.repeat(8)
      ctx.systemPrompt.section({ name: 'meter-test', order: 0, complete: true, text: () => prompt })
      ctx.on('agent/request', async (_payload, next) => ({ ...await next(), temperature: 0.5 }))
      ctx.on('agent/request-finish', async ({ agent, turn, step, reason }, next) => {
        if (reason.kind !== 'error') return next()
        const action = await next()
        if (action !== undefined) return action
        const node = agent.session.surface.nodes[0]!
        agent.session.append('system/message', {
          turn,
          step,
          // Attributed without sections: a message without `source.sections` would request a rebuild.
          message: { ...createSystemMessage('retry guidance'), source: { kind: 'system-prompt', sections: [] } },
        }, { surfaceOp: { op: 'replace', startSeq: node, endSeq: node }, sourceEventSeqs: [node] })
        return { kind: 'retry' }
      })
      const agent = await ctx.agentLoop.create(brandString<SessionId>('prompt-pressure'), { provider: 'mock', model: 'mock' })
      // Eager replay must observe the same anchor as a fresh reader of the finished log.
      ctx.tokenMeter.measure(agent.session)
      for (const nextPrompt of [prompt, 'expanded guidance '.repeat(20), 'short', '']) {
        prompt = nextPrompt
        agent.followup(createUserMessage({ content: [{ type: 'text', text: 'question' }], source: { kind: 'user' } }))
        await agent.whenIdle()
        expect(agent.session.snapshotEvents().at(-1)).toMatchObject({
          type: 'turn/end', data: { reason: { kind: 'completed' } },
        })
        const measured = ctx.tokenMeter.measure(agent.session)
        expect(measured.baseline).toEqual({ kind: 'usage', tokens: 1110, usage })
        expect(measured.surfaceDeltaTokens).toBe(0)
        expect(measured.totalTokens).toBe(1110)
        const replay = await createUnpublishedSession(fixtureCtx, { id: brandString<SessionId>('prompt-pressure-replay'), seed: agent.session.snapshotEvents() })
        expect(ctx.tokenMeter.measure(replay)).toMatchObject({
          baseline: measured.baseline, surfaceDeltaTokens: 0, totalTokens: 1110, nodes: measured.nodes,
        })
      }
      const events = agent.session.snapshotEvents()
      const prompts = events.filter(event => event.type === 'system/message')
      expect(prompts[0]?.surfaceOp).toBe('append')
      expect(prompts.filter(event => typeof event.surfaceOp === 'object')).toHaveLength(retry ? 1 : 0)
      expect(prompts.filter(event => event.surfaceOp === 'append')).toHaveLength(4)
      for (const event of prompts) {
        expect(events.find(start => start.type === 'step/start'
          && start.data.turn === event.data.turn && start.data.step === event.data.step)?.seq)
          .toBeLessThan(event.seq)
      }
      expect(requests).toHaveLength(retry ? 5 : 4)
      expect(requests.every(request => request.temperature === 0.5)).toBe(true)
      expect(events.filter(event => event.type === 'assistant/attempt')).toHaveLength(retry ? 1 : 0)
      expect(events.filter(event => event.type === 'step/start')).toHaveLength(4)
      expect(requests[0]?.messages[0]?.content.at(-1)).toEqual({ type: 'text', text: 'initial guidance '.repeat(8).trim() })
      if (retry) {
        expect(requests[1]?.messages[0]?.content).toEqual([{ type: 'text', text: 'retry guidance' }])
        expect(requests[1]?.messages.filter(message => message.role === 'system')).toHaveLength(1)
      }
      const finalPrompts = requests.at(-1)?.messages.filter(message => message.role === 'system')
      expect(finalPrompts).toHaveLength(4)
      expect(finalPrompts?.at(-1)?.content.map(block => block.type === 'text' ? block.text : '').join(''))
        .toBe('From this point onward, none of the earlier system-prompt sections apply.')
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('context-overflow recovery across the real loop and compaction-basic', () => {
  let fixtureCtx!: Context
  beforeEach(async () => {
    fixtureCtx = new Context()
    await fixtureCtx.plugin(MemorySessionDataService)
  })
  afterEach(async () => {
    await fixtureCtx.fiber.dispose()
  })

  it.each(['thrown', 'in-band'] as const)(
    'force-compacts a %s overflow within the retried step',
    async (delivery) => {
      const ctx = new Context()
      const adapter = new OverflowRecoveryAdapter(delivery)
      await mountAgentLoopTestDependencies(ctx)
      await ctx.plugin(AgentLoop, {})
      await ctx.plugin(TokenMeter)
      ctx.llm.registerAdapter(['mock'], adapter)
      await ctx.plugin(BasicCompactionEngine, {
        headroomTokens: 0,
        thresholdRatio: 1,
        quoteTokens: 100,
        maxTokens: 64,
        maxOverflowRetries: 1,
      })

      try {
        const data = await ctx.sessionData.create(
          brandString<SessionId>(`overflow-${delivery}`),
          undefined,
          { seed: await overflowHistorySeed(fixtureCtx) },
        )
        const { agent } = await ctx.agents.createFromData(data, {
          agentOptions: {
            provider: 'unconfigured-agent-fallback',
            model: 'unconfigured-agent-fallback',
          },
        })

        agent.model.select({ provider: 'mock', model: 'mock' })
        agent.followup(createUserMessage({ content: [{ type: 'text', text: 'continue from history' }], source: { kind: 'user' } }))
        await agent.whenIdle()

        expect(adapter.conversationRequests).toHaveLength(2)
        expect(adapter.summaryRequests).toHaveLength(1)
        const instruction = adapter.summaryRequests[0]!.messages.at(-1)?.content
          .map(block => (block.type === 'text' ? block.text : ''))
          .join('') ?? ''
        expect(instruction).toContain('CONTEXT CHECKPOINT COMPACTION')
        expect(instruction).toContain('What remains to be done (clear next steps)')
        expect(JSON.stringify(adapter.conversationRequests[0]!.messages)).toContain('OLD HISTORY SENTINEL')
        const retry = JSON.stringify(adapter.conversationRequests[1]!.messages)
        expect(retry).toContain('RECOVERY CHECKPOINT')
        expect(retry).not.toContain('OLD HISTORY SENTINEL')

        const events = agent.session.snapshotEvents()
        const stepStart = events.find(event =>
          event.type === 'step/start' && event.data.turn === 3 && event.data.step === 1,
        )!
        const stepEnd = events.find(event =>
          event.type === 'step/end' && event.data.turn === 3 && event.data.step === 1,
        )!
        const compaction = events.filter(event =>
          event.type === 'compaction/start'
          || event.type === 'compaction/summary'
          || event.type === 'compaction/end',
        )
        expect(compaction.map(event => event.type)).toEqual([
          'compaction/start',
          'compaction/summary',
          'compaction/end',
        ])
        expect(compaction.every(event =>
          event.seq > stepStart.seq && event.seq < stepEnd.seq,
        )).toBe(true)
        expect(events.filter(event => event.type === 'turn/start').slice(-1).map(event => event.data.turn))
          .toEqual([3])
        expect(events.filter(event => event.type === 'step/start' && event.data.turn === 3))
          .toHaveLength(1)
        expect(events.at(-1)).toMatchObject({
          type: 'turn/end',
          data: { reason: { kind: 'completed' } },
        })
      } finally {
        await ctx.fiber.dispose()
      }
    },
  )

  it('keeps context-overflow and transient retry budgets independent in one sequence', async () => {
    const ctx = new Context()
    const adapter = new OverflowRecoveryAdapter('thrown', true)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(LlmRetry)
    await ctx.plugin(AgentLoop, {})
    await ctx.plugin(TokenMeter)
    ctx.llm.registerAdapter(['mock'], adapter)
    await ctx.plugin(BasicCompactionEngine, {
      headroomTokens: 0,
      thresholdRatio: 1,
      quoteTokens: 100,
      maxTokens: 64,
      maxOverflowRetries: 1,
    })

    try {
      const data = await ctx.sessionData.create(
        brandString<SessionId>('alternating-recovery'),
        undefined,
        { seed: await overflowHistorySeed(fixtureCtx) },
      )
      const { agent } = await ctx.agents.createFromData(data, { agentOptions: { provider: 'mock', model: 'mock' } })
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'continue from history' }], source: { kind: 'user' } }))
      await agent.whenIdle()

      expect(adapter.conversationRequests).toHaveLength(3)
      expect(adapter.summaryRequests).toHaveLength(1)
      expect(agent.session.snapshotEvents().filter(event => event.type === 'llm/retry').map(event => event.data))
        .toEqual([expect.objectContaining({ turn: 3, step: 1, retry: 1, failure: { message: 'temporary provider outage', code: 'SERVER' } })])
      expect(agent.session.snapshotEvents().filter(event => event.type === 'turn/start').slice(-1).map(event => event.data.turn))
        .toEqual([3])
      expect(agent.session.snapshotEvents().at(-1)).toMatchObject({
        type: 'turn/end',
        data: { reason: { kind: 'completed' } },
      })
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

const SMALL_WINDOW = 4_000

/** `big` accepts every request; `small` counts one token per character and rejects above its window. */
class TwoWindowAdapter extends LlmAdapter {
  readonly requests: Array<{ kind: 'chat' | 'summary'; model: string; overflow: boolean }> = []

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      context: { contextWindow: model === 'small' ? SMALL_WINDOW : 1_000_000 },
    })
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const characters = options.messages.reduce((total, message) => total + message.content
      .reduce((sum, block) => sum + (block.type === 'text' ? block.text.length : 0), 0), 0)
    const kind = options.purpose === 'compaction' ? 'summary' : 'chat'
    const overflow = options.model === 'small' && characters > SMALL_WINDOW
    this.requests.push({ kind, model: options.model, overflow })
    if (overflow) {
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: { message: `prompt is too long: ${characters} tokens > ${SMALL_WINDOW} maximum`, code: CONTEXT_WINDOW_EXCEEDED_CODE },
        },
      }
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: kind === 'summary' ? 'SWITCH CHECKPOINT' : 'answer' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

describe('summary route after a switch to a model that undercounts in the estimate', () => {
  /**
   * Four `big` turns of CJK text: the fixed heuristic prices the history near
   * 2,000 tokens, below the 3,200-token `small` threshold, so the switch check
   * admits the request, while `small` counts about 8,000 tokens and rejects it.
   */
  async function switchedHistory(maxOverflowRetries: number): Promise<{
    ctx: Context
    adapter: TwoWindowAdapter
    compact: BasicCompactionEngine
    agent: Agent
    prompt: (text: string) => Promise<void>
  }> {
    const ctx = new Context()
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, {})
    await ctx.plugin(TokenMeter)
    const adapter = new TwoWindowAdapter()
    ctx.llm.registerAdapter(['big', 'small', 'other'], adapter)
    const compact = new BasicCompactionEngine(ctx, { headroomTokens: 0, maxTokens: 64, maxOverflowRetries })
    const agent = await ctx.agentLoop.create(brandString<SessionId>(`switch-${maxOverflowRetries}`), { provider: 'big', model: 'big' })
    const prompt = async (text: string): Promise<void> => {
      agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
      await agent.whenIdle()
    }
    for (let turn = 0; turn < 4; turn += 1) await prompt('上下文'.repeat(667))
    adapter.requests.length = 0
    agent.model.select({ provider: 'small', model: 'small' })
    return { ctx, adapter, compact, agent, prompt }
  }

  it('recovers the overflowed request by summarizing on the route that last answered', async () => {
    const { ctx, adapter, agent, prompt } = await switchedHistory(1)
    try {
      await prompt('继续')

      expect(adapter.requests).toEqual([
        { kind: 'chat', model: 'small', overflow: true },
        { kind: 'summary', model: 'big', overflow: false },
        { kind: 'chat', model: 'small', overflow: false },
      ])
      const events = agent.session.snapshotEvents()
      expect(events.findLast(event => event.type === 'compaction/summary')?.data)
        .toMatchObject({ provider: 'big', model: 'big' })
      expect(events.at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
      expect(agent.session.requestHeader()?.config.model).toBe('small')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('summarizes manual compaction on the route that last answered, not the failed header or a pending selection', async () => {
    const { ctx, adapter, compact, agent, prompt } = await switchedHistory(0)
    try {
      await prompt('继续')
      expect(adapter.requests).toEqual([{ kind: 'chat', model: 'small', overflow: true }])
      expect(agent.session.snapshotEvents().at(-1)).toMatchObject({
        type: 'turn/end', data: { reason: { kind: 'error', error: { code: CONTEXT_WINDOW_EXCEEDED_CODE } } },
      })
      expect(agent.session.requestHeader()?.config.model).toBe('small')

      adapter.requests.length = 0
      agent.model.select({ provider: 'other', model: 'other' })
      const result = await compact.compactNow(agent, new AbortController().signal)

      expect(adapter.requests).toEqual([{ kind: 'summary', model: 'big', overflow: false }])
      expect(result?.summary).toEqual([{ type: 'text', text: 'SWITCH CHECKPOINT' }])
      expect(agent.model.current()).toMatchObject({ provider: 'other', model: 'other' })
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('model-switch pressure before the step opens', () => {
  it('returns the prompt to the queue when Stop interrupts the switch summary', async () => {
    const ctx = new Context()
    const summarizing = Promise.withResolvers<undefined>()
    class StoppableEngine extends BasicCompactionEngine {
      override async summarize(
        _input: unknown, _agent: Agent, signal?: AbortSignal,
      ): Promise<{ summary: ContentBlock[]; provider: string; model: string }> {
        summarizing.resolve(undefined)
        await new Promise<never>((_resolve, reject) => {
          signal?.addEventListener('abort', () => { reject(signal.reason as Error) }, { once: true })
        })
        throw new Error('unreachable')
      }
    }
    const adapter = new class extends LlmAdapter {
      override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
        return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: provider === 'small' ? 300 : 100_000 } })
      }

      override async * stream(): AsyncIterable<StreamChunk> {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'answer '.repeat(200) } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }()
    try {
      await mountAgentLoopTestDependencies(ctx)
      await ctx.plugin(AgentLoop, {})
      await ctx.plugin(TokenMeter)
      ctx.llm.registerAdapter(['mock', 'small'], adapter)
      void new StoppableEngine(ctx, { auto: true, headroomTokens: 0, maxTokens: 32, thresholdRatio: 0.5, quoteTokens: 0 })
      const agent = await ctx.agentLoop.create(brandString<SessionId>('switch-stop'), { provider: 'mock', model: 'mock' })
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } }))
      await agent.whenIdle()
      expect(ctx.tokenMeter.measure(agent.session).totalTokens).toBeGreaterThan(300)

      agent.model.select({ provider: 'small', model: 'small' })
      const stopped = createUserMessage({ content: [{ type: 'text', text: 'after the switch' }], source: { kind: 'user' } })
      agent.followup(stopped)
      await summarizing.promise
      agent.cancel({ kind: 'user' }, { keepInbox: true })
      await agent.whenIdle()

      const events = agent.session.snapshotEvents()
      expect(events.filter(event => event.type === 'step/start')).toHaveLength(1)
      expect(events.some(event => event.type === 'user/message' && event.data.id === stopped.id)).toBe(false)
      expect(events.at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: 'user' } } } })
      expect(agent.inbox.nextTurn).toEqual([stopped])
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

const CONFIGURED_CAP = 4_000

/** Cuts a conversation reply whenever its request arrives with a cap below the configured one. */
class LoweredCapAdapter extends LlmAdapter {
  readonly sentCaps: (number | undefined)[] = []
  summaryRequests = 0

  constructor(
    private readonly contextWindow: number,
    private readonly behavior: { summary?: 'fail'; retryMode?: 'normal' | 'always'; reply?: 'always-cut' | 'never-cut' },
  ) {
    super()
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: this.contextWindow } })
  }

  override providerRetryPolicy(_provider: string): ResolvedRetryPolicy {
    return resolveRetryPolicy({
      mode: this.behavior.retryMode ?? 'normal',
      maxRetries: 1,
      backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 },
    }, 'lowered cap test retryPolicy')
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (options.purpose === 'compaction') {
      this.summaryRequests += 1
      if (this.behavior.summary === 'fail') {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'BAD_REQUEST', message: 'summary refused' } } }
        return
      }
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'RECOVERY CHECKPOINT' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    this.sentCaps.push(options.maxTokens)
    const cut = this.behavior.reply === 'always-cut'
      || (this.behavior.reply !== 'never-cut' && options.maxTokens !== undefined && options.maxTokens < CONFIGURED_CAP)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: cut ? 'partial reply' : 'whole reply' } }
    yield { type: 'finish', reason: { kind: cut ? 'max-tokens' : 'stop' } }
  }
}

describe('conversation output cap fitted to the context window', () => {
  let fixtureCtx!: Context
  beforeEach(async () => {
    fixtureCtx = new Context()
    await fixtureCtx.plugin(MemorySessionDataService)
  })
  afterEach(async () => {
    await fixtureCtx.fiber.dispose()
  })

  /**
   * One turn on a route whose window leaves less room than the configured
   * 4,000-token cap but keeps the history below the compaction threshold:
   * 6,600 tokens over the two seeded turns, 4,400 over an empty session.
   */
  async function turn(
    name: string,
    options: {
      seeded: boolean
      llmRetry?: boolean
      behavior?: ConstructorParameters<typeof LoweredCapAdapter>[1]
      /** Mount the Agent's instance in a parent scope beside another scope's instance, the way presets do. */
      scoped?: boolean
    },
  ): Promise<{ ctx: Context; adapter: LoweredCapAdapter; agent: Agent; events: readonly SessionEvent[] }> {
    const ctx = new Context()
    const adapter = new LoweredCapAdapter(options.seeded ? 6_600 : 4_400, options.behavior ?? {})
    await mountAgentLoopTestDependencies(ctx)
    if (options.llmRetry === true) await ctx.plugin(LlmRetry)
    await ctx.plugin(AgentLoop, {})
    await ctx.plugin(TokenMeter)
    ctx.llm.registerAdapter(['mock'], adapter)
    const config = { headroomTokens: 0, thresholdRatio: 1, quoteTokens: 100, maxTokens: 64, maxOverflowRetries: 1 }
    const scope = {}
    if (options.scoped === true) {
      // Each scope has its own `compaction` service; both share `llm`.
      for (const key of [scope, {}]) await createScope(ctx, key).ctx.isolate('compaction').plugin(BasicCompactionEngine, config)
    } else {
      await ctx.plugin(BasicCompactionEngine, config)
    }
    const { agent } = await ctx.agents.create({
      sessionId: brandString<SessionId>(name),
      ...options.seeded ? { seed: await overflowHistorySeed(fixtureCtx) } : {},
      agentOptions: { provider: 'mock', model: 'mock', maxTokens: CONFIGURED_CAP },
    })
    if (options.scoped === true) bindScopeParent(agent, scope)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'continue from history' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    return { ctx, adapter, agent, events: agent.session.snapshotEvents() }
  }

  /** Terminal finish reasons of the turn's model calls, in log order. */
  function finishes(events: readonly SessionEvent[]): unknown[] {
    return events.flatMap((event) => {
      if (event.type !== 'assistant/attempt' && event.type !== 'assistant/message') return []
      const last = event.data.stream.at(-1)
      return last?.type === 'chunk' && last.chunk.type === 'finish' ? [{ type: event.type, reason: last.chunk.reason }] : []
    })
  }

  it.each([
    { name: 'without llm-retry', llmRetry: false, retryMode: 'normal' as const },
    { name: 'with llm-retry in normal mode', llmRetry: true, retryMode: 'normal' as const },
    { name: 'with llm-retry in always mode', llmRetry: true, retryMode: 'always' as const },
  ])('compacts and regenerates a reply cut at the lowered cap $name', async ({ name, llmRetry, retryMode }) => {
    const { ctx, adapter, agent, events } = await turn(`cut-recovered-${name.replaceAll(' ', '-')}`, {
      seeded: true, llmRetry, behavior: { retryMode },
    })
    try {
      const [lowered] = adapter.sentCaps
      expect(lowered).toBeLessThan(CONFIGURED_CAP)
      expect(adapter.sentCaps).toEqual([lowered, CONFIGURED_CAP])
      expect(adapter.summaryRequests).toBe(1)
      expect(finishes(events)).toEqual([
        {
          type: 'assistant/attempt',
          reason: {
            kind: 'error',
            failure: {
              code: CONTEXT_WINDOW_EXCEEDED_CODE,
              message: `The reply stopped at an output cap of ${lowered} tokens, lowered from ${CONFIGURED_CAP} because the context window is nearly full.`,
              cutAtMaxTokens: lowered,
            },
          },
        },
        { type: 'assistant/message', reason: { kind: 'stop' } },
      ])
      // The cut attempt precedes the compaction that the regenerated reply follows.
      expect(events.filter(event =>
        event.type === 'assistant/attempt'
        || event.type === 'compaction/start'
        || event.type === 'compaction/end'
        || (event.type === 'assistant/message' && event.data.turn === 3),
      ).map(event => event.type)).toEqual(['assistant/attempt', 'compaction/start', 'compaction/end', 'assistant/message'])
      // The lowered value reaches the adapter only: every logged header keeps the configured cap.
      expect(new Set(events.filter(event => event.type === 'request/header').map(event => event.data.header.config.maxTokens)))
        .toEqual(new Set([CONFIGURED_CAP]))
      expect(events.some(event => event.type === 'llm/retry')).toBe(false)
      expect(JSON.stringify(agent.session.deriveMessages())).not.toContain('partial reply')
      expect(events.at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('keeps a second cut reply after the one recovery', async () => {
    const { ctx, adapter, events } = await turn('second-cut-kept', { seeded: true, behavior: { reply: 'always-cut' } })
    try {
      expect(adapter.sentCaps).toEqual([expect.any(Number), CONFIGURED_CAP])
      expect(adapter.summaryRequests).toBe(1)
      expect(finishes(events).map(finish => (finish as { reason: { kind: string } }).reason.kind)).toEqual(['error', 'max-tokens'])
      expect(events.at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'max-tokens' } } })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it.each(['normal', 'always'] as const)('sends the request again once and keeps the cut reply when the summary fails under %s retry mode', async (retryMode) => {
    const { ctx, adapter, events } = await turn(`summary-fails-${retryMode}`, {
      seeded: true, llmRetry: true, behavior: { summary: 'fail', retryMode },
    })
    try {
      const [lowered] = adapter.sentCaps
      expect(lowered).toBeLessThan(CONFIGURED_CAP)
      expect(adapter.sentCaps).toEqual([lowered, lowered])
      expect(adapter.summaryRequests).toBe(1)
      expect(events.find(event => event.type === 'compaction/end')?.data).toMatchObject({ error: 'summary refused' })
      expect(finishes(events).map(finish => (finish as { reason: { kind: string } }).reason.kind)).toEqual(['error', 'max-tokens'])
      expect(events.at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'max-tokens' } } })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('recovers and keeps cut replies through the instance of the Agent\'s scope when another scope mounts its own', async () => {
    const { ctx, adapter, events } = await turn('second-cut-kept-beside-another-scope', {
      seeded: true, scoped: true, behavior: { summary: 'fail' },
    })
    try {
      const [lowered] = adapter.sentCaps
      expect(lowered).toBeLessThan(CONFIGURED_CAP)
      expect(adapter.sentCaps).toEqual([lowered, lowered])
      expect(adapter.summaryRequests).toBe(1)
      expect(finishes(events).map(finish => (finish as { reason: { kind: string } }).reason.kind)).toEqual(['error', 'max-tokens'])
      expect(events.at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'max-tokens' } } })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('keeps a cut reply at once when no history can be compacted', async () => {
    const { ctx, adapter, events } = await turn('nothing-to-compact', { seeded: false })
    try {
      expect(adapter.sentCaps).toEqual([expect.any(Number)])
      expect(adapter.sentCaps[0]).toBeLessThan(CONFIGURED_CAP)
      expect(adapter.summaryRequests).toBe(0)
      expect(finishes(events)).toEqual([{ type: 'assistant/message', reason: { kind: 'max-tokens' } }])
      expect(events.at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'max-tokens' } } })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('leaves a reply that ends within the lowered cap, and a request outside the loop, unchanged', async () => {
    const { ctx, adapter, agent, events } = await turn('reply-within-cap', { seeded: true, behavior: { reply: 'never-cut' } })
    try {
      expect(adapter.sentCaps).toEqual([expect.any(Number)])
      expect(adapter.sentCaps[0]).toBeLessThan(CONFIGURED_CAP)
      expect(finishes(events)).toEqual([{ type: 'assistant/message', reason: { kind: 'stop' } }])
      expect(events.some(event => event.type === 'compaction/start')).toBe(false)

      for await (const _chunk of ctx.llm.stream({ provider: 'mock', model: 'mock', messages: [], maxTokens: CONFIGURED_CAP })) { /* drain */ }
      expect(adapter.sentCaps.at(-1)).toBe(CONFIGURED_CAP)

      // A loop request that no Agent initiated belongs to no instance.
      const uninitiated = markAgentLoopRequest({
        provider: 'mock', model: 'mock', messages: [], maxTokens: CONFIGURED_CAP, sessionId: agent.session.id,
      })
      for await (const _chunk of ctx.llm.stream(uninitiated)) { /* drain */ }
      expect(adapter.sentCaps).toEqual([expect.any(Number), CONFIGURED_CAP, CONFIGURED_CAP])
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
