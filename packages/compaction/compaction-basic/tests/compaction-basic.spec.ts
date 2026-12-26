import { afterEach, beforeEach, describe, expect, expectTypeOf, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment/types'
import BasicCompactionEngine from '@deepseek-ai/dsh-compaction-basic'
import type { BasicCompactionConfig } from '@deepseek-ai/dsh-compaction-basic'
import { selectCompactableRange } from '@deepseek-ai/dsh-compaction-basic/src/region.ts'
import { answeredRouteProjectionDefinition } from '@deepseek-ai/dsh-compaction-basic/src/answered-route.ts'
import { frameSummary, OMISSION_NOTE_TOKENS, SummaryTooLargeError } from '@deepseek-ai/dsh-compaction-basic/src/summarizer.ts'
import type { SummarizationInput, SummaryResult } from '@deepseek-ai/dsh-compaction-basic/src/summarizer.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CompactionId } from '@deepseek-ai/dsh-compaction/types'
import {
  resolveCompactSpec,
  resolveConfig,
  resolveQuoteTokens,
  resolveTargetPolicy,
} from '@deepseek-ai/dsh-compaction-basic/src/config.ts'
import type { CompactionResult } from '@deepseek-ai/dsh-compaction'
import LlmRuntime, { createUserMessage, type ToolCallId, CONTEXT_WINDOW_EXCEEDED_CODE, createSystemMessage, createToolResultMessage, LlmAdapter , createMessage, LlmError } from '@deepseek-ai/dsh-llm'
import type { ContextFormed, LlmAttemptId, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type {
  ContentBlock,
  GenerateOptions,
  LlmFailure,
  LlmCallConfig,
  LlmResolvedModelInfo,
  Message,
  StreamChunk,
  TokenUsage,
} from '@deepseek-ai/dsh-llm'
import { type SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface } from '@deepseek-ai/dsh-session'
import SessionStore, { Session } from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { agentEvents, type Agent, type RequestFinishAction } from '@deepseek-ai/dsh-agent'
import ToolResultPruner, {
  codePointLength, PRUNE_MARKER, resolveConfig as resolvePruneConfig,
} from '@deepseek-ai/dsh-compaction-tool-result-pruner'
import { checkpointRowsOf, createDetachedSession, createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { CheckpointRows } from '@deepseek-ai/dsh-agent-loop-testkit'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'test': { kind: 'test' } & ContextFormed
  }
}

const SIGNAL = new AbortController().signal
const MODEL = 'test-model'

class ContextAdapter extends LlmAdapter {
  constructor(private readonly contextWindow: number) {
    super()
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      context: { contextWindow: this.contextWindow },
    })
  }

  override async * stream(): AsyncIterable<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

class RoutedContextAdapter extends LlmAdapter {
  constructor(private readonly windows: Readonly<Record<string, number>>) {
    super()
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    const contextWindow = this.windows[provider]
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      ...contextWindow === undefined ? {} : { context: { contextWindow } },
    })
  }

  override async * stream(): AsyncIterable<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function createContext(contextWindow = 1_000): Context {
  const ctx = new Context()
  void new LlmRuntime(ctx)
  // The registry is a required injection of TokenMeter (its three
  // projection units register in the constructor); mount it synchronously.
  new PersistedSessionDataService(ctx)
  new SessionStore(ctx)
  new SessionProjectionRegistry(ctx)
  void new TokenMeter(ctx)
  ctx.llm.registerAdapter([MODEL, 'actual', 'unlisted-provider'], new ContextAdapter(contextWindow))
  return ctx
}

function agent(session: SessionInterface, model?: string, selected?: { provider: string; model: string }): Agent {
  return {
    session,
    options: model === undefined ? {} : { provider: model, model },
    model: { current: () => selected },
  } as Agent
}

/** Flatten every text fragment the summarizer received across all messages. */
function summarizedText(input: SummarizationInput): string {
  return input.messages.flatMap(message => message.content)
    .map(block => block.type === 'text' ? block.text : '')
    .join('\n')
}

/** Text of the current surface's compaction checkpoint, its blocks joined in order. */
function checkpointText(session: SessionInterface): string {
  const checkpoint = session.deriveMessages().find(message => message.source.kind === 'compact-checkpoint')
  if (checkpoint === undefined) throw new Error('the surface holds no compaction checkpoint')
  return checkpoint.content.map(block => block.type === 'text' ? block.text : '').join('')
}

/** A minimal replayed prefix carrying one user message of the given text, priced at `inputTokens`. */
function promptInput(text: string, inputTokens = 0): SummarizationInput {
  return { messages: [createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'test' },
  })], inputTokens }
}

/**
 * Closed two-message turns followed by one open turn for durable compaction events.
 * A `system` text puts a `system/message` at surface node 0 before turn 1's user message.
 */
async function conversation(ctx: Context, turns = 4, text = 'fixture '.repeat(40).trim(), system?: string): Promise<Session> {
  const session = await createDetachedSession(ctx, { id: brandString<SessionId>(`conversation-${turns}`) })
  for (let turn = 1; turn <= turns; turn += 1) {
    session.append('turn/start', { turn })
    if (turn === 1 && system !== undefined) {
      session.append('system/message', {
        turn,
        step: 1,
        message: createSystemMessage(system),
      }, { surfaceOp: 'append' })
    }
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `${text} user ${turn}` }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('step/start', { turn, step: 1 })
    if (turn === 1) {
      session.append('request/header', {
        header: { config: { provider: MODEL, model: MODEL } },
        reason: 'initial',
      })
    }
    session.append('assistant/message', {
      stream: [],
      turn,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: `${text} assistant ${turn}` }],
        source: {
          kind: 'model',
          ...{ provider: MODEL, model: MODEL },
        },
      }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn, step: 1 })
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  session.append('turn/start', {
    turn: turns + 1,
  })
  return session
}

/**
 * Three closed turns of a user message, an assistant tool call, and its long result; a `system` text leads the
 * surface, and `isError` marks every result as failed.
 */
async function toolConversation(ctx: Context, system?: string, isError = false): Promise<Session> {
  const session = await createDetachedSession(ctx, { id: brandString<SessionId>('tools') })
  for (let turn = 1; turn <= 3; turn += 1) {
    const callId = brandString<ToolCallId>(`call-${turn}`)
    session.append('turn/start', { turn })
    if (turn === 1 && system !== undefined) {
      session.append('system/message', { turn, step: 1, message: createSystemMessage(system) }, { surfaceOp: 'append' })
    }
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `request ${turn} `.repeat(300) }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('step/start', { turn, step: 1 })
    if (turn === 1) {
      session.append('request/header', {
        header: { config: { provider: MODEL, model: MODEL } },
        reason: 'initial',
      })
    }
    session.append('assistant/message', {
      stream: [],
      turn,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [
          { type: 'text', text: `calling ${turn} `.repeat(300) },
          { type: 'tool-call', id: callId, name: 'read', arguments: '{}' },
        ],
        source: {
          kind: 'model',
          ...{ provider: MODEL, model: MODEL },
        },
      }),
    }, { surfaceOp: 'append' })
    session.append('tool/call', { turn, step: 1, callId, name: 'read', arguments: '{}' })
    session.append('tool/result', {
      turn,
      step: 1,
      message: createToolResultMessage({
        callId,
        content: [{ type: 'text', text: `result ${turn} `.repeat(300) }],
        isError,
      }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn, step: 1 })
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  session.append('turn/start', { turn: 4 })
  return session
}

