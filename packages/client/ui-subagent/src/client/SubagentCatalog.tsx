/** Subagent catalog tree for the breadcrumb switcher and flat activity projection for the Session panel. */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import type {
  SessionListState, SessionProjectionMap, SessionProjectionSnapshot, SessionSummary,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SubagentAddress } from '@deepseek-ai/dsh-subagent/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  IconCheckOutlineRegular, IconChevronRightOutlineRegular, IconRefreshOutlineRegular, StateDot, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionPanelActivityItem } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from './locales.ts'
import type {} from '@deepseek-ai/dsh-token-meter/client'
import css from './SubagentCatalog.module.css'

/** One Session's direct subagents with their live activity. */
export type SubagentCatalogSnapshot = Omit<SessionProjectionSnapshot, 'values' | 'state'> & {
  state: 'idle' | 'loading' | 'ready' | 'migration-required' | 'error'
  entries: (SessionProjectionMap['subagentCatalog'][number] & { activity: 'running' | 'inactive' })[]
}

/** Catalogs of every Session whose projections the Client holds. */
export type Catalogs = Readonly<Record<SessionId, SubagentCatalogSnapshot>>

/** Business actions supplied by the slot registrations. */
export type SubagentCatalogInjected = {
  openChild: (address: SubagentAddress) => void
  openChildAside: (address: SubagentAddress) => void
  refreshProjection: (parentSessionId: SessionId) => void
  /** Read this catalog and its direct children after explicit activation or retry. */
  prepareCatalog: (parentSessionId: SessionId) => Promise<void>
}

interface CatalogRowsProps {
  parentSessionId: SessionId
  currentSessionId: SessionId | undefined
  catalog: SubagentCatalogSnapshot
  catalogs: Catalogs
  summaries: Readonly<Record<SessionId, SessionSummary>>
  expanded: ReadonlySet<SessionId>
  level: number
  openChild: (address: SubagentAddress) => void
  openChildAside: (address: SubagentAddress) => void
  refreshProjection: (parentSessionId: SessionId) => void
  toggleBranch: (childSessionId: SessionId) => void
  closeCatalog: () => void
}

/**
 * List the focusable rows of a catalog tree in display order.
 * @param root - the tree or an element that contains it.
 * @returns the rows that accept focus.
 */
export function treeItems(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('[role="treeitem"]:not([aria-disabled="true"])'))
}

/** Compact token count shared in shape with the conversation stats strip. */
function formatTokens(value: number, t: TranslateNS<typeof NS>): string {
  const scaled = (next: number): string => next >= 100
    ? String(Math.round(next))
    : String(Math.round(next * 10) / 10)
  if (value < 1_000) return String(value)
  if (value < 1_000_000) return t('tokens.thousand', { value: scaled(value / 1_000) })
  return t('tokens.million', { value: scaled(value / 1_000_000) })
}

/** Sum the four disjoint durable provider-usage buckets. */
function tokenTotal(
  usage: SessionProjectionMap['tokenUsage'] | undefined,
): number | undefined {
  return usage === undefined
    ? undefined
    : usage.uncachedInputTokens + usage.outputTokens
      + usage.cacheReadTokens + usage.cacheWriteTokens
}

/** Exact whole-second active-turn duration for one catalog row. */
function activityDuration(
  summary: SessionSummary | undefined,
  activity: 'running' | 'inactive',
  now: number,
): number | undefined {
  if (summary === undefined) return undefined
  const timing: SessionProjectionMap['subagentTiming'] | undefined
    = summary.projectionValues?.subagentTiming
  if (timing === undefined) return undefined
  if (timing.active === undefined) return timing.settledMs
  const end = activity === 'running'
    ? now
    : timing.active.through
  return timing.settledMs + Math.max(0, end - timing.active.since)
}

interface DurationParts {
  seconds: number
  minutes: number
  hours: number
  days: number
  totalMinutes: number
  totalHours: number
}

function splitDuration(ms: number): DurationParts {
  const totalSeconds = Math.floor(Math.max(0, ms) / 1_000)
  const totalMinutes = Math.floor(totalSeconds / 60)
  const totalHours = Math.floor(totalMinutes / 60)
  return {
    seconds: totalSeconds % 60,
    minutes: totalMinutes % 60,
    hours: totalHours % 24,
    days: Math.floor(totalHours / 24),
    totalMinutes,
    totalHours,
  }
}

