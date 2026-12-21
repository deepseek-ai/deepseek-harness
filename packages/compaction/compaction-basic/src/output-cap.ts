/**
 * Output space of a summary request inside the summary model's context window.
 *
 * The input is an estimate, so part of the room it leaves stays unused: a
 * quarter of the room, at most 32,768 tokens.
 *
 * @module
 */

/** Largest part of the room held back for estimate error. */
const MARGIN_TOKENS = 32_768

/** The margin is one part in this many of the room, up to {@link MARGIN_TOKENS}. */
const MARGIN_ROOM_SHARE = 4

/**
 * Output cap for one summary request.
 * @param maxTokens - configured cap.
 * @param contextWindow - context window of the summary model.
 * @param inputTokens - estimated input of the request.
 * @returns the configured cap, or the room minus its margin when that is smaller; not positive when the input fills the window.
 */
export function fittedOutputCap(maxTokens: number, contextWindow: number, inputTokens: number): number {
  const room = contextWindow - inputTokens
  return Math.min(maxTokens, Math.floor(room - Math.min(MARGIN_TOKENS, room / MARGIN_ROOM_SHARE)))
}

/**
 * Largest input whose {@link fittedOutputCap} still reaches a minimum output.
 * @param minSummaryTokens - smallest acceptable output cap.
 * @param contextWindow - context window of the summary model.
 * @returns the input budget in tokens.
 */
export function inputBudget(minSummaryTokens: number, contextWindow: number): number {
  const room = minSummaryTokens <= MARGIN_TOKENS * (MARGIN_ROOM_SHARE - 1)
    ? Math.ceil(minSummaryTokens * MARGIN_ROOM_SHARE / (MARGIN_ROOM_SHARE - 1))
    : minSummaryTokens + MARGIN_TOKENS
  return contextWindow - room
}