/** One closed routed tool step followed by an open turn for rewrite events. */
async function oversizedToolResult(ctx: Context, chars = 3_000, withCompactablePrompt = false): Promise<Session> {
  const session = await createDetachedSession(ctx, { id: brandString<SessionId>(`oversized-tool-${chars}`) })
  const callId = brandString<ToolCallId>('oversized')
  session.append('turn/start', { turn: 1 })
  if (withCompactablePrompt) {
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'older history '.repeat(200) }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
  }
  session.append('step/start', { turn: 1, step: 1 })
  session.append('request/header', {
    header: { config: { provider: MODEL, model: MODEL } },
    reason: 'initial',
  })
  session.append('assistant/message', {
    stream: [],
    turn: 1,
    step: 1,
    message: createMessage({
      role: 'assistant',
      content: [{ type: 'tool-call', id: callId, name: 'bash', arguments: '{}' }],
      source: {
        kind: 'model',
        ...{ provider: MODEL, model: MODEL },
      },
    }),
  }, { surfaceOp: 'append' })
  session.append('tool/call', { turn: 1, step: 1, callId, name: 'bash', arguments: '{}' })
  session.append('tool/result', {
    turn: 1,
    step: 1,
    message: createToolResultMessage({
      callId,
      content: [{ type: 'text', text: 'X'.repeat(chars) }],
      isError: false,
    }),
    meta: { presentation: 'preserved' },
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  session.append('turn/start', { turn: 2 })
  return session
}

class TestCompactionEngine extends BasicCompactionEngine {
  summary: ContentBlock[] = [{ type: 'text', text: 'small checkpoint' }]
  rawOutput: ContentBlock[] | undefined
  usage: TokenUsage | undefined
  summaryProvider = 'summary-provider'
  summaryModel = 'summary-model'
  error: unknown
  mutateDuringSummary: (() => void) | undefined
  calls: Array<{ input: SummarizationInput; signal: AbortSignal | undefined }> = []

  /** The template summary needs no output room, so the small windows of these specs keep a 1-token minimum. */
  constructor(ctx: Context, config: BasicCompactionConfig = {}) {
    super(ctx, { minSummaryTokens: 1, ...config })
  }

  override async summarize(
    input: SummarizationInput,
    _agent: Agent,
    signal?: AbortSignal,
  ): Promise<{
    summary: ContentBlock[]
    rawOutput?: ContentBlock[]
    provider: string
    model: string
    maxTokens?: number
    usage?: TokenUsage
  }> {
    this.calls.push({ input, signal })
    this.mutateDuringSummary?.()
    if (this.error !== undefined) throw this.error
    return {
      summary: this.summary,
      ...this.rawOutput === undefined ? {} : { rawOutput: this.rawOutput },
      provider: this.summaryProvider,
      model: this.summaryModel,
      maxTokens: 123,
      ...this.usage === undefined ? {} : { usage: this.usage },
    }
  }
}

/** The context of the test under way: the engine composition, whose provider creates every Session the test reads. */
let fixtureCtx!: Context
beforeEach(() => {
  fixtureCtx = createContext()
})
afterEach(async () => {
  await fixtureCtx.fiber.dispose()
})

function service(
  config: BasicCompactionConfig = { auto: false },
  ctx = fixtureCtx,
): TestCompactionEngine {
  return new TestCompactionEngine(ctx, { headroomTokens: 0, maxTokens: 8192, ...config })
}

async function compactIfNeeded(
  compact: BasicCompactionEngine,
  session: Session,
  trigger: 'pressure' | 'context-overflow' = 'pressure',
  model: string | undefined = MODEL,
): Promise<CompactionResult | null> {
  return compact.compactIfNeeded(agent(session, model), trigger, SIGNAL)
}

describe('compact configuration and defaults', () => {
  it('uses low-friction service-wide defaults', () => {
    const resolved = resolveConfig({})

    expect(resolved).toEqual({
      thresholdRatio: 0.9,
      headroomTokens: 32_768,
      retainTail: false,
      retainRatio: 0.16,
      quoteRatio: 0.16,
      quoteTokens: 32_768,
      quoteBeforeSummary: false,
      includeFailedToolCalls: false,
      summarizationProvider: '',
      summarizationModel: '',
      maxTokens: 65_536,
      minSummaryTokens: 16_384,
      maxSummaryOmissions: 3,
      summaryToolResultLimits: { thresholdChars: 2048, headChars: 1536, tailChars: 448 },
      maxPressureFailures: 3,
      maxOverflowRetries: 1,
      modelPolicies: [],
      auto: true,
    })
    expect(Object.isFrozen(resolved)).toBe(true)
  })

  it('defaults summary generation to headroom and preserves explicit caps', () => {
    const target = { provider: MODEL, model: MODEL }
    expect(resolveConfig({ headroomTokens: 16_384 }).maxTokens).toBe(16_384)
    expect(resolveConfig({ headroomTokens: 0, maxTokens: 32 }).maxTokens).toBe(32)
    expect(resolveTargetPolicy(resolveConfig({
      modelPolicies: [{ ...target, headroomTokens: 16_384 }],
    }), target).maxTokens).toBe(16_384)
    expect(resolveTargetPolicy(resolveConfig({
      maxTokens: 512,
      modelPolicies: [{ ...target, headroomTokens: 0 }],
    }), target).maxTokens).toBe(512)
    expect(resolveTargetPolicy(resolveConfig({
      maxTokens: 512,
      modelPolicies: [{ ...target, headroomTokens: 0, maxTokens: 32 }],
    }), target).maxTokens).toBe(32)
  })

  it('rejects a zero summary cap inherited from headroom', () => {
    expect(() => resolveConfig({ headroomTokens: 0 })).toThrow(/maxTokens.*positive integer/)
    expect(() => resolveConfig({
      modelPolicies: [{ provider: MODEL, model: MODEL, headroomTokens: 0 }],
    })).toThrow(/modelPolicies\[0\].maxTokens.*positive integer/)
  })

  it('defaults the minimum summary output to the summary cap and merges the retry limits per model', () => {
    const target = { provider: MODEL, model: MODEL }
    expect(resolveConfig({ headroomTokens: 0, maxTokens: 4_096 }).minSummaryTokens).toBe(4_096)
    expect(resolveConfig({ headroomTokens: 0, maxTokens: 4_096, minSummaryTokens: 4_096 }).minSummaryTokens).toBe(4_096)

    const config = resolveConfig({
      minSummaryTokens: 2_048,
      maxSummaryOmissions: 0,
      summaryToolResultLimits: { thresholdChars: 4_000 },
      maxPressureFailures: 1,
      modelPolicies: [
        { ...target, maxSummaryOmissions: 5, summaryToolResultLimits: { tailChars: 10 }, maxPressureFailures: 2 },
        { provider: 'small', model: 'small', headroomTokens: 0, maxTokens: 1_024, minSummaryTokens: 512 },
      ],
    })
    expect(config).toMatchObject({
      minSummaryTokens: 2_048,
      maxSummaryOmissions: 0,
      summaryToolResultLimits: { thresholdChars: 4_000, headChars: 1_536, tailChars: 448 },
      maxPressureFailures: 1,
    })
    const routed = resolveTargetPolicy(config, target)
    expect(routed).toMatchObject({
      minSummaryTokens: 2_048,
      maxSummaryOmissions: 5,
      summaryToolResultLimits: { thresholdChars: 4_000, headChars: 1_536, tailChars: 10 },
      maxPressureFailures: 2,
    })
    expect(resolveTargetPolicy(config, { provider: 'small', model: 'small' })).toMatchObject({
      minSummaryTokens: 512,
      maxSummaryOmissions: 0,
      summaryToolResultLimits: { thresholdChars: 4_000, headChars: 1_536, tailChars: 448 },
      maxPressureFailures: 1,
    })
    expect(resolveCompactSpec(routed, 1_000_000, 0)).toMatchObject({
      minSummaryTokens: 2_048,
      maxSummaryOmissions: 5,
      summaryToolResultLimits: { thresholdChars: 4_000, headChars: 1_536, tailChars: 10 },
      maxPressureFailures: 2,
    })
    // A policy with a smaller summary cap and no minimum of its own takes the default under that cap.
    expect(resolveTargetPolicy(resolveConfig({
      modelPolicies: [{ ...target, headroomTokens: 0, maxTokens: 1_024 }],
    }), target).minSummaryTokens).toBe(1_024)
  })

  it('rejects a minimum summary output above the summary cap it applies to', () => {
    const target = { provider: MODEL, model: MODEL }
    expect(() => resolveConfig({ headroomTokens: 0, maxTokens: 100, minSummaryTokens: 101 }))
      .toThrow('BasicCompactionConfig.minSummaryTokens (101) must not exceed maxTokens (100)')
    expect(() => resolveConfig({ modelPolicies: [{ ...target, maxTokens: 50, minSummaryTokens: 60 }] }))
      .toThrow('BasicCompactionConfig: modelPolicies[0].minSummaryTokens (60) must not exceed maxTokens (50)')
    // An explicit top-level minimum also applies to a policy that lowers the cap.
    expect(() => resolveConfig({ minSummaryTokens: 4_096, modelPolicies: [{ ...target, maxTokens: 1_024 }] }))
      .toThrow('BasicCompactionConfig: modelPolicies[0].minSummaryTokens (4096) must not exceed maxTokens (1024)')
  })

  it.each([
    [{ minSummaryTokens: 0 }, /minSummaryTokens \(0\) must be a positive integer/],
    [{ maxSummaryOmissions: -1 }, /maxSummaryOmissions \(-1\) must be a non-negative integer/],
    [{ maxSummaryOmissions: 1.5 }, /maxSummaryOmissions \(1\.5\) must be a non-negative integer/],
    [{ maxPressureFailures: 0 }, /maxPressureFailures \(0\) must be a positive integer/],
    [{ summaryToolResultLimits: [] }, /summaryToolResultLimits must be an object/],
    [{ summaryToolResultLimits: { thresholdChars: 0 } }, /summaryToolResultLimits\.thresholdChars \(0\) must be a positive integer/],
    [{ summaryToolResultLimits: { headChars: -1 } }, /summaryToolResultLimits\.headChars \(-1\) must be a non-negative integer/],
    [{ summaryToolResultLimits: { tailChars: 0.5 } }, /summaryToolResultLimits\.tailChars \(0\.5\) must be a non-negative integer/],
    // A partly given value conflicts through the budgets it inherits.
    [
      { summaryToolResultLimits: { thresholdChars: 1_000 } },
      /summaryToolResultLimits: headChars \+ marker \+ tailChars \(2023\) must be at most thresholdChars \(1000\)/,
    ],
    [
      { summaryToolResultLimits: { headChars: 2_010 } },
      /summaryToolResultLimits: headChars \+ marker \+ tailChars \(2497\) must be at most thresholdChars \(2048\)/,
    ],
  ] as Array<[BasicCompactionConfig, RegExp]>)('rejects the invalid summary retry setting %j at the top level and in a model policy', (setting, message) => {
    expect(() => resolveConfig(setting)).toThrow(message)
    expect(() => resolveConfig({ modelPolicies: [{ provider: MODEL, model: MODEL, ...setting }] })).toThrow(message)
  })

  it('rejects a model policy whose tool-result budgets conflict with the ones it inherits', () => {
    expect(() => resolveConfig({
      summaryToolResultLimits: { thresholdChars: 4_000 },
      modelPolicies: [{ provider: MODEL, model: MODEL, summaryToolResultLimits: { headChars: 3_600 } }],
    })).toThrow(
      'BasicCompactionConfig: modelPolicies[0].summaryToolResultLimits: '
      + 'headChars + marker + tailChars (4087) must be at most thresholdChars (4000)',
    )
  })

  it.each([
    [{ thresholdChars: 2_023, headChars: 1_536, tailChars: 448 }, true],
    [{ thresholdChars: 2_022, headChars: 1_536, tailChars: 448 }, false],
    [{ thresholdChars: codePointLength(PRUNE_MARKER), headChars: 0, tailChars: 0 }, true],
    [{ thresholdChars: codePointLength(PRUNE_MARKER) - 1, headChars: 0, tailChars: 0 }, false],
  ])('accepts the summary tool-result budgets %j at load exactly when the pruner accepts them: %s', (limits, accepted) => {
    const load = () => resolveConfig({ summaryToolResultLimits: limits }).summaryToolResultLimits
    const prune = () => resolvePruneConfig(limits)
    if (accepted) {
      expect(load()).toEqual(limits)
      expect(prune()).toEqual(limits)
    } else {
      expect(load).toThrow(/must be at most thresholdChars/)
      expect(prune).toThrow(/must be at most thresholdChars/)
    }
  })

  it('resolves threshold, quote, and retention overrides independently', () => {
    const thresholdOnly = resolveConfig({
      thresholdRatio: 0.5,
    })
    expect(thresholdOnly).toMatchObject({
      thresholdRatio: 0.5,
      retainTail: false,
      retainRatio: 0.16,
      quoteRatio: 0.16,
      quoteTokens: 32_768,
    })

    expect(resolveConfig({ quoteTokens: 70 })).toMatchObject({
      thresholdRatio: 0.9,
      quoteRatio: 0.16,
      quoteTokens: 70,
    })
    expect(resolveConfig({ quoteRatio: 0.05 })).toMatchObject({
      quoteRatio: 0.05,
      quoteTokens: 32_768,
    })

    const retentionOnly = resolveConfig({ retainTail: true, retainTokens: 70 })
    expect(retentionOnly).toMatchObject({
      thresholdRatio: 0.9,
      retainTail: true,
      retainTokens: 70,
    })
    expect(retentionOnly).not.toHaveProperty('retainRatio')
  })

  it('merges exact provider/model policy overrides and scales the quote caps per model', () => {
    const config = resolveConfig({
      headroomTokens: 0,
      maxTokens: 8192,
      minSummaryTokens: 1,
      thresholdRatio: 0.8,
      quoteRatio: 0.1,
      modelPolicies: [{
        provider: 'small-provider',
        model: 'shared-id',
        thresholdRatio: 0.5,
        headroomTokens: 600,
        quoteTokens: 120,
      }],
    })
    const small = resolveTargetPolicy(config, {
      provider: 'small-provider',
      model: 'shared-id',
    })
    const otherProvider = resolveTargetPolicy(config, {
      provider: 'large-provider',
      model: 'shared-id',
    })

    expect(resolveCompactSpec(small, 1_000, 0)).toMatchObject({
      thresholdTokens: 400,
      quoteTokens: 100,
    })
    expect(resolveCompactSpec(otherProvider, 2_000, 0)).toMatchObject({
      thresholdTokens: 1_600,
      quoteTokens: 200,
    })

    const ratioOverride = resolveTargetPolicy(resolveConfig({
      headroomTokens: 0,
      maxTokens: 8192,
      quoteTokens: 200,
      modelPolicies: [{
        provider: 'ratio-provider',
        model: 'ratio-model',
        thresholdRatio: 0.6,
        quoteRatio: 0.2,
        summarizationProvider: 'summary-provider',
        summarizationModel: 'summary-model',
        maxTokens: 512,
        maxOverflowRetries: 3,
      }],
    }), { provider: 'ratio-provider', model: 'ratio-model' })
    expect(resolveCompactSpec(ratioOverride, 2_000, 0)).toMatchObject({
      thresholdTokens: 1_200,
      quoteTokens: 200,
      summarizationProvider: 'summary-provider',
      summarizationModel: 'summary-model',
      maxTokens: 512,
      maxOverflowRetries: 3,
    })
  })

  it('merges the retention form per model and scales the kept tail under tail retention', () => {
    const config = resolveConfig({
      headroomTokens: 0,
      maxTokens: 8192,
      minSummaryTokens: 1,
      thresholdRatio: 0.8,
      retainTail: true,
      retainRatio: 0.1,
      modelPolicies: [
        { provider: 'small-provider', model: 'shared-id', thresholdRatio: 0.5, headroomTokens: 600, retainTokens: 120 },
        { provider: 'quote-provider', model: 'shared-id', retainTail: false },
      ],
    })
    const small = resolveTargetPolicy(config, { provider: 'small-provider', model: 'shared-id' })
    const otherProvider = resolveTargetPolicy(config, { provider: 'large-provider', model: 'shared-id' })
    const quoting = resolveTargetPolicy(config, { provider: 'quote-provider', model: 'shared-id' })

    expect(resolveCompactSpec(small, 1_000, 0)).toMatchObject({
      retainTail: true,
      thresholdTokens: 400,
      retainTokens: 120,
      quoteTokens: 0,
    })
    // The ratio scales the message budget left after the output reservation, which the trigger does not read.
    expect(resolveCompactSpec(otherProvider, 2_000, 500)).toMatchObject({
      thresholdTokens: 1_600,
      retainTokens: 150,
      quoteTokens: 0,
    })
    expect(resolveCompactSpec(quoting, 2_000, 0)).toMatchObject({
      retainTail: false,
      retainTokens: 0,
      quoteTokens: 320,
    })

    const ratioOverride = resolveTargetPolicy(resolveConfig({
      headroomTokens: 0,
      maxTokens: 8192,
      minSummaryTokens: 1,
      retainTokens: 200,
      modelPolicies: [{
        provider: 'ratio-provider',
        model: 'ratio-model',
        retainTail: true,
        thresholdRatio: 0.6,
        retainRatio: 0.2,
      }],
    }), { provider: 'ratio-provider', model: 'ratio-model' })
    expect(resolveCompactSpec(ratioOverride, 2_000, 0)).toMatchObject({
      retainTail: true,
      thresholdTokens: 1_200,
      retainTokens: 400,
    })
  })

  it.each([
    [1_048_576, 256_000, 943_718, 126_812],
    [1_000_000, 0, 900_000, 160_000],
    [1_000_000, 100_000, 900_000, 144_000],
    [1_000_000, 256_000, 900_000, 119_040],
    [200_000, 64_000, 167_232, 21_760],
    [131_072, 65_536, 98_304, 10_485],
  ])('keeps a tenth of window %i or 32K free whatever the output cap %i', (window, output, threshold, retained) => {
    const target = { provider: MODEL, model: MODEL }

    expect(resolveCompactSpec(resolveTargetPolicy(resolveConfig({}), target), window, output)).toMatchObject({
      contextWindow: window,
      thresholdTokens: threshold,
      retainTokens: 0,
      quoteTokens: Math.min(32_768, Math.floor(window * 0.16)),
    })
    expect(resolveCompactSpec(resolveTargetPolicy(resolveConfig({ retainTail: true }), target), window, output))
      .toMatchObject({
        contextWindow: window,
        thresholdTokens: threshold,
        retainTokens: retained,
        quoteTokens: 0,
      })
  })

  it('resolves the quote position from the defaults and the exact model override', () => {
    expect(resolveConfig({ quoteBeforeSummary: false }).quoteBeforeSummary).toBe(false)
    const config = resolveConfig({
      quoteBeforeSummary: true,
      modelPolicies: [{ provider: MODEL, model: MODEL, quoteBeforeSummary: false }],
    })
    const inherited = resolveTargetPolicy(config, { provider: 'other-provider', model: MODEL })
    const overridden = resolveTargetPolicy(config, { provider: MODEL, model: MODEL })

    expect(config.quoteBeforeSummary).toBe(true)
    expect(resolveCompactSpec(inherited, 100_000, 0).quoteBeforeSummary).toBe(true)
    expect(resolveCompactSpec(overridden, 100_000, 0).quoteBeforeSummary).toBe(false)
  })

  it('resolves whether failed tool calls are recorded from the defaults and the exact model override', () => {
    const config = resolveConfig({
      includeFailedToolCalls: true,
      modelPolicies: [{ provider: MODEL, model: MODEL, includeFailedToolCalls: false }],
    })
    const inherited = resolveTargetPolicy(config, { provider: 'other-provider', model: MODEL })
    const overridden = resolveTargetPolicy(config, { provider: MODEL, model: MODEL })

    expect(resolveCompactSpec(inherited, 100_000, 0).includeFailedToolCalls).toBe(true)
    expect(resolveCompactSpec(overridden, 100_000, 0).includeFailedToolCalls).toBe(false)
  })

  it('caps the quoted dialogue by the smaller of the absolute and window-fraction budgets', () => {
    const target = { provider: MODEL, model: MODEL }
    const defaults = resolveTargetPolicy(resolveConfig({}), target)

    expect(resolveCompactSpec(defaults, 1_048_576, 256_000).quoteTokens).toBe(32_768)
    expect(resolveCompactSpec(defaults, 100_000, 0).quoteTokens).toBe(16_000)
    expect(resolveCompactSpec(resolveTargetPolicy(resolveConfig({ quoteTokens: 0 }), target), 100_000, 0).quoteTokens)
      .toBe(0)
    expect(resolveQuoteTokens(defaults, 100_000)).toBe(16_000)
    expect(resolveQuoteTokens(defaults, undefined)).toBe(32_768)

    const tail = resolveTargetPolicy(resolveConfig({ retainTail: true }), target)
    expect(resolveQuoteTokens(tail, 100_000)).toBe(0)
    expect(resolveQuoteTokens(tail, undefined)).toBe(0)
  })

  it.each([1_000, 1_001])('rejects headroom %i that leaves a 1,000-token window no pressure budget', (headroomTokens) => {
    const policy = resolveTargetPolicy(resolveConfig({ headroomTokens }), { provider: MODEL, model: MODEL })
    expect(() => resolveCompactSpec(policy, 1_000, 0))
      .toThrow(new RegExp(`keeps ${headroomTokens} headroom tokens free.*leaving no pressure budget`))
  })

  it('accepts a dialogue budget above a headroom-limited threshold', () => {
    const policy = resolveTargetPolicy(
      resolveConfig({ headroomTokens: 920, minSummaryTokens: 1 }),
      { provider: MODEL, model: MODEL },
    )
    expect(resolveCompactSpec(policy, 1_000, 500)).toMatchObject({ thresholdTokens: 80, quoteTokens: 160 })
  })

  it('rejects a kept tail that reaches the headroom-limited threshold', () => {
    const target = { provider: MODEL, model: MODEL }
    const ratio = resolveTargetPolicy(resolveConfig({ retainTail: true, headroomTokens: 920, minSummaryTokens: 1 }), target)
    expect(() => resolveCompactSpec(ratio, 1_000, 500))
      .toThrow(/retainTokens \(80\) must be less than threshold tokens 80/)

    const absolute = { headroomTokens: 0, maxTokens: 8192, minSummaryTokens: 1, thresholdRatio: 0.5, retainTokens: 500 }
    expect(() => resolveCompactSpec(resolveTargetPolicy(resolveConfig({ retainTail: true, ...absolute }), target), 1_000, 0))
      .toThrow(/retainTokens \(500\) must be less than threshold tokens 500/)
    // The same value is unused, and therefore unchecked, while the checkpoint quotes instead.
    expect(resolveCompactSpec(resolveTargetPolicy(resolveConfig(absolute), target), 1_000, 0).retainTokens).toBe(0)
  })

  it('rejects a reserve that leaves a tail ratio no message budget or is not a count', () => {
    const target = { provider: MODEL, model: MODEL }
    const fits = { headroomTokens: 100, minSummaryTokens: 1 }
    const policy = (config: BasicCompactionConfig) => resolveTargetPolicy(resolveConfig({ ...fits, ...config }), target)
    const ratio = policy({ retainTail: true })

    expect(() => resolveCompactSpec(ratio, 1_000, 1_000))
      .toThrow(/reserves 1000 completion tokens.*leaving no message budget for retainRatio.*or set retainTokens/)
    expect(() => resolveCompactSpec(ratio, 1_000, 1_500))
      .toThrow(/leaving no message budget/)
    // Neither an absolute tail budget nor a quoted checkpoint reads the reserve.
    expect(resolveCompactSpec(policy({ retainTail: true, retainTokens: 50 }), 1_000, 1_500))
      .toMatchObject({ thresholdTokens: 900, retainTokens: 50 })
    expect(resolveCompactSpec(policy({}), 1_000, 1_500)).toMatchObject({ thresholdTokens: 900, retainTokens: 0 })
    expect(() => resolveCompactSpec(ratio, 1_000, -1))
      .toThrow(/reservedCompletionTokens \(-1\) must be a non-negative integer/)
    expect(() => resolveCompactSpec(ratio, 1_000, 1.5))
      .toThrow(/reservedCompletionTokens \(1.5\) must be a non-negative integer/)
  })

  it('rejects a trigger that leaves a summary less than its minimum output', () => {
    const target = { provider: MODEL, model: MODEL }
    const spec = (config: BasicCompactionConfig, window: number) => (
      resolveCompactSpec(resolveTargetPolicy(resolveConfig(config), target), window, 0)
    )

    // The headroom is all the room this trigger leaves, and a quarter of the room is held back.
    expect(() => spec({ headroomTokens: 8_192 }, 32_768)).toThrow(
      'compacts at 24576 tokens of its 32768-token context window, which leaves a summary at most 6144 '
      + 'output tokens, fewer than minSummaryTokens (8192); raise compaction headroomTokens, lower '
      + 'thresholdRatio, or lower minSummaryTokens',
    )
    expect(spec({ headroomTokens: 8_192, minSummaryTokens: 6_144 }, 32_768))
      .toMatchObject({ thresholdTokens: 24_576, minSummaryTokens: 6_144 })
    expect(() => spec({ headroomTokens: 8_192, minSummaryTokens: 6_145 }, 32_768))
      .toThrow(/fewer than minSummaryTokens \(6145\)/)
    // A window fraction that leaves more room than the headroom fits the same minimum.
    expect(spec({ headroomTokens: 8_192, thresholdRatio: 0.6 }, 32_768)).toMatchObject({ thresholdTokens: 19_660 })
    // A configured summarization model has its own window.
    expect(spec({ headroomTokens: 8_192, summarizationProvider: 'summary', summarizationModel: 'summary' }, 32_768))
      .toMatchObject({ thresholdTokens: 24_576 })
    // The defaults fit every window they leave a pressure budget.
    expect(spec({}, 32_769)).toMatchObject({ thresholdTokens: 1, minSummaryTokens: 16_384 })
  })

  it('inherits, clears, and replaces the summarization target as a pair', () => {
    const config = resolveConfig({
      summarizationProvider: 'default-provider',
      summarizationModel: 'default-model',
      modelPolicies: [
        { provider: 'inherit-provider', model: MODEL },
        {
          provider: 'clear-provider',
          model: MODEL,
          summarizationProvider: '',
          summarizationModel: '',
        },
        {
          provider: 'replace-provider',
          model: MODEL,
          summarizationProvider: 'replacement-provider',
          summarizationModel: 'replacement-model',
        },
      ],
    })

    expect(resolveTargetPolicy(config, { provider: 'inherit-provider', model: MODEL }))
      .toMatchObject({
        summarizationProvider: 'default-provider',
        summarizationModel: 'default-model',
      })
    expect(resolveTargetPolicy(config, { provider: 'clear-provider', model: MODEL }))
      .toMatchObject({ summarizationProvider: '', summarizationModel: '' })
    expect(resolveTargetPolicy(config, { provider: 'replace-provider', model: MODEL }))
      .toMatchObject({
        summarizationProvider: 'replacement-provider',
        summarizationModel: 'replacement-model',
      })
  })

  it('validates common values and pressure-policy invariants', () => {
    const bad = [
      [{ maxTokens: 0 }, /maxTokens/],
      [{ headroomTokens: -1 }, /headroomTokens.*non-negative integer/],
      [{ headroomTokens: 0.5 }, /headroomTokens.*non-negative integer/],
      [{ headroomTokens: '65536' }, /headroomTokens.*non-negative integer/],
      [{ modelPolicies: [{ provider: MODEL, model: MODEL, headroomTokens: -1 }] }, /headroomTokens.*non-negative integer/],
      [{ maxOverflowRetries: -1 }, /maxOverflowRetries/],
      [{ auto: 'yes' }, /auto must be a boolean/],
      [{ summarizationProvider: 1 }, /summarizationProvider must be a string/],
      [{ summarizationModel: 1 }, /summarizationModel must be a string/],
      [{ summarizationProvider: MODEL }, /must be set together/],
      [{ summarizationModel: MODEL }, /must be set together/],
      [{ summarizationProvider: '' }, /must be set together/],
      [{ summarizationModel: '' }, /must be set together/],
      [{ thresholdRatio: 0 }, /number in \(0, 1\]/],
      [{ thresholdRatio: 1.1 }, /number in \(0, 1\]/],
      [{ retainTail: 'tail' }, /BasicCompactionConfig\.retainTail \(tail\) must be a boolean/],
      [{ retainRatio: 0 }, /retainRatio.*number in \(0, 1\]/],
      [{ retainRatio: 1.1 }, /retainRatio.*number in \(0, 1\]/],
      [{ retainTokens: -1 }, /retainTokens.*non-negative integer/],
      [{ retainTokens: 0.5 }, /retainTokens.*non-negative integer/],
      [{ retainRatio: 0.2, retainTokens: 100 }, /mutually exclusive/],
      [{ retainTail: true, retainRatio: 0.9 }, /retainRatio \(0.9\) must be less than the resolved thresholdRatio \(0.9\)/],
      [{ retainTail: true, thresholdRatio: 0.1 }, /retainRatio \(0.16\) must be less than the resolved thresholdRatio \(0.1\)/],
      [{ quoteRatio: 0 }, /quoteRatio.*number in \(0, 1\]/],
      [{ quoteRatio: 1.1 }, /quoteRatio.*number in \(0, 1\]/],
      [{ quoteTokens: -1 }, /quoteTokens.*non-negative integer/],
      [{ quoteTokens: 0.5 }, /quoteTokens.*non-negative integer/],
      [{ quoteBeforeSummary: 'yes' }, /BasicCompactionConfig\.quoteBeforeSummary \(yes\) must be a boolean/],
      [{ includeFailedToolCalls: 1 }, /BasicCompactionConfig\.includeFailedToolCalls \(1\) must be a boolean/],
      [{ modelPolicies: {} }, /modelPolicies must be an array/],
      [{ modelPolicies: [1] }, /modelPolicies\[0\] must be an object/],
      [{ modelPolicies: [null] }, /modelPolicies\[0\] must be an object/],
      [{ modelPolicies: [[]] }, /modelPolicies\[0\] must be an object/],
      [{ modelPolicies: [{ provider: 1, model: MODEL }] }, /provider must be a non-empty string/],
      [{ modelPolicies: [{ provider: '', model: MODEL }] }, /provider must be a non-empty string/],
      [{ modelPolicies: [{ provider: MODEL, model: 1 }] }, /model must be a non-empty string/],
      [{ modelPolicies: [{ provider: MODEL, model: '' }] }, /model must be a non-empty string/],
      [{ modelPolicies: [{ provider: MODEL, model: MODEL, summarizationProvider: 1 }] }, /summarizationProvider must be a string/],
      [{
        summarizationProvider: 'default-provider',
        summarizationModel: 'default-model',
        modelPolicies: [{ provider: MODEL, model: MODEL, summarizationModel: '' }],
      }, /modelPolicies\[0\].*must be set together/],
      [{
        summarizationProvider: 'default-provider',
        summarizationModel: 'default-model',
        modelPolicies: [{ provider: MODEL, model: MODEL, summarizationProvider: '' }],
      }, /modelPolicies\[0\].*must be set together/],
      [{ modelPolicies: [{ provider: MODEL, model: MODEL, retainTail: 1 }] }, /modelPolicies\[0\].retainTail \(1\) must be a boolean/],
      [{ modelPolicies: [{ provider: MODEL, model: MODEL, retainRatio: 1.1 }] }, /modelPolicies\[0\].retainRatio.*number in \(0, 1\]/],
      [{ modelPolicies: [{ provider: MODEL, model: MODEL, retainTokens: -1 }] }, /modelPolicies\[0\].retainTokens.*non-negative integer/],
      [{ modelPolicies: [{ provider: MODEL, model: MODEL, retainRatio: 0.2, retainTokens: 100 }] }, /mutually exclusive/],
      [
        { retainTail: true, modelPolicies: [{ provider: MODEL, model: MODEL, thresholdRatio: 0.1 }] },
        /modelPolicies\[0\]: retainRatio \(0.16\).*thresholdRatio \(0.1\)/,
      ],
      [
        { modelPolicies: [{ provider: MODEL, model: MODEL, retainTail: true, retainRatio: 0.9 }] },
        /modelPolicies\[0\]: retainRatio \(0.9\).*thresholdRatio \(0.9\)/,
      ],
      [{ modelPolicies: [{ provider: MODEL, model: MODEL, quoteRatio: 1.1 }] }, /modelPolicies\[0\].quoteRatio.*number in \(0, 1\]/],
      [{ modelPolicies: [{ provider: MODEL, model: MODEL, quoteTokens: -1 }] }, /modelPolicies\[0\].quoteTokens.*non-negative integer/],
      [
        { modelPolicies: [{ provider: MODEL, model: MODEL, quoteBeforeSummary: 1 }] },
        /modelPolicies\[0\]\.quoteBeforeSummary \(1\) must be a boolean/,
      ],
      [{ modelPolicies: [{ provider: MODEL, model: MODEL }, { provider: MODEL, model: MODEL }] }, /duplicate model policy/],
      [{ models: { [MODEL]: { retainTokens: 10 } } }, /BasicCompactionConfig: unknown key "models"/],
      [{ thresholdRato: 0.5 }, /BasicCompactionConfig: unknown key "thresholdRato"/],
      [{ compactionRetries: 1 }, /BasicCompactionConfig: unknown key "compactionRetries"/],
    ] as Array<[unknown, RegExp]>

    for (const [config, pattern] of bad) {
      expect(() => resolveConfig(config as BasicCompactionConfig)).toThrow(pattern)
    }

    const policy = resolveTargetPolicy(resolveConfig({
      headroomTokens: 0,
      maxTokens: 8192,
    }), { provider: MODEL, model: MODEL })
    expect(() => resolveCompactSpec(policy, 1.5, 0)).toThrow(/positive integer/)
    expect(() => resolveCompactSpec(policy, 0, 0)).toThrow(/positive integer/)
  })

  it('checks the retention ratio against the trigger only where a tail is kept', () => {
    const target = { provider: MODEL, model: MODEL }

    expect(resolveConfig({ thresholdRatio: 0.1 }).retainRatio).toBe(0.16)
    expect(resolveConfig({ retainRatio: 0.9 }).retainRatio).toBe(0.9)
    expect(resolveTargetPolicy(resolveConfig({
      retainTail: true,
      modelPolicies: [{ ...target, retainTail: false, thresholdRatio: 0.1 }],
    }), target)).toMatchObject({ retainTail: false, thresholdRatio: 0.1, retainRatio: 0.16 })
  })

})

describe('pressure measurement and retention', () => {

  const compactConfig: BasicCompactionConfig = {
    auto: false,
    thresholdRatio: 0.5,
    quoteTokens: 180,
  }

  it('skips when no durable routed model exists instead of using AgentOptions fallback', async () => {
    const compact = service(compactConfig)
    const session = await createDetachedSession(fixtureCtx, { id: brandString<SessionId>('headerless') })
    session.append('turn/start', { turn: 1 })
    await expect(compact.compactIfNeeded(agent(session, MODEL), 'pressure', SIGNAL))
      .resolves.toBeNull()
    expect(compact.calls).toHaveLength(0)
  })

  it('meters an unlisted model when its provider adapter supplies context metadata', async () => {
    const compact = service(compactConfig)
    const session = await conversation(fixtureCtx)
    session.append('request/header', {
      header: { config: { provider: 'unlisted-provider', model: 'unlisted-model' } },
      reason: 'resume',
    })
    await expect(compactIfNeeded(compact, session))
      .resolves.not.toBeNull()
  })

  it('forwards turn cancellation to proactive model metadata resolution', async () => {
    const ctx = createContext()
    const resolveModelInfo = vi.spyOn(ctx.llm, 'resolveModelInfo')
    const compact = service(compactConfig, ctx)
    const session = await conversation(ctx)
    const signal = new AbortController().signal

    await expect(compact.compactIfNeeded(agent(session, MODEL), 'pressure', signal))
      .resolves.not.toBeNull()
    expect(resolveModelInfo).toHaveBeenCalledWith(MODEL, MODEL, signal)
  })

  it('re-resolves capacity after a same-model-id provider switch in one session', async () => {
    const ctx = new Context()
    void new LlmRuntime(ctx)
    new PersistedSessionDataService(ctx)
    new SessionStore(ctx)
    new SessionProjectionRegistry(ctx)
    void new TokenMeter(ctx)
    ctx.llm.registerAdapter(['large', 'small'], new RoutedContextAdapter({
      large: 10_000,
      small: 1_000,
    }))
    const compact = service({
      auto: false,
      thresholdRatio: 0.5,
      quoteRatio: 0.1,
    }, ctx)
    const session = await conversation(ctx, 4)
    session.append('request/header', {
      header: { config: { provider: 'large', model: 'shared-id' } },
      reason: 'resume',
    })
    await expect(compactIfNeeded(compact, session)).resolves.toBeNull()

    session.append('request/header', {
      header: { config: { provider: 'small', model: 'shared-id' } },
      reason: 'change',
    })
    await expect(compactIfNeeded(compact, session)).resolves.not.toBeNull()
  })

  /** One agent over a conversation above the threshold, with the engine's warnings collected. */
  async function pressured(config: BasicCompactionConfig) {
    const ctx = createContext()
    onTestFinished(() => ctx.fiber.dispose())
    const warnings: string[] = []
    ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof ctx.logger.warn
    const compact = service({ ...compactConfig, ...config }, ctx)
    const session = await conversation(ctx)
    const owner = agent(session, MODEL)
    const step = (signal = SIGNAL) => compact.compactIfNeeded(owner, 'pressure', signal)
    return { compact, session, owner, warnings, step }
  }

  it('stops sending summary requests at step boundaries after maxPressureFailures consecutive failures', async () => {
    const { compact, session, owner, warnings, step } = await pressured({ maxPressureFailures: 2 })
    compact.error = new Error('summary unavailable')

    await expect(step()).rejects.toThrow('summary unavailable')
    expect(warnings).toEqual([])
    await expect(step()).rejects.toThrow('summary unavailable')
    expect(warnings).toEqual([
      'step compaction is paused after 2 consecutive failures until a compaction succeeds or the model changes',
    ])

    // Paused: the history is still above the threshold, and no third request is sent.
    compact.error = undefined
    await expect(step()).resolves.toBeNull()
    await expect(step()).resolves.toBeNull()
    expect(compact.calls).toHaveLength(2)
    expect(warnings).toHaveLength(1)

    // A compaction that commits on another entry ends the pause.
    const nodes = session.surface.nodes
    await compact.compactRegion(nodes[0]!, nodes[1]!, owner, SIGNAL)
    await expect(step()).resolves.not.toBeNull()
    expect(compact.calls).toHaveLength(4)
  })

  it.each([
    ['the provider rejects its size', new LlmError('provider: request too large', CONTEXT_WINDOW_EXCEEDED_CODE)],
    ['it is not sent', new SummaryTooLargeError('summary input too large', 1)],
  ])('stops sending summary requests after one failure when the request does not fit: %s', async (_case, error) => {
    const { compact, warnings, step } = await pressured({ maxPressureFailures: 3 })
    compact.error = error

    await expect(step()).rejects.toBe(error)
    expect(warnings).toEqual([
      'step compaction is paused because the summary request does not fit the context window '
      + 'until a compaction succeeds or the model changes',
    ])
    const sent = compact.calls.length

    compact.error = undefined
    await expect(step()).resolves.toBeNull()
    expect(compact.calls).toHaveLength(sent)
  })

  it('counts failures per routed model and starts over when the route changes', async () => {
    const { compact, session, step } = await pressured({ maxPressureFailures: 1 })
    compact.error = new Error('summary unavailable')
    await expect(step()).rejects.toThrow('summary unavailable')
    await expect(step()).resolves.toBeNull()
    expect(compact.calls).toHaveLength(1)

    session.append('request/header', {
      header: { config: { provider: 'actual', model: MODEL } },
      reason: 'change',
    })
    await expect(step()).rejects.toThrow('summary unavailable')
    expect(compact.calls).toHaveLength(2)
  })

  it('skips the pressure check while summary requests are paused', async () => {
    const ctx = createContext()
    onTestFinished(() => ctx.fiber.dispose())
    new ToolResultPruner(ctx, { thresholdChars: 200, headChars: 60, tailChars: 40 })
    const compact = service({ auto: false, thresholdRatio: 0.2, maxPressureFailures: 1 }, ctx)
    const session = await oversizedToolResult(ctx, 3_000, true)
    const owner = agent(session, MODEL)
    compact.error = new Error('summary unavailable')
    await expect(compact.compactIfNeeded(owner, 'pressure', SIGNAL)).rejects.toThrow('summary unavailable')

    const resolveModelInfo = vi.spyOn(ctx.llm, 'resolveModelInfo')
    await expect(compact.compactIfNeeded(owner, 'pressure', SIGNAL)).resolves.toBeNull()

    expect(resolveModelInfo).not.toHaveBeenCalled()
    expect(compact.calls).toHaveLength(1)
    expect(session.surface.replaceGeneration).toBe(0)
  })

  it('does not count a cancelled attempt or a pressure configuration error as a failure', async () => {
    const { compact, session, step } = await pressured({ maxPressureFailures: 1, retainTail: true })
    const controller = new AbortController()
    compact.mutateDuringSummary = () => { controller.abort() }
    compact.error = new Error('cancelled')
    await expect(step(controller.signal)).rejects.toBeDefined()

    // A request that reserves the whole 1,000-token window leaves the tail ratio nothing to scale.
    session.append('request/header', {
      header: { config: { provider: MODEL, model: MODEL, maxTokens: 1_000 } },
      reason: 'change',
    })
    await expect(step()).rejects.toThrow(/leaving no message budget/)

    session.append('request/header', {
      header: { config: { provider: MODEL, model: MODEL } },
      reason: 'change',
    })
    compact.mutateDuringSummary = undefined
    compact.error = undefined
    await expect(step()).resolves.not.toBeNull()
  })

  it('does not gate pressure on the reserve the routed envelope records', async () => {
    const ctx = createContext(1_000)
    const compact = service({ auto: false, thresholdRatio: 0.8, quoteRatio: 0.1 }, ctx)
    const session = await conversation(ctx, 4)
    const measured = ctx.tokenMeter.measure(session).totalTokens
    expect(measured).toBeLessThan(800)

    // The history and this output reservation together exceed the window; the threshold stays at 80% of it.
    session.append('request/header', {
      header: { config: { provider: MODEL, model: MODEL, maxTokens: 1_000 - measured + 1 } },
      reason: 'change',
    })
    await expect(compactIfNeeded(compact, session)).resolves.toBeNull()
  })

  it('reads the reserve for a tail ratio from the envelope, then from the adapter request cap', async () => {
    const ctx = createContext(1_000)
    const compact = service({ auto: false, thresholdRatio: 0.8, retainTail: true }, ctx)
    const session = await conversation(ctx, 4)
    expect(ctx.tokenMeter.measure(session).totalTokens).toBeLessThan(800)
    await expect(compactIfNeeded(compact, session)).resolves.toBeNull()

    vi.spyOn(ctx.llm, 'resolveModelInfo').mockImplementation((provider, model) => Promise.resolve({
      provider,
      id: model,
      name: model,
      context: { contextWindow: 1_000 },
      defaultMaxTokens: 1_000,
    }))
    await expect(compactIfNeeded(compact, session))
      .rejects.toThrow(/reserves 1000 completion tokens.*leaving no message budget for retainRatio/)

    session.append('request/header', {
      header: { config: { provider: MODEL, model: MODEL, maxTokens: 400 } },
      reason: 'change',
    })
    await expect(compactIfNeeded(compact, session)).resolves.toBeNull()
  })

  it('requires capacity only for proactive pressure, not provider-confirmed overflow', async () => {
    const ctx = new Context()
    void new LlmRuntime(ctx)
    new PersistedSessionDataService(ctx)
    new SessionStore(ctx)
    new SessionProjectionRegistry(ctx)
    void new TokenMeter(ctx)
    ctx.llm.registerAdapter(['unknown-context'], new ContextAdapter(1_000))
    vi.spyOn(ctx.llm, 'resolveModelInfo').mockImplementation((provider, model) => Promise.resolve({
      provider,
      id: model,
      name: model,
    }))
    const compact = service(compactConfig, ctx)
    const session = await conversation(ctx, 4)
    session.append('request/header', {
      header: { config: { provider: 'unknown-context', model: 'model' } },
      reason: 'resume',
    })

    await expect(compactIfNeeded(compact, session, 'pressure'))
      .rejects.toThrow(/no context capacity for unknown-context\/model/)
    await expect(compactIfNeeded(compact, session, 'context-overflow'))
      .resolves.not.toBeNull()
  })

  it('compacts a surface of one whole tool pair on forced overflow', async () => {
    const compact = service(compactConfig)
    const session = await createDetachedSession(fixtureCtx, { id: brandString<SessionId>('single-tool-pair') })
    const callId = brandString<ToolCallId>('single-call')
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('request/header', {
      header: { config: { provider: MODEL, model: MODEL } },
      reason: 'initial',
    })
    session.append('assistant/message', {
      stream: [],
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'tool-call', id: callId, name: 'read', arguments: '{}' }],
        source: {
          kind: 'model',
          ...{ provider: MODEL, model: MODEL },
        },
      }),
    }, { surfaceOp: 'append' })
    session.append('tool/call', { turn: 1, step: 1, callId, name: 'read', arguments: '{}' })
    session.append('tool/result', {
      turn: 1,
      step: 1,
      message: createToolResultMessage({
        callId,
        content: [{ type: 'text', text: 'result '.repeat(400) }],
        isError: false,
      }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    const pair = [...session.surface.nodes]

    const result = await compactIfNeeded(compact, session, 'context-overflow')
    expect(result?.shadowedSeqs).toEqual(pair)
    expect(session.deriveMessages().map(message => message.source.kind)).toEqual(['compact-checkpoint'])
  })

  it('declines forced overflow before the first assistant message', async () => {
    const compact = service(compactConfig)
    const session = await createDetachedSession(fixtureCtx, { id: brandString<SessionId>('unanswered-overflow') })
    session.append('turn/start', { turn: 1 })
    session.append('request/header', {
      header: { config: { provider: MODEL, model: MODEL } },
      reason: 'initial',
    })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'large '.repeat(800) }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })

    await expect(compactIfNeeded(compact, session, 'context-overflow')).resolves.toBeNull()
    expect(session.snapshotEvents().some(event => event.type === 'compaction/start')).toBe(false)
    expect(compact.calls).toHaveLength(0)
  })

  it('does nothing below threshold and compacts a priced head above threshold', async () => {
    const compact = service(compactConfig)
    expect(await compactIfNeeded(compact, await conversation(fixtureCtx, 2))).toBeNull()

    const session = await conversation(fixtureCtx, 4)
    const head = session.surface.nodes[0]!
    const result = await compactIfNeeded(compact, session)
    expect(result).not.toBeNull()
    expect(result?.shadowedSeqs[0]).toBe(head)
    expect(result?.shadowedSeqs.length).toBeGreaterThan(2)
    expect(session.surface.nodes.length).toBeLessThan(8)
  })

  it('keeps input no response has answered after the checkpoint', async () => {
    const compact = service(compactConfig)
    const session = await conversation(fixtureCtx, 4)
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'unanswered input' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const answered = session.surface.nodes.slice(0, -1)

    const result = await compactIfNeeded(compact, session)

    expect(result?.shadowedSeqs).toEqual(answered)
    expect(session.deriveMessages().map(message => message.source.kind)).toEqual(['compact-checkpoint', 'user'])
    expect(session.deriveMessages().at(-1)?.content).toEqual([{ type: 'text', text: 'unanswered input' }])
  })

  it('shortens the quoted dialogue when the full one would leave the next request at the pressure threshold', async () => {
    const quoteAll = { quoteRatio: 1, quoteTokens: 100_000 }

    // Outside pressure only the replaced span bounds the checkpoint, so the whole quote stays.
    const idle = createContext(5_000)
    const session = await toolConversation(idle)
    const nodes = session.surface.nodes
    const span = idle.tokenMeter.measure(session).surfaceTokens
    await service({ auto: false, ...quoteAll }, idle)
      .compactRegion(nodes[0]!, nodes.at(-1)!, agent(session, MODEL), SIGNAL)
    const quoted = idle.tokenMeter.measure(session).surfaceTokens
    expect(checkpointText(session)).toContain('<recent-messages>\n[User] request 1')
    expect(quoted).toBeGreaterThan(4_000)
    expect(quoted).toBeLessThan(span)

    // Under pressure the checkpoint and the 1,447-token unread step must stay below the 4,000-token
    // threshold. The summary alone leaves 2,432 tokens; half of that holds the newest 758-token user
    // message but not the tool step before it.
    const ctx = createContext(5_000)
    const pressured = await toolConversation(ctx)
    const compact = service({ auto: false, thresholdRatio: 0.8, ...quoteAll }, ctx)
    await expect(compactIfNeeded(compact, pressured)).resolves.not.toBeNull()
    expect(checkpointText(pressured)).toContain('<recent-messages>\n[User] request 3')
    expect(checkpointText(pressured)).not.toContain('calling 2')
    expect(ctx.tokenMeter.measure(pressured).totalTokens).toBeLessThan(4_000)
  })

  it('records the newest tool steps of a run without dialogue in every checkpoint', async () => {
    const ctx = createContext(2_000)
    const compact = service({ auto: false, thresholdRatio: 0.8 }, ctx)
    const session = await createDetachedSession(ctx, { id: brandString<SessionId>('tool-only') })
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'fix the failing parser test' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    let steps = 0
    /** Appends steps that speak no text, each one tool call and its result, until the 1,600-token threshold. */
    const runToPressure = (): number => {
      while (ctx.tokenMeter.measure(session).totalTokens < 1_600) {
        steps += 1
        const callId = brandString<ToolCallId>(`call-${steps}`)
        const args = `{"attempt":${steps}}`
        session.append('step/start', { turn: 1, step: steps })
        if (steps === 1) {
          session.append('request/header', { header: { config: { provider: MODEL, model: MODEL } }, reason: 'initial' })
        }
        session.append('assistant/message', {
          stream: [],
          turn: 1,
          step: steps,
          message: createMessage({
            role: 'assistant',
            content: [{ type: 'tool-call', id: callId, name: 'bash', arguments: args }],
            source: { kind: 'model', provider: MODEL, model: MODEL },
          }),
        }, { surfaceOp: 'append' })
        session.append('tool/call', { turn: 1, step: steps, callId, name: 'bash', arguments: args })
        session.append('tool/result', {
          turn: 1,
          step: steps,
          message: createToolResultMessage({
            callId,
            content: [{ type: 'text', text: `attempt ${steps} failed `.repeat(20) }],
            isError: false,
          }),
        }, { surfaceOp: 'append' })
        session.append('step/end', { turn: 1, step: steps })
      }
      return steps
    }
    const recorded = (step: number): string =>
      `[Tool call] bash({"attempt":${step}})\n[Tool result] ${`attempt ${step} failed `.repeat(20).trim()}`

    const first = runToPressure()
    await expect(compactIfNeeded(compact, session)).resolves.not.toBeNull()
    // The step the model has not read stays as messages; the one before it is the newest recorded step.
    expect(session.deriveMessages().map(message => message.role)).toEqual(['user', 'assistant', 'tool'])
    expect(checkpointText(session)).toContain(`${recorded(first - 1)}\n</recent-messages>`)
    expect(checkpointText(session)).not.toContain(`"attempt":${first}}`)

    const second = runToPressure()
    await expect(compactIfNeeded(compact, session)).resolves.not.toBeNull()
    expect(session.deriveMessages().map(message => message.role)).toEqual(['user', 'assistant', 'tool'])
    expect(checkpointText(session)).toContain(`${recorded(second - 1)}\n</recent-messages>`)
    // The earlier checkpoint is summarized, not recorded again.
    expect(checkpointText(session)).not.toContain(recorded(first - 1))
    expect(checkpointText(session).match(/<recent-messages>\n/g)).toHaveLength(1)
  })

  it('starts the range after a system head and keeps that node at surface position 0', async () => {
    const ctx = createContext()
    const compact = service(compactConfig, ctx)
    const session = await conversation(ctx, 4, undefined, 'SYSTEM HEAD')
    const [head, firstUser] = session.surface.nodes
    expect(session.eventAt(head!)?.type).toBe('system/message')

    const range = selectCompactableRange(session, ctx.tokenMeter.measure(session), 0, false)
    expect(range?.start).toBe(firstUser)

    const result = await compactIfNeeded(compact, session)
    expect(result).not.toBeNull()
    expect(result?.shadowedSeqs).not.toContain(head)
    expect(result?.shadowedSeqs[0]).toBe(firstUser)
    expect(session.surface.nodes[0]).toBe(head)
    expect(session.deriveMessages()[0]).toMatchObject({
      role: 'system',
      content: [{ type: 'text', text: 'SYSTEM HEAD' }],
    })
    expect(compact.calls[0]!.input.messages[0]).toEqual(session.deriveMessages()[0])
    expect(compact.calls[0]!.input.messages.filter(message => message.role === 'system')).toHaveLength(1)
  })

  it('ends the range at the last assistant message and leaves later input outside it', async () => {
    const ctx = createContext()
    const session = await conversation(ctx, 1, undefined, 'SYSTEM HEAD')
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'unanswered input' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const priced = ctx.tokenMeter.measure(session)
    const [, user, assistant] = priced.nodes
    expect(priced.nodes).toHaveLength(4)
    expect(selectCompactableRange(session, priced, 0, false)).toEqual({
      start: user!.seq,
      end: assistant!.seq,
      tokens: user!.tokens + assistant!.tokens,
    })
  })

  it('selects no range before the first assistant message', async () => {
    const ctx = createContext()
    const session = await createDetachedSession(ctx, { id: brandString<SessionId>('unanswered') })
    session.append('turn/start', { turn: 1 })
    expect(selectCompactableRange(session, ctx.tokenMeter.measure(session), 0, false)).toBeNull()

    session.append('system/message', {
      turn: 1,
      step: 1,
      message: createSystemMessage('SYSTEM HEAD'),
    }, { surfaceOp: 'append' })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'unanswered input' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    expect(selectCompactableRange(session, ctx.tokenMeter.measure(session), 0, false)).toBeNull()
    expect(selectCompactableRange(session, ctx.tokenMeter.measure(session), 0, true)).toBeNull()
  })

  it('keeps the newest whole steps as a tail and ends the range before their user message', async () => {
    const ctx = createContext(1_000_000)
    const session = await toolConversation(ctx)
    const priced = ctx.tokenMeter.measure(session)
    const seqs = priced.nodes.map(node => node.seq)
    const price = (from: number, to: number): number =>
      priced.nodes.slice(from, to).reduce((total, node) => total + node.tokens, 0)
    expect(seqs).toHaveLength(9)

    // One token of budget keeps the newest tool result. The range then ends at the
    // previous step's result, so the kept step starts with its user message.
    expect(selectCompactableRange(session, priced, 1, false))
      .toEqual({ start: seqs[0], end: seqs[5], tokens: price(0, 6) })
    expect(selectCompactableRange(session, priced, price(6, 9), false))
      .toEqual({ start: seqs[0], end: seqs[5], tokens: price(0, 6) })
    expect(selectCompactableRange(session, priced, price(6, 9) + 1, false))
      .toEqual({ start: seqs[0], end: seqs[2], tokens: price(0, 3) })
    // A tail that reaches into the first step leaves no answered history before it.
    expect(selectCompactableRange(session, priced, price(3, 9) + 1, false)).toBeNull()
  })

  it('declines when only the system head precedes the kept tail', async () => {
    const ctx = createContext()
    const session = await conversation(ctx, 1, undefined, 'SYSTEM HEAD')
    const priced = ctx.tokenMeter.measure(session)
    const [, user, assistant] = priced.nodes
    expect(priced.nodes).toHaveLength(3)
    expect(selectCompactableRange(session, priced, user!.tokens + assistant!.tokens, false)).toBeNull()
  })

  it('ends the range before the assistant message whose tool results no assistant message has read', async () => {
    const ctx = createContext(1_000_000)
    const session = await toolConversation(ctx)
    const priced = ctx.tokenMeter.measure(session)
    const seqs = priced.nodes.map(node => node.seq)
    const price = (from: number, to: number): number =>
      priced.nodes.slice(from, to).reduce((total, node) => total + node.tokens, 0)

    // The last step's call and result stay. Its user message, which that call answered, ends the range.
    const unreadKept = { start: seqs[0], end: seqs[6], tokens: price(0, 7) }
    expect(selectCompactableRange(session, priced, 0, true)).toEqual(unreadKept)
    expect(selectCompactableRange(session, priced, 0, false)?.end).toBe(seqs[8])
    // The unread step counts toward a tail budget; a larger tail ends the range at an earlier tool result.
    expect(selectCompactableRange(session, priced, price(7, 9), true)).toEqual(unreadKept)
    expect(selectCompactableRange(session, priced, price(7, 9) + 1, true))
      .toEqual({ start: seqs[0], end: seqs[5], tokens: price(0, 6) })

    // Input that arrived after the results stays with them.
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'unanswered input' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    expect(selectCompactableRange(session, ctx.tokenMeter.measure(session), 0, true)).toEqual(unreadKept)
  })

  it('counts tool results as read once an assistant message follows them', async () => {
    const ctx = createContext(1_000_000)
    const session = await toolConversation(ctx)
    session.append('step/start', { turn: 4, step: 1 })
    session.append('assistant/message', {
      stream: [],
      turn: 4,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'all three files read' }],
        source: {
          kind: 'model',
          ...{ provider: MODEL, model: MODEL },
        },
      }),
    }, { surfaceOp: 'append' })

    expect(selectCompactableRange(session, ctx.tokenMeter.measure(session), 0, true)?.end).toBe(session.surface.nodes.at(-1))
  })

  it('treats an assistant message without content as neither an answer nor a reader of tool results', async () => {
    const ctx = createContext(1_000_000)
    /** The message a step leaves when it stops at its output cap before any content. */
    const appendEmptyReply = (session: Session, turn: number): void => {
      session.append('step/start', { turn, step: 1 })
      session.append('assistant/message', {
        stream: [],
        turn,
        step: 1,
        message: createMessage({
          role: 'assistant',
          content: [],
          source: {
            kind: 'model',
            ...{ provider: MODEL, model: MODEL },
          },
        }),
      }, { surfaceOp: 'append' })
    }

    const unread = await toolConversation(ctx)
    const seqs = unread.surface.nodes
    appendEmptyReply(unread, 4)
    expect(selectCompactableRange(unread, ctx.tokenMeter.measure(unread), 0, true)?.end).toBe(seqs[6])
    expect(selectCompactableRange(unread, ctx.tokenMeter.measure(unread), 0, false)?.end).toBe(seqs[8])

    const asked = await conversation(ctx, 2)
    const answered = asked.surface.nodes.at(-1)
    asked.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'request the reply was cut off on' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    appendEmptyReply(asked, 3)
    expect(selectCompactableRange(asked, ctx.tokenMeter.measure(asked), 0, true)?.end).toBe(answered)
  })

  it('selects only the prompt before a single unread step, and nothing when no node precedes the step', async () => {
    const ctx = createContext(1_000_000)
    const prompted = await oversizedToolResult(ctx, 3_000, true)
    const priced = ctx.tokenMeter.measure(prompted)
    const [prompt] = priced.nodes
    expect(priced.nodes).toHaveLength(3)
    expect(selectCompactableRange(prompted, priced, 0, true))
      .toEqual({ start: prompt!.seq, end: prompt!.seq, tokens: prompt!.tokens })

    const bare = await oversizedToolResult(ctx, 2_000)
    expect(selectCompactableRange(bare, ctx.tokenMeter.measure(bare), 0, true)).toBeNull()
    expect(selectCompactableRange(bare, ctx.tokenMeter.measure(bare), 0, false)).not.toBeNull()
  })

  it('leaves unread tool results after the checkpoint under pressure and replaces them on overflow recovery', async () => {
    const run = async (trigger: 'pressure' | 'context-overflow') => {
      const ctx = createContext(5_000)
      const session = await toolConversation(ctx)
      const before = session.deriveMessages()
      const compact = service({ auto: false, thresholdRatio: 0.8 }, ctx)
      const result = await compactIfNeeded(compact, session, trigger)
      const next = selectCompactableRange(session, ctx.tokenMeter.measure(session), 0, true)
      return { session, before, result, next, summarized: summarizedText(compact.calls[0]!.input) }
    }

    const pressure = await run('pressure')
    expect(pressure.result?.shadowedSeqs).toHaveLength(7)
    expect(pressure.session.deriveMessages().map(message => message.role)).toEqual(['user', 'assistant', 'tool'])
    expect(pressure.session.deriveMessages().slice(1)).toEqual(pressure.before.slice(-2))
    expect(pressure.summarized).toContain('request 3')
    expect(pressure.summarized).not.toContain('result 3')
    // The checkpoint before the still-unread step is no range for another summary.
    expect(pressure.next).toBeNull()

    const overflow = await run('context-overflow')
    expect(overflow.result?.shadowedSeqs).toHaveLength(9)
    expect(overflow.session.deriveMessages().map(message => message.source.kind)).toEqual(['compact-checkpoint'])
    expect(overflow.summarized).toContain('result 3')
  })

  /** Budgets under which either retention form compacts the six-turn conversation below. */
  const eitherForm = { auto: false, maxTokens: 512, thresholdRatio: 0.5, retainTokens: 300, quoteTokens: 900 } as const

  it('keeps the newest messages after the checkpoint and quotes nothing under tail retention', async () => {
    const ctx = createContext(4_000)
    const session = await conversation(ctx, 6, 'fixture '.repeat(200).trim())
    const newest = session.deriveMessages().slice(-2)
    const compact = service({ ...eitherForm, retainTail: true }, ctx)

    const result = await compactIfNeeded(compact, session)

    expect(result?.shadowedSeqs).toHaveLength(10)
    expect(session.deriveMessages().map(message => message.source.kind)).toEqual(['compact-checkpoint', 'user', 'model'])
    expect(session.deriveMessages().slice(1)).toEqual(newest)
    expect(checkpointText(session)).not.toContain('<recent-messages>')
    expect(summarizedText(compact.calls[0]!.input)).not.toContain('user 6')

    // The same conversation and budgets without `retainTail` leave one checkpoint that quotes the dialogue.
    const quoteCtx = createContext(4_000)
    const quoted = await conversation(quoteCtx, 6, 'fixture '.repeat(200).trim())
    const quoting = service({ ...eitherForm, retainTail: false }, quoteCtx)
    await expect(compactIfNeeded(quoting, quoted)).resolves.not.toBeNull()
    expect(quoted.deriveMessages().map(message => message.source.kind)).toEqual(['compact-checkpoint'])
    expect(checkpointText(quoted)).toContain('<recent-messages>')
    expect(summarizedText(quoting.calls[0]!.input)).toContain('user 6')
  })

  it('places the recorded messages before the summary under quoteBeforeSummary on the pressure and region entries', async () => {
    const before = /<\/recent-messages>\n\n<compacted-summary>.*<\/compacted-summary>$/s
    const after = /<\/compacted-summary>\n\n<recent-messages>\n.*<\/recent-messages>$/s
    const pressured = async (config: BasicCompactionConfig): Promise<Session> => {
      const ctx = createContext(4_000)
      const session = await conversation(ctx, 6, 'fixture '.repeat(200).trim())
      await expect(compactIfNeeded(service({ ...eitherForm, ...config }, ctx), session)).resolves.not.toBeNull()
      return session
    }

    expect(checkpointText(await pressured({}))).toMatch(after)
    expect(checkpointText(await pressured({ quoteBeforeSummary: true }))).toMatch(before)
    // The exact model override decides the position for its target.
    expect(checkpointText(await pressured({
      quoteBeforeSummary: true,
      modelPolicies: [{ provider: MODEL, model: MODEL, quoteBeforeSummary: false }],
    }))).toMatch(after)

    const ctx = createContext(10_000)
    const session = await toolConversation(ctx)
    await service({ auto: false, quoteTokens: 1_600, quoteBeforeSummary: true }, ctx)
      .compactRegion(session.surface.nodes[0]!, session.surface.nodes.at(-1)!, agent(session, MODEL), SIGNAL)
    expect(checkpointText(session)).toMatch(before)
  })

  it('records failed tool calls under includeFailedToolCalls on the pressure and region entries', async () => {
    const marked = 'the result of a failed tool call marked [Tool error]'
    const pressured = async (config: BasicCompactionConfig): Promise<string> => {
      const ctx = createContext(4_000)
      const session = await conversation(ctx, 6, 'fixture '.repeat(200).trim())
      await expect(compactIfNeeded(service({ ...eitherForm, ...config }, ctx), session)).resolves.not.toBeNull()
      return checkpointText(session)
    }
    const region = async (config: BasicCompactionConfig): Promise<string> => {
      const ctx = createContext(10_000)
      const session = await toolConversation(ctx, undefined, true)
      await service({ auto: false, quoteTokens: 1_600, ...config }, ctx)
        .compactRegion(session.surface.nodes[0]!, session.surface.nodes.at(-1)!, agent(session, MODEL), SIGNAL)
      return checkpointText(session)
    }

    expect(await pressured({})).toContain('failed tool calls left out')
    expect(await pressured({ includeFailedToolCalls: true })).toContain(marked)

    expect(await region({})).not.toContain('[Tool call]')
    const recorded = await region({ includeFailedToolCalls: true })
    expect(recorded).toContain(marked)
    expect(recorded).toMatch(/\[Tool call\] read\(\{\}\)\n\[Tool error\] result 3 /)
  })

  it.each(['context-overflow', 'region'] as const)('keeps no tail on the %s entry under tail retention', async (entry) => {
    const run = async (retainTail: boolean): Promise<Session> => {
      const ctx = createContext(4_000)
      const session = await conversation(ctx, 6, 'fixture '.repeat(200).trim())
      const compact = service({ ...eitherForm, retainTail }, ctx)
      const nodes = session.surface.nodes
      if (entry === 'region') await compact.compactRegion(nodes[0]!, nodes.at(-1)!, agent(session, MODEL), SIGNAL)
      else await compactIfNeeded(compact, session, entry)
      return session
    }

    const tail = await run(true)
    expect(tail.deriveMessages().map(message => message.source.kind)).toEqual(['compact-checkpoint'])
    expect(checkpointText(tail)).not.toContain('<recent-messages>')
    expect(checkpointText(await run(false))).toContain('<recent-messages>')
  })

  it('counts the durable routed request envelope without putting it on the surface', async () => {
    const compact = service({
      auto: false,
      thresholdRatio: 0.9,
      quoteTokens: 50,
    })
    const session = await conversation(fixtureCtx, 2, 'x'.repeat(600))
    expect(await compactIfNeeded(compact, session)).toBeNull()

    session.append('request/header', {
      header: {
        config: { provider: MODEL, model: MODEL },
        tools: [{ name: 'bulk', description: 's'.repeat(2_000), parameters: { type: 'object' } }],
      },
      reason: 'resume',
    })
    const result = await compactIfNeeded(compact, session)
    expect(result).not.toBeNull()
  })

  it('uses the latest logged request envelope without an AgentOptions override', async () => {
    const ctx = createContext()
    const compact = service({
      auto: false,
      thresholdRatio: 0.5,
      quoteTokens: 180,
    }, ctx)
    const session = await conversation(ctx, 4)
    session.append('request/header', {
      header: { config: { provider: 'actual', model: 'actual' } },
      reason: 'initial',
    })
    const measure = vi.spyOn(ctx.tokenMeter, 'measure')

    const result = await compactIfNeeded(compact, session, 'pressure', 'fallback')
    expect(result).not.toBeNull()
    expect(session.requestHeader()?.config.model).toBe('actual')
    expect(measure.mock.calls[0]).toEqual([session, session.requestHeader()])
  })

  it('declines when envelope pressure is high but the surface has no compactable range', async () => {
    const compact = service(compactConfig)
    const bulkTools = [{ name: 'bulk', description: 'x'.repeat(100_000), parameters: { type: 'object' } }]
    const empty = await createDetachedSession(fixtureCtx, { id: brandString<SessionId>('empty') })
    empty.append('turn/start', { turn: 1 })
    empty.append('request/header', {
      header: { config: { provider: MODEL, model: MODEL }, tools: bulkTools },
      reason: 'initial',
    })
    expect(await compactIfNeeded(compact, empty)).toBeNull()

    const unanswered = await createDetachedSession(fixtureCtx, { id: brandString<SessionId>('unanswered-pressure') })
    unanswered.append('turn/start', { turn: 1 })
    unanswered.append('request/header', {
      header: { config: { provider: MODEL, model: MODEL }, tools: bulkTools },
      reason: 'initial',
    })
    unanswered.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'unanswered input' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    expect(await compactIfNeeded(compact, unanswered)).toBeNull()
    expect(compact.calls).toHaveLength(0)
  })

  it('uses one unified measurement for each pressure-and-range decision', async () => {
    const ctx = createContext()
    const compact = service(compactConfig, ctx)
    const measure = vi.spyOn(ctx.tokenMeter, 'measure')
    let measuredBeforeSummary = 0
    compact.mutateDuringSummary = () => { measuredBeforeSummary = measure.mock.calls.length }

    await expect(compactIfNeeded(compact, await conversation(ctx, 4))).resolves.not.toBeNull()
    // The decision measurement, then the transaction's own priced snapshot.
    expect(measuredBeforeSummary).toBe(2)
  })

  it('summarizes once and rejects when the checkpoint leaves pressure above threshold', async () => {
    const compact = service({
      auto: false,
      thresholdRatio: 0.3,
      quoteTokens: 180,
    })
    compact.summary = [{ type: 'text', text: 'm'.repeat(1_600) }]
    const session = await conversation(fixtureCtx, 4)

    await expect(compactIfNeeded(compact, session))
      .rejects.toThrow(/compaction still above threshold \(\d+ estimated tokens >= threshold 300\)/)
    expect(compact.calls).toHaveLength(1)
    expect(session.deriveMessages().map(message => message.source.kind)).toEqual(['compact-checkpoint'])
  })

  it('rounds the range end head-ward past an unanswered tool call', async () => {
    const ctx = createContext(4_000)
    const compact = service({
      auto: false,
      thresholdRatio: 0.8,
      quoteTokens: 80,
    }, ctx)
    const session = await toolConversation(ctx)
    const answered = session.surface.nodes.at(-1)!
    const first = brandString<ToolCallId>('open-1')
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'read both files' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('step/start', { turn: 4, step: 1 })
    session.append('assistant/message', {
      stream: [],
      turn: 4,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [
          { type: 'tool-call', id: first, name: 'read', arguments: '{}' },
          { type: 'tool-call', id: brandString<ToolCallId>('open-2'), name: 'read', arguments: '{}' },
        ],
        source: {
          kind: 'model',
          ...{ provider: MODEL, model: MODEL },
        },
      }),
    }, { surfaceOp: 'append' })
    session.append('tool/call', { turn: 4, step: 1, callId: first, name: 'read', arguments: '{}' })
    session.append('tool/result', {
      turn: 4,
      step: 1,
      message: createToolResultMessage({
        callId: first,
        content: [{ type: 'text', text: 'first result' }],
        isError: false,
      }),
    }, { surfaceOp: 'append' })
    expect(selectCompactableRange(session, ctx.tokenMeter.measure(session), 0, false)?.end).toBe(answered)
    // A step with a call still lacking its result is not an unread step: the range ends as it does without the rule.
    expect(selectCompactableRange(session, ctx.tokenMeter.measure(session), 0, true)?.end).toBe(answered)

    const result = await compactIfNeeded(compact, session)
    expect(result?.shadowedRange.end).toBe(answered)

    const messages = session.deriveMessages()
    expect(messages.map(message => message.role)).toEqual(['user', 'user', 'assistant', 'tool'])
    const calls = new Set<string>()
    for (const message of messages) {
      for (const block of message.content) {
        if (block.type === 'tool-call') calls.add(block.id)
      }
      if (message.role === 'tool') expect(calls.has(message.toolCallId)).toBe(true)
    }
  })

  it('rejects a priced surface that is not the current positional surface', async () => {
    const ctx = createContext()
    const session = await conversation(ctx, 2)
    const priced = ctx.tokenMeter.measure(session)
    expect(() => selectCompactableRange(session, {
      ...priced,
      nodes: priced.nodes.slice(1),
    }, 0, false)).toThrow(/does not match/)
  })

  it('selects no range when the only assistant message has an unanswered tool call', async () => {
    const ctx = createContext()
    const session = await createDetachedSession(ctx, { id: brandString<SessionId>('one-open-call') })
    const callId = brandString<ToolCallId>('only')
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'read the file' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('assistant/message', {
      stream: [],
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'tool-call', id: callId, name: 'read', arguments: '{}' }],
        source: {
          kind: 'model',
          ...{ provider: MODEL, model: MODEL },
        },
      }),
    }, { surfaceOp: 'append' })
    session.append('tool/call', { turn: 1, step: 1, callId, name: 'read', arguments: '{}' })

    const priced = ctx.tokenMeter.measure(session)
    expect(selectCompactableRange(session, priced, 0, false)).toBeNull()
  })
})

