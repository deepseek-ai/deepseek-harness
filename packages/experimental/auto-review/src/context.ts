/**
 * Discardable in-memory runtime cache of session events referenced by
 * `factsProjection`. Live Auto sessions populate it from `session/event`;
 * cold resumes, forks, and historical compaction catch-up backfill missing
 * sequences asynchronously via `Session.readEvents()`.
 */
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { ContentBlock, Message, ToolHistory, ToolSchema } from '@deepseek-ai/dsh-llm'
import { deriveEventMessage, SessionLogOffset, SessionSeq, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import type { ActiveNodeRef, AutoReviewFacts, CompactionBlock, Speaker } from './facts.ts'

/** Failure code raised when a referenced transcript or header event cannot be resolved from the Session log. */
export const MISSING_TRANSCRIPT_EVENT = 'MISSING_TRANSCRIPT_EVENT'

/** One resolved message in a review or compaction transcript. */
export interface TranscriptNode {
  readonly message: Message
  readonly speaker?: Speaker | undefined
}

/** Event types whose payloads are cached for request reconstruction. */
const CACHED_EVENT_TYPES: ReadonlySet<string> = new Set([
  'request/header',
  'system/message',
  'developer/message',
  'user/message',
  'assistant/message',
])

/** Mark depth-first image indexes as offloaded, matching `image/offload` projection semantics. */
function offloadImages(content: readonly ContentBlock[], indexes: readonly number[]): ContentBlock[] {
  let image = 0
  return content.map((block) => {
    if (block.type !== 'image') return block
    const selected = indexes.includes(image)
    image += 1
    return selected ? { ...block, offloaded: true } : block
  })
}

/** Apply any recorded `image/offload` indexes to one derived message. */
function withImageOffloads(message: Message, seq: SessionSeq, imageOffloads: AutoReviewFacts['imageOffloads']): Message {
  const key = String(seq)
  const indexes = Object.hasOwn(imageOffloads, key) ? imageOffloads[key] : undefined
  if (indexes === undefined || indexes.length === 0) return message
  const content = offloadImages(message.content, indexes)
  return { ...message, content }
}

/**
 * Collect every event sequence required to resolve `nodes`, `headerSeqs`, and an optional `systemSeq`.
 * @param nodes - active or compacted node refs.
 * @param headerSeqs - `request/header` sequences in log order.
 * @param systemSeq - optional `system/message` sequence for a compaction span.
 * @returns set of required event sequences.
 */
export function neededSeqsOf(
  nodes: readonly ActiveNodeRef[],
  headerSeqs: readonly SessionSeq[],
  systemSeq: SessionSeq | null = null,
): Set<SessionSeq> {
  const seqs = new Set<SessionSeq>(headerSeqs)
  if (systemSeq !== null) seqs.add(systemSeq)
  for (const node of nodes) {
    seqs.add(node.seq)
    if (node.kind === 'developer' && node.headerSeq !== undefined) seqs.add(node.headerSeq)
  }
  return seqs
}

/** Collect every event sequence still referenced by `facts` (active span + uncovered compaction blocks). */
function retainedSeqsOf(facts: AutoReviewFacts): Set<SessionSeq> {
  const seqs = neededSeqsOf(facts.activeNodes, facts.headerSeqs)
  for (const block of facts.compactions) {
    for (const seq of neededSeqsOf(block.nodes, block.headerSeqs, block.systemSeq)) seqs.add(seq)
  }
  return seqs
}

/**
 * Reconstruct tool definitions and mid-series developer additions/removals from
 * historical `request/header` and `developer/message` events, matching
 * `Session.toolHistory()` for both live turns and historical compaction spans.
 * @param headerSeqs - `request/header` seqs in log order up to the target point.
 * @param nodes - active or compacted node refs whose `developer` entries carry updates.
 * @param events - resolved session events by seq.
 * @returns initial tool definitions and developer-message additions for the span.
 */
export function resolveToolHistory(
  headerSeqs: readonly SessionSeq[],
  nodes: readonly ActiveNodeRef[],
  events: ReadonlyMap<SessionSeq, SessionEvent>,
): ToolHistory {
  const headers = new Map<SessionSeq, readonly ToolSchema[]>()
  let declared = new Map<string, ToolSchema>()
  let active: readonly ToolSchema[] = []
  let available = new Set<string>()
  let baselineSeq: SessionSeq | undefined
  let baselineTools: readonly ToolSchema[] = []
  let updates: Array<{ readonly messageId: Message['id']; readonly additions: readonly ToolSchema[] }> = []

  const devSeqs = new Set<SessionSeq>()
  for (const node of nodes) {
    if (node.kind === 'developer') devSeqs.add(node.seq)
  }
  const ordered = [...new Set([...headerSeqs, ...devSeqs])].toSorted((a, b) => a - b)

  for (const seq of ordered) {
    const event = events.get(seq)
    if (event === undefined) {
      throw new HarnessError(`auto-review: referenced event at seq ${seq} could not be resolved`, MISSING_TRANSCRIPT_EVENT)
    }
    if (event.type === 'request/header') {
      const tools = event.data.header.tools ?? []
      headers.set(event.seq, tools)
      const redeclared = tools.some((tool) => {
        const before = declared.get(tool.name)
        return before !== undefined && JSON.stringify(before) !== JSON.stringify(tool)
      })
      if (baselineSeq === undefined || event.data.reason === 'series' || event.data.startsSeries === true || redeclared) {
        baselineSeq = event.seq
        declared = new Map(tools.map(tool => [tool.name, tool]))
        baselineTools = tools
        updates = []
        available = new Set(tools.map(tool => tool.name))
      }
      active = tools
    } else if (event.type === 'developer/message') {
      const { message, headerSeq } = event.data
      const definitions = headerSeq === undefined ? [] : headers.get(headerSeq)
      const additions = message.content.flatMap((block) => {
        if (block.type !== 'tool-addition') return []
        const tool = definitions?.find(candidate => candidate.name === block.toolName)
        return tool === undefined ? [] : [tool]
      })
      for (const tool of additions) declared.set(tool.name, tool)
      for (const block of message.content) {
        if (block.type === 'tool-addition') available.add(block.toolName)
        else if (block.type === 'tool-removal') available.delete(block.toolName)
      }
      updates.push({ messageId: message.id, additions })
    }
  }

  if (active.length !== available.size || active.some(tool => !available.has(tool.name))) {
    return { tools: active, updates: [] }
  }
  return { tools: baselineTools, updates }
}

/**
 * Resolve lightweight node references into transcript nodes using cached or
 * asynchronously fetched events, applying any recorded `image/offload` state.
 * Fails loudly with {@link MISSING_TRANSCRIPT_EVENT} if any referenced event
 * is absent or produces no message.
 * @param refs - ordered node references.
 * @param events - resolved session events by seq.
 * @param imageOffloads - offloaded image indexes by stringified seq.
 * @returns resolved transcript nodes in order.
 */
export function resolveTranscriptNodes(
  refs: readonly ActiveNodeRef[],
  events: ReadonlyMap<SessionSeq, SessionEvent>,
  imageOffloads: AutoReviewFacts['imageOffloads'],
): TranscriptNode[] {
  const result: TranscriptNode[] = []
  for (const ref of refs) {
    const event = events.get(ref.seq)
    if (event === undefined) {
      throw new HarnessError(`auto-review: transcript event at seq ${ref.seq} could not be resolved`, MISSING_TRANSCRIPT_EVENT)
    }
    const derived = deriveEventMessage(event)
    if (derived === null) {
      throw new HarnessError(
        `auto-review: transcript event at seq ${ref.seq} (${event.type}) produced no message`,
        MISSING_TRANSCRIPT_EVENT,
      )
    }
    const message = withImageOffloads(derived, ref.seq, imageOffloads)
    result.push(ref.kind === 'user' ? { message, speaker: ref.speaker } : { message })
  }
  return result
}

/** Resolved inputs ready to render one compaction block. */
export interface ResolvedCompactionSpan {
  readonly system: Message | undefined
  readonly tools: ToolHistory
  readonly nodes: readonly TranscriptNode[]
}

/**
 * Resolve one uncompacted {@link CompactionBlock} into its system prompt, tool
 * history, and ordered transcript nodes.
 * @param block - the uncompacted block.
 * @param events - resolved session events by seq.
 * @param imageOffloads - offloaded image indexes by stringified seq.
 * @returns resolved inputs for building the compaction request.
 */
export function resolveCompactionSpan(
  block: CompactionBlock,
  events: ReadonlyMap<SessionSeq, SessionEvent>,
  imageOffloads: AutoReviewFacts['imageOffloads'],
): ResolvedCompactionSpan {
  let system: Message | undefined
  if (block.systemSeq !== null) {
    const systemEvent = events.get(block.systemSeq)
    if (systemEvent === undefined) {
      throw new HarnessError(`auto-review: system event at seq ${block.systemSeq} could not be resolved`, MISSING_TRANSCRIPT_EVENT)
    }
    const derived = deriveEventMessage(systemEvent)
    if (derived === null) {
      throw new HarnessError(
        `auto-review: system event at seq ${block.systemSeq} (${systemEvent.type}) produced no message`,
        MISSING_TRANSCRIPT_EVENT,
      )
    }
    system = derived
  }
  const tools = resolveToolHistory(block.headerSeqs, block.nodes, events)
  const nodes = resolveTranscriptNodes(block.nodes, events, imageOffloads)
  return { system, tools, nodes }
}

/**
 * Per-process discardable event payload cache keyed by Session id and seq.
 * Holds no persisted state; any missing seq is fetched explicitly through
 * `Session.readEvents()`.
 */
export class SessionEventCache {
  private readonly sessions = new Map<string, Map<SessionSeq, SessionEvent>>()

  /**
   * Record one live event if its payload is used in request reconstruction.
   * @param sessionId - owning Session id.
   * @param event - newly appended Session event.
   */
  observe(sessionId: string, event: SessionEvent): void {
    if (!CACHED_EVENT_TYPES.has(event.type)) return
    let bucket = this.sessions.get(sessionId)
    if (bucket === undefined) {
      bucket = new Map()
      this.sessions.set(sessionId, bucket)
    }
    bucket.set(event.seq, event)
  }

  /**
   * Drop cached events that `facts` no longer references.
   * @param sessionId - owning Session id.
   * @param facts - current Auto mode projection state.
   */
  prune(sessionId: string, facts: AutoReviewFacts): void {
    const bucket = this.sessions.get(sessionId)
    if (bucket === undefined) return
    const keep = retainedSeqsOf(facts)
    for (const seq of bucket.keys()) {
      if (!keep.has(seq)) bucket.delete(seq)
    }
  }

  /**
   * Remove all cached events for a disposed Session.
   * @param sessionId - disposed Session id.
   */
  delete(sessionId: string): void {
    this.sessions.delete(sessionId)
  }

  /** Remove all cached events across every Session. */
  clear(): void {
    this.sessions.clear()
  }

  /**
   * Ensure every sequence in `needed` is present in the in-memory cache for
   * `session`, reading any missing span asynchronously via `session.readEvents()`.
   * @param session - target Session.
   * @param needed - event sequences required to build a request.
   * @returns a map containing every available requested event.
   */
  async resolve(session: Session, needed: ReadonlySet<SessionSeq>): Promise<ReadonlyMap<SessionSeq, SessionEvent>> {
    let bucket = this.sessions.get(session.id)
    if (bucket === undefined) {
      bucket = new Map()
      this.sessions.set(session.id, bucket)
    }
    let minMissing = Number.POSITIVE_INFINITY
    let maxMissing = -1
    for (const seq of needed) {
      if (bucket.has(seq)) continue
      if (seq < minMissing) minMissing = seq
      if (seq > maxMissing) maxMissing = seq
    }
    if (maxMissing >= 0) {
      const fetched = await session.readEvents(SessionLogOffset(minMissing), SessionLogOffset(maxMissing + 1))
      for (const event of fetched) {
        if (needed.has(event.seq)) bucket.set(event.seq, event)
      }
    }
    return bucket
  }
}
