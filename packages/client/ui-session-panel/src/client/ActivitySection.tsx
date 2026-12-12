/**
 * Standard Session panel renderer for `sessionPanelActivities` sections: displays
 * active work (`attention` → `running` → `waiting`) followed by settled work
 * (`done`, `failed`, `canceled`, `inactive`) in one unified list. When folding
 * is active and hiding rows past up to four active items hides at least two
 * rows (preserving the `> 5` active threshold while avoiding one-row folds),
 * shows up to four active rows and holds the rest behind a compact fold toggle.
 * Computes elapsed/relative times automatically from numeric `time` timestamps
 * (or renders literal string labels directly), owns
 * the hover-revealed two-press stop confirmation, and dispatches custom status
 * overrides, hover-card bodies, expanded drawers, and row-end controls through
 * keyed slots.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import {
  HoverCard, HoverCardGroup, IconChevronDownOutlineRegular, IconChevronUpOutlineRegular,
  IconRightUpOutlineRegular, IconStopFillRegular, relativeTime, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ContextMenuBindings } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionPanelActivityItem, SessionPanelActivityItemStatus } from './activities.ts'
import { ActivityStatusIcon } from './ActivityStatusIcon.tsx'
import type { NS, SessionPanelKey } from './locales.ts'
import { PanelDetails, type PanelDetailsRenderProps } from './PanelDetails.tsx'
import type { PanelDetailsFact, SessionPanelProps } from './slots.ts'
import css from './ActivitySection.module.css'

/** Active rows shown when a section folds (at most four so a >5-active fold hides at least two rows). */
const FOLD_LIMIT = 4

/** Minimum hidden rows required to fold a section, avoiding one-row folds where the toggle replaces one item. */
const MIN_FOLD_HIDDEN = 2

/** How long an armed stop waits on non-hover/touch screens before disarming. */
const STOP_ARM_TOUCH_MS = 4_000

/** How long a failed stop keeps its hint before resetting. */
const STOP_FAILED_MS = 4_000

/** Refresh cadence for settled relative times when no live `running` row ticks every second. */
const RELATIVE_TICK_MS = 30_000

type StopState = 'idle' | 'armed' | 'failed'

interface StopControllerState {
  readonly phase?: { readonly id: string; readonly state: Exclude<StopState, 'idle'> } | undefined
  readonly stopping: ReadonlyMap<string, number>
}

const ACTIVE_TIER: Record<SessionPanelActivityItemStatus, number> = {
  attention: 0,
  running: 1,
  waiting: 2,
  done: 3,
  failed: 3,
  canceled: 3,
  inactive: 3,
}

const STATUS_LABEL_KEY: Record<SessionPanelActivityItemStatus, SessionPanelKey> = {
  running: 'activity.status.running',
  attention: 'activity.status.attention',
  waiting: 'activity.status.waiting',
  done: 'activity.status.done',
  failed: 'activity.status.failed',
  canceled: 'activity.status.canceled',
  inactive: 'activity.status.inactive',
}

/** Whether an activity item belongs in the active group rather than settled history. */
function isActiveStatus(status: SessionPanelActivityItemStatus): boolean {
  return status === 'attention' || status === 'running' || status === 'waiting'
}

/** Whether a settled activity item displays compact relative time since stopping. */
function hasStoppedTime(status: SessionPanelActivityItemStatus): boolean {
  return status === 'done' || status === 'failed' || status === 'canceled'
}

/** Whether an activity item can offer its two-press stop control. */
function isStoppable(item: SessionPanelActivityItem): boolean {
  return item.onStop !== undefined && isActiveStatus(item.status)
}

/** Order newest numeric `time` timestamp first; timestamped items sort ahead of non-numeric ones so the order is total. */
function compareByLatest(left: SessionPanelActivityItem, right: SessionPanelActivityItem): number {
  const leftAt = typeof left.time === 'number' ? left.time : undefined
  const rightAt = typeof right.time === 'number' ? right.time : undefined
  if (leftAt === rightAt) return 0
  if (leftAt === undefined) return 1
  if (rightAt === undefined) return -1
  return rightAt - leftAt
}

