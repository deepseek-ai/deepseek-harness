/**
 * Recent dialogue and tool steps recorded as text inside a compaction checkpoint.
 *
 * @module @deepseek-ai/dsh-compaction-basic/recent-messages
 */

import type { ContentBlock, Message } from '@deepseek-ai/dsh-llm'
import { assertNever } from '@deepseek-ai/dsh-util-values'

/** User-role sources that carry a person's or an external task's input. */
const DIALOGUE_SOURCE_KINDS: ReadonlySet<string> = new Set([
  'user',
  'user-question-reply',
  'im',
  'agent-message',
  'team-message',
  'goal',
  'schedule',
  'webhook',
])

/** Renders one uploaded file as the handle text a model request sends for it. */
export type FileText = (ref: Extract<ContentBlock, { type: 'file' }>['attachment']) => string

/** A message other than a tool result; a result is recorded with the assistant message that called it. */
type SpokenMessage = Exclude<Message, { role: 'tool' }>

/** Id that ties a tool result to its call. */
type CallId = Extract<Message, { role: 'tool' }>['toolCallId']

/** Text of one user message or tool result; an image leaves only its name, a file its handle text. */
function contentText(content: readonly ContentBlock[], fileText: FileText): string {
  const parts: string[] = []
  for (const block of content) {
    switch (block.type) {
      case 'text':
        parts.push(block.text)
        break
      case 'image':
        if (block.attachment.name === undefined) parts.push('[image]')
        else parts.push(`[image: ${block.attachment.name}]`)
        break
      case 'file':
        parts.push(fileText(block.attachment))
        break
      default:
        // ContentBlockMap is merge-extensible; other blocks are not dialogue text.
        break
    }
  }
  return parts.join('\n').trim()
}

/**
 * The recorded entries of one message; empty when it is not dialogue. An
 * assistant message lists each tool call with its result from `results`, and
 * leaves out a call listed in `failed`.
 */
function messageEntries(
  message: SpokenMessage,
  fileText: FileText,
  results: ReadonlyMap<CallId, string>,
  failed: ReadonlySet<CallId>,
): string[] {
  switch (message.role) {
    case 'user': {
      if (!DIALOGUE_SOURCE_KINDS.has(message.source.kind)) return []
      const text = contentText(message.content, fileText)
      return text.length === 0 ? [] : [`[User] ${text}`]
    }
    case 'assistant': {
      const entries: string[] = []
      const text = message.content
        .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
        .map(block => block.text)
        .join('\n')
        .trim()
      if (text.length > 0) entries.push(`[Assistant] ${text}`)
      for (const block of message.content) {
        if (block.type !== 'tool-call' || failed.has(block.id)) continue
        entries.push(`[Tool call] ${block.name}(${block.arguments})`)
        const result = results.get(block.id)
        if (result !== undefined) entries.push(`[Tool result] ${result}`.trimEnd())
      }
      return entries
    }
    case 'system':
    case 'developer':
      return []
    /* v8 ignore next -- closed-union exhaustiveness guard */
    default:
      return assertNever(message, 'message role')
  }
}

/**
 * Record the newest dialogue and tool steps of a compacted span as text:
 * whole messages from the newest backwards until the next one would exceed
 * the budget. An assistant message and the results of its tool calls are
 * taken or left together. A tool call whose result is an error is left out
 * with that result.
 * @param messages - derived messages of the span in conversation order.
 * @param budgetTokens - most tokens the recorded messages may cost.
 * @param price - token price of one message.
 * @param fileText - renders an uploaded file of a user message or tool result.
 * @returns the recorded messages in conversation order, or `undefined` when none fits.
 */
export function recentMessages(
  messages: readonly Message[],
  budgetTokens: number,
  price: (message: Message) => number,
  fileText: FileText,
): string | undefined {
  const kept: string[] = []
  const results = new Map<CallId, string>()
  const failed = new Set<CallId>()
  let usedTokens = 0
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const message = messages[index]!
    if (message.role === 'tool') {
      if (message.isError === true) failed.add(message.toolCallId)
      else results.set(message.toolCallId, contentText(message.content, fileText))
      continue
    }
    const entries = messageEntries(message, fileText, results, failed)
    if (message.role === 'assistant') {
      // A provider may issue the same call id again in another step.
      results.clear()
      failed.clear()
    }
    if (entries.length === 0) continue
    const recorded = entries.join('\n')
    usedTokens += price({ ...message, content: [{ type: 'text', text: recorded }] })
    if (usedTokens > budgetTokens) break
    kept.push(recorded)
  }
  if (kept.length === 0) return undefined
  return kept.reverse().join('\n\n')
}
