/**
 * Output cap of a conversation request inside its model's context window.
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

/** Smallest output cap a request is lowered to. */
const MIN_REQUEST_TOKENS = 1_024

/**
 * Output cap for one conversation request.
 * @param maxTokens - configured cap.
 * @param contextWindow - context window of the request's model.
 * @param inputTokens - estimated input of the request.
 * @returns the configured cap, or the room minus its margin when that is smaller; never below 1,024 tokens unless the configured cap is.
 */
export function fittedRequestCap(maxTokens: number, contextWindow: number, inputTokens: number): number {
  const room = contextWindow - inputTokens
  const fitted = Math.min(maxTokens, Math.floor(room - Math.min(MARGIN_TOKENS, room / MARGIN_ROOM_SHARE)))
  return Math.max(Math.min(MIN_REQUEST_TOKENS, maxTokens), fitted)
}
