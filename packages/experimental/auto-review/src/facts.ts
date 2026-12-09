/**
 * Session projections owned by Auto mode: host-only lightweight references and
 * compaction/fallback state the request builder and gate need, and the
 * client-visible record of every review.
 */
import { z } from 'zod'
import { MessageId, ToolCallId, type ContentBlock, type MessageSource } from '@deepseek-ai/dsh-llm'
import { SessionLogOffset, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-compaction-image-offload/projection'
import type {} from '@deepseek-ai/dsh-subagent'
import type {
  AutoReviewCompactionRecord,
  AutoReviewContextFallbackRecord,
  AutoReviewRecord,
  AutoReviewView,
} from './types.ts'

/**
 * Who wrote one user-role message, from host data only. Persons are `user`,
 * `parent`, and `other`; a skill invocation inherits the person whose message
 * holds its `/name` gesture; `output` is tool or subprocess output the host
 * delivered outside a tool result; the remaining speakers are host-written context.
 */
export type Speaker =
  | 'user'
  | 'user-skill'
  | 'parent'
  | 'parent-skill'
  | 'other'
  | 'output'
  | 'instructions'
  | 'compaction'
  | 'scheduled'
  | 'host'

/**
 * Speakers whose messages carry `auth="trusted"` and can grant or change
 * permissions. A compaction block with no trusted speaker carries the previous
 * summary forward without calling the review model.
 */
export const TRUSTED_SPEAKERS: ReadonlySet<Speaker> = new Set(['user', 'user-skill', 'parent', 'parent-skill'])

/**
 * Speakers whose message ends a rejection streak: the persons who can change
 * what is allowed. `other` also covers settling children, hooks and webhooks,
 * so it ends none.
 */
export const PERSON_SPEAKERS: ReadonlySet<Speaker> = new Set(['user', 'parent'])

type Person = 'user' | 'parent' | 'other'

/** Authority order of persons; a skill several persons named in one batch takes the lowest. */
const PERSON_RANK: Readonly<Record<Person, number>> = { other: 0, parent: 1, user: 2 }

/**
 * A `/name` skill gesture, as `@deepseek-ai/dsh-tool-skill` matches it in the
 * text blocks of `source.kind === 'user'` messages; keep the two in sync.
 */
const SKILL_GESTURE = /(^|\s)\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)/g

const speakerSchema = z.enum(['user', 'user-skill', 'parent', 'parent-skill', 'other', 'output', 'instructions', 'compaction', 'scheduled', 'host'])
const messageIdSchema = z.string().min(1).transform(MessageId)
const logOffsetSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).transform(SessionLogOffset)
const seqSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).transform(SessionSeq)

const activeNodeRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('system'), seq: seqSchema }).strict(),
  z.object({ kind: z.literal('developer'), seq: seqSchema, headerSeq: seqSchema.optional() }).strict(),
  z.object({ kind: z.literal('user'), seq: seqSchema, id: messageIdSchema, speaker: speakerSchema }).strict(),
  z.object({ kind: z.literal('assistant'), seq: seqSchema, id: messageIdSchema }).strict(),
  z.object({ kind: z.literal('tool'), seq: seqSchema, id: messageIdSchema }).strict(),
  z.object({ kind: z.literal('cleared'), seq: seqSchema }).strict(),
])

/** Lightweight reference to one message or clearing marker in the active auto-review context. */
export type ActiveNodeRef = z.infer<typeof activeNodeRefSchema>

const compactionBlockSchema = z.object({
  compactionId: z.string().min(1),
  prevCompactionId: z.string().min(1).nullable(),
  summarySeq: seqSchema,
  headerSeqs: z.array(seqSchema),
  systemSeq: seqSchema.nullable(),
  nodes: z.array(activeNodeRefSchema),
  hasTrusted: z.boolean(),
}).strict()

/** One main compaction's shadowed span, kept by seq references until covered by an auto-review compaction. */
export type CompactionBlock = z.infer<typeof compactionBlockSchema>

const pendingCompactionSchema = z.object({
  compactionId: z.string().min(1),
  summarySeq: seqSchema,
  shadowedSeqs: z.array(seqSchema),
}).strict()

