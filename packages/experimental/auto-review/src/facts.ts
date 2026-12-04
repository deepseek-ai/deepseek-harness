/**
 * Session projections owned by Auto mode: host-only facts the request
 * builder and gate need, and the client-visible record of every review.
 */
import { z } from 'zod'
import { MessageId, ToolCallId, type ContentBlock, type MessageSource } from '@deepseek-ai/dsh-llm'
import { SessionLogOffset, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-compaction-image-offload/projection'
import type {} from '@deepseek-ai/dsh-subagent'
import type { AutoReviewRecord, AutoReviewView } from './types.ts'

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
 * Speakers whose messages the review repeats once compaction removed them from
 * the agent's context. A skill invocation is left out: a skill that still
 * applies is invoked again, and the review reads the invocation in the current
 * transcript instead of as a dropped element.
 */
export const RETAINED_SPEAKERS: ReadonlySet<Speaker> = new Set(['user', 'parent'])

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
/** A logged content block; the log already validated its fields. */
const contentBlockSchema = z.custom<ContentBlock>(value => typeof value === 'object' && value !== null && !Array.isArray(value))
const logOffsetSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).transform(SessionLogOffset)
const seqSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).transform(SessionSeq)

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
  /** Every message the block shown after compaction repeats, in log order. */
  authority: z.array(z.object({
    /** Seq of the `user/message` event, which an `image/offload` names. */
    seq: seqSchema,
    id: messageIdSchema,
    speaker: speakerSchema,
    content: z.array(contentBlockSchema),
  })),
  /** Auto mode error codes of tool results, by tool-result message id. */
  codes: z.record(z.string(), z.string()),
})

/** Host-only Auto mode facts of one Session. */
export type AutoReviewFacts = z.infer<typeof factsStateSchema>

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

/** Fold one `user/message` into the speaker facts. */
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
  // Only a non-host speaker changes the creation-prompt flags.
  if (speaker === 'host') return state
  return {
    ...state,
    awaitingCreationPrompt,
    ownCreationSeen,
    gestures: kind === 'user' && (speaker === 'user' || speaker === 'parent' || speaker === 'other')
      ? addGestures(state.gestures, content, speaker)
      : state.gestures,
    speakers: { ...state.speakers, [id]: speaker },
    authority: RETAINED_SPEAKERS.has(speaker)
      ? [...state.authority, { seq: event.seq, id, speaker, content: [...content] }]
      : state.authority,
  }
}

/**
 * Mark the selected images of a copied message as omitted, as the history shows
 * them after its `image/offload`.
 * @param content - the message content stored with the authority entry.
 * @param indexes - zero-based depth-first indexes of the offloaded images.
 * @returns the content with those images marked `offloaded`.
 */
function offloadImages(content: readonly ContentBlock[], indexes: readonly number[]): ContentBlock[] {
  let image = 0
  return content.map((block) => {
    if (block.type !== 'image') return block
    const selected = indexes.includes(image)
    image += 1
    return selected ? { ...block, offloaded: true } : block
  })
}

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

/** Host-only facts: speakers, creation prompts, authority messages, and Auto mode result codes. */
export const factsProjection: ProjectionDefinition<'autoReviewFacts', AutoReviewFacts> = {
  key: 'autoReviewFacts',
  stateVersion: 5,
  stateSchema: factsStateSchema,
  init: (header, inheritedEventCount) => ({
    inheritedEventCount,
    child: header.origin === 'subagent' && header.parentSession !== undefined,
    parentSession: header.parentSession ?? null,
    awaitingCreationPrompt: false,
    ownCreationSeen: false,
    gestures: {},
    speakers: {},
    authority: [],
    codes: {},
  }),
  apply: (current, event) => {
    // A pending gesture belongs to the run of user messages that holds it.
    const state = event.type === 'user/message' || Object.keys(current.gestures).length === 0
      ? current
      : { ...current, gestures: {} }
    switch (event.type) {
      case 'subagent/descriptor':
        return state.awaitingCreationPrompt ? state : { ...state, awaitingCreationPrompt: true }
      case 'user/message':
        return applyUserMessage(state, event)
      case 'image/offload': {
        // Only a repeated user or parent message carries an offloaded image.
        const offloaded = new Map(event.data.targets.map(target => [target.seq, target.imageIndexes]))
        if (!state.authority.some(entry => offloaded.has(entry.seq))) return state
        const authority = state.authority.map((entry) => {
          const indexes = offloaded.get(entry.seq)
          return indexes === undefined ? entry : { ...entry, content: offloadImages(entry.content, indexes) }
        })
        return { ...state, authority }
      }
      case 'tool/result': {
        const code = event.data.error?.code
        if (code === undefined || !code.startsWith('AUTO_REVIEW_')) return state
        return { ...state, codes: { ...state.codes, [event.data.message.id]: code } }
      }
      default:
        return state
    }
  },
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

const routeSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  reasoningEffort: z.string().min(1).optional(),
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
