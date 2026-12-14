import { describe, expect, it } from 'vitest'
import { fittedOutputCap, fittedRequestCap, inputBudget } from '@deepseek-ai/dsh-compaction-basic/src/output-cap.ts'

describe('summary output cap fitted to the context window', () => {
  it.each([
    // The configured cap applies while the window leaves it and the margin.
    { maxTokens: 65_536, contextWindow: 1_048_576, inputTokens: 500_000, cap: 65_536 },
    // Room of 100,000 or more keeps a 32,768-token margin.
    { maxTokens: 256_000, contextWindow: 1_048_576, inputTokens: 900_000, cap: 115_808 },
    // Smaller room keeps a quarter of itself as the margin.
    { maxTokens: 65_536, contextWindow: 128_000, inputTokens: 100_000, cap: 21_000 },
    { maxTokens: 65_536, contextWindow: 128_000, inputTokens: 127_999, cap: 0 },
    // An input above the window leaves a negative cap, never a positive one.
    { maxTokens: 65_536, contextWindow: 128_000, inputTokens: 130_000, cap: -1_500 },
  ])('caps $maxTokens at $cap for $inputTokens input tokens in a $contextWindow window', ({ maxTokens, contextWindow, inputTokens, cap }) => {
    expect(fittedOutputCap(maxTokens, contextWindow, inputTokens)).toBe(cap)
  })

  it.each([
    { minSummaryTokens: 16_384, contextWindow: 128_000, budget: 106_154 },
    { minSummaryTokens: 16_384, contextWindow: 1_048_576, budget: 1_026_730 },
    { minSummaryTokens: 98_304, contextWindow: 1_048_576, budget: 917_504 },
    // Above 98,304 the margin is the fixed 32,768 tokens.
    { minSummaryTokens: 120_000, contextWindow: 1_048_576, budget: 895_808 },
    { minSummaryTokens: 1, contextWindow: 1_000, budget: 998 },
  ])('budgets $budget input tokens for a $minSummaryTokens-token summary in a $contextWindow window', ({ minSummaryTokens, contextWindow, budget }) => {
    expect(inputBudget(minSummaryTokens, contextWindow)).toBe(budget)
    // The budget is the largest input whose fitted cap still reaches the minimum.
    expect(fittedOutputCap(Number.MAX_SAFE_INTEGER, contextWindow, budget)).toBeGreaterThanOrEqual(minSummaryTokens)
    expect(fittedOutputCap(Number.MAX_SAFE_INTEGER, contextWindow, budget + 1)).toBeLessThan(minSummaryTokens)
  })
})

describe('conversation request output cap fitted to the context window', () => {
  it.each([
    // The configured cap applies while the window leaves it and the margin.
    { maxTokens: 32_000, contextWindow: 1_000_000, inputTokens: 500_000, cap: 32_000 },
    // A nearly full window lowers the cap to the fitted value.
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
