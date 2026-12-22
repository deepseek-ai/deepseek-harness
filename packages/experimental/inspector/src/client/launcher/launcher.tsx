/** Floating launcher at the window's right edge that lists retained Host CPU captures and counts the unviewed ones. */
import type { Context } from '@deepseek-ai/cordis'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties, MouseEvent, PointerEvent, ReactNode } from 'react'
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

/** The dragged launcher position survives reloads and is shared by the tabs of one browser profile. */
const POSITION_STORAGE_KEY = 'dsh.experimental-inspector.launcher-position.v0'
/** Vertical pointer travel, in CSS pixels, that turns a press into a drag. */
const DRAG_THRESHOLD = 4
/** The same travel for a finger, which moves during a tap; browsers still click after a touch that travelled this far. */
const TOUCH_DRAG_THRESHOLD = 10
/** A window resize counts as finished once no resize event arrives for this long. */
const RESIZE_SETTLE_MS = 150

/** One followed press on the launcher. */
interface Gesture {
  readonly pointerId: number
  /** Pointer y at the press, in viewport pixels. */
  readonly y: number
  /** Distance from the launcher's top edge down to the pointer at the press. */
  readonly grab: number
  /** Vertical travel that turns this press into a drag. */
  readonly threshold: number
  /** Set once the pointer travels `threshold`; the press stays a drag until its release. */
  dragging: boolean
}

/**
 * Parse one stored JSON entry.
 * @param storage - returns the storage area; the browser can refuse the access itself.
 * @param key - entry key.
 * @returns the parsed entry; undefined when storage is unavailable or the entry is absent or malformed.
 */
function readStored(storage: () => Storage, key: string): unknown {
  let raw: string | null
  try {
    raw = storage().getItem(key)
  } catch (error) {
    // Storage disabled by the browser keeps the state in memory only.
    void error
    return undefined
  }
  if (raw === null) return undefined
  try {
    return JSON.parse(raw)
  } catch (error) {
    // A malformed entry is replaced by the next write.
    void error
    return undefined
  }
}

/** Store one JSON entry; a failed write keeps the state in memory only. */
function writeStored(storage: () => Storage, key: string, value: unknown): void {
  try {
    storage().setItem(key, JSON.stringify(value))
  } catch (error) {
    // Storage disabled or full keeps the state in memory only.
    void error
  }
}

