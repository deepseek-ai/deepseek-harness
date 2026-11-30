/**
 * Types both faces of the side conversation plugin share: the record a source
 * Session keeps for each side conversation and the projection that lists them.
 * Types only.
 */
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Record name under which a source Session keeps each side conversation forked from it. */
export type SidechatForkedRecordType = 'plugin:client-ui-sidechat/forked'

/** One side conversation, recorded on its source when the side conversation is created. */
export interface SidechatForkedRecord {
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
    /** The Session's own side conversations in creation order, excluding fork-inherited records. */
    sideConversations: SessionId[]
  }
}
