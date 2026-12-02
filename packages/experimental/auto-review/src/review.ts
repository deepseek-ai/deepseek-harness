/** Send one review request to the review model and read its verdict from the verdict tool call. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { HarnessError } from '@deepseek-ai/dsh-error'
import {
  BlockAssembler,
  CONTEXT_WINDOW_EXCEEDED_CODE,
  createSystemMessage,
  createToolResultMessage,
  createUserMessage,
  createAssistantMessage,
  ReasoningEffortId,
  type AssistantMessage,
  type GenerateOptions,
  type Message,
  type RequestMessage,
  type StreamChunk,
  type ToolCallBlock,
} from '@deepseek-ai/dsh-llm'
import { estimateMessage } from '@deepseek-ai/dsh-token-meter/estimate'
import { reviewPolicy, type JudgingRules } from './policy.ts'
import { escapeText, type ReviewRequest } from './request.ts'
import type { AutoReviewCallVerdict, AutoReviewFailure, AutoReviewRoute } from './types.ts'
import { InvalidVerdictError, parseVerdict, VERDICT_TOOL_NAME, verdictTool } from './verdict.ts'

/** Failure code when the conversation has no model route to follow. */
const NO_ROUTE = 'NO_REVIEW_ROUTE'

/** Configured review model: a fixed route, or `null` to follow the reviewed Session's model. */
export type ReviewModelConfig = AutoReviewRoute | null

/** Result of one review: a valid verdict for every call, or a technical failure. */
export type ReviewResult =
  | {
    readonly kind: 'verdict'
    readonly calls: readonly AutoReviewCallVerdict[]
    readonly route: AutoReviewRoute
    readonly attempts: number
  }
  | { readonly kind: 'failed'; readonly failure: AutoReviewFailure }

/**
 * Resolve the review route. A fixed route is used as configured; otherwise the
 * Session's next-step model is followed with the adapter's default effort.
 * @param agent - the reviewed agent.
 * @param configured - the configured fixed route, or null to follow the Session.
 * @returns the route, or undefined when the conversation has no model.
 */
export function resolveRoute(agent: Agent, configured: ReviewModelConfig): AutoReviewRoute | undefined {
  if (configured !== null) return configured
  const selection = agent.model.current()
  if (selection === undefined) return undefined
  return { provider: selection.provider, model: selection.model }
}

/** A user-facing cause for one failure code, in English. */
function causeText(route: string, code: string, message: string): string {
  const detail = `${code}: ${message}`
  switch (code) {
    case CONTEXT_WINDOW_EXCEEDED_CODE:
      return `the conversation does not fit the context window of the review model ${route} (${detail})`
    case 'UNSUPPORTED_CONTENT':
    case 'IMAGE_OFFLOAD_REQUIRED':
      return `the review model ${route} can't take this conversation's images (${detail})`
    case 'UNSUPPORTED_OPTION':
    case 'UNSUPPORTED_REASONING_EFFORT':
    case 'MODEL_UNSUPPORTED':
      return `the review model ${route} rejected the review request (${detail})`
    case 'NO_ADAPTER':
    case 'UNKNOWN_MODEL':
    case 'AUTH':
    case 'MISSING_CREDENTIAL':
    case 'INVALID_CREDENTIAL':
      return `the review model ${route} can't be used (${detail})`
    case 'INVALID_VERDICT':
      return `the review model ${route} did not give a valid verdict (${message})`
    default:
      return `the review request to ${route} failed (${detail})`
  }
}

/** Convert a thrown review error into a failure. */
function failureOf(route: string, error: unknown): AutoReviewFailure {
  if (error instanceof HarnessError) return { code: error.code, message: causeText(route, error.code, error.message) }
  const message = error instanceof Error ? error.message : String(error)
  return { code: 'UNKNOWN', message: causeText(route, 'UNKNOWN', message) }
}

/** A complete answer: its tool calls and the assistant message that replays it, reasoning included. */
interface Answer {
  readonly toolCalls: readonly ToolCallBlock[]
  readonly message: AssistantMessage
}

/**
 * Failure codes of a stream that ended before it produced a usable answer;
 * the same request is sent again, as the agent loop retries them.
 */
