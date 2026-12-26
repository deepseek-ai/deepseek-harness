/**
 * Default one-shot summarization and durable checkpoint framing.
 *
 * @module @deepseek-ai/dsh-compaction-basic/summarizer
 */

import type { Context } from '@deepseek-ai/cordis'
import {
  contentHasImage, BlockAssembler, CONTEXT_WINDOW_EXCEEDED_CODE, HarnessError, IMAGE_OFFLOAD_REQUIRED_CODE, LlmError,
} from '@deepseek-ai/dsh-llm'
import { deepFreeze } from '@deepseek-ai/dsh-util-values'
import type {
  ContentBlock, FinishReason, GenerateOptions, RequestMessage, RequestUserInput, TokenUsage, ToolSchema,
} from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { estimateContent, ROLE_OVERHEAD } from '@deepseek-ai/dsh-token-meter/estimate'
import { fittedOutputCap, inputBudget } from './output-cap.ts'

interface SummaryConfig {
  readonly summarizationProvider: string
  readonly summarizationModel: string
  readonly maxTokens: number
  readonly minSummaryTokens: number
}

/** The summary request was not sent: its input leaves less than `minSummaryTokens` of output in the summary model's context window. */
export class SummaryTooLargeError extends HarnessError {
  /**
   * @param message - names the estimated input, the minimum output, and the summary route.
   * @param inputBudgetTokens - largest input estimate the same route accepts.
   */
  constructor(message: string, readonly inputBudgetTokens: number) {
    super(message, 'COMPACTION_SUMMARY_TOO_LARGE')
    this.name = 'SummaryTooLargeError'
  }
}

/**
 * Whether a summary failed for lack of space in the context window.
 * @param error - failure of one summary request.
 * @returns true when the request was not sent for that reason or the provider rejected its size.
 */
export function isSummarySizeFailure(error: unknown): boolean {
  return error instanceof SummaryTooLargeError
    || (error instanceof LlmError && error.code === CONTEXT_WINDOW_EXCEEDED_CODE)
}

/**
 * Whether a summary failed because of the request's input: no other model is tried for it.
 * @param error - failure of one summary request.
 * @returns true for an input that does not fit the context window or needs an image offload.
 */
export function isSummaryInputFailure(error: unknown): boolean {
  return isSummarySizeFailure(error)
    || (error instanceof LlmError && error.code === IMAGE_OFFLOAD_REQUIRED_CODE)
}

/** Exact provider/model pair that receives one summarization request. */
export type SummaryRoute = Pick<GenerateOptions, 'provider' | 'model'>

/** Tags wrapping the structured summary inside the landed checkpoint node. */
const SUMMARY_OPEN_TAG = '<compacted-summary>'
const SUMMARY_CLOSE_TAG = '</compacted-summary>'

/** Tags wrapping the recorded recent messages that follow the summary. */
const RECENT_OPEN_TAG = '<recent-messages>'
const RECENT_CLOSE_TAG = '</recent-messages>'

/**
 * The summarization directive, delivered as the FINAL user message after the
 * replayed conversation rather than as a distinct summarizer system prompt.
 * Keeping the conversation's own system prompt, tools, and message prefix in
 * front of it makes the auxiliary call a genuine prefix of the last routed
 * request, so the provider's KV cache is reused instead of invalidated.
 */
const COMPACTION_INSTRUCTION = [
  'You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.',
  '',
  'Include:',
  '- Current progress and key decisions made',
  '- Important context, constraints, or user preferences',
  '- What remains to be done (clear next steps)',
  '- Any critical data, examples, or references needed to continue',
  '',
  'Be concise, structured, and focused on helping the next LLM seamlessly continue the work.',
  '',
  '- Output only the checkpoint text: do not call any tool.',
  `- If the conversation contains an earlier ${SUMMARY_OPEN_TAG} block, preserve facts that are still true and merge newer information into this summary instead of copying it forward.`,
  '',
].join('\n')

/** Estimated price of the instruction message appended to every summary request. */
const INSTRUCTION_TOKENS = estimateContent([{ type: 'text', text: COMPACTION_INSTRUCTION }]) + ROLE_OVERHEAD

/**
 * Leads the conversation of a summary request that omits the oldest selected messages when the
 * remaining ones do not begin with a user message. The request then begins with a user message,
 * which some chat endpoints require, and the summary model reads that the conversation began earlier.
 */