/** Read the viewed capture keys of this tab; unavailable or malformed storage reads as none viewed. */
function readViewed(): Set<string> {
  const value = readStored(() => sessionStorage, VIEWED_STORAGE_KEY)
  return new Set(Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string') : [])
}

/** Persist the viewed capture keys of this tab. */
function writeViewed(viewed: ReadonlySet<string>): void {
  writeStored(() => sessionStorage, VIEWED_STORAGE_KEY, [...viewed])
}

/**
 * Read the dragged launcher position: its distance from the top of the track as a proportion of the travel, from 0 at
 * the top to 1 at the bottom. Undefined, for unavailable or malformed storage, keeps the stylesheet's bottom position.
 */
function readPosition(): number | undefined {
  const value = readStored(() => localStorage, POSITION_STORAGE_KEY)
  return typeof value === 'number' && value >= 0 && value <= 1 ? value : undefined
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
  readonly hooks: {
    readonly unread: HostObservable<number>
    /** True from a window resize event until `RESIZE_SETTLE_MS` pass without another. */
    readonly resizing: HostObservable<boolean>
  }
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
 * Measure the track, which is the launcher's parent.
 * @param button - the launcher.
 * @returns `top`, the track's top edge in viewport pixels, and `travel`, how far below it the launcher's top edge can
 * move; `travel` is 0 or less for a track no taller than the launcher.
 */
function measureTrack(button: HTMLElement): { readonly top: number; readonly travel: number } {
  const track = button.parentElement
  /* v8 ignore next -- the launcher renders inside its track. */
  if (track === null) return { top: 0, travel: 0 }
  const bounds = track.getBoundingClientRect()
  return { top: bounds.top, travel: bounds.height - button.getBoundingClientRect().height }
}

/**
 * Drag behavior of the launcher button. A press that travels `DRAG_THRESHOLD` vertically, or `TOUCH_DRAG_THRESHOLD`
 * for a finger, moves the button along its track and its release stores the position; a cancelled drag returns the
 * button to where the press found it. The stylesheet owns the track, so the button keeps its proportion when the
 * window's height changes; during a drag it stays under the pointer instead.
 * @param onStart - called once when a press becomes a drag.
 * @returns `position`, undefined until a drag is stored; `dragging`; the button's pointer `handlers`; and
 * `endsDrag`, which reports for each click whether the release of a drag produced it.
 */
function useLauncherDrag(onStart: () => void) {
  const [position, setPosition] = useState(readPosition)
  /** Where an ongoing drag draws the launcher. */
  const [preview, setPreview] = useState<number>()
  const gesture = useRef<Gesture>(undefined)
  /** Set by the release of a drag for the click that the same release produces. */
  const dragged = useRef(false)
  const press = (event: PointerEvent<HTMLButtonElement>): void => {
    dragged.current = false
    if (event.button !== 0 || gesture.current !== undefined) return
    // A track no taller than the button leaves nowhere to drag to.
    if (measureTrack(event.currentTarget).travel <= 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    gesture.current = {
      pointerId: event.pointerId, y: event.clientY, grab: event.clientY - event.currentTarget.getBoundingClientRect().top,
      threshold: event.pointerType === 'touch' ? TOUCH_DRAG_THRESHOLD : DRAG_THRESHOLD, dragging: false,
    }
  }
  /** Where `event` drags the launcher; undefined for another pointer and for a press still short of its threshold. */
  const dragTo = (event: PointerEvent<HTMLButtonElement>): number | undefined => {
    const active = gesture.current
    if (active?.pointerId !== event.pointerId) return undefined
    if (!active.dragging) {
      if (Math.abs(event.clientY - active.y) < active.threshold) return undefined
      active.dragging = true
      onStart()
    }
    // The track is measured for each event, because the window's height can change while the press lasts. Dividing
    // by at least 1px keeps the position finite for a track that such a change left without travel.
    const { top, travel } = measureTrack(event.currentTarget)
    return Math.min(Math.max((event.clientY - active.grab - top) / Math.max(travel, 1), 0), 1)
  }
  const follow = (event: PointerEvent<HTMLButtonElement>): void => {
    const target = dragTo(event)
    if (target !== undefined) setPreview(target)
  }
  const cancel = (event: PointerEvent<HTMLButtonElement>): void => {
    if (gesture.current?.pointerId !== event.pointerId) return
    gesture.current = undefined
    setPreview(undefined)
  }
  const release = (event: PointerEvent<HTMLButtonElement>): void => {
    const target = dragTo(event)
    cancel(event)
    if (target === undefined) return
    dragged.current = true
    setPosition(target)
    writeStored(() => localStorage, POSITION_STORAGE_KEY, target)
  }
  const endsDrag = (event: MouseEvent): boolean => {
    // Keyboard activation reports no click count and never follows a drag.
    const ends = dragged.current && event.detail !== 0
    dragged.current = false
    return ends
  }
  return {
    position: preview ?? position,
    dragging: preview !== undefined,
    handlers: { onPointerDown: press, onPointerMove: follow, onPointerUp: release, onPointerCancel: cancel, onLostPointerCapture: cancel },
    endsDrag,
  }
}

/**
 * Load retained captures while the list is open and count them as viewed. A drag closes the list, and its release does
 * not toggle it.
 * @param props - overlay runtime seat, launcher copy, and the Inspector capture reader.
 * @returns the launcher button and its capture menu.
 */
function InspectorLauncher({ t, listCaptures, markViewed, openPanel, useUnread, useResizing }:
  PropsRuntime<'shell.overlay'> & PropsLocale<typeof NS> & InjectFace<InspectorLauncherInjected>): ReactNode {
  const unread = useUnread(value => value)
  const resizing = useResizing(value => value)
  const [open, setOpen] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<CaptureState>({ phase: 'loading' })
  const trigger = useRef<HTMLButtonElement>(null)
  const close = useCallback((): void => { setOpen(false) }, [])
  // The list picks its side of the button when it opens and would keep that side while the button moves.
  const drag = useLauncherDrag(close)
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
    anchor={<span className={css.track}>
      <Tooltip label={label} side="top" align="end" portal disabled={drag.dragging}>
        <button ref={trigger} type="button" className={css.launcher} aria-label={label}
          aria-haspopup="menu" aria-expanded={open} data-dragging={drag.dragging || undefined} data-resizing={resizing || undefined}
          style={drag.position === undefined ? undefined : { '--inspector-launcher-position': drag.position } as CSSProperties}
          {...drag.handlers}
          onClick={(event) => { if (!drag.endsDrag(event)) setOpen(value => !value) }}>
          <IconGaugeOutlineRegular size={16} />
          {unread > 0 && <span className={css.badge} aria-hidden="true">{unread > BADGE_CAP ? `${BADGE_CAP}+` : String(unread)}</span>}
        </button>
      </Tooltip>
    </span>}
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
    const resizing = createSnapshotStore(false)
    let settled: ReturnType<typeof setTimeout> | undefined
    const resized = (): void => {
      resizing.set(true)
      clearTimeout(settled)
      settled = setTimeout(() => { resizing.set(false) }, RESIZE_SETTLE_MS)
    }
    window.addEventListener('resize', resized)
    const unregister = ctx.slots.register({
      name: 'shell.overlay', id: ENTRY_ID, locale: NS,
      inject: (): InspectorLauncherInjected => ({
        listCaptures: () => ctx.inspector.stalls.list(),
        markViewed,
        openPanel,
        hooks: { unread, resizing },
      }),
    }, InspectorLauncher)
    return () => {
      unregister()
      stopStalls()
      window.removeEventListener('resize', resized)
      clearTimeout(settled)
    }
  })
}