const RETRIED_FAILURES: ReadonlySet<string> = new Set(['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS'])

/**
 * Read one review stream to its end.
 * @returns the answer's tool calls and its replayable assistant message.
 * @throws {InvalidVerdictError} when the answer is empty, stopped for another reason, or never finished.
 * @throws the request failure when the stream ends with an error.
 */
async function readAnswer(stream: AsyncIterable<StreamChunk>, route: AutoReviewRoute): Promise<Answer> {
  const assembler = new BlockAssembler()
  for await (const chunk of stream) {
    assembler.push(chunk)
    if (chunk.type !== 'finish') continue
    switch (chunk.reason.kind) {
      case 'stop':
      case 'tool-calls': {
        const blocks = assembler.blocks()
        const toolCalls = blocks.filter((block): block is ToolCallBlock => block.type === 'tool-call')
        const text = blocks.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
        if (toolCalls.length === 0 && text.trim() === '') throw new InvalidVerdictError('the answer is empty')
        const replayState = assembler.replayState
        const message = createAssistantMessage({
          content: blocks,
          source: { provider: route.provider, model: route.model, ...replayState === undefined ? {} : { replayState } },
        })
        return { toolCalls, message }
      }
      case 'error':
      case 'aborted': {
        // The adapters report these answer-format failures as an error finish; like every other
        // incomplete answer, they earn one more identical request instead of a technical failure.
        const { code, message } = chunk.reason.failure
        if (RETRIED_FAILURES.has(code)) throw new InvalidVerdictError(message)
        throw new HarnessError(message, code)
      }
      default:
        throw new InvalidVerdictError(`the answer stopped early (${chunk.reason.kind})`)
    }
  }
  throw new InvalidVerdictError('the answer ended without finishing')
}

/** "tool call 7", "tool calls 7 and 8", "tool calls 7, 8 and 9". */
function callList(numbers: readonly number[]): string {
  if (numbers.length === 1) return `tool call ${numbers[0]}`
  return `tool calls ${numbers.slice(0, -1).join(', ')} and ${String(numbers.at(-1))}`
}

/** Result of a call the reviewer made to a tool other than its own. */
const NOT_RUN = 'Not run. You are the auto-permission reviewer, not the agent: your only tool is verdict. '
  + 'This call is not part of the transcript and has no index.'

/**
 * The messages that follow a complete answer that was not a valid verdict:
 * the answer itself, an error result for each of its tool calls, and a
 * `review feedback` element naming the problem and the calls to judge.
 * @param answer - the invalid answer.
 * @param error - what was wrong with it.
 * @param request - the reviewed calls, their indices, and the round they are in.
 * @returns the messages to append to the request.
 */
function correctionOf(answer: Answer, error: InvalidVerdictError, request: ReviewRequest): RequestMessage[] {
  const results = answer.toolCalls.map(call => createToolResultMessage({
    callId: call.id,
    content: [{ type: 'text', text: call.name === VERDICT_TOOL_NAME ? `Not recorded: ${error.message}.` : NOT_RUN }],
    isError: true,
  }))
  const numbers = request.calls.map(call => call.number)
  const target = numbers.length === 1 ? `one entry for ${callList(numbers)}` : `one entry for each of ${callList(numbers)}`
  // The problem may quote the reviewer's own answer, which is copied text inside the host element.
  const text = `<dsh-auto type="review feedback" auth="context" round="${request.round + 1}">\n`
    + `Your previous answer could not be used: ${escapeText(error.message)}. None of its verdicts was recorded. `
    + `Call the verdict tool once, with ${target} of round ${request.round}.\n`
    + '</dsh-auto>\n'
  return [answer.message, ...results, { role: 'user', content: [{ type: 'text', text }] }]
}

/**
 * Output-token limit of every review request. It is not configurable: the limit
 * caps the reviewer's reasoning and verdict rather than what a review costs, so
 * a lower value saves little and makes reviews fail more often when an answer
 * stops early.
 */
export const REVIEW_MAX_OUTPUT_TOKENS = 16384

