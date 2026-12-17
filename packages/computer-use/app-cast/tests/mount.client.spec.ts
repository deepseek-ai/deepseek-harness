// @vitest-environment jsdom
/** Mounting app casting registers the preview layer and follows the on-screen Session. */
import { Context, Service } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ConnectionGeneration, ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { FrameRx } from '@deepseek-ai/dsh-frame-forwarding/client'
import type { FrameRxId } from '@deepseek-ai/dsh-frame-forwarding/types'
import { RemoteMock, ok, openStream } from '@deepseek-ai/dsh-remote-mock'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { FloatLayer } from '../src/client/FloatLayer.tsx'
import { inject, mountAppCast, type CastLayerInjected } from '../src/client/mount.ts'
import type { AppCastId, AppCastState } from '../src/types.ts'

const contribution: TypertRemoteContribution = { package: '@deepseek-ai/dsh-app-cast', descriptors: [] }
const first = brandString<SessionId>('first')
const second = brandString<SessionId>('second')
const generationOf = (id: number): ConnectionGeneration => ({ id, host: { home: '/home/user' } })
const root = document.documentElement
const viewport = { width: window.innerWidth, height: window.innerHeight }

afterEach(() => {
  localStorage.clear()
  root.removeAttribute('data-windows-titlebar')
  root.removeAttribute('data-fullscreen')
  root.style.removeProperty('--dsh-windows-titlebar-height')
  Object.assign(window, { innerWidth: viewport.width, innerHeight: viewport.height })
})

function capture(id: string): AppCastState {
  return { id: brandString<AppCastId>(id), active: true, status: 'starting' }
}

async function fixture(failRegistration = false) {
  const ctx = new Context()
  const unmount = vi.fn(async () => {})
  class Remote extends Service {
    constructor() { super(ctx, 'remote') }
    async $mount(received: TypertRemoteContribution) {
      expect(received).toBe(contribution)
      const owned = this.ctx.effect(() => unmount)
      return () => owned()
    }
  }
  new Remote()
  const remote = RemoteMock.create().stream('appCast/events', openStream([]))
  remote.remote.appCast.dismiss.mockResolvedValue(ok(undefined))
  remote.remote.appCast.retry.mockResolvedValue(ok(undefined))
  const openItem = vi.fn()
  ctx.provide('pluginNavigation', { openItem, openList: vi.fn() })
  ctx.provide('remote.appCast', remote.remote.appCast)
  const generation = createSnapshotStore<ConnectionGeneration | undefined>(generationOf(1))
  ctx.provide('connection', { generation } as Partial<ConnectionHandle> as ConnectionHandle)
  const mounted = createSnapshotStore<SessionId | undefined>(first)
  ctx.provide('sidebarRight', { mounted } as Partial<Context['sidebarRight']> as Context['sidebarRight'])
  const rx = {
    closed: Promise.resolve('closed' as const), close: vi.fn(async () => {}),
    onEvent: vi.fn(() => () => {}), mount: vi.fn(() => () => {}),
  }
  const connect = vi.fn(() => rx as Partial<FrameRx> as FrameRx)
  ctx.provide('frameForwarding', { connect, discardReason: vi.fn() })
  ctx.provide('locale', new LocaleRuntime(ctx))
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({ name: 'root', children: {
    'shell.overlay': { kind: 'list', scope: 'root' },
  } } as never, () => null)
  if (failRegistration) vi.spyOn(ctx.slots, 'inject').mockImplementationOnce(() => { throw new Error('slot unavailable') })
  return {
    ctx, remote, generation, mounted, connect, unmount,
    mount: () => ctx.plugin({ inject: [...inject], apply: scope => mountAppCast(scope, contribution, () => 1000) }),
    layer: () => ctx.slots.entries('shell.overlay')[0]?.inject?.() as object as CastLayerInjected,
    openItem,
    sessions: () => remote.log.streams('appCast/events').map(stream => [stream.args[0], stream.state]),
  }
}

it('registers the preview layer and withdraws it with the plugin', async () => {
  const f = await fixture()
  try {
    const fiber = f.mount()
    await fiber
    const [layer] = f.ctx.slots.entries('shell.overlay')
    expect(layer?.component).toBe(FloatLayer)
    expect(layer?.options.id).toBe('app-cast')
    await fiber.dispose()
    expect(f.ctx.slots.entries('shell.overlay')).toHaveLength(0)
    expect(f.unmount).toHaveBeenCalledOnce()
  } finally { await f.ctx.fiber.dispose() }
})

it('opens the Computer Use plugin details and retries a failed capture from the layer', async () => {
  const f = await fixture()
  try {
    await f.mount()
    const layer = f.layer()
    f.remote.streams.push('appCast/events', [capture('a')])
    await vi.waitFor(() => { expect(layer.hooks.windows.getSnapshot()).toHaveLength(1) })
    const [state] = layer.hooks.windows.getSnapshot()
    if (state === undefined) throw new Error('missing capture')
    layer.openPermissions()
    expect(f.openItem).toHaveBeenCalledWith('ui-cua')
    layer.retry(state)
    expect(f.remote.remote.appCast.retry).toHaveBeenCalledWith('a')
  } finally { await f.ctx.fiber.dispose() }
})