/** Order within the active group: attention → running → waiting, newest numeric `time` first within each tier. */
function compareActive(left: SessionPanelActivityItem, right: SessionPanelActivityItem): number {
  const leftTier = ACTIVE_TIER[left.status]
  const rightTier = ACTIVE_TIER[right.status]
  if (leftTier !== rightTier) return leftTier - rightTier
  return compareByLatest(left, right)
}

/**
 * Partition activity items into active (`attention`, `running`, `waiting`) and
 * settled (`done`, `failed`, `canceled`, `inactive`) groups in standard order.
 * @param items - activity items reported by one activity.
 * @returns the ordered active and settled lists.
 */
export function groupActivityItems(items: readonly SessionPanelActivityItem[]): {
  readonly ongoing: readonly SessionPanelActivityItem[]
  readonly settled: readonly SessionPanelActivityItem[]
} {
  const ongoing: SessionPanelActivityItem[] = []
  const settled: SessionPanelActivityItem[] = []
  for (const item of items) {
    if (isActiveStatus(item.status)) ongoing.push(item)
    else settled.push(item)
  }
  ongoing.sort(compareActive)
  settled.sort(compareByLatest)
  return { ongoing, settled }
}

/** Effective weight of one activity item: defaults to `1` when unspecified. */
function effectiveItemWeight(item: SessionPanelActivityItem): number {
  return item.weight ?? 1
}

/**
 * Choose which activity sections auto-collapse when total activity items across
 * the budgeted panel sections exceed `maxVisible` (default `10`). A section is
 * eligible when folding past up to four active rows hides at least two items
 * (keeping the `> 5` active threshold for active-only sections while avoiding
 * one-row folds). Eligible sections collapse in ascending order of total
 * effective weight of their collapsed items — breaking ties by collapsing
 * sections lower in the panel (larger index) first — until visible items reach
 * `<= maxVisible` or no eligible sections remain.
 * @param sections - budgeted activity sections in top-to-bottom panel display order.
 * @param maxVisible - visible item budget before auto-collapsing (defaults to `10`).
 * @returns ids of the sections that should auto-collapse.
 */
export function selectAutoCollapsedSections(
  sections: readonly { readonly id: string; readonly items: readonly SessionPanelActivityItem[] }[],
  maxVisible = 10,
): ReadonlySet<string> {
  let visible = 0
  const candidates: { readonly id: string; readonly index: number; readonly weight: number; readonly hidden: number }[] = []
  for (let index = 0; index < sections.length; index += 1) {
    const section = sections[index] as { readonly id: string; readonly items: readonly SessionPanelActivityItem[] }
    visible += section.items.length
    const { ongoing, settled } = groupActivityItems(section.items)
    const defaultShown = Math.min(ongoing.length, FOLD_LIMIT)
    const hiddenCount = section.items.length - defaultShown
    if (hiddenCount < MIN_FOLD_HIDDEN) continue
    let weight = 0
    for (let i = defaultShown; i < ongoing.length; i += 1) {
      weight += effectiveItemWeight(ongoing[i] as SessionPanelActivityItem)
    }
    for (const item of settled) {
      weight += effectiveItemWeight(item)
    }
    candidates.push({ id: section.id, index, weight, hidden: hiddenCount })
  }
  const collapsed = new Set<string>()
  if (visible <= maxVisible) return collapsed
  candidates.sort((left, right) => left.weight - right.weight || right.index - left.index)
  for (const candidate of candidates) {
    if (visible <= maxVisible) break
    collapsed.add(candidate.id)
    visible -= candidate.hidden
  }
  return collapsed
}

/**
 * Format an activity duration in at most two adjacent units.
 * @param ms - non-negative duration in milliseconds.
 * @param t - `sessionPanel` dictionary translator.
 * @returns the compact localized duration string.
 */
