/**
 * The outward session face. Feature packages never see the concrete Session
 * class: components read lifecycle state through `useSession` (the
 * ObservableSnapshot half), and orchestration code calls the behavior verbs
 * below — nothing else. Widening this interface is the explicit act of
 * widening what features may do to a session (and what every test fixture
 * must stub); implementation-internal wire-frame dispatch stays on the class,
 * invisible out here.
 */
import type { FileAttachmentRef, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment/types'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import type { SessionId, SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { PromptContentPart, QueueAction, SessionRequestId } from '../../types.ts'
import type { PendingSubmissionAttachment, SessionSnapshot } from './snapshot.ts'

/**
 * Why a local submission echo retired: `observed` when its durable `user/message`
 * event, Host `inbox['next-turn']` row, or a reconnect baseline past its last
 * projected sequence superseded it (with admitted attachment references in prompt
 * order); `failed` when it was abandoned or rejected before acceptance, canceled
 * in `admitting.settled`, or discarded by `Session.dispose()`.
 */
export type PendingSubmissionRetirement =
  | {
    readonly reason: 'observed'
    readonly attachments: readonly (ImageAttachmentRef | FileAttachmentRef)[]
  }
  | { readonly reason: 'failed' }

/** Input registering one local submission echo ahead of its prompt call. */
export interface BeginSubmissionInput {
  /** Delivery mode used with the upcoming prompt. */
  readonly mode: 'queue' | 'steer'
  /** Prompt text exactly as the upcoming prompt will send it. */
  readonly text: string
  /** Ordered image previews and durable file metadata matching the upcoming prompt attachments. */
  readonly attachments: readonly PendingSubmissionAttachment[]
  /**
   * Called once when the Host accepted the prompt, in the same update that
   * publishes the echo, whether the receipt or an Inbox row showed it first.
   */
  readonly onAccept?: () => void
  /** Settlement callback fired exactly once when the echo retires. */
  readonly onRetire?: (retirement: PendingSubmissionRetirement) => void
}

/** One registered submission echo: the identity its prompt must carry, and the pre-prompt escape hatch. */
export interface SubmissionHandle {
  /** The prompt RPC identity; pass it to {@link ISession.prompt}. */
  readonly requestId: SessionRequestId
  /** Retire the echo as failed when the caller cannot reach prompt() (serialization failure); no-op after any other settlement. */
  abandon(): void
}

/** Key-addressed projection read face (the useProjection resolution path; see ProjectionValueStore). */
export interface ProjectionsFace {
  /**
   * The identity-stable bare observable for one projection key (absence is
   * an `undefined` snapshot, never a missing face).
   * @param key - projection key.
   * @returns the key's value face.
   */
  faceOf(key: string): ObservableSnapshot<unknown>
}

/** Identity plus the behavior verbs features may invoke on a session. */
export interface ISession {
  /** The session's host identity (agent id — same axis). */
  readonly sessionId: SessionId
  /** Host-computed projection values by key (the useProjection seat). */
  readonly projections: ProjectionsFace
  /** @returns The local working directory, falling back to the original project directory, or undefined if unknown. */
  workingDirectory(): string | undefined
  /** @returns The selected execution host's directory, or the local working directory when no remote host is selected. */
  executionWorkingDirectory(): string | undefined
  /**
   * Register one local submission echo before the caller serializes and sends
   * the prompt. The echo reconciles against Host `inbox` and `admitting`
   * projections and `session/follow` history inside the Session inbox reconciler,
   * and enters `snapshot.inbox` once the Host accepts the prompt: when
   * {@link prompt} reports the receipt or an Inbox row carrying the request id
   * arrives, whichever comes first. `queued` echoes retire once observed in
   * `inbox['next-turn']`; echoes claimed into `admitting.admitting` or `steering`
   * persist until their durable `user/message` arrives. Canceled settlements
   * and identified failures retire submissions that have not reached durable
   * admission.
   * @param input - echo content and the optional settlement callback.
   * @returns the minted identity for {@link prompt} plus the pre-prompt abandon path.
   */
  beginSubmission(input: BeginSubmissionInput): SubmissionHandle
  /**
   * Send a prompt into the session. The Host can hold the prompt at its
   * admission stage, so the call can stay open; acceptance publishes the
   * prompt's echo and moves a blank Session to engaging, before the call
   * returns when an Inbox row carrying the request id arrives first.
   * @param content - text plus browser-owned temporary image uploads.
   * @param mode - 'queue' appends a turn; 'steer' interrupts the running one.
   * @param signal - optional caller cancellation for the complete admission round-trip.
   * @param requestId - identity from {@link beginSubmission}; a failed identified prompt retires its echo.
   * @returns acceptance, or the business error (also mirrored into snapshot.promptError).
   */
  prompt(
    content: PromptContentPart[],
    mode: 'queue' | 'steer',
    signal?: AbortSignal,
    requestId?: SessionRequestId,
  ): Promise<RemoteResult<{ readonly accepted: true; readonly admitted?: boolean }>>
  /**
   * Resolve one stored image using this Session's gateway permission scope.
   * @param attachment - complete image reference from the folded session log.
   * @returns the supplied reference after storage verification, and decoded bytes.
   */
  readAttachment(
    attachment: ImageAttachmentRef,
  ): Promise<RemoteResult<{ attachment: ImageAttachmentRef; data: Uint8Array<ArrayBuffer> }>>
  /**
   * Apply one edit, remove, or Steer action to a still-pending queue occurrence.
   * @param itemId - agent-owned inbox occurrence identity.
   * @param action - requested queue operation.
   * @returns acceptance, or a business/transport error.
   */
  updateQueue(itemId: MessageId, action: QueueAction): Promise<RemoteResult<{ accepted: true }>>
  /**
   * Wake an idle Agent to consume already-pending queued messages in original
   * order without inserting a new prompt.
   * @returns acceptance, or a business/transport error.
   */
  resumeQueue(): Promise<RemoteResult<{ accepted: true }>>
  /**
   * Cancel the running turn. Pending queued work remains and resumes in FIFO
   * order after the Host reaches cancellation quiescence.
   * @returns acceptance, or the business error.
   */
  cancel(): Promise<RemoteResult<{ accepted: true }>>
  /**
   * Rename this session (explicit user title; pins it against automatic
   * regeneration).
   * @param title - raw title text (the host normalizes acceptance).
   * @returns the normalized accepted title and its event seq, or the business error.
   */
  rename(title: string): Promise<RemoteResult<{ title: string; seq: SessionSeq }>>
  /**
   * Extend history by at least 50 messages and two Turn starts, including a
   * partial Turn at the window's beginning. Stop at 500 messages or history
   * exhaustion even when those minima cannot be met. At most one page may be
   * loading or awaiting consumption; live events remain independently visible.
   * @param options - deferConsumption keeps the page unpublished until consumeOlder; omitted consumes before completion.
   * @returns request completion; failures and no progress set snapshot.historyLoadStatus to error.
   */
  loadOlder(options?: { deferConsumption?: boolean }): Promise<void>
  /**
   * Publish the prepared page synchronously if its generation and starting cursor still match.
   * A terminal empty page may publish hasMore=false; an invalidated page is discarded.
   * @returns whether a prepared page was published; false while loading, absent, or invalidated.
   */
  consumeOlder(): boolean
  /**
   * Page history backwards until the window covers `seq` (inclusive) — the
   * turn-jump loader. Repeated calls while a jump is paging lower its shared
   * target and return the in-flight completion; `snapshot.loadingOlder` is
   * the busy signal for the whole jump.
   * Each page uses the same Turn alignment as loadOlder, with a 200-message
   * minimum. The 500-message limit applies per page, not to the whole jump.
   * Older pages publish together at completion, including successful pages
   * before a later failure; live events remain independently visible.
   * @param seq - durable event seq the window must reach (a turn's `turn/start` seq).
   * @returns completion once covered, exhausted, superseded, or failed soft.
   */
  loadThrough(seq: SessionSeq): Promise<void>
  /**
   * Execute one slash-command line against this session's agent — pure
   * admission semantics (the host executor durably logs the lifecycle).
   * @param line - the full command line, leading slash included.
   * @returns the admission result, or the Remote face's error branch.
   */
  command(line: string): Promise<RemoteResult<{ matched: boolean }>>
}

/**
 * The full outward face: behavior verbs plus the Session lifecycle read side
 * (the `useSession` hook source). This is the type carried by
 * `SessionBinding.session` and the provide channel.
 */
export type SessionFace = ISession & ObservableSnapshot<SessionSnapshot>
