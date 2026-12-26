/**
 * Sidebar slot contract: the registrant-side props composition for the
 * layout-owned `sidebar` slot, plus the holes this shell declares. The shell
 * owns column geometry, the brand row, New Session, and global panel rows;
 * everything between the workspace section header and the list bottom is the
 * `sidebar.workspaces` registrant's (ui-workspace), and the foot is the
 * `sidebar.settings` registrant's (ui-settings), followed by optional footer
 * actions in `sidebar.footer.action`.
 */
import type { RefCallback } from 'react'
import type {
  InjectFace, PropsLocale, PropsRenderFactories, PropsRenderSlots, PropsRuntime, SlotHookFactory,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { ShortcutCatalogEntry } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { ProductEventMap } from '@deepseek-ai/dsh-client-product-analytics/client'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotFactoryMap {
    /** Reuse a registered panel icon in navigation rows and menus. */
    'sidebar.panel.icon': {
      scope: 'root'
      props: SidebarPanelIconOwnerProps & { readonly id: string }
      children: { 'sidebar.panellist': { kind: 'list'; scope: 'root' } }
    }
    /** Render a panel's trailing content in its navigation row. */
    'sidebar.panel.trailing': {
      scope: 'root'
      props: SidebarPanelTrailingOwnerProps & { readonly id: string }
      children: { 'sidebar.panellist.trailing': { kind: 'list'; scope: 'root'; inline: true } }
    }
  }
  interface SlotMap {
    /** Non-interactive notification inside the collapsed sidebar expand button. */
    'sidebar.toggle.badge': { kind: 'single'; scope: 'root'; owner: Record<never, never> }
    /**
     * Brand mark rendered in the expanded brand row and collapsed rail.
     * Declared by this package's `sidebar` entry; deployments may replace
     * the shell's fish fallback without replacing the surrounding controls.
     */
    'sidebar.brand.mark': { kind: 'single'; scope: 'root'; owner: SidebarBrandMarkOwnerProps }
    /**
     * Brand name rendered beside the expanded mark. Declared by this
     * package's `sidebar` entry; the shell supplies a generic text fallback.
     */
    'sidebar.brand.name': { kind: 'single'; scope: 'root'; owner: SidebarBrandNameOwnerProps }
    /**
     * Global panel icons. Each list id addresses the matching main panel;
     * the sidebar owns the button and resolves its label from list metadata.
     */
    'sidebar.panellist': { kind: 'list'; scope: 'root'; owner: SidebarPanelIconOwnerProps }
    /**
     * Non-interactive inline content at the end of a panel's navigation row, registered with the panel's id, such as a
     * count. The expanded row lays it out after its title, before the space its unpin action takes, so a row without
     * content keeps its full title width; the collapsed rail shows it over the icon's top trailing corner. It renders
     * inside the row's button: its text describes that button for assistive technology, so decorative parts are
     * `aria-hidden`, and it holds no interactive elements.
     */
    'sidebar.panellist.trailing': { kind: 'list'; scope: 'root'; inline: true; owner: SidebarPanelTrailingOwnerProps }
    /** Rows of the panel list's More menu; the sidebar shows More only while this list has registrations. */
    'sidebar.panellist.actions': { kind: 'list'; scope: 'root'; owner: SidebarPanelActionsOwnerProps }
    /**
     * The workspace/session browsing region: section header, search, the
     * grouped/flat session list, and every workspace dialog. Declared by this
     * package's 'sidebar' entry (declaring is claiming); ui-workspace
     * registers the browser. The section renders inside the sidebar viewport,
     * which is a size container one viewport tall and a scroll-state container,
     * and binds its own vertical scroller through `useSectionScroller`.
     */
    'sidebar.workspaces': {
      kind: 'single'
      scope: 'root'
      owner: SidebarSectionOwnerProps
      hookContext: SidebarSectionHookContext
      inject: SidebarSectionInjected
    }
    /**
     * The settings seat at the sidebar foot. Declared by this package's
     * 'sidebar' entry; ui-settings registers its trigger row + modal panel.
     * The sidebar passes only its column state — it holds no settings state.
     */
    'sidebar.settings': { kind: 'single'; scope: 'root'; owner: SidebarSettingsOwnerProps }
    /**
     * Optional actions beside Settings at the sidebar foot. Declared by this
     * package's 'sidebar' entry; each action receives only the column state.
     */
    'sidebar.footer.action': { kind: 'list'; scope: 'root'; owner: SidebarFooterActionOwnerProps }
    /**
     * HOC layer around the inner content of the New-session row — the Tooltip
     * and button the shell passes as `children`, rendered only while the Peer
     * may create Sessions. Each occupant can render `children` with its own
     * controls. Forwarded content sits in `[data-slot-children="sidebar.session.action"]`.
     * An occupant that adds nothing must return `children`; with no occupant
     * the content renders directly in the slot anchor.
     * Declared by this package's 'sidebar' entry.
     */
    'sidebar.session.action': { kind: 'hoc'; scope: 'root'; owner: SidebarSessionActionOwnerProps }
  }
}

