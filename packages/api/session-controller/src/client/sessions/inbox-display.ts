/**
 * Pure client-side inbox display reconciler: given the previous {@link InboxDisplay}
 * (`SessionSnapshot.inbox`) plus current local submissions, Host `inbox` and `admitting`
 * projections (`session/control`), and durable `user/message` index (`session/follow`),
 * computes the next {@link InboxDisplay} and submission lifecycle settlements.
 */
import type { AdmittingState, InboxSettlement, InboxState } from '@deepseek-ai/dsh-agent/types'
import type { FileAttachmentRef, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment/types'
import type { MessageId, UserMessage } from '@deepseek-ai/dsh-llm/types'
import type { SessionRequestId } from '../../types.ts'
import type { SessionEventLikeEntry } from '../contract/events.ts'
import type { PendingSubmissionRetirement } from '../contract/session.ts'
import {
  EMPTY_INBOX_DISPLAY,
  type InboxDisplay,
  type InboxDisplayItem,
  type PendingSubmission,
} from '../contract/snapshot.ts'

/** Per-submission state retained by Session until observed or failed retirement. */
export interface LocalSubmissionRecord {
  readonly echo: PendingSubmission
  readonly accepted: boolean
  /** True when the prompt RPC receipt reported direct step admission rather than queueing. */
  readonly admitted?: boolean | undefined
  /** True when `beginSubmission` started while the Session was idle with no unsettled inbox work. */
  readonly idleAtStart?: boolean | undefined
  readonly seen?: {
    readonly seq: number
    readonly attachments: readonly (ImageAttachmentRef | FileAttachmentRef)[]
  } | undefined
}

/** Durable `user/message` identities currently loaded in the `session/follow` window. */
export interface DurableUserIndex {
  readonly messageIds: ReadonlySet<string>
  readonly byRpc: ReadonlyMap<SessionRequestId, readonly (ImageAttachmentRef | FileAttachmentRef)[]>
}

/** Empty durable user-message index for cold or disconnected Sessions. */
export const EMPTY_DURABLE_USER_INDEX: DurableUserIndex = Object.freeze({
  messageIds: new Set<string>(),
  byRpc: new Map<SessionRequestId, readonly (ImageAttachmentRef | FileAttachmentRef)[]>(),
})

function userRpcId(message: UserMessage): SessionRequestId | undefined {
  return message.source.kind === 'user' && 'rpcId' in message.source ? message.source.rpcId : undefined
}

function attachmentRefsIn(content: UserMessage['content']): readonly (ImageAttachmentRef | FileAttachmentRef)[] {
  return content.flatMap(part => part.type === 'image' || part.type === 'file' ? [part.attachment] : [])
}

/**
 * Build or extend a {@link DurableUserIndex} from Session event entries.
 * @param entries - durable or live Session entries.
 * @param base - optional existing index to extend without mutating it.
 * @returns immutable durable user-message index.
 */
export function indexDurableUsers(
  entries: readonly SessionEventLikeEntry[],
  base?: DurableUserIndex,
): DurableUserIndex {
  const messageIds = new Set(base?.messageIds)
  const byRpc = new Map(base?.byRpc)
  for (const entry of entries) {
    if (entry.event.type !== 'user/message') continue
    messageIds.add(entry.event.data.id)
    const rpcId = userRpcId(entry.event.data)
    if (rpcId !== undefined) byRpc.set(rpcId, attachmentRefsIn(entry.event.data.content))
  }
  return { messageIds, byRpc }
}

function itemsEqual(a: readonly InboxDisplayItem[], b: readonly InboxDisplayItem[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index])
}

function displaysEqual(a: InboxDisplay, b: InboxDisplay): boolean {
  if (a === b) return true
  return a.hasUnsettled === b.hasUnsettled
    && a.steeringId === b.steeringId
    && a.latestLocalChat?.requestId === b.latestLocalChat?.requestId
    && a.latestLocalChat?.steers === b.latestLocalChat?.steers
    && itemsEqual(a.queue, b.queue)
    && itemsEqual(a.admitting, b.admitting)
    && itemsEqual(a.steering, b.steering)
}