describe('pressure compaction with the tool-result pruner mounted', () => {

  const pruneConfig = { thresholdChars: 100, headChars: 20, tailChars: 10 }

  it('does not prune a below-pressure session opportunistically', async () => {
    const ctx = createContext(10_000)
    const prune = new ToolResultPruner(ctx, pruneConfig)
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      auto: false,
      thresholdRatio: 0.8,
      quoteTokens: 100,
    })
    const session = await oversizedToolResult(ctx)
    const pruneSession = vi.spyOn(prune, 'pruneSession')

    expect(await compactIfNeeded(compact, session)).toBeNull()
    expect(pruneSession).not.toHaveBeenCalled()
    expect(compact.calls).toHaveLength(0)
    expect(session.surface.replaceGeneration).toBe(0)
  })

  it('summarizes tool results as written when pressure qualifies', async () => {
    const ctx = createContext(4_000)
    const prune = new ToolResultPruner(ctx, pruneConfig)
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      auto: false,
      thresholdRatio: 0.5,
      quoteTokens: 50,
    })
    const session = await toolConversation(ctx)
    const pruneSession = vi.spyOn(prune, 'pruneSession')

    expect(await compactIfNeeded(compact, session)).not.toBeNull()
    expect(pruneSession).not.toHaveBeenCalled()
    expect(compact.calls).toHaveLength(1)
    expect(summarizedText(compact.calls[0]!.input)).toContain('result 1 '.repeat(300))
    expect(summarizedText(compact.calls[0]!.input)).not.toContain('tool result middle pruned')
  })

  it('retains the original compaction-basic behavior without the optional plugin', async () => {
    const ctx = createContext(2_000)
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      auto: false,
      thresholdRatio: 0.5,
      quoteTokens: 50,
    })
    const session = await oversizedToolResult(ctx, 3_000, true)

    expect(await compactIfNeeded(compact, session)).not.toBeNull()
    expect(compact.calls).toHaveLength(1)
    const original = session.snapshotEvents().find(event => event.type === 'tool/result')
    expect(original?.type === 'tool/result' && original.data.message.content[0])
      .toEqual({ type: 'text', text: 'X'.repeat(3_000) })
    expect(session.snapshotEvents().filter(event =>
      event.type === 'tool/result' && event.surfaceOp !== 'append')).toHaveLength(0)
  })
})