export function formatActivityDuration(ms: number, t: TranslateNS<typeof NS>): string {
  const totalSeconds = Math.floor(Math.max(0, ms) / 1_000)
  const seconds = totalSeconds % 60
  const totalMinutes = Math.floor(totalSeconds / 60)
  const minutes = totalMinutes % 60
  const totalHours = Math.floor(totalMinutes / 60)
  const hours = totalHours % 24
  const days = Math.floor(totalHours / 24)
  if (days > 0) return t('activity.duration.days', { days, hours })
  if (totalHours > 0) return t('activity.duration.hours', { hours: totalHours, minutes })
  if (totalMinutes > 0) return t('activity.duration.minutes', { minutes: totalMinutes, seconds })
  return t('activity.duration.seconds', { seconds })
}

/**
 * Format a stopped activity's compact relative time since `at`.
 * @param at - epoch ms when the activity entered its stopped state.
 * @param now - current epoch ms.
 * @param t - `sessionPanel` dictionary translator.
 * @returns compact localized relative time (such as `now`, `5m ago`, `2h ago`).
 */
export function formatActivityRelativeTime(at: number, now: number, t: TranslateNS<typeof NS>): string {
  const { unit, n } = relativeTime(at, now)
  if (unit === 'now') return t('activity.relative.now')
  if (unit === 'minutes') return t('activity.relative.minutes', { n })
  if (unit === 'hours') return t('activity.relative.hours', { n })
  if (unit === 'days') return t('activity.relative.days', { n })
  if (unit === 'months') return t('activity.relative.months', { n })
  return t('activity.relative.years', { n })
}

/**
 * Format a token count compactly for an activity hover card (such as `517 tok`,
 * `12.2K tok`, `517K tok`, `1.2M tok`).
 * @param tokens - non-negative token count.
 * @param t - `sessionPanel` dictionary translator.
 * @returns the compact localized token string.
 */
export function formatActivityTokens(tokens: number, t: TranslateNS<typeof NS>): string {
  const value = Math.max(0, Math.round(tokens))
  const scaled = (next: number): string => next >= 100
    ? String(Math.round(next))
    : String(Math.round(next * 10) / 10)
  let compact: string
  if (value < 1_000) compact = String(value)
  else if (value < 1_000_000) compact = t('activity.tokens.thousand', { value: scaled(value / 1_000) })
  else compact = t('activity.tokens.million', { value: scaled(value / 1_000_000) })
  return t('activity.tokens.total', { value: compact })
}

/** Format the trailing time label for one item based on its status and `time`. */
function rowTimeOf(
  status: SessionPanelActivityItemStatus,
  time: number | string | null | undefined,
  now: number,
  t: TranslateNS<typeof NS>,
): string | undefined {
  if (typeof time === 'string') return time
  if (time == null) return undefined
  if (status === 'running') return formatActivityDuration(Math.max(0, now - time), t)
  if (hasStoppedTime(status)) return formatActivityRelativeTime(time, now, t)
  return undefined
}

function stopTitleOf(state: StopState | undefined, t: TranslateNS<typeof NS>): string {
  if (state === 'armed') return t('activity.stop.confirm')
  if (state === 'failed') return t('activity.stop.failed')
  return t('activity.stop')
}

function stopAriaOf(state: StopState | undefined, title: string, label: string, t: TranslateNS<typeof NS>): string {
  if (state === 'armed' || state === 'failed') return title
  return t('activity.stop.aria', { label })
}

function stopClassNameOf(state: StopState): string {
  if (state === 'armed') return `${css.stop} ${css.stopArmed}`
  if (state === 'failed') return `${css.stop} ${css.stopFailed}`
  return css.stop as string
}

function buildHoverDetails(
  item: SessionPanelActivityItem,
  statusIcon: ReactNode,
  statusLabel: string,
  rowTime: string | undefined,
  t: TranslateNS<typeof NS>,
): PanelDetailsRenderProps {
  const details = item.details
  const facts: PanelDetailsFact[] = []
  if (details?.usage?.tokens !== undefined) {
    facts.push({ kind: 'tokens', label: formatActivityTokens(details.usage.tokens, t) })
  }
  if (!isActiveStatus(item.status) && details?.usage?.durationMs !== undefined) {
    facts.push({ kind: 'duration', label: formatActivityDuration(details.usage.durationMs, t) })
  }
  return {
    title: details?.title === null ? undefined : (details?.title ?? item.text),
    status: {
      label: statusLabel,
      time: rowTime === statusLabel ? undefined : rowTime,
    },
    statusIcon,
    lines: details?.description,
    facts: facts.length > 0 ? facts : undefined,
  }
}