/** Format a duration with decreasing visual precision at larger scales. */
function formatDuration(ms: number, t: TranslateNS<typeof NS>): string {
  const { seconds, minutes, hours, days, totalMinutes, totalHours } = splitDuration(ms)
  if (days >= 365) {
    const years = Math.floor(days / 365)
    const months = Math.floor((days % 365) / 30)
    return months === 0
      ? t('duration.years', { years })
      : t('duration.yearsMonths', { years, months })
  }
  if (days >= 30) {
    const months = Math.floor(days / 30)
    const remainingDays = days % 30
    return remainingDays === 0
      ? t('duration.months', { months })
      : t('duration.monthsDays', { months, days: remainingDays })
  }
  if (days > 0) {
    return hours === 0
      ? t('duration.days', { days })
      : t('duration.daysHours', { days, hours })
  }
  if (totalHours > 0) {
    return t('duration.hours', {
      hours: totalHours,
      minutes: String(minutes).padStart(2, '0'),
      seconds: String(seconds).padStart(2, '0'),
    })
  }
  if (totalMinutes > 0) {
    return t('duration.minutes', {
      minutes: totalMinutes,
      seconds: String(seconds).padStart(2, '0'),
    })
  }
  return t('duration.seconds', { seconds })
}

/** Preserve exact whole seconds for hover and accessible naming. */
function formatExactDuration(ms: number, t: TranslateNS<typeof NS>): string {
  const { seconds, minutes, hours, days } = splitDuration(ms)
  return days === 0
    ? formatDuration(ms, t)
    : t('duration.exactDays', {
      days,
      hours: String(hours).padStart(2, '0'),
      minutes: String(minutes).padStart(2, '0'),
      seconds: String(seconds).padStart(2, '0'),
    })
}

/** Render catalog loading without inventing child membership. */
function CatalogLoadingRows({ t }: { t: TranslateNS<typeof NS> }) {
  return <div className={css.notice}>{t('loading.label')}</div>
}

/** Only confirmed child membership exposes a branch disclosure. */
function canExpandCatalog(entry: SubagentCatalogSnapshot['entries'][number], catalogs: Catalogs, summaries: CatalogRowsProps['summaries']): boolean {
  return entry.mode !== 'external' && (catalogs[entry.id]?.entries.length ?? 0) > 0
    && summaries[entry.id]?.formatStatus !== 'migration-required'
    && catalogs[entry.id]?.state !== 'migration-required'
}

/** The agent name unique among the row's siblings, or the Session ID for entries recorded without one. */
/**
 * Name a catalog entry when it has no description.
 * @param entry - catalog entry.
 * @returns the entry's display name.
 */
export function entryName(entry: SessionProjectionMap['subagentCatalog'][number]): string {
  return entry.mode === 'continuable' || entry.mode === 'external' ? entry.name ?? entry.id : entry.id
}

/** Whether the child Session's last turn closed and completed normally. */
function lastTurnCompleted(summary: SessionSummary | undefined): boolean {
  return summary?.projectionValues?.subagentTiming?.lastTurnCompleted === true
}

/** Only a local child's last closed, normally completed turn receives the completed marker. */
function completedEntry(entry: SubagentCatalogSnapshot['entries'][number], summary: SessionSummary | undefined): boolean {
  return entry.mode !== 'external' && entry.activity === 'inactive' && lastTurnCompleted(summary)
}

/**
 * Resolve the display labels and mode phrase shared by the tree rows, the flat activity rows, and their controls.
 * @param entry - catalog entry.
 * @param summary - the child's Session list row, when the Client has one.
 * @param t - subagent dictionary translator.
 * @returns the row's primary label, the agent name shown beside a description, and the mode phrase.
 */
export function describeCatalogEntry(
  entry: SessionProjectionMap['subagentCatalog'][number],
  summary: SessionSummary | undefined,
  t: TranslateNS<typeof NS>,
): {
  readonly primaryLabel: string
  readonly secondaryLabel: string | undefined
  readonly modeLabel: string
} {
  const description = entry.label || summary?.title
  const name = entryName(entry)
  let modeLabel: string
  if (entry.mode === 'external') modeLabel = t('mode.external')
  else if (entry.mode === 'unknown') modeLabel = t('mode.unknown')
  else if (entry.mode === 'one-shot') modeLabel = t('mode.oneShot')
  else modeLabel = t('mode.continuable')
  return {
    primaryLabel: description || name,
    secondaryLabel: description ? name : undefined,
    modeLabel,
  }
}

