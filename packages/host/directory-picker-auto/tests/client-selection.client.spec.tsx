// @vitest-environment jsdom
/**
 * Browser half of the adaptive directory picker over the production slot
 * runtime: the boot advertisement selects the provider Factory inside the
 * unified `directory.browser`, ordinary occupants fill the four workspace
 * holes, and the actual dialog or chooser driver runs through the owner
 * conversation the hole passes in.
 */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotTestRuntime, StaticRemoteAccess, usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import type { DirectoryListing } from '@deepseek-ai/dsh-api-remotes/client'
import type { DirectoryFlowOwnerProps } from '@deepseek-ai/dsh-client-ui-workspace/client'
import { apply as applyBrowse, inject as injectBrowse } from '@deepseek-ai/dsh-client-ui-directory-picker-browse/client'
import { apply as applyNative, inject as injectNative } from '@deepseek-ai/dsh-client-ui-directory-picker-native/client'
import { DIRECTORY_PICKER_BACKEND_KEY } from '../src/advertisement.ts'
import { apply, inject } from '../src/client/index.ts'

usePinnedBrowserLanguages('zh-CN')
afterEach(() => { vi.unstubAllGlobals() })

const HOLES = [
  'conversation.hero.workspace.directoryFlow', 'sidebar.workspaces.directoryFlow', 'workspace.picker.directoryFlow',
  'workspace.dialogs.directoryFlow',
] as const
const HOME = '/home/u'
const homeListing: DirectoryListing = {
  path: HOME,
  home: HOME,
  crumbs: [{ name: '/', path: '/', hidden: false }, { name: 'u', path: HOME, hidden: false }],
  entries: [{ name: 'Documents', path: `${HOME}/Documents`, hidden: false }],
  truncated: false,
}

function owner(overrides: Partial<DirectoryFlowOwnerProps> = {}): DirectoryFlowOwnerProps {
  return { open: true, busy: false, onPicked: vi.fn(), onCancel: vi.fn(), onError: vi.fn(), ...overrides }
}

/**
 * Production runtime with both provider packages mounted, as the static
 * web-app roster always does. The advertisement is read during `apply`.
 */
const ABSENT = Symbol('absent advertisement')

async function bench(advertised: unknown = ABSENT, providers: 'both' | 'none' = 'both') {
  if (advertised !== ABSENT) vi.stubGlobal(DIRECTORY_PICKER_BACKEND_KEY, advertised)
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  runtime.ctx.provide('locale', new LocaleRuntime(runtime.ctx))
  const pickDirectory = vi.fn(async (): Promise<string | null> => '/tmp/picked')
  const listDirectory = vi.fn(async (): Promise<DirectoryListing> => homeListing)
  const createDirectory = vi.fn(async (path: string, name: string) => `${path}/${name}`)
  runtime.ctx.provide('uiWorkspace', { pickDirectory, listDirectory, createDirectory } as never)
  if (providers === 'both') {
    await runtime.mount({ inject: injectBrowse, apply: applyBrowse })
    await runtime.mount({ inject: injectNative, apply: applyNative })
  }
  const picker = await runtime.mount({ inject, apply })
  return { runtime, picker, pickDirectory, listDirectory, createDirectory }
}

async function declareHoles(runtime: SlotTestRuntime): Promise<void> {
  await runtime.declare(Object.fromEntries(HOLES.map(name => [name, { kind: 'single', scope: 'root' }])))
}

const FLOW = 'factory:directory.browser'

