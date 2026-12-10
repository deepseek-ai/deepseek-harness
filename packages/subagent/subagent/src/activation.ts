/** Execution-period records, capacity slots, child serialization, and local result capture.
 * @module @deepseek-ai/dsh-subagent/activation
 */

import type { Agent, AgentHandle, ConsumedWorkFoldState } from '@deepseek-ai/dsh-agent'
import { foldConsumedWorkForEvent } from '@deepseek-ai/dsh-agent'
import type { SessionEvent, SessionId, SessionLogOffset, TurnEndReason } from '@deepseek-ai/dsh-session'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { AssistantOutputFold } from './assistant-output.ts'
import { epochStopReason } from './lifecycle.ts'
import { SubagentError } from './error.ts'
import type { StructuredAttachment } from './structured.ts'
import type { SubagentResult, SubagentRun, SubagentRunId } from './types.ts'

/** Process-local capacity shared by every member of a subagent tree. */
export class ActivationPool {
  private readonly slots = new Set<symbol>()

  /** Slots reserved by starting, resident, or stopping children. */
  get size(): number {
    return this.slots.size
  }

  /**
   * Reserve before reconstruction; release also tolerates unpublished rollback.
   * @param capacity - the maximum simultaneous activations in this pool.
   * @returns an idempotent slot release.
   */
  reserve(capacity: number): () => void {
    if (this.slots.size >= capacity) {
      throw new SubagentError(
        `subagent limit reached (active child limit: ${capacity}); wait for an existing child to finish `
        + 'or complete this work with the current agents',
        'ACTIVATION_LIMIT_REACHED',
      )
    }
    const slot = Symbol()
    this.slots.add(slot)
    return () => { this.slots.delete(slot) }
  }
}

/**
 * One residency epoch for a local child or an external execution.
 * The manager owns admission, execution handles, and resource release.
 */
interface ActivationBase {
  /** Return this epoch's slot after its handle has finished disposal. */
  readonly releaseSlot: () => void
  /** The durable child this Activation is an epoch of. */
  readonly childId: SessionId
  /** Unique identity shared by this residency epoch's start/end event pair. */
  readonly runId: SubagentRunId
  /** Provider recorded at creation, retained across cold resumes. */
  readonly provider: string
  /** Exact live subagent tree root owning this instance and its shared capacity. */
  readonly root: Agent
  /** Verified creation ancestors, from subagent tree root to direct creator. */
  readonly ancestors: readonly SessionId[]
  /** Slash-separated names from the root; undefined when this child or a creator below the root has no name. */
  readonly path: string | undefined
  readonly delivery: 'parent' | 'caller'
  readonly result: PromiseWithResolvers<SubagentResult>
  /** Published synchronously before teardown; subsequent callers share this transaction. */
  closing: Promise<void> | undefined
  /**
   * Whether local input was accepted or external startup completed, including
   * any required catalog publication. Until then, teardown owes the parent no
   * settlement notice, even if this epoch's start event was already published.
   */
  accepted: boolean
  /**
   * Whether this local epoch was restored only to record durable child state.
   * It holds no capacity slot, publishes no lifecycle events, admits no input,
   * and closes before its child lock is released.
   */
  readonly maintenance: boolean
}

/** Resources retained only for the selected execution kind. */
export type ActivationResource =
  | {
    readonly kind: 'local'
    readonly handle: AgentHandle
    /** Fold of every child event committed since this epoch began. */
    readonly output: AssistantOutputFold
    /** {@link foldConsumedWorkForEvent} state over the same events; `undefined` before the first. */
    work: ConsumedWorkFoldState | undefined
    /** The first error each fold threw; {@link captureLocalResult} rethrows it. */
    outputFailure: { error: unknown } | undefined
    workFailure: { error: unknown } | undefined
    readonly structured: StructuredAttachment | undefined
    /** Latest live failure not superseded by a later committed turn ending. */
    failureAt: SessionLogOffset | undefined
    /** Renewed when local settlement must recheck input. */
    poke: PromiseWithResolvers<void>
    /**
     * Whether this child's settlement notice omits its closing text: true while
     * the child's last logged tool call was a message to its direct parent and
     * no input was claimed since.
     */
    omitClosingText: boolean
  }
  | {
    readonly kind: 'external'
    readonly run: SubagentRun
    readonly controller: AbortController
  }

/** One managed execution period with its provider-specific resources. */
export type Activation = ActivationBase & ActivationResource

/** Local residency with input admission and Session-backed result capture. */
export type LocalActivation = Extract<Activation, { kind: 'local' }>

/**
 * Read the live Agent retained by local execution.
 * @param activation - the managed local or external execution.
 * @returns the local Agent, absent for an external run.
 */
export function activationAgent(activation: Activation): Agent | undefined {
  return activation.kind === 'local' ? activation.handle.agent : undefined
}

