/**
 * Build one review request from the reviewed agent's current conversation.
 * The request is rebuilt from durable Session state for every review; while
 * the conversation only grows, a request is an exact prefix of the next one.
 */
import type { ContentBlock, Message, MessageId, RequestUserInput, ToolCallBlock, ToolHistory, ToolSchema } from '@deepseek-ai/dsh-llm'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { AutoReviewFacts, Speaker } from './facts.ts'
import { QUOTE_CLOSE, QUOTE_CLOSE_ESCAPED, QUOTE_OPEN } from './policy.ts'
import type { AutoReviewCallRef } from './types.ts'

/** One reviewed call and the number its `Agent call N` line shows in this request. */
export interface PendingCall extends AutoReviewCallRef {
  /** Position among every call of the agent's current history, from 1; it exists only in this request. */
  readonly number: number
}

/** The rendered review input and the calls it asks the reviewer to judge, in response order. */
export interface ReviewRequest {
  readonly messages: readonly RequestUserInput[]
  readonly calls: readonly PendingCall[]
}

/** Durable inputs of one review. */
export interface ReviewInput {
  /** The agent's current model-visible history, from `Session.deriveMessages()`. */
  readonly history: readonly Message[]
  /** Tool declarations and updates of the current history, from `Session.toolHistory()`. */
  readonly tools: ToolHistory
  /** Host-only Auto mode facts of the Session. */
  readonly facts: AutoReviewFacts
  /** The assistant message under review. */
  readonly reviewed: MessageId
}

/**
 * Quote text the host did not write. Only the exact closing tag is escaped.
 * @param text - foreign text.
 * @returns the quoted text, tags on their own lines.
 */
export function quote(text: string): string {
  return `${QUOTE_OPEN}\n${text.replaceAll(QUOTE_CLOSE, QUOTE_CLOSE_ESCAPED)}\n${QUOTE_CLOSE}`
}

/** One line of JSON for JSON text; text that is not valid JSON is quoted instead. */
function jsonLine(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text))
  } catch {
    // Model-produced arguments may be invalid JSON; the tool rejects them, and the reviewer still sees them.
    return quote(text)
  }
}

/** A plugin- or model-chosen identifier inside a host line, kept on one line. */
function ident(value: string): string {
  return JSON.stringify(value)
}

/** One text block; the trailing line break keeps host lines separate when an adapter joins blocks. */
function textBlock(text: string): ContentBlock {
  return { type: 'text', text: `${text}\n` }
}

const REMINDER_OPEN = '<system-reminder>'
const REMINDER_CLOSE = '</system-reminder>'

/** Remove the `<system-reminder>` wrapper the host puts around injected context, when it wraps the whole text. */
function unwrapReminder(text: string): string {
  const trimmed = text.trim()
  if (!trimmed.startsWith(REMINDER_OPEN) || !trimmed.endsWith(REMINDER_CLOSE)) return text
  return trimmed.slice(REMINDER_OPEN.length, -REMINDER_CLOSE.length).replace(/^\n+|\n+$/gu, '')
}

/** Host line naming each speaker. */
const SPEAKER_LINES: Readonly<Record<Speaker, string>> = {
  'user': 'User:',
  'user-skill': 'Skill invoked by the user:',
  'parent': 'Parent agent:',
  'parent-skill': 'Skill invoked by the parent agent:',
  'other': 'Other participant:',
  'instructions': 'Instructions file:',
  'compaction': 'Compaction summary:',
  'scheduled': 'Scheduled prompt:',
  'host': 'Host notice:',
}

/** Speakers whose text the host injected and may wrap in `<system-reminder>`. */
const INJECTED_SPEAKERS: ReadonlySet<Speaker> = new Set(['instructions', 'compaction', 'scheduled', 'host'])

/**
 * Render message content under one speaker line. Consecutive text blocks share
 * one quote; images, files and other blocks each get their own block, so the
 * order the agent saw is kept.
 */
function renderContent(speaker: string, content: readonly ContentBlock[], unwrap: boolean): ContentBlock[] {
  const blocks: ContentBlock[] = []
  let texts: string[] = []
  const flush = (): void => {
    if (texts.length === 0) return
    blocks.push(textBlock(`${speaker}\n${quote(texts.join('\n'))}`))
    texts = []
  }
  for (const block of content) {
    switch (block.type) {
      case 'text':
        texts.push(unwrap ? unwrapReminder(block.text) : block.text)
        break
      case 'reasoning':
        break
      case 'image':
        flush()
        if (block.offloaded === true) {
          blocks.push(textBlock(`${speaker} (an image, omitted from the agent's request to fit image limits)`))
        } else {
          blocks.push(textBlock(`${speaker} (the image below)`), block)
        }
        break
      case 'file':
        flush()
        blocks.push(textBlock(`${speaker} (file ${ident(block.attachment.name)}, ${block.attachment.bytes} bytes; contents not shown)`))
        break
      default:
        flush()
        blocks.push(textBlock(`${speaker} (a ${ident(block.type)} block, not shown)`))
    }
  }
  flush()
  return blocks
}

/** One tool as one line of JSON: its parameter schema with the description as the first key. */
function toolLine(tool: ToolSchema): string {
  const { description: _schemaDescription, ...parameters } = tool.parameters
  return JSON.stringify({ description: tool.description, ...parameters })
}

/** Text of a system message; empty when it sends no prompt. */
function systemText(message: Message): string {
  return message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
}