/** Resolve the localized activity label for a subagent row. */
function entryActivityLabel(
  external: boolean,
  running: boolean,
  completed: boolean,
  t: TranslateNS<typeof NS>,
): string | undefined {
  if (external) return undefined
  if (running) return t('activity.running')
  if (completed) return t('activity.completed')
  return t('activity.inactive')
}

/** Render one catalog level and recurse only through explicitly expanded rows. */
function CatalogRows({
  parentSessionId, currentSessionId, catalog, catalogs, summaries, expanded, level,
  openChild, openChildAside, refreshProjection, toggleBranch, closeCatalog, t,
}: CatalogRowsProps & { t: TranslateNS<typeof NS> }) {
  const [now, setNow] = useState(() => Date.now())
  const running = catalog.entries.some(entry => entry.activity === 'running')
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => { setNow(Date.now()) }, 1_000)
    return () => { clearInterval(timer) }
  }, [running])
  const emptyLoading = catalog.state === 'loading' && catalog.entries.length === 0
  const reserveDisclosure = catalog.entries.some(entry => canExpandCatalog(entry, catalogs, summaries))
  return (
    <>
      {catalog.state === 'idle' && catalog.entries.length === 0 && (
        <div className={css.notice}>{t('load.idle')}</div>
      )}
      {emptyLoading && (
        <CatalogLoadingRows t={t} />
      )}
      {catalog.state === 'error' && (
        <div className={css.error}>
          <span>{catalog.error?.message ?? t('load.error')}</span>
          <button
            type="button"
            className={css.refresh}
            onClick={() => { refreshProjection(parentSessionId) }}
          >
            <IconRefreshOutlineRegular size={14} />
            {t('retry')}
          </button>
        </div>
      )}
      {catalog.entries.map((entry) => {
        const external = entry.mode === 'external'
        const childCatalog = catalogs[entry.id]
        const isCurrent = entry.id === currentSessionId
        const requiresOpening = summaries[entry.id]?.formatStatus === 'migration-required'
          || childCatalog?.state === 'migration-required'
        const canExpand = canExpandCatalog(entry, catalogs, summaries)
        const isExpanded = canExpand && expanded.has(entry.id)
        const summary = summaries[entry.id]
        const { primaryLabel, secondaryLabel, modeLabel: mode } = describeCatalogEntry(entry, summary, t)
        const completed = completedEntry(entry, summary)
        const activity = entryActivityLabel(external, entry.activity === 'running', completed, t)
        const secondary = [secondaryLabel, mode, activity]
          .filter(value => value !== undefined)
          .join(' · ')
        const totalTokens = tokenTotal(summary?.projectionValues?.tokenUsage)
        const durationMs = activityDuration(
          summary,
          entry.activity,
          now,
        )
        const tokenMetric = totalTokens === undefined
          ? undefined
          : t('tokens.total', { value: formatTokens(totalTokens, t) })
        const durationMetric = durationMs === undefined
          ? undefined
          : {
            compact: formatDuration(durationMs, t),
            exact: formatExactDuration(durationMs, t),
          }
        const metrics = [tokenMetric, durationMetric?.exact]
          .filter(value => value !== undefined)
          .join(' · ')
        const dotState = entry.activity === 'running' ? 'ongoing' : completed ? 'done' : 'idle'

        const open = (): void => {
          if (external) return
          openChild({
            parentSessionId,
            childSessionId: entry.id,
            mode: entry.mode,
          })
          closeCatalog()
        }
        const handleKey = (event: KeyboardEvent<HTMLDivElement>): void => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            event.stopPropagation()
            open()
          } else if (
            (event.key === 'ArrowRight' && canExpand && !isExpanded)
            || (event.key === 'ArrowLeft' && isExpanded)
          ) {
            event.preventDefault()
            event.stopPropagation()
            toggleBranch(entry.id)
          }
        }
        const toggle = (event: MouseEvent<HTMLButtonElement>): void => {
          event.preventDefault()
          event.stopPropagation()
          toggleBranch(entry.id)
        }

        const row = (
          <div
            role="treeitem"
            tabIndex={external ? -1 : 0}
            aria-disabled={external || undefined}
            aria-level={level}
            aria-current={isCurrent || undefined}
            aria-label={[primaryLabel, secondary, metrics].filter(value => value !== '').join(' ')}
            {...canExpand ? { 'aria-expanded': isExpanded } : {}}
            className={css.row}
            onClick={open}
            onKeyDown={handleKey}
          >
            {!canExpand
              ? reserveDisclosure && <span className={css.disclosureSpace} />
              : (
                <button
                  type="button"
                  tabIndex={-1}
                  className={`${css.disclosure} ${isExpanded ? css.disclosureOpen : ''}`}
                  aria-label={t(isExpanded ? 'branch.collapse' : 'branch.expand', { label: primaryLabel })}
                  onClick={toggle}
                >
                  <IconChevronRightOutlineRegular />
                </button>
              )}
            <div className={css.clickarea}>
              <span className={css.rowActivitySlot}>
                <StateDot state={dotState} />
              </span>
              <span className={css.content}>
                <span className={`${css.label} ${isCurrent ? css.currentLabel : ''}`}>{primaryLabel}</span>
                {secondaryLabel !== undefined && (
                  <span className={css.secondaryLabel}>{secondaryLabel}</span>
                )}
              </span>
              {metrics !== '' && (
                <span className={css.metrics}>
                  {tokenMetric !== undefined && <span className={css.metricToken}>{tokenMetric}</span>}
                  {durationMetric !== undefined && (
                    <span className={css.metricDuration}>{durationMetric.compact}</span>
                  )}
                </span>
              )}
              {isCurrent
                ? (
                  <span className={`${css.sidebarSpace} ${css.currentCheck}`} aria-hidden data-subagent-current>
                    <IconCheckOutlineRegular size={16} />
                  </span>
                )
                : external ? <span className={css.sidebarSpace} /> : (
                  <Tooltip label={t('open.sidebar')} delayMs={500} side="bottom" align="end">
                    <button
                      type="button"
                      className={css.sidebarButton}
                      aria-label={t('open.sidebar.aria', { label: primaryLabel })}
                      onClick={(event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        openChildAside({ parentSessionId, childSessionId: entry.id, mode: entry.mode })
                        closeCatalog()
                      }}
                      onKeyDown={(event) => { event.stopPropagation() }}
                    >
                      <IconChevronRightOutlineRegular />
                    </button>
                  </Tooltip>
                )}
            </div>
          </div>
        )
        return (
          <div key={entry.id} className={css.node}>
            {row}
            {!isExpanded && !external && !requiresOpening && childCatalog?.state === 'error' && (
              <div className={css.error} role="alert">
                <span>{t('load.error')}</span>
                <button type="button" className={css.refresh} onClick={() => { refreshProjection(entry.id) }}>
                  <IconRefreshOutlineRegular size={14} />
                  {t('retry')}
                </button>
              </div>
            )}
            {childCatalog !== undefined && isExpanded && (
              <div role="group" className={css.children}>
                <CatalogRows
                  parentSessionId={entry.id}
                  currentSessionId={currentSessionId}
                  catalog={childCatalog}
                  catalogs={catalogs}
                  summaries={summaries}
                  expanded={expanded}
                  level={level + 1}
                  openChild={openChild}
                  openChildAside={openChildAside}
                  refreshProjection={refreshProjection}
                  toggleBranch={toggleBranch}
                  closeCatalog={closeCatalog}
                  t={t}
                />
              </div>
            )}
          </div>
        )
      })}
    </>
  )
}