const reviewCompactionEntrySchema = z.object({
  prevCompactionId: z.string().min(1).nullable(),
  summary: z.string(),
}).strict()

const coveredCompactionSchema = z.object({
  compactionId: z.string().min(1),
  summary: z.string(),
}).strict()

const factsStateSchema = z.object({
  /** Fork-inherited prefix length; a creation prompt at or after it belongs to this Session. */
  inheritedEventCount: logOffsetSchema,
  /** Whether this Session is a subagent child with a recorded direct parent. */
  child: z.boolean(),
  /** Direct parent Session id of a child. */
  parentSession: z.string().nullable(),
  /** A `subagent/descriptor` was seen and its creation prompt has not arrived yet. */
  awaitingCreationPrompt: z.boolean(),
  /** This child's own creation prompt was seen. */
  ownCreationSeen: z.boolean(),
  /**
   * Skill names gestured in the current run of `user/message` events, by the
   * lowest-authority person who named each. The skill listener appends a
   * step's claimed prompts and its skill texts as one run; any other event ends it.
   */
  gestures: z.record(z.string(), z.enum(['user', 'parent', 'other'])),
  /** Speaker of every user-role message whose speaker is not `host`, by message id. */
  speakers: z.record(z.string(), speakerSchema),
  /** Auto mode error codes of tool results, by tool-result message id. */
  codes: z.record(z.string(), z.string()),
  /** Sequence numbers of `request/header` events in the current series, in log order. */
  headerSeqs: z.array(seqSchema),
  /** Ordered lightweight references to active messages and clearing markers in the auto-review view. */
  activeNodes: z.array(activeNodeRefSchema),
  /** Unpaired `compaction/summary` awaiting its immediately following replacement `user/message`. */
  pendingCompaction: pendingCompactionSchema.nullable(),
  /** Latest contiguous covered auto-review compaction in the blockchain, or `null` before any is covered. */
  coveredCompaction: coveredCompactionSchema.nullable(),
  /** Ordered uncovered main compactions awaiting a matching `plugin:auto-review/compaction`. */
  compactions: z.array(compactionBlockSchema),
  /** Out-of-order or unmatched `plugin:auto-review/compaction` entries keyed by `compactionId`. */
  reviewCompactions: z.record(z.string(), reviewCompactionEntrySchema),
  /** Offloaded depth-first image indexes keyed by stringified `SessionSeq`, for referenced nodes only. */
  imageOffloads: z.record(z.string(), z.array(z.number().int().nonnegative())),
})

/** Host-only Auto mode facts and lightweight context references of one Session. */
export type AutoReviewFacts = z.infer<typeof factsStateSchema>

const routeSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  reasoningEffort: z.string().min(1).optional(),
}).strict()

/** Validates one `plugin:auto-review/compaction` record. */
export const compactionRecordSchema: z.ZodType<AutoReviewCompactionRecord> = z.object({
  compactionId: z.string().min(1),
  prevCompactionId: z.string().min(1).nullable(),
  summary: z.string(),
  route: routeSchema.optional(),
  attempts: z.number().int().nonnegative(),
}).strict()

/** Validates one `plugin:auto-review/context-fallback` record. */
export const contextFallbackRecordSchema: z.ZodType<AutoReviewContextFallbackRecord> = z.object({
  route: routeSchema,
}).strict()

/** A browser-submitted prompt carries an `rpcId`; a child's creation prompt does not. */
function isPlainUserPrompt(source: MessageSource): boolean {
  return source.kind === 'user' && typeof (source as { readonly rpcId?: unknown }).rpcId !== 'string'
}

/** Whether a user-written source names a caller other than the owner. */
function hasForeignPrincipal(source: MessageSource): boolean {
  return (source as { readonly principal?: unknown }).principal !== undefined
}

/** Owner-written sources that are the user speaking, unless attributed elsewhere. */
const USER_SOURCES: ReadonlySet<string> = new Set(['user', 'retry', 'user-question-reply'])

