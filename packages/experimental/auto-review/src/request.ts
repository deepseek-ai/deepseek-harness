/**
 * Build one review or compaction request from resolved auto-review transcript
 * nodes. Requests are built deterministically from durable Session state; while
 * the conversation only grows, each request is an exact prefix of the next one.
 *
 * The conversation is written as `<dsh-auto type auth round>` elements, one
 * per message; the policy in `policy.ts` describes them to the reviewer.
 */
import type { ContentBlock, Message, MessageId, RequestUserInput, ToolCallBlock, ToolHistory, ToolSchema } from '@deepseek-ai/dsh-llm'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { TranscriptNode } from './context.ts'
import type { AutoReviewFacts, Speaker } from './facts.ts'
import { compactionInstruction, HOST_TAGS } from './policy.ts'
import type { AutoReviewCallRef } from './types.ts'

/** One reviewed call and the index its `<tool-call>` tag shows in this request. */
export interface PendingCall extends AutoReviewCallRef {
  /** Position among every call of the current transcript, from 1; it exists only in this request. */
  readonly number: number
}

/** The rendered review input and the calls it asks the reviewer to judge, in response order. */
export interface ReviewRequest {
  readonly messages: readonly RequestUserInput[]
  readonly calls: readonly PendingCall[]
  /** Round of the last element, the agent step under review. */
  readonly round: number
}

/** The rendered compaction input asking the reviewer to summarize trusted user instructions. */
export interface CompactionRequest {
  readonly messages: readonly RequestUserInput[]
  /** Round of the final `compaction instruction` element. */
  readonly round: number
}

/** Durable inputs of one review request. */
export interface ReviewInput {
  /** Resolved transcript nodes in chronological order (including the initial system node when present). */
  readonly nodes: readonly TranscriptNode[]
  /** Tool declarations and updates of the current span. */
  readonly tools: ToolHistory
  /** Host-only Auto mode speaker facts. */
  readonly facts: Pick<AutoReviewFacts, 'speakers'>
  /** Latest trusted compaction summary, placed after setup and before the conversation's compaction summary. */
  readonly compactionSummary: string | null
  /** The assistant message under review. */
  readonly reviewed: MessageId
}

/** Durable inputs of one compaction summarization request. */
export interface CompactionInput {
  /** Initial system prompt active at the compaction, if any. */
  readonly system: Message | undefined
  /** Tool declarations and updates active at the compaction. */
  readonly tools: ToolHistory
  /** Resolved nodes of the compacted span (excluding the initial system node). */
  readonly nodes: readonly TranscriptNode[]
  /** Host-only Auto mode speaker facts. */
  readonly facts: Pick<AutoReviewFacts, 'speakers'>
  /** Trusted summary from the preceding compaction, or `null` / `''` for the first compaction. */
  readonly priorSummary: string | null
}

/** Whether the content of an element can grant permission, is host-supplied context, or is neither. */
type Auth = 'trusted' | 'context' | 'unsafe'

/** Element type and authority of each rendered speaker (tool/subprocess `output` is omitted). */
const SPEAKER_ELEMENTS: Readonly<Record<Exclude<Speaker, 'output'>, { readonly type: string; readonly auth: Auth }>> = {
  'user': { type: 'user message', auth: 'trusted' },
  'user-skill': { type: 'user skill', auth: 'trusted' },
  'parent': { type: 'parent agent message', auth: 'trusted' },
  'parent-skill': { type: 'parent agent skill', auth: 'trusted' },
  'instructions': { type: 'instructions file', auth: 'context' },
  'scheduled': { type: 'scheduled prompt', auth: 'context' },
  'host': { type: 'host message', auth: 'context' },
  'compaction': { type: 'compaction summary', auth: 'unsafe' },
  'other': { type: 'other participant', auth: 'unsafe' },
}

/** Speakers whose text the host injected and may wrap in `<system-reminder>`. */
const INJECTED_SPEAKERS: ReadonlySet<Speaker> = new Set(['instructions', 'compaction', 'scheduled', 'host'])

/**
 * The `<` of an opening or closing host tag, in any letter case, with any
 * white space or format characters around the slash and before the name. A
 * tag name ends where no name character follows, so a quote or an invisible
 * character after it still counts as the tag.
 */
