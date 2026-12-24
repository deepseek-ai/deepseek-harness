/**
 * Output cap fitting for an LLM request inside its model's context window.
 *
 * The input is an estimate, so part of the room it leaves stays unused: a
 * quarter of the room, at most 32,768 tokens.
 *
 * @module
 */

import type { ContentBlock, GenerateOptions, Message } from './types.ts'

/** Fixed text-density estimate used when pricing a request's input. */
const CHARS_PER_TOKEN = 4

/** Per-block structural overhead for JSON framing and type tags. */
const BLOCK_OVERHEAD = 4

/** Role-field framing overhead added to every priced message. */
const ROLE_OVERHEAD = 4

/** Largest part of the room held back for estimate error. */
const MARGIN_TOKENS = 32_768

/** The margin is one part in this many of the room, up to {@link MARGIN_TOKENS}. */
const MARGIN_ROOM_SHARE = 4

/** Smallest output cap a request is lowered to. */
const MIN_REQUEST_TOKENS = 1_024

/* jscpd:ignore-start -- same heuristic as dsh-token-meter's estimate.ts; that package depends on this one */
/** Price content blocks under the fixed density heuristic. */
function estimateContent(blocks: readonly ContentBlock[]): number {
  let tokens = 0
  for (const block of blocks) {
    switch (block.type) {
      case 'text':
      case 'reasoning':
        tokens += Math.ceil(block.text.length / CHARS_PER_TOKEN) + BLOCK_OVERHEAD
        break
      case 'tool-call':
        tokens += Math.ceil(block.name.length / CHARS_PER_TOKEN)
          + Math.ceil(block.arguments.length / CHARS_PER_TOKEN)
          + BLOCK_OVERHEAD
        break
      case 'image': {
        const { offloaded: _offloaded, ...reference } = block as ContentBlock & { offloaded?: unknown }
        tokens += BLOCK_OVERHEAD + Math.ceil(JSON.stringify(reference).length / CHARS_PER_TOKEN)
        break
      }
      default:
        tokens += BLOCK_OVERHEAD + Math.ceil(JSON.stringify(block).length / CHARS_PER_TOKEN)
    }
  }
  return tokens
}

/** Price a system-role message as plain text with blank-line separators and role framing. */
function estimateSystemMessage(message: Message): number {
  let characters = 0
  for (const block of message.content) {
    const text = block.type === 'text' ? block.text.trim() : JSON.stringify(block)
    if (text.length === 0) continue
    if (characters > 0) characters += 2
    characters += text.length
  }
  return characters === 0 ? 0 : Math.ceil(characters / CHARS_PER_TOKEN) + ROLE_OVERHEAD
}
/* jscpd:ignore-end */

/**
 * Heuristically estimate the input tokens of a request from its system prompt,
 * messages, and tool schemas.
 * @param options - request fields contributing to prompt input.
 * @returns estimated input token count.
 */
export function estimateRequestInputTokens(
  options: Pick<GenerateOptions, 'system' | 'messages' | 'tools'>,
): number {
  let tokens = 0
  if (options.system !== undefined && options.system.length > 0) {
    tokens += Math.ceil(options.system.length / CHARS_PER_TOKEN) + ROLE_OVERHEAD
  }
  for (const message of options.messages) {
    if (message.role === 'system') {
      tokens += estimateSystemMessage(message)
    } else {
      tokens += estimateContent(message.content) + ROLE_OVERHEAD
    }
  }
  if (options.tools !== undefined && options.tools.length > 0) {
    tokens += Math.ceil(JSON.stringify(options.tools).length / CHARS_PER_TOKEN) + BLOCK_OVERHEAD
  }
  return tokens
}

/**
 * Output cap for one request.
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

/**
 * Compute the output cap for one request inside its model's context window.
 * @param options - request fields (`system`, `messages`, `tools`, `maxTokens`).
 * @param contextWindow - context window of the request's model, if known.
 * @returns the fitted cap, or `options.maxTokens` unchanged when `maxTokens` or `contextWindow` is absent.
 */
export function fitOutputCap(
  options: Pick<GenerateOptions, 'system' | 'messages' | 'tools' | 'maxTokens'>,
  contextWindow: number | undefined,
): number | undefined {
  const configured = options.maxTokens
  if (configured === undefined || contextWindow === undefined) return configured
  return fittedRequestCap(configured, contextWindow, estimateRequestInputTokens(options))
}