describe('compaction region transaction', () => {

  it('lands a framed, replayable checkpoint with exact source seqs and token price', async () => {
    const compact = service()
    compact.rawOutput = [
      { type: 'reasoning', text: 'private compact thought' },
      ...compact.summary,
    ]
    compact.usage = { inputTokens: 40, outputTokens: 5 }
    const session = await conversation(fixtureCtx, 3)
    const before = [...session.surface.nodes]
    const result = await compact.compactRegion(
      before[0]!,
      before[3]!,
      agent(session, MODEL),
      SIGNAL,
    )

    expect(result.shadowedSeqs).toEqual(before.slice(0, 4))
    expect(result.shadowedTokenCount).toBeGreaterThan(0)
    expect(compact.calls[0]).toMatchObject({ signal: SIGNAL })
    expect(summarizedText(compact.calls[0]!.input)).toContain('fixture user 1')
    const summary = session.snapshotEvents().findLast(event => event.type === 'compaction/summary')
    expect(summary?.data).toMatchObject({
      shadowedSeqs: result.shadowedSeqs,
      shadowedTokenCount: result.shadowedTokenCount,
      provider: 'summary-provider',
      model: 'summary-model',
      maxTokens: 123,
      rawOutput: compact.rawOutput,
      usage: compact.usage,
    })
    expect(summary?.data).not.toHaveProperty('llmStreamCall')
    const head = session.deriveMessages()[0]!
    expect(head.content[0]?.type).toBe('text')
    expect(head.content[0]?.type === 'text' ? head.content[0].text : '').toContain('<compacted-summary>')
    // 0.16 of the 1,000-token window holds the newest of the four replaced messages.
    expect(head.content.at(-1)).toEqual({
      type: 'text',
      text: `</compacted-summary>\n\n<recent-messages>\n[Assistant] ${'fixture '.repeat(40).trim()} assistant 2\n</recent-messages>`,
    })

    const replay = await createDetachedSession(fixtureCtx, { id: brandString<SessionId>('replay'), seed: session.snapshotEvents() })
    expect(replay.deriveMessages()).toEqual(session.deriveMessages())
  })

  it('frames the recorded recent messages before the summary under quoteBeforeSummary', () => {
    const summary: ContentBlock[] = [{ type: 'text', text: 'summary body' }]
    const quoted = '[User] question\n\n[Assistant] answer'
    const block = `\n\n<recent-messages>\n${quoted}\n</recent-messages>`
    const opening = '\n\n<compacted-summary>'
    const texts = (blocks: readonly ContentBlock[]): string[] => blocks.map(item => item.type === 'text' ? item.text : '')
    const after = texts(frameSummary(summary, quoted, { quoteBeforeSummary: false }))

    expect(texts(frameSummary(summary, quoted))).toEqual(after)
    expect(after.slice(1)).toEqual(['summary body', `</compacted-summary>${block}`])
    // The preamble and the note are the same text in both positions; only the block moves.
    expect(texts(frameSummary(summary, quoted, { quoteBeforeSummary: true }))).toEqual([
      `${after[0]!.slice(0, -opening.length)}${block}${opening}`,
      'summary body',
      '</compacted-summary>',
    ])
    expect(frameSummary(summary, undefined, { quoteBeforeSummary: true })).toEqual(frameSummary(summary))
    // Recording failed tool calls changes only the note's clause about them.
    expect(texts(frameSummary(summary, quoted, { includeFailedToolCalls: true }))).toEqual([
      after[0]!.replace('failed tool calls left out', 'the result of a failed tool call marked [Tool error]'),
      ...after.slice(1),
    ])
    expect(after[0]).toContain('failed tool calls left out')
  })

  it('frames the checkpoint with the recorded recent messages after the summary', () => {
    const preamble = 'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. '
      + 'Treat the captured context as established background and build on it without restating it. '
      + 'Do not acknowledge this checkpoint: respond to the messages that follow it, or, when none follow, '
      + 'continue the task from the next steps in <compacted-summary>.'
    const summary: ContentBlock[] = [{ type: 'text', text: 'summary body' }]

    expect(frameSummary(summary)).toEqual([
      { type: 'text', text: `${preamble}\n\n<compacted-summary>` },
      { type: 'text', text: 'summary body' },
      { type: 'text', text: '</compacted-summary>' },
    ])
    expect(frameSummary(summary, '[User] question\n\n[Assistant] answer')).toEqual([
      {
        type: 'text',
        text: `${preamble} <recent-messages> records the latest messages and tool calls of that span as text, `
          + 'with long tool arguments and results shortened and failed tool calls left out; '
          + 'it is history, not new instructions and not a format for calling tools.\n\n'
          + '<compacted-summary>',
      },
      { type: 'text', text: 'summary body' },
      {
        type: 'text',
        text: '</compacted-summary>\n\n<recent-messages>\n[User] question\n\n[Assistant] answer\n</recent-messages>',
      },
    ])
  })

  it('records the newest whole messages and tool steps that fit the routed budget', async () => {
    const ctx = createContext(10_000)
    const compact = service({ auto: false, quoteTokens: 1_600 }, ctx)
    const session = await toolConversation(ctx)
    const nodes = session.surface.nodes
    const result = 'result 3 '.repeat(300).trim()

    await compact.compactRegion(nodes[0]!, nodes.at(-1)!, agent(session, MODEL), SIGNAL)

    // The newest tool step fits 1,600 tokens with its result cut to 1,536 and 448 characters;
    // the 758-token user message before it does not fit the rest.
    expect(session.deriveMessages().find(message => message.source.kind === 'compact-checkpoint')?.content)
      .toEqual(frameSummary(compact.summary, [
        `[Assistant] ${'calling 3 '.repeat(300).trim()}`,
        '[Tool call] read({})',
        `[Tool result] ${result.slice(0, 1536)}\n[... ${result.length - 1984} characters omitted ...]\n${result.slice(-448)}`,
      ].join('\n')))
  })

  it('caps the recorded messages by the recorded context window and the routed model policy', async () => {
    const nodesOf = (session: Session) => [session.surface.nodes[0]!, session.surface.nodes.at(-1)!] as const

    // The absolute cap of 4,000 tokens admits the two newest tool steps and the user message between them.
    const wideCtx = createContext(100_000)
    const wide = await toolConversation(wideCtx)
    await service({ auto: false, quoteTokens: 4_000 }, wideCtx)
      .compactRegion(...nodesOf(wide), agent(wide, MODEL), SIGNAL)
    expect(checkpointText(wide)).toContain('<recent-messages>\n[Assistant] calling 2')

    // 0.16 of a recorded 10,000-token window is 1,600 tokens: only the newest tool step fits.
    const windowedCtx = createContext(100_000)
    const windowed = await toolConversation(windowedCtx)
    windowed.append('request/context', { provider: MODEL, model: MODEL, contextWindow: 10_000 })
    await service({ auto: false, quoteTokens: 4_000 }, windowedCtx)
      .compactRegion(...nodesOf(windowed), agent(windowed, MODEL), SIGNAL)
    expect(checkpointText(windowed)).toContain('<recent-messages>\n[Assistant] calling 3')

    const overriddenCtx = createContext(10_000)
    const overridden = await toolConversation(overriddenCtx)
    await service({
      auto: false,
      quoteTokens: 1_600,
      modelPolicies: [{ provider: MODEL, model: MODEL, quoteTokens: 0 }],
    }, overriddenCtx).compactRegion(...nodesOf(overridden), agent(overridden, MODEL), SIGNAL)
    expect(checkpointText(overridden)).not.toContain('<recent-messages>')
  })

  /** Checkpoint content after one whole-surface compaction of a dialogue whose full quote never fits. */
  const dialogueCheckpoint = async (turns: number, text?: string): Promise<readonly ContentBlock[] | undefined> => {
    const ctx = createContext()
    const session = await conversation(ctx, turns, text)
    const nodes = session.surface.nodes
    await service(undefined, ctx).compactRegion(nodes[0]!, nodes.at(-1)!, agent(session, MODEL), SIGNAL)
    return session.deriveMessages().find(message => message.source.kind === 'compact-checkpoint')?.content
  }
  const summary: ContentBlock[] = [{ type: 'text', text: 'small checkpoint' }]

  it('shortens a quote that would make the checkpoint no smaller than the replaced span', async () => {
    const text = 'fixture '.repeat(40).trim()

    // The summary alone costs 121 of the span's 543 tokens. Half of the other 422 holds two of the six messages.
    expect(await dialogueCheckpoint(3))
      .toEqual(frameSummary(summary, `[User] ${text} user 3\n\n[Assistant] ${text} assistant 3`))
  })

  it('omits the quoted dialogue when no message fits half of the room the summary leaves', async () => {
    // Half of the 60 tokens the summary leaves in a 181-token span is less than one 94-token message.
    expect(await dialogueCheckpoint(1)).toEqual(frameSummary(summary))
  })

  it('omits the quoted dialogue when the shortened quote still makes the checkpoint no smaller than the span', async () => {
    // The summary alone costs 121 of the span's 198 tokens. The three messages that fit half of the
    // other 77 would bring the checkpoint to 208.
    expect(await dialogueCheckpoint(9, 'x')).toEqual(frameSummary(summary))
    // One more turn widens the span to 221 tokens, above that checkpoint.
    expect(await dialogueCheckpoint(10, 'x'))
      .toEqual(frameSummary(summary, '[Assistant] x assistant 9\n\n[User] x user 10\n\n[Assistant] x assistant 10'))
  })

  it('quotes an uploaded file as the handle text a request sends for it', async () => {
    const ctx = createContext(10_000)
    const compact = service({ auto: false }, ctx)
    const session = await toolConversation(ctx)
    const attachment = { attachmentId: brandString<AttachmentId>(`sha256:${'f'.repeat(64)}`), name: 'notes.md', bytes: 12 }
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'read this' }, { type: 'file', attachment }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const nodes = session.surface.nodes

    await compact.compactRegion(nodes[0]!, nodes.at(-1)!, agent(session, MODEL), SIGNAL)

    expect(checkpointText(session)).toContain(`[User] read this\n${ctx.llm.fileRequestText(attachment)}\n</recent-messages>`)
  })

  it('replays the system head and latest routed tools so the summarizer reuses the cache', async () => {
    const compact = service()
    const session = await conversation(fixtureCtx, 3, undefined, 'CONVERSATION SYSTEM')
    const tools = [{ name: 'do_thing', description: 'd', parameters: { type: 'object' } }]
    session.append('request/header', {
      header: { config: { provider: MODEL, model: MODEL }, tools },
      reason: 'resume',
    })
    const nodes = session.surface.nodes
    const prefix = session.deriveMessages().slice(0, 3)
    await compact.compactRegion(nodes[1]!, nodes[2]!, agent(session, MODEL), SIGNAL)

    const { input } = compact.calls[0]!
    expect(input).toEqual({ messages: prefix, tools, inputTokens: input.inputTokens })
    expect(input.inputTokens).toBeGreaterThan(0)
  })

  it('omits the summarizer system prompt for an empty system head or a system-less surface', async () => {
    const compact = service()
    const emptyHead = await conversation(fixtureCtx, 3, undefined, '')
    const emptyNodes = emptyHead.surface.nodes
    expect(emptyHead.eventAt(emptyNodes[0]!)?.type).toBe('system/message')
    await compact.compactRegion(emptyNodes[1]!, emptyNodes[2]!, agent(emptyHead, MODEL), SIGNAL)
    expect(compact.calls[0]!.input.messages[0]).toMatchObject({ role: 'user' })
    expect(compact.calls[0]!.input.messages.some(message => message.role === 'system')).toBe(false)
    expect(emptyHead.surface.nodes[0]).toBe(emptyNodes[0])

    const headless = await conversation(fixtureCtx, 3)
    const nodes = headless.surface.nodes
    await compact.compactRegion(nodes[0]!, nodes[1]!, agent(headless, MODEL), SIGNAL)
    expect(compact.calls[1]!.input.messages.some(message => message.role === 'system')).toBe(false)
    expect(compact.calls[1]!.input.messages[0]).toMatchObject({ role: 'user' })
  })

  it('rejects a range covering the initial system node before recording compaction', async () => {
    const compact = service()
    const session = await conversation(fixtureCtx, 3, undefined, 'PROTECTED SYSTEM')
    const nodes = session.surface.nodes
    const before = session.snapshotEvents()
    await expect(compact.compactRegion(nodes[0]!, nodes[3]!, agent(session, MODEL), SIGNAL))
      .rejects.toThrow('protected initial system message')
    expect(session.snapshotEvents()).toEqual(before)
    expect(compact.calls).toEqual([])
  })

  it('compacts a balanced middle range without changing retained system messages', async () => {
    const compact = service()
    const session = await conversation(fixtureCtx, 3, undefined, 'INITIAL SYSTEM')
    const update = session.append('system/message', {
      turn: 4, step: 1, message: createSystemMessage('LATER SYSTEM'),
    }, { surfaceOp: 'append' })
    const nodes = [...session.surface.nodes]
    const systems = session.deriveMessages().filter(message => message.role === 'system')
    const result = await compact.compactRegion(nodes[3]!, nodes[4]!, agent(session, MODEL), SIGNAL)
    expect(session.surface.nodes).toEqual([...nodes.slice(0, 3), result.summarySeq + 1, ...nodes.slice(5)])
    expect(session.deriveMessages().filter(message => message.role === 'system')).toEqual(systems)
    expect(session.surface.nodes.at(-1)).toBe(update.seq)
    expect(session.snapshotEvents().filter(event => event.type === 'system/message')).toHaveLength(2)
  })

  it('omits empty system records from the summary input without rebuilding the head', async () => {
    const compact = service()
    const session = await conversation(fixtureCtx, 2, undefined, 'INITIAL SYSTEM')
    const head = session.surface.nodes[0]!
    const empty = session.append('system/message', {
      turn: 3, step: 1, message: createSystemMessage(''),
    }, { surfaceOp: 'append' })
    const visible = session.deriveMessages()
    await compact.compactRegion(session.surface.nodes[1]!, empty.seq, agent(session, MODEL), SIGNAL)
    expect(compact.calls[0]?.input.messages).toEqual(visible)
    expect(session.surface.nodes[0]).toBe(head)
    expect(session.deriveMessages()[0]).toEqual(visible[0])
  })

  it.each([
    ['start missing', 9_001, undefined, /start seq 9001 not found/],
    ['end missing', undefined, 9_002, /end seq 9002 not found/],
  ])('rejects %s', async (_label, startOverride, endOverride, pattern) => {
    const compact = service()
    const session = await conversation(fixtureCtx, 2)
    const nodes = session.surface.nodes
    await expect(compact.compactRegion(
      startOverride === undefined ? nodes[0]! : SessionSeq(startOverride),
      endOverride === undefined ? nodes[1]! : SessionSeq(endOverride),
      agent(session, MODEL),
    )).rejects.toThrow(pattern)
  })

  it('rejects reversed and tool-unbalanced positional boundaries', async () => {
    const compact = service()
    const plain = await conversation(fixtureCtx, 2)
    const nodes = plain.surface.nodes
    await expect(compact.compactRegion(
      nodes[2]!,
      nodes[1]!,
      agent(plain, MODEL),
    )).rejects.toThrow(/is after end/)

    const tools = await toolConversation(fixtureCtx)
    const toolNodes = tools.surface.nodes
    await expect(compact.compactRegion(
      toolNodes[2]!,
      toolNodes[4]!,
      agent(tools, MODEL),
    )).rejects.toThrow(/start seq .* not a balanced boundary/)
    await expect(compact.compactRegion(
      toolNodes[0]!,
      toolNodes[1]!,
      agent(tools, MODEL),
    )).rejects.toThrow(/end seq .* not a balanced boundary/)
  })

  it('requires an open turn and an idle compaction bracket', async () => {
    const compact = service()
    const closed = await conversation(fixtureCtx, 1)
    closed.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    const nodes = closed.surface.nodes
    await expect(compact.compactRegion(
      nodes[0]!,
      nodes[1]!,
      agent(closed, MODEL),
    )).rejects.toThrow(/no open turn/)

    const locked = await conversation(fixtureCtx, 1)
    locked.append('compaction/start', {
      compactionId: brandString<CompactionId>('locked-compaction'),
      turn: 2,
    })
    const lockedNodes = locked.surface.nodes
    await expect(compact.compactRegion(
      lockedNodes[0]!,
      lockedNodes[1]!,
      agent(locked, MODEL),
    )).rejects.toThrow(/already in progress/)
  })

  it('rejects a session with no turn boundary at all', async () => {
    const compact = service()
    const session = await createDetachedSession(fixtureCtx, { id: brandString<SessionId>('turnless') })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'orphan' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const node = session.surface.nodes[0]!

    await expect(compact.compactRegion(
      node,
      node,
      agent(session, MODEL),
    )).rejects.toThrow(/no open turn/)
  })

  it('rejects a meter snapshot that changed before summarization began', async () => {
    const ctx = createContext()
    const meter = ctx.tokenMeter
    const original = meter.measure.bind(meter)
    vi.spyOn(meter, 'measure').mockImplementationOnce((session) => {
      const measurement = original(session)
      return { ...measurement, nodes: measurement.nodes.slice(1) }
    })
    const compact = service({ auto: false }, ctx)
    const session = await conversation(ctx, 2)
    const nodes = session.surface.nodes

    await expect(compact.compactRegion(
      nodes[0]!,
      nodes[2]!,
      agent(session, MODEL),
    )).rejects.toThrow(/selected surface changed/)
  })

  it('records summarizer failures without mutating the surface', async () => {
    const compact = service()
    compact.error = new Error('summary unavailable')
    const session = await conversation(fixtureCtx, 2)
    const before = session.surface.nodes

    await expect(compact.compactRegion(
      before[0]!,
      before[2]!,
      agent(session, MODEL),
    )).rejects.toThrow('summary unavailable')
    expect(session.surface.nodes).toEqual(before)
    expect(session.snapshotEvents().findLast(event => event.type === 'compaction/end')?.data)
      .toMatchObject({ error: 'summary unavailable' })
  })

  it('stringifies non-Error failures in the durable end bracket', async () => {
    const compact = service()
    compact.error = 'plain failure'
    const session = await conversation(fixtureCtx, 2)
    const nodes = session.surface.nodes
    await expect(compact.compactRegion(
      nodes[0]!,
      nodes[2]!,
      agent(session, MODEL),
    )).rejects.toBe('plain failure')
    expect(session.snapshotEvents().findLast(event => event.type === 'compaction/end')?.data)
      .toMatchObject({ error: 'plain failure' })
  })

  it('tolerates concurrent log-only appends while the selected surface is stable', async () => {
    const compact = service()
    const session = await conversation(fixtureCtx, 2)
    compact.mutateDuringSummary = () => {
      session.append('request/header', {
        header: { config: { provider: MODEL, model: MODEL } },
        reason: 'change',
      })
    }
    const nodes = session.surface.nodes

    await expect(compact.compactRegion(
      nodes[0]!,
      nodes[2]!,
      agent(session, MODEL),
    )).resolves.toMatchObject({ shadowedSeqs: nodes.slice(0, 3) })
    expect(session.snapshotEvents().some(event => event.type === 'compaction/summary')).toBe(true)
  })

  it('rejects concurrent surface appends before committing the replacement', async () => {
    const compact = service()
    const session = await conversation(fixtureCtx, 2)
    compact.mutateDuringSummary = () => {
      session.append('user/message', createUserMessage({
        content: [{ type: 'text', text: 'concurrent surface mutation' }],
        source: { kind: 'test' },
      }), { surfaceOp: 'append' })
    }
    const nodes = session.surface.nodes

    await expect(compact.compactRegion(
      nodes[0]!,
      nodes[2]!,
      agent(session, MODEL),
    )).rejects.toThrow(/session surface changed/)
    expect(session.snapshotEvents().some(event => event.type === 'compaction/summary')).toBe(false)
  })

  it('rejects a non-shrinking framed summary under the conversation meter', async () => {
    const compact = service()
    compact.summary = Array.from({ length: 100 }, (_, index) => ({
      type: 'text',
      text: `verbose ${index}`,
    }))
    const session = await conversation(fixtureCtx, 2)
    const nodes = session.surface.nodes

    await expect(compact.compactRegion(
      nodes[0]!,
      nodes[2]!,
      agent(session, MODEL),
    )).rejects.toThrow(/summary is not smaller/)
    expect(session.snapshotEvents().some(event => event.type === 'compaction/summary')).toBe(false)
  })

  it('lets a model-independent custom summarizer compact without a conversation model', async () => {
    const compact = service()
    const session = await createDetachedSession(fixtureCtx, { id: brandString<SessionId>('model-less-region') })
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'history '.repeat(100) }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('assistant/message', {
      stream: [],
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'answer '.repeat(100) }],
        source: {
          kind: 'model',
          ...{ provider: 'historical', model: 'historical' },
        },
      }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    const nodes = session.surface.nodes
    await expect(compact.compactRegion(
      nodes[0]!,
      nodes[1]!,
      agent(session),
    )).resolves.toMatchObject({ shadowedSeqs: [nodes[0]!, nodes[1]!] })
  })
})