/**
 * Whether one catalog entry's Session runs now, by its live status or, without
 * one, its Session-list row.
 * @param summaries - Session list rows by id.
 * @param statuses - live Session statuses.
 * @param id - Session the catalog entry names.
 * @returns whether that Session runs.
 */
function isRunning(summaries: SessionListState['byId'], statuses: SessionStatusSnapshot, id: SessionId): boolean {
  return (statuses.get(id)?.running ?? summaries[id]?.running) === true
}

/**
 * List every reachable subagent descendant of one Session as flat Session
 * activities, by the rules the catalog marks them with: one that runs is
 * `running`, one whose last turn completed is `done`, and any other is
 * `inactive`. Walks already-held descendant catalogs in pre-order (stopping at
 * `external` leaves, `migration-required` branches, and cycles), keeps each
 * descendant's immediate `parentSessionId` for navigation, and marks lineage
 * via `From:` in hover details.
 * @param projections - projection snapshots by Session.
 * @param summaries - Session list rows by id.
 * @param statuses - live Session statuses.
 * @param sessionId - Session whose subagent descendants are listed; external tasks are included as static `inactive` items.
 * @param options - click handler resolver and translator for hover details.
 * @returns one flat activity per reachable descendant subagent, in pre-order catalog traversal.
 */
