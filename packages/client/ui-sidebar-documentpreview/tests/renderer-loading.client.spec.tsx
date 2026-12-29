// @vitest-environment jsdom
/** Renderer-owned loads retain displayed versions and retire work on reload, replacement, and close. */
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { makeTranslate, RemoteError, responsiveHooks } from '@deepseek-ai/dsh-client-test-runtime'
import type { OwnerOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { OfficeKitGeneration } from '@deepseek-ai/dsh-office-kit/types'
import type { DocumentPreviewDefinition } from '../src/client/document/registry.ts'
import type { DocumentContent } from '../src/client/document/contract.ts'
import { TextPreview, type TextPreviewProps } from '../src/client/TextPreview.tsx'
import { OfficeFontAction, type OfficeFontActionProps } from '../src/client/office/OfficeFontAction.tsx'
import { OfficeBody, type OfficeBodyProps } from '../src/client/office/OfficeBody.tsx'
import { officeFace } from '../src/client/office/face.ts'
import { createOfficeStore, type OfficeState } from '../src/client/office/store.ts'
import type { ReadOfficeDocument } from '../src/client/office/cache.ts'
import { en } from '../src/client/office/locales.ts'
import { harness, ABSOLUTE_PATH, ADDRESS, TAB_ID, SESSION, settle } from './fixtures.client.ts'

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('lets a non-Office renderer load content, report its version, and reload through the shared toolbar', async () => {
  const h = harness()
  const custom: DocumentPreviewDefinition = {
    id: 'custom-viewer', extensions: ['md'], binaryExtensions: ['md'], title: () => 'Custom', loading: 'renderer',
  }
  const initialRead = Promise.withResolvers<{ text: string; version: string }>()
  const reloadedRead = Promise.withResolvers<{ text: string; version: string }>()
  const read = vi.fn<(signal: AbortSignal) => Promise<{ text: string; version: string }>>()
    .mockReturnValueOnce(initialRead.promise)
    .mockReturnValueOnce(reloadedRead.promise)
  function CustomBody({ content }: { content: DocumentContent }) {
    const [file, setFile] = useState<{ text: string; version: string; revision: number }>()
    const request = content.kind === 'renderer' ? content : undefined
    const revision = request?.revision
    const displayed = file?.revision === revision ? file : undefined
    useEffect(() => {
      if (revision === undefined) return
      const controller = new AbortController()
      void read(controller.signal).then((file) => {
        if (controller.signal.aborted) return
        setFile({ ...file, revision })
      })
      return () => { controller.abort() }
    }, [revision])
    useEffect(() => { if (displayed !== undefined) request?.loaded(displayed.version) }, [displayed, request?.loaded])
    return <p>{displayed?.text ?? 'Loading custom content'}</p>
  }
  const renderSlot: TextPreviewProps['renderSlot'] = (name: string, input: unknown) => {
    if (name !== 'sidebar.right.tab.document') return null
    const owner = input as OwnerOf<'sidebar.right.tab.document'>
    return <CustomBody content={owner.content} />
  }
  const useDocumentPreviews: TextPreviewProps['useDocumentPreviews'] = selector => selector([custom])
  const view = render(<TextPreview {...h.props()} renderSlot={renderSlot} useDocumentPreviews={useDocumentPreviews} />)
  expect(read).toHaveBeenCalledTimes(1)
  expect(screen.getByText('Loading custom content')).toBeTruthy()
  expect(h.instance.getSnapshot().byTab[TAB_ID]?.version).toBeUndefined()
  // Resolving inside act waits for the DOM commit and the version-reporting effect.
  await act(async () => { initialRead.resolve({ text: 'Custom content v1', version: 'v1' }) })
  expect(screen.getByText('Custom content v1')).toBeTruthy()
  expect(h.instance.getSnapshot().byTab[TAB_ID]?.version).toBe('v1')
  act(() => { h.instance.actions.toggledAutoRefresh(TAB_ID) })
  h.setVersion('v2')
  view.rerender(<TextPreview {...h.props()} renderSlot={renderSlot} useDocumentPreviews={useDocumentPreviews} />)
  expect(screen.getByText('changed')).toBeTruthy()
  expect(read).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'reloadNow' }))
  expect(screen.getByText('Loading custom content')).toBeTruthy()
  await act(async () => { reloadedRead.resolve({ text: 'Custom content v2', version: 'v2' }) })
  expect(screen.getByText('Custom content v2')).toBeTruthy()
  expect(read).toHaveBeenCalledTimes(2)
  expect(h.instance.getSnapshot().byTab[TAB_ID]?.version).toBe('v2')
  expect(screen.queryByText('changed')).toBeNull()
  expect(h.read).not.toHaveBeenCalled()
  expect(h.bytes).not.toHaveBeenCalled()
  expect(h.instance.getSnapshot().byTab[TAB_ID]?.complete).toBeUndefined()
})

