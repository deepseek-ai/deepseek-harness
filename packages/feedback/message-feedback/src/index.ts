/**
 * Canonical Session-log feedback for finalized assistant messages.
 * @module @deepseek-ai/dsh-message-feedback
 */

import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import s from '@deepseek-ai/schemastery'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session/types'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { messageFeedbackProjection, type MessageFeedbackState, type ProjectedItem } from './message-feedback-projection.ts'
import { TypertRemoteService, Remote } from '@deepseek-ai/dsh-typert-protocol'
import type {
  MessageFeedbackDeleteRequest,
  MessageFeedbackDeleteResult,
  MessageFeedbackFailure,
  MessageFeedbackItem,
  MessageFeedbackListResult,
  MessageFeedbackNoteBlank,
  MessageFeedbackNoteTooLarge,
  MessageFeedbackPutRequest,
  MessageFeedbackPutResult,
  MessageFeedbackRejected,
  MessageFeedbackSuccess,
  MessageFeedbackVersion,
  MessageFeedbackVersionConflict,
} from './types.ts'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'

export type * from './types.ts'

/** Required deployment policy for optional notes. */
export interface Config {
  /** Maximum UTF-8 byte length accepted for one note. */
  readonly maxNoteBytes: number
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    messageFeedback: MessageFeedbackService
  }
}

type Mutation = Pick<SessionEvent<'feedback/message-put'>, 'type' | 'data'>
  | Pick<SessionEvent<'feedback/message-delete'>, 'type' | 'data'>
type Append = (event?: Mutation) => Promise<void>
type ResolvedNote = MessageFeedbackSuccess<string | undefined>
  | MessageFeedbackRejected<MessageFeedbackNoteBlank | MessageFeedbackNoteTooLarge>

/** Return a caller-owned immutable value, detached from the log. */
function snapshotItem(item: ProjectedItem): MessageFeedbackItem {
  return Object.freeze({
    messageId: item.messageId as MessageId,
    rating: item.rating,
    ...item.note === undefined ? {} : { note: item.note },
    ...item.category === undefined ? {} : { category: item.category },
    version: item.version as MessageFeedbackVersion,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  })
}

function success<T>(value: T): MessageFeedbackSuccess<T> {
  return Object.freeze({ ok: true, value })
}

function rejected<E extends MessageFeedbackFailure>(error: E): MessageFeedbackRejected<E> {
  return Object.freeze({ ok: false, error: Object.freeze(error) })
}

/**
 * Canonical message-feedback service. Every operation receives a live Session
 * resolved for the call: Typert maps the wire `sessionId` through the
 * configured Session lookup, which resumes a stored Session before the call
 * arrives. Mutations append to the live log; `list` reads the final state of
 * the Session's feedback projection.
 */
export class MessageFeedbackService extends TypertRemoteService {
  static inject = ['sessions', 'sessionProjections']

  /** Loader validation for the required note-size policy. */
  static Config: s<Config> = s.object({
    maxNoteBytes: s.number().step(1).min(1).required(),
  })

  private readonly maxNoteBytes: number
  private readonly operationTails = new Map<SessionId, Promise<void>>()
  private feedbackProjection!: ProjectionHandle<MessageFeedbackState>
  private mutationAdmissionOpen = true

  /**
   * @param ctx - Host context carrying Session persistence and live owners.
   * @param config - Required note-size policy.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'messageFeedback')
    if (!Number.isSafeInteger(config.maxNoteBytes) || config.maxNoteBytes < 1) {
      throw new TypeError('message-feedback: maxNoteBytes must be a positive safe integer')
    }
    this.maxNoteBytes = config.maxNoteBytes
  }

  protected async [Service.init](): Promise<void> {
    this.feedbackProjection = await this.ctx.sessionProjections.register(messageFeedbackProjection)
    this.ctx.effect(() => async () => {
      this.mutationAdmissionOpen = false
      await Promise.all(this.operationTails.values())
    }, 'message-feedback.drain')
  }

  /**
   * Read current feedback from the resolved live Session's projection state.
   * Typert resolves the wire session id through the configured `session`
   * lookup, so a stored Session is resumed before this method runs and a
   * Session that cannot be resolved rejects outside the service.
   * @param session - live Session resolved by Typert from the wire session id.
   * @returns immutable current items in log order.
   */
  @Remote('list')
  list(session: Session): Promise<MessageFeedbackListResult> {
    return this.enqueue(session.id, () => Promise.resolve(success(Object.freeze({
      items: Object.freeze(this.stateOf(session).items.map(snapshotItem)),
    }))))
  }

