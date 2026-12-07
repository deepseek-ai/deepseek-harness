/** Floating launcher that lists retained Host CPU captures and counts the unviewed ones. */
import type { Context } from '@deepseek-ai/cordis'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { IconGaugeOutlineRegular, IconInspectOutlineRegular, IconRefreshOutlineRegular, Menu, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { StallProfileSummary } from '../../shared/stalls.ts'
import { zh, en, ja, es, fr, de, ru, pt } from './locales.ts'
import css from './launcher.module.css'

const NS = 'inspectorLauncher'
const ENTRY_ID = 'experimental-inspector.launcher'
// Footer row ids; capture ids are decimal numbers, so these cannot collide.
const REFRESH_ID = 'refresh-captures'
const OPEN_PANEL_ID = 'open-inspector'
/** Badge above this value reads as `99+`. */
const BADGE_CAP = 99
/** Viewed capture keys survive reloads of this tab; keys carry the capture time, so a Worker restart reusing ids starts unviewed. */
const VIEWED_STORAGE_KEY = 'dsh.experimental-inspector.viewed-captures.v0'

/** Read the viewed capture keys of this tab; unavailable or malformed storage reads as none viewed. */
function readViewed(): Set<string> {
  let raw: string | null
  try {
    raw = sessionStorage.getItem(VIEWED_STORAGE_KEY)
  } catch (error) {
    // Storage disabled by the browser keeps viewed state in memory only.
    void error
    return new Set()
  }
  if (raw === null) return new Set()
  try {
    const value: unknown = JSON.parse(raw)
    return new Set(Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string') : [])
  } catch (error) {
    // A malformed entry is replaced by the next write.
    void error
    return new Set()
  }
}

/** Persist the viewed capture keys of this tab; write failures keep the in-memory state. */
function writeViewed(viewed: ReadonlySet<string>): void {
  try {
    sessionStorage.setItem(VIEWED_STORAGE_KEY, JSON.stringify([...viewed]))
  } catch (error) {
    // Storage disabled or full keeps viewed state in memory only.
    void error
  }
}

/** Capture list load state; `ready` carries the newest-first profiles. */
type CaptureState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly profiles: readonly StallProfileSummary[] }
  | { readonly phase: 'failed' }

/** Retained capture reader, the viewed-capture writer, and the unviewed-count observable. */
interface InspectorLauncherInjected {
  /** @returns Retained captures, oldest first. */
  readonly listCaptures: () => Promise<readonly StallProfileSummary[]>
  /** @param profiles - captures the operator has now seen on this page. */
  readonly markViewed: (profiles: readonly StallProfileSummary[]) => void
  /** @param capture - retained capture to load into the bottom panel's Performance view; undefined shows the panel only. */
  readonly openPanel: (capture?: StallProfileSummary) => void
  readonly hooks: { readonly unread: HostObservable<number> }
}

/** Two-digit local calendar or clock field. */
function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * Local capture timestamp through dictionary templates; `toLocaleString` would follow the
 * browser language instead of the active application locale.
 * @param capturedAt - capture time in epoch milliseconds.
 * @param t - launcher translate function.
 * @param now - current time in epoch milliseconds; a capture from the same local day shows only its time.
 * @returns the localized time of day, preceded by the date for earlier days.
 */
function captureTime(capturedAt: number, t: PropsLocale<typeof NS>['t'], now = Date.now()): string {
  const at = new Date(capturedAt)
  const time = t('time', { hour: pad(at.getHours()), minute: pad(at.getMinutes()), second: pad(at.getSeconds()) })
  if (at.toDateString() === new Date(now).toDateString()) return time
  const date = t('date', { year: at.getFullYear(), month: pad(at.getMonth() + 1), day: pad(at.getDate()) })
  return t('capturedAt', { date, time })
}

/**
 * Load retained captures while the list is open and count them as viewed.
 * @param props - overlay runtime seat, launcher copy, and the Inspector capture reader.
 * @returns the launcher button and its capture menu.
 */
function InspectorLauncher({ t, listCaptures, markViewed, openPanel, useUnread }:
  PropsRuntime<'shell.overlay'> & PropsLocale<typeof NS> & InjectFace<InspectorLauncherInjected>): ReactNode {
  const unread = useUnread(value => value)
  const [open, setOpen] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<CaptureState>({ phase: 'loading' })
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    let current = true
    setState({ phase: 'loading' })
    void listCaptures().then((profiles) => {
      if (!current) return
      setState({ phase: 'ready', profiles: [...profiles].reverse() })
      markViewed(profiles)
    }, () => { if (current) setState({ phase: 'failed' }) })
    return () => { current = false }
  }, [open, attempt, listCaptures, markViewed])
  const profiles = state.phase === 'ready' ? state.profiles : []
  const items: MenuEntry[] = [{ type: 'label', id: 'heading', text: t('heading') }]
  if (state.phase === 'loading') items.push({ id: 'loading', label: t('loading'), disabled: true })
  else if (state.phase === 'failed') items.push({ id: 'failed', label: t('failed'), disabled: true })
  else if (profiles.length === 0) items.push({ id: 'empty', label: t('empty'), disabled: true })
  for (const profile of profiles) {
    items.push({
      id: profile.id,
      label: <span className={css.capture}>
        <time dateTime={new Date(profile.capturedAt).toISOString()}>{captureTime(profile.capturedAt, t)}</time>
        <span className={css.duration}>{`${Math.round(profile.durationMs)} ${t('milliseconds')}`}</span>
      </span>,
    })
  }
  const label = unread > 0 ? t('launcherUnread', { count: unread }) : t('launcher')
  const select = useCallback((id: string): void => {
    if (id === REFRESH_ID) {
      setState({ phase: 'loading' })
      setAttempt(value => value + 1)
      return
    }
    // The selected row unmounts with the menu; the panel restores focus to the launcher instead.
    trigger.current?.focus()
    openPanel(state.phase === 'ready' ? state.profiles.find(profile => profile.id === id) : undefined)
    setOpen(false)
  }, [openPanel, state])
  const close = useCallback((): void => { setOpen(false) }, [])
  return <Menu
    open={open} portal autoFocus side="top" align="end"
    listClassName={css.menu}
    anchorRef={trigger}
    items={items}
    footer={[
      { id: REFRESH_ID, label: t('refresh'), icon: <IconRefreshOutlineRegular size={14} /> },
      { id: OPEN_PANEL_ID, label: t('openPanel'), icon: <IconInspectOutlineRegular size={14} /> },
    ]}
    onSelect={select}
    onClose={close}
    anchor={<Tooltip label={label} side="top" align="end" portal>
      <button ref={trigger} type="button" className={css.launcher} aria-label={label}
        aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
        <IconGaugeOutlineRegular size={16} />
        {unread > 0 && <span className={css.badge} aria-hidden="true">{unread > BADGE_CAP ? `${BADGE_CAP}+` : String(unread)}</span>}
      </button>
    </Tooltip>}
  />
}

