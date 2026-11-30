/** The source Session's list of side conversations, folded from its own `plugin:client-ui-sidechat/forked` records. */
import { z } from 'zod'
import { brandNumber, brandString } from '@deepseek-ai/dsh-brand'
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent, SessionHeader, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { SidechatForkedRecord, SidechatForkedRecordType } from './types.ts'

/** The record name; one constant so the writer and the fold agree. */
export const FORKED_RECORD: SidechatForkedRecordType = 'plugin:client-ui-sidechat/forked'

/** Host fold state: the inherited prefix to skip and the side conversation ids found after it. */
export interface SideConversationsState {
  readonly inheritedEventCount: SessionLogOffset
  readonly ids: readonly SessionId[]
}

const sessionIdSchema = z.string().min(1).transform(value => brandString<SessionId>(value))
const recordSchema: z.ZodType<SidechatForkedRecord> = z.object({
  childId: sessionIdSchema,
  childCreatedAt: z.number(),
}).strict()
const stateSchema: z.ZodType<SideConversationsState> = z.object({
  inheritedEventCount: z.number().int().nonnegative().transform(value => brandNumber<SessionLogOffset>(value)),
  ids: z.array(sessionIdSchema),
}).strict()

/**
 * The side conversations a Session forked, in creation order. Records in the
 * fork-inherited prefix belong to the fork's source and are skipped, so an
 * ordinary fork of a conversation does not list the source's side
 * conversations; a record whose data an earlier build wrote differently is
 * skipped as well. The state holds one id per side conversation, which stays
 * small: side conversations are created by hand, one `/side` at a time.
 */
export const sideConversationsProjection = {
  key: 'sideConversations',
  stateVersion: 1,
  stateSchema,
  init: (_header: SessionHeader, inheritedEventCount: SessionLogOffset): SideConversationsState => ({ inheritedEventCount, ids: [] }),
  apply: (state: SideConversationsState, event: SessionEvent): SideConversationsState => {
    if (event.seq < state.inheritedEventCount) return state
    const record = pluginRecordOf(event)
    if (record?.type !== FORKED_RECORD) return state
    const parsed = recordSchema.safeParse(record.data)
    if (!parsed.success || state.ids.includes(parsed.data.childId)) return state
    return { ...state, ids: [...state.ids, parsed.data.childId] }
  },
  wire: { viewSchema: z.array(sessionIdSchema), view: (state: SideConversationsState): SessionId[] => [...state.ids] },
} satisfies ProjectionDefinition<'sideConversations', SideConversationsState>

/**
 * Record a side conversation on its source.
 * @param source - the resident source Session.
 * @param child - the side conversation's header.
 */
export function recordSideConversation(source: Session, child: SessionHeader): void {
  appendPluginRecord(source, FORKED_RECORD, { childId: child.id, childCreatedAt: child.createdAt })
}