  /**
   * Create or replace feedback after checking its current version.
   * Matching no-ops retain the version and append no event.
   * @param session - live Session resolved by Typert from the wire session id.
   * @param request - desired value and observed item version.
   * @returns the durable item or an explicit business failure.
   */
  @Remote('put')
  put(session: Session, request: MessageFeedbackPutRequest): Promise<MessageFeedbackPutResult> {
    const note = this.resolveNote(request.note)
    if (!note.ok) return Promise.resolve(note)
    return this.enqueue(session.id, () => this.applyToLiveSession(session, async (append) => {
      const state = this.stateOf(session)
      if (!state.targets.includes(request.messageId)) {
        return rejected({ code: 'target-not-found', sessionId: session.id, messageId: request.messageId })
      }
      const existing = state.items.find(item => item.messageId === request.messageId)
      if (request.ifVersion !== (existing?.version ?? null)) {
        return rejected(this.versionConflict(existing ?? null))
      }
      if (existing !== undefined && existing.rating === request.rating && existing.note === note.value
        && existing.category === request.category) {
        await append()
        return success(snapshotItem(existing))
      }
      const now = Date.now()
      const item: MessageFeedbackItem = {
        messageId: request.messageId,
        rating: request.rating,
        ...(note.value === undefined ? {} : { note: note.value }),
        ...(request.category === undefined ? {} : { category: request.category }),
        version: randomUUID() as MessageFeedbackVersion,
        createdAt: existing?.createdAt ?? now,
        updatedAt: existing === undefined ? now : Math.max(now, existing.updatedAt),
      }
      await append({ type: 'feedback/message-put', data: { sessionId: session.id, item } })
      return success(snapshotItem(item))
    }))
  }

  /**
   * Delete one item after checking its version; absence succeeds without an event.
   * @param session - live Session resolved by Typert from the wire session id.
   * @param request - message and observed item version.
   * @returns the stable absent postcondition or an explicit failure.
   */
  @Remote('delete')
  delete(session: Session, request: MessageFeedbackDeleteRequest): Promise<MessageFeedbackDeleteResult> {
    return this.enqueue(session.id, () => this.applyToLiveSession(session, async (append) => {
      const existing = this.stateOf(session).items.find(item => item.messageId === request.messageId)
      if (existing !== undefined) {
        if (request.ifVersion !== existing.version) return rejected(this.versionConflict(existing))
        await append({ type: 'feedback/message-delete', data: { sessionId: session.id, messageId: request.messageId } })
      } else {
        await append()
      }
      return success(Object.freeze({ absent: true as const }))
    }))
  }

  /** Read the final projection state of a live Session. */
  private stateOf(session: Session): MessageFeedbackState {
    return this.feedbackProjection.stateOf(session)
  }

  /**
   * Run one material mutation against the resolved live Session: append through
   * the Session and await its durability flush listeners.
   * @param live - live Session receiving the mutation.
   * @param operation - projection-state comparison and append work.
   * @returns the operation result.
   */
  private async applyToLiveSession<T>(
    live: Session,
    operation: (append: Append) => T | Promise<T>,
  ): Promise<T> {
    const sessionId = live.id
    return operation(async (event) => {
      if (event !== undefined) {
        live.append(event.type, event.data)
      }
      if (!(await this.ctx.sessions.flush(live))) {
        throw new Error(
          `message-feedback: no durability listener participated for live session '${sessionId}'`,
        )
      }
    })
  }

  private resolveNote(note: string | undefined): ResolvedNote {
    if (note === undefined) return success(undefined)
    if (note.trim().length === 0) return rejected({ code: 'note-blank' })
    const actualBytes = Buffer.byteLength(note, 'utf8')
    if (actualBytes > this.maxNoteBytes) {
      return rejected({ code: 'note-too-large', maxBytes: this.maxNoteBytes, actualBytes })
    }
    return success(note)
  }

  private versionConflict(current: ProjectedItem | null): MessageFeedbackVersionConflict {
    return { code: 'version-conflict', current: current === null ? null : snapshotItem(current) }
  }

  /** Serialize complete operations and drain their handles before disposal. */
  private enqueue<T>(sessionId: SessionId, operation: () => Promise<T>): Promise<T> {
    if (!this.mutationAdmissionOpen) return Promise.reject(new Error('message-feedback: service is disposing'))
    const previous = this.operationTails.get(sessionId) ?? Promise.resolve()
    const result = previous.then(operation)
    const tail = result.then(() => undefined, () => undefined)
    this.operationTails.set(sessionId, tail)
    return result.finally(() => {
      if (this.operationTails.get(sessionId) === tail) this.operationTails.delete(sessionId)
    })
  }
}

export default MessageFeedbackService