const definition: DocumentPreviewDefinition = {
  id: 'office', extensions: ['md'], binaryExtensions: ['md'], title: () => 'Office', loading: 'renderer',
}
type Result = Awaited<ReturnType<ReadOfficeDocument>>
const result = (version = 'v1', missingFonts: readonly string[] = []): Result => ({ ok: true, value: {
  absolutePath: ABSOLUTE_PATH, version, data: new File([version], `PDF ${version}`),
  offset: 0, eof: true, missingFonts, generation: 'engine' as OfficeKitGeneration,
} })

type NativeOwner = OwnerOf<'sidebar.right.tab.document.office.native'>

function setup(fileName?: string, native?: (owner: NativeOwner) => ReactNode) {
  const h = harness()
  const tab = { visible: true }
  const office = createOfficeStore().create()
  const pending: { signal: AbortSignal; deferred: ReturnType<typeof Promise.withResolvers<Result>> }[] = []
  const read = vi.fn<ReadOfficeDocument>().mockImplementation((_file, signal) => {
    const deferred = Promise.withResolvers<Result>()
    pending.push({ signal, deferred })
    return deferred.promise
  })
  const retained = new Set<AbortSignal>()
  const retainTab: OfficeBodyProps['retainTab'] = (tab, signal) => {
    if (retained.has(signal)) return
    retained.add(signal)
    signal.addEventListener('abort', () => { office.actions.forget(tab) }, { once: true })
  }
  const subscribe = (listener: () => void) => office.subscribe(listener)
  const snapshot = () => office.getSnapshot()
  function useOffice<T>(selector: (state: OfficeState) => T): T {
    return selector(useSyncExternalStore(subscribe, snapshot))
  }
  const injected = officeFace(read, error => error.message)(SESSION, office.actions)
  let request: Extract<DocumentContent, { kind: 'renderer' }> | undefined
  const slots: TextPreviewProps['renderSlot'] = (key: string, input: unknown, options?: { hookContext?: unknown }) => {
    if (key === 'sidebar.right.tab.document.action') {
      return <OfficeFontAction {...{ ...input as OwnerOf<'sidebar.right.tab.document.action'>, useTabInfo: options?.hookContext, useStore: useOffice,
        actions: office.actions, t: makeTranslate(en), renderSlot: () => null, ...responsiveHooks() } as OfficeFontActionProps} />
    }
    if (key !== 'sidebar.right.tab.document') return null
    const owner = input as OwnerOf<'sidebar.right.tab.document'>
    if (owner.content.kind !== 'renderer') return <p>Raw bytes</p>
    request = owner.content
    // The component fixture supplies the standard seats used by Office; the real slot binding is exercised by the browser scenario.
    const props = { ...h.props(), ...owner,
      resourceAddress: fileName === undefined ? owner.resourceAddress : `dsh-resource://file/session/s1/${fileName}`,
      useTabInfo: () => {
        const info = (options?.hookContext as OfficeBodyProps['useTabInfo'])()
        return { ...info, tab: { ...info.tab, visible: tab.visible } }
      },
      useStore: useOffice, actions: office.actions, ...injected, retainTab,
      t: makeTranslate(en), renderSlot: (name: string, child: { content: DocumentContent }, options?: { fallback?: ReactNode }) => {
        if (name === 'sidebar.right.tab.document.office.native') return native?.(child as NativeOwner) ?? options?.fallback
        const { content } = child
        const label = content.kind === 'bytes' && content.data instanceof File ? content.data.name : ''
        return <p data-test-pdf data-fallback={name.endsWith('.spreadsheet') ? 'spreadsheet' : 'pdf'}>{label}</p>
      },
    } as OfficeBodyProps
    return <OfficeBody {...props} />
  }
  function View({ renderer = true, implementation = definition.id }: { renderer?: boolean; implementation?: string }) {
    return <TextPreview {...h.props()} renderSlot={slots}
      useDocumentPreviews={selector => selector([renderer ? { ...definition, id: implementation } : { ...definition, id: 'raw', loading: 'bytes-complete' }])} />
  }
  onTestFinished(async () => {
    h.controller.abort()
    for (const { deferred } of pending) deferred.resolve(result())
    await Promise.allSettled(pending.map(item => item.deferred.promise))
  })
  return { h, office, pending, read, View, tab, request: () => request! }
}