it('places a panel for each window accessed in the on-screen Session and closes one on dismissal', async () => {
  const f = await fixture()
  try {
    await f.mount()
    const layer = f.layer()
    f.remote.streams.push('appCast/events', [capture('a'), capture('b')])
    await vi.waitFor(() => { expect(layer.hooks.floats.getSnapshot().panels.map(panel => panel.id)).toEqual(['a', 'b']) })
    expect(f.sessions()).toEqual([[first, 'open']])
    const [a, b] = layer.hooks.windows.getSnapshot()
    if (a === undefined || b === undefined) throw new Error('missing captures')
    layer.raise(a.id)
    layer.move(a.id, 10, 20)
    layer.resize(b.id, { x: 600, y: 400, width: 480, height: 270 })
    expect(layer.hooks.floats.getSnapshot().panels).toMatchObject([
      { id: 'a', rect: { x: 10, y: 20 }, arranged: true, layer: 3 },
      { id: 'b', rect: { x: 600, y: 400, width: 480, height: 270 }, arranged: true, layer: 2 },
    ])
    layer.dismiss(a)
    expect(f.remote.remote.appCast.dismiss).toHaveBeenCalledWith('a')
    expect(layer.hooks.floats.getSnapshot().panels.map(panel => panel.id)).toEqual(['b'])
  } finally { await f.ctx.fiber.dispose() }
})

it('reads the viewport below the Windows caption and follows window resizes', async () => {
  root.setAttribute('data-windows-titlebar', '')
  root.style.setProperty('--dsh-windows-titlebar-height', '32px')
  const f = await fixture()
  try {
    await f.mount()
    const bounds = () => f.layer().hooks.floats.getSnapshot().bounds
    expect(bounds()).toEqual({ top: 52, ...viewport })
    root.setAttribute('data-fullscreen', '')
    window.dispatchEvent(new Event('resize'))
    expect(bounds().top).toBe(20)
    root.removeAttribute('data-fullscreen')
    root.style.removeProperty('--dsh-windows-titlebar-height')
    Object.assign(window, { innerWidth: 900, innerHeight: 700 })
    window.dispatchEvent(new Event('resize'))
    expect(bounds()).toEqual({ top: 20, width: 900, height: 700 })
    root.removeAttribute('data-windows-titlebar')
    window.dispatchEvent(new Event('resize'))
    expect(bounds().top).toBe(0)
  } finally { await f.ctx.fiber.dispose() }
})

it('follows the on-screen Session and the connection', async () => {
  const f = await fixture()
  try {
    await f.mount()
    const layer = f.layer()
    f.remote.streams.push('appCast/events', [capture('a')])
    await vi.waitFor(() => { expect(layer.hooks.windows.getSnapshot()).toHaveLength(1) })
    f.mounted.set(second)
    expect(layer.hooks.floats.getSnapshot().panels).toEqual([])
    await vi.waitFor(() => { expect(f.sessions()).toEqual([[first, 'cancelled'], [second, 'open']]) })
    f.generation.set(undefined)
    await vi.waitFor(() => { expect(f.sessions()[1]).toEqual([second, 'cancelled']) })
    f.generation.set(generationOf(2))
    await vi.waitFor(() => { expect(f.sessions()).toEqual([
      [first, 'cancelled'], [second, 'cancelled'], [second, 'open'],
    ]) })
  } finally { await f.ctx.fiber.dispose() }
})

it('reads reduced motion when asked, attaches frames through the frame service and reports a terminal subscription failure', async () => {
  const f = await fixture()
  const matchMedia = vi.fn((query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' }))
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: matchMedia })
  const warn = vi.spyOn(f.ctx.logger, 'warn').mockImplementation(() => {})
  try {
    await f.mount()
    const layer = f.layer()
    expect(layer.reducedMotion()).toBe(true)
    const detach = layer.attach(document.createElement('div'), { rx: brandString<FrameRxId>('rx-a') }, vi.fn())
    expect(f.connect).toHaveBeenCalledWith('rx-a')
    detach()
    const failure = new Error('GPU capture unavailable')
    f.remote.streams.fail('appCast/events', failure)
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(failure) })
  } finally {
    Reflect.deleteProperty(window, 'matchMedia')
    await f.ctx.fiber.dispose()
  }
})

it('withdraws the Remote contribution when the interface cannot register', async () => {
  const f = await fixture(true)
  try {
    await expect(mountAppCast(f.ctx, contribution, () => 1000)).rejects.toThrow('slot unavailable')
    expect(f.unmount).toHaveBeenCalledOnce()
  } finally { await f.ctx.fiber.dispose() }
})
