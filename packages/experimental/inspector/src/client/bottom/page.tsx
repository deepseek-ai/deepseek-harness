/** Window-local Inspector frontend in the layout's bottom slot. */
import type { Context } from '@deepseek-ai/cordis'
import { Component, useCallback, useId, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { Button, IconCloseOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime, StoredEntry,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { InspectorSourceId } from '../../shared/bridge/ids.ts'
import type { StallProfileSummary } from '../../shared/stalls.ts'
import type { DevtoolsTabSlot } from '../contract.ts'
import { bindInspectorKeyboard } from './keyboard.ts'
import { InspectorResizeHandle } from './resize.tsx'
import { zh, en, ja, es, fr, de, ru, pt } from './locales.ts'
import css from './page.module.css'

const ID = 'inspector.toggle' as ShortcutCommandId
const TAB_SLOT: DevtoolsTabSlot = 'devtools.bottom.tab'
type PanelState = 'unopened' | 'visible' | 'hidden'

/** One contributed tab as the host presents it. */
interface InspectorTab {
  readonly id: string
  readonly label: string
  readonly failed: boolean
}

interface TabItem {
  readonly key: string | undefined
  readonly label: string
}

interface InspectorPanelInjected {
  readonly frontendUrl: string
  readonly close: () => void
  readonly resetPanel: () => void
  readonly selectTab: (id: string | undefined) => void
  readonly bindFrame: (frame: HTMLIFrameElement, isActive: () => boolean) => () => void
  readonly hooks: {
    readonly panel: HostObservable<PanelState>
    readonly tabs: HostObservable<readonly InspectorTab[]>
    readonly activeTab: HostObservable<string | undefined>
  }
}

type InspectorPageProps = PropsRuntime<'shell.bottom'>
  & PropsLocale<'inspectorPanel'>
  & PropsRenderSlots<DevtoolsTabSlot>
  & InjectFace<InspectorPanelInjected>

/**
 * Observe tab registrations, their locale-resolved labels, and entries whose render the slot renderer retired.
 * @param ctx - Inspector context owning the slots and locale services.
 * @param failed - Entries that reported a render crash to the slot supervision channel.
 * @returns A stable snapshot source for the tab strip and body selection.
 */
function createTabsSource(ctx: Context, failed: WeakSet<StoredEntry>): HostObservable<readonly InspectorTab[]> {
  let cached: readonly InspectorTab[] = []
  let cachedVersion = -1
  let cachedRevision = -1
  const read = (): readonly InspectorTab[] => {
    const version = ctx.slots.getVersion(TAB_SLOT)
    const revision = ctx.locale.getSnapshot().revision
    if (version === cachedVersion && revision === cachedRevision) return cached
    const winners = new Map<string, StoredEntry>()
    for (const entry of ctx.slots.entriesOfSlot(TAB_SLOT)) {
      const id = entry.options.id
      if (id !== undefined) winners.set(id, entry)
    }
    const tabs: InspectorTab[] = []
    const seen = new Set<string>()
    for (const entry of ctx.slots.entries(TAB_SLOT)) {
      const id = entry.options.id
      if (id === undefined || seen.has(id)) continue
      const winner = winners.get(id)
      if (winner === undefined && !failed.has(entry)) continue
      if (winner !== undefined && winner !== entry) continue
      seen.add(id)
      tabs.push({
        id,
        label: resolveSlotLabel(entry.options.label) ?? id,
        failed: winner === undefined,
      })
    }
    cached = tabs
    cachedVersion = version
    cachedRevision = revision
    return cached
  }
  return {
    getSnapshot: read,
    subscribe(listener) {
      const offSlot = ctx.slots.subscribe(TAB_SLOT, listener)
      const offLocale = ctx.locale.subscribe(listener)
      return () => { offSlot(); offLocale() }
    },
  }
}

/** Visible render-failure report with the localized retry action. */
function RenderFailure({ message, retryLabel, onRetry }: {
  message: string
  retryLabel: string
  onRetry: () => void
}) {
  return <div className={css.failure}>
    <p className={css.failureMessage} role="alert">{message}</p>
    <Button variant="outline" size="sm" onClick={onRetry}>{retryLabel}</Button>
  </div>
}

/** Whole-panel containment; removes the crashed subtree and offers a fresh panel registration. */
class PanelErrorBoundary extends Component<{
  message: string
  retryLabel: string
  onRetry: () => void
  children: ReactNode
}, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }
  override componentDidCatch(error: unknown): void {
    console.error('experimental-inspector: panel render failed', error)
  }
  override render(): ReactNode {
    return this.state.failed
      ? <RenderFailure message={this.props.message} retryLabel={this.props.retryLabel} onRetry={this.props.onRetry} />
      : this.props.children
  }
}