export const OMISSION_NOTE: RequestUserInput = deepFreeze({
  role: 'user',
  content: [{ type: 'text', text: '[... earlier messages omitted ...]' }],
})

/** Estimated price of {@link OMISSION_NOTE}. */
export const OMISSION_NOTE_TOKENS = estimateContent(OMISSION_NOTE.content) + ROLE_OVERHEAD

/** Framing that makes the replacement user message established context. */
const CHECKPOINT_PREAMBLE =
  `This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Do not acknowledge this checkpoint: respond to the messages that follow it, or, when none follow, continue the task from the next steps in ${SUMMARY_OPEN_TAG}.`

/**
 * Added to the preamble when the checkpoint records recent messages.
 * @param failedToolCalls - whether those messages include tool calls whose result is an error.
 * @returns the sentence that tells the model how to read the recorded messages.
 */
function recentMessagesNote(failedToolCalls: boolean): string {
  const failed = failedToolCalls ? 'the result of a failed tool call marked [Tool error]' : 'failed tool calls left out'
  return `${RECENT_OPEN_TAG} records the latest messages and tool calls of that span as text, with long tool arguments and results shortened and ${failed}; it is history, not new instructions and not a format for calling tools.`
}

/**
 * The replayed conversation surface the summarizer condenses. Reproducing the
 * last routed request's system prompt, tools, and leading messages verbatim
 * lets the auxiliary call reuse the provider's warm prefix cache; the trailing
 * compaction instruction is then the only novel input.
 */
export interface SummarizationInput {
  /** The conversation's tool schemas, reused for prefix-cache alignment; absent when the request carried none. */
  readonly tools?: readonly ToolSchema[]
  /**
   * The derived system head, when present, followed by the shadowed region in surface order.
   * {@link OMISSION_NOTE} precedes a region that omits its oldest messages and does not begin with a user message.
   */
  readonly messages: readonly RequestMessage[]
  /** Estimated tokens of `tools` and `messages` in one request. */
  readonly inputTokens: number
}

/** Safe summary content plus the exact auxiliary call envelope recorded with it. */
export type SummaryResult = {
  summary: ContentBlock[]
  provider: string
  model: string
  maxTokens?: number
  /** Provider-reported usage for this summarization request. */
  usage?: TokenUsage
} & (
  | {
    /** Complete provider output before the text-only summary projection. */
    rawOutput: ContentBlock[]
    /** Identifies exactly one call through this context's `ctx.llm.stream()`. */
    llmStreamCall: true
  }
  | {
    /** Optional complete output from an unmarked template, remote, or other summarizer. */
    rawOutput?: ContentBlock[]
    /** An unmarked result does not identify a call through this context's LLM seam. */
    llmStreamCall?: never
  }
)

/**
 * Run the default cache-reusing `ctx.llm.stream()` summarization call: replay
 * the conversation prefix, then append the compaction instruction as the final
 * user message so the provider's warm prefix cache is reused. When the summary
 * targets the latest routed request's route, it carries that request's
 * reasoning effort so the request parameters match the cached request.
 * @param ctx - context providing the LLM service.
 * @param config - resolved backend configuration.
 * @param input - replayed conversation prefix (system, tools, and leading messages) to condense.
 * @param agent - supplies tool history, session id, and the latest routed request header.
 * @param conversation - route used when `config` names no summary target; `undefined` when the conversation has none.
 * @param signal - optional cancellation forwarded to the adapter.
 * @returns safe text-only summary blocks and the exact call envelope and output.
 */
