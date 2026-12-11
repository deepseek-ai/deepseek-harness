/**
 * Types both faces of the side conversation plugin share: the `sidechat.fork`
 * and `sidechat.archiveUnused` Remote requests and values, the record a source
 * Session keeps for each side conversation, and the projection that lists them.
 * Types only.
 */
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** `sidechat.fork` request: the source conversation and optional localized title prefix; the Host selects the cut. */
export interface SidechatForkRequest {
  readonly sessionId: SessionId
  readonly titlePrefix?: string
}

/** `sidechat.fork` value: the side conversation's Session identity. */
export interface SidechatForkValue {
  readonly sessionId: SessionId
}

/** `sidechat.archiveUnused` request: the side conversation whose last visible tab in a window closed. */
export interface SidechatArchiveUnusedRequest {
  readonly sessionId: SessionId
}

/** `sidechat.archiveUnused` value: whether the Host archived the side conversation as unused. */
export interface SidechatArchiveUnusedValue {
  readonly archived: boolean
}

/** Record name under which a source Session keeps each side conversation forked from it. */
export type SidechatForkedRecordType = 'plugin:client-ui-sidechat/forked'

/**
 * One side conversation, recorded on its source when the side conversation is
 * first used. `sourceId` names the Session the record was written to: a fork of
 * that Session inherits the record with the rest of the log, and the fork's
 * own list skips every record whose `sourceId` is not the fork itself.
 */
export interface SidechatForkedRecord {
  readonly sourceId: SessionId
  readonly childId: SessionId
  readonly childCreatedAt: number
}

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** A side conversation forked from the Session carrying the record. */
    'plugin:client-ui-sidechat/forked': SidechatForkedRecord
  }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** The Session's own used side conversations in first-use order, excluding fork-inherited records. */
    sideConversations: SessionId[]
  }
}