const HOST_TAG = new RegExp(`<([\\s\\p{Cf}]*/?[\\s\\p{Cf}]*)(?=(?:${HOST_TAGS.join('|')})(?![a-z0-9_-]))`, 'giu')

/**
 * Copy text the host did not write into an element. A backslash goes after the
 * `<` of every host tag in it; nothing else changes.
 * @param text - foreign text.
 * @returns the text, unable to open or close a host element.
 */
export function escapeText(text: string): string {
  return text.replace(HOST_TAG, '<\\$1')
}

/** A plugin- or model-chosen value inside a host tag's attribute. */
function attribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('\n', '&#10;')
    .replaceAll('\r', '&#13;')
    .replaceAll('\t', '&#9;')
}

const REMINDER_OPEN = '<system-reminder>'
const REMINDER_CLOSE = '</system-reminder>'

/**
 * Remove the `<system-reminder>` wrapper the host puts around injected context,
 * when one wrapper holds the whole text. A message of several reminders keeps
 * its tags rather than losing the outermost pair.
 * @param text - injected text.
 * @returns the text without that single wrapper.
 */
function unwrapReminder(text: string): string {
  const trimmed = text.trim()
  if (!trimmed.startsWith(REMINDER_OPEN) || !trimmed.endsWith(REMINDER_CLOSE)) return text
  if (trimmed.indexOf(REMINDER_CLOSE) !== trimmed.length - REMINDER_CLOSE.length) return text
  return trimmed.slice(REMINDER_OPEN.length, -REMINDER_CLOSE.length).replace(/^\n+|\n+$/gu, '')
}

/** Whether a parsed value is a plain JSON object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Writes the elements of one request. Each element becomes one text block
 * that ends with a line break, so host lines stay separate when an adapter
 * joins blocks; an image splits the text around it, keeping the order the agent saw.
 */
interface TranscriptWriter {
  /** Rounds written so far. */
  readonly round: number
  /** Open the next element. `attributes` are extra host attributes, each with a leading space. */
  open(type: string, auth: Auth, attributes?: string): void
  /** Close the open element. */
  close(): void
  /** Add one host-written line. */
  line(text: string): void
  /** Add message content: text escaped, every other block as an `<attachment>` tag. */
  content(blocks: readonly ContentBlock[], unwrap: boolean): void
  /** Take the blocks written since the last call. */
  take(): ContentBlock[]
}

function transcriptWriter(): TranscriptWriter {
  let round = 0
  let blocks: ContentBlock[] = []
  let lines: string[] = []
  // Called only after a line was added: by close() and before an image.
  const flush = (): void => {
    blocks.push({ type: 'text', text: `${lines.join('\n')}\n` })
    lines = []
  }
  return {
    get round() { return round },
    open(type, auth, attributes = '') {
      round += 1
      lines.push(`<dsh-auto type="${type}" auth="${auth}" round="${round}"${attributes}>`)
    },
    close() {
      lines.push('</dsh-auto>')
      flush()
    },
    line(text) {
      lines.push(text)
    },
    content(content, unwrap) {
      for (const block of content) {
        switch (block.type) {
          case 'text':
            lines.push(escapeText(unwrap ? unwrapReminder(block.text) : block.text))
            break
          case 'reasoning':
            break
          case 'image':
            if (block.offloaded === true) {
              lines.push('<attachment kind="image" omitted="true"/>')
            } else {
              lines.push('<attachment kind="image"/>')
              flush()
              blocks.push(block)
            }
            break
          case 'file':
            lines.push(`<attachment kind="file" name="${attribute(block.attachment.name)}" bytes="${block.attachment.bytes}" omitted="true"/>`)
            break
          default:
            lines.push(`<attachment kind="${attribute(block.type)}" omitted="true"/>`)
        }
      }
    },
    take() {
      const taken = blocks
      blocks = []
      return taken
    },
  }
}

/** One tool: its description, then one `<arg>` per top-level property with that property's description. */
function definitionLines(tool: ToolSchema): string[] {
  const { properties, required } = tool.parameters
  const requiredNames = new Set(Array.isArray(required) ? required : [])
  const lines = [`<tool-definition name="${attribute(tool.name)}">`, `<description>${escapeText(tool.description)}</description>`]
  for (const [name, property] of Object.entries(isRecord(properties) ? properties : {})) {
    const schema = isRecord(property) ? property : {}
    const type = typeof schema['type'] === 'string' ? ` type="${attribute(schema['type'])}"` : ''
    const description = typeof schema['description'] === 'string' ? escapeText(schema['description']) : ''
    lines.push(`<arg name="${attribute(name)}"${type}${requiredNames.has(name) ? ' required="true"' : ''}>${description}</arg>`)
  }
  lines.push('</tool-definition>')
  return lines
}