it('retains renderer content across remounts and waits for reload when automatic refresh is paused', async () => {
  const h = setup()
  let mounted = render(<h.View />)
  expect(screen.getByRole('status').getAttribute('aria-label')).toBe(en.loading)
  expect(h.h.bytes).not.toHaveBeenCalled()
  await act(async () => { h.pending[0]!.deferred.resolve(result()) })
  expect(screen.getByText('PDF v1')).toBeTruthy()
  expect(h.h.instance.getSnapshot().byTab[TAB_ID]?.version).toBe('v1')
  expect(h.h.instance.getSnapshot().byTab[TAB_ID]?.complete).toBeUndefined()
  mounted.unmount()
  mounted = render(<h.View />)
  expect(screen.getByText('PDF v1')).toBeTruthy()
  expect(h.read).toHaveBeenCalledTimes(1)
  act(() => { h.h.instance.actions.toggledAutoRefresh(TAB_ID) })
  h.h.setVersion('v2')
  mounted.rerender(<h.View />)
  expect(screen.getByText('changed')).toBeTruthy()
  expect(h.read).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'reloadNow' }))
  expect(h.read).toHaveBeenCalledTimes(2)
  await act(async () => { h.pending[1]!.deferred.resolve(result('v2')) })
  expect(screen.queryByText('changed')).toBeNull()
  expect(screen.getByText('PDF v2')).toBeTruthy()
})

it('aborts a superseded load and rejects its late bytes and version report', async () => {
  const h = setup()
  render(<h.View />)
  const previous = h.request()
  fireEvent.click(screen.getByRole('button', { name: 'reload' }))
  expect(h.pending[0]!.signal.aborted).toBe(true)
  act(() => { previous.failed() })
  expect(h.h.instance.getSnapshot().byTab[TAB_ID]?.loading).toBe(true)
  await act(async () => { h.pending[1]!.deferred.resolve(result('v2')) })
  await act(async () => { h.pending[0]!.deferred.resolve(result('v1')); previous.loaded('v1') })
  expect(screen.getByText('PDF v2')).toBeTruthy()
  expect(h.h.instance.getSnapshot().byTab[TAB_ID]?.version).toBe('v2')
})

it.each(['declared', 'exception'] as const)('automatically retries a %s conversion failure only after another file change', async (kind) => {
  const h = setup()
  render(<h.View />)
  await act(async () => {
    if (kind === 'declared') h.pending[0]!.deferred.resolve({
      ok: false, error: new RemoteError('document-render/failed', 'Conversion failed', { reason: 'failed' }),
    })
    else h.pending[0]!.deferred.reject(new Error('Conversion failed'))
  })
  expect(screen.getByText('Conversion failed')).toBeTruthy()
  expect(h.h.instance.getSnapshot().byTab[TAB_ID]?.loading).toBe(false)
  expect(h.read).toHaveBeenCalledTimes(1)
  act(() => {
    h.h.setVersion('v2')
    h.h.instance.actions.resourceChanged(TAB_ID)
  })
  expect(h.read).toHaveBeenCalledTimes(2)
  await act(async () => { h.pending[1]!.deferred.resolve(result('v2')) })
  expect(screen.getByText('PDF v2')).toBeTruthy()
  expect(h.h.instance.getSnapshot().byTab[TAB_ID]?.loading).toBe(false)
})

