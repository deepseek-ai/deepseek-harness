/**
 * Driver-owned durable agent queue (`inbox`) and step-admission (`admitting`)
 * projections and command facade.
 *
 * @module @deepseek-ai/dsh-agent-loop/inbox
 */

import type { MessageId } from '@deepseek-ai/dsh-llm'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { Session, SessionEvent, SessionEventMap, SessionSeq, UserMessage } from '@deepseek-ai/dsh-session'
import type {
  AdmittingState,
  AdmittingWireState,
  AgentEventDispatch,
  Inbox as InboxContract,
  InboxSettlement,
  InboxState,
  InboxTarget,
  InboxWireState,
} from '@deepseek-ai/dsh-agent'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { z } from 'zod'

/** Fixed sliding-window capacity for recently settled Inbox entries. */
const MAX_SETTLED = 16

const messages = z.array(z.custom<UserMessage>(
  value => typeof value === 'object' && value !== null && typeof Reflect.get(value, 'id') === 'string',
)).readonly()

const jsonMessageValues = z.array(z.custom<JsonValue>(
  value => typeof value === 'object' && value !== null && typeof Reflect.get(value, 'id') === 'string',
)).readonly()

const settledEntries = z.array(z.custom<InboxSettlement>(
  value => typeof value === 'object' && value !== null
    && typeof Reflect.get(value, 'id') === 'string'
    && (Reflect.get(value, 'outcome') === 'committed' || Reflect.get(value, 'outcome') === 'canceled')
    && typeof Reflect.get(value, 'seq') === 'number',
)).readonly()

const inboxProjectionSchema = z.object({
  'next-turn': messages,
  'next-step': messages,
}).readonly()

const admittingViewSchema = z.object({
  admitting: messages,
  settled: settledEntries,
}).readonly()

const admittingWireSchema: z.ZodType<AdmittingWireState> = z.object({
  admitting: jsonMessageValues,
  settled: settledEntries,
}).readonly()

/** Claims for an unopened step: the current batch, and the batch an interrupted turn left behind. */
const inboxClaimSchema = z.object({
  pending: messages,
  interrupted: messages,
}).readonly()

/** `queues` is the wire view; one object lets the view reuse its reference across claim-only changes. */
const inboxStateSchema = z.object({
  queues: inboxProjectionSchema,
  claim: inboxClaimSchema,
}).readonly()

/** `view` is the wire view; tracking `queues` lets canceled queue splices record settlements while pure queue writes reuse `view`. */
const admittingStateSchema = z.object({
  queues: inboxProjectionSchema,
  view: admittingViewSchema,
}).readonly()

/** Pending queues and the claims for an unopened step. */
export type InboxProjectionState = z.infer<typeof inboxStateSchema>

/** Step-admitting fold state and queue mirror for cancellation settlements. */
export type AdmittingProjectionState = z.infer<typeof admittingStateSchema>

type InboxSplice = SessionEventMap['agent/inbox/spliced']

/** Apply a normalized splice and check message identities across both queues. */
function spliceQueue(inbox: InboxState, splice: InboxSplice, removedCount: number) {
  const { target, start, inserted } = splice
  const queue = inbox[target].slice()
  const removed = queue.splice(start, removedCount, ...inserted)
  const queues: InboxState = { ...inbox, [target]: queue }
  const ids = new Set<MessageId>()
  for (const pending of [queues['next-turn'], queues['next-step']]) {
    for (const { id } of pending) {
      if (ids.has(id)) throw new Error(`message "${id}" is already pending`)
      ids.add(id)
    }
  }
  return { queues, removed }
}

function validateAndSpliceQueue(
  queues: InboxState,
  event: SessionEvent<'agent/inbox/spliced'>,
): { queues: InboxState; removed: UserMessage[] } {
  const { data: splice, seq } = event
  try {
    const { start, target } = splice
    const removedCount = splice.removedCount ?? 0
    const length = queues[target].length
    if (!Number.isSafeInteger(start) || start < 0 || start > length
      || !Number.isSafeInteger(removedCount) || removedCount < 0 || start + removedCount > length) {
      throw new Error('invalid inbox splice')
    }
    return spliceQueue(queues, splice, removedCount)
  } catch (error: unknown) {
    throw new Error(`invalid persisted inbox splice at session seq ${seq}`, { cause: error })
  }
}

function rpcIdOf(message: UserMessage): string | undefined {
  return message.source.kind === 'user' && 'rpcId' in message.source && typeof message.source.rpcId === 'string'
    ? message.source.rpcId
    : undefined
}