/** Inputs of one review besides the rendered request. */
export interface ReviewCall {
  readonly ctx: Context
  readonly agent: Agent
  readonly route: AutoReviewRoute
  /** The judging rules the policy, the verdict tool and the answer checks follow. */
  readonly judgingRules: JudgingRules
  readonly signal: AbortSignal
}

/**
 * Review one response, retrying at most once. Every request carries the
 * verdict tool. A complete answer that is not a valid verdict is followed by
 * its own assistant message, reasoning and replay state included, an error
 * result for each of its tool calls, and a `review feedback` element naming
 * the problem; an empty, early-stopped or unfinished answer is retried with
 * the identical request. Request failures are not retried here, and a failed
 * retry is a technical failure. Cancellation propagates as a rejection.
 * @param call - route, judging rules, cancellation and the reviewed agent.
 * @param request - the rendered review request; the policy is composed for its transcript format.
 * @returns the verdict, or the technical failure that prevented one.
 */
export async function review(call: ReviewCall, request: ReviewRequest): Promise<ReviewResult> {
  const { ctx, agent, route, judgingRules, signal } = call
  const policy = reviewPolicy(judgingRules, request.omitToolResults)
  const tool = verdictTool(judgingRules)
  const routeText = `${route.provider}/${route.model}`
  /** A request message as the durable message the estimator prices. */
  const priced = (message: RequestMessage): Message => message.id === undefined
    ? createUserMessage({ content: message.content, source: { kind: 'user' } })
    : message
  const estimateAll = (messages: readonly RequestMessage[]): number =>
    messages.reduce((total, message) => total + estimateMessage(priced(message)), 0)
  // The verdict tool's schema is priced as text, like the policy.
  const baseEstimate = estimateMessage(createSystemMessage(policy))
    + estimateMessage(createSystemMessage(JSON.stringify(tool)))
    + estimateAll(request.messages)
  /** The invalid answer and what follows it, appended by a follow-up retry. */
  let correction: RequestMessage[] = []
  for (let attempt = 1; ; attempt++) {
    try {
      const estimate = baseEstimate + estimateAll(correction)
      // The output limit this call actually gets: the review limit, or a lower cap of the model.
      let output = REVIEW_MAX_OUTPUT_TOKENS
      const prepared = await ctx.llm.prepareCall({
        provider: route.provider,
        model: route.model,
        ...route.reasoningEffort === undefined ? {} : { reasoningEffort: ReasoningEffortId(route.reasoningEffort) },
        maxTokens: REVIEW_MAX_OUTPUT_TOKENS,
      }, signal, (controls, model) => {
        output = Math.min(REVIEW_MAX_OUTPUT_TOKENS, model.defaultMaxTokens ?? REVIEW_MAX_OUTPUT_TOKENS)
        return { ...controls, maxTokens: output }
      })
      const window = prepared.context?.contextWindow
      if (window !== undefined && estimate + output > window) {
        throw new HarnessError(
          `the request needs about ${estimate} input tokens plus ${output} output tokens, `
          + `but the model's context window is ${window} tokens`,
          CONTEXT_WINDOW_EXCEEDED_CODE,
        )
      }
      const options: GenerateOptions = {
        ...prepared.config,
        system: policy,
        tools: [tool],
        messages: [...request.messages, ...correction],
        sessionId: agent.session.id,
        purpose: 'auto-review',
        signal,
      }
      const answer = await readAnswer(prepared.stream(options), route)
      try {
        return { kind: 'verdict', calls: parseVerdict(answer.toolCalls, request.calls, judgingRules), route, attempts: attempt }
      } catch (error) {
        /* v8 ignore next -- parseVerdict throws only InvalidVerdictError. */
        if (!(error instanceof InvalidVerdictError)) throw error
        correction = correctionOf(answer, error, request)
        throw error
      }
    } catch (error) {
      if (signal.aborted) throw signal.reason
      if (error instanceof InvalidVerdictError && attempt === 1) continue
      return { kind: 'failed', failure: failureOf(routeText, error) }
    }
  }
}

/**
 * The failure for a Session with no model route to follow.
 * @returns a technical failure naming the missing route.
 */
export function noRouteFailure(): AutoReviewFailure {
  return { code: NO_ROUTE, message: 'the conversation has no model for the review to follow' }
}