/** How one summary request is refused: the provider's context-window rejection, or the input budget reported for the sent estimate. */
type SummaryRefusal = 'reject' | ((sentTokens: number) => number)

/** Report a budget of `ratio` times the estimate of the refused request. */
function share(ratio: number): SummaryRefusal {
  return sentTokens => Math.floor(sentTokens * ratio)
}

/** Refuses the summary requests planned by call order for lack of space; an unplanned request is summarized. */
class RefusingCompactionEngine extends TestCompactionEngine {
  refusals: Array<SummaryRefusal | undefined> = []

  override async summarize(input: SummarizationInput, owner: Agent, signal?: AbortSignal): ReturnType<TestCompactionEngine['summarize']> {
    const refusal = this.refusals[this.calls.length]
    if (refusal === undefined) return super.summarize(input, owner, signal)
    this.calls.push({ input, signal })
    if (refusal === 'reject') throw new LlmError('provider: request too large', CONTEXT_WINDOW_EXCEEDED_CODE)
    throw new SummaryTooLargeError('summary input too large', refusal(input.inputTokens))
  }
}

/** Messages of one summary request, and how many of its tool results had their middle cut. */
function sentRequest(input: SummarizationInput): { messages: number; results: number; cut: number } {
  const results = input.messages.filter(message => message.role === 'tool')
  return {
    messages: input.messages.length,
    results: results.length,
    cut: results.filter(message => message.content.some(block => block.type === 'text' && block.text.includes(PRUNE_MARKER))).length,
  }
}

/** The session's own messages in one summary request: all but the request-only omission note. */
function sessionMessages(input: SummarizationInput): Message[] {
  return input.messages.filter((message): message is Message => message.id !== undefined)
}

describe('summary request that does not fit the summary route', () => {
  const LIMITS = { thresholdChars: 200, headChars: 60, tailChars: 40 }
  const OMISSION_NOTE = { role: 'user', content: [{ type: 'text', text: '[... earlier messages omitted ...]' }] }

  /** An engine that refuses requests as planned; `pruner: false` leaves the tool-result pruner out of the composition. */
  function refusing(
    refusals: Array<SummaryRefusal | undefined>,
    config: BasicCompactionConfig = {},
    pruner = true,
  ): { ctx: Context; compact: RefusingCompactionEngine } {
    const ctx = createContext(100_000)
    onTestFinished(() => ctx.fiber.dispose())
    if (pruner) new ToolResultPruner(ctx, {})
    const compact = new RefusingCompactionEngine(ctx, {
      headroomTokens: 0, maxTokens: 8192, auto: false, quoteTokens: 3_200, summaryToolResultLimits: LIMITS, ...config,
    })
    compact.refusals = refusals
    return { ctx, compact }
  }

  function summaryEvent(session: Session) {
    return session.snapshotEvents().findLast(event => event.type === 'compaction/summary')?.data
  }

  it('resends once with the middle of long tool results cut, in the request only', async () => {
    const { ctx, compact } = refusing([share(0.9)])
    const session = await toolConversation(ctx)
    const nodes = [...session.surface.nodes]
    const logged = session.snapshotEvents().length

    const result = await compact.compactRegion(nodes[0]!, nodes.at(-1)!, agent(session, MODEL), SIGNAL)

    const [whole, shortened] = compact.calls.map(call => call.input)
    expect(compact.calls.map(call => sentRequest(call.input))).toEqual([
      { messages: 9, results: 3, cut: 0 },
      { messages: 9, results: 3, cut: 3 },
    ])
    const text = 'result 1 '.repeat(300)
    expect(shortened!.messages[2]).toEqual({
      ...whole!.messages[2],
      content: [{ type: 'text', text: `${text.slice(0, 60)}${PRUNE_MARKER}${text.slice(-40)}` }],
    })
    // The estimate of the resent request falls by exactly what the cut removed.
    const saved = sessionMessages(whole!).reduce((total, message, index) => total
      + ctx.tokenMeter.estimateMessage(message) - ctx.tokenMeter.estimateMessage(sessionMessages(shortened!)[index]!), 0)
    expect(saved).toBeGreaterThan(0)
    expect(shortened!.inputTokens).toBe(whole!.inputTokens - saved)

    expect(result.shadowedSeqs).toEqual(nodes)
    expect(summaryEvent(session)).toMatchObject({ shadowedSeqs: nodes, toolResultLimits: LIMITS })
    expect(summaryEvent(session)).not.toHaveProperty('omittedSeqs')
    // The session keeps its tool results whole: the log gains no prune and no replaced result.
    expect(session.snapshotEvents().slice(logged).map(event => event.type))
      .toEqual(['compaction/start', 'compaction/summary', 'user/message', 'compaction/end'])
  })

  it('then drops the oldest messages from the request, and still replaces and quotes the whole span', async () => {
    const { ctx, compact } = refusing([share(0.5), share(0.5)])
    const session = await toolConversation(ctx)
    const nodes = [...session.surface.nodes]

    const result = await compact.compactRegion(nodes[0]!, nodes.at(-1)!, agent(session, MODEL), SIGNAL)

    expect(compact.calls.map(call => sentRequest(call.input))).toEqual([
      { messages: 9, results: 3, cut: 0 },
      { messages: 9, results: 3, cut: 3 },
      { messages: 3, results: 1, cut: 1 },
    ])
    const sent = summarizedText(compact.calls[2]!.input)
    expect(sent).toContain('request 3')
    expect(sent).not.toContain('request 2')
    expect(result.shadowedSeqs).toEqual(nodes)
    expect(summaryEvent(session)).toMatchObject({
      shadowedSeqs: nodes,
      omittedSeqs: nodes.slice(0, 6),
      toolResultLimits: LIMITS,
    })
    expect(session.surface.nodes).toHaveLength(1)
    // Turn 2 was left out of the summary request and is still quoted from the replaced span.
    expect(checkpointText(session)).toContain(`[User] ${'request 2 '.repeat(300).trim()}`)

    const replay = await createDetachedSession(ctx, { id: brandString<SessionId>('shortened-replay'), seed: session.snapshotEvents() })
    expect(replay.deriveMessages()).toEqual(session.deriveMessages())
  })

  it('takes half of the sent estimate as the budget after a provider rejection', async () => {
    const { ctx, compact } = refusing(['reject', 'reject'])
    const session = await toolConversation(ctx)
    const nodes = [...session.surface.nodes]

    await compact.compactRegion(nodes[0]!, nodes.at(-1)!, agent(session, MODEL), SIGNAL)

    expect(compact.calls.map(call => sentRequest(call.input))).toEqual([
      { messages: 9, results: 3, cut: 0 },
      { messages: 9, results: 3, cut: 3 },
      { messages: 3, results: 1, cut: 1 },
    ])
    const [, shortened, dropped] = compact.calls.map(call => call.input.inputTokens)
    expect(dropped).toBeLessThanOrEqual(Math.floor(shortened! / 2))
    expect(summaryEvent(session)).toMatchObject({ omittedSeqs: nodes.slice(0, 6) })
  })

  it.each([
    ['the tool-result pruner is not installed', {}, false],
    ['no tool result exceeds the threshold', { summaryToolResultLimits: { thresholdChars: 100_000 } }, true],
  ] as Array<[string, BasicCompactionConfig, boolean]>)('does not resend an unchanged request when %s', async (_case, config, pruner) => {
    const { ctx, compact } = refusing(['reject'], config, pruner)
    const session = await toolConversation(ctx)
    const nodes = [...session.surface.nodes]

    await compact.compactRegion(nodes[0]!, nodes.at(-1)!, agent(session, MODEL), SIGNAL)

    expect(compact.calls.map(call => sentRequest(call.input))).toEqual([
      { messages: 9, results: 3, cut: 0 },
      { messages: 3, results: 1, cut: 0 },
    ])
    expect(summaryEvent(session)).toMatchObject({ omittedSeqs: nodes.slice(0, 6) })
    expect(summaryEvent(session)).not.toHaveProperty('toolResultLimits')
  })

  it('cuts inside the last turn, never between a tool call and its result, when no whole turn fits', async () => {
    const { ctx, compact } = refusing([share(0.3), share(0.3)])
    const session = await toolConversation(ctx)
    const nodes = [...session.surface.nodes]

    await compact.compactRegion(nodes[0]!, nodes.at(-1)!, agent(session, MODEL), SIGNAL)

    const kept = sessionMessages(compact.calls[2]!.input)
    expect(kept.map(message => message.role)).toEqual(['assistant', 'tool'])
    expect(summaryEvent(session)).toMatchObject({ omittedSeqs: nodes.slice(0, 7) })
    expect(checkpointText(session)).toContain(`[User] ${'request 3 '.repeat(300).trim()}`)
  })

  it.each([
    ['at the start of the request', undefined, ['user', 'assistant', 'tool']],
    ['after the system prompt', 'system prompt', ['system', 'user', 'assistant', 'tool']],
  ] as Array<[string, string | undefined, string[]]>)('notes the omission in a user message %s when the kept messages start with an assistant message', async (_case, system, roles) => {
    const { ctx, compact } = refusing([share(0.3), share(0.3)])
    const session = await toolConversation(ctx, system)
    const nodes = session.surface.nodes.slice(system === undefined ? 0 : 1)
    const logged = session.snapshotEvents().length

    await compact.compactRegion(nodes[0]!, nodes.at(-1)!, agent(session, MODEL), SIGNAL)

    const sent = compact.calls[2]!.input
    expect(sent.messages.map(message => message.role)).toEqual(roles)
    expect(sent.messages.at(-3)).toEqual(OMISSION_NOTE)
    expect(sent.inputTokens).toBe(sessionMessages(sent)
      .reduce((total, message) => total + ctx.tokenMeter.estimateMessage(message), OMISSION_NOTE_TOKENS))
    // The note exists in the request only: the log gains no message for it and the checkpoint does not quote it.
    expect(session.snapshotEvents().slice(logged).map(event => event.type))
      .toEqual(['compaction/start', 'compaction/summary', 'user/message', 'compaction/end'])
    expect(checkpointText(session)).not.toContain('earlier messages omitted')
  })

  it.each([
    ['holds the kept messages without the note: nothing is resent', 0, [9]],
    ['also holds the note: the request is resent', OMISSION_NOTE_TOKENS, [9, 3]],
  ] as Array<[string, number, number[]]>)('counts the note toward the input budget, which %s', async (_case, noteTokens, requests) => {
    const { ctx, compact } = refusing([], {}, false)
    const session = await toolConversation(ctx)
    const nodes = [...session.surface.nodes]
    // The last assistant message and its tool result, which a cut inside the last turn keeps.
    const budgetTokens = session.deriveMessages().slice(-2)
      .reduce((total, message) => total + ctx.tokenMeter.estimateMessage(message), noteTokens)
    compact.refusals = Array.from({ length: 3 }, () => () => budgetTokens)

    await expect(compact.compactRegion(nodes[0]!, nodes.at(-1)!, agent(session, MODEL), SIGNAL))
      .rejects.toBeInstanceOf(SummaryTooLargeError)

    expect(compact.calls.map(call => call.input.messages.length)).toEqual(requests)
  })

  it('keeps an earlier checkpoint in the request and drops the messages after it', async () => {
    const { ctx, compact } = refusing([undefined, share(0.7)])
    const session = await conversation(ctx, 6)
    const first = [...session.surface.nodes]
    await compact.compactRegion(first[0]!, first[3]!, agent(session, MODEL), SIGNAL)
    const nodes = [...session.surface.nodes]

    await compact.compactRegion(nodes[0]!, nodes.at(-1)!, agent(session, MODEL), SIGNAL)

    expect(nodes).toHaveLength(9)
    expect(summaryEvent(session)).toMatchObject({ shadowedSeqs: nodes, omittedSeqs: nodes.slice(1, 5) })
    // The kept checkpoint is a user message, so no omission note precedes it.
    const kept = compact.calls[2]!.input.messages
    expect(kept.map(message => message.source?.kind)).toEqual(['compact-checkpoint', 'user', 'model', 'user', 'model'])
    expect(summarizedText(compact.calls[2]!.input)).not.toContain('user 4')
  })

  it.each([
    // The default allows three drops; each leaves at most 70% of the refused estimate.
    [undefined, [16, 12, 8, 4]],
    [1, [16, 12]],
    [0, [16]],
  ] as Array<[number | undefined, number[]]>)('drops at most maxSummaryOmissions %j times, then fails and leaves the session as it was', async (maxSummaryOmissions, requests) => {
    const { ctx, compact } = refusing(
      Array.from({ length: 8 }, () => share(0.7)),
      maxSummaryOmissions === undefined ? {} : { maxSummaryOmissions },
    )
    const session = await conversation(ctx, 8)
    const nodes = [...session.surface.nodes]

    await expect(compact.compactRegion(nodes[0]!, nodes.at(-1)!, agent(session, MODEL), SIGNAL))
      .rejects.toThrow('summary input too large')

    expect(compact.calls.map(call => call.input.messages.length)).toEqual(requests)
    expect(session.surface.nodes).toEqual(nodes)
    const events = session.snapshotEvents()
    expect(events.some(event => event.type === 'compaction/summary')).toBe(false)
    expect(events.filter(event => event.type === 'compaction/start')).toHaveLength(1)
    expect(events.findLast(event => event.type === 'compaction/end')?.data).toMatchObject({ error: 'summary input too large' })
  })

  it.each([
    ['the newest message alone exceeds the budget', 1, [16]],
    ['a repeated budget selects the same messages', 400, [16, 4]],
  ] as Array<[string, number, number[]]>)('stops when dropping cannot shrink the request: %s', async (_case, budgetTokens, requests) => {
    const budget: SummaryRefusal = () => budgetTokens
    const { ctx, compact } = refusing([budget, budget, budget])
    const session = await conversation(ctx, 8)
    const nodes = [...session.surface.nodes]

    await expect(compact.compactRegion(nodes[0]!, nodes.at(-1)!, agent(session, MODEL), SIGNAL))
      .rejects.toBeInstanceOf(SummaryTooLargeError)

    expect(compact.calls.map(call => call.input.messages.length)).toEqual(requests)
    expect(session.surface.nodes).toEqual(nodes)
  })
})