/** Geometry supplied to the sidebar brand-mark occupant. */
export interface SidebarBrandMarkOwnerProps {
  /** Requested square edge in pixels. */
  size: number
}

/** Empty owner share for the sidebar brand-name occupant. */
export interface SidebarBrandNameOwnerProps {
  /** Marker field: the occupant owns its own content and width. */
  children?: never
}

/** Icon presentation supplied by the global panel row. */
export interface SidebarPanelIconOwnerProps {
  /** Requested square edge in pixels. */
  size: number
  /** Whether this panel is selected in the main column. */
  active: boolean
}

/** Row state supplied to a panel's trailing content. */
export interface SidebarPanelTrailingOwnerProps {
  /** Whether the sidebar is expanded; the collapsed rail leaves room for a mark of a few pixels only. */
  wide: boolean
  /** Whether this panel is selected in the main column. */
  active: boolean
}

/** Serializable metadata for one active global panel list registration. */
export interface SidebarPanelMetadata {
  /** List id and matching main panel key. */
  id: MainPanelId
  /** Ascending row order; ties retain registration order. */
  order: number
  /** Row title and accessible name: resolved label, or the id when omitted. */
  label: string
}

/** One customizable panel launcher listed in the More menu. */
export interface SidebarPanelActionEntry {
  /** Panel id. */
  readonly id: string
  /** Resolved panel label. */
  readonly label: string
  /** False while the launcher is unpinned from the sidebar. */
  readonly pinned: boolean
  /** Whether this panel is selected, independently of its pin state. */
  readonly active?: boolean
}

/** Owner share of the panel list's More menu rows. */
export interface SidebarPanelActionsOwnerProps {
  /** Customizable panels in registration order; Plugins is never listed. */
  readonly entries: readonly SidebarPanelActionEntry[]
  /**
   * Open a panel without changing its pin state.
   * @param id - Listed panel id.
   */
  readonly onOpen: (id: string) => void
  /**
   * Show (true) or unpin (false) a panel launcher.
   * @param id - Listed panel id.
   * @param pinned - Whether the launcher shows in the sidebar.
   */
  readonly onPinnedChange: (id: string, pinned: boolean) => void
  /** Close the More menu. */
  readonly onDismiss: () => void
}

/**
 * Owner share of the browser hole — the only facts crossing the shell/region
 * boundary. Business data and actions arrive through the region's own inject.
 */
export interface SidebarSectionOwnerProps {
  /** Whether the sidebar is closed, including a drawer that retains its wide layout. */
  collapsed: boolean
  /** Shell fold-state output: wide renders the full browser, rail the icon column. */
  wide: boolean
  /** Ensure the sidebar is visible; safe to call while already expanded. */
  expandSidebar: () => void
}