/** Props of one rendered activity item row. */
interface ActivityItemRowProps {
  readonly activityId: string
  readonly item: SessionPanelActivityItem
  readonly expanded: boolean
  readonly stopping: boolean
  readonly now: number
  readonly canHover: boolean
  readonly dismissOverlay: () => void
  readonly onToggleExpand: (id: string) => void
  readonly onDisarmStop: (id: string) => void
  readonly stop?: { readonly state: StopState; readonly onPress: () => void } | undefined
  readonly getTriggerProps: ContextMenuBindings['getTriggerProps']
  readonly renderSlot: SessionPanelProps['renderSlot']
  readonly t: TranslateNS<typeof NS>
}

function ActivityItemRow({
  activityId, item, expanded, stopping, now, canHover,
  dismissOverlay, onToggleExpand, onDisarmStop, stop, getTriggerProps, renderSlot, t,
}: ActivityItemRowProps): ReactNode {
  const stopButtonRef = useRef<HTMLButtonElement>(null)
  // Keep the item hover card closed while hovering the stop button, which owns its own tooltip.
  const [onStopButton, setOnStopButton] = useState(false)
  // Row-end controls name themselves in their own tooltips, so the hover card stays closed over them too.
  const [onActions, setOnActions] = useState(false)
  const rowTime = rowTimeOf(item.status, item.time, now, t)
  const trailingTime = stopping ? t('activity.stop.stopping') : rowTime
  const statusLabel = stopping
    ? t('activity.stop.stopping')
    : (item.details?.statusText ?? t(STATUS_LABEL_KEY[item.status]))
  const action = item.action
  const isExpand = action?.kind === 'expand'
  const isGoto = action?.kind === 'goto'
  const interactive = isExpand || isGoto
  const handleBodyClick = useCallback((): void => {
    if (action?.kind === 'goto') {
      action.onClick()
      dismissOverlay()
    } else {
      onToggleExpand(item.id)
    }
  }, [action, dismissOverlay, item.id, onToggleExpand])
  const handleRowPointerLeave = useCallback((event: PointerEvent<HTMLDivElement>): void => {
    if (canHover && event.pointerType !== 'touch') {
      onDisarmStop(item.id)
      // Release pointer-triggered focus on the stop button so `:focus-within` does not pin it open after leaving the row.
      if (stopButtonRef.current !== null && document.activeElement === stopButtonRef.current) {
        stopButtonRef.current.blur()
      }
    }
  }, [canHover, item.id, onDisarmStop])

  const statusNode = item.icon === undefined
    ? renderSlot(
      'conversation.session.panel.activity.item.status',
      { itemId: item.id, status: item.status },
      { entryKey: activityId, fallback: <ActivityStatusIcon status={item.status} /> },
    )
    : (
      <img
        className={css.itemIcon}
        src={item.icon}
        alt=""
        aria-hidden="true"
        width={16}
        height={16}
        draggable={false}
        data-activity-item-icon=""
      />
    )

  const bodyContent = (
    <>
      <span className={css.statusSlot} role="img" aria-label={statusLabel} data-activity-status-slot="">{statusNode}</span>
      <span className={css.text} data-activity-text="">{item.text}</span>
      {trailingTime !== undefined && <span className={css.time} data-activity-time="">{trailingTime}</span>}
    </>
  )

  const stopTitle = stopTitleOf(stop?.state, t)
  const stopAria = stopAriaOf(stop?.state, stopTitle, item.text, t)
  const stopActive = stop !== undefined && stop.state !== 'idle'
  let stopContent: ReactNode = <IconStopFillRegular size={12} />
  if (stop?.state === 'armed') stopContent = <span className={css.stopLabel}>{t('activity.stop')}</span>
  else if (stop?.state === 'failed') stopContent = <span className={css.stopLabel}>{t('activity.stop.failed')}</span>

  const menuTriggerProps = getTriggerProps(item.contextMenu)

  let bodyElement: ReactNode
  if (interactive) {
    bodyElement = (
      <button
        {...menuTriggerProps}
        type="button"
        className={css.rowBody}
        aria-expanded={isExpand ? expanded : undefined}
        onClick={handleBodyClick}
      >
        {bodyContent}
      </button>
    )
  } else {
    bodyElement = <span className={css.rowBody}>{bodyContent}</span>
  }

  // An activity's own row-end controls take the goto arrow's place: pressing the row already navigates.
  const gotoArrow = isGoto
    ? (
      <span className={css.gotoIcon} aria-hidden="true" data-activity-action="goto">
        <IconRightUpOutlineRegular size={14} />
      </span>
    )
    : undefined
  const actions = (
    <span
      className={css.actions}
      data-activity-actions=""
      onPointerEnter={() => { setOnActions(true) }}
      onPointerLeave={() => { setOnActions(false) }}
    >
      {renderSlot(
        'conversation.session.panel.activity.item.actions',
        { itemId: item.id, status: item.status, dismissOverlay },
        { entryKey: activityId, fallback: gotoArrow },
      )}
    </span>
  )

  const rowLine = (
    <div
      {...interactive ? {} : menuTriggerProps}
      className={interactive ? `${css.rowLine} ${css.rowInteractive}` : css.rowLine}
      data-activity-row={item.id}
      data-activity-status={item.status}
      data-activity-stopping={stopping ? 'true' : undefined}
      data-expanded={isExpand ? String(expanded) : undefined}
      data-stop-capable={stop === undefined ? undefined : 'true'}
      data-stop-active={stopActive ? 'true' : undefined}
      onPointerLeave={handleRowPointerLeave}
    >
      {bodyElement}
      {stop !== undefined && (
        <Tooltip label={stopTitle} side="bottom" align="end" delayMs={500} portal>
          <button
            ref={stopButtonRef}
            type="button"
            className={stopClassNameOf(stop.state)}
            data-stop-state={stop.state}
            aria-label={stopAria}
            onPointerEnter={() => { setOnStopButton(true) }}
            onPointerLeave={() => { setOnStopButton(false) }}
            onBlur={() => {
              if (canHover) onDisarmStop(item.id)
            }}
            onClick={() => {
              if (stop.state === 'armed') setOnStopButton(false)
              stop.onPress()
            }}
          >
            {stopContent}
          </button>
        </Tooltip>
      )}
      {actions}
      {isExpand && (
        <span className={css.chevron} aria-hidden="true" data-activity-action="expand">
          <IconChevronDownOutlineRegular size={14} className={expanded ? css.chevronOpen : undefined} />
        </span>
      )}
    </div>
  )

  const hoverDetails = buildHoverDetails(item, statusNode, statusLabel, rowTime, t)
  const hoverBody = renderSlot(
    'conversation.session.panel.activity.item.details',
    { itemId: item.id },
    { entryKey: activityId },
  )

  return (
    <li className={css.item} data-activity-item={item.id}>
      <HoverCard
        grouped
        side="start"
        gap={16}
        surface="theme"
        disabled={expanded || onActions || (onStopButton && stop !== undefined)}
        content={<PanelDetails {...hoverDetails} body={hoverBody} />}
        anchor={rowLine}
      />
      {isExpand && expanded && (
        <div className={css.content} data-activity-content={item.id}>
          {renderSlot('conversation.session.panel.activity.item.content', { itemId: item.id }, { entryKey: activityId })}
        </div>
      )}
    </li>
  )
}