export function subagentActivities(
  projections: SessionListState['projectionsBySession'],
  summaries: SessionListState['byId'],
  statuses: SessionStatusSnapshot,
  sessionId: SessionId,
  options: {
    readonly openHandler: (address: SubagentAddress) => () => void
    readonly t: TranslateNS<typeof NS>
  },
): SessionPanelActivityItem[] {
  const { openHandler, t } = options
  const items: SessionPanelActivityItem[] = []
  const visited = new Set<SessionId>([sessionId])

  const visit = (parentSessionId: SessionId, ancestors: readonly string[]): void => {
    const entries = projections[parentSessionId]?.values.subagentCatalog ?? []
    for (const entry of entries) {
      if (visited.has(entry.id)) continue
      visited.add(entry.id)
      const external = entry.mode === 'external'
      const summary = summaries[entry.id]
      const running = !external && isRunning(summaries, statuses, entry.id)
      const timing = external ? undefined : summary?.projectionValues?.subagentTiming
      let status: SessionPanelActivityItem['status'] = 'inactive'
      let time: number
      if (running) {
        status = 'running'
        time = timing?.active?.since ?? entry.createdAt
      } else if (!external && summary !== undefined && lastTurnCompleted(summary)) {
        status = 'done'
        time = timing?.lastTurnEndedAt ?? summary.updatedAt
      } else {
        time = timing?.lastTurnEndedAt ?? Math.max(summary?.updatedAt ?? 0, entry.createdAt)
      }
      const { primaryLabel, secondaryLabel, modeLabel } = describeCatalogEntry(entry, summary, t)
      const activityLabel = entryActivityLabel(external, running, status === 'done', t)
      let stoppedDurationMs: number | undefined
      if (!running && timing !== undefined) {
        stoppedDurationMs = timing.active === undefined
          ? timing.settledMs
          : timing.settledMs + Math.max(0, timing.active.through - timing.active.since)
      }
      const totalTokens = external ? undefined : tokenTotal(summary?.projectionValues?.tokenUsage)
      const hasUsage = totalTokens !== undefined || stoppedDurationMs !== undefined
      const description: string[] = []
      if (secondaryLabel !== undefined) description.push(t('hover.name', { name: secondaryLabel }))
      if (ancestors.length > 0) description.push(t('hover.from', { path: ancestors.join(' / ') }))
      items.push({
        id: entry.id,
        status,
        text: primaryLabel,
        time,
        action: external
          ? undefined
          : { kind: 'goto', onClick: openHandler({ parentSessionId, childSessionId: entry.id, mode: entry.mode }) },
        details: {
          title: primaryLabel,
          statusText: [activityLabel, modeLabel].filter(value => value !== undefined).join(' · '),
          description: description.length > 0 ? description : undefined,
          usage: hasUsage ? { tokens: totalTokens, durationMs: stoppedDurationMs } : undefined,
        },
      })
      const requiresMigration = summary?.formatStatus === 'migration-required'
        || projections[entry.id]?.state === 'migration-required'
      if (!external && !requiresMigration) {
        const ancestorLabel = entry.mode === 'continuable' && entry.name !== undefined ? entry.name : primaryLabel
        visit(entry.id, [...ancestors, ancestorLabel])
      }
    }
  }

  visit(sessionId, [])
  return items
}

/**
 * Build every held Session's catalog from its projection and live status.
 * @param projections - projection snapshots by Session.
 * @param summaries - Session list rows by id.
 * @param statuses - live Session statuses.
 * @returns catalogs keyed by parent Session.
 */
export function deriveCatalogs(
  projections: SessionListState['projectionsBySession'],
  summaries: SessionListState['byId'],
  statuses: SessionStatusSnapshot,
): Catalogs {
  return Object.fromEntries(Object.entries(projections).map(([id, snapshot]) => {
    const projected = snapshot.values.subagentCatalog
    const state = snapshot.state === 'idle'
      ? projected === undefined ? 'idle' : 'ready'
      : snapshot.state === 'migration-required' && projected !== undefined ? 'ready' : snapshot.state
    return [id, {
      state,
      error: snapshot.error,
      entries: (projected ?? []).map(entry => ({
        ...entry,
        activity: isRunning(summaries, statuses, entry.id) ? 'running' as const : 'inactive' as const,
      })),
    } satisfies SubagentCatalogSnapshot]
  }))
}