/**
 * Sources that carry text written by someone other than the user, the parent
 * agent or the host: a settling child's output, another Session's transcript, a
 * peer agent, inputs from outside the harness, and what a hook program printed.
 */
const FOREIGN_SOURCES: ReadonlySet<string> = new Set([
  'subagent-settled', 'session-reference', 'team-message', 'im', 'webhook', 'hooks-claude-code', 'hooks-codex',
])

/**
 * Sources that deliver tool or subprocess output as a user-role message: the
 * deferred results of calls a program made, and the output of a finished
 * background job. The host notices these sources also write count as output.
 */
const OUTPUT_SOURCES: ReadonlySet<string> = new Set(['ptc-mode', 'tool-jobs'])

/** Record the skills `content` gestures, keeping the lowest-authority person per name. */
function addGestures(gestures: AutoReviewFacts['gestures'], content: readonly ContentBlock[], person: Person): AutoReviewFacts['gestures'] {
  let next = gestures
  for (const block of content) {
    if (block.type !== 'text') continue
    for (const match of block.text.matchAll(SKILL_GESTURE)) {
      const name = match[2]
      /* v8 ignore next -- the name group is not optional, so every match captures it. */
      if (name === undefined) continue
      const current = Object.hasOwn(next, name) ? next[name] : undefined
      if (current !== undefined && PERSON_RANK[current] <= PERSON_RANK[person]) continue
      next = { ...next, [name]: person }
    }
  }
  return next
}

/** Collect every message seq referenced by `activeNodes` and any uncovered compaction block. */
function referencedMessageSeqs(activeNodes: readonly ActiveNodeRef[], compactions: readonly CompactionBlock[]): Set<number> {
  const seqs = new Set<number>()
  for (const node of activeNodes) {
    if (node.kind !== 'cleared') seqs.add(node.seq)
  }
  for (const block of compactions) {
    if (block.systemSeq !== null) seqs.add(block.systemSeq)
    for (const node of block.nodes) {
      if (node.kind !== 'cleared') seqs.add(node.seq)
    }
  }
  return seqs
}

/** Retain only `imageOffloads` entries whose seq is still referenced by active or uncovered nodes. */
function pruneImageOffloads(
  imageOffloads: AutoReviewFacts['imageOffloads'],
  activeNodes: readonly ActiveNodeRef[],
  compactions: readonly CompactionBlock[],
): AutoReviewFacts['imageOffloads'] {
  const entries = Object.entries(imageOffloads)
  if (entries.length === 0) return imageOffloads
  const keep = referencedMessageSeqs(activeNodes, compactions)
  let changed = false
  const next: Record<string, number[]> = {}
  for (const [key, value] of entries) {
    if (keep.has(Number(key))) next[key] = value
    else changed = true
  }
  return changed ? next : imageOffloads
}

/**
 * Advance `coveredCompaction` across any contiguous covered prefix of
 * `compactions`, dropping covered blocks and their superseded summaries so
 * persisted state stays O(1) across long compaction chains.
 */
function pruneCoveredCompactions(state: AutoReviewFacts): AutoReviewFacts {
  if (state.compactions.length === 0) return state
  let covered = state.coveredCompaction
  let matched = 0
  const matchedIds = new Set<string>()
  for (const block of state.compactions) {
    const entry = Object.hasOwn(state.reviewCompactions, block.compactionId)
      ? state.reviewCompactions[block.compactionId]
      : undefined
    const expectedPrev = covered?.compactionId ?? null
    if (entry === undefined || entry.prevCompactionId !== expectedPrev) break
    covered = { compactionId: block.compactionId, summary: entry.summary }
    matchedIds.add(block.compactionId)
    matched += 1
  }
  if (matched === 0) return state
  const compactions = state.compactions.slice(matched)
  const reviewCompactions: Record<string, { prevCompactionId: string | null; summary: string }> = {}
  for (const [id, entry] of Object.entries(state.reviewCompactions)) {
    if (!matchedIds.has(id)) reviewCompactions[id] = entry
  }
  return {
    ...state,
    coveredCompaction: covered,
    compactions,
    reviewCompactions,
    imageOffloads: pruneImageOffloads(state.imageOffloads, state.activeNodes, compactions),
  }
}

