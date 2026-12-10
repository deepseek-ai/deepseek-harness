/**
 * Recent user and assistant dialogue quoted verbatim inside a compaction checkpoint.
 *
 * @module @deepseek-ai/dsh-compaction-basic/recent-messages
 */

import type { ContentBlock, Message } from '@deepseek-ai/dsh-llm'
import { assertNever } from '@deepseek-ai/dsh-util-values'

/** User-role sources that carry a person's or an external task's input. */
const DIALOGUE_SOURCE_KINDS: ReadonlySet<string> = new Set([
  'user',
  'user-question-reply',
  'action-cards',
  'im',
  'agent-message',
  'team-message',
  'goal',
  'schedule',
  'webhook',
])

/** Renders one uploaded file as the handle text a model request sends for it. */
export type FileText = (ref: Extract<ContentBlock, { type: 'file' }>['attachment']) => string

/** Text of one user message; an image leaves only its name, a file its handle text. */
function userText(content: readonly ContentBlock[], fileText: FileText): string {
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

/** The quoted form of one message, or `undefined` when it is not dialogue. */
function dialogueEntry(message: Message, fileText: FileText): string | undefined {
  switch (message.role) {
    case 'user': {
      if (!DIALOGUE_SOURCE_KINDS.has(message.source.kind)) return undefined
      const text = userText(message.content, fileText)
      if (text.length === 0) return undefined
      return `[User] ${text}`
    }
    case 'assistant': {
      const text = message.content
        .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
        .map(block => block.text)
        .join('\n')
        .trim()
      if (text.length === 0) return undefined
      return `[Assistant] ${text}`
    }
    case 'system':
    case 'developer':
    case 'tool':
      return undefined
    /* v8 ignore next -- closed-union exhaustiveness guard */
    default:
      return assertNever(message, 'message role')
  }
}

/**
 * Quote the newest dialogue of a compacted span: whole messages from the
 * newest backwards until the next one would exceed the budget.
 * @param messages - derived messages of the span in conversation order.
 * @param budgetTokens - most tokens the quoted dialogue may cost.
 * @param price - token price of one message.
 * @param fileText - renders an uploaded file of a quoted user message.
 * @returns the quoted dialogue in conversation order, or `undefined` when none fits.
 */
export function recentMessages(
  messages: readonly Message[],
  budgetTokens: number,
  price: (message: Message) => number,
  fileText: FileText,
): string | undefined {
  const entries: string[] = []
  let usedTokens = 0
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const message = messages[index]!
    const entry = dialogueEntry(message, fileText)
    if (entry === undefined) continue
    usedTokens += price({ ...message, content: [{ type: 'text', text: entry }] })
    if (usedTokens > budgetTokens) break
    entries.push(entry)
  }
  if (entries.length === 0) return undefined
  return entries.reverse().join('\n\n')
}