/**
 * Bind catalog preparation as a fire-and-forget level read; a rejection is
 * logged, and the next activation or retry prepares the level again.
 * @param prepareCatalog - the injected catalog action.
 * @returns a callback that prepares one level.
 */
export function levelPreparer(prepareCatalog: SubagentCatalogInjected['prepareCatalog']): (sessionId: SessionId) => void {
  return (sessionId) => {
    void prepareCatalog(sessionId).catch((error: unknown) => {
      console.error('[ui-subagent] catalog discovery failed:', error)
    })
  }
}

/** Props of one subagent tree. */
export interface CatalogTreeProps {
  /** Session whose direct catalog roots the tree. */
  rootSessionId: SessionId
  /** Selected descendant highlighted in the tree. */
  currentSessionId?: SessionId | undefined
  catalog: SubagentCatalogSnapshot
  catalogs: Catalogs
  summaries: CatalogRowsProps['summaries']
  openChild: (address: SubagentAddress) => void
  openChildAside: (address: SubagentAddress) => void
  /** Read a level's catalog and its direct children; the tree calls it on branch expansion and retry. */
  prepareLevel: (parentSessionId: SessionId) => void
  /** Called after a row opened a Session, so a surrounding popover or overlay can close. */
  onOpened: () => void
  /** Focus the first row on mount, as a keyboard-opened popover does. */
  focusFirst?: boolean
  t: TranslateNS<typeof NS>
}

/**
 * Render a subagent tree with expandable branches and roving arrow-key focus.
 * A row offers expansion only after its own catalog has entries; expanding it
 * prepares that level, and collapsing a branch also collapses its descendants.
 * @param props - catalog data, actions, and copy.
 * @returns the tree.
 */
export function CatalogTree({
  rootSessionId, currentSessionId, catalog, catalogs, summaries,
  openChild, openChildAside, prepareLevel, onOpened, focusFirst = false, t,
}: CatalogTreeProps) {
  const [expanded, setExpanded] = useState<ReadonlySet<SessionId>>(() => new Set())
  const treeRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // Effects run after commit, when the tree element is attached.
    if (focusFirst) treeItems(treeRef.current as HTMLDivElement)[0]?.focus()
  }, [focusFirst])

  const closeBranch = useCallback((root: SessionId): void => {
    const closing = new Set<SessionId>()
    const visit = (parentSessionId: SessionId): void => {
      if (closing.has(parentSessionId) || !expanded.has(parentSessionId)) return
      closing.add(parentSessionId)
      for (const entry of catalogs[parentSessionId]?.entries ?? []) visit(entry.id)
    }
    visit(root)
    setExpanded(current => new Set([...current].filter(id => !closing.has(id))))
  }, [catalogs, expanded])

  const toggleBranch = useCallback((childSessionId: SessionId): void => {
    if (expanded.has(childSessionId)) {
      closeBranch(childSessionId)
      return
    }
    setExpanded(current => new Set(current).add(childSessionId))
    prepareLevel(childSessionId)
  }, [closeBranch, expanded, prepareLevel])

  const navigate = (event: KeyboardEvent<HTMLDivElement>): void => {
    const items = treeItems(event.currentTarget)
    const index = items.indexOf(document.activeElement as HTMLElement)
    const focusAt = (next: number): void => { items[(next + items.length) % items.length]?.focus() }
    if (items.length === 0) return
    if (event.key === 'Home') focusAt(0)
    else if (event.key === 'End') focusAt(items.length - 1)
    else if (event.key === 'ArrowDown') focusAt(index + 1)
    else if (event.key === 'ArrowUp') focusAt(index < 0 ? items.length - 1 : index - 1)
    else return
    event.preventDefault()
  }

  return (
    <div ref={treeRef} role="tree" aria-label={t('tree.aria')} onKeyDown={navigate}>
      <CatalogRows
        parentSessionId={rootSessionId}
        currentSessionId={currentSessionId}
        catalog={catalog}
        catalogs={catalogs}
        summaries={summaries}
        expanded={expanded}
        level={1}
        openChild={openChild}
        openChildAside={openChildAside}
        refreshProjection={prepareLevel}
        toggleBranch={toggleBranch}
        closeCatalog={onOpened}
        t={t}
      />
    </div>
  )
}
