/**
 * Send one auto-review compaction request to the review model and extract the
 * trusted `<user-instructions>` summary. Reuses the review exchange loop,
 * system prompt, and verdict tool.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { AuxiliarySelection } from '@deepseek-ai/dsh-auxiliary-model'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { createToolResultMessage, type RequestMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { USER_INSTRUCTIONS_CLOSE, USER_INSTRUCTIONS_OPEN, type JudgingRules } from './policy.ts'
import { escapeText, type CompactionRequest } from './request.ts'
import { runReviewExchange, type Answer } from './review.ts'
import type { AutoReviewFailure, AutoReviewRoute } from './types.ts'

/** Failure code for a compaction answer that is not a valid `<user-instructions>` summary. */
export const INVALID_COMPACTION = 'INVALID_COMPACTION'

/** The reviewer answered a compaction request without a valid `<user-instructions>` summary. */
export class InvalidCompactionError extends HarnessError {
  /** @param message - what was wrong with the answer. */
  constructor(message: string) {
    super(message, INVALID_COMPACTION)
    this.name = 'InvalidCompactionError'
  }
}

/** Result of one auto-review compaction call. */
export type CompactResult =
  | {
    readonly kind: 'summary'
    readonly summary: string
    readonly route: AutoReviewRoute
    readonly attempts: number
  }
  | { readonly kind: 'failed'; readonly failure: AutoReviewFailure }

/** Inputs of one auto-review compaction call besides the rendered request. */
export interface CompactCall {
  readonly ctx: Context
  readonly sessionId: SessionId
  readonly selection: AuxiliarySelection
  readonly judgingRules: JudgingRules
  readonly signal: AbortSignal
}

/**
 * Extract the trimmed summary text between `<user-instructions>` and
 * `</user-instructions>`, rejecting tool calls and empty summaries.
 * @param answer - complete assistant answer.
 * @returns non-empty summary text.
 * @throws {InvalidCompactionError} when the answer called a tool or lacks a non-empty summary block.
 */
export function parseCompactionSummary(answer: Answer): string {
  if (answer.toolCalls.length > 0) {
    throw new InvalidCompactionError('do not call any tool during compaction; output the summary text only')
  }
  const open = answer.text.indexOf(USER_INSTRUCTIONS_OPEN)
  if (open < 0) {
    throw new InvalidCompactionError(`the answer must wrap the summary in ${USER_INSTRUCTIONS_OPEN}...${USER_INSTRUCTIONS_CLOSE}`)
  }
  const start = open + USER_INSTRUCTIONS_OPEN.length
  if (answer.text.indexOf(USER_INSTRUCTIONS_OPEN, start) >= 0) {
    throw new InvalidCompactionError(`the answer must contain only one ${USER_INSTRUCTIONS_OPEN} block`)
  }
  const close = answer.text.indexOf(USER_INSTRUCTIONS_CLOSE, start)
  if (close < 0) {
    throw new InvalidCompactionError(`the answer is missing the closing ${USER_INSTRUCTIONS_CLOSE} tag`)
  }
  if (answer.text.indexOf(USER_INSTRUCTIONS_CLOSE) !== close || answer.text.lastIndexOf(USER_INSTRUCTIONS_CLOSE) !== close) {
    throw new InvalidCompactionError(`the answer must contain only one ${USER_INSTRUCTIONS_CLOSE} tag`)
  }
  const summary = answer.text.slice(start, close).trim()
  if (summary.length === 0) {
    throw new InvalidCompactionError(`the ${USER_INSTRUCTIONS_OPEN} summary is empty`)
  }
  return summary
}

/** Correction messages appended after a complete compaction answer that failed validation. */
function correctionOf(answer: Answer, error: InvalidCompactionError, request: CompactionRequest): RequestMessage[] {
  const results = answer.toolCalls.map(call => createToolResultMessage({
    callId: call.id,
    content: [{ type: 'text', text: 'Not run. This is a compaction request with no pending tool calls; do not call any tool.' }],
    isError: true,
  }))
  const text = `<dsh-auto type="review feedback" auth="context" round="${request.round + 1}">\n`
    + `Your previous compaction answer could not be used: ${escapeText(error.message)}. `
    + `Do not call any tool. Output only the summary wrapped in ${USER_INSTRUCTIONS_OPEN} and ${USER_INSTRUCTIONS_CLOSE}.\n`
    + '</dsh-auto>\n'
  return [answer.message, ...results, { role: 'user', content: [{ type: 'text', text }] }]
}

/**
 * Summarize one uncompacted span into trusted user instructions, retrying at
 * most once like {@link review}.
 * @param call - model selection, judging rules, session id, and cancellation signal.
 * @param request - rendered compaction transcript ending with `compaction instruction`.
 * @returns extracted summary, or a technical failure.
 */
export async function compactContext(call: CompactCall, request: CompactionRequest): Promise<CompactResult> {
  const outcome = await runReviewExchange({
    ctx: call.ctx,
    sessionId: call.sessionId,
    selection: call.selection,
    judgingRules: call.judgingRules,
    signal: call.signal,
    messages: request.messages,
    createInvalidError: message => new InvalidCompactionError(message),
    isInvalidError: (error): error is InvalidCompactionError => error instanceof InvalidCompactionError,
    parse: parseCompactionSummary,
    correction: (answer, error) => correctionOf(answer, error, request),
  })
  return outcome.kind === 'ok'
    ? { kind: 'summary', summary: outcome.value, route: outcome.route, attempts: outcome.attempts }
    : outcome
}
