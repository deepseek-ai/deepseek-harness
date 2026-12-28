/**
 * Commits each docking intent and its layout repairs as one history entry. Expanded panes must stay
 * populated. A page kind is unique within its pane, so merging duplicates retains the destination tab.
 * Unchanged focus adds no history.
 * @see [State](../../README.md#state)
 */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'
import { clearSidebarLayout, readSidebarLayout, writeSidebarLayout } from './persistence.ts'
import type {
  DockMode, DockZone, FloatRect, History, LayoutOp, LayoutState, Mint, PaneId, PlannedTab, SplitId, TabId, TabOpenMode, TabRecord,
} from '@deepseek-ai/dsh-client-ui-dockkit/client'
import {
  activeDockPaneId, createInitialState, dockPaneIds, EMPTY_HISTORY, findContentTab, findPaneContentTab, findTabPane, getPane,
  planDropTab, planDuplicateTab, planFloatTab, planOpenContent, planPlaceTab, planResizeSplit, planSetExpanded,
  planSetMode, planSettle, planSplitPane, planUnfloatPane, record, replay, stepBack, stepForward,
} from '@deepseek-ai/dsh-client-ui-dockkit/client'
import { GUIDE_KIND, pageAddress, type SidebarRightSeed } from './contract/seed.ts'
import type { SidebarRightDestination } from './contract/slots.ts'

/** One session's docking surface: the layout, its sequence, and the id counter. */
export interface SurfaceState {
  readonly layout: LayoutState
  readonly history: History
  /** How many ids this surface has minted; carried so replay stays reproducible. */
  readonly minted: number
}

/**
 * Every session's surface, keyed by session id.
 *
 * Written mutable because an action receives this type as its draft; the
 * immutability that matters is behavioural — actions only ever assign a whole
 * new map, never reach into one.
 */
export interface SidebarRightState {
  bySession: Record<string, SurfaceState>
}

/** A planner call, as the store needs it: state and a mint in, operations out. */
type SurfacePlan = (state: LayoutState, mint: Mint, makeTab: (id: TabId) => TabRecord) => readonly LayoutOp[]

/**
 * Decide whether an explicit close may remove a tab.
 * @param surface - current surface.
 * @param tabId - tab requested for closing.
 * @returns false for a missing tab or the guide standing as the only docked tab.
 */
export function canCloseTab(surface: SurfaceState, tabId: TabId): boolean {
  const tab = surface.layout.tabs[tabId]
  return tab !== undefined && !(tab.kind === GUIDE_KIND && soleDockedTab(surface.layout, tabId))
}

/** Build the currently selected default tab. */
function seedRecord(id: TabId, seed: () => SidebarRightSeed): TabRecord {
  const initial = seed()
  return { id, kind: initial.kind, title: initial.title, contentId: pageAddress(initial.kind) }
}

/**
 * What the navigation controller asks the store to open, the address already
 * claimed. Placement is by `replaceTab` first, then `paneId`, then the active pane.
 */
export interface OpenContentIntent {
  readonly kind: string
  readonly contentId: string
  readonly title: string
  /** Land a new tab in this pane. */
  readonly paneId?: PaneId
  /** Split the target pane and put new content alone in the new pane. */
  readonly preferNewPane?: boolean
  /** Land new content in this tab's place and close it in the same entry; a reveal keeps it. See `SidebarRightPlacement.replaceTab`. */
  readonly replaceTab?: TabId
  /** Resource tabs reveal an existing identity by default; `false` permits duplicates. Pages always deduplicate within the target pane. */
  readonly revealIfOpened?: boolean
  /** Background modes preserve selection and expansion for both new and reused tabs. */
  readonly openMode?: TabOpenMode
  /** Settle in this host instead, ignoring every placement field above; see `SidebarRightOpenResourceOptions.destination`. */
  readonly destination?: SidebarRightDestination
}

/**
 * First tab showing (kind, contentId) in one host: docked panes in visual
 * order, or floating panels from the bottom of the stack.
 * @param state - current layout.
 * @param destination - the host searched.
 * @param contentId - the content identity.
 * @param kind - the claimed kind.
 * @returns the tab, or `undefined` when that host shows no such content.
 */