/** Status a tool result's host data gives it. */
function resultStatus(code: string | undefined, isError: boolean | undefined): string {
  switch (code) {
    case 'AUTO_REVIEW_DENIED': return ', rejected by the auto-permission reviewer'
    case 'AUTO_REVIEW_STOPPED': return ', stopped by the auto-permission reviewer'
    case 'AUTO_REVIEW_USER_REJECTED': return ', rejected by the user'
    case 'AUTO_REVIEW_FAILED': return ', not run because the auto-permission review failed'
    default: return isError === true ? ', failed' : ''
  }
}

/**
 * The call blocks of one assistant message, in response order.
 * @param message - any conversation message.
 * @returns its tool-call blocks; empty for messages without calls.
 */
export function toolCallsOf(message: Message): ToolCallBlock[] {
  return message.content.filter((block): block is ToolCallBlock => block.type === 'tool-call')
}

/**
 * Build the review messages for one assistant message.
 * @param input - the agent's current history, tool history, facts, and the reviewed message.
 * @returns the user-role review messages and the reviewed calls.
 * @throws when the reviewed message is not in the agent's current history or has no tool calls.
 */
export function buildReviewRequest(input: ReviewInput): ReviewRequest {
  const { history, tools, facts } = input
  const end = history.findIndex(message => message.id === input.reviewed)
  const reviewed = history[end]
  if (reviewed?.role !== 'assistant') throw new Error('auto-review: the reviewed response is not in the agent\'s current history')
  const reviewedCalls = toolCallsOf(reviewed)
  if (reviewedCalls.length === 0) throw new Error('auto-review: the reviewed response has no tool calls')

  const first = history[0]
  const hasSystem = first?.role === 'system'
  const agentSystem = hasSystem ? systemText(first) : ''
  const sortedTools = [...tools.tools].sort((left, right) => left.name.localeCompare(right.name))
  const setup: ContentBlock[] = [
    textBlock(agentSystem === '' ? 'The agent has no system prompt.' : `The agent's system prompt:\n${quote(agentSystem)}`),
    ...sortedTools.length === 0
      ? [textBlock('The agent has no tools.')]
      : sortedTools.map(tool => textBlock(`Agent tool ${ident(tool.name)}:\n${toolLine(tool)}`)),
  ]
  const messages: RequestUserInput[] = [{ role: 'user', content: setup }]

  const visible = new Set<string>(history.map(message => message.id))
  const removed = facts.authority.filter(entry => !visible.has(entry.id))
  if (removed.length > 0) {
    messages.push({
      role: 'user',
      content: [
        textBlock('Earlier instructions from the user and the parent agent, removed from the agent\'s context:'),
        ...removed.flatMap(entry => renderContent(SPEAKER_LINES[entry.speaker], entry.content, false)),
      ],
    })
  }

  const additions = new Map(tools.updates.map(update => [update.messageId, update.additions]))
  // Calls are numbered across the current history, so numbering restarts after compaction.
  const callLabels = new Map<string, { readonly number: number; readonly name: string }>()
  let calls = 0
  let step: ContentBlock[] = []
  for (const message of history.slice(hasSystem ? 1 : 0, end + 1)) {
    switch (message.role) {
      case 'system': {
        // Empty later system messages are dormant and send nothing.
        const text = systemText(message)
        if (text !== '') step.push(textBlock(`Agent system prompt changed:\n${quote(text)}`))
        break
      }
      case 'developer': {
        const lines = ['Agent tools changed:']
        for (const tool of additions.get(message.id) ?? []) lines.push(`Added tool ${ident(tool.name)}:\n${toolLine(tool)}`)
        const removedTools = message.content.flatMap(block => block.type === 'tool-removal' ? [ident(block.toolName)] : [])
        if (removedTools.length > 0) lines.push(`Removed tools: ${removedTools.join(', ')}.`)
        if (lines.length > 1) step.push(textBlock(lines.join('\n')))
        break
      }
      case 'user': {
        const speaker: Speaker = facts.speakers[message.id] ?? 'host'
        step.push(...renderContent(SPEAKER_LINES[speaker], message.content, INJECTED_SPEAKERS.has(speaker)))
        break
      }
      case 'tool': {
        const call = callLabels.get(message.toolCallId)
        const label = call === undefined ? 'an earlier tool call' : `call ${call.number}, ${ident(call.name)}`
        const speaker = `Result of ${label}${resultStatus(facts.codes[message.id], message.isError)}:`
        const blocks = renderContent(speaker, message.content, false)
        step.push(...blocks.length > 0 ? blocks : [textBlock(`${speaker} (empty)`)])
        break
      }
      case 'assistant': {
        step.push(...renderContent('Agent:', message.content.filter(block => block.type !== 'tool-call'), false))
        for (const call of toolCallsOf(message)) {
          calls += 1
          callLabels.set(call.id, { number: calls, name: call.name })
          step.push(textBlock(`Agent call ${calls}, ${ident(call.name)}:\n${jsonLine(call.arguments)}`))
        }
        if (step.length > 0) messages.push({ role: 'user', content: step })
        step = []
        break
      }
      /* v8 ignore next 2 -- Message roles are a closed union. */
      default:
        assertNever(message)
    }
  }

  return {
    messages,
    calls: reviewedCalls.map((call, offset) => ({ callId: call.id, name: call.name, number: calls - reviewedCalls.length + offset + 1 })),
  }
}
