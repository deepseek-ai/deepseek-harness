// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { DirectoryListing } from '@deepseek-ai/dsh-api-remotes/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotTestRuntime, usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import type { DirectoryFlowOwnerProps } from '@deepseek-ai/dsh-client-ui-workspace/client'
import { apply, inject } from '../src/client/index.ts'
import { BrowseDirectoryFlow, DirectoryBrowserDialog } from '../src/client/flow.ts'
import { apply as nodeApply } from '../src/index.ts'

// The service reads its initial locale from the browser; these specs assert
// the shipped Chinese copy, so they state the browser they assume.
usePinnedBrowserLanguages('zh-CN')

afterEach(cleanup)

const FACTORY = 'factory:directory.browser.web'
const DIALOG_FACTORY = 'factory:directory.browser.dialog'

const HOME = '/home/u'
const homeListing: DirectoryListing = {
  path: HOME,
  home: HOME,
  crumbs: [{ name: '/', path: '/', hidden: false }, { name: 'u', path: HOME, hidden: false }],
  entries: [{ name: 'Documents', path: `${HOME}/Documents`, hidden: false }],
  truncated: false,
}

/** Raw registry bench: observes contributed definitions without needing a render pass. */
async function bench() {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  ctx.provide('locale', new LocaleRuntime(ctx))
  const listDirectory = vi.fn(async (): Promise<DirectoryListing> => homeListing)
  const createDirectory = vi.fn(async (path: string, name: string) => `${path}/${name}`)
  ctx.provide('uiWorkspace', { listDirectory, createDirectory } as never)
  return { ctx, slots: ctx.get('slots') as SlotRegistry, listDirectory, createDirectory }
}

/** Production slot runtime: a rendered root makes the live definition readable. */
async function runtimeBench() {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  runtime.ctx.provide('locale', new LocaleRuntime(runtime.ctx))
  const listDirectory = vi.fn(async (): Promise<DirectoryListing> => homeListing)
  const createDirectory = vi.fn(async (path: string, name: string) => `${path}/${name}`)
  runtime.ctx.provide('uiWorkspace', { listDirectory, createDirectory } as never)
  return { runtime, listDirectory, createDirectory }
}

async function readInjected(runtime: SlotTestRuntime): Promise<unknown> {
  await runtime.mount({ inject: [...inject], apply })
  await runtime.root.declare({}, () => null)
  runtime.renderRoot()
  return runtime.factoryOf('directory.browser.web').inject
}

function owner(overrides: Partial<DirectoryFlowOwnerProps> = {}): DirectoryFlowOwnerProps {
  return {
    open: true, busy: false,
    onPicked: vi.fn(), onCancel: vi.fn(), onError: vi.fn(),
    ...overrides,
  }
}

/** Echo translator for rendering the generic dialog definition directly. */
const echoT = ((key: string) => key) as Parameters<typeof DirectoryBrowserDialog>[0]['t']

/** Echo translator that renders interpolation parameters visibly. */
const templateT = ((key: string, params?: Record<string, unknown>) => (params === undefined ? key : `${key}:${String(params.name)}`)) as Parameters<typeof DirectoryBrowserDialog>[0]['t']