export function findHostContentTab(
  state: LayoutState, destination: SidebarRightDestination, contentId: string, kind: string,
): TabId | undefined {
  const panes = destination === 'sidebar' ? dockPaneIds(state) : state.floats
  for (const paneId of panes) {
    const found = findPaneContentTab(state, paneId, contentId, kind)
    if (found !== undefined) return found
  }
  return undefined
}

/**
 * Plan an open into an explicit host: reveal the copy already there, else move
 * one copy from the other host, else open a new tab there. A move keeps the
 * tab record, so its occurrence survives the commit.
 * @param state - current layout.
 * @param mint - id source for a new tab or floating pane.
 * @param intent - the claimed content and its host.
 * @param destination - the host.
 * @returns the operations plus the tab they settle on.
 */
function planOpenIn(state: LayoutState, mint: Mint, intent: OpenContentIntent, destination: SidebarRightDestination): PlannedTab {
  const { kind, contentId, title } = intent
  const other = destination === 'sidebar' ? 'float' : 'sidebar'
  const here = findHostContentTab(state, destination, contentId, kind)
  const there = here === undefined ? findHostContentTab(state, other, contentId, kind) : undefined
  if (destination === 'sidebar') {
    const expand = planSetExpanded(state, true)
    if (here !== undefined) return { ops: [...expand, { type: 'focusTab', tabId: here }], tabId: here }
    const paneId = activeDockPaneId(state)
    if (there !== undefined) return { ops: [...expand, ...planUnfloatPane(state, findTabPane(state, there).id, paneId)], tabId: there }
    const opened = planOpenContent(state, mint, { kind, contentId, title, paneId, revealIfOpened: false })
    return { ops: [...expand, ...opened.ops], tabId: opened.tabId }
  }
  if (here !== undefined) return { ops: [{ type: 'focusTab', tabId: here }], tabId: here }
  if (there !== undefined) return { ops: planFloatTab(state, mint, there).ops, tabId: there }
  // A new floating tab passes through the default docked pane inside this one
  // entry, seated just after that pane's active tab so the pane's selection is
  // what it was once the tab leaves; no state between the two is ever committed.
  const paneId = activeDockPaneId(state)
  const pane = getPane(state, paneId)
  const index = pane.activeTabId === undefined ? 0 : pane.tabs.indexOf(pane.activeTabId) + 1
  const opened = planOpenContent(state, mint, { kind, contentId, title, paneId, index, revealIfOpened: false })
  return { ops: [...opened.ops, ...planFloatTab(state, mint, opened.tabId).ops], tabId: opened.tabId }
}

/** A mint that counts, so the surface can carry its position forward. */
function counting(from: number): { mint: Mint; used: () => number } {
  let counter = from
  // The mint is where a string becomes a branded id: the prefix names the kind,
  // the counter keeps every id of this surface unique.
  const mint = ((prefix: string): string => {
    counter += 1
    return `${prefix}${counter}`
  }) as Mint
  return { mint, used: () => counter }
}

/**
 * The surface a session starts with: collapsed, one pane, no tabs. The default
 * page is not seeded here — the settle rule seeds it when the column first
 * expands still empty, so a collapsed column never holds a page nobody asked
 * for, and an open into a fresh surface shows only what it opened.
 * @returns the initial surface.
 */
export function createSurface(): SurfaceState {
  const counter = counting(0)
  return {
    layout: createInitialState({ next: counter.mint }),
    history: EMPTY_HISTORY,
    minted: counter.used(),
  }
}

/** The tab showing `kind`'s page in a pane, if any. */
function panePage(state: LayoutState, paneId: PaneId, kind: string): TabId | undefined {
  return findPaneContentTab(state, paneId, pageAddress(kind), kind)
}

/**
 * The kind whose page a tab shows, or `undefined` for a resource tab. A pane
 * holds at most one page of each kind, so a page tab is never copied.
 */
