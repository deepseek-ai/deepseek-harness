/** Window-local Inspector frontend in the layout's bottom slot. */
import type { Context } from '@deepseek-ai/cordis'
import { useCallback, useId, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { Button, IconCloseOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { InspectorSourceId } from '../../shared/bridge/ids.ts'
import type { StallProfileSummary } from '../../shared/stalls.ts'
import { bindInspectorKeyboard } from './keyboard.ts'
import { InspectorResizeHandle } from './resize.tsx'
import { zh, en, ja, es, fr, de, ru, pt } from './locales.ts'
import css from './page.module.css'

const ID = 'inspector.toggle' as ShortcutCommandId
type PanelState = 'unopened' | 'visible' | 'hidden'

interface InspectorPanelInjected {
  readonly frontendUrl: string
  readonly close: () => void
  readonly bindFrame: (frame: HTMLIFrameElement) => () => void
  readonly hooks: { readonly panel: HostObservable<PanelState> }
}

function InspectorPage({ t, frontendUrl, close, bindFrame, usePanel }:
  PropsRuntime<'shell.bottom'> & PropsLocale<'inspectorPanel'> & InjectFace<InspectorPanelInjected>) {
  const state = usePanel(value => value)
  const [height, setHeight] = useState(45)
  const panelId = useId()
  const release = useRef<() => void>(undefined)
  const frameRef = useCallback((frame: HTMLIFrameElement | null) => {
    release.current?.()
    release.current = frame === null ? undefined : bindFrame(frame)
  }, [bindFrame])
  return <section id={panelId} className={css.panel} style={{ '--inspector-height': `${height}dvh` } as CSSProperties}
    hidden={state !== 'visible'} aria-label={t('title')} data-inspector-panel>
    {state === 'visible' && <InspectorResizeHandle height={height} onResize={setHeight} label={t('resize')} panelId={panelId} />}
    <header className={css.header}>
      <span>{t('title')}</span>
      <Tooltip label={t('close')} side="top" portal>
        <Button variant="ghost" size="sm" className={css.close} aria-label={t('close')} onClick={close}
          icon={<IconCloseOutlineRegular size={14} />} />
      </Tooltip>
    </header>
    {state !== 'unopened' && <iframe ref={frameRef} className={css.page} src={frontendUrl} title={t('frameTitle')}
      name="dsh-nodejs-inspector" referrerPolicy="no-referrer" data-inspector-devtools />}
  </section>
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
 * Register bottom content and its window-local toggle command for one Client source.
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
    }
    yield options.captures.subscribe((capture) => {
      if (capture !== undefined) queued = capture
      if (panel.getSnapshot() !== 'visible') {
        opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
        panel.set('visible')
      }
      deliver()
    })
    const bindFrame = (element: HTMLIFrameElement): () => void => {
      frame = element
      loaded = false
      const onLoad = (): void => {
        loaded = true
        deliver()
      }
      element.addEventListener('load', onLoad)
      const releaseKeys = bindInspectorKeyboard(element, () => ctx.shortcuts.catalog.getSnapshot().find(row => row.id === ID)?.binding)
      return () => {
        element.removeEventListener('load', onLoad)
        releaseKeys()
        if (frame === element) {
          frame = undefined
          loaded = false
        }
      }
    }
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
    yield ctx.slots.register({
      name: 'shell.bottom', locale: 'inspectorPanel',
      inject: (): InspectorPanelInjected => ({ frontendUrl, close, hooks: { panel }, bindFrame }),
    }, InspectorPage)
  })
}