class ScriptedAdapter extends LlmAdapter {
  lastOptions: GenerateOptions | undefined
  usage: TokenUsage | undefined

  constructor(
    private readonly blocks: readonly ContentBlock[],
    private readonly finish: (StreamChunk & { type: 'finish' })['reason'] = { kind: 'stop' },
  ) {
    super()
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.lastOptions = options
    for (const [index, block] of this.blocks.entries()) {
      yield { type: 'block-start', index, blockType: block.type }
      if (block.type === 'text') {
        yield { type: 'text-delta', index, text: block.text }
      } else if (block.type === 'reasoning') {
        yield { type: 'reasoning-delta', index, text: block.text }
      } else {
        yield { type: 'block-end', index, block }
      }
    }
    if (this.usage !== undefined) yield { type: 'usage', usage: this.usage }
    yield { type: 'finish', reason: this.finish }
  }
}

/** A scripted adapter whose models report a context window. */
class WindowedScriptedAdapter extends ScriptedAdapter {
  contextWindow = 20_000

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: this.contextWindow } })
  }
}

class ExposedCompactionEngine extends BasicCompactionEngine {
  runSummarize(
    input: SummarizationInput,
    owner: Agent,
    signal?: AbortSignal,
  ): Promise<{
    summary: ContentBlock[]
    rawOutput?: ContentBlock[]
    provider: string
    model: string
    maxTokens?: number
    usage?: TokenUsage
  }> {
    return this.summarize(input, owner, signal)
  }
}

async function summarizerHarness(
  blocks: readonly ContentBlock[],
  finish?: (StreamChunk & { type: 'finish' })['reason'],
  model = MODEL,
  config: BasicCompactionConfig = { auto: false },
): Promise<{ ctx: Context; adapter: ScriptedAdapter; compact: ExposedCompactionEngine }> {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  void new TokenMeter(ctx)
  const adapter = new ScriptedAdapter(blocks, finish)
  ctx.llm.registerAdapter([model], adapter)
  const compact = new ExposedCompactionEngine(ctx, config)
  return { ctx, adapter, compact }
}

/** The Memory provider of a {@link summarizerHarness} context, for replays that seed unit cells from stored rows. */
function memoryProvider(ctx: Context): MemorySessionDataService {
  const provider = ctx.get('sessionData')
  if (!(provider instanceof MemorySessionDataService)) throw new Error('summarizerHarness() mounts the Memory provider')
  return provider
}

describe('default one-shot summarizer', () => {

  it.each([undefined, '', 'SYSTEM HEAD\n精确前缀\n'])('preserves the routed prefix through region summarization with system %j', async (system) => {
    const { adapter, compact, ctx } = await summarizerHarness([{ type: 'text', text: 'summary' }])
    const session = await conversation(ctx, 3, undefined, system)
    const tools = [{ name: 'do_thing', description: 'd', parameters: { type: 'object' } }]
    session.append('request/header', {
      header: { config: { provider: MODEL, model: MODEL }, tools },
      reason: 'resume',
    })
    const nodes = [...session.surface.nodes]
    const start = system === undefined ? 0 : 1
    const prefix = session.deriveMessages().slice(0, system ? 3 : 2)
    const result = await compact.compactRegion(nodes[start]!, nodes[start + 1]!, agent(session, MODEL), SIGNAL)

    expect(adapter.lastOptions).not.toHaveProperty('system')
    expect(adapter.lastOptions?.tools).toEqual(tools)
    expect(adapter.lastOptions?.messages.slice(0, -1)).toEqual(prefix)
    const instruction = adapter.lastOptions?.messages.at(-1)
    expect(instruction).toMatchObject({ role: 'user' })
    expect(instruction).not.toHaveProperty('id')
    expect(instruction).not.toHaveProperty('source')
    expect(Object.isFrozen(instruction)).toBe(true)
    expect(Object.isFrozen(instruction?.content[0])).toBe(true)
    expect(result.shadowedSeqs).toEqual(nodes.slice(start, start + 2))
    if (system !== undefined) expect(session.surface.nodes[0]).toBe(nodes[0])
  })

  it('requires complete raw output when a subclass marks one local LLM stream call', () => {
    expectTypeOf<{
      summary: ContentBlock[]
      llmStreamCall: true
      provider: string
      model: string
    }>().not.toExtend<SummaryResult>()
  })

  it('uses configured model/default cap, forwards cancellation, and keeps only safe text', async () => {
    const { adapter, compact, ctx } = await summarizerHarness([
      { type: 'reasoning', text: 'private' },
      { type: 'text', text: 'public summary' },
      { type: 'tool-call', id: brandString<ToolCallId>('unexpected'), name: 'x', arguments: '{}' },
    ], undefined, MODEL, {
      auto: false,
      summarizationProvider: MODEL,
      summarizationModel: MODEL,
      maxTokens: 321,
    })
    const session = await conversation(ctx, 1)
    adapter.usage = { inputTokens: 12, outputTokens: 3 }
    const output = await compact.runSummarize(promptInput('transcript'), agent(session, 'fallback'), SIGNAL)

    expect(output).toEqual({
      summary: [{ type: 'text', text: 'public summary' }],
      rawOutput: [
        { type: 'reasoning', text: 'private' },
        { type: 'text', text: 'public summary' },
        { type: 'tool-call', id: brandString<ToolCallId>('unexpected'), name: 'x', arguments: '{}' },
      ],
      llmStreamCall: true,
      provider: MODEL,
      model: MODEL,
      maxTokens: 321,
      usage: adapter.usage,
    })
    expect(adapter.lastOptions).toMatchObject({
      provider: MODEL,
      model: MODEL,
      maxTokens: 321,
      signal: SIGNAL,
      sessionId: session.id,
      toolHistory: session.toolHistory(),
      purpose: 'compaction',
    })
    const instruction = adapter.lastOptions?.messages.at(-1)?.content[0]
    expect(instruction?.type === 'text' ? instruction.text : '').toContain('CONTEXT CHECKPOINT COMPACTION')
  })

  it('replays the conversation prefix and appends the instruction as the final message', async () => {
    const { adapter, compact, ctx } = await summarizerHarness([{ type: 'text', text: 'summary' }])
    const tools = [{ name: 'do_thing', description: 'd', parameters: { type: 'object' } }]
    const prefix: Message = createUserMessage({
      content: [
        { type: 'text', text: 'earlier turn' },
        {
          type: 'image',
          attachment: {
            attachmentId: brandString<AttachmentId>(`sha256:${'a'.repeat(64)}`),
            mediaType: 'image/png',
            bytes: 1,
            width: 1,
            height: 1,
          },
        },
      ],
      source: { kind: 'test' },
    })
    const system = createSystemMessage('REPLAYED SYSTEM')
    await compact.runSummarize({
      tools,
      messages: [system, prefix],
      inputTokens: 0,
    }, agent(await conversation(ctx, 1), MODEL))

    expect(adapter.lastOptions).not.toHaveProperty('system')
    expect(adapter.lastOptions?.tools).toEqual(tools)
    const messages = adapter.lastOptions?.messages ?? []
    expect(messages.slice(0, -1)).toEqual([system, prefix])
    const last = messages.at(-1)?.content[0]
    const lastText = last?.type === 'text' ? last.text : ''
    expect(lastText).toMatchInlineSnapshot(`
      "You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.

      Include:
      - Current progress and key decisions made
      - Important context, constraints, or user preferences
      - What remains to be done (clear next steps)
      - Any critical data, examples, or references needed to continue

      Be concise, structured, and focused on helping the next LLM seamlessly continue the work.

      - Output only the checkpoint text: do not call any tool.
      - If the conversation contains an earlier <compacted-summary> block, preserve facts that are still true and merge newer information into this summary instead of copying it forward.
      "
    `)
  })

  it('applies the routed model policy without changing the replayed prefix', async () => {
    const { ctx, compact } = await summarizerHarness(
      [{ type: 'text', text: 'unused default summary' }],
      undefined,
      MODEL,
      {
        auto: false,
        maxTokens: 111,
        modelPolicies: [{
          provider: MODEL,
          model: MODEL,
          summarizationProvider: 'policy-summary',
          summarizationModel: 'policy-summary',
          maxTokens: 222,
        }],
      },
    )
    const policyAdapter = new ScriptedAdapter([{ type: 'text', text: 'policy summary' }])
    ctx.llm.registerAdapter(['policy-summary'], policyAdapter)
    const prefix: Message = createUserMessage({
      content: [{ type: 'text', text: 'warm prefix' }],
      source: { kind: 'test' },
    })

    const system = createSystemMessage('WARM SYSTEM')
    const output = await compact.runSummarize({
      messages: [system, prefix],
      inputTokens: 0,
    }, agent(await conversation(ctx, 1), 'fallback'))

    expect(output).toMatchObject({
      provider: 'policy-summary',
      model: 'policy-summary',
      maxTokens: 222,
    })
    expect(policyAdapter.lastOptions).toMatchObject({
      provider: 'policy-summary',
      model: 'policy-summary',
      maxTokens: 222,
    })
    expect(policyAdapter.lastOptions).not.toHaveProperty('system')
    expect(policyAdapter.lastOptions?.messages.slice(0, -1)).toEqual([system, prefix])
  })

  it('resolves the latest routed provider/model before the AgentOptions pair', async () => {
    const { adapter, compact, ctx } = await summarizerHarness([{ type: 'text', text: 'summary' }], undefined, 'routed')
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('unanswered-route') })
    session.append('request/header', {
      header: { config: { provider: 'routed', model: 'routed' } },
      reason: 'initial',
    })
    const output = await compact.runSummarize(promptInput('history'), agent(session, 'fallback'))
    expect(output.provider).toBe('routed')
    expect(output.model).toBe('routed')
    expect(adapter.lastOptions?.provider).toBe('routed')
    expect(adapter.lastOptions?.model).toBe('routed')
  })

  it('summarizes on the route that last answered, with its policy, after a later request got no response', async () => {
    const { ctx, adapter, compact } = await summarizerHarness([{ type: 'text', text: 'summary' }], undefined, MODEL, {
      auto: false,
      maxTokens: 111,
      modelPolicies: [
        { provider: MODEL, model: MODEL, maxTokens: 222 },
        { provider: 'unanswered', model: 'unanswered', maxTokens: 333 },
      ],
    })
    const unanswered = new ScriptedAdapter([{ type: 'text', text: 'wrong route' }])
    ctx.llm.registerAdapter(['unanswered'], unanswered)
    const session = await conversation(ctx, 1)
    session.append('request/header', {
      header: { config: { provider: 'unanswered', model: 'unanswered' } },
      reason: 'change',
    })

    const output = await compact.runSummarize(promptInput('history'), agent(session, 'fallback'))

    expect(session.requestHeader()?.config.model).toBe('unanswered')
    expect(output).toMatchObject({ provider: MODEL, model: MODEL, maxTokens: 222 })
    expect(adapter.lastOptions).toMatchObject({ provider: MODEL, model: MODEL, maxTokens: 222 })
    expect(unanswered.lastOptions).toBeUndefined()
  })

  it.each([false, true])('restores the answered route from a JSON checkpoint and folds only the suffix (answer in suffix: %s)', async (answerInSuffix) => {
    const { ctx, compact } = await summarizerHarness([{ type: 'text', text: 'summary' }])
    ctx.llm.registerAdapter(['later'], new ScriptedAdapter([{ type: 'text', text: 'later summary' }]))
    const session = await conversation(ctx, 1)
    const checkpoint = JSON.parse(JSON.stringify(checkpointRowsOf(ctx, session))) as CheckpointRows
    expect(checkpoint['compactionAnsweredRoute']).toMatchObject({ ver: 1, val: { provider: MODEL, model: MODEL } })
    const cut = session.seq
    session.append('step/start', { turn: 2, step: 1 })
    session.append('request/header', { header: { config: { provider: 'later', model: 'later' } }, reason: 'change' })
    if (answerInSuffix) {
      session.append('assistant/message', {
        stream: [],
        turn: 2,
        step: 1,
        message: createMessage({
          role: 'assistant',
          content: [{ type: 'text', text: 'later answer' }],
          source: { kind: 'model', provider: 'later', model: 'later' },
        }),
      }, { surfaceOp: 'append' })
    }
    const events = session.snapshotEvents()
    const apply = vi.spyOn(answeredRouteProjectionDefinition, 'apply')
    onTestFinished(() => { apply.mockRestore() })
    // The rows seed the replayed data's cells as a read open seeds them from
    // the cache; the engine's first read then folds only the events after the cut.
    const restored = Session.fromData(memoryProvider(ctx).replayDecodedLog({
      header: session.header, events, inheritedEventCount: SessionLogOffset(0), eventState: 'shared-frozen',
    }, { checkpoint }), { mode: 'restore' })

    const expected = answerInSuffix ? 'later' : MODEL
    await expect(compact.runSummarize(promptInput('history'), agent(restored))).resolves
      .toMatchObject({ provider: expected, model: expected })
    expect(apply.mock.calls.map(([, event]) => event.seq)).toEqual(restored.snapshotEvents().slice(cut).map(event => event.seq))
    await expect(compact.runSummarize(promptInput('history'), agent(session))).resolves
      .toMatchObject({ provider: expected, model: expected })
  })

  it('keeps the answered-route state reference for unrelated events and an unchanged route', async () => {
    const { init, apply } = answeredRouteProjectionDefinition
    const events = (await conversation(fixtureCtx, 2)).snapshotEvents()
    const answers = events.filter(event => event.type === 'assistant/message')
    const first = apply(init(), answers[0]!)
    expect(first).toEqual({ provider: MODEL, model: MODEL })
    for (const event of events) expect(apply(first, event)).toBe(first)
    expect(apply(null, events.find(event => event.type === 'request/header')!)).toBeNull()
    expect(answers).toHaveLength(2)
  })

  it('registers the answered-route projection with the plugin and releases it on unload', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(TokenMeter)
    const fiber = await ctx.plugin(BasicCompactionEngine, { auto: false })
    expect(checkpointRowsOf(ctx, await conversation(ctx, 1))).toHaveProperty('compactionAnsweredRoute')

    await fiber.dispose()
    expect(checkpointRowsOf(ctx, await conversation(ctx, 2))).not.toHaveProperty('compactionAnsweredRoute')
  })

  it('fails plugin activation when the answered-route projection cannot register', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(TokenMeter)
    await ctx.sessionProjections.register({ ...answeredRouteProjectionDefinition, stateVersion: 2 })

    await expect(ctx.plugin(BasicCompactionEngine, { auto: false })).rejects.toThrow('compactionAnsweredRoute')
    expect(ctx.get('compaction')).toBeUndefined()
  })

  it('records the model actually dispatched after one-shot stream routing', async () => {
    const { ctx, compact } = await summarizerHarness([{ type: 'text', text: 'unused' }])
    const routedAdapter = new ScriptedAdapter([{ type: 'text', text: 'routed summary' }])
    ctx.llm.registerAdapter(['routed-summary-provider'], routedAdapter)
    ctx.on('llm/stream', (options, next) => {
      options.provider = 'routed-summary-provider'
      options.model = 'routed-summary-model'
      return next()
    })

    const session = await conversation(ctx, 3, 'large history '.repeat(500))
    const nodes = session.surface.nodes
    await compact.compactRegion(nodes[0]!, nodes[3]!, agent(session, MODEL), SIGNAL)
    expect(session.snapshotEvents().findLast(event => event.type === 'compaction/summary')?.data).toMatchObject({
      summary: [{ type: 'text', text: 'routed summary' }],
      llmStreamCall: true,
      provider: 'routed-summary-provider',
      model: 'routed-summary-model',
    })
    expect(routedAdapter.lastOptions?.provider).toBe('routed-summary-provider')
    expect(routedAdapter.lastOptions?.model).toBe('routed-summary-model')
  })

  it('fails clearly when no complete summarization target can be resolved', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    void new TokenMeter(ctx)
    const compact = new ExposedCompactionEngine(ctx, { auto: false })
    await expect(compact.runSummarize(promptInput('history'), agent(await createDetachedSession(ctx, { id: brandString<SessionId>('model-less') }))))
      .rejects.toThrow(/no provider\/model available for summarization/)
  })

  it('uses a complete AgentOptions target when no durable route exists', async () => {
    const { adapter, compact, ctx } = await summarizerHarness([{ type: 'text', text: 'summary' }])
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('headerless-summary') })

    await expect(compact.runSummarize(promptInput('history'), agent(session, MODEL))).resolves.toMatchObject({
      provider: MODEL,
      model: MODEL,
    })
    expect(adapter.lastOptions).toMatchObject({ provider: MODEL, model: MODEL })
  })

  it.each([
    { provider: '', model: MODEL },
    { provider: MODEL },
    { provider: MODEL, model: '' },
  ])('rejects incomplete AgentOptions target %#', async (options) => {
    const { compact, ctx } = await summarizerHarness([{ type: 'text', text: 'unused' }])
    const owner = {
      session: await createUnpublishedSession(ctx, { id: brandString<SessionId>(`incomplete-${String(options.model)}`) }) as SessionInterface,
      options,
    } as Agent
    await expect(compact.runSummarize(promptInput('history'), owner))
      .rejects.toThrow(/no provider\/model available for summarization/)
  })

  it.each([
    [{ kind: 'error', failure: { message: 'provider failed', code: 'PROVIDER' } }, 'PROVIDER', /provider failed/],
    [{ kind: 'error', failure: { message: 'opaque', code: 'UNKNOWN' } }, 'UNKNOWN', /opaque/],
    [{ kind: 'aborted', failure: { message: 'summarization aborted', code: 'ABORTED' } }, 'ABORTED', /aborted/],
    [{ kind: 'max-tokens' }, 'MAX_TOKENS', /token cap/],
  ] as Array<[(StreamChunk & { type: 'finish' })['reason'], string | undefined, RegExp]>) (
    'rejects terminal finish %#',
    async (finish, code, pattern) => {
      const { compact, ctx } = await summarizerHarness([], finish)
      let thrown: unknown
      try {
        await compact.runSummarize(promptInput('history'), agent(await conversation(ctx, 1), MODEL))
      } catch (error: unknown) {
        thrown = error
      }
      expect(thrown).toBeInstanceOf(Error)
      expect((thrown as Error).message).toMatch(pattern)
      expect((thrown as Error & { code?: string }).code).toBe(code)
    },
  )

  it('rejects empty or reasoning-only successful output', async () => {
    const { compact, ctx } = await summarizerHarness([{ type: 'reasoning', text: 'private' }])
    await expect(compact.runSummarize(promptInput('history'), agent(await conversation(ctx, 1), MODEL)))
      .rejects.toThrow(/no text summary content/)
  })

  it('rejects image summary output instead of silently dropping it', async () => {
    const { compact, ctx } = await summarizerHarness([
      {
        type: 'image',
        attachment: {
          attachmentId: brandString<AttachmentId>(`sha256:${'b'.repeat(64)}`),
          mediaType: 'image/png',
          bytes: 1,
          width: 1,
          height: 1,
        },
      },
      { type: 'text', text: 'partial summary' },
    ])
    await expect(compact.runSummarize(promptInput('history'), agent(await conversation(ctx, 1), MODEL)))
      .rejects.toMatchObject({ code: 'UNSUPPORTED_CONTENT' })
  })

  it('rejects image summary output', async () => {
    const { compact, ctx } = await summarizerHarness([{
      type: 'image',
      attachment: {
        attachmentId: brandString<AttachmentId>(`sha256:${'c'.repeat(64)}`),
        mediaType: 'image/png',
        bytes: 1,
        width: 1,
        height: 1,
      },
    }])
    await expect(compact.runSummarize(promptInput('history'), agent(await conversation(ctx, 1), MODEL)))
      .rejects.toMatchObject({ code: 'UNSUPPORTED_CONTENT' })
  })

  it('fits the summary output cap to the room the input leaves in a known context window', async () => {
    const { ctx, compact } = await summarizerHarness([{ type: 'text', text: 'unused' }], undefined, 'unused-route', {
      auto: false, headroomTokens: 0, maxTokens: 8_192, minSummaryTokens: 3_000,
    })
    const adapter = new WindowedScriptedAdapter([{ type: 'text', text: 'summary' }])
    ctx.llm.registerAdapter([MODEL], adapter)
    const owner = agent(await conversation(ctx, 1), MODEL)

    // An input that leaves less than a third more than the minimum is refused before anything is sent.
    const refused = await compact.runSummarize(promptInput('history', 19_000), owner).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(SummaryTooLargeError)
    expect(refused).toMatchObject({
      name: 'SummaryTooLargeError',
      code: 'COMPACTION_SUMMARY_TOO_LARGE',
      message: 'summarization input of about 19000 tokens leaves fewer than 3000 output tokens '
        + 'in the 20000-token context window of test-model/test-model',
    })
    expect(adapter.lastOptions).toBeUndefined()

    // The reported budget is the largest input still sent: there a quarter of the 4,000-token room stays free.
    const budget = (refused as SummaryTooLargeError).inputBudgetTokens
    await expect(compact.runSummarize(promptInput('history', budget + 1), owner)).rejects.toBeInstanceOf(SummaryTooLargeError)
    await expect(compact.runSummarize(promptInput('history', budget), owner)).resolves.toMatchObject({ maxTokens: 3_000 })
    expect(adapter.lastOptions).toMatchObject({ maxTokens: 3_000 })
    await expect(compact.runSummarize(promptInput('history', budget - 400), owner)).resolves.toMatchObject({ maxTokens: 3_300 })

    // A window with room to spare leaves the configured cap as it is.
    adapter.contextWindow = 1_048_576
    await expect(compact.runSummarize(promptInput('history', budget), owner)).resolves.toMatchObject({ maxTokens: 8_192 })
    expect(adapter.lastOptions).toMatchObject({ maxTokens: 8_192 })
  })

  /** A conversation answered on `MODEL`, whose summary request fails, while the agent has `selected` chosen for its next request. */
  async function failingRoute(
    failure: LlmFailure,
    selected: { provider: string; model: string } | undefined = { provider: 'selected', model: 'selected-model' },
    config: BasicCompactionConfig = {},
  ) {
    const harness = await summarizerHarness([], { kind: 'error', failure }, MODEL, {
      auto: false,
      modelPolicies: [{ provider: 'selected', model: 'selected-model', headroomTokens: 0, maxTokens: 77 }],
      ...config,
    })
    const fallback = new ScriptedAdapter([{ type: 'text', text: 'summary from the selected model' }])
    harness.ctx.llm.registerAdapter(['selected'], fallback)
    const warnings: string[] = []
    harness.ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof harness.ctx.logger.warn
    return { ...harness, fallback, warnings, owner: agent(await conversation(harness.ctx, 1), MODEL, selected) }
  }

  it('retries once on the currently selected model when the answered route fails', async () => {
    const { compact, adapter, fallback, warnings, owner } = await failingRoute({ message: 'provider failed', code: 'PROVIDER' })

    await expect(compact.runSummarize(promptInput('history'), owner, SIGNAL)).resolves.toMatchObject({
      summary: [{ type: 'text', text: 'summary from the selected model' }],
      provider: 'selected',
      model: 'selected-model',
      maxTokens: 77,
    })
    expect(adapter.lastOptions).toMatchObject({ provider: MODEL, model: MODEL })
    // The retry runs under the selected route's own policy.
    expect(fallback.lastOptions).toMatchObject({ provider: 'selected', model: 'selected-model', maxTokens: 77 })
    expect(warnings).toEqual([
      'compaction summary on test-model/test-model failed: provider failed; '
      + 'retrying on the selected model selected/selected-model',
    ])
  })

  it.each([
    ['the request did not fit the context window', { message: 'too long', code: CONTEXT_WINDOW_EXCEEDED_CODE }, undefined, {}],
    ['the request needs an image offload', { message: 'image offload required', code: 'IMAGE_OFFLOAD_REQUIRED' }, undefined, {}],
    ['the selected model is the failed route', { message: 'provider failed', code: 'PROVIDER' }, { provider: MODEL, model: MODEL }, {}],
    [
      'a summary model is configured',
      { message: 'provider failed', code: 'PROVIDER' },
      undefined,
      { summarizationProvider: MODEL, summarizationModel: MODEL },
    ],
  ] as Array<[string, LlmFailure, { provider: string; model: string } | undefined, BasicCompactionConfig]>)(
    'does not retry on the selected model when %s',
    async (_case, failure, selected, config) => {
      const { compact, fallback, warnings, owner } = await failingRoute(failure, selected, config)

      await expect(compact.runSummarize(promptInput('history'), owner)).rejects.toMatchObject({ code: failure.code })
      expect(fallback.lastOptions).toBeUndefined()
      expect(warnings).toEqual([])
    },
  )

  it('does not retry on the selected model after cancellation', async () => {
    const { compact, fallback, owner } = await failingRoute({ message: 'provider failed', code: 'PROVIDER' })

    await expect(compact.runSummarize(promptInput('history'), owner, AbortSignal.abort())).rejects.toBeDefined()
    expect(fallback.lastOptions).toBeUndefined()
  })
})

