/** Session panel slot declarations and composed component props. */
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type {
  InjectFace, PropsLocale, PropsRenderFactories, PropsRenderSlots, PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { RemoteHostFacts } from '@deepseek-ai/dsh-api-remotes/client'
import type { EnvironmentResource, EnvironmentView, WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { StateDotState } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client'
// Type-only: pulls the `useRemoteAccess` standard-hook merge.
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { SessionPanelActivityItem, SessionPanelActivityItemStatus } from './activities.ts'
import type { NS } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /**
     * Decorative 16px Session island glyph for one `SessionPanelActivity`,
     * keyed by its `id`.
     */
    'conversation.session.panel.activity.icon': { kind: 'keyed'; scope: 'session'; inline: true }
    /**
     * Optional per-item status override or custom glyph for one activity
     * section's items, keyed by the activity's `id` (for plugins that need
     * custom per-item icons such as app icons or custom sub-state glyphs).
     * When unoccupied for an activity, the panel draws the default
     * {@link ActivityStatusIcon} for `status`.
     */
    'conversation.session.panel.activity.item.status': {
      kind: 'keyed'
      scope: 'session'
      inline: true
      owner: SessionPanelActivityItemStatusOwnerProps
    }
    /**
     * Optional custom hover-card body for one activity's items, keyed by the
     * activity's `id`. Rendered inside the row's `HoverCard` below the status
     * line (for example, a monospace command preview for background jobs).
     */
    'conversation.session.panel.activity.item.details': {
      kind: 'keyed'
      scope: 'session'
      owner: SessionPanelActivityItemDetailsOwnerProps
    }
    /**
     * Optional expanded body for an `expand`-action activity item, keyed by
     * the activity's `id`. Mounted only while the item is expanded.
     */
    'conversation.session.panel.activity.item.content': {
      kind: 'keyed'
      scope: 'session'
      owner: SessionPanelActivityItemContentOwnerProps
    }
    /**
     * Optional controls at the end of one activity's item rows, keyed by the
     * activity's `id`, for operations besides the row's own `action`, such as
     * opening the item in another place. While the key is occupied, the entry
     * renders in that column of every row of the activity instead of the
     * `goto` arrow, since pressing the row already navigates; an `expand`
     * chevron stays after it. An entry that renders nothing for an item
     * leaves that row's column empty.
     */
    'conversation.session.panel.activity.item.actions': {
      kind: 'keyed'
      scope: 'session'
      inline: true
      owner: SessionPanelActivityItemActionsOwnerProps
    }
    /**
     * Custom sections of the Session panel for static environment or workspace
     * context (such as Environment and Change requests). `id` addresses the
     * section, `order` sorts ascending until the reader drags sections into
     * another order, and the required `label` is the section title. The
     * built-in Environment section always shows first. A section with nothing
     * to show renders nothing, and the panel hides its title with it.
     */
    'conversation.session.panel.section': {
      kind: 'list'
      scope: 'session'
      owner: SessionPanelSectionOwnerProps
    }
    /**
     * Trailing content of one section title, such as a count, keyed by the
     * section's `id`. In every section but Environment the drag handle shows
     * in its place while the title row is hovered, so it holds content to
     * read, not a control to press.
     */
    'conversation.session.panel.section.actions': { kind: 'keyed'; scope: 'session' }
    /** Rows of the built-in Environment section in ascending `order`; they receive the section's owner values. */
    'conversation.session.panel.environment.row': { kind: 'list'; scope: 'session'; owner: SessionPanelSectionOwnerProps }
  }
  interface SlotFactoryMap {
    /**
     * The fold control of a panel list. A list shows at most five rows of a
     * group and then this control as its last row, which shows the rest or
     * folds them again; a list folds only when that hides two rows or more,
     * since the control takes a row itself. The list keeps the fold state and
     * decides which rows show.
     */
    'conversation.session.panel.fold': { scope: 'root'; props: PanelFoldProps }
    /**
     * The details of one panel row, for the content of the row's HoverCard: the
     * row's full title, its state (icon, label, and optional time), secondary
     * description lines, and optional usage measures.
     */
    'conversation.session.panel.details': { scope: 'root'; props: PanelDetailsProps }
  }
}

