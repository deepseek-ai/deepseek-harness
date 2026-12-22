/** Local grouped navigation for installed plugins, built-in settings, and experimental extensions. */
import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode,
} from 'react'
import {
  IconChevronRightOutlineRegular, IconCloseFillRegular,
  IconPlusOutlineRegular, IconSearchOutlineRegular, PluginArtworkDefault,
  PluginArtworkLoop, PluginArtworkSearch, PluginArtworkSubagent, PluginArtworkTerminal,
  Menu, Switch, Tooltip, type IconProps,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { MINE_SIDEBAR_MAX, MINE_SIDEBAR_MIN } from './navigation-store.ts'
import type { PluginSectionToggle } from './slot-contract.ts'
import type { Translate } from './presentation.ts'
import css from './MyPluginsWorkspace.module.css'
import pageCss from './PluginManagerPage.module.css'

/** Artwork map matching built-in plugin settings items by configuration id. */
const BUILTIN_ARTWORK = new Map<string, (props: IconProps) => ReactNode>([
  ['shell', PluginArtworkTerminal],
  ['agent-loop', PluginArtworkLoop],
  ['subagent', PluginArtworkSubagent],
  ['web-search', PluginArtworkSearch],
])

/** A navigation destination owned by the plugin manager workspace. */
export interface MyPluginEntry {
  readonly id: string
  readonly label: string
  /** Package name used by sidebar filtering and element targeting alongside the display label. */
  readonly packageName?: string
  /** Additional localized titles retained for cross-language sidebar search. */
  readonly searchTitles?: readonly string[]
  /** Built-in item identifier used for element targeting. */
  readonly itemId?: string
  /** Host enablement for package entries; built-in settings omit it. */
  readonly enabled?: boolean
  /** Controls contributed by entries without a bundle detail action. */
  readonly customToggle?: PluginSectionToggle | undefined
  readonly needsInstall?: boolean
  /** Host runtime status tag for package entries (`running`, `off`, `failed`, etc.). */
  readonly status?: string
  readonly highlighted?: boolean
  readonly hasUpdate?: boolean
  readonly iconSrc?: string | undefined
  readonly iconKind?: string | undefined
}

function EntryArtwork({ entry }: { readonly entry: MyPluginEntry }): ReactNode {
  const source = entry.iconSrc
  const [settled, setSettled] = useState<{ readonly source: string; readonly status: 'ready' | 'failed' }>()
  const failed = settled?.status === 'failed' && settled.source === source
  const loading = Boolean(source) && !failed && !(settled?.status === 'ready' && settled.source === source)
  const observeImage = useCallback((image: HTMLImageElement | null) => {
    if (image !== null && image.complete && source) {
      setSettled({ source, status: image.naturalWidth > 0 ? 'ready' : 'failed' })
    }
  }, [source])
  const Fallback = (entry.iconKind === undefined ? undefined : BUILTIN_ARTWORK.get(entry.iconKind)) ?? PluginArtworkDefault
  return (
    <span
      className={css.icon}
      aria-hidden="true"
      data-muted={entry.enabled === false || entry.needsInstall}
      data-icon-loading={loading || undefined}
    >
      {source && !failed ? (
        <>
          {loading && <span className={`${css.iconSkeleton} ${pageCss.skeletonFill}`} data-plugin-icon-skeleton />}
          <img
            key={source}
            ref={observeImage}
            src={source}
            alt=""
            width={22}
            height={22}
            onLoad={() => { setSettled({ source, status: 'ready' }) }}
            onError={() => { setSettled({ source, status: 'failed' }) }}
          />
        </>
      ) : <Fallback size={22} />}
    </span>
  )
}

/** A group retains the Host inventory ordering and optional collapsed row cap. */
export interface MyPluginGroup {
  readonly id: string
  readonly label: string
  readonly entries: readonly MyPluginEntry[]
  readonly initiallyVisibleIds?: readonly string[]
  /** Maximum collapsed rows; an otherwise hidden selected entry occupies the final slot. */
  readonly initiallyVisibleCount?: number
  /** Keep enabled entries visible while collapsed even past `initiallyVisibleCount`. */
  readonly pinEnabled?: boolean
  /** Optional `+` icon action rendered on the right of the group header. */
  readonly headerAction?:
    | {
      readonly label: string
      readonly active?: boolean
      readonly onClick: () => void
      readonly items?: undefined
    }
    | {
      readonly label: string
      readonly items: readonly { readonly id: string; readonly label: string; readonly onSelect: () => void }[]
    }
  /** Keep the group header visible when its entries list is empty and no search filter is active. */
  readonly keepWhenEmpty?: boolean
}

/** Section actions preserve the selected detail while their menu is open. */
function GroupAction({ action }: { readonly action: NonNullable<MyPluginGroup['headerAction']> }): ReactNode {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => { setOpen(false) }, [])
  const activate = useCallback(() => {
    if (action.items === undefined) action.onClick()
    else setOpen(value => !value)
  }, [action])
  const select = useCallback((id: string) => {
    setOpen(false)
    action.items?.find(item => item.id === id)?.onSelect()
  }, [action.items])
  const anchor = (
    <Tooltip label={action.label} side="bottom" delayMs={300} portal>
      <button type="button" className={css.headerAction} aria-label={action.label}
        data-active={(action.items === undefined ? action.active : open) || undefined}
        aria-haspopup={action.items === undefined ? undefined : 'menu'}
        aria-expanded={action.items === undefined ? undefined : open} onClick={activate}>
        <IconPlusOutlineRegular size={13} aria-hidden="true" />
      </button>
    </Tooltip>
  )
  if (action.items === undefined) return anchor
  return <Menu open={open} anchor={anchor} items={action.items} onSelect={select} onClose={close} portal autoFocus align="end" />
}