describe('directory-picker-browse client half', () => {
  it('declares the services it drives', () => {
    expect(inject).toEqual(['slots', 'uiWorkspace', 'locale'])
  })

  it('registers its Factory definition with no hole declared and no backend mounted, and leaves with its fiber', async () => {
    const b = await bench()
    const fiber = b.ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    expect(b.slots.snapshot(FACTORY)).toMatchObject([{ type: 'factory', name: 'directory.browser.web', scope: 'root', children: [] }])
    expect(b.slots.snapshot(DIALOG_FACTORY)).toMatchObject([{ type: 'factory', name: 'directory.browser.dialog', scope: 'root', children: [] }])
    // Registry-contribution disposal proof: the fiber going down withdraws the definition.
    await fiber.dispose()
    expect(b.slots.snapshot(FACTORY)).toEqual([])
    expect(b.slots.snapshot(DIALOG_FACTORY)).toEqual([])
    await b.ctx.fiber.dispose()
  })

  it('fails loudly instead of deduplicating a duplicate package row', async () => {
    const b = await bench()
    const first = b.ctx.plugin({ inject: [...inject], apply })
    await first.await()
    const duplicate = b.ctx.plugin({ inject: [...inject], apply })
    // The dictionary namespace is the first contribution a second row collides with.
    await expect(duplicate.await()).rejects.toThrow(/already has/)
    expect(b.slots.snapshot(FACTORY)).toHaveLength(1)
    await first.dispose()
    await b.ctx.fiber.dispose()
  })

  it('registers no dictionary when a rival already owns the namespace en slot', async () => {
    const b = await bench()
    const locale = b.ctx.get('locale') as LocaleRuntime
    const disposeRival = locale.register('directory-browser', 'en', { 'browser.title': 'rival' })
    const rejections: unknown[] = []
    const onUnhandled = (reason: unknown): void => { rejections.push(reason) }
    // cordis re-raises the apply throw as a late rejection (installFailLoud's contract).
    process.on('unhandledRejection', onUnhandled)
    try {
      const fiber = b.ctx.plugin({ inject: [...inject], apply })
      await expect(fiber.await()).rejects.toThrow(/already has locale/)
      expect(b.slots.snapshot(FACTORY)).toEqual([])
      // The dictionary registration lands as one call and leaves nothing
      // behind: once the rival leaves, a fresh registrant owns the namespace.
      disposeRival()
      const disposeZh = locale.register('directory-browser', 'zh', { 'browser.title': '空闲' })
      disposeZh()
    } finally {
      await new Promise(resolve => setTimeout(resolve, 0))
      process.off('unhandledRejection', onUnhandled)
      await b.ctx.fiber.dispose()
    }
  })

  it('registers the dialog dictionaries and binds this package namespace', async () => {
    const { runtime } = await runtimeBench()
    const injected = (await readInjected(runtime)) as () => { t: (key: string) => string }
    const { t } = injected()
    // zh is the shipped default locale.
    expect(t('browser.title')).toBe('选择工作区目录')
    expect(t('browser.newFolder')).toBe('新建文件夹')
    expect(t('browser.showHidden')).toBe('显示隐藏文件')
  })

  it('drives the Host browse calls through its injected face', async () => {
    const { runtime, listDirectory, createDirectory } = await runtimeBench()
    const injected = (await readInjected(runtime)) as () => {
      listDirectory: (path?: string) => Promise<DirectoryListing>
      createDirectory: (path: string, name: string) => Promise<string>
    }
    const face = injected()
    await expect(face.listDirectory()).resolves.toBe(homeListing)
    await expect(face.createDirectory(HOME, 'fresh')).resolves.toBe(`${HOME}/fresh`)
    expect(listDirectory).toHaveBeenCalledOnce()
    expect(createDirectory).toHaveBeenCalledWith(HOME, 'fresh')
  })

  it('adapts the owner conversation onto the dialog: confirm picks, dismissal cancels', async () => {
    const props = owner()
    const listDirectory = vi.fn(async (): Promise<DirectoryListing> => homeListing)
    const t = (key: string, params?: Record<string, unknown>): string => (params === undefined ? key : `${key}:${String(params.name)}`)
    render(
      <BrowseDirectoryFlow
        {...props}
        listDirectory={listDirectory}
        createDirectory={vi.fn(async () => '')}
        t={t}
      />,
    )
    // The dialog opened at home; its confirm (browser.open) adopts the listed level.
    const openButton = screen.getByRole<HTMLButtonElement>('button', { name: 'browser.open' })
    await waitFor(() => { expect(openButton.disabled).toBe(false) })
    // The namespace's copy reaches the dialog, including the templated line of the create dialog.
    fireEvent.click(screen.getByRole('button', { name: 'browser.newFolder' }))
    expect(screen.getByText('browser.createIn:browser.home')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'browser.cancel' }).at(-1)!)
    fireEvent.click(openButton)
    expect(props.onPicked).toHaveBeenCalledWith(HOME)
    fireEvent.click(screen.getByRole('button', { name: 'browser.cancel' }))
    expect(props.onCancel).toHaveBeenCalled()
    expect(props.onError).not.toHaveBeenCalled()
  })

  it('renders nothing while the flow is closed', () => {
    const view = render(
      <BrowseDirectoryFlow
        {...owner({ open: false })}
        listDirectory={vi.fn(async () => homeListing)}
        createDirectory={vi.fn(async () => '')}
        t={key => key}
      />,
    )
    expect(view.container.innerHTML).toBe('')
  })

  it('injects its namespace translator into the reusable directory.browser.dialog Factory', async () => {
    const { runtime } = await runtimeBench()
    await runtime.mount({ inject: [...inject], apply })
    await runtime.root.declare({}, () => null)
    runtime.renderRoot()
    const injected = runtime.factoryOf('directory.browser.dialog').inject as () => { t: (key: string) => string }
    expect(injected().t('browser.title')).toBe('选择工作区目录')
  })

  it('serves an owner with its own listing source, without offering folder creation it did not supply', async () => {
    const listDirectory = vi.fn(async (): Promise<DirectoryListing> => homeListing)
    const onOpen = vi.fn()
    const onClose = vi.fn()
    render(
      <DirectoryBrowserDialog
        open
        busy={false}
        listDirectory={listDirectory}
        onOpen={onOpen}
        onClose={onClose}
        t={echoT}
      />,
    )
    const openButton = screen.getByRole<HTMLButtonElement>('button', { name: 'browser.open' })
    await waitFor(() => { expect(openButton.disabled).toBe(false) })
    expect(listDirectory).toHaveBeenCalled()
    // Without a title of the owner's, the dialog is named and headed by its own.
    expect(screen.getByRole('dialog', { name: 'browser.title' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'browser.title' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'browser.newFolder' })).toBeNull()
    fireEvent.click(openButton)
    expect(onOpen).toHaveBeenCalledWith(HOME)
    fireEvent.click(screen.getByRole('button', { name: 'browser.cancel' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('names and heads the dialog with the title of an owner whose source its own title does not describe', async () => {
    render(
      <DirectoryBrowserDialog
        open
        busy={false}
        title="Select a folder on another machine"
        listDirectory={vi.fn(async (): Promise<DirectoryListing> => homeListing)}
        onOpen={vi.fn()}
        onClose={vi.fn()}
        t={echoT}
      />,
    )
    expect(screen.getByRole('dialog', { name: 'Select a folder on another machine' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Select a folder on another machine' })).toBeTruthy()
    expect(screen.queryByText('browser.title')).toBeNull()
    // The rest of the dialog keeps this package's copy.
    await waitFor(() => { expect(screen.getByRole<HTMLButtonElement>('button', { name: 'browser.open' }).disabled).toBe(false) })
  })

  it('offers folder creation to a generic owner that supplies the create call', async () => {
    render(
      <DirectoryBrowserDialog
        open
        busy={false}
        listDirectory={vi.fn(async (): Promise<DirectoryListing> => homeListing)}
        createDirectory={vi.fn(async (path: string, name: string) => `${path}/${name}`)}
        onOpen={vi.fn()}
        onClose={vi.fn()}
        t={templateT}
      />,
    )
    const newFolder = screen.getByRole('button', { name: 'browser.newFolder' })
    await waitFor(() => { expect((newFolder as HTMLButtonElement).disabled).toBe(false) })
    fireEvent.click(newFolder)
    expect(screen.getByText('browser.createIn:browser.home')).toBeTruthy()
  })
})

describe('directory-picker-browse node half', () => {
  it('the node apply is an inert loader seat', () => {
    expect(() => { nodeApply() }).not.toThrow()
  })
})
