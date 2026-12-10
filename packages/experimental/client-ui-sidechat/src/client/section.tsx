/** Side conversation activity projection, status dot resolver, Session island icon, and menu target declaration. */
import type { ReactNode } from 'react'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client'
import { IconQueueOutlineRegular, type StateDotState } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionPanelActivityItem } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { SessionStatus, SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '../types.ts'

/** Side conversation row captured when its context menu opens. */
export interface SidechatMenuTarget {
  readonly sessionId: SessionId
  /** Persisted title, or empty while the Session has none; seeds the rename draft. */
  readonly title: string
  /** Title shown on the row; named in the stop-and-archive confirmation. */
  readonly displayTitle: string
}

declare module '@deepseek-ai/dsh-client-ui-context-menu/client' {
  interface ContextMenuTargetMap {
    sidechat: SidechatMenuTarget
  }
}

const NO_SIDES: readonly SessionId[] = []
/** Pending interactions the sidebar rows show too; other kinds are answered elsewhere. */
const WAITING_KINDS: ReadonlySet<string> = new Set(['approval', 'plan-review', 'question'])

/**
 * The states a side conversation's status dot shows: a pending interaction outranks live activity, as on a sidebar row.
 * Unread completions are not shown, since reading a side conversation in its Sidebar tab does not acknowledge them.
 */
type SidechatDotState = Extract<StateDotState, 'warning' | 'ongoing' | 'idle'>

/**
 * Resolve a side conversation's status dot state for its Session panel row and Sidebar tab title.
 * @param status - the status service's facts for the Session, or undefined before the status service has an entry.
 * @param running - the list row's running state, which stands in while the status service has no running answer.
 * @returns the dot state.
 */
export function sidechatDotState(status: SessionStatus | undefined, running: boolean): SidechatDotState {
  if (status?.pendingInteraction !== undefined && WAITING_KINDS.has(status.pendingInteraction.kind)) return 'warning'
  return (status?.running ?? running) ? 'ongoing' : 'idle'
}

/**
 * Decorative 16px conversation glyph rendered in the Session island's keyed activity icon slot.
 * @returns 16px side conversation glyph.
 */
export function SidechatActivityIcon(): ReactNode {
  return <IconQueueOutlineRegular size={16} />
}

/**
 * Project one Session's unarchived forked side conversations into `SessionPanelActivityItem` rows.
 * @param projections - projection snapshots by Session.
 * @param summaries - Session list rows by id.
 * @param statuses - live Session statuses.
 * @param sessionId - source Session id.
 * @param openHandler - memoized open-handler resolver.
 * @param archivedSessionIds - archived Session ids to omit.
 * @returns one activity per resolved unarchived side conversation.
 */
export function sidechatActivities(
  projections: SessionListState['projectionsBySession'],
  summaries: SessionListState['byId'],
  statuses: SessionStatusSnapshot,
  sessionId: SessionId,
  openHandler: (childId: SessionId) => () => void,
  archivedSessionIds?: readonly SessionId[],
): SessionPanelActivityItem[] {
  const archived = archivedSessionIds === undefined ? undefined : new Set(archivedSessionIds)
  const ids = projections[sessionId]?.values.sideConversations ?? NO_SIDES
  const rows: SessionPanelActivityItem[] = []
  for (const childId of ids) {
    if (archived?.has(childId)) continue
    const summary = summaries[childId]
    if (summary === undefined) continue
    const dot = sidechatDotState(statuses.get(childId), summary.running)
    let status: SessionPanelActivityItem['status'] = 'done'
    if (dot === 'warning') status = 'attention'
    else if (dot === 'ongoing') status = 'running'
    rows.push({
      id: childId,
      status,
      text: summary.displayTitle,
      time: summary.updatedAt,
      action: { kind: 'goto', onClick: openHandler(childId) },
      contextMenu: { kind: 'sidechat', value: { sessionId: childId, title: summary.title ?? '', displayTitle: summary.displayTitle } },
      details: {
        title: summary.displayTitle,
      },
    })
  }
  return rows
}
