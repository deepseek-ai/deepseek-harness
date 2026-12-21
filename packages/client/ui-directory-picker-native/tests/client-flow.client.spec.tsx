// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { SlotTestRuntime, StaticRemoteAccess } from '@deepseek-ai/dsh-client-test-runtime'
import type { DirectoryFlowOwnerProps } from '@deepseek-ai/dsh-client-ui-workspace/client'
import { apply, inject } from '../src/client/index.ts'
import { NativeDirectoryFlow } from '../src/client/flow.ts'
import { apply as nodeApply } from '../src/index.ts'

const desktopIpc = await vi.hoisted(async () => {
  const { createRequire } = await import('node:module')
  const path = await import('node:path')
  // Electron belongs to the Desktop app; resolve its mock from that workspace.
  const electron = createRequire(path.resolve(import.meta.dirname, '../../../../apps/desktop/package.json')).resolve('electron')
  return { invoke: vi.fn(), on: vi.fn(), electron }
})
vi.mock(desktopIpc.electron, () => ({
  ipcRenderer: { invoke: desktopIpc.invoke, on: desktopIpc.on },
  contextBridge: { exposeInMainWorld: (name: string, value: unknown) => { vi.stubGlobal(name, value) } },
}))
vi.mock('../../../../apps/desktop/src/preload-platform.ts', () => ({ markDocumentPlatform: vi.fn(), syncWindowFullscreen: vi.fn() }))
vi.mock('../../../../apps/desktop/src/preload-theme.ts', () => ({ syncNativeTheme: vi.fn() }))
vi.mock('../../../../apps/desktop/src/preload-caption.ts', () => ({ installWorkspaceCaption: vi.fn() }))
vi.mock('../../../../apps/desktop/src/preload-mandatory-overlay.ts', () => ({ installMandatoryUpdateOverlay: vi.fn() }))

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); desktopIpc.invoke.mockReset(); desktopIpc.on.mockReset() })

const FACTORY = 'factory:directory.browser.native'

/** Raw registry bench: observes contributed definitions without needing a render pass. */
async function bench(allows: (action: string) => boolean = () => true) {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  new StaticRemoteAccess(ctx, allows)
  const pickDirectory = vi.fn(async (): Promise<string | null> => '/tmp/picked')
  ctx.provide('uiWorkspace', { pickDirectory } as never)
  return { ctx, slots: ctx.get('slots') as SlotRegistry, pickDirectory }
}

/** Production slot runtime: a rendered root makes the live definition readable. */
async function runtimeBench() {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const pickDirectory = vi.fn(async (): Promise<string | null> => '/tmp/picked')
  runtime.ctx.provide('uiWorkspace', { pickDirectory } as never)
  return { runtime, pickDirectory }
}

function owner(overrides: Partial<DirectoryFlowOwnerProps> = {}): DirectoryFlowOwnerProps {
  return {
    open: true, busy: false,
    onPicked: vi.fn(), onCancel: vi.fn(), onError: vi.fn(),
    ...overrides,
  }
}