/** Non-interactive placeholders follow the sidebar's group, icon, and row spacing. */
function NavigationSkeleton({ label, announce }: { readonly label: string; readonly announce: boolean }): ReactNode {
  return (
    <div className={css.skeleton} {...(announce ? { role: 'status', 'aria-label': label } : { 'aria-hidden': true })}>
      {[4, 4].map((count, group) => (
        <section key={group} className={css.group} aria-hidden="true">
          <div className={`${css.groupHeader} ${css.skeletonHeading}`}><span className={pageCss.skeletonFill} /></div>
          <div className={css.entries}>
            {Array.from({ length: count }, (_, row) => (
              <div key={row} className={css.entry}>
                <span className={css.icon}>
                  <span className={`${css.iconSkeleton} ${pageCss.skeletonFill}`} />
                </span>
                <span className={`${css.skeletonLabel} ${pageCss.skeletonFill}`} />
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}

function collapsedEntries(group: MyPluginGroup, selected: string | undefined): readonly MyPluginEntry[] {
  const { entries, initiallyVisibleIds, initiallyVisibleCount, pinEnabled } = group
  const selectedEntry = entries.find(entry => entry.id === selected)
  if (initiallyVisibleIds !== undefined) {
    const initial = entries.filter(entry => initiallyVisibleIds.includes(entry.id))
    const pinned = selectedEntry && !initial.includes(selectedEntry) ? [...initial, selectedEntry] : initial
    return entries.filter(entry => pinned.includes(entry))
  }
  if (initiallyVisibleCount === undefined) return entries
  if (!pinEnabled) {
    const initial = entries.slice(0, initiallyVisibleCount)
    if (!selectedEntry || initial.includes(selectedEntry)) return initial
    return [...initial.slice(0, Math.max(0, initiallyVisibleCount - 1)), selectedEntry]
  }
  let remainingSlots = Math.max(0, initiallyVisibleCount - entries.filter(entry => entry.enabled === true).length)
  const initial = entries.filter((entry) => {
    if (entry.enabled === true) return true
    if (remainingSlots > 0) {
      remainingSlots -= 1
      return true
    }
    return false
  })
  if (!selectedEntry || initial.includes(selectedEntry)) return initial
  const dropIndex = initial.findLastIndex(entry => entry.enabled !== true)
  const trimmed = dropIndex >= 0 ? initial.filter((_, index) => index !== dropIndex) : initial
  return [...trimmed, selectedEntry]
}

/** Step size (px) when resizing the plugin sidebar with arrow keys. */
const SIDEBAR_KEY_STEP = 16

/** Vertical resize handle along the sidebar's trailing edge, matching AppFrame's 8px hit strip. */
function SidebarResizeHandle({
  width, label, onMeasureWidth, onResize,
}: {
  readonly width: number
  readonly label: string
  readonly onMeasureWidth: () => number
  readonly onResize: (nextWidth: number) => void
}): ReactNode {
  const drag = useRef<{
    element: HTMLDivElement
    id: number
    startX: number
    startWidth: number
    latestX: number
    frame: number | null
  } | null>(null)
  const resizeRef = useRef(onResize)
  resizeRef.current = onResize

  const stop = useCallback(() => {
    const state = drag.current
    if (state === null) return
    drag.current = null
    if (state.frame !== null) cancelAnimationFrame(state.frame)
    if (state.element.hasPointerCapture(state.id)) state.element.releasePointerCapture(state.id)
  }, [])
  useEffect(() => stop, [stop])

  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || drag.current !== null) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = {
      element: event.currentTarget,
      id: event.pointerId,
      startX: event.clientX,
      startWidth: onMeasureWidth(),
      latestX: event.clientX,
      frame: null,
    }
  }, [onMeasureWidth])

  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const state = drag.current
    if (state === null || state.id !== event.pointerId) return
    state.latestX = event.clientX
    if (state.frame !== null) return
    state.frame = requestAnimationFrame(() => {
      state.frame = null
      resizeRef.current(state.startWidth + (state.latestX - state.startX))
    })
  }, [])

  const handlePointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const state = drag.current
    if (state === null || state.id !== event.pointerId) return
    if (event.clientX !== state.startX) resizeRef.current(state.startWidth + (event.clientX - state.startX))
    stop()
  }, [stop])

  const handlePointerCancel = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.id === event.pointerId) stop()
  }, [stop])

  const handleKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    const targets: Record<string, number> = {
      ArrowLeft: width - SIDEBAR_KEY_STEP,
      ArrowRight: width + SIDEBAR_KEY_STEP,
      Home: MINE_SIDEBAR_MIN,
      End: MINE_SIDEBAR_MAX,
    }
    const next = targets[event.key]
    if (next === undefined) return
    event.preventDefault()
    resizeRef.current(next)
  }, [width])

  return (
    <div
      className={css.resizeHandle}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={MINE_SIDEBAR_MIN}
      aria-valuemax={MINE_SIDEBAR_MAX}
      aria-valuenow={width}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onLostPointerCapture={handlePointerCancel}
      onKeyDown={handleKeyDown}
    />
  )
}

