/** Automatically show live previews of the on-screen Session's CUA windows in floating panels above the application. */
import type { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-frame-forwarding/client'
import type { AppCastId, AppCastState } from '../types.ts'
import { frameAttacher, type AttachDisplay } from './display.ts'
import { FloatLayer } from './FloatLayer.tsx'
import { CastFloats, type CastFloatsState } from './floats.ts'
import type { FloatBounds, FloatRect } from './float-geometry.ts'
import { AppCastClient } from './runtime.ts'
import { SettingsRow } from './SettingsRow.tsx'
import { zh, en, ja, es, fr, de, ru, pt } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { appCast: import('./locales.ts').AppCastKey }
}

/** Required client services. */
export const inject = ['remote', 'connection', 'slots', 'locale', 'sidebarRight']

/** Captures, panel records and the operations of the preview layer. */
export interface CastLayerInjected {
  hooks: {
    /** Captures displayed for the Session on screen. */
    windows: ObservableSnapshot<readonly AppCastState[]>
    /** Their panels and the viewport the panels draw in. */
    floats: ObservableSnapshot<CastFloatsState>
  }
  /** Draw a panel above the others. */
  raise(id: AppCastId): void
  /** Record the top-left corner a move leaves a panel at. */
  move(id: AppCastId, x: number, y: number): void
  /** Record the rectangle a resize leaves a panel at. */
  resize(id: AppCastId, rect: FloatRect): void
  /** Close the displayed access; a later access to the window opens a panel again. */
  dismiss(state: AppCastState): void
  /** Mount a capture's frames in an element. */
  attach: AttachDisplay
  /** Whether the platform asks for reduced motion at the time of the call. */
  reducedMotion(): boolean
}
/** Device preference for automatically showing CUA windows. */
export interface PreferenceInjected {
  hooks: { enabled: ObservableSnapshot<boolean> }
  setEnabled(value: boolean): void
}

/** Space between the Windows caption and the panels, the same as above the right Sidebar's floating panels. */
const CAPTION_CLEARANCE = 20

/** The viewport region panels stay inside: the window, below the caption Desktop draws on Windows outside fullscreen. */
function viewportBounds(): FloatBounds {
  const root = document.documentElement
  let top = 0
  if (root.hasAttribute('data-windows-titlebar')) {
    // Desktop publishes the caption height in pixels on the root's inline style.
    const caption = root.hasAttribute('data-fullscreen')
      ? 0 : Number.parseFloat(root.style.getPropertyValue('--dsh-windows-titlebar-height'))
    top = (Number.isNaN(caption) ? 0 : caption) + CAPTION_CLEARANCE
  }
  return { top, width: window.innerWidth, height: window.innerHeight }
}

function register(ctx: Context): void {
  const sidebar = ctx.sidebarRight
  const enabled = createSnapshotStore(true, { persist: { name: 'dsh.app-cast.enabled' } })
  const report = (error: unknown): void => { ctx.logger.warn(error) }
  const runtime = new AppCastClient(ctx.remote.appCast, report)
  const floats = new CastFloats(viewportBounds)
  ctx.effect(() => () => runtime.dispose())
  ctx.effect(() => runtime.windows.subscribe(() => { floats.sync(runtime.windows.getSnapshot()) }))
  ctx.effect(() => {
    const resized = (): void => { floats.refresh() }
    window.addEventListener('resize', resized)
    return () => { window.removeEventListener('resize', resized) }
  })
  ctx.effect(() => ctx.locale.register('appCast', { zh, en, ja, es, fr, de, ru, pt }))
  ctx.slots.inject('settings.general.group.display.item', () => ctx.slots.register({
    name: 'settings.general.group.display.item', id: 'app-cast', order: 14, locale: 'appCast',
    inject: (): PreferenceInjected => ({ hooks: { enabled }, setEnabled: (value) => { enabled.set(value) } }),
  }, SettingsRow))
  const layer: CastLayerInjected = {
    hooks: { windows: runtime.windows, floats: floats.state },
    raise: (id) => { floats.raise(id) },
    move: (id, x, y) => { floats.move(id, x, y) },
    resize: (id, rect) => { floats.resize(id, rect) },
    dismiss: (state) => { runtime.dismiss(state) },
    attach: frameAttacher(ctx.frameForwarding, report),
    reducedMotion: () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  }
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'app-cast', locale: 'appCast', inject: () => layer,
  }, FloatLayer))
  const { generation } = ctx.get('connection') as ConnectionHandle
  const follow = (): void => {
    runtime.watch(enabled.getSnapshot() && generation.getSnapshot() ? sidebar.mounted.getSnapshot() : undefined)
  }
  ctx.effect(() => generation.subscribe(() => { runtime.watch(undefined); follow() }))
  ctx.effect(() => sidebar.mounted.subscribe(follow))
  ctx.effect(() => enabled.subscribe(follow))
  follow()
}

/** Mount auto-casting for the lifetime of its Desktop renderer.
 * @param ctx Client scope.
 * @param contribution Generated Remote.
 * @returns Ordered teardown.
 */
export async function mountAppCast(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmount = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.appCast', 'connection', 'slots', 'locale', 'sidebarRight', 'frameForwarding'], register)
  const dispose = ctx.effect(function* () { yield unmount; yield ui.dispose })
  try { await ui.await() } catch (error) { await dispose(); throw error }
  return dispose
}