function InspectorPage(props: InspectorPageProps): ReactNode {
  const state = props.usePanel(value => value)
  const [height, setHeight] = useState(45)
  const panelId = useId()
  return <section id={panelId} className={css.panel} style={{ '--inspector-height': `${height}dvh` } as CSSProperties}
    hidden={state !== 'visible'} aria-label={props.t('title')} data-inspector-panel>
    {state === 'visible' && <InspectorResizeHandle height={height} onResize={setHeight} label={props.t('resize')} panelId={panelId} />}
    <PanelErrorBoundary message={props.t('panelError')} retryLabel={props.t('retry')} onRetry={props.resetPanel}>
      <InspectorPanelBody {...props} state={state} panelId={panelId} />
    </PanelErrorBoundary>
  </section>
}

function InspectorPanelBody(props: InspectorPageProps & { state: PanelState; panelId: string }): ReactNode {
  const { t, state, panelId, frontendUrl, close, bindFrame, resetPanel, selectTab, renderSlot } = props
  const tabs = props.useTabs(value => value)
  const selected = props.useActiveTab(value => value)
  const active = selected === undefined ? undefined : tabs.find(tab => tab.id === selected)
  const activeIndex = active === undefined ? 0 : tabs.indexOf(active) + 1
  const nodeActive = active === undefined
  const frameActive = useRef(false)
  frameActive.current = state === 'visible' && nodeActive
  const release = useRef<() => void>(undefined)
  const frameRef = useCallback((frame: HTMLIFrameElement | null) => {
    release.current?.()
    release.current = frame === null ? undefined : bindFrame(frame, () => frameActive.current)
  }, [bindFrame])
  const items: TabItem[] = [
    { key: undefined, label: t('title') },
    ...tabs.map(tab => ({ key: tab.id, label: tab.label })),
  ]
  const tabDomId = (index: number): string => `${panelId}-tab-${index}`
  const panelDomId = (index: number): string => `${panelId}-panel-${index}`
  const activate = (key: string | undefined): void => { selectTab(key) }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return
    const target = event.target
    if (!(target instanceof HTMLButtonElement)) return
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    const current = buttons.indexOf(target)
    if (current < 0) return
    let next: number
    switch (event.key) {
      case 'ArrowLeft': next = (current + buttons.length - 1) % buttons.length; break
      case 'ArrowRight': next = (current + 1) % buttons.length; break
      case 'Home': next = 0; break
      case 'End': next = buttons.length - 1; break
      default: return
    }
    event.preventDefault()
    const item = items[next]
    /* v8 ignore next -- items and buttons always have equal length. */
    if (item === undefined) return
    activate(item.key)
    buttons.at(next)?.focus()
  }
  return <>
    <header className={css.header}>
      <div className={css.tabs} role="tablist" aria-label={t('tabsLabel')} onKeyDown={onKeyDown}>
        {items.map((item, index) => <button
          key={item.key === undefined ? 'nodejs-inspector' : `tab:${item.key}`}
          type="button"
          role="tab"
          id={tabDomId(index)}
          className={css.tab}
          aria-selected={index === activeIndex}
          aria-controls={panelDomId(index)}
          tabIndex={index === activeIndex ? 0 : -1}
          data-inspector-tab={item.key ?? 'nodejs'}
          onClick={() => { activate(item.key) }}
        >{item.label}</button>)}
      </div>
      <Tooltip label={t('close')} side="top" portal>
        <Button variant="ghost" size="sm" className={css.close} aria-label={t('close')} onClick={close}
          icon={<IconCloseOutlineRegular size={14} />} />
      </Tooltip>
    </header>
    <div className={css.body}>
      <div className={css.tabPanel} role="tabpanel" id={panelDomId(0)} aria-labelledby={tabDomId(0)} hidden={!nodeActive}>
        {state !== 'unopened' && <iframe ref={frameRef} className={css.page} src={frontendUrl} title={t('frameTitle')}
          name="dsh-nodejs-inspector" referrerPolicy="no-referrer" data-inspector-devtools />}
      </div>
      {active !== undefined && <div key={active.id} className={css.tabPanel} role="tabpanel"
        id={panelDomId(activeIndex)} aria-labelledby={tabDomId(activeIndex)}>
        {active.failed
          ? <RenderFailure message={t('tabError')} retryLabel={t('retry')} onRetry={resetPanel} />
          : renderSlot(TAB_SLOT, {}, { only: active.id })}
      </div>}
    </div>
  </>
}

/** Capture requests the launcher sends to the panel; a request made before the panel subscribes is kept. */
export interface InspectorCaptureRequests {
  /**
   * Observe requests to show the panel, optionally loading one retained capture in it.
   * @param listener - Receives the capture, or undefined to show the panel only.
   * @returns A disposer removing the listener.
   */
  subscribe(listener: (capture: StallProfileSummary | undefined) => void): () => void
}

/** Entry-owned values the panel needs without importing the shared route module into its own chunk. */
export interface InspectorPageOptions {
  /** Document-relative DevTools entry served by the Host. */
  readonly frontendPath: string
  /** Message type the frame's capture loader accepts. */
  readonly openCaptureMessage: string
  readonly captures: InspectorCaptureRequests
}