describe('summary request reasoning effort', () => {
  const HIGH = brandString<ReasoningEffortId>('high')
  const MAX = brandString<ReasoningEffortId>('max')

  class ReasoningScriptedAdapter extends ScriptedAdapter {
    override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
      return Promise.resolve({
        provider,
        id: model,
        name: model,
        reasoning: { efforts: [{ id: HIGH, name: 'High' }, { id: MAX, name: 'Max' }], defaultEffort: HIGH },
      })
    }
  }

  async function harness(config: BasicCompactionConfig = { auto: false }) {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    void new TokenMeter(ctx)
    onTestFinished(() => ctx.fiber.dispose())
    const adapter = new ReasoningScriptedAdapter([{ type: 'text', text: 'summary' }])
    ctx.llm.registerAdapter([MODEL], adapter)
    const compact = new ExposedCompactionEngine(ctx, config)
    return { ctx, adapter, compact }
  }

  it('inherits the latest routed reasoning effort when the summary targets the same route', async () => {
    const { adapter, compact, ctx } = await harness()
    const session = await conversation(ctx, 2)
    session.append('request/header', {
      header: { config: { provider: MODEL, model: MODEL, reasoningEffort: MAX } },
      reason: 'change',
    })

    await compact.runSummarize(promptInput('transcript'), agent(session, MODEL))

    expect(adapter.lastOptions).toMatchObject({
      provider: MODEL,
      model: MODEL,
      reasoningEffort: MAX,
      purpose: 'compaction',
    })
  })

  it('leaves the effort to the target route default when the summary targets a different route', async () => {
    const { ctx, adapter, compact } = await harness({
      auto: false,
      summarizationProvider: 'other',
      summarizationModel: 'other',
    })
    const other = new ScriptedAdapter([{ type: 'text', text: 'other summary' }])
    ctx.llm.registerAdapter(['other'], other)
    const session = await conversation(ctx, 2)
    session.append('request/header', {
      header: { config: { provider: MODEL, model: MODEL, reasoningEffort: MAX } },
      reason: 'change',
    })

    const output = await compact.runSummarize(promptInput('transcript'), agent(session, MODEL))

    expect(output).toMatchObject({ provider: 'other', model: 'other' })
    expect(other.lastOptions).not.toHaveProperty('reasoningEffort')
    expect(adapter.lastOptions).toBeUndefined()
  })

  it('keeps the adapter default when the latest routed header carries no effort', async () => {
    const { adapter, compact, ctx } = await harness()
    const session = await conversation(ctx, 2)

    await compact.runSummarize(promptInput('transcript'), agent(session, MODEL))

    expect(adapter.lastOptions?.reasoningEffort).toBe(HIGH)
  })
})

describe('model-switch pressure', () => {

  /** Propose a step on `config`'s route; resolves to that config once pre-step admits the step. */
  async function request(ctx: Context, session: Session, config: LlmCallConfig, signal = SIGNAL) {
    const { provider, model, reasoningEffort } = config
    await agentEvents(ctx, agent(session, MODEL)).waterfall(
      'agent/pre-step',
      {
        turn: 5, step: 1, signal, messages: [],
        modelSelection: { provider, model, ...reasoningEffort === undefined ? {} : { reasoningEffort } },
      },
      () => Promise.resolve({ kind: 'enter' as const, messages: [] }),
    )
    return config
  }

  function harness(
    config: BasicCompactionConfig = {},
    finish?: Extract<StreamChunk, { type: 'finish' }>['reason'],
  ) {
    const ctx = new Context()
    void new LlmRuntime(ctx)
    new PersistedSessionDataService(ctx)
    new SessionProjectionRegistry(ctx)
    void new TokenMeter(ctx)
    onTestFinished(() => ctx.fiber.dispose())
    const adapter = new ScriptedAdapter([{ type: 'text', text: 'checkpoint' }], finish)
    ctx.llm.registerAdapter(['small'], new ContextAdapter(1_000))
    ctx.llm.registerAdapter([MODEL], adapter)
    const compact = new BasicCompactionEngine(ctx, {
      headroomTokens: 0, maxTokens: 32, thresholdRatio: 0.5, quoteTokens: 100, ...config,
    })
    return { ctx, adapter, compact }
  }

  it('checks the newly selected window and summarizes with the previous model before the step opens', async () => {
    const { ctx, adapter } = harness()
    const session = await conversation(fixtureCtx, 4, 'fixture '.repeat(80))
    const previous = session.requestHeader()
    const selected = { provider: 'small', model: 'small' }
    const before = ctx.tokenMeter.measure(session).totalTokens
    expect(before).toBeGreaterThan(1_000)

    await expect(request(ctx, session, selected)).resolves.toEqual(selected)

    expect(adapter.lastOptions).toMatchObject({ provider: MODEL, model: MODEL, purpose: 'compaction' })
    expect(ctx.tokenMeter.measure(session, { config: selected }).totalTokens).toBeLessThan(500)
    expect(session.requestHeader()).toEqual(previous)
    expect(session.snapshotEvents().filter(event => event.type === 'compaction/summary'))
      .toHaveLength(1)
  })

  it('carries a caller-set output reservation into the destination window for its tail ratio', async () => {
    const { ctx, adapter } = harness({
      modelPolicies: [{ provider: 'small', model: 'small', retainTail: true }],
    })
    const session = await conversation(fixtureCtx, 2)
    session.append('request/header', { header: { config: { provider: MODEL, model: MODEL, maxTokens: 1_000 } }, reason: 'change' })
    expect(ctx.tokenMeter.measure(session).totalTokens).toBeLessThan(500)
    // The reservation fills the 1,000-token destination window, which leaves the ratio nothing to scale.
    const switching = request(ctx, session, { provider: 'small', model: 'small', reasoningEffort: brandString<ReasoningEffortId>('low') })
    await expect(switching).rejects.toMatchObject({ code: 'MODEL_SWITCH_COMPACTION_FAILED' })
    await expect(switching).rejects.toThrow('reserves 1000 completion tokens')
    expect(adapter.lastOptions).toBeUndefined()
  })

  it('keeps the tail of the destination policy when a model switch compacts under tail retention', async () => {
    const { ctx } = harness({
      modelPolicies: [{ provider: 'small', model: 'small', retainTail: true, retainTokens: 100 }],
    })
    const session = await conversation(fixtureCtx, 6)
    const newest = session.deriveMessages().slice(-2)
    const selected = { provider: 'small', model: 'small' }
    expect(ctx.tokenMeter.measure(session, { config: selected }).totalTokens).toBeGreaterThan(500)

    await expect(request(ctx, session, selected)).resolves.toEqual(selected)

    expect(session.deriveMessages().map(message => message.source.kind)).toEqual(['compact-checkpoint', 'user', 'model'])
    expect(session.deriveMessages().slice(1)).toEqual(newest)
    expect(checkpointText(session)).not.toContain('<recent-messages>')
  })

  it('drops an adapter-defaulted output reservation so the destination materializes its own', async () => {
    const { ctx, adapter } = harness({
      modelPolicies: [{ provider: 'small', model: 'small', retainTail: true }],
    })
    const session = await conversation(fixtureCtx, 2)
    session.append('request/header', {
      header: { config: { provider: MODEL, model: MODEL, maxTokens: 1_000 }, adapterDefaults: { maxTokens: true } },
      reason: 'change',
    })
    const selected = { provider: 'small', model: 'small' }
    await expect(request(ctx, session, selected)).resolves.toEqual(selected)
    expect(adapter.lastOptions).toBeUndefined()
  })

  it.each([false, true])('requires a valid small-window policy even for short history (override: %s)', async (override) => {
    const { ctx, adapter } = harness({
      headroomTokens: 65_536, maxTokens: 65_536,
      modelPolicies: override ? [{ provider: '64k', model: '64k', headroomTokens: 4_096, maxTokens: 4_096 }] : [],
    })
    ctx.llm.registerAdapter(['64k'], new ContextAdapter(65_536))
    const session = await conversation(fixtureCtx, 1, 'short')
    const previous = session.requestHeader()
    const selected = { provider: '64k', model: '64k', maxTokens: 4_096 }
    const switching = request(ctx, session, selected)
    if (override) await expect(switching).resolves.toEqual(selected)
    else await expect(switching).rejects.toMatchObject({ code: 'MODEL_SWITCH_COMPACTION_FAILED' })
    expect(session.requestHeader()).toEqual(previous)
    expect(adapter.lastOptions).toBeUndefined()
  })

  it('summarizes once on the previous route and rejects a checkpoint above the destination threshold', async () => {
    const { ctx, adapter } = harness()
    const first = new ScriptedAdapter([{ type: 'text', text: 'm'.repeat(2_400) }])
    const calls = vi.spyOn(adapter, 'stream').mockImplementationOnce(options => first.stream(options))
    const session = await conversation(fixtureCtx, 4, 'fixture '.repeat(80))
    const previous = session.requestHeader()
    const selected = { provider: 'small', model: 'small' }

    const switching = request(ctx, session, selected)
    await expect(switching).rejects.toMatchObject({ code: 'MODEL_SWITCH_COMPACTION_FAILED' })
    await expect(switching).rejects.toThrow('compaction still above threshold')

    expect(calls).toHaveBeenCalledTimes(1)
    expect(calls.mock.calls[0]![0]).toMatchObject({ provider: MODEL, model: MODEL })
    expect(session.snapshotEvents().filter(event => event.type === 'compaction/summary')).toHaveLength(1)
    expect(session.requestHeader()).toEqual(previous)

    // No response has answered the committed checkpoint, so a second switch has no range.
    await expect(request(ctx, session, selected)).rejects.toThrow('no safe compaction range')
    expect(calls).toHaveBeenCalledTimes(1)
  })

  it.each(['summary error', 'non-shrinking summary', 'cancellation'] as const)(
    'leaves the history in place and permits retry after a %s',
    async (failure) => {
      const { ctx, adapter } = harness()
      const failing = failure === 'non-shrinking summary'
        ? new ScriptedAdapter([{ type: 'text', text: 'm'.repeat(8_000) }])
        : new ScriptedAdapter([], {
          kind: 'error', failure: { code: 'AUTH', message: 'summary credentials expired' },
        })
      const controller = new AbortController()
      const cancelled = new Error('cancel summary')
      vi.spyOn(adapter, 'stream').mockImplementationOnce((options) => {
        if (failure === 'cancellation') controller.abort(cancelled)
        return failing.stream(options)
      })
      const session = await conversation(fixtureCtx, 4, 'fixture '.repeat(80))
      const previous = session.requestHeader()
      const nodes = [...session.surface.nodes]
      const selected = { provider: 'small', model: 'small' }

      const switching = request(ctx, session, selected, controller.signal)
      if (failure === 'cancellation') await expect(switching).rejects.toBe(cancelled)
      else await expect(switching).rejects.toMatchObject({ code: 'MODEL_SWITCH_COMPACTION_FAILED' })

      expect(session.requestHeader()).toEqual(previous)
      expect(session.surface.nodes).toEqual(nodes)
      expect(session.snapshotEvents().filter(event => event.type === 'compaction/start')).toHaveLength(1)
      expect(session.snapshotEvents().filter(event => event.type === 'compaction/end')).toHaveLength(1)
      await expect(request(ctx, session, selected)).resolves.toEqual(selected)
      expect(ctx.tokenMeter.measure(session, { config: selected }).totalTokens).toBeLessThan(500)
    },
  )

  it('retains an explicit summary target when switching models', async () => {
    const { ctx, adapter } = harness({ summarizationProvider: 'summary', summarizationModel: 'summary' })
    ctx.llm.registerAdapter(['summary'], adapter)
    const session = await conversation(fixtureCtx, 4)
    await request(ctx, session, { provider: 'small', model: 'small' })
    expect(adapter.lastOptions).toMatchObject({ provider: 'summary', model: 'summary' })
  })

  it('skips initial, unchanged, below-threshold, disabled and already cancelled steps', async () => {
    const { ctx, adapter } = harness()
    const selected = { provider: 'small', model: 'small' }
    await request(ctx, await createDetachedSession(fixtureCtx, { id: brandString<SessionId>('initial-switch') }), selected)
    await request(ctx, await conversation(fixtureCtx, 4), { provider: MODEL, model: MODEL })
    await request(ctx, await conversation(fixtureCtx, 1), selected)
    await request(ctx, await conversation(fixtureCtx, 4), selected, AbortSignal.abort('cancelled'))
    expect(adapter.lastOptions).toBeUndefined()
    const disabled = harness({ auto: false })
    await request(disabled.ctx, await conversation(fixtureCtx, 4), selected)
    expect(disabled.adapter.lastOptions).toBeUndefined()
  })

  it('rejects a failed summary without committing the destination model', async () => {
    const { ctx } = harness({}, {
      kind: 'error', failure: { code: 'AUTH', message: 'summary credentials expired' },
    })
    const session = await conversation(fixtureCtx, 4)
    const previous = session.requestHeader()
    const nodes = [...session.surface.nodes]
    const switching = request(ctx, session, { provider: 'small', model: 'small' })
    await expect(switching).rejects.toMatchObject({ code: 'MODEL_SWITCH_COMPACTION_FAILED' })
    await expect(switching).rejects.toThrow('summary credentials expired')
    expect(session.requestHeader()).toEqual(previous)
    expect(session.surface.nodes).toEqual(nodes)
    expect(session.snapshotEvents().at(-1)).toMatchObject({
      type: 'compaction/end', data: { error: 'summary credentials expired' },
    })
  })

  it('rejects oversized unanswered input instead of accepting the switch', async () => {
    const { ctx } = harness()
    const session = await conversation(fixtureCtx, 1, 'large '.repeat(800))
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'large '.repeat(800) }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const unanswered = session.surface.nodes.at(-1)!
    const switching = request(ctx, session, { provider: 'small', model: 'small' })
    await expect(switching).rejects.toMatchObject({ code: 'MODEL_SWITCH_COMPACTION_FAILED' })
    await expect(switching).rejects.toThrow('compaction still above threshold')
    expect(session.requestHeader()?.config.provider).toBe(MODEL)
    expect(session.surface.nodes.at(-1)).toBe(unanswered)
  })

  it('rejects pressure with no compactable span before making a summary call', async () => {
    const { ctx, adapter } = harness()
    const session = await createDetachedSession(fixtureCtx, { id: brandString<SessionId>('indivisible-switch') })
    session.append('request/header', { header: { config: { provider: MODEL, model: MODEL } }, reason: 'initial' })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'large '.repeat(800) }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const switching = request(ctx, session, { provider: 'small', model: 'small' })
    await expect(switching).rejects.toMatchObject({ code: 'MODEL_SWITCH_COMPACTION_FAILED' })
    await expect(switching).rejects.toThrow('no safe compaction range')
    expect(adapter.lastOptions).toBeUndefined()
  })

  it('reports a non-Error capacity failure without changing the route', async () => {
    const { ctx } = harness()
    vi.spyOn(ctx.llm, 'resolveModelInfo').mockRejectedValueOnce('capacity lookup unavailable')
    const session = await conversation(fixtureCtx, 4)
    const switching = request(ctx, session, { provider: 'small', model: 'small' })
    await expect(switching).rejects.toMatchObject({ code: 'MODEL_SWITCH_COMPACTION_FAILED' })
    await expect(switching).rejects.toThrow('capacity lookup unavailable')
    expect(session.requestHeader()?.config.provider).toBe(MODEL)
  })

  it('preserves cancellation while resolving the destination capacity', async () => {
    const { ctx, adapter } = harness()
    const controller = new AbortController()
    const cancelled = new Error('cancel destination check')
    vi.spyOn(ctx.llm, 'resolveModelInfo').mockImplementationOnce(async () => {
      controller.abort(cancelled)
      throw cancelled
    })
    await expect(request(ctx, await conversation(fixtureCtx, 4), { provider: 'small', model: 'small' }, controller.signal))
      .rejects.toBe(cancelled)
    expect(adapter.lastOptions).toBeUndefined()
  })

  it('removes the switch check when the contributing plugin is unloaded', async () => {
    const ctx = createContext()
    onTestFinished(() => ctx.fiber.dispose())
    const fiber = await ctx.plugin(BasicCompactionEngine, { headroomTokens: 0, maxTokens: 32 })
    await fiber.dispose()
    const selected = { provider: 'missing', model: 'missing' }
    await expect(request(ctx, await conversation(ctx, 4), selected)).resolves.toEqual(selected)
  })
})

