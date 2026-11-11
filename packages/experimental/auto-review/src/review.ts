/** Send one review request to the review model and read its verdict. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { HarnessError } from '@deepseek-ai/dsh-error'
import {
  BlockAssembler,
  CONTEXT_WINDOW_EXCEEDED_CODE,
  createSystemMessage,
  createUserMessage,
  createAssistantMessage,
  ReasoningEffortId,
  type AssistantMessage,
  type GenerateOptions,
  type Message,
  type RequestUserInput,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { estimateMessage } from '@deepseek-ai/dsh-token-meter/estimate'
import { REVIEW_POLICY } from './policy.ts'
import type { ReviewRequest } from './request.ts'
import type { AutoReviewCallVerdict, AutoReviewFailure, AutoReviewRoute } from './types.ts'
import { InvalidVerdictError, parseVerdict } from './verdict.ts'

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

/** A complete answer: its text and the assistant message that replays it, reasoning included. */
interface Answer {
  readonly text: string
  readonly message: AssistantMessage
}

/**
 * Read one review stream to a normal stop.
 * @returns the answer's text and its replayable assistant message.
 * @throws {InvalidVerdictError} when the answer is empty, stopped for another reason, or never finished.
 * @throws the request failure when the stream ends with an error.
 */
async function readAnswer(stream: AsyncIterable<StreamChunk>, route: AutoReviewRoute): Promise<Answer> {
  const assembler = new BlockAssembler()
  for await (const chunk of stream) {
    assembler.push(chunk)
    if (chunk.type !== 'finish') continue
    switch (chunk.reason.kind) {
      case 'stop': {
        const blocks = assembler.blocks()
        const text = blocks.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
        if (text.trim() === '') throw new InvalidVerdictError('the answer is empty')
        const replayState = assembler.replayState
        const message = createAssistantMessage({
          content: blocks,
          source: { provider: route.provider, model: route.model, ...replayState === undefined ? {} : { replayState } },
        })
        return { text, message }
      }
      case 'error':
      case 'aborted':
        throw new HarnessError(chunk.reason.failure.message, chunk.reason.failure.code)
      default:
        throw new InvalidVerdictError(`the answer stopped early (${chunk.reason.kind})`)
    }
  }
  throw new InvalidVerdictError('the answer ended without finishing')
}

/** "call 7", "calls 7 and 8", "calls 7, 8 and 9". */
function callList(numbers: readonly number[]): string {
  if (numbers.length === 1) return `call ${numbers[0]}`
  return `calls ${numbers.slice(0, -1).join(', ')} and ${String(numbers.at(-1))}`
}

/**
 * The user turn that follows a complete answer whose verdict lines were invalid.
 * @param error - what was wrong with the verdict lines.
 * @param request - the reviewed calls and their numbers.
 * @returns the follow-up user input.
 */
function followUp(error: InvalidVerdictError, request: ReviewRequest): RequestUserInput {
  const numbers = request.calls.map(call => call.number)
  const target = numbers.length === 1 ? `for ${callList(numbers)}` : `for each of ${callList(numbers)}`
  const text = `Your previous answer did not end with a valid verdict: ${error.message}. `
    + `End your answer with one JSON verdict line ${target}, in the format the instructions describe.`
  return { role: 'user', content: [{ type: 'text', text }] }
}

/** Inputs of one review besides the rendered request. */
export interface ReviewCall {
  readonly ctx: Context
  readonly agent: Agent
  readonly route: AutoReviewRoute
  readonly maxOutputTokens: number
  readonly signal: AbortSignal
}

/**
 * Review one response, retrying at most once. A complete answer whose
 * verdict lines are invalid is followed by its own assistant message,
 * reasoning and replay state included, and a user turn naming the problem;
 * an empty, early-stopped or unfinished answer is retried with the identical
 * request. Request failures are not retried here, and a failed retry is a
 * technical failure. Cancellation propagates as a rejection.
 * @param call - route, output budget, cancellation and the reviewed agent.
 * @param request - the rendered review request.
 * @returns the verdict, or the technical failure that prevented one.
 */
export async function review(call: ReviewCall, request: ReviewRequest): Promise<ReviewResult> {
  const { ctx, agent, route, maxOutputTokens, signal } = call
  const routeText = `${route.provider}/${route.model}`
  const asUser = (message: RequestUserInput): Message => createUserMessage({ content: message.content, source: { kind: 'user' } })
  const baseEstimate = estimateMessage(createSystemMessage(REVIEW_POLICY))
    + request.messages.reduce((total, message) => total + estimateMessage(asUser(message)), 0)
  /** The invalid answer and the user turn naming its problem, appended by a follow-up retry. */
  let correction: { readonly answer: AssistantMessage; readonly followUp: RequestUserInput } | undefined
  for (let attempt = 1; ; attempt++) {
    try {
      const estimate = correction === undefined
        ? baseEstimate
        : baseEstimate + estimateMessage(correction.answer) + estimateMessage(asUser(correction.followUp))
      const prepared = await ctx.llm.prepareCall({
        provider: route.provider,
        model: route.model,
        ...route.reasoningEffort === undefined ? {} : { reasoningEffort: ReasoningEffortId(route.reasoningEffort) },
        maxTokens: maxOutputTokens,
      }, signal)
      const window = prepared.context?.contextWindow
      if (window !== undefined && estimate + maxOutputTokens > window) {
        throw new HarnessError(
          `the request needs about ${estimate} input tokens plus ${maxOutputTokens} output tokens, `
          + `but the model's context window is ${window} tokens`,
          CONTEXT_WINDOW_EXCEEDED_CODE,
        )
      }
      const options: GenerateOptions = {
        ...prepared.config,
        system: REVIEW_POLICY,
        messages: correction === undefined
          ? [...request.messages]
          : [...request.messages, correction.answer, correction.followUp],
        sessionId: agent.session.id,
        purpose: 'auto-review',
        signal,
      }
      const answer = await readAnswer(prepared.stream(options), route)
      try {
        return { kind: 'verdict', calls: parseVerdict(answer.text, request.calls), route, attempts: attempt }
      } catch (error) {
        /* v8 ignore next -- parseVerdict throws only InvalidVerdictError. */
        if (!(error instanceof InvalidVerdictError)) throw error
        correction = { answer: answer.message, followUp: followUp(error, request) }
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
  return { code: NO_ROUTE, message: 'the conversation has no model for Auto review to follow' }
}