/** Message-producing surface event union handled by `applySurfaceNode`. */
type MessageSurfaceEvent = SessionEvent<'system/message' | 'developer/message' | 'user/message' | 'assistant/message' | 'tool/result'>

/** Apply an ordinary surface append or in-place replacement to `activeNodes`. */
function applySurfaceNode(
  nodes: readonly ActiveNodeRef[],
  event: MessageSurfaceEvent,
  ref: ActiveNodeRef,
): ActiveNodeRef[] {
  if (event.surfaceOp === 'append') return [...nodes, ref]
  const { startSeq, endSeq } = event.surfaceOp
  const startIdx = nodes.findIndex(node => node.kind !== 'cleared' && node.seq === startSeq)
  const endIdx = nodes.findIndex(node => node.kind !== 'cleared' && node.seq === endSeq)
  // A replacement targeting a node already purged by context-fallback stays purged.
  if (startIdx < 0 || endIdx < startIdx) return [...nodes]
  return [...nodes.slice(0, startIdx), ref, ...nodes.slice(endIdx + 1)]
}

/** Drop any `cleared` marker that has no preceding assistant step left in `nodes`. */
function dropLeadingCleared(nodes: readonly ActiveNodeRef[]): ActiveNodeRef[] {
  let sawAssistant = false
  return nodes.filter((node) => {
    if (node.kind === 'assistant') {
      sawAssistant = true
      return true
    }
    return node.kind !== 'cleared' || sawAssistant
  })
}

/** Read a `compaction/summary` payload without depending on `@deepseek-ai/dsh-compaction`. */
function compactionSummaryData(
  event: SessionEvent,
): { readonly compactionId: string; readonly shadowedSeqs: readonly SessionSeq[] } | undefined {
  const raw: { readonly type: string; readonly data: unknown } = event
  if (raw.type !== 'compaction/summary' || typeof raw.data !== 'object' || raw.data === null) return undefined
  const record = raw.data as { readonly compactionId?: unknown; readonly shadowedSeqs?: unknown }
  if (typeof record.compactionId !== 'string' || record.compactionId.length === 0 || !Array.isArray(record.shadowedSeqs)) return undefined
  const shadowedSeqs: SessionSeq[] = []
  for (const seq of record.shadowedSeqs) {
    if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 0) return undefined
    shadowedSeqs.push(SessionSeq(seq))
  }
  return { compactionId: record.compactionId, shadowedSeqs }
}

