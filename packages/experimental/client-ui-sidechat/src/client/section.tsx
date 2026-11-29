/** Session panel section listing the side conversations forked from the Session. */
import { useMemo } from 'react'
import { HoverCard, HoverCardGroup, IconCompareSplitOutlineRegular, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { defineStore, shallowEqual, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { NS } from './locales.ts'

/** Whether the reader unfolded one Session's side conversation list. */
export interface SidechatSectionState {
  unfolded: boolean
}

/**
 * Declare the section's fold store; the registration keeps one per Session while its scope is retained.
 * @returns the store handle to declare on the registration.
 */
export function createSidechatSectionStore(): EngineStoreHandle<SidechatSectionState, {
  unfoldedSet: (draft: SidechatSectionState, unfolded: boolean) => void
}> {
  return defineStore({
    init: (): SidechatSectionState => ({ unfolded: false }),
    actions: {
      /**
       * Record whether the list shows every row.
       * @param d - draft state.
       * @param unfolded - whether every row shows.
       */
      unfoldedSet: (d, unfolded: boolean) => { d.unfolded = unfolded },
    },
  })
}

/** Registration-side hook and callback of the section. */
export interface SidechatSectionInjected {
  readonly hooks: {
    /** The Session's own side conversations from the plugin's groups, bound as `useSessionGroup`. */
    readonly sessionGroup: ObservableSnapshot<readonly SessionId[]>
  }
  /** Open the side conversation as a tab in the right Sidebar of the Session on screen, or reveal its open tab. */
  readonly open: (id: SessionId) => void
}

/** Full props of the side conversation section. */
export type SidechatSectionProps =
  PropsRuntime<'conversation.session.panel.section'>
  & PropsRenderFactories
  & InjectFace<SidechatSectionInjected>
  & PropsStore<ReturnType<typeof createSidechatSectionStore>>
  & PropsLocale<typeof NS>

/** Rows the list shows before its fold control holds the rest back. */
const FOLD_LIMIT = 5

interface SidechatRow {
  readonly id: SessionId
  readonly title: string
  readonly running: boolean
}

/** One group member as the list and status hooks describe it; the fields the rows derive from and nothing else. */
interface SidechatMember extends SidechatRow {
  readonly updatedAt: number
}

/** Whether two member selections carry the same values, so an update elsewhere in the list does not re-render. */
function sameMembers(left: readonly SidechatMember[], right: readonly SidechatMember[]): boolean {
  return left.length === right.length && left.every((member, index) => {
    const other = right[index]
    return other !== undefined && member.id === other.id && member.title === other.title
      && member.running === other.running && member.updatedAt === other.updatedAt
  })
}

/**
 * List the Session's side conversations, read from its session group, each with the side glyph and a
 * spinner while it runs.
 * Running ones come first, then the most recently updated; five rows show and then a fold control, once that holds
 * back two rows or more. A row opens its conversation in the right Sidebar and closes the panel's overlay. The section
 * renders nothing while the Session has no side conversation.
 * @param props - Session list and status hooks, the panel owner values, the fold store, the open callback, and copy.
 * @returns the section body, or null with nothing to show.
 */
export function SidechatSection({
  dismissOverlay, useSessions, useSessionGroup, useSessionStatus, useStore, actions, open, renderFactorySlot, t,
}: SidechatSectionProps) {
  // The group keeps its identity until its members change; the rows and statuses are selected for those members
  // only, so the list's other rows never re-render this section.
  const sides = useSessionGroup(group => group)
  const members = useSessions(state => sides.flatMap((id): SidechatMember[] => {
    const summary = state.byId[id]
    return summary === undefined ? [] : [{ id, title: summary.displayTitle, running: summary.running, updatedAt: summary.updatedAt }]
  }), sameMembers)
  const live = useSessionStatus(statuses => members.map(member => statuses.get(member.id)?.running), shallowEqual)
  const unfolded = useStore(state => state.unfolded)
  const rows = useMemo((): readonly SidechatRow[] => members
    .map((member, index) => ({ ...member, running: live[index] ?? member.running }))
    .sort((left, right) => Number(right.running) - Number(left.running) || right.updatedAt - left.updatedAt)
    .map(({ id, title, running }) => ({ id, title, running })), [members, live])
  if (rows.length === 0) return null
  // Folding holds back two rows or more, since the fold control takes a row itself.
  const foldable = rows.length > FOLD_LIMIT + 1
  const shown = foldable && !unfolded ? rows.slice(0, FOLD_LIMIT) : rows
  const label = unfolded ? t('list.less') : t('list.more', { count: rows.length - FOLD_LIMIT })
  return (
    <div data-sidechat-section="">
      {/* Moving between rows swaps their hover cards without another dwell. */}
      <HoverCardGroup>
        {shown.map((row) => {
          const status = t(row.running ? 'status.running' : 'status.idle')
          const state = row.running ? 'ongoing' : 'idle'
          return (
            <HoverCard
              key={row.id}
              grouped
              anchor={(
                <div data-session-panel-row="">
                  <button
                    type="button"
                    data-row-part="body"
                    aria-label={t('open.aria', { title: row.title, status })}
                    onClick={() => { open(row.id); dismissOverlay() }}
                  >
                    <span data-row-part="icon" aria-hidden="true"><IconCompareSplitOutlineRegular size={16} /></span>
                    <span data-row-part="content">{row.title}</span>
                  </button>
                  {row.running && <span data-row-part="trailing"><StateDot state="ongoing" /></span>}
                </div>
              )}
              content={renderFactorySlot('conversation.session.panel.details', { title: row.title, status: { state, label: status } })}
            />
          )
        })}
      </HoverCardGroup>
      {foldable && renderFactorySlot('conversation.session.panel.fold', {
        expanded: unfolded,
        label,
        name: t('list.foldName', { label }),
        onToggle: () => { actions.unfoldedSet(!unfolded) },
      })}
    </div>
  )
}
