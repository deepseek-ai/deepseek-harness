/**
 * Types both faces of the rewind plugin share: the `rewind.rewind` Remote
 * request and value. Types only.
 */
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** `rewind.rewind` request: the conversation and the sent message to retract. */
export interface RewindRequest {
  readonly sessionId: SessionId
  /** The `user/message` to retract; the child continues from the completed prefix before its Turn. */
  readonly messageId: MessageId
}

/** `rewind.rewind` value: the Session that continues in the source's place. */
export interface RewindValue {
  readonly sessionId: SessionId
  /** Whether the Host committed the source archive; `false` when the archive failed after the child was published. */
  readonly sourceArchived: boolean
}