/** Props of one activity section in the Session panel. */
export interface ActivitySectionProps {
  /** Activity id, also keying the item status, details, content, and actions slots. */
  readonly activityId: string
  /** Localized section title, used in accessible fold labels. */
  readonly sectionTitle: string
  /** Non-empty activity item list reported by the activity for this Session. */
  readonly items: readonly SessionPanelActivityItem[]
  /** Close the panel overlay after an item click navigates elsewhere. */
  readonly dismissOverlay: () => void
  /** Whether the primary pointing device supports hover; defaults to `true`. */
  readonly canHover?: boolean | undefined
  /**
   * Whether folding past up to four active rows is enabled; defaults to `true`.
   * `SessionPanel` sets this from {@link selectAutoCollapsedSections}.
   */
  readonly fold?: boolean | undefined
  /** Optional lifted expanded state retained across panel hide/show cycles. */
  readonly expanded?: boolean | undefined
  /** Called with the activity id and next expanded state when the user toggles the fold control. */
  readonly onExpandedChange?: ((activityId: string, expanded: boolean) => void) | undefined
  /** Slot renderer from `SessionPanel`. */
  readonly renderSlot: SessionPanelProps['renderSlot']
  /** Global context-menu trigger bindings for items with a `contextMenu` target. */
  readonly useContextMenu: SessionPanelProps['useContextMenu']
  /** `sessionPanel` dictionary translator. */
  readonly t: TranslateNS<typeof NS>
}