function pageKind(state: LayoutState, tabId: TabId): string | undefined {
  const tab = state.tabs[tabId]
  return tab !== undefined && tab.contentId === pageAddress(tab.kind) ? tab.kind : undefined
}

/**
 * Whether a tab stands alone on the docked surface: its pane is the sole docked
 * pane and holds nothing else. Floating panels do not count — they render
 * whether or not the column is expanded.
 * @param state - current layout.
 * @param tabId - the tab asked about.
 * @returns `true` for the docked surface's only tab.
 */
export function soleDockedTab(state: LayoutState, tabId: TabId): boolean {
  const pane = findTabPane(state, tabId)
  return pane.host === 'dock' && pane.tabs.length === 1 && dockPaneIds(state).length === 1
}

/** Focus a tab: nothing to plan while it is its pane's active tab and its pane is the active one. */
function planFocusTab(state: LayoutState, tabId: TabId): readonly LayoutOp[] {
  const pane = findTabPane(state, tabId)
  return pane.activeTabId === tabId && state.activePaneId === pane.id ? [] : [{ type: 'focusTab', tabId }]
}

/** Focus a pane: nothing to plan while it is the active one. */
function planFocusPane(state: LayoutState, paneId: PaneId): readonly LayoutOp[] {
  return state.activePaneId === paneId ? [] : [{ type: 'focusPane', paneId }]
}

/**
 * Plan a tab's arrival in a docked pane: a page arriving where its kind's page
 * already shows merges into it, anything else plans as the kit does.
 * @param state - current layout.
 * @param tabId - the arriving tab.
 * @param toPaneId - the pane it arrives in.
 * @param otherwise - the kit's plan for the move.
 * @returns the operations.
 */
function arriving(state: LayoutState, tabId: TabId, toPaneId: PaneId, otherwise: () => readonly LayoutOp[]): readonly LayoutOp[] {
  const kind = pageKind(state, tabId)
  if (kind === undefined) return otherwise()
  const existing = panePage(state, toPaneId, kind)
  if (existing === undefined || existing === tabId) return otherwise()
  return [{ type: 'closeTab', tabId }, { type: 'focusTab', tabId: existing }]
}

/**
 * Run one planner against a surface, settle what it left behind, and record the
 * whole intent as one history entry.
 * @param surface - the session's current surface.
 * @param plan - the kit planner to consult.
 * @param seed - the registered default page for an empty docked pane.
 * @returns the next surface, or the same one when the intent changes nothing.
 */
function advance(surface: SurfaceState, plan: SurfacePlan, seed: () => SidebarRightSeed): SurfaceState {
  const counter = counting(surface.minted)
  const makeTab = (id: TabId): TabRecord => seedRecord(id, seed)
  const planned = plan(surface.layout, counter.mint, makeTab)
  if (planned.length === 0) return surface
  // The settle planner reads the state the intent produces, so it is applied
  // to a scratch copy first; the record then applies both parts once. The
  // seed factory is withheld while the intent leaves the column collapsed:
  // an empty collapsed column stays empty until the expansion that shows it.
  const after = replay(surface.layout, planned)
  const settled = planSettle(after, counter.mint, after.expanded ? makeTab : undefined)
  const stepped = record(surface.history, surface.layout, [...planned, ...settled])
  return { layout: stepped.state, history: stepped.history, minted: counter.used() }
}

/**
 * Replace one session's surface, leaving every other session by reference.
 *
 * A session with no surface yet gets its initial one even when the intent
 * changes nothing: materializing is itself the change.
 */
function seat(
  state: SidebarRightState,
  sessionId: string,
  next: (surface: SurfaceState) => SurfaceState,
): Record<string, SurfaceState> {
  const existing = state.bySession[sessionId]
  const updated = next(existing ?? createSurface())
  return updated === existing ? state.bySession : { ...state.bySession, [sessionId]: updated }
}