/** Partition `activeNodes` for a compaction checkpoint replacement, creating one blockchain block. */
function applyCompactionReplacement(
  state: AutoReviewFacts,
  event: SessionEvent<'user/message'>,
  surfaceOp: { readonly op: 'replace'; readonly startSeq: SessionSeq; readonly endSeq: SessionSeq },
  checkpointRef: Extract<ActiveNodeRef, { kind: 'user' }>,
): AutoReviewFacts {
  const source = event.data.source as { readonly compactionId?: unknown }
  const compactionId = state.pendingCompaction?.compactionId
    ?? (typeof source.compactionId === 'string' && source.compactionId.length > 0 ? source.compactionId : `seq-${event.seq}`)
  const summarySeq = state.pendingCompaction?.summarySeq ?? event.seq

  const shadowedSet = new Set<number>()
  if (state.pendingCompaction !== null) {
    for (const seq of state.pendingCompaction.shadowedSeqs) shadowedSet.add(seq)
  } else {
    const startIdx = state.activeNodes.findIndex(node => node.kind !== 'cleared' && node.seq === surfaceOp.startSeq)
    const endIdx = state.activeNodes.findIndex(node => node.kind !== 'cleared' && node.seq === surfaceOp.endSeq)
    if (startIdx >= 0 && endIdx >= startIdx) {
      for (const node of state.activeNodes.slice(startIdx, endIdx + 1)) {
        if (node.kind !== 'cleared') shadowedSet.add(node.seq)
      }
    }
  }

  let insertAt = -1
  let lastShadowedIdx = -1
  for (const [i, node] of state.activeNodes.entries()) {
    if (node.kind !== 'cleared' && shadowedSet.has(node.seq)) {
      if (insertAt < 0) insertAt = i
      lastShadowedIdx = i
    }
  }
  if (insertAt < 0) insertAt = state.activeNodes[0]?.kind === 'system' ? 1 : 0

  const shadowedNodes: ActiveNodeRef[] = []
  const remaining: ActiveNodeRef[] = []
  let inserted = false
  for (const [i, node] of state.activeNodes.entries()) {
    if (i === insertAt && !inserted) {
      remaining.push(checkpointRef)
      inserted = true
    }
    if (node.kind !== 'cleared' && shadowedSet.has(node.seq)) {
      shadowedNodes.push(node)
      continue
    }
    if (node.kind === 'cleared' && lastShadowedIdx >= 0 && i <= lastShadowedIdx) {
      shadowedNodes.push(node)
      continue
    }
    remaining.push(node)
  }
  if (!inserted) remaining.push(checkpointRef)

  const cleanedShadowed = dropLeadingCleared(shadowedNodes)
  const cleanedRemaining = dropLeadingCleared(remaining)
  const hasTrusted = cleanedShadowed.some(node => node.kind === 'user' && TRUSTED_SPEAKERS.has(node.speaker))
  const systemSeq = state.activeNodes[0]?.kind === 'system' ? state.activeNodes[0].seq : null
  const prevCompactionId = state.compactions.at(-1)?.compactionId ?? state.coveredCompaction?.compactionId ?? null

  const block: CompactionBlock = {
    compactionId,
    prevCompactionId,
    summarySeq,
    headerSeqs: [...state.headerSeqs],
    systemSeq,
    nodes: cleanedShadowed,
    hasTrusted,
  }
  const compactions = [...state.compactions, block]
  const next: AutoReviewFacts = {
    ...state,
    speakers: { ...state.speakers, [event.data.id]: 'compaction' },
    activeNodes: cleanedRemaining,
    pendingCompaction: null,
    compactions,
    imageOffloads: pruneImageOffloads(state.imageOffloads, cleanedRemaining, compactions),
  }
  return pruneCoveredCompactions(next)
}

/** Fold one `user/message` into the speaker facts and active nodes. */
function applyUserMessage(state: AutoReviewFacts, event: SessionEvent<'user/message'>): AutoReviewFacts {
  const { source, id, content } = event.data
  const own = event.seq >= state.inheritedEventCount
  let speaker: Speaker = 'host'
  let awaitingCreationPrompt = state.awaitingCreationPrompt
  let ownCreationSeen = state.ownCreationSeen
  const kind: string = source.kind
  if (awaitingCreationPrompt && isPlainUserPrompt(source)) {
    // A creation prompt is written by the creating agent, never by the user.
    awaitingCreationPrompt = false
    if (own && state.child) {
      speaker = 'parent'
      ownCreationSeen = true
    } else {
      speaker = 'other'
    }
  } else if (USER_SOURCES.has(kind)) {
    const unverifiedChildPrompt = state.child && own && !state.ownCreationSeen && isPlainUserPrompt(source)
    speaker = hasForeignPrincipal(source) || unverifiedChildPrompt ? 'other' : 'user'
  } else if (FOREIGN_SOURCES.has(kind)) {
    speaker = 'other'
  } else if (OUTPUT_SOURCES.has(kind)) {
    speaker = 'output'
  } else if (kind === 'agent-message') {
    const sender = (source as { readonly senderSessionId?: unknown }).senderSessionId
    const fromParent = state.child && sender === state.parentSession
    if (awaitingCreationPrompt && (fromParent || !own)) {
      // The subagent manager submits a local child's creation prompt as an agent message from the parent.
      awaitingCreationPrompt = false
      if (own) ownCreationSeen = true
    }
    speaker = fromParent ? 'parent' : 'other'
  } else if (kind === 'skill-invocation') {
    const name = (source as { readonly name?: unknown }).name
    const person = typeof name === 'string' && Object.hasOwn(state.gestures, name) ? state.gestures[name] : undefined
    if (person === 'user') speaker = 'user-skill'
    else if (person === 'parent') speaker = 'parent-skill'
    else speaker = 'other'
  } else if (kind === 'agent-instructions') {
    speaker = 'instructions'
  } else if (kind === 'compact-checkpoint') {
    speaker = 'compaction'
  } else if (kind === 'schedule') {
    speaker = 'scheduled'
  }

  const ref: Extract<ActiveNodeRef, { kind: 'user' }> = { kind: 'user', seq: event.seq, id, speaker }
  if (speaker === 'compaction' && event.surfaceOp !== 'append') {
    return applyCompactionReplacement(state, event, event.surfaceOp, ref)
  }

  const activeNodes = applySurfaceNode(state.activeNodes, event, ref)
  if (speaker === 'host') return { ...state, activeNodes }
  return {
    ...state,
    awaitingCreationPrompt,
    ownCreationSeen,
    gestures: kind === 'user' && (speaker === 'user' || speaker === 'parent' || speaker === 'other')
      ? addGestures(state.gestures, content, speaker)
      : state.gestures,
    speakers: { ...state.speakers, [id]: speaker },
    activeNodes,
  }
}

