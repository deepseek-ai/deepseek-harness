/** Unit tests for auto-review compaction summary parsing and retry loop. */
import { afterEach, describe, expect, it } from 'vitest'
import { createAssistantMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { compactContext, INVALID_COMPACTION, InvalidCompactionError, parseCompactionSummary } from '../src/compact.ts'
import type { JudgingRules } from '../src/policy.ts'
import type { CompactionRequest } from '../src/request.ts'
import type { Answer } from '../src/review.ts'
import { MAIN_MODEL, mountHarness, PROVIDER, textChunks, type Harness } from './fixtures/harness.ts'

const harnesses: Harness[] = []
afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.dispose()
})

function answerOf(text: string, toolCalls: Answer['toolCalls'] = []): Answer {
  return {
    text,
    toolCalls,
    message: createAssistantMessage({
      content: [...toolCalls, ...(text ? [{ type: 'text' as const, text }] : [])],
      source: { provider: PROVIDER, model: MAIN_MODEL },
    }),
  }
}

const sampleRequest: CompactionRequest = {
  messages: [{ role: 'user', content: [{ type: 'text', text: '<dsh-auto type="compaction instruction" auth="context">Summarize</dsh-auto>' }] }],
  round: 2,
}

describe('parseCompactionSummary', () => {
  it('extracts trimmed text between <user-instructions> tags', () => {
    const summary = parseCompactionSummary(answerOf('Notes\n<user-instructions>\n  Keep edits inside src/.\n</user-instructions>\n'))
    expect(summary).toBe('Keep edits inside src/.')
  })

  it('rejects tool calls, missing tags, unclosed tags, duplicate tags, and empty summaries', () => {
    expect(() => parseCompactionSummary(answerOf('', [{ type: 'tool-call', id: ToolCallId('c1'), name: 'verdict', arguments: '{}' }])))
      .toThrow(InvalidCompactionError)
    expect(() => parseCompactionSummary(answerOf('plain text without tags'))).toThrow(/wrap the summary/)
    expect(() => parseCompactionSummary(answerOf('<user-instructions>unclosed'))).toThrow(/missing the closing/)
    expect(() => parseCompactionSummary(answerOf('<user-instructions>   \n\t </user-instructions>'))).toThrow(/is empty/)
    expect(() => parseCompactionSummary(answerOf(
      'I will wrap it in <user-instructions>...</user-instructions>.\n<user-instructions>Keep edits in src/.</user-instructions>',
    ))).toThrow(/only one/)
    expect(() => parseCompactionSummary(answerOf('<user-instructions>a <user-instructions>b</user-instructions>'))).toThrow(/only one/)
    expect(() => parseCompactionSummary(answerOf('</user-instructions><user-instructions>Keep edits.</user-instructions>'))).toThrow(/only one/)
    expect(() => parseCompactionSummary(answerOf('<user-instructions>Keep edits.</user-instructions></user-instructions>'))).toThrow(/only one/)
  })
})

describe('compactContext', () => {
  it('retries once on empty stream with identical request and succeeds', async () => {
    const h = await mountHarness()
    harnesses.push(h)
    h.adapter.reviews.push(
      [{ type: 'finish', reason: { kind: 'stop' } }],
      textChunks('<user-instructions>Only touch src/.</user-instructions>'),
    )
    const result = await compactContext({
      ctx: h.ctx,
      sessionId: SessionId('cmp-empty'),
      selection: { route: { provider: PROVIDER, model: MAIN_MODEL }, configure: controls => controls },
      judgingRules: { kind: 'standard' } satisfies JudgingRules,
      signal: new AbortController().signal,
    }, sampleRequest)
    expect(result).toEqual({
      kind: 'summary',
      summary: 'Only touch src/.',
      route: { provider: PROVIDER, model: MAIN_MODEL },
      attempts: 2,
    })
    expect(h.adapter.reviewRequests).toHaveLength(2)
    expect(h.adapter.reviewRequests[1]!.messages).toHaveLength(sampleRequest.messages.length)
  })

  it('returns INVALID_COMPACTION failure when both attempts produce invalid answers', async () => {
    const h = await mountHarness()
    harnesses.push(h)
    h.adapter.reviews.push(
      textChunks('missing tags 1'),
      textChunks('missing tags 2'),
    )
    const result = await compactContext({
      ctx: h.ctx,
      sessionId: SessionId('cmp-invalid'),
      selection: { route: { provider: PROVIDER, model: MAIN_MODEL }, configure: controls => controls },
      judgingRules: { kind: 'standard' } satisfies JudgingRules,
      signal: new AbortController().signal,
    }, sampleRequest)
    expect(result.kind).toBe('failed')
    if (result.kind !== 'failed') return
    expect(result.failure.code).toBe(INVALID_COMPACTION)
    expect(result.failure.message).toContain('did not give a valid compaction summary')
    expect(h.adapter.reviewRequests).toHaveLength(2)
    expect(h.adapter.reviewRequests[1]!.messages.length).toBeGreaterThan(sampleRequest.messages.length)
  })
})
