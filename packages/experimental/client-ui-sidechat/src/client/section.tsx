/** Session panel section listing the side conversations forked from the Session. */
import { useId, useMemo, type ReactNode } from 'react'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import { HoverCard, HoverCardGroup, IconQueueOutlineRegular, StateDot, type StateDotState } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { defineStore, shallowEqual, type EngineStoreHandle, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionActivity } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { SessionStatus, SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
// Type-only: the `useWorkspaces` seat that carries the archive set.
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { NS } from './locales.ts'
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

/** Registration-side values of the section. */
export interface SidechatSectionInjected {
  /** Instance id of the element whose context menu is open, or null; the renderer binds it as `useMenuOpener`. */
  readonly hooks: { readonly menuOpener: ObservableSnapshot<string | null> }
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

/** One group member as the list describes it: the fields the rows derive from and nothing else. */
interface SidechatMember {
  readonly id: SessionId
  /** Persisted title, or empty while the Session has none; the menu target carries it for the rename dialog. */
  readonly title: string
  /** Title the row shows: the persisted title or its Host fallback. */
  readonly displayTitle: string
  /** Running state of the list row, which the status service's own answer replaces once it has one. */
  readonly running: boolean
  readonly updatedAt: number
}

/** Pending interactions the sidebar rows show too; other kinds are answered elsewhere. */
const WAITING_KINDS: ReadonlySet<string> = new Set(['approval', 'plan-review', 'question'])

/**
 * The states a row's dot shows: a pending interaction outranks live activity, as on a sidebar row. Unread
 * completions are not shown, since reading a side conversation in its Sidebar tab does not acknowledge them.
 */
type SidechatDotState = Extract<StateDotState, 'warning' | 'ongoing' | 'idle'>

/**
 * The row's status dot.
 * @param status - the status service's facts for the Session, or undefined before the status service has an entry.
 * @param running - the list row's running state, which stands in while the status service has no running answer.
 * @returns the dot state.
 */
function dotState(status: SessionStatus | undefined, running: boolean): SidechatDotState {
  if (status?.pendingInteraction !== undefined && WAITING_KINDS.has(status.pendingInteraction.kind)) return 'warning'
  return (status?.running ?? running) ? 'ongoing' : 'idle'
}

/** Localized status label of each dot state, for the row's accessible name and its hover card. */
const STATUS_KEY = {
  warning: 'status.waiting', ongoing: 'status.running', idle: 'status.idle',
} as const satisfies Record<SidechatDotState, string>

/** Whether two member selections carry the same values, so an update elsewhere in the list does not re-render. */
function sameMembers(left: readonly SidechatMember[], right: readonly SidechatMember[]): boolean {
  return left.length === right.length && left.every((member, index) => {
    const other = right[index]
    return other !== undefined && member.id === other.id && member.title === other.title
      && member.displayTitle === other.displayTitle && member.running === other.running && member.updatedAt === other.updatedAt
  })
}

const NO_SIDES: readonly SessionId[] = []

/**
 * Decorative 16px conversation glyph rendered in the Session island's keyed activity icon slot.
 * @returns 16px side conversation glyph.
 */
export function SidechatActivityIcon(): ReactNode {
  return <IconQueueOutlineRegular size={16} />
}

/**
 * List a Session's unarchived side conversations as `sessionActivities` entries so the Header Session island shows
 * actively running side conversations in the reader's Session panel section order. Side conversations waiting on user
 * interaction or idle report `'inactive'` so only ongoing work counts in the island.
 * @param projections - projection snapshots by Session.
 * @param summaries - Session list rows by id.
 * @param statuses - live Session statuses.
 * @param archivedSessionIds - archived Session ids excluded from the section and island.
 * @param sessionId - source Session whose side conversations are observed.
 * @returns one activity per listed unarchived side conversation.
 */
export function sidechatActivities(
  projections: SessionListState['projectionsBySession'],
  summaries: SessionListState['byId'],
  statuses: SessionStatusSnapshot,
  archivedSessionIds: readonly SessionId[],
  sessionId: SessionId,
): SessionActivity[] {
  const ids = projections[sessionId]?.values.sideConversations ?? NO_SIDES
  return ids.flatMap((id): SessionActivity[] => {
    const summary = summaries[id]
    if (summary === undefined || archivedSessionIds.includes(id)) return []
    return [{ id, status: dotState(statuses.get(id), summary.running) === 'ongoing' ? 'running' : 'inactive' }]
  })
}

/**
 * Derive a memoized `ObservableSnapshot` of a Session's side-conversation activities across Session list, status, and
 * Workspace archive updates.
 * @param sources - live Session list, Session status, and Workspace list snapshots.
 * @param sessionId - source Session whose side conversations are observed.
 * @returns observable activity list for `sessionActivities`.
 */
export function observeSidechatActivities(
  sources: {
    readonly sessions: ObservableSnapshot<SessionListState>
    readonly statuses: ObservableSnapshot<SessionStatusSnapshot>
    readonly workspaces: ObservableSnapshot<{ readonly archivedSessionIds: readonly SessionId[] }>
  },
  sessionId: SessionId,
): ObservableSnapshot<readonly SessionActivity[]> {
  let cachedList: SessionListState | undefined
  let cachedStatuses: SessionStatusSnapshot | undefined
  let cachedWorkspaces: { readonly archivedSessionIds: readonly SessionId[] } | undefined
  let cached: readonly SessionActivity[] = []
  return {
    getSnapshot: () => {
      const list = sources.sessions.getSnapshot()
      const statuses = sources.statuses.getSnapshot()
      const workspaces = sources.workspaces.getSnapshot()
      if (list !== cachedList || statuses !== cachedStatuses || workspaces !== cachedWorkspaces) {
        cachedList = list
        cachedStatuses = statuses
        cachedWorkspaces = workspaces
        cached = sidechatActivities(
          list.projectionsBySession, list.byId, statuses, workspaces.archivedSessionIds, sessionId,
        )
      }
      return cached
    },
    subscribe: (listener) => {
      const offs = [
        sources.sessions.subscribe(listener),
        sources.statuses.subscribe(listener),
        sources.workspaces.subscribe(listener),
      ]
      return () => {
        for (const off of offs) off()
      }
    },
  }
}

/** Whether a dot state puts its row before the idle ones. */
function active(state: SidechatDotState): boolean {
  return state !== 'idle'
}

/** One row as the list shows it: the member with its status dot state. */
interface SidechatRow extends SidechatMember {
  readonly state: SidechatDotState
}

/** Props of one row: the row it shows, the section's open action, and the seats it reads. */
type SidechatRowProps = Pick<SidechatSectionProps, 'dismissOverlay' | 'useMenuOpener' | 'useContextMenu' | 'open' | 'renderFactorySlot' | 't'>
  & { readonly row: SidechatRow }

/**
 * One side conversation: a button that opens it in the right Sidebar and closes the panel's overlay, its status dot
 * in the icon column while it has a status and the conversation glyph otherwise, as a sidebar row shows it, and its
 * More button in the menu column. The More button and a context-menu gesture on the row button open the plugin's
 * `sidechat` menu under one opener id, so keyboard focus returns to the row button on dismissal and the row's hover
 * card stays closed while the menu is open.
 */
function SidechatRow({ row, dismissOverlay, useMenuOpener, useContextMenu, open, renderFactorySlot, t }: SidechatRowProps) {
  const opener = useId()
  const menuOpen = useMenuOpener(current => current === opener)
  const { getTriggerProps } = useContextMenu()
  const status = t(STATUS_KEY[row.state])
  const target = { kind: 'sidechat', value: { sessionId: row.id, title: row.title, displayTitle: row.displayTitle } } as const
  return (
    <HoverCard
      grouped
      disabled={menuOpen}
      anchor={(
        <div data-session-panel-row="">
          <button
            {...getTriggerProps(target, undefined, opener)}
            type="button"
            data-row-part="body"
            aria-label={t('open.aria', { title: row.displayTitle, status })}
            onClick={() => { open(row.id); dismissOverlay() }}
          >
            <span data-row-part="icon" aria-hidden="true">
              {row.state === 'idle' ? <IconQueueOutlineRegular size={16} /> : <StateDot state={row.state} />}
            </span>
            <span data-row-part="content">{row.displayTitle}</span>
          </button>
          <span data-row-part="menu">
            {renderFactorySlot('contextMenu.button', { target, label: t('row.actions', { title: row.displayTitle }), opener })}
          </span>
        </div>
      )}
      content={renderFactorySlot('conversation.session.panel.details', { title: row.displayTitle, status: { state: row.state, label: status } })}
    />
  )
}

/**
 * List the Session's side conversations, read from its `sideConversations` projection, each with its status dot in
 * the icon column while it runs or waits for the user and the conversation glyph otherwise. An archived side
 * conversation leaves the list. Running ones and ones waiting for the user come first, then the most recently
 * updated; five rows show and then a fold control, once that holds back two rows or more. A row opens its
 * conversation in the right Sidebar and closes the panel's overlay; its More
 * button, and a context-menu gesture on the row, open the `sidechat` context menu: rename, copy session ID, and archive.
 * The section renders nothing while the Session has no unarchived side conversation.
 * @param props - Session list, status, Workspace and menu seats, the panel owner values, the fold store, the open callback, and copy.
 * @returns the section body, or null with nothing to show.
 */
export function SidechatSection({
  sessionId, dismissOverlay, useSessions, useSessionStatus, useWorkspaces, useMenuOpener, useContextMenu, useStore, actions,
  open, renderFactorySlot, t,
}: SidechatSectionProps) {
  // The projected ids and their rows are read from one snapshot and compared by value, so neither the list's other
  // rows nor a republished projection with the same ids re-renders this section.
  const members = useSessions(state => (state.projectionsBySession[sessionId]?.values.sideConversations ?? NO_SIDES)
    .flatMap((id): SidechatMember[] => {
      const summary = state.byId[id]
      return summary === undefined
        ? []
        : [{ id, title: summary.title ?? '', displayTitle: summary.displayTitle, running: summary.running, updatedAt: summary.updatedAt }]
    }), sameMembers)
  // A Session the status service has no facts for yet shows the list row's running state.
  const states = useSessionStatus(
    statuses => members.map(member => dotState(statuses.get(member.id), member.running)),
    shallowEqual,
  )
  const archived = useWorkspaces(state => members.map(member => state.archivedSessionIds.includes(member.id)), shallowEqual)
  const unfolded = useStore(state => state.unfolded)
  // Rows that run or wait for the user come first, then the most recently updated.
  const rows = useMemo((): readonly SidechatRow[] => members
    .flatMap((member, index) => archived[index] ? [] : [{ ...member, state: states[index] as SidechatDotState }])
    .sort((left, right) => Number(active(right.state)) - Number(active(left.state)) || right.updatedAt - left.updatedAt),
  [members, states, archived])
  if (rows.length === 0) return null
  // Folding holds back two rows or more, since the fold control takes a row itself.
  const foldable = rows.length > FOLD_LIMIT + 1
  const shown = foldable && !unfolded ? rows.slice(0, FOLD_LIMIT) : rows
  const label = unfolded ? t('list.less') : t('list.more', { count: rows.length - FOLD_LIMIT })
  return (
    <div data-sidechat-section="">
      {/* Moving between rows swaps their hover cards without another dwell. */}
      <HoverCardGroup>
        {shown.map(row => (
          <SidechatRow
            key={row.id}
            row={row}
            dismissOverlay={dismissOverlay}
            useMenuOpener={useMenuOpener}
            useContextMenu={useContextMenu}
            open={open}
            renderFactorySlot={renderFactorySlot}
            t={t}
          />
        ))}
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