/**
 * Render grouped sidebar navigation with pinned, real-time label/package-name search and in-place group folding.
 * Retains the search query and expansion state across compact detail transitions.
 * @param props - layout mode, visibility, groups, active selection, selection handler, and translator.
 * @returns the sidebar navigation rail.
 */
export function MyPluginsWorkspace({
  compact, hidden, loading, announceLoading = true, notices, groups, selected, onSelect, t,
  expandedGroups: controlledExpandedGroups, onToggleGroup, initialScrollTop = 0, onScrollTopChange,
  sidebarWidth = null, onResizeSidebar,
}: {
  readonly compact: boolean
  readonly hidden: boolean
  readonly loading: boolean
  /** Announce loading as a status region; omit when the adjacent detail skeleton owns the status role. */
  readonly announceLoading?: boolean
  /** Inventory and client synchronization notices follow the last visible group. */
  readonly notices?: ReactNode
  readonly groups: readonly MyPluginGroup[]
  readonly selected: string | undefined
  readonly onSelect: (id: string) => void
  readonly t: Translate
  /** Controlled expanded group ids persisted across panel and tab switches. */
  readonly expandedGroups?: ReadonlySet<string>
  /** Toggle a persisted group's expanded state. */
  readonly onToggleGroup?: (groupId: string) => void
  /** Initial sidebar scroll offset restored once real entries load. */
  readonly initialScrollTop?: number
  /** Persist the sidebar scroll offset when the navigation rail unmounts. */
  readonly onScrollTopChange?: (scrollTop: number) => void
  /** Current persisted desktop sidebar width, or null for the default minimum width. */
  readonly sidebarWidth?: number | null
  /** Persist a resized desktop sidebar width. */
  readonly onResizeSidebar?: (width: number) => void
}): ReactNode {
  const [localExpandedGroups, setLocalExpandedGroups] = useState<ReadonlySet<string>>(() => new Set())
  const expandedGroups = controlledExpandedGroups ?? localExpandedGroups
  const [query, setQuery] = useState('')
  const shellRef = useRef<HTMLDivElement>(null)
  const navigationRef = useRef<HTMLDivElement>(null)
  const currentWidth = sidebarWidth ?? MINE_SIDEBAR_MIN
  const measureWidth = useCallback((): number => {
    const measured = (shellRef.current as HTMLDivElement).getBoundingClientRect().width
    return measured > 0 ? measured : currentWidth
  }, [currentWidth])
  const scrollTopRef = useRef(initialScrollTop)
  const scrollRestored = useRef(false)
  const onScrollTopChangeRef = useRef(onScrollTopChange)
  onScrollTopChangeRef.current = onScrollTopChange
  useLayoutEffect(() => {
    if (loading || scrollRestored.current) return
    scrollRestored.current = true
    if (initialScrollTop > 0) (navigationRef.current as HTMLElement).scrollTop = initialScrollTop
  }, [loading, initialScrollTop])
  useLayoutEffect(() => () => { onScrollTopChangeRef.current?.(scrollTopRef.current) }, [])
  const groupIndexes = useMemo(() => groups.map(group => ({
    group,
    index: new TextSearchIndex(group.entries, entry => ({
      fuzzy: [entry.label, entry.packageName, ...(entry.searchTitles ?? [])],
    })),
  })), [groups])
  const trimmedQuery = query.trim()
  const searching = trimmedQuery.length > 0
  const visibleGroups = groupIndexes
    .map(({ group, index }) => ({
      ...group,
      entries: searching ? index.search(trimmedQuery) : group.entries,
    }))
    .filter(group => group.entries.length > 0 || (!searching && group.keepWhenEmpty === true))
  const navigationId = useId()
  const [barsVisible, setBarsVisible] = useState(false)
  const lingerTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => { clearTimeout(lingerTimer.current) }, [])

  return (
    <div
      ref={shellRef}
      className={css.navigationShell}
      hidden={hidden}
      data-mobile={compact || undefined}
      onPointerEnter={(event) => {
        if (event.pointerType === 'touch') return
        clearTimeout(lingerTimer.current)
        setBarsVisible(true)
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'touch') return
        clearTimeout(lingerTimer.current)
        lingerTimer.current = setTimeout(() => { setBarsVisible(false) }, 2000)
      }}
    >
      <nav
        className={css.navigation}
        hidden={hidden}
        data-mobile={compact || undefined}
        aria-label={t('mineNavigation')}
        aria-busy={loading}
      >
        <div className={css.searchHeader}>
          <div className={css.searchField}>
            <span className={css.searchLeading} aria-hidden="true"><IconSearchOutlineRegular size={11} /></span>
            <input
              className={css.searchInput}
              type="text"
              role="searchbox"
              value={query}
              disabled={loading}
              placeholder={t('mineSearchNames')}
              aria-label={t('mineSearchNames')}
              onChange={(event) => { setQuery(event.target.value) }}
              onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); setQuery('') } }}
            />
            {query.length > 0 ? (
              <button
                type="button"
                className={css.searchClear}
                disabled={loading}
                aria-label={t('mineSearchClear')}
                onMouseDown={(event) => { event.preventDefault() }}
                onClick={() => { setQuery('') }}
              >
                <IconCloseFillRegular size={12} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>
        <div ref={navigationRef} className={css.scrollList} data-plugin-scroll-list data-quiet-bars={!barsVisible || undefined}
          onScroll={(event) => { scrollTopRef.current = event.currentTarget.scrollTop }}>
          {loading ? <NavigationSkeleton label={t('loading')} announce={announceLoading} /> : null}
          {!loading && searching && visibleGroups.length === 0 ? <p className={css.searchEmpty} role="status">{t('mineSearchEmpty')}</p> : null}
          {!loading && visibleGroups.map((group) => {
            const expanded = searching || expandedGroups.has(group.id)
            const primary = collapsedEntries(group, selected)
            const remaining = searching ? 0 : group.entries.length - primary.length
            const entries = expanded ? group.entries : primary
            const listId = `${navigationId}-${group.id}`
            return (
              <section className={css.group} key={group.id} data-mine-group={group.id}>
                <div className={css.groupHeader}>
                  <h2 className={css.heading}>{group.label}</h2>
                  {group.headerAction ? <GroupAction action={group.headerAction} /> : null}
                </div>
                <div className={css.entries} id={listId}>
                  {entries.map(entry => (
                    <div
                      key={entry.id}
                      className={css.entryRow}
                      data-enabled={entry.enabled}
                      data-selected={selected === entry.id || undefined}
                      data-plugin-highlight={entry.highlighted || undefined}
                      {...entry.packageName === undefined ? {} : { 'data-plugin-package': entry.packageName }}
                      {...entry.status === undefined ? {} : { 'data-plugin-status': entry.status }}
                      {...entry.itemId === undefined ? {} : { 'data-plugin-item': entry.itemId }}
                    >
                      <button
                        type="button"
                        className={css.entry}
                        aria-label={entry.label}
                        aria-current={selected === entry.id ? 'page' : undefined}
                        onClick={() => { onSelect(entry.id) }}
                      >
                        <EntryArtwork entry={entry} />
                        <span className={css.entryTitle}>
                          <span className={css.label}>{entry.label}</span>
                        </span>
                        {entry.hasUpdate ? <span className={css.updateDot} role="img" aria-label={t('statusUpdateAvailable')} /> : null}
                        {compact ? <IconChevronRightOutlineRegular size={16} aria-hidden="true" /> : null}
                      </button>
                      {entry.customToggle && <Switch {...entry.customToggle} />}
                    </div>
                  ))}
                </div>
                {remaining > 0 && (
                  <button
                    type="button"
                    className={css.expand}
                    aria-expanded={expanded}
                    aria-controls={listId}
                    onClick={() => {
                      if (onToggleGroup !== undefined) {
                        onToggleGroup(group.id)
                        return
                      }
                      setLocalExpandedGroups((value) => {
                        const next = new Set(value)
                        if (next.has(group.id)) next.delete(group.id)
                        else next.add(group.id)
                        return next
                      })
                    }}
                  >
                    {t(expanded ? 'mineCollapse' : 'mineExpandMore', { count: String(remaining) })}
                  </button>
                )}
              </section>
            )
          })}
          {notices}
        </div>
      </nav>
      {!compact && onResizeSidebar !== undefined && (
        <SidebarResizeHandle
          width={currentWidth}
          label={t('mineResizeSidebar')}
          onMeasureWidth={measureWidth}
          onResize={onResizeSidebar}
        />
      )}
    </div>
  )
}
