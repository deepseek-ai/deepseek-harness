/** Send one review request to the review model and read its verdict. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { HarnessError } from '@deepseek-ai/dsh-error'
import {
  BlockAssembler,
  CONTEXT_WINDOW_EXCEEDED_CODE,
  createSystemMessage,
  createUserMessage,
  ReasoningEffortId,
  type GenerateOptions,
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

/**
 * Read one review stream: optional reasoning, then text, then a normal stop.
 * @returns the answer's text.
 * @throws {InvalidVerdictError} when the answer stopped for another reason or never finished.
 * @throws the request failure when the stream ends with an error.
 */
async function readAnswer(stream: AsyncIterable<StreamChunk>): Promise<string> {
  const assembler = new BlockAssembler()
  for await (const chunk of stream) {
    assembler.push(chunk)
    if (chunk.type !== 'finish') continue
    switch (chunk.reason.kind) {
      case 'stop':
        return assembler.blocks().flatMap(block => block.type === 'text' ? [block.text] : []).join('')
      case 'error':
      case 'aborted':
        throw new HarnessError(chunk.reason.failure.message, chunk.reason.failure.code)
      default:
        throw new InvalidVerdictError(`the answer stopped early (${chunk.reason.kind})`)
    }
  }
  throw new InvalidVerdictError('the answer ended without finishing')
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
 * Review one response. An invalid answer is retried once with the identical
 * request; every other failure, and a second invalid answer, is a technical failure.
 * Cancellation propagates as a rejection.
 * @param call - route, output budget, cancellation and the reviewed agent.
 * @param request - the rendered review request.
 * @returns the verdict, or the technical failure that prevented one.
 */
export async function review(call: ReviewCall, request: ReviewRequest): Promise<ReviewResult> {
  const { ctx, agent, route, maxOutputTokens, signal } = call
  const routeText = `${route.provider}/${route.model}`
  const system = createSystemMessage(REVIEW_POLICY)
  const estimate = estimateMessage(system) + request.messages.reduce((total, message) =>
    total + estimateMessage(createUserMessage({ content: message.content, source: { kind: 'user' } })), 0)
  for (let attempt = 1; ; attempt++) {
    try {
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
        messages: [...request.messages],
        sessionId: agent.session.id,
        purpose: 'auto-review',
        signal,
      }
      const text = await readAnswer(prepared.stream(options))
      return { kind: 'verdict', calls: parseVerdict(text, request.calls), route, attempts: attempt }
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