/**
 * Require local residency before accepting further input.
 * @param activation - execution targeted by message delivery.
 * @returns the local activation.
 * @throws when the external backend cannot accept another message.
 */
export function requireLocalActivation(activation: Activation): LocalActivation {
  switch (activation.kind) {
    case 'local': return activation
    case 'external':
      throw new SubagentError(`subagent "${activation.childId}" does not accept follow-up input`, 'NOT_CONTINUABLE')
    /* v8 ignore next 2 -- Both execution kinds are handled above. */
    default: return assertNever(activation)
  }
}

/**
 * Retain local failures whose turn ending could not be committed.
 * @param activation - exact local Agent and epoch receiving the scoped observers.
 * @param wake - notify its settlement watcher when failure changes readiness.
 */
export function observeLocalFailure(activation: LocalActivation, wake: () => void): void {
  const child = activation.handle.agent
  child.ctx.on('agent/error', ({ agent }) => {
    if (agent !== child) return
    activation.failureAt = child.session.seq
    wake()
  })
  child.ctx.on('session/event', (session, event) => {
    if (session === child.session && event.type === 'turn/end'
      && activation.failureAt !== undefined && event.seq >= activation.failureAt) {
      activation.failureAt = undefined
    }
  })
}

/**
 * Fold one committed child event into the result its epoch settles with.
 * `session/event` dispatch discards a listener exception, so each fold keeps
 * its first one and stops; {@link captureLocalResult} rethrows it.
 * @param activation - the resident local execution that owns the child.
 * @param event - the child Session event just committed.
 */
export function foldLocalResult(activation: LocalActivation, event: SessionEvent): void {
  if (activation.outputFailure === undefined) {
    try {
      activation.output.push(event)
    } catch (error: unknown) {
      activation.outputFailure = { error }
    }
  }
  if (activation.workFailure === undefined) {
    try {
      activation.work = foldConsumedWorkForEvent(activation.work, event)
    } catch (error: unknown) {
      activation.workFailure = { error }
    }
  }
}

/**
 * Say why the accounting turn ended when the stop reason alone hides it: an
 * error by its code and any HTTP status, omitting its message, which may carry
 * a raw response body, and a stop the user requested.
 * @param ending - the accounting turn's recorded ending, if any.
 * @returns the diagnostic text, or `undefined` for every other ending.
 */
function endingDiagnostic(ending: TurnEndReason | undefined): string | undefined {
  if (ending?.kind === 'error') {
    const { code, status } = ending.error
    return `Subagent failure (code: ${code}${status === undefined ? '' : `; HTTP status: ${status}`})`
  }
  if (ending?.kind === 'aborted' && ending.reason.kind === 'user') return 'The user stopped this subagent.'
  return undefined
}

/**
 * Capture local output and retain failures without a later committed turn ending.
 * @param activation - the settled local execution and any structured result.
 * @returns final output, stop reason, committed structured value, and, when the
 *   accounting turn failed or the user stopped it, a diagnostic saying so.
 * @throws the first error a fold of this epoch's events threw; the stop-reason
 *   fold is not consulted after a retained live failure.
 */
export function captureLocalResult(activation: LocalActivation): SubagentResult {
  if (activation.outputFailure !== undefined) throw activation.outputFailure.error
  if (activation.failureAt === undefined && activation.workFailure !== undefined) throw activation.workFailure.error
  const output = activation.output.collect() ?? []
  const stopReason = activation.failureAt === undefined ? epochStopReason(activation.work ?? { droppedUnrun: false }) : 'error'
  const diagnostic = activation.failureAt === undefined ? endingDiagnostic(activation.work?.end?.data.reason) : undefined
  const result: SubagentResult = diagnostic === undefined ? { output, stopReason } : { output, stopReason, diagnostic }
  const structured = activation.structured
  if (structured !== undefined) {
    const captured = structured.captured()
    if (captured !== undefined) return { ...result, structured: captured.value }
    if (stopReason === 'completed') return { output, stopReason: 'error' }
  }
  return result
}

/** Serialize each durable child's delivery, release, and disposal. */
export class ChildLock {
  private tails = new Map<SessionId, Promise<unknown>>()

  /**
   * Run `operation` after every previously queued operation for `childId`.
   * @param childId - the durable child whose operations are linearized.
   * @param operation - the critical section to run in order.
   * @returns the operation's own settlement.
   */
  run<T>(childId: SessionId, operation: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(childId) ?? Promise.resolve()
    const result = previous.then(operation, operation)
    // Absorb rejections in the chaining tail so one failed critical section
    // cannot reject an unrelated later caller.
    const tail = result.then(() => undefined, () => undefined)
    this.tails.set(childId, tail)
    void tail.then(() => {
      if (this.tails.get(childId) === tail) this.tails.delete(childId)
    })
    return result
  }
}