/**
 * Purely reconcile the previous {@link InboxDisplay} (`SessionSnapshot.inbox`) with
 * local submissions, Host `inbox` and `admitting` projections, and `session/follow`
 * durable `user/message` history into the next {@link InboxDisplay} and lifecycle settlements.
 * @param prev - previous `SessionSnapshot.inbox`.
 * @param input - current local submissions, Host projections, and durable index.
 * @returns next display snapshot, updated local table, and lifecycle settlements.
 */
export function reconcileInboxDisplay(
  prev: InboxDisplay,
  input: {
    readonly local: ReadonlyMap<SessionRequestId, LocalSubmissionRecord>
    readonly inbox: InboxState | undefined
    readonly inboxSeq?: number | undefined
    readonly admitting?: AdmittingState | undefined
    readonly admittingSeq?: number | undefined
    readonly durable: DurableUserIndex
    readonly baselineSeq?: number | undefined
  },
): {
  readonly display: InboxDisplay
  readonly local: Map<SessionRequestId, LocalSubmissionRecord>
  readonly accepted: readonly SessionRequestId[]
  readonly retired: readonly {
    readonly requestId: SessionRequestId
    readonly retirement: PendingSubmissionRetirement
  }[]
  readonly changed: boolean
} {
  const { inbox: rawInbox, inboxSeq, admitting: rawAdmitting, admittingSeq, durable, baselineSeq } = input
  const accepted: SessionRequestId[] = []
  const retired: { readonly requestId: SessionRequestId; readonly retirement: PendingSubmissionRetirement }[] = []

  // Resolve cross-projection watermark skew when `inbox` (summary-cached or earlier frame) and `admitting` carry different seqs.
  const inboxRank = inboxSeq ?? -1
  const admittingRank = admittingSeq ?? -1
  let effectiveNextTurn = rawInbox?.['next-turn'] ?? []
  let effectiveNextStep = rawInbox?.['next-step'] ?? []
  let effectiveAdmitting = rawAdmitting?.admitting ?? []
  let effectiveSettled = rawAdmitting?.settled ?? []
  if (rawInbox !== undefined && rawAdmitting !== undefined) {
    const supersededInInbox = new Set<MessageId>()
    for (const entry of effectiveSettled) {
      if (entry.seq >= inboxRank) supersededInInbox.add(entry.id)
    }
    if (admittingRank >= inboxRank) {
      for (const message of effectiveAdmitting) supersededInInbox.add(message.id)
    }
    if (supersededInInbox.size > 0) {
      effectiveNextTurn = effectiveNextTurn.filter(message => !supersededInInbox.has(message.id))
      effectiveNextStep = effectiveNextStep.filter(message => !supersededInInbox.has(message.id))
    }
    const activeInboxIds = new Set<MessageId>([
      ...effectiveNextTurn.map(message => message.id),
      ...effectiveNextStep.map(message => message.id),
    ])
    if (activeInboxIds.size > 0) {
      if (inboxRank > admittingRank) {
        effectiveAdmitting = effectiveAdmitting.filter(message => !activeInboxIds.has(message.id))
      }
      if (inboxRank >= 0) {
        effectiveSettled = effectiveSettled.filter(entry => entry.seq >= inboxRank || !activeInboxIds.has(entry.id))
      }
    }
  }

  // Index current Host queue and admitting rows by rpcId.
  const rawAdmittingRpcIds = new Set<SessionRequestId>()
  for (const message of rawAdmitting?.admitting ?? []) {
    const rpcId = userRpcId(message)
    if (rpcId !== undefined) rawAdmittingRpcIds.add(rpcId)
  }
  const nextTurnByRpc = new Map<SessionRequestId, UserMessage>()
  const inChatByRpc = new Map<SessionRequestId, { readonly message: UserMessage; readonly seq: number | undefined }>()
  const settledByRpc = new Map<SessionRequestId, InboxSettlement>()
  for (const message of effectiveNextTurn) {
    const rpcId = userRpcId(message)
    if (rpcId !== undefined) nextTurnByRpc.set(rpcId, message)
  }
  for (const message of effectiveNextStep) {
    const rpcId = userRpcId(message)
    if (rpcId !== undefined) inChatByRpc.set(rpcId, { message, seq: inboxSeq })
  }
  for (const message of effectiveAdmitting) {
    const rpcId = userRpcId(message)
    if (rpcId !== undefined) inChatByRpc.set(rpcId, { message, seq: admittingSeq })
  }
  for (const entry of effectiveSettled) {
    if (entry.rpcId !== undefined) settledByRpc.set(entry.rpcId as SessionRequestId, entry)
  }

  // 1. Reconcile local submissions against durable history, Host projections, and reconnect baseline.
  const nextLocal = new Map<SessionRequestId, LocalSubmissionRecord>()
  for (const [requestId, record] of input.local) {
    const durableRefs = durable.byRpc.get(requestId)
    if (durableRefs !== undefined) {
      if (!record.accepted) accepted.push(requestId)
      retired.push({ requestId, retirement: { reason: 'observed', attachments: durableRefs } })
      continue
    }
    const settlement = settledByRpc.get(requestId)
    if (settlement?.outcome === 'canceled') {
      retired.push({ requestId, retirement: { reason: 'failed' } })
      continue
    }
    const inChat = inChatByRpc.get(requestId)
    if (inChat !== undefined) {
      if (!record.accepted) accepted.push(requestId)
      const seen = inChat.seq !== undefined && inChat.seq >= 0
        ? { seq: inChat.seq, attachments: attachmentRefsIn(inChat.message.content) }
        : record.seen
      nextLocal.set(requestId, {
        echo: record.echo,
        accepted: true,
        ...(record.admitted === true ? { admitted: true } : {}),
        ...(record.idleAtStart === true ? { idleAtStart: true } : {}),
        seen,
      })
      continue
    }
    const nextTurn = nextTurnByRpc.get(requestId)
    if (nextTurn !== undefined) {
      const transientIdleEnqueue = baselineSeq === undefined
        && admittingRank <= inboxRank
        && !rawAdmittingRpcIds.has(requestId)
        && record.seen === undefined
        && (record.admitted === true || (!record.accepted && record.idleAtStart === true))
      if (!transientIdleEnqueue) {
        if (!record.accepted) accepted.push(requestId)
        retired.push({ requestId, retirement: { reason: 'observed', attachments: attachmentRefsIn(nextTurn.content) } })
        continue
      }
      nextLocal.set(requestId, record)
      continue
    }
    const settledCommitted = settlement?.outcome === 'committed' ? settlement : undefined
    const seenSeq = settledCommitted?.seq ?? record.seen?.seq
    if (baselineSeq !== undefined && seenSeq !== undefined && seenSeq <= baselineSeq) {
      if (!record.accepted) accepted.push(requestId)
      retired.push({ requestId, retirement: { reason: 'observed', attachments: record.seen?.attachments ?? [] } })
      continue
    }
    if (settledCommitted !== undefined) {
      if (!record.accepted) accepted.push(requestId)
      const seen = { seq: settledCommitted.seq, attachments: record.seen?.attachments ?? [] }
      nextLocal.set(requestId, {
        echo: record.echo,
        accepted: true,
        ...(record.admitted === true ? { admitted: true } : {}),
        ...(record.idleAtStart === true ? { idleAtStart: true } : {}),
        seen,
      })
      continue
    }
    nextLocal.set(requestId, record)
  }

  // 2. Derive the single UI display: committed settlements (in commit seq order) precede live admitting rows.
  const isObserved = (message: UserMessage): boolean => {
    if (durable.messageIds.has(message.id)) return true
    const rpcId = userRpcId(message)
    return rpcId !== undefined && durable.byRpc.has(rpcId)
  }
  const localById = new Map<SessionRequestId, LocalSubmissionRecord>()
  for (const [requestId, record] of nextLocal) {
    if (record.accepted) localById.set(requestId, record)
  }

  const matchLocal = (items: readonly UserMessage[]): InboxDisplayItem[] => items.flatMap<InboxDisplayItem>((item) => {
    if (isObserved(item)) return []
    const rpcId = userRpcId(item)
    const record = rpcId === undefined ? undefined : localById.get(rpcId)
    if (record === undefined) return [item]
    localById.delete(record.echo.requestId)
    return [record.echo]
  })

  const prevLocalAdmittingIds = new Set<SessionRequestId>()
  const prevRemoteAdmitting = new Map<MessageId, UserMessage>()
  for (const item of prev.admitting) {
    if ('requestId' in item) prevLocalAdmittingIds.add(item.requestId)
    else prevRemoteAdmitting.set(item.id, item)
  }

  const admitting: InboxDisplayItem[] = []
  for (const entry of effectiveSettled) {
    if (entry.outcome !== 'committed') continue
    if (baselineSeq !== undefined && entry.seq <= baselineSeq) continue
    if (entry.rpcId !== undefined) {
      const record = localById.get(entry.rpcId as SessionRequestId)
      if (record !== undefined) {
        localById.delete(record.echo.requestId)
        admitting.push(record.echo)
        continue
      }
    }
    const remote = prevRemoteAdmitting.get(entry.id)
    if (remote !== undefined && !isObserved(remote)) admitting.push(remote)
  }
  admitting.push(...matchLocal(effectiveAdmitting.filter(message => message.source.kind === 'user')))

  const hostSteering = effectiveNextStep.filter(message => message.source.kind === 'user')
  const steering: InboxDisplayItem[] = matchLocal(hostSteering)
  const isHeldByLocal = (item: UserMessage): boolean => {
    const rpcId = userRpcId(item)
    return rpcId !== undefined && nextLocal.has(rpcId)
  }
  const queue: InboxDisplayItem[] = effectiveNextTurn.filter(item => !isObserved(item) && !isHeldByLocal(item))
  for (const record of localById.values()) {
    if (record.admitted === true
      || (record.seen !== undefined
        && (record.echo.placement === 'queued' || prevLocalAdmittingIds.has(record.echo.requestId)))) {
      admitting.push(record.echo)
    } else if (record.echo.placement === 'steering') {
      steering.push(record.echo)
    } else {
      queue.push(record.echo)
    }
  }

  const lastLocalIn = (items: readonly InboxDisplayItem[]): PendingSubmission | undefined =>
    items.findLast((item): item is PendingSubmission => 'requestId' in item)
  const latestLocal = lastLocalIn(steering) ?? lastLocalIn(admitting)
  const latestLocalChat = latestLocal === undefined
    ? null
    : { requestId: latestLocal.requestId, steers: latestLocal.placement === 'steering' }

  const lastHostSteering = steering.findLast((item): item is UserMessage => 'source' in item)
  const steeringId = lastHostSteering === undefined ? null : (userRpcId(lastHostSteering) ?? lastHostSteering.id)

  const hasUnsettled = queue.length > 0 || admitting.length > 0 || steering.length > 0
  const candidate: InboxDisplay = hasUnsettled
    ? { queue, admitting, steering, latestLocalChat, steeringId, hasUnsettled }
    : EMPTY_INBOX_DISPLAY
  const changed = !displaysEqual(prev, candidate)
  const display = changed ? candidate : prev

  return {
    display,
    local: nextLocal,
    accepted,
    retired,
    changed,
  }
}
