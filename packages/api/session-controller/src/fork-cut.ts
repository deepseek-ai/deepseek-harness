/**
 * Fork cut resolution: maps the cut a fork caller names to the inclusive event
 * seq its child inherits through, over the stored events of the source.
 */

// Type-only: the `agent/inbox/spliced` member of SessionEventMap.
import type {} from '@deepseek-ai/dsh-agent'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { assertNever } from '@deepseek-ai/dsh-util-values'

/**
 * The cut a fork caller names. Every kind resolves over stored events only, so
 * the interrupted-turn closers a cold read appends in memory are never selected.
 */
export type ForkCut =
  /** The named event. */
  | { readonly kind: 'exact'; readonly seq: SessionSeq }
  /** The last completed turn and the standalone events after it. */
  | { readonly kind: 'latest-completed-turn' }
  /** The last stored event of a Session that has started a turn, a running turn included. */
  | { readonly kind: 'latest-started' }
  /** Immediately before one `user/message` that a turn admitted. */
  | { readonly kind: 'message-before'; readonly messageId: MessageId }

/**
 * Whether an event ends the standalone tail that follows a completed turn or a
 * completed step: the next turn or step, an admitted message, or queued input.
 */
function endsStandaloneTail(event: SessionEvent): boolean {
  return event.type === 'turn/start' || event.type === 'step/start' || event.type === 'agent/inbox/spliced'
    || (event.type === 'user/message' && event.surfaceOp === 'append')
}

/** The last event of the run of standalone events that follows `from`; `from` itself when none follows. */
function throughStandaloneTail(stored: readonly SessionEvent[], from: SessionEvent): SessionEvent {
  let last = from
  for (const next of stored.slice(from.seq + 1)) {
    if (endsStandaloneTail(next)) break
    last = next
  }
  return last
}

/** Whether an event is a context snapshot a step appends after its input, such as the runtime context. */
function isContextSnapshot(event: SessionEvent): boolean {
  return event.type === 'user/message' && 'form' in event.data.source && event.data.source.form === 'snapshot'
}

/**
 * The cut immediately before one message. The first message of a turn's first
 * step resolves to the completed prefix before that turn, so the turn's opening
 * `turn/start` and `step/start` are not inherited. The first message of a later
 * step resolves to the previous step's `step/end` and its standalone tail, which
 * keeps the turn's completed steps. A later message of the same step resolves to
 * the last event before it that is not a context snapshot, which keeps the
 * step's earlier input.
 */
function boundaryBeforeMessage(stored: readonly SessionEvent[], messageId: MessageId): SessionEvent | undefined {
  const message = stored.find(event => event.type === 'user/message' && event.data.id === messageId)
  if (message === undefined) return undefined
  const before = stored.slice(0, message.seq)
  const turnStart = before.findLast(event => event.type === 'turn/start')
  // A message after its turn ended, such as a compaction replacement, belongs to no turn.
  if (turnStart === undefined || before.some(event => event.seq > turnStart.seq && event.type === 'turn/end')) return undefined
  const stepStart = before.findLast(event => event.seq > turnStart.seq && event.type === 'step/start')
  if (stepStart === undefined) return undefined
  const sameStep = before.filter(event => event.seq > stepStart.seq && !isContextSnapshot(event))
  if (sameStep.some(event => event.type === 'user/message')) return sameStep.at(-1)
  const previousStepEnd = before.findLast(event => event.seq > turnStart.seq && event.seq < stepStart.seq && event.type === 'step/end')
  const completed = previousStepEnd ?? before.findLast(event => event.seq < turnStart.seq && event.type === 'turn/end')
  return completed === undefined ? undefined : throughStandaloneTail(stored, completed)
}

/**
 * Resolve a fork cut over the stored events of one source.
 * @param stored - the source's stored events, contiguous from seq 0; in-memory read-time closers excluded.
 * @param cut - the cut the caller names.
 * @returns the inclusive event seq the child inherits through, or undefined when no stored event satisfies the cut.
 */
export function resolveForkBoundary(stored: readonly SessionEvent[], cut: ForkCut): SessionSeq | undefined {
  switch (cut.kind) {
    case 'exact':
      return stored[cut.seq]?.seq === cut.seq ? cut.seq : undefined
    case 'latest-completed-turn': {
      const turnEnd = stored.findLast(event => event.type === 'turn/end')
      return turnEnd === undefined ? undefined : throughStandaloneTail(stored, turnEnd).seq
    }
    case 'latest-started':
      return stored.some(event => event.type === 'turn/start') ? stored.at(-1)?.seq : undefined
    case 'message-before':
      return boundaryBeforeMessage(stored, cut.messageId)?.seq
    /* v8 ignore next 2 -- closed ForkCut union exhaustiveness guard */
    default:
      return assertNever(cut)
  }
}

/**
 * Describe why a source has no stored event that satisfies a cut.
 * @param sessionId - source Session named in the report.
 * @param stored - the source's stored events.
 * @param cut - the cut that resolved to no event.
 * @returns the caller-facing `session/fork-unavailable` message.
 */
export function forkUnavailableMessage(sessionId: SessionId, stored: readonly SessionEvent[], cut: ForkCut): string {
  switch (cut.kind) {
    case 'exact':
      return `event ${String(cut.seq)} does not exist in session "${sessionId}" (last seq: ${String(stored.at(-1)?.seq ?? 'none')})`
    case 'latest-completed-turn':
      return `session "${sessionId}" has no completed turn to fork from`
    case 'latest-started':
      return `session "${sessionId}" has no started turn to fork from`
    case 'message-before':
      return `session "${sessionId}" has no stored cut before message "${cut.messageId}"`
    /* v8 ignore next 2 -- closed ForkCut union exhaustiveness guard */
    default:
      return assertNever(cut)
  }
}