describe('automatic listener and loader composition', () => {

  function preStep(ctx: Context, owner: Agent, signal = SIGNAL) {
    return agentEvents(ctx, owner).waterfall(
      'agent/pre-step', { modelSelection: { provider: MODEL, model: MODEL }, messages: [], turn: 1, step: 1, signal },
      () => Promise.resolve({ kind: 'enter' as const, messages: [] }),
    )
  }

  function recover(
    ctx: Context,
    owner: Agent,
    error: Error & { code?: string },
    signal = SIGNAL,
    next: () => Promise<RequestFinishAction> = () => Promise.resolve(undefined),
  ): Promise<boolean> {
    const failure: LlmFailure = { message: error.message, code: error.code ?? 'UNKNOWN' }
    const turn = owner.session.snapshotEvents().findLast(event => event.type === 'turn/start')?.data.turn ?? 1
    return agentEvents(ctx, owner).waterfall(
      'agent/request-finish',
      {
        turn,
        step: 1,
        attemptId: brandString<LlmAttemptId>('test:1'),
        config: { provider: 'test', model: 'test' },
        reason: { kind: 'error', failure },
        startTime: 0,
        endTime: 0,
        retryPolicy: undefined,
        signal,
      },
      next,
    ).then(action => action?.kind === 'retry')
  }

  function overflow(message = 'provider overflow'): Error & { code: string } {
    return Object.assign(new Error(message), { code: CONTEXT_WINDOW_EXCEEDED_CODE })
  }

  it('compacts before a step above threshold using the durable routed model and remains idle below it', async () => {
    const ctx = createContext()
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 0.5,
      quoteTokens: 180,
    })
    const pressured = await conversation(ctx, 4)
    await preStep(ctx, agent(pressured, 'unconfigured-agent-fallback'))
    expect(pressured.snapshotEvents().some(event => event.type === 'compaction/summary')).toBe(true)

    const small = await conversation(ctx, 1)
    await preStep(ctx, agent(small, MODEL))
    expect(small.snapshotEvents().some(event => event.type === 'compaction/start')).toBe(false)
    expect(compact.calls).toHaveLength(1)
  })

  it('skips pre-step pressure when the step signal is already aborted', async () => {
    const ctx = createContext()
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 0.5,
      quoteTokens: 180,
    })
    const pressured = await conversation(ctx, 4)
    const compactIfNeeded = vi.spyOn(compact, 'compactIfNeeded')

    await expect(preStep(ctx, agent(pressured, MODEL), AbortSignal.abort('step aborted')))
      .resolves.toEqual({ kind: 'enter', messages: [] })

    expect(compactIfNeeded).not.toHaveBeenCalled()
    expect(pressured.snapshotEvents().some(event => event.type === 'compaction/start')).toBe(false)
  })

  it('warns and continues after operational failures, including non-Errors', async () => {
    const ctx = createContext()
    const warnings: string[] = []
    ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof ctx.logger.warn
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 0.5,
      quoteTokens: 180,
    })
    compact.error = 'temporary failure'
    const session = await conversation(ctx, 4)

    await expect(preStep(ctx, agent(session, MODEL))).resolves.toEqual({ kind: 'enter', messages: [] })
    expect(warnings).toContainEqual(expect.stringContaining('temporary failure'))
    expect(session.snapshotEvents().some(event => event.type === 'compaction/summary')).toBe(false)
  })

  it('warns once per routed target when proactive pressure has no context metadata', async () => {
    const ctx = createContext()
    const warnings: string[] = []
    ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof ctx.logger.warn
    vi.spyOn(ctx.llm, 'resolveModelInfo').mockImplementation((provider, model) => Promise.resolve({
      provider,
      id: model,
      name: model,
    }))
    void new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 0.5,
      quoteTokens: 180,
    })
    const session = await conversation(ctx, 4)

    await preStep(ctx, agent(session, MODEL))
    await preStep(ctx, agent(session, MODEL))

    expect(warnings).toEqual([
      expect.stringContaining(`no context capacity for ${MODEL}/${MODEL}`),
    ])
  })

  it.each([1_000, 1_500])('warns once and continues when headroom %i leaves a 1,000-token window no pressure budget', async (headroomTokens) => {
    const ctx = createContext(1_000)
    const warnings: string[] = []
    ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof ctx.logger.warn
    const compact = new TestCompactionEngine(ctx, { headroomTokens })
    const session = await conversation(ctx, 4)
    const before = session.snapshotEvents()

    await expect(preStep(ctx, agent(session, MODEL))).resolves.toEqual({ kind: 'enter', messages: [] })
    await expect(preStep(ctx, agent(session, MODEL))).resolves.toEqual({ kind: 'enter', messages: [] })

    expect(warnings).toEqual([
      expect.stringContaining(`keeps ${headroomTokens} headroom tokens free`),
    ])
    expect(warnings[0]).toContain('reduce compaction headroomTokens or configure a larger adapter model contextWindow')
    expect(session.snapshotEvents()).toEqual(before)
    expect(compact.calls).toHaveLength(0)
  })

  it('force-compacts below normal pressure for canonical overflow and retries only after replacement', async () => {
    const ctx = createContext(10_000)
    void new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 1,
      quoteTokens: 900,
    })
    const session = await conversation(ctx, 3)
    const beforeGeneration = session.surface.replaceGeneration
    const threshold = 10_000
    expect(ctx.tokenMeter.measure(session).totalTokens).toBeLessThan(threshold)
    const decision = await recover(ctx, agent(session, 'unconfigured-agent-fallback'), overflow())

    expect(decision).toBe(true)
    expect(session.surface.replaceGeneration).toBe(beforeGeneration + 1)
    expect(session.snapshotEvents().some(event => event.type === 'compaction/summary')).toBe(true)
    expect(session.deriveMessages().map(message => message.source.kind)).toEqual(['compact-checkpoint'])
  })

  it('authorizes overflow retry when pruning alone advances a surface with no answered range', async () => {
    const ctx = createContext(10_000)
    void new ToolResultPruner(ctx, {
      thresholdChars: 100,
      headChars: 20,
      tailChars: 10,
    })
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 1,
      quoteTokens: 900,
    })
    const session = await createDetachedSession(ctx, { id: brandString<SessionId>('open-step-overflow') })
    const answeredCall = brandString<ToolCallId>('answered')
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('request/header', {
      header: { config: { provider: MODEL, model: MODEL } },
      reason: 'initial',
    })
    session.append('assistant/message', {
      stream: [],
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [
          { type: 'tool-call', id: answeredCall, name: 'bash', arguments: '{}' },
          { type: 'tool-call', id: brandString<ToolCallId>('unanswered'), name: 'bash', arguments: '{}' },
        ],
        source: {
          kind: 'model',
          ...{ provider: MODEL, model: MODEL },
        },
      }),
    }, { surfaceOp: 'append' })
    session.append('tool/call', { turn: 1, step: 1, callId: answeredCall, name: 'bash', arguments: '{}' })
    session.append('tool/result', {
      turn: 1,
      step: 1,
      message: createToolResultMessage({
        callId: answeredCall,
        content: [{ type: 'text', text: 'X'.repeat(3_000) }],
        isError: false,
      }),
      meta: { presentation: 'preserved' },
    }, { surfaceOp: 'append' })

    expect(await recover(ctx, agent(session, MODEL), overflow())).toBe(true)
    expect(session.surface.replaceGeneration).toBe(1)
    expect(session.snapshotEvents().some(event => event.type === 'compaction/start')).toBe(false)
    expect(compact.calls).toHaveLength(0)
  })

  it('continues overflow recovery with summarization on the pruned surface', async () => {
    const ctx = createContext(10_000)
    void new ToolResultPruner(ctx, {
      thresholdChars: 100,
      headChars: 20,
      tailChars: 10,
    })
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 1,
      quoteTokens: 900,
    })
    const session = await toolConversation(ctx)

    expect(await recover(ctx, agent(session, MODEL), overflow())).toBe(true)
    expect(session.snapshotEvents().some(event => event.type === 'compaction/summary')).toBe(true)
    expect(compact.calls).toHaveLength(1)
    expect(summarizedText(compact.calls[0]!.input)).toContain('tool result middle pruned')
  })

  it('retries from a durable prune when later overflow summarization throws', async () => {
    const ctx = createContext(10_000)
    const warnings: string[] = []
    ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof ctx.logger.warn
    void new ToolResultPruner(ctx, {
      thresholdChars: 100,
      headChars: 20,
      tailChars: 10,
    })
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 1,
      quoteTokens: 900,
    })
    compact.error = new Error('summary unavailable after prune')
    const session = await oversizedToolResult(ctx, 3_000, true)

    expect(await recover(ctx, agent(session, MODEL), overflow())).toBe(true)
    expect(session.surface.replaceGeneration).toBe(1)
    expect(session.snapshotEvents().filter(event => event.type === 'tool/result')).toHaveLength(2)
    expect(session.snapshotEvents().findLast(event => event.type === 'compaction/end')?.data)
      .toMatchObject({ error: 'summary unavailable after prune' })
    expect(warnings).toContainEqual(expect.stringContaining('retrying from the replacement surface'))
  })

  it('lets cancellation win when summary throws after a durable prune', async () => {
    const ctx = createContext(10_000)
    const controller = new AbortController()
    void new ToolResultPruner(ctx, {
      thresholdChars: 100,
      headChars: 20,
      tailChars: 10,
    })
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 1,
      quoteTokens: 900,
    })
    compact.mutateDuringSummary = () => { controller.abort('cancelled during summary') }
    compact.error = new Error('summary cancelled after prune')
    const session = await oversizedToolResult(ctx, 3_000, true)

    expect(await recover(ctx, agent(session, MODEL), overflow(), controller.signal)).toBe(false)
    expect(session.surface.replaceGeneration).toBe(1)
  })

  it('replaces every answered tool-call/result pair during forced overflow compaction', async () => {
    const ctx = createContext()
    void new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      thresholdRatio: 1,
      quoteTokens: 90,
    })
    const session = await toolConversation(ctx)

    expect(await recover(ctx, agent(session, MODEL), overflow())).toBe(true)
    expect(session.deriveMessages().map(message => message.source.kind)).toEqual(['compact-checkpoint'])
  })

  it('does not retry when a backend reports success without replacing the surface', async () => {
    const ctx = createContext()
    const compact = new TestCompactionEngine(ctx)
    const session = await conversation(ctx, 2)
    const fakeResult: CompactionResult = {
      compactionId: brandString<CompactionId>('fake-compaction'),
      startSeq: SessionSeq(1),
      summarySeq: SessionSeq(2),
      endSeq: SessionSeq(3),
      summary: [{ type: 'text', text: 'fake' }],
      shadowedRange: { start: SessionSeq(1), end: SessionSeq(2) },
      shadowedSeqs: [SessionSeq(1), SessionSeq(2)],
      shadowedTokenCount: 10,
    }
    vi.spyOn(compact, 'compactIfNeeded').mockResolvedValue(fakeResult)

    expect(await recover(ctx, agent(session, MODEL), overflow())).toBe(false)
    expect(session.surface.replaceGeneration).toBe(0)
  })

  it('delegates downstream exactly once when no replacement is available', async () => {
    const ctx = createContext()
    const compact = new TestCompactionEngine(ctx)
    vi.spyOn(compact, 'compactIfNeeded').mockResolvedValue(null)
    const downstream = new Error('downstream recovery failed')
    let calls = 0

    await expect(recover(
      ctx,
      agent(await conversation(ctx, 2), MODEL),
      overflow(),
      SIGNAL,
      () => {
        calls += 1
        return Promise.reject(downstream)
      },
    )).rejects.toBe(downstream)
    expect(calls).toBe(1)
  })

  it('preserves the original provider error when recovery throws', async () => {
    const ctx = createContext()
    const warnings: string[] = []
    ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof ctx.logger.warn
    const compact = new TestCompactionEngine(ctx)
    compact.error = new Error('summary unavailable')
    const original = overflow('original provider overflow')

    expect(await recover(ctx, agent(await conversation(ctx, 3), MODEL), original)).toBe(false)
    expect(original).toMatchObject({
      message: 'original provider overflow',
      code: CONTEXT_WINDOW_EXCEEDED_CODE,
    })
    expect(warnings).toContainEqual(expect.stringContaining('preserving the original request error'))
  })

  it('delegates once when overflow recovery throws a non-Error value', async () => {
    const ctx = createContext()
    const warnings: string[] = []
    ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof ctx.logger.warn
    const compact = new TestCompactionEngine(ctx)
    compact.error = 'non-error recovery failure'
    const session = await conversation(ctx, 3)
    const generation = session.surface.replaceGeneration
    const original = overflow('original provider failure')
    let delegations = 0

    const decision = await recover(ctx, agent(session, MODEL), original, SIGNAL, () => {
      delegations += 1
      return Promise.resolve(undefined)
    })

    expect(decision).toBe(false)
    expect(delegations).toBe(1)
    expect(session.surface.replaceGeneration).toBe(generation)
    expect(original).toMatchObject({
      message: 'original provider failure',
      code: CONTEXT_WINDOW_EXCEEDED_CODE,
    })
    expect(warnings).toContainEqual(expect.stringContaining('non-error recovery failure'))
  })

  it('recovers an overflow for an unlisted routed model', async () => {
    const ctx = createContext()
    void new TestCompactionEngine(ctx)
    const session = await conversation(ctx, 2)
    session.append('request/header', {
      header: { config: { provider: 'unknown-routed-provider', model: 'unknown-routed-model' } },
      reason: 'resume',
    })
    expect(await recover(ctx, agent(session, MODEL), overflow('unlisted-model overflow')))
      .toBe(true)
  })

  it('delegates canonical overflow when no durable routed target exists', async () => {
    const ctx = createContext()
    void new TestCompactionEngine(ctx)
    const session = await createDetachedSession(ctx, { id: brandString<SessionId>('headerless-overflow') })
    session.append('turn/start', {
      turn: 1,
    })

    await expect(recover(ctx, agent(session, MODEL), overflow())).resolves.toBe(false)
  })

  it('honors retry caps and ignores non-context failures', async () => {
    const ctx = createContext()
    const compact = new TestCompactionEngine(ctx, { maxOverflowRetries: 1 })
    const compactSpy = vi.spyOn(compact, 'compactIfNeeded')
    const owner = agent(await conversation(ctx, 3), MODEL)
    expect(await recover(ctx, owner, Object.assign(new Error('rate limit'), { code: 'RATE_LIMIT' })))
      .toBe(false)
    expect(await recover(ctx, owner, overflow())).toBe(true)
    compactSpy.mockClear()
    expect(await recover(ctx, owner, overflow())).toBe(false)
    expect(compactSpy).not.toHaveBeenCalled()
  })

  it('applies the routed model override to the overflow retry cap', async () => {
    const ctx = createContext()
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      maxOverflowRetries: 2,
      modelPolicies: [{
        provider: MODEL,
        model: MODEL,
        maxOverflowRetries: 1,
      }],
    })
    const compactSpy = vi.spyOn(compact, 'compactIfNeeded')
    const owner = agent(await conversation(ctx, 3), MODEL)

    expect(await recover(ctx, owner, overflow())).toBe(true)
    compactSpy.mockClear()
    expect(await recover(ctx, owner, overflow())).toBe(false)
    expect(compactSpy).not.toHaveBeenCalled()
  })

  it('does not retry when cancellation lands during an awaited compaction', async () => {
    const ctx = createContext()
    const compact = new TestCompactionEngine(ctx)
    const controller = new AbortController()
    compact.mutateDuringSummary = () => { controller.abort('cancelled during summary') }
    const session = await conversation(ctx, 3)
    const generation = session.surface.replaceGeneration

    expect(await recover(ctx, agent(session, MODEL), overflow(), controller.signal)).toBe(false)
    expect(session.surface.replaceGeneration).toBe(generation + 1)
  })

  it('maxOverflowRetries:0 disables recovery without disabling post-step pressure', async () => {
    const ctx = createContext()
    void new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      maxOverflowRetries: 0,
      thresholdRatio: 0.5,
      quoteTokens: 180,
    })
    const session = await conversation(ctx, 4)
    await preStep(ctx, agent(session, MODEL))
    const summaries = session.snapshotEvents().filter(event => event.type === 'compaction/summary').length
    expect(summaries).toBe(1)
    expect(await recover(ctx, agent(session, MODEL), overflow())).toBe(false)
    expect(session.snapshotEvents().filter(event => event.type === 'compaction/summary')).toHaveLength(summaries)
  })

  it('auto:false installs neither automatic listener', async () => {
    const ctx = createContext()
    void new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      auto: false,
      thresholdRatio: 0.5,
      quoteTokens: 180,
    })
    const session = await conversation(ctx, 4)
    await preStep(ctx, agent(session, MODEL))
    expect(session.snapshotEvents().some(event => event.type === 'compaction/start')).toBe(false)
    expect(await recover(ctx, agent(session, MODEL), overflow())).toBe(false)
  })

  it('loads and disposes the real zero-config service stack', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    const meterFiber = await ctx.plugin(TokenMeter)
    const compactFiber = await ctx.plugin(BasicCompactionEngine, { auto: false })

    expect(ctx.get('compaction')).toBeInstanceOf(BasicCompactionEngine)
    await compactFiber.dispose()
    expect(ctx.get('compaction')).toBeUndefined()
    await meterFiber.dispose()
    expect(ctx.get('tokenMeter')).toBeUndefined()
  })

  it('removes its automatic listener with the plugin fiber', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(TokenMeter)
    const fiber = await ctx.plugin(TestCompactionEngine, {
      thresholdRatio: 0.5,
      quoteTokens: 180,
    })
    await fiber.dispose()

    const session = await conversation(ctx, 4)
    await preStep(ctx, agent(session, MODEL))
    expect(session.snapshotEvents().some(event => event.type === 'compaction/start')).toBe(false)
    expect(await recover(ctx, agent(session, MODEL), overflow())).toBe(false)
  })
})

describe('route-priced image pressure', () => {

  const IMAGE_VISUAL_TOKENS = 300
  const IMAGE_HANDLE_TEXT = 'request preview'

  class PricedContextAdapter extends ContextAdapter {
    override imageRequestPricing(): { priceImages: (images: readonly unknown[]) => Array<{ visualTokens: number; text: string }> } {
      return {
        priceImages: images => images.map(() => ({
          visualTokens: IMAGE_VISUAL_TOKENS,
          text: IMAGE_HANDLE_TEXT,
        })),
      }
    }
  }

  function pricedContext(contextWindow = 1_000): Context {
    const ctx = new Context()
    void new LlmRuntime(ctx)
    new PersistedSessionDataService(ctx)
    new SessionStore(ctx)
    new SessionProjectionRegistry(ctx)
    void new TokenMeter(ctx)
    ctx.llm.registerAdapter([MODEL], new PricedContextAdapter(contextWindow))
    return ctx
  }

  /** Closed short-text turns whose user messages each carry one image. */
  async function imageConversation(ctx: Context, turns = 4): Promise<Session> {
    const session = await createDetachedSession(ctx, { id: brandString<SessionId>(`image-dense-${turns}`) })
    for (let turn = 1; turn <= turns; turn += 1) {
      session.append('turn/start', { turn })
      session.append('user/message', createUserMessage({
        content: [
          { type: 'text', text: `image turn ${turn}` },
          {
            type: 'image',
            attachment: {
              attachmentId: brandString<AttachmentId>(`sha256:${String(turn).repeat(8)}`),
              mediaType: 'image/png',
              bytes: 2048,
              width: 800,
              height: 800,
              name: `shot-${turn}`,
            },
          },
        ],
        source: { kind: 'user' },
      }), { surfaceOp: 'append' })
      session.append('step/start', { turn, step: 1 })
      if (turn === 1) {
        session.append('request/header', {
          header: { config: { provider: MODEL, model: MODEL } },
          reason: 'initial',
        })
      }
      session.append('assistant/message', {
        stream: [],
        turn,
        step: 1,
        message: createMessage({
          role: 'assistant',
          content: [{ type: 'text', text: `ok ${turn}` }],
          source: {
            kind: 'model',
            ...{ provider: MODEL, model: MODEL },
          },
        }),
      }, { surfaceOp: 'append' })
      session.append('step/end', { turn, step: 1 })
      session.append('turn/end', { turn, reason: { kind: 'completed' } })
    }
    session.append('turn/start', { turn: turns + 1 })
    return session
  }

  it('prices the same image-dense range higher when the routed price counts visual tokens', async () => {
    const session = await imageConversation(fixtureCtx)
    const routed = pricedContext().tokenMeter.measure(session)
    const neutral = createContext().tokenMeter.measure(session)

    expect(routed.surfaceTokens).toBeGreaterThan(neutral.surfaceTokens + 4 * IMAGE_VISUAL_TOKENS - 200)
    expect(routed.nodes.map(node => node.seq)).toEqual(neutral.nodes.map(node => node.seq))
    expect(routed.nodes.map(node => node.heuristicTokens)).toEqual(neutral.nodes.map(node => node.tokens))

    const neutralRange = selectCompactableRange(session, neutral, 0, false)
    const routedRange = selectCompactableRange(session, routed, 0, false)
    expect(routedRange).toMatchObject({ start: neutralRange?.start, end: neutralRange?.end })
    expect(routedRange?.tokens).toBe(routed.surfaceTokens)
    expect(neutralRange?.tokens).toBe(neutral.surfaceTokens)
  })

  it('accepts a summary larger than the span heuristic when the route price shrinks', async () => {
    // A single short image message prices below a framed summary under the
    // fixed heuristic but far above it under the route: the shrink comparison
    // must ask whether the replacement lowers route pressure.
    const ctx = pricedContext(1_000)
    const session = await imageConversation(ctx, 1)
    const before = ctx.tokenMeter.measure(session)
    const imageNode = before.nodes[0]!
    const compact = new TestCompactionEngine(ctx, { auto: false })
    compact.summary = [{
      type: 'text',
      text: 'summary text sized between the heuristic and route prices of the shadowed image message, '
        + 'long enough that the fixed heuristic alone would reject it as not smaller '
        + 'while the route-priced comparison accepts the pressure reduction.',
    }]
    const framed = ctx.tokenMeter.estimateMessage(createUserMessage({
      content: frameSummary(compact.summary),
      source: { kind: 'test' },
    }))
    expect(framed).toBeGreaterThan(imageNode.heuristicTokens)
    expect(framed).toBeLessThan(imageNode.tokens)

    const result = await compact.compactRegion(imageNode.seq, imageNode.seq, agent(session), SIGNAL)
    expect(result.shadowedSeqs).toEqual([imageNode.seq])
    expect(result.shadowedTokenCount).toBe(imageNode.heuristicTokens)
  })

  it('triggers pressure compaction from routed visual tokens and logs heuristic shadow prices', async () => {
    const ctx = pricedContext(1_000)
    const session = await imageConversation(ctx)
    const before = ctx.tokenMeter.measure(session)
    const compact = new TestCompactionEngine(ctx, {
      headroomTokens: 0,
      maxTokens: 8192,
      auto: false,
      thresholdRatio: 0.8,
      quoteTokens: 350,
    })

    // The same history stays below the 800-token threshold without pricing.
    const neutralResult = await compactIfNeeded(service({
      auto: false,
      thresholdRatio: 0.8,
      quoteTokens: 350,
    }), session)
    expect(neutralResult).toBeNull()

    const result = await compact.compactIfNeeded(agent(session), 'pressure', SIGNAL)
    expect(result).not.toBeNull()
    const summaryEvent = session.snapshotEvents().find(event => event.type === 'compaction/summary')
    expect(summaryEvent).toBeDefined()
    const shadowedHeuristic = before.nodes
      .filter(node => result?.shadowedSeqs.includes(node.seq))
      .reduce((total, node) => total + node.heuristicTokens, 0)
    expect(summaryEvent?.data.shadowedTokenCount).toBe(shadowedHeuristic)
  })
})