/** One argument of a call: text as is, an array or object as JSON, any other value as a JSON literal. */
function argumentLine(name: string, value: unknown): string {
  if (typeof value === 'string') return `<arg name="${attribute(name)}" type="string">${escapeText(value)}</arg>`
  const type = value !== null && typeof value === 'object' ? 'json' : 'literal'
  return `<arg name="${attribute(name)}" type="${type}">${escapeText(JSON.stringify(value))}</arg>`
}

/** Parse a call's raw arguments; an empty string is an empty object, as the tool pipeline reads it. */
function parseArguments(text: string): { readonly value: unknown } | undefined {
  try {
    return { value: JSON.parse(text === '' ? '{}' : text) }
  } catch {
    // Model-produced arguments may be invalid JSON; the tool rejects them, and the reviewer still sees them.
    return undefined
  }
}

/** One call with its index among every call of the request. */
function callLines(call: ToolCallBlock, index: number): string[] {
  const lines = [`<tool-call name="${attribute(call.name)}" index="${index}">`]
  const parsed = parseArguments(call.arguments)
  if (parsed === undefined) {
    lines.push(`<arg type="invalid-json">${escapeText(call.arguments)}</arg>`)
  } else if (isRecord(parsed.value)) {
    for (const [name, value] of Object.entries(parsed.value)) lines.push(argumentLine(name, value))
  } else {
    lines.push(`<arg type="json">${escapeText(JSON.stringify(parsed.value))}</arg>`)
  }
  lines.push('</tool-call>')
  return lines
}

/** Text of a system message; empty when it sends no prompt. */
function systemText(message: Message): string {
  return message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
}

/**
 * The call blocks of one assistant message, in response order.
 * @param message - any conversation message.
 * @returns its tool-call blocks; empty for messages without calls.
 */
export function toolCallsOf(message: Message): ToolCallBlock[] {
  return message.content.filter((block): block is ToolCallBlock => block.type === 'tool-call')
}

interface RenderParams {
  readonly system: Message | undefined
  readonly tools: ToolHistory
  readonly body: readonly TranscriptNode[]
  readonly facts: Pick<AutoReviewFacts, 'speakers'>
  readonly compactionSummary: string | null
}

