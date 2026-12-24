/**
 * Recent dialogue and tool steps recorded as text inside a compaction checkpoint.
 *
 * @module @deepseek-ai/dsh-compaction-basic/recent-messages
 */

import type { ContentBlock, Message, ToolResultMessage } from '@deepseek-ai/dsh-llm'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { ToolResultLimits } from './types.ts'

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
 * `text` with its middle replaced by the count of omitted characters when it
 * holds more than `limits.thresholdChars` Unicode code points.
 */
function cutMiddle(text: string, limits: ToolResultLimits): string {
  if (text.length <= limits.thresholdChars) return text
  const points = Array.from(text)
  if (points.length <= limits.thresholdChars) return text
  const head = points.slice(0, limits.headChars).join('')
  const tail = points.slice(points.length - limits.tailChars).join('')
  return `${head}\n[... ${points.length - limits.headChars - limits.tailChars} characters omitted ...]\n${tail}`
}

/**
 * The recorded entries of one message; empty when it is not dialogue. An
 * assistant message lists each tool call with its result from `results`, and
 * leaves out a call whose result is an error unless `failedToolCalls`.
 */
function messageEntries(
  message: SpokenMessage,
  fileText: FileText,
  limits: ToolResultLimits,
  results: ReadonlyMap<CallId, ToolResultMessage>,
  failedToolCalls: boolean,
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
        if (block.type !== 'tool-call') continue
        const result = results.get(block.id)
        const failed = result?.isError === true
        if (failed && !failedToolCalls) continue
        entries.push(`[Tool call] ${block.name}(${cutMiddle(block.arguments, limits)})`)
        if (result !== undefined) {
          const label = failed ? '[Tool error]' : '[Tool result]'
          entries.push(`${label} ${cutMiddle(contentText(result.content, fileText), limits)}`.trimEnd())
        }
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
 * with that result unless `failedToolCalls`, which records the result as
 * `[Tool error]`; a long tool argument string or result is cut to `limits`.
 * @param messages - derived messages of the span in conversation order.
 * @param budgetTokens - most tokens the recorded messages may cost.
 * @param price - token price of one message.
 * @param fileText - renders an uploaded file of a user message or tool result.
 * @param limits - character budgets of one tool argument string or tool result.
 * @param failedToolCalls - whether to record tool calls whose result is an error; left out when omitted.
 * @returns the recorded messages in conversation order, or `undefined` when none fits.
 */
export function recentMessages(
  messages: readonly Message[],
  budgetTokens: number,
  price: (message: Message) => number,
  fileText: FileText,
  limits: ToolResultLimits,
  failedToolCalls = false,
): string | undefined {
  const kept: string[] = []
  const results = new Map<CallId, ToolResultMessage>()
  let usedTokens = 0
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const message = messages[index]!
    if (message.role === 'tool') {
      results.set(message.toolCallId, message)
      continue
    }
    const entries = messageEntries(message, fileText, limits, results, failedToolCalls)
    // A provider may issue the same call id again in another step.
    if (message.role === 'assistant') results.clear()
    if (entries.length === 0) continue
    const recorded = entries.join('\n')
    usedTokens += price({ ...message, content: [{ type: 'text', text: recorded }] })
    if (usedTokens > budgetTokens) break
    kept.push(recorded)
  }
  if (kept.length === 0) return undefined
  return kept.reverse().join('\n\n')
}