/** Purge all accumulated tool results and output messages from `activeNodes`. */
function applyContextFallback(state: AutoReviewFacts, seq: SessionSeq): AutoReviewFacts {
  const kept = state.activeNodes.filter(node =>
    node.kind !== 'tool'
    && node.kind !== 'cleared'
    && !(node.kind === 'user' && node.speaker === 'output'))
  // Place the clearing notice before the trailing pending assistant step when one is present,
  // so the pending step remains the last element and future turns share the exact prefix.
  const trailingAssistant = kept.at(-1)?.kind === 'assistant'
  const insertAt = trailingAssistant ? kept.length - 1 : kept.length
  const hasEarlierAssistant = kept.slice(0, insertAt).some(node => node.kind === 'assistant')
  const activeNodes = hasEarlierAssistant
    ? [...kept.slice(0, insertAt), { kind: 'cleared' as const, seq }, ...kept.slice(insertAt)]
    : kept
  return {
    ...state,
    activeNodes,
    imageOffloads: pruneImageOffloads(state.imageOffloads, activeNodes, state.compactions),
  }
}

/** Host-only facts: speakers, creation prompts, active node refs, compaction chain, and result codes. */
export const factsProjection: ProjectionDefinition<'autoReviewFacts', AutoReviewFacts> = {
  key: 'autoReviewFacts',
  stateVersion: 6,
  stateSchema: factsStateSchema,
  init: (header, inheritedEventCount) => ({
    inheritedEventCount,
    child: header.origin === 'subagent' && header.parentSession !== undefined,
    parentSession: header.parentSession ?? null,
    awaitingCreationPrompt: false,
    ownCreationSeen: false,
    gestures: {},
    speakers: {},
    codes: {},
    headerSeqs: [],
    activeNodes: [],
    pendingCompaction: null,
    coveredCompaction: null,
    compactions: [],
    reviewCompactions: {},
    imageOffloads: {},
  }),
  apply: (current, event) => {
    // A pending gesture belongs to the run of user messages that holds it.
    const state = event.type === 'user/message' || Object.keys(current.gestures).length === 0
      ? current
      : { ...current, gestures: {} }

    const summary = compactionSummaryData(event)
    if (summary !== undefined) {
      return {
        ...state,
        pendingCompaction: {
          compactionId: summary.compactionId,
          summarySeq: event.seq,
          shadowedSeqs: [...summary.shadowedSeqs],
        },
      }
    }

    const pluginRecord = pluginRecordOf(event)
    if (pluginRecord?.type === 'plugin:auto-review/compaction') {
      const parsed = compactionRecordSchema.safeParse(pluginRecord.data)
      if (!parsed.success) return state
      const reviewCompactions = {
        ...state.reviewCompactions,
        [parsed.data.compactionId]: {
          prevCompactionId: parsed.data.prevCompactionId,
          summary: parsed.data.summary,
        },
      }
      return pruneCoveredCompactions({ ...state, reviewCompactions })
    }
    if (pluginRecord?.type === 'plugin:auto-review/context-fallback') {
      const parsed = contextFallbackRecordSchema.safeParse(pluginRecord.data)
      if (!parsed.success) return state
      return applyContextFallback(state, event.seq)
    }

    switch (event.type) {
      case 'subagent/descriptor':
        return state.awaitingCreationPrompt ? state : { ...state, awaitingCreationPrompt: true }
      case 'request/header': {
        const resets = event.data.reason === 'series' || event.data.startsSeries === true
        return { ...state, headerSeqs: resets ? [event.seq] : [...state.headerSeqs, event.seq] }
      }
      case 'system/message':
        return { ...state, activeNodes: applySurfaceNode(state.activeNodes, event, { kind: 'system', seq: event.seq }) }
      case 'developer/message': {
        const ref: ActiveNodeRef = {
          kind: 'developer',
          seq: event.seq,
          ...event.data.headerSeq === undefined ? {} : { headerSeq: event.data.headerSeq },
        }
        return { ...state, activeNodes: applySurfaceNode(state.activeNodes, event, ref) }
      }
      case 'user/message':
        return applyUserMessage(state, event)
      case 'assistant/message': {
        const ref: ActiveNodeRef = { kind: 'assistant', seq: event.seq, id: event.data.message.id }
        return { ...state, activeNodes: applySurfaceNode(state.activeNodes, event, ref) }
      }
      case 'tool/result': {
        const ref: ActiveNodeRef = { kind: 'tool', seq: event.seq, id: event.data.message.id }
        const activeNodes = applySurfaceNode(state.activeNodes, event, ref)
        const code = event.data.error?.code
        const codes = code !== undefined && code.startsWith('AUTO_REVIEW_')
          ? { ...state.codes, [event.data.message.id]: code }
          : state.codes
        return { ...state, activeNodes, codes }
      }
      case 'image/offload': {
        const referenced = referencedMessageSeqs(state.activeNodes, state.compactions)
        let imageOffloads = state.imageOffloads
        for (const target of event.data.targets) {
          if (!referenced.has(target.seq)) continue
          const key = String(target.seq)
          const existing = imageOffloads[key] ?? []
          const merged = [...new Set([...existing, ...target.imageIndexes])].toSorted((a, b) => a - b)
          if (merged.length === existing.length && merged.every((value, idx) => value === existing[idx])) continue
          imageOffloads = { ...imageOffloads, [key]: merged }
        }
        return imageOffloads === state.imageOffloads ? state : { ...state, imageOffloads }
      }
      default:
        return state
    }
  },
}

