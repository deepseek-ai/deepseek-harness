// @vitest-environment jsdom
/** Document extension registration and dispatch through the production Sidebar and Slot renderer. */
import { contextMenuHook, syncedConfig } from '@deepseek-ai/dsh-client-test-runtime'
import { byteResult, unservedConfigForms } from './fixtures.client.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { absoluteFileAddress, sessionFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import { apply as resourcesApply, inject as resourcesInject } from '@deepseek-ai/dsh-client-resources/src/client/index.ts'
import { apply as sidebarApply, inject as sidebarInject } from '@deepseek-ai/dsh-client-ui-sidebar-right/src/client/index.ts'
import { apply, inject } from '../src/client/index.ts'
import type { DocumentPreviewProps } from '../src/client/document/contract.ts'
import type { DocumentLoadMode } from '../src/client/document/registry.ts'
import type { WorkspaceFilesReadRemote } from '../src/client/rpc.ts'
import { CODE_BODY_ID } from '../src/client/code/index.ts'
import type { CodeViewerProps } from '@deepseek-ai/dsh-client-ui-code-viewer/client'

const SESSION = 'documents' as SessionId
const SHORTCUT_CATALOG: readonly never[] = []
let runtime: SlotTestRuntime | undefined
let animations: PropertyDescriptor | undefined

beforeEach(() => {
  animations = Object.getOwnPropertyDescriptor(Element.prototype, 'getAnimations')
  Object.defineProperty(Element.prototype, 'getAnimations', { configurable: true, value: () => [] })
})

afterEach(async () => {
  try {
    await runtime?.dispose()
    runtime = undefined
  } finally {
    if (animations === undefined) Reflect.deleteProperty(Element.prototype, 'getAnimations')
    else Object.defineProperty(Element.prototype, 'getAnimations', animations)
  }
})

