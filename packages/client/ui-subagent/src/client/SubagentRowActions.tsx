/** Row-end control of a subagent row in the Session panel: open the subagent in the right Sidebar. */
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SubagentAddress } from '@deepseek-ai/dsh-subagent/client'
import { IconChevronRightOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import { describeCatalogEntry } from './SubagentCatalog.tsx'
import type { NS } from './locales.ts'

/** Business face of the subagent row's controls. */
export type SubagentRowActionsInjected = {
  /**
   * Open a subagent's Conversation in the right Sidebar, in its own pane while there is room.
   * @param address - the subagent to open.
   */
  readonly openChildAside: (address: SubagentAddress) => void
}

/** Full props of the subagent row's controls. */
export type SubagentRowActionsProps =
  PropsRuntime<'conversation.session.panel.activity.item.actions'>
  & InjectFace<SubagentRowActionsInjected>
  & PropsLocale<typeof NS>

/** Where a subagent row opens, and the row's name for it. */
interface RowTarget {
  readonly address: SubagentAddress
  readonly label: string
}

/**
 * Find the held catalog that lists a row's subagent, as the breadcrumb finds a
 * subagent's parent. The panel lists only subagents it reached through these
 * catalogs, so the catalog that lists one is its parent's.
 */
function rowTarget(state: SessionListState, itemId: string, t: TranslateNS<typeof NS>): RowTarget | undefined {
  for (const [parentId, snapshot] of Object.entries(state.projectionsBySession)) {
    const entry = snapshot.values.subagentCatalog?.find(candidate => candidate.id === itemId)
    if (entry === undefined) continue
    if (entry.mode === 'external') return undefined
    return {
      address: { parentSessionId: parentId as SessionId, childSessionId: entry.id, mode: entry.mode },
      label: describeCatalogEntry(entry, state.byId[entry.id], t).primaryLabel,
    }
  }
  return undefined
}

function sameTarget(left: RowTarget | undefined, right: RowTarget | undefined): boolean {
  if (left === undefined || right === undefined) return left === right
  return left.label === right.label
    && left.address.parentSessionId === right.address.parentSessionId
    && left.address.childSessionId === right.address.childSessionId
    && left.address.mode === right.address.mode
}

/**
 * Offer to open a subagent row's Session in the right Sidebar, then close the
 * panel's overlay. An external task's row has no Session to open and shows no
 * control.
 * @param props - the row's item id, the Session list, the open callback, and copy.
 * @returns the control, or null for a row without a local Session.
 */
export function SubagentRowActions({ itemId, dismissOverlay, useSessions, openChildAside, t }: SubagentRowActionsProps) {
  const target = useSessions(state => rowTarget(state, itemId, t), sameTarget)
  if (target === undefined) return null
  return (
    <Tooltip label={t('open.sidebar')} delayMs={500} side="bottom" align="end" portal>
      <button
        type="button"
        aria-label={t('open.sidebar.aria', { label: target.label })}
        data-subagent-open-aside=""
        onClick={() => {
          openChildAside(target.address)
          dismissOverlay()
        }}
      >
        <IconChevronRightOutlineRegular size={14} />
      </button>
    </Tooltip>
  )
}