/** Owner props passed to `conversation.session.panel.activity.item.status` entries. */
export interface SessionPanelActivityItemStatusOwnerProps {
  /** Activity item id within its activity. */
  readonly itemId: string
  /** Current lifecycle status of the activity item. */
  readonly status: SessionPanelActivityItemStatus
}

/** Owner props passed to `conversation.session.panel.activity.item.details` entries. */
export interface SessionPanelActivityItemDetailsOwnerProps {
  /** Activity item id within its activity. */
  readonly itemId: string
}

/** Owner props passed to `conversation.session.panel.activity.item.content` entries. */
export interface SessionPanelActivityItemContentOwnerProps {
  /** Activity item id within its activity. */
  readonly itemId: string
}

/** Owner props passed to `conversation.session.panel.activity.item.actions` entries. */
export interface SessionPanelActivityItemActionsOwnerProps {
  /** Activity item id within its activity. */
  readonly itemId: string
  /** Current lifecycle status of the activity item. */
  readonly status: SessionPanelActivityItemStatus
  /** Close the overlay, for example after a control opened another surface; no effect while docked. */
  readonly dismissOverlay: () => void
}

/** Current reported activity items indexed by Session, then by activity id. */
export type SessionPanelActivityItemsBySession = ReadonlyMap<SessionId, ReadonlyMap<string, readonly SessionPanelActivityItem[]>>

/** State row shown in a panel row's hover card. */
export interface PanelDetailsStatus {
  /** `StateDot` state shown beside the status label. */
  readonly state?: StateDotState | undefined
  /** Localized status text. */
  readonly label: string
  /** Optional formatted time shown beside the status label. */
  readonly time?: string | undefined
}

/** What a panel row's hover card says about the row. */
export interface PanelDetailsProps {
  /**
   * The full name of what the row shows; it wraps instead of clipping. Omit it
   * when the name can run long, such as a command, and the row's own view
   * shows it in full.
   */
  readonly title?: string | undefined
  /** The state row: icon, label, and optional time. */
  readonly status?: PanelDetailsStatus | undefined
  /** Lines in secondary type under the state row, such as owner or description; each stops after six lines. */
  readonly lines?: readonly string[] | undefined
  /** Usage measures on one line, at most one of each kind. */
  readonly facts?: readonly PanelDetailsFact[] | undefined
}

/** One measure in a panel row's hover card. */
export interface PanelDetailsFact {
  /** What the measure counts, which selects its icon: a database for `tokens`, a clock for `duration`. */
  readonly kind: 'tokens' | 'duration'
  /** The measure as the card shows it, such as "3.3M tok" or "6m 56s". */
  readonly label: string
}

/** Props of the fold control that ends a folded panel list. */
export interface PanelFoldProps {
  /** Whether the list shows every row; the control then folds it again. */
  readonly expanded: boolean
  /** Visible text for the current state, such as "Show 14 more" or "Show less". */
  readonly label: string
  /** Accessible name for the current state; it starts with `label` and names what the list holds. */
  readonly name: string
  /** Show every row, or fold the list again. */
  readonly onToggle: () => void
}

/** One part of the Session island: what one activity has ongoing in a Session. */
export interface SessionIslandPart {
  /** Id of the activity, which also keys its icon in `conversation.session.panel.activity.icon`. */
  readonly id: string
  /** Name of the work in the active locale, such as "Subagents". */
  readonly title: string
  /**
   * How many items are ongoing, which the toggle shows after the title.
   * Zero means none is, and the toggle shows no part. Absent while work of an
   * activity that reports no number is ongoing; the part then shows the icon and
   * title alone.
   */
  readonly count?: number | undefined
}