/** Sidebar viewport capability handed to the `sidebar.workspaces` occupant. */
export interface SectionScroller {
  /**
   * Ref callback for the occupant's own vertical scroller. While bound, wheel scrolling over
   * the sidebar viewport moves the navigation away first and then continues into this element;
   * scrolling up returns this element to its top before the navigation reappears. The sidebar
   * sets `data-sidebar-scrollbar-quiet` on this element while the pointer is outside the column.
   */
  readonly bindScrollerRef: RefCallback<HTMLElement>
}

/**
 * Bind the occupant to the sidebar viewport it renders in.
 * @returns The same object on every call for one sidebar.
 */
export type UseSectionScroller = () => SectionScroller

/** Viewport capability supplied with each `sidebar.workspaces` render. */
export interface SidebarSectionHookContext {
  readonly useSectionScroller: UseSectionScroller
}

/** Slot-level Hook factory for the `sidebar.workspaces` occupant. */
export interface SidebarSectionInjected {
  hooks: { sectionScroller: SlotHookFactory<'sidebar.workspaces', UseSectionScroller> }
}

/**
 * Owner share of the sidebar settings seat: the column display state the
 * occupant's trigger row must render against (wide row vs rail icon).
 */
export interface SidebarSettingsOwnerProps {
  /** Whether the sidebar renders wide content (false = 56px rail). */
  wide: boolean
}

/** Owner share of an action rendered beside Settings at the sidebar foot. */
export interface SidebarFooterActionOwnerProps {
  /** Whether the sidebar renders wide content (false = 56px rail). */
  wide: boolean
}

/** Owner share of the New-session row's HOC layer. */
export interface SidebarSessionActionOwnerProps {
  /** Whether the sidebar renders wide content (false = 56px rail). */
  wide: boolean
}

/**
 * Registrant-private injected share (arrives via the register inject
 * factory). The renderer binds the panel metadata source to usePanels.
 */
export type SidebarRootInjected = {
  /**
   * Start a New Session: with a workspace, reuse-or-create its blank session
   * and open it; without one, inherit the current Session Workspace, then the
   * recent Workspace, or clear into the New Session pure view when none exist.
   */
  startSession: (workspaceId?: WorkspaceId) => void
  /** Toggle the sidebar column through the layout service. */
  toggleSidebar: () => void
  /** Select the global panel addressed by a sidebar row. */
  selectPanel: (id: MainPanelId) => void
  /**
   * Show or unpin one panel launcher; Plugins is ignored.
   * @param id - Panel id.
   * @param pinned - Whether the launcher shows in the sidebar.
   */
  setPinned: (id: string, pinned: boolean) => void
  /** Record activation of an official navigation control without changing navigation. */
  trackEntryClick: (attributes: ProductEventMap['sidebar_menu_click']) => void
  /** Private reactive sources bound to framework selector hooks. */
  hooks: {
    panels: ObservableSnapshot<readonly SidebarPanelMetadata[]>
    shortcuts: ObservableSnapshot<readonly ShortcutCatalogEntry[]>
    /** Ids of unpinned panel launchers held in memory until plugin reload. */
    entryPins: ObservableSnapshot<readonly string[]>
    /** Whether `sidebar.panellist.actions` has registrations. */
    entryActions: ObservableSnapshot<boolean>
  }
}

/**
 * Full component props: layout owner state/actions plus the declared holes'
 * render shares, this package's injected callbacks, and the standard locale
 * seat. Panel metadata arrives through an injected observable.
 */
export type SidebarRootComponentProps =
  PropsRuntime<'sidebar'>
  & PropsRenderSlots<
    | 'sidebar.brand.mark'
    | 'sidebar.brand.name'
    | 'sidebar.toggle.badge'
    | 'sidebar.panellist.actions'
    | 'sidebar.workspaces'
    | 'sidebar.settings'
    | 'sidebar.footer.action'
    | 'sidebar.session.action'
  >
  & PropsRenderFactories & InjectFace<SidebarRootInjected> & PropsLocale<'sidebar'>