describe('adaptive directory picker client half', () => {
  it('declares the services it reads', () => {
    expect(inject).toEqual(['slots', 'remoteAccess'])
  })

  it('maps a browse advertisement to the in-app dialog through the unified Factory in all four holes', async () => {
    const { runtime, pickDirectory, listDirectory } = await bench({ kind: 'browse' })
    await declareHoles(runtime)
    expect(runtime.slots.snapshot(FLOW)).toMatchObject([{ type: 'factory', name: 'directory.browser', scope: 'root' }])
    for (const hole of HOLES) expect(runtime.slots.entries(hole)).toHaveLength(1)

    runtime.renderSlot(HOLES[0], owner())
    await runtime.flush()
    expect(screen.getAllByRole('heading', { name: '选择文件夹' })).toHaveLength(1)
    expect(listDirectory).toHaveBeenCalled()
    expect(pickDirectory).not.toHaveBeenCalled()

    for (const [index, hole] of HOLES.slice(1).entries()) {
      runtime.renderSlot(hole, owner())
      await runtime.flush()
      expect(screen.getAllByRole('heading', { name: '选择文件夹' })).toHaveLength(index + 2)
    }
  })

  it('maps a native advertisement to the renderless chooser driver and reports the picked path to the owner', async () => {
    const { runtime, pickDirectory, listDirectory } = await bench({ kind: 'native' })
    await declareHoles(runtime)
    expect(runtime.slots.snapshot(FLOW)).toMatchObject([{ type: 'factory', name: 'directory.browser', scope: 'root' }])
    for (const hole of HOLES) expect(runtime.slots.entries(hole)).toHaveLength(1)

    const props = owner()
    runtime.renderSlot(HOLES[1], props)
    await runtime.flush()
    expect(pickDirectory).toHaveBeenCalledOnce()
    expect(props.onPicked).toHaveBeenCalledWith('/tmp/picked')
    expect(screen.queryByRole('heading', { name: '选择文件夹' })).toBeNull()
    expect(listDirectory).not.toHaveBeenCalled()
  })

  it('runs the native chooser from the hole of the Edit workspace dialog and reports the picked path', async () => {
    const { runtime, pickDirectory } = await bench({ kind: 'native' })
    await declareHoles(runtime)
    const props = owner()
    runtime.renderSlot('workspace.dialogs.directoryFlow', props)
    await runtime.flush()
    expect(pickDirectory).toHaveBeenCalledOnce()
    expect(props.onPicked).toHaveBeenCalledExactlyOnceWith('/tmp/picked')
    expect(props.onCancel).not.toHaveBeenCalled()
    expect(props.onError).not.toHaveBeenCalled()
  })

  it('opens the in-app dialog in the hole of the Edit workspace dialog once its owner asks', async () => {
    const { runtime, pickDirectory, listDirectory } = await bench({ kind: 'browse' })
    await declareHoles(runtime)
    // A closed flow draws nothing; the dialog opens with the owner's request.
    const flow = runtime.renderSlot('workspace.dialogs.directoryFlow', owner({ open: false }))
    await runtime.flush()
    expect(screen.queryByRole('heading', { name: '选择文件夹' })).toBeNull()
    flow.update(owner())
    await runtime.flush()
    expect(screen.getAllByRole('heading', { name: '选择文件夹' })).toHaveLength(1)
    expect(listDirectory).toHaveBeenCalled()
    expect(pickDirectory).not.toHaveBeenCalled()
  })

  it('prefers the local desktop bridge over the Host chooser on a native advertisement', async () => {
    const pick = vi.fn(async () => '/desktop/workspace')
    vi.stubGlobal('__DSH_DIRECTORY_PICKER__', { pick })
    const { runtime, pickDirectory } = await bench({ kind: 'native' })
    await declareHoles(runtime)
    const props = owner()
    runtime.renderSlot(HOLES[0], props)
    await runtime.flush()
    expect(pick).toHaveBeenCalledOnce()
    expect(props.onPicked).toHaveBeenCalledWith('/desktop/workspace')
    expect(pickDirectory).not.toHaveBeenCalled()
  })

  it.each([
    ['absent', ABSENT],
    ['an unknown kind', { kind: 'future-interaction' }],
    ['a malformed value', { kind: 7 }],
    ['a non-object value', 'native'],
  ])('occupies nothing when the advertisement is %s while both providers stay registered', async (_label, advertised) => {
    const { runtime } = await bench(advertised)
    await declareHoles(runtime)
    expect(runtime.slots.snapshot(FLOW)).toEqual([])
    for (const hole of HOLES) expect(runtime.slots.entries(hole)).toEqual([])
    expect(runtime.slots.snapshot('factory:directory.browser.web')).toHaveLength(1)
    expect(runtime.slots.snapshot('factory:directory.browser.native')).toHaveLength(1)
  })

  it('withdraws the unified Factory and every occupancy with its fiber, leaving both providers registered', async () => {
    const { runtime, picker } = await bench({ kind: 'browse' })
    await declareHoles(runtime)
    expect(runtime.slots.snapshot(FLOW)).toHaveLength(1)
    for (const hole of HOLES) expect(runtime.slots.entries(hole)).toHaveLength(1)
    await picker.dispose()
    expect(runtime.slots.snapshot(FLOW)).toEqual([])
    for (const hole of HOLES) expect(runtime.slots.entries(hole)).toEqual([])
    expect(runtime.slots.snapshot('factory:directory.browser.web')).toHaveLength(1)
    expect(runtime.slots.snapshot('factory:directory.browser.native')).toHaveLength(1)
  })

  it('occupies holes declared after activation', async () => {
    const { runtime } = await bench({ kind: 'native' })
    expect(runtime.slots.entries(HOLES[0])).toEqual([])
    await declareHoles(runtime)
    for (const hole of HOLES) expect(runtime.slots.entries(hole)).toHaveLength(1)
  })

  it('keeps a missing selected provider an inert composition fault: occupied holes render nothing', async () => {
    const { runtime, pickDirectory } = await bench({ kind: 'native' }, 'none')
    await declareHoles(runtime)
    expect(runtime.slots.snapshot(FLOW)).toHaveLength(1)
    for (const hole of HOLES) expect(runtime.slots.entries(hole)).toHaveLength(1)
    const props = owner()
    runtime.renderSlot(HOLES[0], props)
    await runtime.flush()
    expect(document.body.textContent).toBe('')
    expect(pickDirectory).not.toHaveBeenCalled()
    expect(props.onPicked).not.toHaveBeenCalled()
  })

  it.each(['native', 'browse'] as const)('follows the %s access regime of its provider', async (kind) => {
    vi.stubGlobal(DIRECTORY_PICKER_BACKEND_KEY, { kind })
    const ctx = new Context()
    await ctx.plugin(SlotRegistry).await()
    const allows = vi.fn(() => false)
    new StaticRemoteAccess(ctx, allows)
    const slots = ctx.get('slots') as SlotRegistry
    slots.register({
      name: 'root',
      children: Object.fromEntries(HOLES.map(name => [name, { kind: 'single', scope: 'root' }])),
    } as never, () => null)
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    if (kind === 'native') {
      // Unchanged native regime: no picker access, no flow and no occupancy.
      expect(allows).toHaveBeenCalledWith('directoryPicker/pick')
      expect(slots.snapshot(FLOW)).toEqual([])
      for (const hole of HOLES) expect(slots.entries(hole)).toEqual([])
    } else {
      // Unchanged browse regime: the in-app dialog occupies the holes for
      // every Peer; its Remote verbs apply their own owner-only policy.
      expect(allows).not.toHaveBeenCalled()
      expect(slots.snapshot(FLOW)).toHaveLength(1)
      for (const hole of HOLES) expect(slots.entries(hole)).toHaveLength(1)
    }
    await ctx.fiber.dispose()
  })
})