/**
 * The Session island by Session: one part per registered island-visible
 * activity, also while the activity has nothing ongoing. Parts come in
 * the reader's section order, then any remaining activities in registration order.
 * A Session with no active holder has no entry.
 */
export type SessionIsland = ReadonlyMap<SessionId, readonly SessionIslandPart[]>

/** How the panel currently shows. */
export type SessionPanelPresentation =
  /** Beside the transcript in the Chat View's end gutter, which the transcript moves aside to leave where it is narrower. */
  | 'docked'
  /** Over the transcript, opened from the toggle while the panel has no room to dock. */
  | 'overlay'

/** Values every custom section receives from the panel. */
export interface SessionPanelSectionOwnerProps {
  /** Current presentation; sections may lower their density in the overlay. */
  readonly presentation: SessionPanelPresentation
  /** Close the overlay, for example after a row opened another surface; no effect while docked. */
  readonly dismissOverlay: () => void
}

/** One section the panel draws, projected from custom section slots and registered activities. */
export interface SessionPanelSection {
  /** Registration id (custom section id or activity id). */
  readonly id: string
  /** Localized title. */
  readonly label: string
  /**
   * Whether the panel renders the section from `conversation.session.panel.section`
   * or as an activity section from `sessionPanelActivities`.
   */
  readonly kind: 'slot' | 'activity'
}

/** Panel visibility shared by the toggle and the panel. */
export interface SessionPanelVisibility {
  /** Whether the panel docks while it has room, in the gutter or where the transcript moves aside for it; persisted across reloads. */
  readonly pinned: boolean
  /** Session whose overlay is open, or null. */
  readonly overlay: SessionId | null
}

/**
 * Whether each Session whose Chat View holds a panel has room to dock it:
 * true when, in at least one of its Chat Views, the end gutter holds the
 * docked panel or the transcript can move aside to leave that gutter. A
 * Session without an entry shows no Chat View.
 */
export type SessionPanelDockable = ReadonlyMap<SessionId, boolean>

/**
 * Whether each mounted panel's Chat View has room for the docked panel, by
 * the id the panel gave its dock probe.
 */
export type SessionPanelProbes = ReadonlyMap<string, boolean>

/** Business face of the header toggle. */
export interface SessionPanelToggleInjected {
  /** Shared visibility, the room to dock, and ongoing work; bound as `useVisibility`, `useDockable`, and `useIsland`. */
  readonly hooks: {
    readonly visibility: ObservableSnapshot<SessionPanelVisibility>
    readonly dockable: ObservableSnapshot<SessionPanelDockable>
    readonly island: ObservableSnapshot<SessionIsland>
  }
  /**
   * Hold the Session's activities live while its toggle is mounted. Holds are
   * counted, so several mounted toggles of one Session share one report per
   * activity.
   * @param sessionId - Session whose toggle shows the island.
   * @returns the release for this hold.
   */
  readonly watchIsland: (sessionId: SessionId) => () => void
  /**
   * Show or hide the panel. With room to dock this flips the docking
   * preference and closes any overlay; otherwise it opens or closes the
   * Session's overlay. No effect while no Chat View shows the Session.
   * @param sessionId - Session whose header holds the toggle.
   */
  readonly toggle: (sessionId: SessionId) => void
}

