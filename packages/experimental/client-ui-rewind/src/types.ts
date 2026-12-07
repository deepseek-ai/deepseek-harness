/**
 * Types both faces of the rewind plugin share: the `rewind.rewind` Remote
 * request, response, and failure details. Types only.
 */
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Another rewind of `sessionId` is already in flight on the Host. */
    'rewind/in-flight': { readonly sessionId: SessionId }
  }
}

/** `rewind.rewind` request: the source conversation and the sent `user/message` to retract. */
export interface RewindRequest {
  readonly sessionId: SessionId
  /** The `user/message` to retract; the new Session continues from the completed prefix before its Turn, without this message. */
  readonly retractedUserMessageId: MessageId
}

/** `rewind.rewind` response: the new Session that continues in the source's place and whether the source was archived. */
export interface RewindResponse {
  readonly newSessionId: SessionId
  /** Whether the Host committed the source archive; `false` when the archive failed after the child was published. */
  readonly sourceArchived: boolean
}