/** Declared write set; each entry is one settled intent. */
type SidebarRightActions = {
  open: (draft: SidebarRightState, sessionId: string) => void
  setExpanded: (draft: SidebarRightState, sessionId: string, expanded: boolean) => void
  toggleExpanded: (draft: SidebarRightState, sessionId: string) => void
  setMode: (draft: SidebarRightState, sessionId: string, mode: DockMode) => void
  setFullscreen: (draft: SidebarRightState, sessionId: string, fullscreen: boolean, autoFullscreen: boolean) => void
  splitPane: (draft: SidebarRightState, sessionId: string, paneId?: PaneId, settled?: (paneId: PaneId) => void) => void
  openContent: (
    draft: SidebarRightState,
    sessionId: string,
    intent: OpenContentIntent,
    settled: (tabId: TabId) => void,
  ) => void
  duplicateTab: (draft: SidebarRightState, sessionId: string, tabId: TabId) => void
  closeTab: (draft: SidebarRightState, sessionId: string, tabId: TabId) => void
  focusTab: (draft: SidebarRightState, sessionId: string, tabId: TabId, reveal?: boolean) => void
  /** Select a tab in its pane outside the layout history, preserving the undo position and redo branch. */
  selectTab: (draft: SidebarRightState, sessionId: string, tabId: TabId) => void
  focusPane: (draft: SidebarRightState, sessionId: string, paneId: PaneId) => void
  placeTab: (draft: SidebarRightState, sessionId: string, tabId: TabId, toPaneId: PaneId, index: number) => void
  dropTab: (draft: SidebarRightState, sessionId: string, tabId: TabId, paneId: PaneId, zone: DockZone) => void
  floatTab: (draft: SidebarRightState, sessionId: string, tabId: TabId, rect?: FloatRect) => void
  unfloatPane: (draft: SidebarRightState, sessionId: string, paneId: PaneId) => void
  /** Return a tab's floating pane, if any, to the docked column as its active page, then set the column's expansion. */
  dockTabExpanded: (draft: SidebarRightState, sessionId: string, tabId: TabId, expanded: boolean) => void
  moveFloat: (draft: SidebarRightState, sessionId: string, paneId: PaneId, x: number, y: number) => void
  resizeFloat: (draft: SidebarRightState, sessionId: string, paneId: PaneId, rect: FloatRect) => void
  resizeSplit: (draft: SidebarRightState, sessionId: string, splitId: SplitId, sizes: readonly number[]) => void
  undo: (draft: SidebarRightState, sessionId: string) => void
  redo: (draft: SidebarRightState, sessionId: string) => void
}

/** One direction through the recorded sequence. */
type HistoryStepper =
  (history: History, state: LayoutState) => { history: History; state: LayoutState } | undefined

/** Step a surface through the history in one direction. */
function stepped(surface: SurfaceState, step: HistoryStepper): SurfaceState {
  const moved = step(surface.history, surface.layout)
  return moved === undefined ? surface : { ...surface, layout: moved.state, history: moved.history }
}

/**
 * Create the Sidebar store handle with per-Session JSON persistence in localStorage.
 *
 * The default page arrives as a thunk: a pane is seeded when a split or an
 * expansion of an empty column needs one, which can be long after the store was
 * built and in a language the user has since changed to.
 * @param seed - the registered default page, read at each mint.
 * @returns the handle (spec, type, identity, and factory in one).
 */