function settlementOf(
  message: UserMessage,
  outcome: InboxSettlement['outcome'],
  seq: SessionSeq,
): InboxSettlement {
  const rpcId = rpcIdOf(message)
  return rpcId === undefined
    ? { id: message.id, outcome, seq }
    : { id: message.id, rpcId, outcome, seq }
}

function appendSettled(
  current: readonly InboxSettlement[],
  entries: readonly InboxSettlement[],
): readonly InboxSettlement[] {
  const next = [...current, ...entries]
  return next.length > MAX_SETTLED ? next.slice(next.length - MAX_SETTLED) : next
}

function cancelAdmittingView(view: AdmittingState, seq: SessionSeq): AdmittingState {
  const canceled = view.admitting.map(message => settlementOf(message, 'canceled', seq))
  return { admitting: [], settled: appendSettled(view.settled, canceled) }
}

function foldInboxSplice(state: InboxProjectionState, event: SessionEvent<'agent/inbox/spliced'>): InboxProjectionState {
  const { queues, removed } = validateAndSpliceQueue(state.queues, event)
  if (removed.length === 0) return { ...state, queues }
  const { inserted, outcome } = event.data
  const { claim } = state
  // A removal without an outcome records a claim.
  if (outcome !== 'canceled') {
    return { queues, claim: { ...claim, pending: [...claim.pending, ...removed] } }
  }

  const discarded = new Set(removed.map(message => message.id))
  for (const { id } of inserted) discarded.delete(id)
  const keep = (message: UserMessage) => !discarded.has(message.id)
  return { queues, claim: { pending: claim.pending.filter(keep), interrupted: claim.interrupted.filter(keep) } }
}

function foldAdmittingSplice(
  state: AdmittingProjectionState,
  event: SessionEvent<'agent/inbox/spliced'>,
): AdmittingProjectionState {
  const { queues, removed } = validateAndSpliceQueue(state.queues, event)
  const { inserted, outcome } = event.data
  const { view } = state
  const insertedIds = inserted.length === 0 ? undefined : new Set(inserted.map(message => message.id))
  if (removed.length === 0) {
    if (insertedIds === undefined) return { queues, view }
    const nextAdmitting = view.admitting.some(message => insertedIds.has(message.id))
      ? view.admitting.filter(message => !insertedIds.has(message.id))
      : view.admitting
    const nextSettled = view.settled.some(entry => insertedIds.has(entry.id))
      ? view.settled.filter(entry => !insertedIds.has(entry.id))
      : view.settled
    return nextAdmitting === view.admitting && nextSettled === view.settled
      ? { queues, view }
      : { queues, view: { admitting: nextAdmitting, settled: nextSettled } }
  }
  // A removal without an outcome records a step claim.
  if (outcome !== 'canceled') {
    return {
      queues,
      view: { admitting: [...view.admitting, ...removed], settled: view.settled },
    }
  }
  const discardedMessages = insertedIds === undefined
    ? removed
    : removed.filter(message => !insertedIds.has(message.id))
  if (discardedMessages.length === 0) return { queues, view }
  return {
    queues,
    view: {
      admitting: view.admitting,
      settled: appendSettled(
        view.settled,
        discardedMessages.map(message => settlementOf(message, 'canceled', event.seq)),
      ),
    },
  }
}

/** The Session log stores losslessly serializable messages. Reuse the queue object for wire change detection. */
function toInboxWireState(state: InboxState): InboxWireState {
  return state as unknown as InboxWireState
}

const admittingWireViews = new WeakMap<AdmittingState, AdmittingWireState>()

function toAdmittingWireState(state: AdmittingState): AdmittingWireState {
  const cached = admittingWireViews.get(state)
  if (cached !== undefined) return cached
  const wire: AdmittingWireState = {
    admitting: JSON.parse(JSON.stringify(state.admitting)) as readonly JsonValue[],
    settled: state.settled,
  }
  admittingWireViews.set(state, wire)
  return wire
}