/** Current position along the compaction blockchain. */
export interface CompactionChainState {
  /** Latest covered auto-review summary, or `null` when no compaction is covered yet. */
  readonly summary: string | null
  /** Compaction id of the latest covered block, or `null` when none is covered yet. */
  readonly lastCoveredId: string | null
  /** Uncovered main compaction blocks in chronological order. */
  readonly pending: readonly CompactionBlock[]
}

/**
 * Inspect the compaction blockchain: returns the latest covered summary and any
 * subsequent main compaction blocks that still need an auto-review compaction.
 * @param facts - current Auto mode projection state.
 * @returns the latest covered summary, its compaction id, and pending blocks.
 */
export function compactionChainOf(facts: AutoReviewFacts): CompactionChainState {
  return {
    summary: facts.coveredCompaction?.summary ?? null,
    lastCoveredId: facts.coveredCompaction?.compactionId ?? null,
    pending: facts.compactions,
  }
}

/**
 * Whether `facts.activeNodes` currently holds any tool result or output message
 * strictly before `reviewed` that a `context-fallback` event can purge.
 * @param facts - current Auto mode projection state.
 * @param reviewed - assistant message id under review.
 * @returns true when at least one clearable result precedes `reviewed`.
 */
export function hasClearableToolResults(facts: AutoReviewFacts, reviewed: MessageId): boolean {
  for (const node of facts.activeNodes) {
    if (node.kind === 'assistant' && node.id === reviewed) return false
    if (node.kind === 'tool' || (node.kind === 'user' && node.speaker === 'output')) return true
  }
  return false
}