export function createSidebarRightStore(
  seed: () => SidebarRightSeed,
): EngineStoreHandle<SidebarRightState, SidebarRightActions> {
  const handle = defineStore<SidebarRightState, SidebarRightActions>({
    init: (): SidebarRightState => ({ bySession: {} }),
    actions: {
      // Materialize a session's surface without changing it, so the first read
      // after a session switch sees the collapsed empty column rather than nothing.
      open: (d, sessionId: string) => { d.bySession = seat(d, sessionId, surface => surface) },
      setExpanded: (d, sessionId: string, expanded: boolean) => {
        d.bySession = seat(d, sessionId, s => advance(s, state => planSetExpanded(state, expanded), seed))
      },
      toggleExpanded: (d, sessionId: string) => {
        d.bySession = seat(d, sessionId, s => advance(s, state => planSetExpanded(state, !state.expanded), seed))
      },
      // Switching presentation is recorded like any other change, so stepping
      // back through the sequence puts the surface back the way it was drawn.
      setMode: (d, sessionId: string, mode: DockMode) => {
        d.bySession = seat(d, sessionId, s => advance(s, state => planSetMode(state, mode), seed))
      },
      // Enter or leave fullscreen as one history entry, expanding when entering from collapsed and collapsing
      // when leaving automatic narrow-viewport fullscreen without mutating manual mode on narrow entry.
      setFullscreen: (d, sessionId: string, fullscreen: boolean, autoFullscreen: boolean) => {
        d.bySession = seat(d, sessionId, s => advance(s, (state) => {
          if (fullscreen) {
            return autoFullscreen
              ? planSetExpanded(state, true)
              : [...planSetExpanded(state, true), ...planSetMode(state, 'fullscreen')]
          }
          if (!state.expanded || (!autoFullscreen && state.mode !== 'fullscreen')) return []
          return autoFullscreen
            ? [...planSetMode(state, 'push'), ...planSetExpanded(state, false)]
            : planSetMode(state, 'push')
        }, seed))
      },
      // `settled` reports the pane the split created, synchronously, because
      // actions return nothing; it is not called when nothing was split.
      splitPane: (d, sessionId: string, paneId?: PaneId, settled?: (paneId: PaneId) => void) => {
        d.bySession = seat(d, sessionId, (s) => {
          const next = advance(s, (state, mint, makeTab) => dockPaneIds(state).length >= 2
            || getPane(state, paneId ?? activeDockPaneId(state)).tabs.length === 0
            ? []
            : planSplitPane(state, mint, paneId, makeTab), seed)
          if (settled !== undefined && next !== s) {
            const before = new Set(dockPaneIds(s.layout))
            for (const id of dockPaneIds(next.layout)) {
              if (!before.has(id)) settled(id)
            }
          }
          return next
        })
      },
      // One entry carries the whole open: revealing the column (an open behind
      // a collapsed panel is not an open) unless it reveals or replaces a
      // floating tab, focusing or seating the tab, and closing the tab new
      // content replaces. `settled` reports the tab the planner landed on,
      // synchronously, because actions return nothing.
      openContent: (d, sessionId: string, intent, settled) => {
        d.bySession = seat(d, sessionId, s => advance(s, (state, mint) => {
          if (intent.destination !== undefined) {
            const planned = planOpenIn(state, mint, intent, intent.destination)
            settled(planned.tabId)
            return planned.ops
          }
          const { kind, contentId, title } = intent
          // A `replaceTab` tab that has closed since names no place, as the controller reads it.
          const replace = intent.replaceTab !== undefined && state.tabs[intent.replaceTab] !== undefined ? intent.replaceTab : undefined
          // A docked replaced tab lends its pane and slot; a floating one is
          // replaced in its panel below, because a floating pane holds one tab.
          const replaced = replace === undefined ? undefined : findTabPane(state, replace)
          const lent = replaced?.host === 'dock' ? replaced : undefined
          const openMode = replace === undefined ? intent.openMode ?? 'foreground' : 'foreground'
          const background = openMode !== 'foreground'
          const requestedPane = lent?.id ?? intent.paneId
          const paneId = background && requestedPane !== undefined && getPane(state, requestedPane).host === 'float'
            ? activeDockPaneId(state) : requestedPane
          const index = lent === undefined || replace === undefined ? undefined : lent.tabs.indexOf(replace)
          // A page is unique per pane, not per surface: the replaced tab's pane,
          // docked or floating, or the pane it would land in may already show
          // it, which is then the tab this open settles on. The same page in
          // another pane never draws the open away — the kit's cross-pane
          // reveal is for resources only.
          const page = contentId === pageAddress(kind)
          const held = page ? panePage(state, replaced?.id ?? paneId ?? activeDockPaneId(state), kind) : undefined
          const revealed = page
            ? held
            : intent.revealIfOpened === false ? undefined : findContentTab(state, contentId, kind)
          // New content replacing a floating tab takes its place in the same
          // pane, at its rectangle and stacking index, without expanding the column.
          if (replace !== undefined && revealed === undefined && replaced?.host === 'float') {
            const tab = { id: mint('tab'), kind, contentId, title }
            settled(tab.id)
            return [
              { type: 'closeTab', tabId: replace },
              { type: 'insertPane', pane: { ...replaced, tabs: [tab.id], activeTabId: tab.id }, tabs: [tab],
                attach: { mode: 'float', index: state.floats.indexOf(replaced.id) } },
              { type: 'focusTab', tabId: tab.id },
            ]
          }
          // A reveal of a floating tab raises its panel and leaves the column as it is.
          const ops: LayoutOp[] = background || (revealed !== undefined && findTabPane(state, revealed).host === 'float')
            ? []
            : [...planSetExpanded(state, true)]
          let openedInNewPane: TabId | undefined
          const split = !background && intent.preferNewPane === true && replace === undefined && revealed === undefined
            ? planSplitPane(state, mint, paneId, (id) => {
              openedInNewPane = id
              return { id, kind, contentId, title }
            })
            : []
          let planned: { readonly ops: readonly LayoutOp[]; readonly tabId: TabId }
          if (revealed !== undefined) {
            planned = { ops: background ? [] : [{ type: 'focusTab' as const, tabId: revealed }], tabId: revealed }
          } else if (openedInNewPane !== undefined) {
            planned = { ops: split, tabId: openedInNewPane }
          } else {
            const revealOption = page ? false : intent.revealIfOpened
            planned = planOpenContent(state, mint, {
              kind,
              contentId,
              title,
              ...paneId === undefined ? {} : { paneId },
              ...index === undefined ? {} : { index },
              openMode,
              ...revealOption === undefined ? {} : { revealIfOpened: revealOption },
            })
          }
          ops.push(...planned.ops)
          // A reveal keeps the replaced tab; only new content takes its place.
          if (replace !== undefined && revealed === undefined) ops.push({ type: 'closeTab', tabId: replace })
          settled(planned.tabId)
          return ops
        }, seed))
      },
      // A page is never copied: the copy would sit beside it in the same pane.
      duplicateTab: (d, sessionId: string, tabId: TabId) => {
        d.bySession = seat(d, sessionId, s =>
          advance(s, (state, mint) => pageKind(state, tabId) !== undefined ? [] : planDuplicateTab(state, mint, tabId).ops, seed))
      },
      // A tab already gone — closed twice by a racing callback and the user — is
      // left alone rather than handed to the kit, which refuses an unknown tab.
      // The docked surface's last tab follows the close rule, whoever asks: the
      // guide stays (the kit hides its close routes through `canCloseTab`, and
      // this plan refuses the programmatic path), and anything else closes
      // together with the column, which stays empty until an expansion seeds
      // the then-current default page.
      closeTab: (d, sessionId: string, tabId: TabId) => {
        d.bySession = seat(d, sessionId, s => advance(s, (state) => {
          if (!canCloseTab(s, tabId)) return []
          if (!soleDockedTab(state, tabId)) return [{ type: 'closeTab', tabId }]
          // The collapse also leaves fullscreen: the reopened column shows only
          // the reseeded default page, which never earns the whole window.
          return [{ type: 'closeTab', tabId }, ...planSetMode(state, 'push'), ...planSetExpanded(state, false)]
        }, seed))
      },
      focusTab: (d, sessionId: string, tabId: TabId, reveal = false) => {
        d.bySession = seat(d, sessionId, s => advance(s, state => [
          ...planFocusTab(state, tabId),
          ...reveal && findTabPane(state, tabId).host === 'dock' ? planSetExpanded(state, true) : [],
        ], seed))
      },
      selectTab: (d, sessionId: string, tabId: TabId) => {
        d.bySession = seat(d, sessionId, (s) => {
          const ops = planFocusTab(s.layout, tabId)
          return ops.length === 0 ? s : { ...s, layout: replay(s.layout, ops) }
        })
      },
      focusPane: (d, sessionId: string, paneId: PaneId) => {
        d.bySession = seat(d, sessionId, s => advance(s, state => planFocusPane(state, paneId), seed))
      },
      placeTab: (d, sessionId: string, tabId: TabId, toPaneId: PaneId, index: number) => {
        d.bySession = seat(d, sessionId, s =>
          advance(s, state => arriving(state, tabId, toPaneId, () => planPlaceTab(state, tabId, toPaneId, index)), seed))
      },
      // Only a centre release lands in the target pane; an edge release makes a
      // new pane, where nothing can already be — and when the release drags a
      // pane's only tab to that pane's own edge, the default page backfills it.
      dropTab: (d, sessionId: string, tabId: TabId, paneId: PaneId, zone: DockZone) => {
        d.bySession = seat(d, sessionId, s => advance(s, (state, mint, makeTab) => {
          if (zone === 'top' || zone === 'bottom') return []
          if (zone !== 'center' && dockPaneIds(state).length >= 2) return []
          const plan = (): readonly LayoutOp[] => planDropTab(state, mint, tabId, paneId, zone, makeTab)
          return zone === 'center' ? arriving(state, tabId, paneId, plan) : plan()
        }, seed))
      },
      floatTab: (d, sessionId: string, tabId: TabId, rect?: FloatRect) => {
        d.bySession = seat(d, sessionId, s =>
          advance(s, (state, mint) => planFloatTab(state, mint, tabId, rect).ops, seed))
      },
      // A floating pane holds one tab; docking it back expands the column and
      // lands in the active docked pane, and only a page is subject to the
      // merge rule there.
      unfloatPane: (d, sessionId: string, paneId: PaneId) => {
        d.bySession = seat(d, sessionId, s => advance(s, (state) => {
          const floated = getPane(state, paneId).tabs[0]
          const plan = (): readonly LayoutOp[] => planUnfloatPane(state, paneId)
          /* v8 ignore next -- a floating pane holds exactly one tab. */
          const ops = floated === undefined ? plan() : arriving(state, floated, activeDockPaneId(state), plan)
          return [...planSetExpanded(state, true), ...ops]
        }, seed))
      },
      // Docking and the expansion change are one intent, so one undo restores the floating panel.
      dockTabExpanded: (d, sessionId: string, tabId: TabId, expanded: boolean) => {
        d.bySession = seat(d, sessionId, s => advance(s, (state) => {
          const pane = findTabPane(state, tabId)
          const docked = pane.host === 'float'
            ? arriving(state, tabId, activeDockPaneId(state), () => planUnfloatPane(state, pane.id))
            : planFocusTab(state, tabId)
          return [...docked, ...planSetExpanded(state, expanded)]
        }, seed))
      },
      moveFloat: (d, sessionId: string, paneId: PaneId, x: number, y: number) => {
        d.bySession = seat(d, sessionId, s => advance(s, () => [{ type: 'moveFloat', paneId, x, y }], seed))
      },
      resizeFloat: (d, sessionId: string, paneId: PaneId, rect: FloatRect) => {
        d.bySession = seat(d, sessionId, s => advance(s, () => [{ type: 'resizeFloat', paneId, rect }], seed))
      },
      resizeSplit: (d, sessionId: string, splitId: SplitId, sizes: readonly number[]) => {
        d.bySession = seat(d, sessionId, s => advance(s, () => planResizeSplit(splitId, sizes, 0.2), seed))
      },
      undo: (d, sessionId: string) => {
        d.bySession = seat(d, sessionId, s => stepped(s, stepBack))
      },
      redo: (d, sessionId: string) => {
        d.bySession = seat(d, sessionId, s => stepped(s, stepForward))
      },
    },
  })
  return { ...handle, create(scopeKey) {
    const instance = handle.create(scopeKey)
    if (scopeKey === undefined) return instance
    const saved = readSidebarLayout(scopeKey)
    if (saved !== undefined) instance.store.set({ bySession: { [scopeKey]: saved } })
    instance.subscribe(() => {
      const surface = instance.getSnapshot().bySession[scopeKey]
      if (surface !== undefined) writeSidebarLayout(scopeKey, surface)
    })
    return { ...instance, clearPersisted: () => { clearSidebarLayout(scopeKey) } }
  } }
}