async function boot() {
  const rt = await SlotTestRuntime.create()
  rt.ctx.provide('fileDrag', { actions: { prepare: async () => ({ start: () => true, release: () => {} }), reportFailure: () => {} }, read: () => undefined } satisfies import('@deepseek-ai/cordis').Context['fileDrag'])
  runtime = rt
  rt.ctx.provide('contextMenus', { register: () => () => {}, open: vi.fn(), active: createSnapshotStore(null) } as never)
  rt.slots.provideRoot({ props: {
    useContextMenu: contextMenuHook((target, point) => { rt.ctx.contextMenus.open(target, point) }),
  } })
  rt.ctx.provide('configForms', unservedConfigForms())
  rt.ctx.provide('layout', { openRightbar: vi.fn(), closeRightbar: vi.fn(), panelInfo: rt.panelInfo } as never)
  rt.ctx.provide('shortcuts', { register: () => () => {}, catalog: { getSnapshot: () => SHORTCUT_CATALOG, subscribe: () => () => {} } } as never)
  const locale = new LocaleRuntime(rt.ctx)
  rt.ctx.provide('locale', locale)
  rt.slots.installLocale(locale)
  await rt.declare({
    rightbar: { kind: 'single', scope: 'root' },
    'conversation.session.header.corner': { kind: 'single', scope: 'session' },
  })
  await rt.sessions.add({ id: SESSION })
  await rt.sessions.retainFor(rt.ctx, SESSION, { source: 'mainView', facets: { conversation: true } }).ready
  await rt.mount({ inject: [...resourcesInject], apply: resourcesApply })
  const read = vi.fn<WorkspaceFilesReadRemote['workspaceFiles']['read']>().mockImplementation(async (_sessionId, _path, range) => ({
    ok: true,
    value: { absolutePath: '/host/notes', version: 'v1', bytes: 18, offset: range.offset ?? 1, text: range.offset === 3 ? 'third' : 'first\nsecond', lines: range.offset === 3 ? 1 : 2, eof: range.offset === 3 },
  }))
  const bytes = vi.fn(async () => byteResult(new TextEncoder().encode('all')))
  rt.remote.provideNamespaces({ workspaceFiles: { read, readBytes: bytes } })
  rt.ctx.effect(() => rt.ctx.resources.register({
    protocol: 'file',
    open: async function* (_address, { signal }) {
      if (!signal.aborted) yield { ok: true as const, value: { absolutePath: '/host/notes', version: 'v1', bytes: 18 } }
    },
  }))
  await rt.mount({ inject: [...sidebarInject], apply: sidebarApply })
  await rt.mount({ inject: [...inject], apply }, syncedConfig({}))
  const findShortcut = createSnapshotStore(undefined, { flush: 'sync' })
  const colorScheme = createSnapshotStore<'light' | 'dark'>('light', { flush: 'sync' })
  rt.ctx.effect(() => rt.ctx.slots.registerFactory({
    name: 'code.viewer', scope: 'root', locale: 'codeViewer',
    inject: () => ({
      registerEditor: () => () => {}, retainEditor: () => {}, adoptEditor: () => undefined,
      hooks: { findShortcut, saveShortcut: findShortcut, colorScheme },
    }),
  }, ({ code }: CodeViewerProps) => <div data-code-content>{code}</div>))
  const view = rt.renderSlot('rightbar', { width: 600, viewportWidth: 1440, canShow: true })
  const open = (name: string): void => {
    act(() => { rt.ctx.sidebarRight.openResource('dsh-resource://file/session/documents/' + name) })
  }
  const register = (id: string, loading: DocumentLoadMode, priority: 'builtin' | 'extension') => rt.ctx.effect(() => {
    const removeDefinition = rt.ctx.documentPreviews.register({ id, extensions: ['md'], priority, title: () => id, loading, wrap: loading === 'text-pages' })
    const removeBody = rt.slots.inject('sidebar.right.tab.document', () => rt.slots.register(
      { name: 'sidebar.right.tab.document', key: id },
      (props: DocumentPreviewProps) => {
        const { tab } = props.useTabInfo()
        const resource = props.useResource<'file'>(props.resourceAddress)
        expect(resource).not.toHaveProperty('operations')
        expect('ctx' in props).toBe(false)
        expect('useDocumentPreview' in props).toBe(false)
        const { content } = props
        let output: string | number = 'renderer'
        if (content.kind === 'text') output = content.text
        else if (content.kind === 'bytes') output = content.data.size
        return (
          <div
            data-renderer={id} data-renderer-tab={tab.id}
            data-renderer-path={resource.value?.absolutePath} data-renderer-version={resource.value?.version}
          >
            {output}
          </div>
        )
      },
    ))
    return () => { removeBody(); removeDefinition() }
  })
  return { rt, view, open, register, read, bytes }
}