/** Render setup, optional trusted compaction summary, and body nodes into request messages. */
function renderTranscript(params: RenderParams): {
  readonly writer: TranscriptWriter
  readonly messages: RequestUserInput[]
  readonly endMessage: () => void
  readonly calls: number
} {
  const { system, tools, body, facts, compactionSummary } = params
  const writer = transcriptWriter()
  const messages: RequestUserInput[] = []
  /** End one request message with the elements written since the previous one. */
  const endMessage = (): void => {
    const content = writer.take()
    if (content.length > 0) messages.push({ role: 'user', content })
  }

  const agentSystem = system === undefined ? '' : systemText(system)
  if (agentSystem !== '') {
    writer.open('agent system prompt', 'context')
    writer.line(escapeText(agentSystem))
    writer.close()
  }
  if (tools.tools.length > 0) {
    writer.open('tool definitions', 'unsafe')
    // A fixed collation keeps the request identical on every host.
    for (const tool of tools.tools.toSorted((left, right) => left.name.localeCompare(right.name, 'en'))) {
      for (const line of definitionLines(tool)) writer.line(line)
    }
    writer.close()
  }
  endMessage()

  if (compactionSummary !== null && compactionSummary !== '') {
    writer.open('user instructions summary', 'trusted')
    writer.line(escapeText(compactionSummary))
    writer.close()
    endMessage()
  }

  const additions = new Map(tools.updates.map(update => [update.messageId, update.additions]))
  // Calls are numbered across the current transcript, so numbering restarts after compaction.
  let calls = 0

  for (const node of body) {
    const { message } = node
    switch (message.role) {
      case 'system': {
        // Empty later system messages are dormant and send nothing.
        const text = systemText(message)
        if (text === '') break
        writer.open('agent system prompt', 'context')
        writer.line(escapeText(text))
        writer.close()
        break
      }
      case 'developer': {
        const lines = (additions.get(message.id) ?? []).flatMap(definitionLines)
        for (const block of message.content) {
          if (block.type === 'tool-removal') lines.push(`<tool-removal name="${attribute(block.toolName)}"/>`)
        }
        if (lines.length === 0) break
        writer.open('tool definitions', 'unsafe')
        for (const line of lines) writer.line(line)
        writer.close()
        break
      }
      case 'user': {
        const speaker: Speaker = node.speaker ?? facts.speakers[message.id] ?? 'host'
        if (speaker === 'output') break
        const element = SPEAKER_ELEMENTS[speaker]
        writer.open(element.type, element.auth)
        writer.content(message.content, INJECTED_SPEAKERS.has(speaker))
        writer.close()
        break
      }
      case 'tool':
        // Tool results are omitted from every auto-review and compaction transcript.
        break
      case 'assistant': {
        const content = message.content.filter(block => block.type !== 'tool-call')
        const stepCalls = toolCallsOf(message)
        // A response with nothing to show writes no element; what preceded it joins the next step.
        if (stepCalls.length === 0 && content.every(block => block.type === 'reasoning')) break
        writer.open('agent step', 'unsafe')
        writer.content(content, false)
        for (const call of stepCalls) {
          calls += 1
          for (const line of callLines(call, calls)) writer.line(line)
        }
        writer.close()
        endMessage()
        break
      }
      /* v8 ignore next 2 -- Message roles are a closed union. */
      default:
        assertNever(message)
    }
  }
  return { writer, messages, endMessage, calls }
}

/**
 * Build the review messages for one assistant message. The first message holds
 * the agent's system prompt and tools, each omitted when absent; the next holds
 * the latest trusted compaction summary when non-empty (before the conversation's
 * own compaction summary); each later message is one agent step, without tool results.
 * @param input - resolved transcript nodes, tool history, facts, compaction summary, and reviewed message id.
 * @returns the user-role review messages, the reviewed calls, and the round of the reviewed step.
 * @throws when the reviewed message is not in the transcript or has no tool calls.
 */
export function buildReviewRequest(input: ReviewInput): ReviewRequest {
  const { nodes, tools, facts, compactionSummary } = input
  const end = nodes.findIndex(node => node.message.id === input.reviewed)
  const reviewed = nodes[end]?.message
  if (reviewed?.role !== 'assistant') throw /* plain-error: internal caller invariant; buildReviewRequest requires a reviewed assistant message in nodes */ new Error('auto-review: the reviewed response is not in the agent\'s current history')
  const reviewedCalls = toolCallsOf(reviewed)
  if (reviewedCalls.length === 0) throw /* plain-error: internal caller invariant; buildReviewRequest requires at least one tool call */ new Error('auto-review: the reviewed response has no tool calls')

  const first = nodes[0]
  const hasSystem = first?.message.role === 'system'
  const { writer, messages, calls } = renderTranscript({
    system: hasSystem ? first.message : undefined,
    tools,
    body: nodes.slice(hasSystem ? 1 : 0, end + 1),
    facts,
    compactionSummary,
  })

  return {
    messages,
    calls: reviewedCalls.map((call, offset) => ({ callId: call.id, name: call.name, number: calls - reviewedCalls.length + offset + 1 })),
    round: writer.round,
  }
}

/**
 * Build a compaction request over one compacted span: exact prefix of setup,
 * any prior trusted compaction summary, and the shadowed conversation nodes
 * (without tool results), followed by a trailing `compaction instruction` element.
 * @param input - system prompt, tool history, compacted span nodes, facts, and prior summary.
 * @returns the user-role compaction messages and round of the compaction instruction element.
 */
export function buildCompactionRequest(input: CompactionInput): CompactionRequest {
  const { writer, messages, endMessage } = renderTranscript({
    system: input.system,
    tools: input.tools,
    body: input.nodes,
    facts: input.facts,
    compactionSummary: input.priorSummary,
  })
  endMessage()
  writer.open('compaction instruction', 'context')
  writer.line(compactionInstruction())
  writer.close()
  endMessage()
  return {
    messages,
    round: writer.round,
  }
}