/** Reconstruct the queues and claim settlement from the same validated splices. */
export const inboxProjectionDefinition = {
  key: 'inbox',
  stateSchema: inboxStateSchema,
  init: (): InboxProjectionState => ({
    queues: { 'next-turn': [], 'next-step': [] },
    claim: { pending: [], interrupted: [] },
  }),
  apply(state: InboxProjectionState, event): InboxProjectionState {
    switch (event.type) {
      case 'agent/inbox/spliced':
        return foldInboxSplice(state, event)
      case 'step/start':
        if (state.claim.pending.length === 0) return state
        return { ...state, claim: { ...state.claim, pending: [] } }
      case 'turn/end': {
        const { pending, interrupted } = state.claim
        if (pending.length === 0 && interrupted.length === 0) return state
        return { ...state, claim: { pending: [], interrupted: event.data.reason.kind === 'interrupted' ? pending : [] } }
      }
      case 'session/end-seed': {
        // A fork inherits its parent's queue, never a claim the parent's turn left unopened.
        const { pending, interrupted } = state.claim
        if (event.data.inherited !== true || (pending.length === 0 && interrupted.length === 0)) return state
        return { ...state, claim: { pending: [], interrupted: [] } }
      }
      default:
        // Other Session events leave the inbox unchanged.
        return state
    }
  },
  wire: {
    viewSchema: inboxProjectionSchema as unknown as z.ZodType<InboxWireState>,
    view: ({ queues }) => toInboxWireState(queues),
  },
  stateVersion: 3,
} satisfies ProjectionDefinition<'inbox', InboxProjectionState>

/** Reconstruct step-admitting messages and the bounded settlement window for live clients. */
export const admittingProjectionDefinition = {
  key: 'admitting',
  stateSchema: admittingStateSchema,
  init: (): AdmittingProjectionState => ({
    queues: { 'next-turn': [], 'next-step': [] },
    view: { admitting: [], settled: [] },
  }),
  apply(state: AdmittingProjectionState, event): AdmittingProjectionState {
    switch (event.type) {
      case 'agent/inbox/spliced':
        return foldAdmittingSplice(state, event)
      case 'user/message': {
        if (state.view.admitting.length === 0) return state
        const { id } = event.data
        const admitted = state.view.admitting.find(message => message.id === id)
        if (admitted === undefined) return state
        return {
          ...state,
          view: {
            admitting: state.view.admitting.filter(message => message.id !== id),
            settled: appendSettled(state.view.settled, [settlementOf(admitted, 'committed', event.seq)]),
          },
        }
      }
      case 'request/context':
      case 'step/end':
      case 'turn/end':
        if (state.view.admitting.length === 0) return state
        return { ...state, view: cancelAdmittingView(state.view, event.seq) }
      case 'session/end-seed': {
        if (event.data.inherited !== true || (state.view.admitting.length === 0 && state.view.settled.length === 0)) {
          return state
        }
        return { ...state, view: { admitting: [], settled: [] } }
      }
      default:
        return state
    }
  },
  wire: {
    viewSchema: admittingWireSchema,
    view: ({ view }) => toAdmittingWireState(view),
    summary: false,
  },
  stateVersion: 1,
} satisfies ProjectionDefinition<'admitting', AdmittingProjectionState>

/**
 * Driver-owned durable Inbox implementation used by ReactLoopAgent and focused
 * provider tests.
 * @param readState - reader for the live Inbox projection state.
 * @param session - session whose durable events store pending input.
 * @param dispatch - agent-scoped notifications for Inbox lifecycle events.
 */
export class ReactLoopInbox implements InboxContract {
  /** Whether {@link clear} discarded the batch taken by the latest {@link claim}. */
  private claimDiscarded = false

  constructor(
    private readonly readState: () => InboxProjectionState,
    private readonly session: Session,
    private readonly dispatch: AgentEventDispatch,
  ) {}

  /** Prompts awaiting individual turns. */
  get nextTurn(): readonly UserMessage[] {
    return this.readState().queues['next-turn']
  }

  /** Input awaiting the next step boundary. */
  get nextStep(): readonly UserMessage[] {
    return this.readState().queues['next-step']
  }

  /**
   * Return the batch claimed for an unopened step to the next-turn head when
   * the turn ends before `step/start`, unless {@link clear} discarded it.
   * Call before `turn/end` settles the claim.
   * @throws when the Session refuses the return; the claim stays settled by `turn/end`.
   */
  returnClaims(): void {
    if (!this.claimDiscarded) this.returnClaim('pending')
  }

  /** Return any claim an interrupted turn left for an unopened step; a no-op after a completed turn. */
  restoreInterrupted(): void {
    this.returnClaim('interrupted')
  }

  /** Prepend one claim list in order, skipping any occurrence already queued. */
  private returnClaim(source: keyof InboxProjectionState['claim']): void {
    const state = this.readState()
    const claims = state.claim[source]
    if (claims.length === 0) return
    const queued = new Set([...state.queues['next-turn'], ...state.queues['next-step']].map(message => message.id))
    this.splice('next-turn', 0, 0, claims.filter(message => !queued.has(message.id)))
  }

  /** Whether either pending-message list contains work. */
  get hasPending(): boolean {
    const { queues } = this.readState()
    return queues['next-turn'].length > 0 || queues['next-step'].length > 0
  }

