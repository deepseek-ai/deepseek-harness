/** Session-owned observable state excluding Conversation target data. */
import type { UserMessage } from '@deepseek-ai/dsh-llm/types'
import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SubagentAddress } from '@deepseek-ai/dsh-subagent/client'
import type { RemoteFailure } from '@deepseek-ai/dsh-typert-protocol'
import type { SessionRequestId } from '../../types.ts'

/** One image displayed by a local submission echo before durable admission. */
export interface PendingSubmissionImage {
  /** Browser-owned preview URL; its lifecycle belongs to the submitter, never this snapshot. */
  readonly previewUrl: string
  /** Browser file name, when the file had one. */
  readonly name?: string
  /** Intrinsic pixel width, when the submitter has probed it. */
  readonly width?: number
  /** Intrinsic pixel height, when the submitter has probed it. */
  readonly height?: number
}

/** Image branch of a local submission echo attachment. */
export interface PendingSubmissionImageAttachment {
  readonly type: 'image'
  readonly value: PendingSubmissionImage
}

/** File branch of a local submission echo attachment. */
export interface PendingSubmissionFileAttachment {
  readonly type: 'file'
  readonly value: FileAttachmentRef
}

/** One attachment displayed by a local submission echo, in prompt order. */
export type PendingSubmissionAttachment =
  | PendingSubmissionImageAttachment
  | PendingSubmissionFileAttachment

/** Delivery surface for a local submission echo (`queued` for `queue` mode; `steering` for `steer` mode). */
export type PendingSubmissionPlacement = 'queued' | 'steering'

/**
 * One local prompt-submission echo: registered when a submission begins and
 * published once the Host accepts the prompt, so the conversation shows the
 * message before its durable admission completes. Client-memory only — reload
 * and reconnect rebuild the conversation from durable events alone.
 */
export interface PendingSubmission {
  /** The prompt RPC identity; the durable `user/message` source echoes it as `rpcId`. */
  readonly requestId: SessionRequestId
  /** Delivery surface derived from the prompt mode (`queued` or `steering`); Host `inbox` projection owns live placement. */
  readonly placement: PendingSubmissionPlacement
  /** Client wall-clock ms when the submission began. */
  readonly time: number
  /** Prompt text exactly as it will be sent (one text block). */
  readonly text: string
  /** Ordered image previews and durable file metadata matching the prompt attachments. */
  readonly attachments: readonly PendingSubmissionAttachment[]
}

/** One QueueDock or ChatFlow input row: either a local submission echo or a Host-projected Inbox message. */
export type InboxDisplayItem = PendingSubmission | UserMessage

/**
 * Reconciled client-side display of unsettled inputs across QueueDock and Chat,
 * derived from local submissions, the Host `inbox` projection, and durable
 * `user/message` history in the Session event window.
 */
export interface InboxDisplay {
  /** QueueDock rows: Host `next-turn` messages followed by accepted local `queued` echoes not yet in Host Inbox. */
  readonly queue: readonly InboxDisplayItem[]
  /** Chat rows claimed by `preStep()` (plus retained `committed` rows awaiting durable `user/message`), rendered above `RunningStatus`. */
  readonly admitting: readonly InboxDisplayItem[]
  /**
   * Chat pending steering rows (`next-step` user messages plus accepted local
   * `steering` echoes not yet in Host Inbox), rendered below `RunningStatus`.
   */
  readonly steering: readonly InboxDisplayItem[]
  /** Latest local submission currently rendered in Chat (`admitting` or `steering`), for own-input scroll follow. */
  readonly latestLocalChat: {
    readonly requestId: SessionRequestId
    readonly steers: boolean
  } | null
  /** Stable identity of the latest Host-projected `steering` row, for remote steering scroll follow. */
  readonly steeringId: string | null
  /** Whether any unsettled human or queued input is active (`queue`, `admitting`, or `steering`). */
  readonly hasUnsettled: boolean
}

/** Stable empty reconciled Inbox display for Sessions with no unsettled inputs. */
export const EMPTY_INBOX_DISPLAY: InboxDisplay = Object.freeze({
  queue: Object.freeze([]),
  admitting: Object.freeze([]),
  steering: Object.freeze([]),
  latestLocalChat: null,
  steeringId: null,
  hasUnsettled: false,
})

/** History-open lifecycle of a Session event window. */
export type OpenState = 'cold' | 'loading' | 'open' | 'error'

/** Send/stop failure surfaced by Session consumers. */
export interface PromptError {
  readonly op: 'send' | 'stop'
  readonly error: RemoteFailure
}

/** Immutable Session lifecycle and control snapshot. */
export interface SessionSnapshot {
  /** Original project directory from the Session header, absent until a catalog row or the follow opening supplies it. */
  readonly cwd?: string
  readonly sessionId: SessionId
  /** Reconciled QueueDock and Chat display of unsettled local submissions and Host Inbox rows. */
  readonly inbox: InboxDisplay
  readonly running: boolean
  readonly subagent: {
    readonly address: SubagentAddress
  } | null
  /** Whether the Host Session list omits this Session: true after `api-session/removed`, false again once the Host adds or lists it. */
  readonly removed: boolean
  readonly openState: OpenState
  readonly openError: RemoteFailure | null
  readonly hasMore: boolean
  /** This Client Session has exposed an incomplete history window; remains true across replacements. */
  readonly historyWasPartial: boolean
  /** Whether historyLoadStatus is loading, including Turn-jump requests. */
  readonly loadingOlder: boolean
  /** History request status; pendingConsumption retains an unpublished ordinary page. */
  readonly historyLoadStatus: 'idle' | 'loading' | 'pendingConsumption' | 'error'
  readonly promptError: PromptError | null
  readonly blank: boolean
  readonly lastAgentError: string | null
  /** A prompt call has begun on this Client Session object. */
  readonly promptAttempted: boolean
  /** The first accepted prompt has not reached a durable `turn/start` event. */
  readonly awaitingFirstTurn: boolean
}