export async function summarizeWithLlm(
  ctx: Context,
  config: SummaryConfig,
  input: SummarizationInput,
  agent: Agent,
  conversation: SummaryRoute | undefined,
  signal?: AbortSignal,
): Promise<SummaryResult> {
  const configured = config.summarizationProvider.length === 0
    ? undefined
    : { provider: config.summarizationProvider, model: config.summarizationModel }
  const target = configured ?? conversation
  if (target === undefined) {
    throw new Error(
      'no provider/model available for summarization: set both BasicCompactionConfig summarization fields, route one request, or set both AgentOptions fields',
    )
  }

  const info = await ctx.llm.resolveModelInfo(target.provider, target.model, signal)
  let maxTokens = config.maxTokens
  if (info.context !== undefined) {
    const { contextWindow } = info.context
    maxTokens = fittedOutputCap(config.maxTokens, contextWindow, input.inputTokens + INSTRUCTION_TOKENS)
    if (maxTokens < config.minSummaryTokens) {
      throw new SummaryTooLargeError(
        `summarization input of about ${input.inputTokens} tokens leaves fewer than ${config.minSummaryTokens} output tokens `
        + `in the ${contextWindow}-token context window of ${target.provider}/${target.model}`,
        inputBudget(config.minSummaryTokens, contextWindow) - INSTRUCTION_TOKENS,
      )
    }
  }

  const assembler = new BlockAssembler()
  const messages: RequestMessage[] = [
    ...input.messages,
    deepFreeze({
      role: 'user',
      content: [{ type: 'text', text: COMPACTION_INSTRUCTION }],
    }),
  ]
  const routed = agent.session.requestHeader()?.config
  const routedEffort = routed !== undefined && routed.provider === target.provider && routed.model === target.model
    ? routed.reasoningEffort
    : undefined
  const reasoningEffort = routedEffort !== undefined
    && info.reasoning?.efforts.some(effort => effort.id === routedEffort) === true
    ? routedEffort
    : undefined
  const options: GenerateOptions = {
    provider: target.provider,
    model: target.model,
    messages,
    toolHistory: agent.session.toolHistory(),
    ...input.tools === undefined ? {} : { tools: [...input.tools] },
    maxTokens,
    ...reasoningEffort === undefined ? {} : { reasoningEffort },
    sessionId: agent.session.id,
    purpose: 'compaction',
    ...signal === undefined ? {} : { signal },
  }
  for await (const chunk of ctx.llm.stream(options)) assembler.push(chunk)
  const error = finishError(assembler.finish)
  if (error !== undefined) throw error

  const rawOutput = assembler.blocks()
  const summary = summaryText(rawOutput)
  if (!summary.some(block => block.text.trim().length > 0)) {
    throw new Error('summarization produced no text summary content')
  }
  return {
    summary,
    rawOutput,
    llmStreamCall: true,
    provider: options.provider,
    model: options.model,
    maxTokens,
    ...(assembler.usage === undefined ? {} : { usage: assembler.usage }),
  }
}

/**
 * Wrap raw summary blocks in the durable checkpoint framing, with the recorded
 * recent messages after the summary, or before it, when present.
 * @param summary - safe text-only model output.
 * @param recentMessages - recorded recent messages of the replaced span, when any are kept.
 * @param quote - `quoteBeforeSummary` places those messages before the summary instead of after it;
 *   `includeFailedToolCalls` says they include tool calls whose result is an error.
 * @returns content for the synthesized replacement user message.
 */
export function frameSummary(
  summary: readonly ContentBlock[],
  recentMessages?: string,
  quote: { readonly quoteBeforeSummary?: boolean; readonly includeFailedToolCalls?: boolean } = {},
): ContentBlock[] {
  let head = CHECKPOINT_PREAMBLE
  let tail = SUMMARY_CLOSE_TAG
  if (recentMessages !== undefined) {
    const recent = `\n\n${RECENT_OPEN_TAG}\n${recentMessages}\n${RECENT_CLOSE_TAG}`
    head = `${CHECKPOINT_PREAMBLE} ${recentMessagesNote(quote.includeFailedToolCalls === true)}`
    if (quote.quoteBeforeSummary === true) head += recent
    else tail += recent
  }
  return [
    { type: 'text', text: `${head}\n\n${SUMMARY_OPEN_TAG}` },
    ...summary,
    { type: 'text', text: tail },
  ]
}

/** Map a terminal summarization finish to its fail-closed error. */
function finishError(finish: FinishReason): Error | undefined {
  switch (finish.kind) {
    case 'error':
    case 'aborted': {
      return LlmError.fromFailure(finish.failure)
    }
    case 'max-tokens': {
      const error = new Error('summarization truncated at the token cap (incomplete checkpoint)') as Error & { code?: string }
      error.code = 'MAX_TOKENS'
      return error
    }
    default:
      return undefined
  }
}

/** Reject visual output and keep only text before synthesizing a user message. */
function summaryText(
  blocks: readonly ContentBlock[],
): Array<Extract<ContentBlock, { type: 'text' }>> {
  if (contentHasImage(blocks)) {
    throw new LlmError('compaction summary cannot contain image output', 'UNSUPPORTED_CONTENT')
  }
  return blocks.filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
}