/**
 * Render one activity section as a single ordered list (active items
 * `attention` → `running` → `waiting`, followed by settled items newest-first).
 * When `fold` is true and hiding rows past up to four active items hides at
 * least two items, shows up to four active items plus a clickable toggle
 * revealing the remaining active items and all settled items.
 * @param props - activity identity, items, overlay callback, fold controls, slot renderer, context-menu hook, and copy.
 * @returns the activity section list.
 */
export function ActivitySection({
  activityId, sectionTitle, items, dismissOverlay, canHover = true, fold = true, expanded, onExpandedChange,
  renderSlot, useContextMenu, t,
}: ActivitySectionProps): ReactNode {
  const { getTriggerProps } = useContextMenu()
  const [expandedId, setExpandedId] = useState<string | undefined>(undefined)
  const [localExpanded, setLocalExpanded] = useState(false)
  const stopSeqRef = useRef(0)
  const [stopState, setStopState] = useState<StopControllerState>(() => ({ stopping: new Map() }))
  const [now, setNow] = useState(() => Date.now())

  const isExpanded = expanded ?? localExpanded
  const toggleFold = useCallback((): void => {
    const next = !isExpanded
    if (onExpandedChange !== undefined) onExpandedChange(activityId, next)
    else setLocalExpanded(next)
  }, [activityId, isExpanded, onExpandedChange])

  const { ongoing, settled } = useMemo(() => groupActivityItems(items), [items])
  const ordered = useMemo(() => [...ongoing, ...settled], [ongoing, settled])
  const defaultShown = Math.min(ongoing.length, FOLD_LIMIT)
  const hiddenCount = ordered.length - defaultShown
  const foldable = fold && hiddenCount >= MIN_FOLD_HIDDEN
  const shown = foldable && !isExpanded ? ordered.slice(0, defaultShown) : ordered

  const hasLiveTimer = shown.some(item => item.status === 'running' && typeof item.time === 'number')
  const hasRelativeTimer = !hasLiveTimer && shown.some(item => hasStoppedTime(item.status) && typeof item.time === 'number')
  let tickMs = 0
  if (hasLiveTimer) tickMs = 1_000
  else if (hasRelativeTimer) tickMs = RELATIVE_TICK_MS
  useEffect(() => {
    if (tickMs === 0) return
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()) }, tickMs)
    return () => { clearInterval(timer) }
  }, [tickMs])

  const stopPhase = stopState.phase
  useEffect(() => {
    if (stopPhase === undefined) return
    if (stopPhase.state === 'armed' && canHover) return
    const delay = stopPhase.state === 'armed' ? STOP_ARM_TOUCH_MS : STOP_FAILED_MS
    const timer = setTimeout(() => {
      setStopState(current => ({ ...current, phase: undefined }))
    }, delay)
    return () => { clearTimeout(timer) }
  }, [canHover, stopPhase])

  const hasStalePhase = stopPhase !== undefined
    && !items.some(item => item.id === stopPhase.id && isStoppable(item))
  let hasStaleStopping = false
  for (const id of stopState.stopping.keys()) {
    if (!items.some(item => item.id === id && isActiveStatus(item.status))) {
      hasStaleStopping = true
      break
    }
  }
  if (hasStalePhase || hasStaleStopping) {
    const nextStopping = hasStaleStopping
      ? new Map([...stopState.stopping].filter(([id]) => items.some(item => item.id === id && isActiveStatus(item.status))))
      : stopState.stopping
    setStopState({
      phase: hasStalePhase ? undefined : stopPhase,
      stopping: nextStopping,
    })
  }

  const disarmStop = useCallback((id: string): void => {
    setStopState(current => current.phase?.id === id && current.phase.state === 'armed'
      ? { ...current, phase: undefined }
      : current)
  }, [])

  const pressStop = (id: string, onStop: NonNullable<SessionPanelActivityItem['onStop']>): void => {
    if (stopPhase?.id !== id || stopPhase.state !== 'armed') {
      setStopState(current => ({ ...current, phase: { id, state: 'armed' } }))
      return
    }
    let outcome: ReturnType<NonNullable<SessionPanelActivityItem['onStop']>>
    try {
      outcome = onStop()
    } catch {
      setStopState(current => ({ ...current, phase: { id, state: 'failed' } }))
      return
    }
    if (typeof outcome === 'object') {
      const token = ++stopSeqRef.current
      setStopState((current) => {
        const nextStopping = new Map(current.stopping)
        nextStopping.set(id, token)
        return { phase: undefined, stopping: nextStopping }
      })
      const finish = (failed: boolean): void => {
        setStopState((current) => {
          if (current.stopping.get(id) !== token) return current
          const nextStopping = new Map(current.stopping)
          nextStopping.delete(id)
          return {
            phase: failed ? (current.phase ?? { id, state: 'failed' }) : current.phase,
            stopping: nextStopping,
          }
        })
      }
      void outcome.then(
        (result) => { finish(result === false) },
        () => { finish(true) },
      )
      return
    }
    setStopState(current => ({ ...current, phase: outcome === false ? { id, state: 'failed' } : undefined }))
  }

  const toggleExpand = useCallback((id: string): void => {
    setExpandedId(current => current === id ? undefined : id)
  }, [])

  const renderRow = (item: SessionPanelActivityItem): ReactNode => {
    const stopping = stopState.stopping.has(item.id)
    let stopProp: { readonly state: StopState; readonly onPress: () => void } | undefined
    if (!stopping && isStoppable(item)) {
      const onStop = item.onStop as NonNullable<SessionPanelActivityItem['onStop']>
      const state: StopState = stopPhase?.id === item.id ? stopPhase.state : 'idle'
      stopProp = { state, onPress: () => { pressStop(item.id, onStop) } }
    }
    return (
      <ActivityItemRow
        key={item.id}
        activityId={activityId}
        item={item}
        expanded={expandedId === item.id}
        stopping={stopping}
        now={now}
        canHover={canHover}
        dismissOverlay={dismissOverlay}
        onToggleExpand={toggleExpand}
        onDisarmStop={disarmStop}
        stop={stopProp}
        getTriggerProps={getTriggerProps}
        renderSlot={renderSlot}
        t={t}
      />
    )
  }

  const foldLabel = isExpanded ? t('activity.fold.less') : t('activity.fold.more')

  return (
    <div data-session-panel-activities={activityId}>
      <HoverCardGroup>
        {shown.length > 0 && (
          <ul className={css.list}>
            {shown.map(renderRow)}
          </ul>
        )}
      </HoverCardGroup>
      {foldable && (
        <div className={css.foldRow}>
          <button
            type="button"
            className={css.foldButton}
            data-activity-fold=""
            aria-expanded={isExpanded}
            aria-label={t('activity.fold.name', { label: foldLabel, section: sectionTitle })}
            onClick={toggleFold}
          >
            <span className={css.foldIcon} aria-hidden="true">
              {isExpanded ? <IconChevronUpOutlineRegular size={14} /> : <IconChevronDownOutlineRegular size={14} />}
            </span>
            <span>{foldLabel}</span>
          </button>
        </div>
      )}
    </div>
  )
}
