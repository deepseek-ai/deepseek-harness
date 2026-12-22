/** Unit tests for fitted output caps in {@link @deepseek-ai/dsh-llm}. */

import { describe, expect, it } from 'vitest'
import { createSystemMessage, createUserMessage, estimateRequestInputTokens, fitOutputCap, fittedRequestCap } from '../src/index.ts'

describe('fittedRequestCap', () => {
  it.each([
    { name: 'keeps the configured cap when room minus margin fits', maxTokens: 256_000, contextWindow: 1_000_000, inputTokens: 600_000, cap: 256_000 },
    { name: 'holds back the 32,768-token margin ceiling for large rooms', maxTokens: 256_000, contextWindow: 1_000_000, inputTokens: 800_000, cap: 167_232 },
    { name: 'holds back a quarter of smaller rooms', maxTokens: 64_000, contextWindow: 100_000, inputTokens: 80_000, cap: 15_000 },
    { name: 'floors at 1,024 tokens when room is tight or negative', maxTokens: 64_000, contextWindow: 100_000, inputTokens: 105_000, cap: 1_024 },
    { name: 'keeps a configured cap below 1,024 unchanged', maxTokens: 512, contextWindow: 100_000, inputTokens: 99_900, cap: 512 },
  ])('$name', ({ maxTokens, contextWindow, inputTokens, cap }) => {
    expect(fittedRequestCap(maxTokens, contextWindow, inputTokens)).toBe(cap)
  })
})

describe('fitOutputCap', () => {
  it('returns the configured cap unchanged when maxTokens or contextWindow is absent', () => {
    const messages = [createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } })]
    expect(fitOutputCap({ messages }, 10_000)).toBeUndefined()
    expect(fitOutputCap({ messages, maxTokens: 4_000 }, undefined)).toBe(4_000)
  })

  it('prices system prompt, messages, and tool schemas when fitting the cap', () => {
    const messages = [
      createSystemMessage('sys'),
      createUserMessage({ content: [{ type: 'text', text: 'a'.repeat(4_000) }], source: { kind: 'user' } }),
    ]
    const tools = [{ name: 't', description: 'd', parameters: { type: 'object' } }]
    const inputTokens = estimateRequestInputTokens({ system: 'outer', messages, tools })
    expect(inputTokens).toBeGreaterThan(1_000)
    expect(fitOutputCap({ system: 'outer', messages, tools, maxTokens: 3_000 }, 4_000))
      .toBe(fittedRequestCap(3_000, 4_000, inputTokens))
  })
})