const callRefSchema = z.object({
  callId: z.string().min(1).transform(ToolCallId),
  name: z.string(),
}).strict()

const callVerdictSchema = callRefSchema.extend({
  risk: z.enum(['low', 'medium', 'high']),
  userApproval: z.enum(['direct', 'indirect', 'forbidden']).nullable(),
  rationale: z.string().optional(),
  outcome: z.enum(['allow', 'deny']),
}).strict()

const failureSchema = z.object({ code: z.string(), message: z.string() }).strict()
const userDecisionSchema = z.enum(['allowed', 'rejected', 'cancelled', 'unavailable'])

/** Validates one `plugin:auto-review/review` record. */
export const recordSchema: z.ZodType<AutoReviewRecord> = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('reviewed'),
    message: messageIdSchema,
    calls: z.array(callVerdictSchema).min(1),
    route: routeSchema,
    attempts: z.number().int().positive(),
  }).strict(),
  z.object({ kind: z.literal('exempt'), message: messageIdSchema, calls: z.array(callRefSchema).min(1) }).strict(),
  z.object({
    kind: z.literal('failed'),
    message: messageIdSchema,
    calls: z.array(callRefSchema).min(1),
    failure: failureSchema,
    attended: z.boolean(),
  }).strict(),
  z.object({ kind: z.literal('user-decision'), message: messageIdSchema, decision: userDecisionSchema }).strict(),
])

const responseViewSchema = z.object({
  seq: z.number().int().nonnegative().transform(SessionSeq),
  time: z.number(),
  message: messageIdSchema,
  kind: z.enum(['reviewed', 'exempt', 'failed']),
  calls: z.array(z.union([callVerdictSchema, callRefSchema])).readonly(),
  route: routeSchema.optional(),
  attempts: z.number().int().positive().optional(),
  failure: failureSchema.optional(),
  attended: z.boolean().optional(),
  userDecision: userDecisionSchema.optional(),
}).strict()

const viewSchema = z.object({ responses: z.array(responseViewSchema.readonly()).readonly() }).strict().readonly()

/** Fold one valid record into the review view. */
function applyRecord(view: AutoReviewView, record: AutoReviewRecord, seq: SessionSeq, time: number): AutoReviewView {
  switch (record.kind) {
    case 'user-decision': {
      const index = view.responses.findLastIndex(response => response.message === record.message && response.kind === 'failed')
      // A decision without its failure record has nothing to annotate.
      if (index < 0) return view
      return { responses: view.responses.map((response, at) => at === index ? { ...response, userDecision: record.decision } : response) }
    }
    case 'reviewed':
      return { responses: [...view.responses, { seq, time, message: record.message, kind: 'reviewed', calls: record.calls, route: record.route, attempts: record.attempts }] }
    case 'exempt':
      return { responses: [...view.responses, { seq, time, message: record.message, kind: 'exempt', calls: record.calls }] }
    case 'failed':
      return { responses: [...view.responses, { seq, time, message: record.message, kind: 'failed', calls: record.calls, failure: record.failure, attended: record.attended }] }
  }
}

/** Every review, exemption and failure of the Session in log order, for the Web client. */
export const reviewProjection = {
  key: 'autoReview',
  stateVersion: 1,
  stateSchema: viewSchema,
  init: () => ({ responses: [] }),
  apply: (state: AutoReviewView, event: SessionEvent): AutoReviewView => {
    const record = pluginRecordOf(event)
    if (record?.type !== 'plugin:auto-review/review') return state
    // A malformed record is skipped; throwing would fail every later read of this Session.
    const parsed = recordSchema.safeParse(record.data)
    return parsed.success ? applyRecord(state, parsed.data, record.seq, record.time) : state
  },
  wire: { summary: false, viewSchema, view: (state: AutoReviewView): AutoReviewView => state },
} satisfies ProjectionDefinition<'autoReview', AutoReviewView>
