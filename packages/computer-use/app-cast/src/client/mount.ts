/** Automatically show live previews of the on-screen Session's CUA windows in floating panels above the application. */
import type { Context, FiberState } from '@deepseek-ai/cordis'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-frame-forwarding/client'
import type { AppCastOverlayData, AppCastId, AppCastState } from '../types.ts'
import { frameAttacher, type AttachDisplay } from './display.ts'
import { FloatLayer } from './FloatLayer.tsx'
import { CastFloats, type CastFloatsState } from './floats.ts'
import type { FloatBounds, FloatRect } from './float-geometry.ts'
import { AppCastClient } from './runtime.ts'
import { zh, en, ja, es, fr, de, ru, pt } from './locales.ts'

/** Value mirror of the `FiberState.FAILED` const enum member, which has no runtime object to import. */
const FIBER_FAILED = 3 as FiberState.FAILED

/** Latest overlay data, target size in native window units and configured frames per second. */
export interface OverlayOwner {
  readonly data: AppCastOverlayData['data']
  readonly width: number
  readonly height: number
  readonly frameRate: number
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /** A provider renders its latest snapshot in the preview, above video and below panel controls. */
    'app-cast.overlay': {
      kind: 'keyed'
      scope: 'root'
      owner: OverlayOwner
    }
  }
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
  /** Close the preview and suppress further previews of this window in this Session until the plugin restarts. */
  dismiss(state: AppCastState): void
  /** Restart a failed capture after its cause was corrected. */
  retry(state: AppCastState): void
  /** Open the Computer Use plugin details, which own the system permission requests. */
  openPermissions(): void
  /** Mount a capture's frames in an element. */
  attach: AttachDisplay
  /** Whether the platform asks for reduced motion at the time of the call. */
  reducedMotion(): boolean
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

function register(ctx: Context, reconnectDelay: () => number): void {
  const sidebar = ctx.sidebarRight
  const report = (error: unknown): void => { ctx.logger.warn(error) }
  const runtime = new AppCastClient(ctx.remote.appCast, report, reconnectDelay)
  const floats = new CastFloats(viewportBounds)
  ctx.effect(() => () => runtime.dispose())
  ctx.effect(() => runtime.windows.subscribe(() => { floats.sync(runtime.windows.getSnapshot()) }))
  ctx.effect(() => {
    const resized = (): void => { floats.refresh() }
    window.addEventListener('resize', resized)
    return () => { window.removeEventListener('resize', resized) }
  })
  ctx.effect(() => ctx.locale.register('appCast', { zh, en, ja, es, fr, de, ru, pt }))
  const layer: CastLayerInjected = {
    hooks: { windows: runtime.windows, floats: floats.state },
    raise: (id) => { floats.raise(id) },
    move: (id, x, y) => { floats.move(id, x, y) },
    resize: (id, rect) => { floats.resize(id, rect) },
    dismiss: (state) => { runtime.dismiss(state) },
    retry: (state) => { runtime.retry(state) },
    // Permission state, requests and settings navigation belong to the Computer Use page alone.
    openPermissions: () => { ctx.get('pluginNavigation')?.openItem('ui-cua') },
    attach: frameAttacher(ctx.frameForwarding, report),
    reducedMotion: () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  }
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'app-cast', locale: 'appCast', inject: () => layer,
    children: { 'app-cast.overlay': { kind: 'keyed', scope: 'root' } },
  }, FloatLayer))
  const { generation } = ctx.connection
  const follow = (): void => {
    runtime.watch(generation.getSnapshot() ? sidebar.mounted.getSnapshot() : undefined)
  }
  ctx.effect(() => generation.subscribe(() => { runtime.watch(undefined); follow() }))
  ctx.effect(() => sidebar.mounted.subscribe(follow))
  follow()
}

/** Mount auto-casting for the lifetime of its Desktop renderer.
 * @param ctx Client scope.
 * @param contribution Generated Remote.
 * @param reconnectDelay Reads the delay before reopening an interrupted subscription.
 * @returns Ordered teardown.
 */
export async function mountAppCast(ctx: Context, contribution: TypertRemoteContribution,
  reconnectDelay: () => number): Promise<() => Promise<void>> {
  const unmount = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote:appCast', 'connection', 'slots', 'locale', 'sidebarRight', 'frameForwarding'], (scope) => { register(scope, reconnectDelay) })
  const dispose = ctx.effect(function* () { yield unmount; yield ui.dispose })
  const settled = await ui.settle()
  if (settled.state === FIBER_FAILED) { await dispose(); throw settled.reason }
  return dispose
}