  /** Durably cancel all pending input, clearing next-step before next-turn. */
  clear(): void {
    this.claimDiscarded = true
    this.splice('next-step', 0, this.nextStep.length, [])
    this.splice('next-turn', 0, this.nextTurn.length, [])
  }

  /**
   * Remove and return the complete batch proposed for one step.
   * @param target - whether this boundary also consumes one queued turn.
   * @param turn - turn that will own the claimed batch.
   * @returns next-step input followed by the queued turn, when requested.
   */
  claim(target: InboxTarget, turn: number): UserMessage[] {
    this.claimDiscarded = false
    const claimed = this.mutate('next-step', 0, this.nextStep.length, [], false)
    if (target === 'next-turn') claimed.push(...this.mutate('next-turn', 0, 1, [], false))
    for (const message of claimed) this.dispatch.emit('agent/inbox/claimed', { message, turn })
    return claimed
  }

  /**
   * Append one message to a pending list.
   * @param target - pending list to extend.
   * @param message - message to append.
   */
  append(target: InboxTarget, message: UserMessage): void {
    this.splice(target, this.readState().queues[target].length, 0, [message])
  }

  /**
   * Prepend one message to a pending list.
   * @param target - pending list to extend.
   * @param message - message to prepend.
   */
  prepend(target: InboxTarget, message: UserMessage): void {
    this.splice(target, 0, 0, [message])
  }

  /**
   * Replace one pending message in place.
   * @param messageId - identity of the pending message to replace.
   * @param newMessage - replacement message.
   * @returns whether the message was still pending.
   */
  replace(messageId: MessageId, newMessage: UserMessage): boolean {
    const location = this.locate(messageId)
    if (location === undefined) return false
    this.splice(location.target, location.index, 1, [newMessage])
    return true
  }

  /**
   * Remove one pending message.
   * @param messageId - identity of the pending message to remove.
   * @returns whether the message was still pending.
   */
  remove(messageId: MessageId): boolean {
    const location = this.locate(messageId)
    if (location === undefined) return false
    this.splice(location.target, location.index, 1, [])
    return true
  }

  /**
   * Apply standard splice semantics and durably record the normalized result.
   * @param target - pending list to mutate.
   * @param start - splice position.
   * @param deleteCount - maximum number of messages to remove.
   * @param inserted - messages to insert at the resolved position.
   * @returns messages removed by the splice.
   */
  splice(
    target: InboxTarget,
    start: number,
    deleteCount: number,
    inserted: UserMessage[],
  ): UserMessage[] {
    return this.mutate(target, start, deleteCount, inserted, true)
  }

  /** Locate one pending identity across both owned lists. */
  private locate(messageId: MessageId): { target: InboxTarget; index: number } | undefined {
    const { queues } = this.readState()
    for (const target of ['next-turn', 'next-step'] as const) {
      const index = queues[target].findIndex(message => message.id === messageId)
      if (index >= 0) return { target, index }
    }
    return undefined
  }

  /** Commit one normalized mutation and publish its live events. */
  private mutate(
    target: InboxTarget,
    start: number,
    deleteCount: number,
    inserted: UserMessage[],
    discardRemoved: boolean,
  ): UserMessage[] {
    const { queues } = this.readState()
    const inbox = queues[target]
    const truncatedStart = Math.trunc(start)
    const offset = Number.isNaN(truncatedStart) ? 0 : truncatedStart
    const actualStart = offset < 0
      ? Math.max(inbox.length + offset, 0)
      : Math.min(offset, inbox.length)
    const truncatedDeleteCount = Math.trunc(deleteCount)
    const actualDeleteCount = Math.min(
      Math.max(Number.isNaN(truncatedDeleteCount) ? 0 : truncatedDeleteCount, 0),
      inbox.length - actualStart,
    )
    if (actualDeleteCount === 0 && inserted.length === 0) return []
    const outcome = discardRemoved && actualDeleteCount > 0 ? 'canceled' as const : undefined
    const splice: InboxSplice = {
      target,
      start: actualStart,
      ...(actualDeleteCount === 0 ? {} : { removedCount: actualDeleteCount }),
      inserted,
      ...(outcome === undefined ? {} : { outcome }),
    }
    const { removed } = spliceQueue(queues, splice, actualDeleteCount)
    const event = this.session.append('agent/inbox/spliced', splice)
    if (discardRemoved) {
      for (const message of removed) this.dispatch.emit('agent/inbox/discarded', { message })
    }
    for (const message of event.data.inserted) {
      this.dispatch.emit('agent/inbox/inserted', { message })
    }
    return removed
  }
}