/** Business face of the panel. */
export interface SessionPanelInjected {
  /**
   * Shared visibility, the projected section roster, each dock probe's room,
   * and live activity items; bound as `useVisibility`, `useSections`,
   * `useProbes`, and `useActivityItems`.
   */
  readonly hooks: {
    readonly visibility: ObservableSnapshot<SessionPanelVisibility>
    readonly sections: ObservableSnapshot<readonly SessionPanelSection[]>
    readonly probes: ObservableSnapshot<SessionPanelProbes>
    readonly activityItems: ObservableSnapshot<SessionPanelActivityItemsBySession>
  }
  /**
   * Hold the Session's activity items live while the panel is mounted.
   * @param sessionId - Session the panel shows.
   * @returns the release for this hold.
   */
  readonly watchActivityItems: (sessionId: SessionId) => () => void
  /**
   * Create the ref of one mounted panel's dock probe, the element whose
   * stylesheet width says whether the Chat View has room for the docked
   * panel. The plugin observes the element while it is attached and records
   * the probe's room under `probe`, and the Session's for the toggle.
   * @param sessionId - Session the panel's Chat View shows.
   * @param probe - identity of the panel within the page.
   * @returns the ref callback for the probe element; detaching withdraws the probe.
   */
  readonly createProbeRef: (sessionId: SessionId, probe: string) => (element: HTMLElement | null) => void
  /**
   * Close the Session's overlay.
   * @param sessionId - Session whose overlay closes; another Session's overlay stays.
   */
  readonly closeOverlay: (sessionId: SessionId) => void
  /**
   * Move a section beside another in every Session's panel; the order
   * persists across reloads. Environment does not move, and a section always
   * lands after it.
   * @param id - section to move.
   * @param target - section it lands beside.
   * @param placement - the side of the target it lands on.
   */
  readonly moveSection: (id: string, target: string, placement: 'before' | 'after') => void
}

/** Business face of the project row. */
export interface ProjectRowInjected {
  readonly hooks: {
    /** Host facts from the connection's ready frame; the renderer binds them as `useHost`. */
    readonly host: ObservableSnapshot<RemoteHostFacts>
    /**
     * Saved environments the Host delivered, bound as `useEnvironments`; empty while the composition has no
     * Workspace Controller client. A Workspace's folders are the resources of the one its `defaultEnvironmentId` names.
     */
    readonly environments: ObservableSnapshot<readonly EnvironmentView[]>
    /**
     * Paths of the folders the Host last reported unavailable, bound as `useUnavailableDirectories`; empty
     * while the composition has no Workspace Controller client.
     */
    readonly unavailableDirectories: ObservableSnapshot<ReadonlySet<string>>
  }
  /**
   * Ask the Host which of the given folders are unavailable now. The answer arrives through the
   * `unavailableDirectories` hook; without a Workspace Controller client, or when the Host does not answer,
   * nothing changes.
   */
  readonly checkFolders: (resources: readonly EnvironmentResource[]) => void
}

/** Business face of the environment row. */
export interface ProjectEnvironmentRowInjected {
  /** Open the Edit workspace dialog of one Workspace. */
  readonly editProject: (workspaceId: WorkspaceId) => void
}

/** Full props of the header toggle. */
export type SessionPanelToggleProps =
  PropsRuntime<'conversation.session.header.utilities'>
  & PropsRenderSlots<'conversation.session.panel.activity.icon'>
  & InjectFace<SessionPanelToggleInjected>
  & PropsLocale<typeof NS>

/** Full props of the panel. */
export type SessionPanelProps =
  PropsRuntime<'conversation.chat.aside'>
  & PropsRenderSlots<
    | 'conversation.session.panel.section'
    | 'conversation.session.panel.section.actions'
    | 'conversation.session.panel.activity.item.status'
    | 'conversation.session.panel.activity.item.details'
    | 'conversation.session.panel.activity.item.content'
    | 'conversation.session.panel.activity.item.actions'
  >
  & InjectFace<SessionPanelInjected>
  & PropsLocale<typeof NS>

/** Full props of the built-in Environment section. */
export type EnvironmentSectionProps =
  PropsRuntime<'conversation.session.panel.section'>
  & PropsRenderSlots<'conversation.session.panel.environment.row'>

/** Full props of the environment row. */
export type ProjectEnvironmentRowProps =
  PropsRuntime<'conversation.session.panel.environment.row'>
  & InjectFace<ProjectEnvironmentRowInjected>
  & PropsLocale<typeof NS>

/** Full props of the project row. */
export type ProjectRowProps =
  PropsRuntime<'conversation.session.panel.environment.row'>
  & PropsRenderFactories
  & InjectFace<ProjectRowInjected>
  & PropsLocale<typeof NS>
