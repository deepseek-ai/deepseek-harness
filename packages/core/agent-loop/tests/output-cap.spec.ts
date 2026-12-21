import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import { type SessionId } from '@deepseek-ai/dsh-session'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { fittedRequestCap } from '../src/output-cap.ts'
import { MockAdapter, textResponse } from './mock-adapter.ts'

describe('conversation request output cap fitted to the context window', () => {
  it.each([
    // The configured cap applies while the window leaves it and the margin.
    { maxTokens: 32_000, contextWindow: 1_000_000, inputTokens: 500_000, cap: 32_000 },
    // A nearly full window lowers the cap to the room minus its margin.
    { maxTokens: 65_536, contextWindow: 128_000, inputTokens: 100_000, cap: 21_000 },
    // The lowered cap never drops below 1,024 tokens, even for an input above the window.
    { maxTokens: 65_536, contextWindow: 128_000, inputTokens: 127_000, cap: 1_024 },
    { maxTokens: 65_536, contextWindow: 128_000, inputTokens: 130_000, cap: 1_024 },
    // A configured cap below that floor is sent as configured.
    { maxTokens: 512, contextWindow: 128_000, inputTokens: 127_999, cap: 512 },
  ])('sends $cap of $maxTokens for $inputTokens input tokens in a $contextWindow window', ({ maxTokens, contextWindow, inputTokens, cap }) => {
    expect(fittedRequestCap(maxTokens, contextWindow, inputTokens)).toBe(cap)
  })
})

const CONFIGURED_CAP = 4_000

/** Serves a route whose model declares the given context window, or none. */
class WindowAdapter extends MockAdapter {
  constructor(private readonly contextWindow: number | undefined) {
    super([textResponse('ok')])
  }

  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    const info = await super.resolveModel(provider, model)
    return this.contextWindow === undefined ? info : { ...info, context: { contextWindow: this.contextWindow } }
  }
}

describe('output cap of a loop request', () => {
  /** One turn; resolves the cap the adapter received, the logged caps, and the cap the finish payload reported. */
  async function turn(
    name: string,
    options: { contextWindow?: number; tokenMeter: boolean },
  ): Promise<{ sent: number | undefined; logged: (number | undefined)[]; reported: (number | undefined)[] }> {
    const ctx = new Context()
    const adapter = new WindowAdapter(options.contextWindow)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, {})
    if (options.tokenMeter) await ctx.plugin(TokenMeter)
    ctx.llm.registerAdapter(['mock'], adapter)
    const reported: (number | undefined)[] = []
    ctx.on('agent/request-finish', async ({ maxTokens }, next) => {
      reported.push(maxTokens)
      return next()
    })
    try {
      const agent = await ctx.agentLoop.create(brandString<SessionId>(name), { provider: 'mock', model: 'mock', maxTokens: CONFIGURED_CAP })
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
      await agent.whenIdle()
      const logged = agent.session.snapshotEvents()
        .flatMap(event => event.type === 'request/header' ? [event.data.header.config.maxTokens] : [])
      return { sent: adapter.requests[0]?.maxTokens, logged, reported }
    } finally {
      await ctx.fiber.dispose()
    }
  }

  it('sends a cap lowered to the room the input leaves, logs the configured cap, and reports the sent cap', async () => {
    const { sent, logged, reported } = await turn('output-cap-lowered', { contextWindow: 4_400, tokenMeter: true })

    expect(sent).toBeLessThan(CONFIGURED_CAP)
    expect(sent).toBeGreaterThanOrEqual(1_024)
    expect(logged).toEqual([CONFIGURED_CAP])
    expect(reported).toEqual([sent])
  })

  it.each([
    { name: 'the window leaves room for it', contextWindow: 1_000_000, tokenMeter: true },
    { name: 'the model declares no context window', contextWindow: undefined, tokenMeter: true },
    { name: 'no token meter is mounted', contextWindow: 4_400, tokenMeter: false },
  ])('sends and reports the configured cap when $name', async ({ name, contextWindow, tokenMeter }) => {
    const { sent, logged, reported } = await turn(`output-cap-${name.replaceAll(' ', '-')}`, {
      ...contextWindow === undefined ? {} : { contextWindow },
      tokenMeter,
    })

    expect(sent).toBe(CONFIGURED_CAP)
    expect(logged).toEqual([CONFIGURED_CAP])
    expect(reported).toEqual([CONFIGURED_CAP])
  })
})