describe('document extension seat', () => {
  it.each(['notes.unknown', '/other/notes.unknown', 'C:/other/notes.unknown', '//host/share/notes.unknown'])(
    'reads %s through its addressed Session rather than the mounted Tab Session',
    async (path) => {
      const h = await boot()
      act(() => { h.rt.ctx.sidebarRight.openResource(sessionFileAddress('address-session', path)) })
      await waitFor(() => { expect(h.view.container.querySelector('[data-code-content]')?.textContent).toBe('first\nsecond') })
      expect(h.read.mock.calls).toEqual([
        ['address-session', { path }, { offset: 1 }, expect.any(AbortSignal)],
      ])
      expect(h.bytes).not.toHaveBeenCalled()
    },
  )

  it('offers exactly Markdown and Code for a Markdown file', async () => {
    const h = await boot()
    h.open('notes.md')
    const picker = await waitFor(() => {
      const button = h.view.container.querySelector('[data-document-viewer-menu]')
      expect(button?.textContent).toBe('Markdown')
      return button!
    })
    fireEvent.click(picker)
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Markdown', 'Code'])
  })

  it('rejects an unscoped absolute address through candidates before mounting a reader', async () => {
    const h = await boot()
    const address = absoluteFileAddress('/other/notes.unknown')
    expect(h.rt.ctx.sidebarRightTabs.candidates(address)).toEqual([])
    expect(() => {
      act(() => { h.rt.ctx.sidebarRight.openResource(address) })
    }).toThrow('no registered tab type claims')
    expect(() => {
      act(() => { h.rt.ctx.sidebarRight.openResource(address, { kind: 'text' }) })
    }).toThrow('tab type "text" refuses')
    expect(h.read).not.toHaveBeenCalled()
    expect(h.bytes).not.toHaveBeenCalled()
    expect(h.view.container.querySelector('[data-textpreview-state]')).toBeNull()
  })

  it.each(['notes.unknown', 'a.txt', 'server.log', 'README', 'app.ts'])('pages %s in the code viewer without a picker', async (path) => {
    const h = await boot()
    h.open(path)
    await waitFor(() => { expect(h.view.container.querySelector('[data-code-content]')?.textContent).toBe('first\nsecond') })
    expect(h.view.container.querySelector('[data-document-preview]')?.getAttribute('data-document-preview')).toBe(CODE_BODY_ID)
    expect(h.view.container.querySelector('[data-document-viewer-menu]')).toBeNull()
    const body = h.view.container.querySelector<HTMLElement>('[data-textpreview-body]')!
    Object.defineProperties(body, { clientHeight: { configurable: true, value: 100 }, scrollHeight: { configurable: true, value: 200 } })
    fireEvent.scroll(body, { target: { scrollTop: 100 } })
    await waitFor(() => { expect(h.view.container.querySelector('[data-code-content]')?.textContent).toBe('first\nsecond\nthird') })
    expect(h.read.mock.calls.map(([_sessionId, _path, range]) => range.offset)).toEqual([1, 3])
  })

  it('defaults to an extension, switches implementations without changing tabs, and restores a builtin on removal', async () => {
    const h = await boot()
    await act(async () => {
      h.register('builtin-reader', 'text-pages', 'builtin')
      h.register('extension-reader', 'bytes-complete', 'extension')
    })
    h.open('notes.md')
    await waitFor(() => {
      const body = h.view.container.querySelector('[data-renderer="extension-reader"]')
      expect(body?.textContent).toBe('3')
      expect(body?.getAttribute('data-renderer-path')).toBe('/host/notes')
      expect(body?.getAttribute('data-renderer-version')).toBe('v1')
    })
    const tab = h.view.container.querySelector('[data-renderer-tab]')?.getAttribute('data-renderer-tab')
    expect(h.read).not.toHaveBeenCalled()
    expect(h.bytes).toHaveBeenCalledOnce()
    fireEvent.click(h.view.container.querySelector('[data-document-viewer-menu]')!)
    fireEvent.click(screen.getByRole('menuitem', { name: 'builtin-reader' }))
    await waitFor(() => { expect(h.view.container.querySelector('[data-renderer="builtin-reader"]')?.textContent).toBe('first\nsecond') })
    expect(h.view.container.querySelector('[data-renderer-tab]')?.getAttribute('data-renderer-tab')).toBe(tab)
    await act(async () => { h.register('later-reader', 'text-pages', 'extension') })
    expect(h.view.container.querySelector('[data-renderer="builtin-reader"]')).not.toBeNull()
  })

  it('returns to the matching builtin when the selected implementation is unregistered', async () => {
    const h = await boot()
    let remove: ReturnType<typeof h.register> | undefined
    await act(async () => {
      h.register('builtin-reader', 'text-pages', 'builtin')
      remove = h.register('extension-reader', 'text-pages', 'extension')
    })
    h.open('notes.md')
    await waitFor(() => {
      expect(h.view.container.querySelector('[data-renderer="extension-reader"]')?.getAttribute('data-renderer-version')).toBe('v1')
    })
    await act(async () => { await remove!() })
    await waitFor(() => { expect(h.view.container.querySelector('[data-document-markdown]')).not.toBeNull() })
    expect(h.read).toHaveBeenCalledOnce()
  })
})