/**
 * Register the single bottom-panel tab host and its window-local toggle command for one Client source.
 * The host owns the tab strip, close button, height resize, NodeJS iframe, capture delivery, and keyboard
 * forwarding. It declares the public root-scoped list slot `devtools.bottom.tab`; contributed crashes are
 * reported by the slot entry boundary and replaced by a localized Retry fallback whose reset re-registers
 * the panel entry. The whole-panel boundary offers the same recovery for host rendering failures.
 * @param ctx - Inspector context owning the registrations.
 * @param sourceId - Claimed identity of the embedding page's Client source.
 * @param options - DevTools entry, capture message type, and launcher requests.
 */
export function registerInspectorPage(ctx: Context, sourceId: InspectorSourceId, options: InspectorPageOptions): void {
  const query = new URLSearchParams({ disableLocaleInfoBar: 'true', clientSourceId: sourceId })
  const frontendUrl = `${options.frontendPath}?${query}`
  ctx.effect(() => ctx.locale.register('inspectorPanel', { zh, en, ja, es, fr, de, ru, pt }))
  const t = ctx.locale.bind('inspectorPanel')
  ctx.slots.inject('shell.bottom', function* () {
    const panel = createSnapshotStore<PanelState>('unopened')
    const activeTab = createSnapshotStore<string | undefined>(undefined)
    const failed = new WeakSet<StoredEntry>()
    const tabs = createTabsSource(ctx, failed)
    let opener: HTMLElement | undefined
    let frame: HTMLIFrameElement | undefined
    let loaded = false
    let queued: StallProfileSummary | undefined
    const deliver = (): void => {
      if (queued === undefined || frame === undefined || !loaded) return
      frame.contentWindow?.postMessage(
        { type: options.openCaptureMessage, captureId: queued.id, capturedAt: queued.capturedAt }, window.location.origin)
      queued = undefined
    }
    const close = (): void => {
      if (panel.getSnapshot() !== 'visible') return
      panel.set('hidden')
      if (opener?.isConnected) opener.focus()
      if (document.activeElement === frame) frame.blur()
    }
    const selectTab = (id: string | undefined): void => {
      if (activeTab.getSnapshot() !== id) activeTab.set(id)
    }
    const bindFrame = (element: HTMLIFrameElement, isActive: () => boolean): () => void => {
      frame = element
      loaded = false
      const onLoad = (): void => {
        loaded = true
        deliver()
      }
      element.addEventListener('load', onLoad)
      const releaseKeys = bindInspectorKeyboard(
        element, () => ctx.shortcuts.catalog.getSnapshot().find(row => row.id === ID)?.binding, isActive)
      return () => {
        element.removeEventListener('load', onLoad)
        releaseKeys()
        if (frame === element) {
          frame = undefined
          loaded = false
        }
      }
    }
    let disposePanel: (() => void) | undefined
    const unmountPanel = (): void => {
      disposePanel?.()
      disposePanel = undefined
    }
    const mountPanel = (): void => {
      unmountPanel()
      disposePanel = ctx.slots.register({
        name: 'shell.bottom', locale: 'inspectorPanel',
        children: { 'devtools.bottom.tab': { kind: 'list', scope: 'root' } },
        inject: (): InspectorPanelInjected => ({
          frontendUrl, close, bindFrame, selectTab, resetPanel: mountPanel,
          hooks: { panel, tabs, activeTab },
        }),
      }, InspectorPage)
    }
    yield unmountPanel
    mountPanel()
    yield options.captures.subscribe((capture) => {
      if (capture !== undefined) queued = capture
      selectTab(undefined)
      if (panel.getSnapshot() !== 'visible') {
        opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
        panel.set('visible')
      }
      deliver()
    })
    yield ctx.shortcuts.register({
      id: ID, label: () => t('toggle'), aliases: ['inspector', 'nodejs', 'devtools'],
      defaults: {
        'desktop:macos': { code: 'Period', modifiers: ['primary', 'shift'] },
        'desktop:windows': { code: 'Period', modifiers: ['primary', 'shift'] },
        'desktop:linux': { code: 'Period', modifiers: ['primary', 'shift'] },
        'web:macos': { code: 'Period', modifiers: ['primary', 'shift'] },
        'web:windows': { code: 'Period', modifiers: ['primary', 'shift'] },
        'web:linux': { code: 'Period', modifiers: ['primary', 'shift'] },
      },
      regions: ['page', 'editable', 'terminal'], modals: [],
      resolve: ({ target }) => ({ status: 'handled', run: () => {
        if (panel.getSnapshot() === 'visible') close()
        else {
          opener = target instanceof HTMLElement ? target : undefined
          panel.set('visible')
        }
      } }),
    })
    yield ctx.slots.onEntryError((key, registration) => {
      if (key !== TAB_SLOT || !('options' in registration)) return
      failed.add(registration)
    })
  })
}