/**
 * Register the floating capture launcher in the frame overlay.
 * @param ctx - Client context whose overlay slot, locale, and Inspector service own the launcher.
 * @param openPanel - Entry-owned request that shows the bottom panel and, given a capture, loads it in Performance.
 */
export function registerInspectorLauncher(ctx: Context, openPanel: (capture?: StallProfileSummary) => void): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }))
  ctx.slots.inject('shell.overlay', () => {
    const unread = createSnapshotStore(0)
    let latest: readonly StallProfileSummary[] = []
    let viewed = readViewed()
    const keyOf = (profile: StallProfileSummary): string => `${profile.id}:${profile.capturedAt}`
    const publish = (): void => {
      unread.set(latest.filter(profile => !viewed.has(keyOf(profile))).length)
    }
    const retain = (profiles: readonly StallProfileSummary[]): void => {
      const retained = new Set(profiles.map(keyOf))
      viewed = new Set([...viewed].filter(key => retained.has(key)))
    }
    const markViewed = (profiles: readonly StallProfileSummary[]): void => {
      retain(latest)
      for (const profile of profiles) viewed.add(keyOf(profile))
      writeViewed(viewed)
      publish()
    }
    let received = false
    const stopStalls = ctx.inspector.stalls.subscribe((profiles) => {
      latest = profiles
      // The first snapshot is the cached empty one; pruning against it would forget every key read from storage.
      if (received || profiles.length > 0) {
        retain(profiles)
        writeViewed(viewed)
      }
      received = received || profiles.length > 0
      publish()
    })
    const unregister = ctx.slots.register({
      name: 'shell.overlay', id: ENTRY_ID, locale: NS,
      inject: (): InspectorLauncherInjected => ({
        listCaptures: () => ctx.inspector.stalls.list(),
        markViewed,
        openPanel,
        hooks: { unread },
      }),
    }, InspectorLauncher)
    return () => { unregister(); stopStalls() }
  })
}