it.each(['replace', 'close', 'hide'] as const)('retires pending conversion on %s and ignores a late rejection', async (transition) => {
  const h = setup()
  h.h.bytes.mockResolvedValue({ ok: true, value: { absolutePath: ABSOLUTE_PATH, version: 'v1', offset: 0, eof: true, data: new Blob() } })
  const mounted = render(<h.View />)
  const previous = h.request()
  if (transition === 'replace') mounted.rerender(<h.View renderer={false} />)
  else if (transition === 'close') act(() => { h.h.controller.abort() })
  else mounted.unmount()
  if (transition !== 'hide') act(() => { previous.failed() })
  expect(h.pending[0]!.signal.aborted).toBe(true)
  await act(async () => { h.pending[0]!.deferred.reject(new Error('late error')) })
  if (transition === 'close') {
    expect(h.office.getSnapshot().byTab[TAB_ID]).toBeUndefined()
    expect(h.h.instance.getSnapshot().byTab[TAB_ID]).toBeUndefined()
  } else expect(h.office.getSnapshot().byTab[TAB_ID]?.failure).toBeUndefined()
  if (transition === 'replace') {
    await settle()
    expect(screen.getByText('Raw bytes')).toBeTruthy()
  }
})

it.each(['declared', 'exception', 'foreign'] as const)('shows %s conversion failures and retries only while the resource is available', async (kind) => {
  const h = setup()
  const mounted = render(<h.View />)
  await act(async () => {
    if (kind === 'declared') h.pending[0]!.deferred.resolve({ ok: false, error: new RemoteError('workspace-file/not-found', 'Missing file', { path: ABSOLUTE_PATH }) })
    else h.pending[0]!.deferred.reject(kind === 'exception' ? new Error('Conversion failed') : 'Conversion failed')
  })
  expect(screen.getByText(kind === 'declared' ? 'Missing file' : 'Conversion failed')).toBeTruthy()
  const resource = h.h.useResource()
  h.h.useResource.mockReturnValue({ status: 'none', value: undefined, failure: undefined })
  mounted.rerender(<h.View />)
  fireEvent.click(screen.getByRole('button', { name: en.retry }))
  expect(h.read).toHaveBeenCalledTimes(1)
  expect(screen.getByText(kind === 'declared' ? 'Missing file' : 'Conversion failed')).toBeTruthy()
  h.h.useResource.mockReturnValue(resource)
  mounted.rerender(<h.View />)
  fireEvent.click(screen.getByRole('button', { name: en.retry }))
  expect(h.read).toHaveBeenCalledTimes(2)
  await act(async () => { h.pending[1]!.deferred.resolve(result()) })
  expect(screen.getByText('PDF v1')).toBeTruthy()
  expect(h.h.bytes).not.toHaveBeenCalled()
})

it('starts no conversion when a body receives ordinary shared content', () => {
  const h = setup()
  const props = { ...h.h.props(), content: { kind: 'bytes', data: new Blob() },
    resourceAddress: ADDRESS, wrap: false, scrollportRef: vi.fn(),
    addResource: vi.fn(), setResources: vi.fn(),
    renderSlot: (_name: string, _owner: unknown, options?: { fallback?: ReactNode }) => options?.fallback,
    useStore: () => undefined, actions: h.office.actions, load: vi.fn(), retainTab: vi.fn(), t: makeTranslate(en),
  } as OfficeBodyProps
  const view = render(<OfficeBody {...props} />)
  expect(view.container.childElementCount).toBe(0)
  expect(h.read).not.toHaveBeenCalled()
})

