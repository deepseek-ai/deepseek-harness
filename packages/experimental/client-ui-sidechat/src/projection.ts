/** The source Session's list of side conversations, folded from its own `plugin:client-ui-sidechat/forked` records. */
import { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import type { Session, SessionEvent, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { SidechatForkedRecord, SidechatForkedRecordType } from './types.ts'

/** The record name; one constant so the writer and the fold agree. */
export const FORKED_RECORD: SidechatForkedRecordType = 'plugin:client-ui-sidechat/forked'

/** Host fold state: the Session the records must name as their source, and the side conversation ids found. */
export interface SideConversationsState {
  readonly self: SessionId
  readonly ids: readonly SessionId[]
}

const sessionIdSchema = z.string().min(1).transform(value => brandString<SessionId>(value))
const recordSchema: z.ZodType<SidechatForkedRecord> = z.object({
  sourceId: sessionIdSchema,
  childId: sessionIdSchema,
  childCreatedAt: z.number(),
}).strict()
const stateSchema: z.ZodType<SideConversationsState> = z.object({
  self: sessionIdSchema,
  ids: z.array(sessionIdSchema),
}).strict()

/**
 * The side conversations a Session forked, in the order they were first used.
 * Only records naming the Session itself as their source count: a fork of a
 * conversation inherits the conversation's records with the rest of the log,
 * and they name the conversation, so the fork lists none of its side
 * conversations. A record whose data an earlier build wrote differently is
 * skipped as well. The state holds one id per side conversation, which stays
 * small: side conversations are created by hand, one `/side` at a time.
 */
export const sideConversationsProjection = {
  key: 'sideConversations',
  stateVersion: 1,
  stateSchema,
  init: (header: SessionHeader): SideConversationsState => ({ self: header.id, ids: [] }),
  apply: (state: SideConversationsState, event: SessionEvent): SideConversationsState => {
    const record = pluginRecordOf(event)
    if (record?.type !== FORKED_RECORD) return state
    const parsed = recordSchema.safeParse(record.data)
    if (!parsed.success || parsed.data.sourceId !== state.self || state.ids.includes(parsed.data.childId)) return state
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
  appendPluginRecord(source, FORKED_RECORD, { sourceId: source.id, childId: child.id, childCreatedAt: child.createdAt })
}
