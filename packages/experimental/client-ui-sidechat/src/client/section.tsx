/** Side conversation activity projection, Session island icon, and menu target declaration for the Session panel. */
import type { ReactNode } from 'react'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client'
import { IconQueueOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionPanelActivityItem } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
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
    const live = statuses.get(childId)
    const waiting = live?.pendingInteraction !== undefined && WAITING_KINDS.has(live.pendingInteraction.kind)
    const running = live?.running ?? summary.running
    let status: SessionPanelActivityItem['status'] = 'done'
    if (waiting) status = 'attention'
    else if (running) status = 'running'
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