it('shows the current revision’s missing fonts in the toolbar and clears stale details during reload', async () => {
  const h = setup()
  const view = render(<h.View />)
  expect(screen.queryByRole('button', { name: /Missing fonts:/ })).toBeNull()
  await act(async () => { h.pending[0]!.deferred.resolve(result('v1', ['Missing Serif'])) })
  const warning = screen.getByRole('button', { name: 'Missing fonts: 1. Click to view.' })
  fireEvent.click(warning)
  expect(screen.getByRole('dialog').textContent).toContain('Missing Serif')
  fireEvent.click(screen.getByRole('button', { name: 'reload' }))
  expect(screen.queryByRole('button', { name: /Missing fonts:/ })).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
  await act(async () => { h.pending[1]!.deferred.resolve(result('v2', ['Missing Sans'])) })
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Missing fonts: 1. Click to view.' }))
  expect(screen.getByRole('dialog').textContent).toContain('Missing Sans')
  expect(screen.getByRole('dialog').textContent).not.toContain('Missing Serif')
  h.h.bytes.mockResolvedValue({ ok: true, value: { absolutePath: ABSOLUTE_PATH, version: 'v1', offset: 0, eof: true, data: new Blob() } })
  view.rerender(<h.View renderer={false} />)
  await settle()
  expect(screen.queryByRole('button', { name: /Missing fonts:/ })).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('isolates a replacement implementation with the same renderer-owned loading mode', async () => {
  const h = setup()
  const view = render(<h.View />)
  const previous = h.request()
  view.rerender(<h.View implementation="alternative" />)
  expect(h.pending[0]!.signal.aborted).toBe(true)
  expect(h.pending).toHaveLength(2)
  await act(async () => { h.pending[1]!.deferred.resolve(result('v2')) })
  await act(async () => { h.pending[0]!.deferred.resolve(result('v1')); previous.loaded('v1') })
  expect(screen.getByText('PDF v2')).toBeTruthy()
  expect(h.h.instance.getSnapshot().byTab[TAB_ID]?.contentRendererId).toBe('alternative')
  expect(h.h.instance.getSnapshot().byTab[TAB_ID]?.version).toBe('v2')
})

it('starts no conversion or store write for an already closed request', () => {
  const read = vi.fn<ReadOfficeDocument>()
  const store = createOfficeStore().create()
  const face = officeFace(read, error => error.message)(SESSION, store.actions)
  const controller = new AbortController()
  controller.abort()
  const loaded = vi.fn()
  const failed = vi.fn()
  face.load(TAB_ID, 1, { sessionId: SESSION, path: ABSOLUTE_PATH }, controller.signal, loaded, failed)
  expect(read).not.toHaveBeenCalled()
  expect(loaded).not.toHaveBeenCalled()
  expect(failed).not.toHaveBeenCalled()
  expect(store.getSnapshot().byTab[TAB_ID]).toBeUndefined()
})

it('keeps a pending conversion when metadata changes while automatic refresh is paused', async () => {
  const h = setup()
  const view = render(<h.View />)
  act(() => { h.h.instance.actions.toggledAutoRefresh(TAB_ID) })
  h.h.setVersion('v2')
  view.rerender(<h.View />)
  expect(h.read).toHaveBeenCalledTimes(1)
  expect(h.pending[0]!.signal.aborted).toBe(false)
  await act(async () => { h.pending[0]!.deferred.resolve(result('v1')) })
  expect(screen.getByText('PDF v1')).toBeTruthy()
  expect(screen.getByText('changed')).toBeTruthy()
})


it.each(['xlsx', 'docx', 'pptx'])('presents Office-owned %s fallback bytes in the existing format view', async (extension) => {
  const h = setup(`book.${extension}`)
  const view = render(<h.View />)
  expect(h.read).toHaveBeenCalledOnce()
  expect(h.read.mock.calls[0]![0].path).toBe(`book.${extension}`)
  await act(async () => { h.pending[0]!.deferred.resolve(result()) })
  expect(view.container.querySelector('[data-fallback]')?.outerHTML).toMatchSnapshot(extension)
})

function NativeBody({ owner }: { readonly owner: NativeOwner }) {
  const revision = owner.content.kind === 'renderer' ? owner.content.revision : 0
  return <div data-native>Native {revision}
    <button onClick={owner.onNativeUnavailable}>Native failure</button></div>
}

function nativeSetup(extension = 'docx', fileName = `book.${extension}`) {
  const owners: NativeOwner[] = []
  const h = setup(fileName, (owner) => { owners.push(owner); return <NativeBody owner={owner} /> })
  return { ...h, owners }
}

it.each(['docx', 'xlsx', 'pptx'])('renders the native %s preview without starting the format fallback', (extension) => {
  const h = nativeSetup(extension)
  render(<h.View />)
  expect(screen.getByText('Native 1')).toBeTruthy()
  expect(h.read).not.toHaveBeenCalled()
  expect(h.owners.at(-1)!.resourceAddress).toBe(`dsh-resource://file/session/s1/book.${extension}`)
})

it.each([
  ['an encoded file name', 'report%20v1.docx', true],
  ['an address query and hash', 'report.docx?view=preview#page-1', true],
  ['a query naming a supported extension', 'report.doc?as=.docx', false],
])('selects native rendering for %s from the decoded path extension', (_case, fileName, native) => {
  const h = nativeSetup('docx', fileName)
  render(<h.View />)
  expect(h.owners.length > 0).toBe(native)
  expect(h.read).toHaveBeenCalledTimes(native ? 0 : 1)
})

it('replaces an unavailable native preview with the format fallback and keeps it for the same revision', async () => {
  const h = nativeSetup()
  const view = render(<h.View />)
  fireEvent.click(screen.getByRole('button', { name: 'Native failure' }))
  expect(screen.queryByText('Native 1')).toBeNull()
  expect(h.read).toHaveBeenCalledOnce()
  await act(async () => { h.pending[0]!.deferred.resolve(result()) })
  expect(screen.getByText('PDF v1')).toBeTruthy()
  const rendered = h.owners.length
  view.rerender(<h.View />)
  expect(h.owners).toHaveLength(rendered)
  expect(screen.getByText('PDF v1')).toBeTruthy()
})

it('keeps one stable native unavailability callback per tab and revision', () => {
  const h = nativeSetup()
  const view = render(<h.View />)
  view.rerender(<h.View />)
  expect(h.owners.length).toBeGreaterThan(1)
  expect(new Set(h.owners.map(owner => owner.onNativeUnavailable)).size).toBe(1)
})

it.each(['reload', 'file change'] as const)('attempts native rendering again after %s', async (trigger) => {
  const h = nativeSetup()
  render(<h.View />)
  fireEvent.click(screen.getByRole('button', { name: 'Native failure' }))
  await act(async () => { h.pending[0]!.deferred.resolve(result()) })
  expect(screen.getByText('PDF v1')).toBeTruthy()
  if (trigger === 'reload') fireEvent.click(screen.getByRole('button', { name: 'reload' }))
  else act(() => { h.h.setVersion('v2'); h.h.instance.actions.resourceChanged(TAB_ID) })
  expect(screen.getByText('Native 2')).toBeTruthy()
  expect(screen.queryByText('PDF v1')).toBeNull()
})

it('ignores an unavailability report from a superseded revision', () => {
  const h = nativeSetup()
  render(<h.View />)
  const previous = h.owners.at(-1)!
  fireEvent.click(screen.getByRole('button', { name: 'reload' }))
  expect(screen.getByText('Native 2')).toBeTruthy()
  act(() => { previous.onNativeUnavailable() })
  expect(screen.getByText('Native 2')).toBeTruthy()
  expect(h.read).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Native failure' }))
  act(() => { previous.onNativeUnavailable() })
  expect(screen.queryByText('Native 2')).toBeNull()
  expect(h.read).toHaveBeenCalledOnce()
})

it('keeps native unavailability across a body remount', async () => {
  const h = nativeSetup()
  const mounted = render(<h.View />)
  fireEvent.click(screen.getByRole('button', { name: 'Native failure' }))
  await act(async () => { h.pending[0]!.deferred.resolve(result()) })
  mounted.unmount()
  const rendered = h.owners.length
  render(<h.View />)
  expect(screen.getByText('PDF v1')).toBeTruthy()
  expect(h.owners).toHaveLength(rendered)
})

it.each(['docx', 'xlsx'])('keeps the %s fallback in a mounted hidden tab and reuses it when shown', async (extension) => {
  const h = nativeSetup(extension)
  h.tab.visible = false
  const view = render(<h.View />)
  fireEvent.click(screen.getByRole('button', { name: 'Native failure' }))
  expect(screen.queryByText('Native 1')).toBeNull()
  expect(h.read).toHaveBeenCalledOnce()
  await act(async () => { h.pending[0]!.deferred.resolve(result()) })
  const fallback = view.container.querySelector('[data-fallback]')
  expect(fallback?.getAttribute('data-fallback')).toBe(extension === 'xlsx' ? 'spreadsheet' : 'pdf')
  h.tab.visible = true
  view.rerender(<h.View />)
  expect(view.container.querySelector('[data-fallback]')).toBe(fallback)
  expect(h.read).toHaveBeenCalledOnce()
})

it('forgets native unavailability when its tab closes and ignores later reports', () => {
  const h = nativeSetup()
  render(<h.View />)
  const owner = h.owners.at(-1)!
  fireEvent.click(screen.getByRole('button', { name: 'Native failure' }))
  expect(h.office.getSnapshot().nativeUnavailable[TAB_ID]).toBe(1)
  act(() => { h.h.controller.abort() })
  expect(h.office.getSnapshot().nativeUnavailable[TAB_ID]).toBeUndefined()
  act(() => { owner.onNativeUnavailable() })
  expect(h.office.getSnapshot().nativeUnavailable[TAB_ID]).toBeUndefined()
})

it.each(['doc', 'ppt', 'xls'])('renders the %s format fallback without offering native rendering', (extension) => {
  const h = nativeSetup(extension)
  render(<h.View />)
  expect(h.owners).toEqual([])
  expect(h.read).toHaveBeenCalledOnce()
})

it('renders the format fallback when no native preview is registered', () => {
  const h = setup('book.docx')
  render(<h.View />)
  expect(h.read).toHaveBeenCalledOnce()
})

it('offers native rendering for ordinary shared content without recording unavailability', () => {
  const h = setup()
  const owners: NativeOwner[] = []
  const props = { ...h.h.props(), content: { kind: 'bytes', data: new Blob() },
    resourceAddress: 'dsh-resource://file/session/s1/book.docx', wrap: false, scrollportRef: vi.fn(),
    addResource: vi.fn(), setResources: vi.fn(),
    renderSlot: (_name: string, owner: NativeOwner) => { owners.push(owner); return <p>Native bytes</p> },
    useStore: (selector: (state: OfficeState) => unknown) => selector(h.office.getSnapshot()),
    actions: h.office.actions, load: vi.fn(), retainTab: vi.fn(), t: makeTranslate(en),
  } as OfficeBodyProps
  render(<OfficeBody {...props} />)
  expect(screen.getByText('Native bytes')).toBeTruthy()
  act(() => { owners[0]!.onNativeUnavailable() })
  expect(h.office.getSnapshot().nativeUnavailable).toEqual({})
})


it.each(['docx', 'pptx', 'xlsx'])('replaces a displayed native %s document after a late failure with its format view', async (extension) => {
  const h = nativeSetup(extension)
  const view = render(<h.View />)
  const owner = h.owners.at(-1)!
  act(() => { if (owner.content.kind === 'renderer') owner.content.loaded('v1') })
  expect(screen.getByText('Native 1')).toBeTruthy()
  expect(h.h.instance.getSnapshot().byTab[TAB_ID]?.version).toBe('v1')
  act(() => { owner.onNativeUnavailable(); owner.onNativeUnavailable() })
  expect(screen.queryByText('Native 1')).toBeNull()
  expect(h.read).toHaveBeenCalledOnce()
  await act(async () => { h.pending[0]!.deferred.resolve(result()) })
  expect(view.container.querySelector('[data-fallback]')?.getAttribute('data-fallback'))
    .toBe(extension === 'xlsx' ? 'spreadsheet' : 'pdf')
  expect(screen.getByText('PDF v1')).toBeTruthy()
})