describe('directory-picker-native client half', () => {
  it('declares the services it drives', () => {
    expect(inject).toEqual(['slots', 'uiWorkspace', 'remoteAccess'])
  })

  it('registers its Factory definition with no hole declared and no backend mounted, and leaves with its fiber', async () => {
    const b = await bench()
    const fiber = b.ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    expect(b.slots.snapshot(FACTORY)).toMatchObject([{ type: 'factory', name: 'directory.browser.native', scope: 'root', children: [] }])
    // Registry-contribution disposal proof: the fiber going down withdraws the definition.
    await fiber.dispose()
    expect(b.slots.snapshot(FACTORY)).toEqual([])
  })

  it('withholds the definition while the current Peer may not open the Host chooser', async () => {
    const allows = vi.fn(() => false)
    const b = await bench(allows)
    const fiber = b.ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    expect(allows).toHaveBeenCalledWith('directoryPicker/pick')
    expect(b.slots.snapshot(FACTORY)).toEqual([])
    await fiber.dispose()
  })

  it('fails loudly instead of deduplicating a duplicate package row', async () => {
    const b = await bench()
    const first = b.ctx.plugin({ inject: [...inject], apply })
    await first.await()
    const duplicate = b.ctx.plugin({ inject: [...inject], apply })
    await expect(duplicate.await()).rejects.toThrow(/already has a definition/)
    expect(b.slots.snapshot(FACTORY)).toHaveLength(1)
    await first.dispose()
  })

  it('carries the Host pick through its injected face', async () => {
    const { runtime, pickDirectory } = await runtimeBench()
    await runtime.mount({ inject: [...inject], apply })
    await runtime.root.declare({}, () => null)
    runtime.renderRoot()
    const injected = (runtime.factoryOf('directory.browser.native').inject as () => { pick: () => Promise<string | null> })()
    await expect(injected.pick()).resolves.toBe('/tmp/picked')
    expect(pickDirectory).toHaveBeenCalledOnce()
  })

  it.each(['win32', 'darwin'] as const)('consumes the actual Desktop preload directory bridge on %s', async (platform) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
    vi.resetModules()
    vi.stubGlobal('location', new URL('dsh-app://app/'))
    vi.stubGlobal('navigation', new EventTarget())
    // Desktop's preload is typechecked by its own compiler program.
    const preload = '../../../../apps/desktop/src/preload-app.ts'
    await import(/* @vite-ignore */ preload)
    desktopIpc.invoke.mockResolvedValue('/desktop/workspace')
    const { runtime, pickDirectory } = await runtimeBench()
    await runtime.mount({ inject: [...inject], apply })
    await runtime.root.declare({}, () => null)
    runtime.renderRoot()
    const injected = (runtime.factoryOf('directory.browser.native').inject as () => { pick: () => Promise<string | null> })()
    await expect(injected.pick()).resolves.toBe('/desktop/workspace')
    expect(desktopIpc.invoke).toHaveBeenCalledExactlyOnceWith('dsh-desktop:directory-pick')
    expect(pickDirectory).not.toHaveBeenCalled()
  })

  it('uses the desktop bridge without calling the Host and preserves cancellation and errors', async () => {
    const pick = vi.fn<() => Promise<string | null>>().mockResolvedValue('/desktop/workspace')
    vi.stubGlobal('__DSH_DIRECTORY_PICKER__', { pick })
    const { runtime, pickDirectory } = await runtimeBench()
    await runtime.mount({ inject: [...inject], apply })
    await runtime.root.declare({}, () => null)
    runtime.renderRoot()
    const injected = (runtime.factoryOf('directory.browser.native').inject as () => { pick: () => Promise<string | null> })()
    await expect(injected.pick()).resolves.toBe('/desktop/workspace')
    pick.mockResolvedValue(null)
    await expect(injected.pick()).resolves.toBeNull()
    pick.mockRejectedValue(new Error('desktop dialog failed'))
    await expect(injected.pick()).rejects.toThrow('desktop dialog failed')
    expect(pickDirectory).not.toHaveBeenCalled()
  })

  it('runs one pick per open edge and reports the path to the latest onPicked', async () => {
    let resolve!: (path: string | null) => void
    const pick = vi.fn(() => new Promise<string | null>((settle) => { resolve = settle }))
    const first = owner()
    const view = render(<NativeDirectoryFlow {...first} pick={pick} />)
    expect(pick).toHaveBeenCalledOnce()
    // Re-renders while open (busy flips, handler identity changes) must not relaunch the chooser.
    const second = owner()
    view.rerender(<NativeDirectoryFlow {...second} busy pick={pick} />)
    expect(pick).toHaveBeenCalledOnce()
    // Even a fresh injected face (re-registration re-runs the inject factory)
    // must not relaunch while the same request is still open.
    const replacedPick = vi.fn(() => new Promise<string | null>(() => {}))
    view.rerender(<NativeDirectoryFlow {...second} busy pick={replacedPick} />)
    expect(replacedPick).not.toHaveBeenCalled()
    await act(async () => { resolve('/tmp/project') })
    expect(second.onPicked).toHaveBeenCalledWith('/tmp/project')
    expect(first.onPicked).not.toHaveBeenCalled()
  })

  it('discards a settlement that lands after the flow unmounted', async () => {
    let resolve!: (path: string | null) => void
    const pick = vi.fn(() => new Promise<string | null>((settle) => { resolve = settle }))
    const props = owner()
    const view = render(<NativeDirectoryFlow {...props} pick={pick} />)
    expect(pick).toHaveBeenCalledOnce()
    view.unmount()
    // The dead instance must neither adopt nor error; the owner's callbacks
    // stay untouched by the orphaned chooser's answer.
    await act(async () => { resolve('/tmp/late') })
    expect(props.onPicked).not.toHaveBeenCalled()
    expect(props.onCancel).not.toHaveBeenCalled()
    expect(props.onError).not.toHaveBeenCalled()

    // The failure arm is discarded the same way.
    let reject!: (reason: unknown) => void
    const failing = vi.fn(() => new Promise<string | null>((_settle, rejectPick) => { reject = rejectPick }))
    const late = owner()
    const failingView = render(<NativeDirectoryFlow {...late} pick={failing} />)
    failingView.unmount()
    await act(async () => { reject(new Error('too late')) })
    expect(late.onError).not.toHaveBeenCalled()
  })

  it('reports null as cancellation and re-arms after the owner withdraws open', async () => {
    const pick = vi.fn(async () => null as string | null)
    const props = owner()
    const view = render(<NativeDirectoryFlow {...props} pick={pick} />)
    await act(async () => {})
    expect(props.onCancel).toHaveBeenCalledOnce()
    expect(props.onPicked).not.toHaveBeenCalled()
    // Withdraw and reopen: a fresh request runs a fresh pick.
    view.rerender(<NativeDirectoryFlow {...props} open={false} pick={pick} />)
    view.rerender(<NativeDirectoryFlow {...props} pick={pick} />)
    await act(async () => {})
    expect(pick).toHaveBeenCalledTimes(2)
  })

  it('folds pick failures into onError messages', async () => {
    const props = owner()
    render(<NativeDirectoryFlow {...props} pick={vi.fn(async () => { throw new Error('no chooser installed') })} />)
    await act(async () => {})
    expect(props.onError).toHaveBeenCalledWith('no chooser installed')

    const nonError = owner()
    render(<NativeDirectoryFlow {...nonError} pick={vi.fn(async () => { throw 'denied' })} />)
    await act(async () => {})
    expect(nonError.onError).toHaveBeenCalledWith('denied')
  })

  it('renders nothing while closed and while open', () => {
    const closed = render(<NativeDirectoryFlow {...owner({ open: false })} pick={vi.fn(async () => null)} />)
    expect(closed.container.innerHTML).toBe('')
    const opened = render(<NativeDirectoryFlow {...owner()} pick={vi.fn(async () => null)} />)
    expect(opened.container.innerHTML).toBe('')
  })
})

describe('directory-picker-native node half', () => {
  it('the node apply is an inert loader seat', () => {
    expect(() => { nodeApply() }).not.toThrow()
  })
})
