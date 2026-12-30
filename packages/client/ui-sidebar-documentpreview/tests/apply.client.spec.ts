// @vitest-environment jsdom
/**
 * The plugin's registrations, and their removal when the plugin goes.
 *
 * The registry is real, because "registered" means what it says a type is; the
 * slot, locale, and Remote faces are recorders, because what matters here is
 * what was handed to them — one body seat under the type's kind with its store
 * and face — and that every registration is gone after dispose, which is what
 * makes a reload safe.
 */
import type { ClientRemote } from '@deepseek-ai/dsh-api-remotes/client'
import { RemoteError, syncedConfig } from '@deepseek-ai/dsh-client-test-runtime'
import type { SyncedConfigValues } from '@deepseek-ai/dsh-client-config/types'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { SidebarRightCloseHandler } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { SidebarRightTabRegistry } from '@deepseek-ai/dsh-client-ui-sidebar-right/src/client/tab-registry.ts'
import { TabDomain } from '@deepseek-ai/dsh-client-ui-sidebar-right/src/client/tab-domain.ts'
import { TEXTPREVIEW_ID, TEXTPREVIEW_KIND } from '../src/client/definition.ts'
import { apply, inject } from '../src/client/index.ts'
import { OfficeFontAction } from '../src/client/office/OfficeFontAction.tsx'
import { OfficeBody } from '../src/client/office/OfficeBody.tsx'
import { SummaryPreview, SummaryTitle } from '../src/client/SummaryPreview.tsx'
import { TextPreview } from '../src/client/TextPreview.tsx'
import { TextTitle } from '../src/client/TextTitle.tsx'
import { MarkdownBody } from '../src/client/markdown/MarkdownBody.tsx'
import { MARKDOWN_BODY_ID } from '../src/client/markdown/index.ts'
import { HtmlBody } from '../src/client/html/HtmlBody.tsx'
import { HTML_BODY_ID } from '../src/client/html/index.ts'
import { ImageBody } from '../src/client/image/ImageBody.tsx'
import { IMAGE_BODY_ID } from '../src/client/image/index.ts'
import { LazyPdfBody } from '../src/client/pdf/LazyPdfBody.tsx'
import { PdfPageNoticeAction } from '../src/client/pdf/PageNotice.tsx'
import { LazyExcelBody } from '../src/client/excel/LazyExcelBody.tsx'
import { PDF_BODY_ID } from '../src/client/pdf/index.ts'
import { CodeBody } from '../src/client/code/CodeBody.tsx'
import { en, ja, zh, es, fr, de, ru, pt } from '../src/client/locales.ts'
import type { textFace } from '../src/client/face.ts'
import type { TextPreviewInjected } from '../src/client/TextPreview.tsx'
import type { TabRecord } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TextStore } from '../src/client/store.ts'
import { EXCEL_DEFAULTS, OFFICE_DEFAULTS } from '../src/defaults.ts'
import type { DocumentPreviewConfig } from '../src/types.ts'
import {
  ADDRESS, FILE, SESSION, TAB_ID, byteResult, complete, createResources, page, stat as answered, unservedConfigForms,
} from './fixtures.client.ts'

interface Recorded {
  name: string
  key: string
  locale?: string
  store?: unknown
  inject?: unknown
  component: unknown
  children?: Record<string, unknown>
}

async function boot(values: SyncedConfigValues = { office: OFFICE_DEFAULTS, excel: EXCEL_DEFAULTS }) {
  const ctx = new Context()
  ctx.provide('fileDrag', { actions: { prepare: async () => ({ start: () => true, release: () => {} }), reportFailure: () => {} }, read: () => undefined } satisfies import('@deepseek-ai/cordis').Context['fileDrag'])
  ctx.provide('contextMenus', { open: vi.fn() } as never)
  ctx.provide('resources', createResources())
  ctx.provide('configForms', unservedConfigForms())
  const tabs = new SidebarRightTabRegistry(ctx)
  const registered: Recorded[] = []
  const slots = {
    inject: vi.fn((_name: string, register: () => () => void) => register()),
    register: vi.fn((options: Omit<Recorded, 'component'>, component: unknown) => {
      const entry: Recorded = { ...options, component }
      registered.push(entry)
      return () => { registered.splice(registered.indexOf(entry), 1) }
    }),
  }
  const dictionaries = new Map<string, unknown>()
  const locale = {
    bind: () => (key: string) => key,
    register: vi.fn((ns: string, dicts: unknown) => {
      dictionaries.set(ns, dicts)
      return () => { dictionaries.delete(ns) }
    }),
  }
  const read = vi.fn().mockResolvedValue(page(1, ['first'], true))
  const readBytes = vi.fn<ClientRemote['workspaceFiles']['readBytes']>(async () => byteResult())
  const writeBytes = vi.fn<ClientRemote['workspaceFiles']['writeBytes']>(async () => answered('v2'))
  const stat = vi.fn<ClientRemote['workspaceFiles']['stat']>(async () => answered('v3'))
  const closeHandlers = new Map<string, SidebarRightCloseHandler>()
  const focus = vi.fn()
  // Closing asks the registered handler again, as the real controller does.
  const closed = vi.fn()
  const closeIn = vi.fn((sessionId: SessionId, tabId: TabRecord['id']) => {
    if (closeHandlers.get(TEXTPREVIEW_KIND)?.(sessionId, { id: tabId } as TabRecord) !== false) closed(sessionId, tabId)
  })
  const tabDomain = new TabDomain({ openResourceIn: vi.fn(), openTabIn: vi.fn(), closeIn }, vi.fn())
  ctx.provide('sidebarRight', {
    mounted: { getSnapshot: () => SESSION },
    focus,
    closeIn,
    tabDomain,
    tabsIn: (sessionId: SessionId) => sessionId === SESSION
      ? [{ kind: TEXTPREVIEW_KIND, contentId: ADDRESS }, { kind: 'other-kind', contentId: `${ADDRESS}.bak` }]
      : [],
    registerCloseHandler: (kind: string, handler: SidebarRightCloseHandler) => {
      closeHandlers.set(kind, handler)
      return () => { closeHandlers.delete(kind) }
    },
  } as never)
  ctx.provide('sidebarRightTabs', tabs as never)
  ctx.provide('slots', slots as never)
  ctx.provide('locale', locale as never)
  ctx.provide('remote', { workspaceFiles: { read, readBytes, writeBytes, stat } } as never)
  ctx.provide('remote:workspaceFiles', { read, readBytes, writeBytes, stat } as never)
  const fiber = ctx.use({ inject: [...inject], apply }, syncedConfig<DocumentPreviewConfig>(values))
  onTestFinished(async () => { await fiber.dispose() })
  await fiber
  return { ctx, tabs, registered, dictionaries, fiber, read, readBytes, writeBytes, stat, closeHandlers, focus, closeIn, closed, tabDomain }
}

describe('ui-sidebar-documentpreview apply', () => {
  it('registers the type, its dictionaries, and the body and title seats under the type\'s id, the body with a store and a face', async () => {
    const { tabs, registered, dictionaries } = await boot()
    expect(tabs.get(TEXTPREVIEW_KIND)?.priority).toBe('fallback')
    expect(tabs.get(TEXTPREVIEW_KIND)?.id).toBe(TEXTPREVIEW_ID)
    expect(tabs.get('compaction-summary')?.title('')).toBe('summary.title')
    expect(dictionaries.get('sidebarDocumentPreview')).toEqual({ zh, en, ja, es, fr, de, ru, pt })
    // The seat key is the implementation's id, not the kind: an extension may
    // take the kind over, and the seat must still find this body.
    expect(registered.map(entry => [entry.name, entry.key, entry.locale, entry.component])).toEqual([
      ['sidebar.right.pane.tab', TEXTPREVIEW_ID, 'sidebarDocumentPreview', TextPreview],
      ['sidebar.right.pane.tab.title', TEXTPREVIEW_ID, undefined, TextTitle],
      ['sidebar.right.tab.document', MARKDOWN_BODY_ID, 'documentMarkdown', MarkdownBody],
      ['sidebar.right.tab.document', HTML_BODY_ID, 'documentHtml', HtmlBody],
      ['sidebar.right.tab.document', IMAGE_BODY_ID, 'sidebarImage', ImageBody],
      ['sidebar.right.tab.document', PDF_BODY_ID, 'sidebarPdf', LazyPdfBody],
      ['sidebar.right.tab.document.action', PDF_BODY_ID, 'sidebarPdf', PdfPageNoticeAction],
      ['sidebar.right.tab.document.action', '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office', 'sidebarOffice', OfficeFontAction],
      ['sidebar.right.tab.document', '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office', 'sidebarOffice', OfficeBody],
      ['sidebar.right.tab.document.office.pdf', '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office', 'sidebarPdf', LazyPdfBody],
      ['sidebar.right.tab.document.office.pdf.action', '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office', 'sidebarPdf', PdfPageNoticeAction],
      ['sidebar.right.tab.document', '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/excel', 'sidebarExcel', LazyExcelBody],
      ['sidebar.right.tab.document.office.spreadsheet', '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office', 'sidebarExcel', LazyExcelBody],
      ['sidebar.right.tab.document', '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/code', 'sidebarCodePreview', CodeBody],
      ['sidebar.right.pane.tab', '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/compaction', 'documentMarkdown', SummaryPreview],
      ['sidebar.right.pane.tab.title', '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/compaction', 'documentMarkdown', SummaryTitle],
    ])
    expect(Object.keys(registered[0]!.children!)).toEqual([
      'sidebar.right.tab.document', 'sidebar.right.tab.document.actions',
      'sidebar.right.tab.document.unpreviewable', 'sidebar.right.tab.document.action',
    ])
    expect(registered[0]?.store).toBeDefined()
    expect(typeof registered[0]?.inject).toBe('function')
  })

  it.each([true, false])('registers only the code body with legacy newFilePreview=%s', async (newFilePreview) => {
    const { registered } = await boot({ newFilePreview })
    expect(registered.filter(entry => entry.key === '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/code')
      .map(entry => entry.component)).toEqual([CodeBody])
    expect(registered.some(entry => entry.name === 'settings.general.group.display.item')).toBe(false)
  })

  it('hands the synced Excel limits to the spreadsheet body, and the schema defaults while none arrived', async () => {
    const excel = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/excel'
    const limits = { ...EXCEL_DEFAULTS, maxCells: 7 }
    const synced = await boot({ office: { ...OFFICE_DEFAULTS, maxReaders: 2 }, excel: limits })
    const injected = synced.registered.find(entry => entry.key === excel)?.inject as () => unknown
    expect(injected()).toEqual({ limits })
    await synced.fiber.dispose()
    const absent = await boot({})
    const fallback = absent.registered.find(entry => entry.key === excel)?.inject as () => unknown
    expect(fallback()).toEqual({ limits: EXCEL_DEFAULTS })
  })

  it('publishes whether the file browser is registered to take a directory', async () => {
    const { tabs, registered } = await boot()
    const registration = registered.find(entry => entry.component === TextPreview)
    if (registration === undefined) throw new Error('missing preview registration')
    const instance = (registration.store as TextStore).create()
    const inject = registration.inject as (sessionId: SessionId, actions: typeof instance.actions) => TextPreviewInjected
    const { directoryPreviews } = inject(SESSION, instance.actions).hooks
    // Every panel reads one source, so the renderer binds one hook for all of them.
    expect(inject('s-other' as SessionId, instance.actions).hooks.directoryPreviews).toBe(directoryPreviews)
    const changes = vi.fn()
    const unsubscribe = directoryPreviews.subscribe(changes)
    // Nothing registers the page yet, so the preview keeps the folder and its failure line.
    expect(directoryPreviews.getSnapshot()).toBe(false)
    const unregister = tabs.register({ id: 'test-file-browser', kind: 'files', priority: 'builtin', title: () => 'Files' })
    expect(directoryPreviews.getSnapshot()).toBe(true)
    expect(changes).toHaveBeenCalledTimes(1)
    // A page that goes takes the handoff with it, and a mounted preview hears of it.
    unregister()
    expect(directoryPreviews.getSnapshot()).toBe(false)
    expect(changes).toHaveBeenCalledTimes(2)
    unsubscribe()
  })

  it('takes every registration back when the plugin is disposed', async () => {
    const { tabs, registered, dictionaries, fiber } = await boot()
    await fiber.dispose()
    expect(tabs.get(TEXTPREVIEW_KIND)).toBeUndefined()
    expect(tabs.get('compaction-summary')).toBeUndefined()
    expect(registered).toEqual([])
    expect(dictionaries.size).toBe(0)
  })

  it('keeps specialized previews first and offers Code for shared highlighting suffixes', async () => {
    const { ctx } = await boot()
    const previews = ctx.get('documentPreviews')
    if (previews === undefined) throw new Error('documentPreviews was not provided')
    const sharedHighlighter = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/code'
    const owners = new Map<string, string>()
    for (const definition of previews.getSnapshot()) {
      for (const extension of new Set([...definition.extensions, ...definition.binaryExtensions ?? []])) {
        const winner = previews.candidates(`file.${extension}`)[0]
        const earlier = owners.get(extension)
        if (earlier === undefined) {
          expect(winner?.id, `${definition.id} declares .${extension}`).toBe(definition.id)
        } else {
          expect(winner?.id, `.${extension} must stay with the earlier ${earlier}`).toBe(earlier)
          expect(definition.id, `later body ${definition.id} must not collide on .${extension}`).toBe(sharedHighlighter)
        }
        owners.set(extension, earlier ?? definition.id)
      }
    }
    const excel = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/excel'
    expect(previews.candidates('table.csv').map(candidate => candidate.id)).toEqual([excel, sharedHighlighter])
    expect(previews.candidates('table.tsv')[0]?.id).toBe(excel)
  })

  it('injects paged and byte Remote reads independently of resource metadata', async () => {
    const { registered, read, readBytes } = await boot()
    const registration = registered.find(entry => entry.component === TextPreview)
    if (registration === undefined) throw new Error('missing preview registration')
    const instance = (registration.store as TextStore).create()
    const face = (registration.inject as ReturnType<typeof textFace>)(SESSION, instance.actions)
    const controller = new AbortController()
    onTestFinished(() => { controller.abort() })
    face.loadPage(TAB_ID, FILE, 1, controller.signal, 'v1')
    await read.mock.results[0]?.value
    expect(read).toHaveBeenCalledExactlyOnceWith(FILE.sessionId, { path: FILE.path }, { offset: 1 }, controller.signal)
    expect(instance.getSnapshot().byTab[TAB_ID]?.pages[1]?.text).toBe('first')
    face.loadAll(TAB_ID, FILE, controller.signal, 'v1')
    await vi.waitFor(() => { expect(instance.getSnapshot().byTab[TAB_ID]?.complete).toBeDefined() })
    expect(readBytes).toHaveBeenCalledExactlyOnceWith(FILE.sessionId, { path: FILE.path }, {}, expect.any(AbortSignal))
    expect(await instance.getSnapshot().byTab[TAB_ID]?.complete?.data.bytes()).toEqual(new Uint8Array([0, 1, 255]))
    readBytes.mockResolvedValueOnce({ ok: false, error: new RemoteError('workspace-file/not-found', 'File missing', { path: FILE.path }) })
    face.reloadAll(TAB_ID, FILE, controller.signal, 'v2')
    await expect.poll(() => instance.getSnapshot().byTab[TAB_ID]?.failure).toMatchObject({ code: 'workspace-file/not-found', message: 'File missing' })
    expect(instance.getSnapshot().byTab[TAB_ID]?.complete).toBeUndefined()
  })

  it('tells the preview which files already have a tab in its Session', async () => {
    const { registered } = await boot()
    const registration = registered.find(entry => entry.component === TextPreview)
    if (registration === undefined) throw new Error('missing preview registration')
    const instance = (registration.store as TextStore).create()
    const inject = registration.inject as (sessionId: SessionId, actions: typeof instance.actions) => TextPreviewInjected
    expect(inject(SESSION, instance.actions).isOpen(ADDRESS)).toBe(true)
    expect(inject(SESSION, instance.actions).isOpen(`${ADDRESS}.bak`)).toBe(false)
    expect(inject('s-other' as SessionId, instance.actions).isOpen(ADDRESS)).toBe(false)
  })

  /** Boot the plugin with one-line files, and start editing the same tab id in the Sessions a spec names. */
  async function bootEditing() {
    const h = await boot()
    h.readBytes.mockImplementation(async () => complete('one\n'))
    const registration = h.registered.find(entry => entry.component === TextPreview)
    if (registration === undefined) throw new Error('missing preview registration')
    const edit = async (sessionId: SessionId) => {
      const instance = (registration.store as TextStore).create()
      const face = (registration.inject as ReturnType<typeof textFace>)(sessionId, instance.actions)
      const controller = new AbortController()
      const { signal } = controller
      onTestFinished(() => { controller.abort() })
      h.tabDomain.navigate(sessionId, TAB_ID, { address: ADDRESS, params: undefined })
      const { keepMounted } = h.tabDomain.occurrence(sessionId, { id: TAB_ID })
      expect(keepMounted.getSnapshot()).toBe(false)
      face.loadEdit(TAB_ID, FILE, signal)
      await vi.waitFor(() => { expect(instance.getSnapshot().byTab[TAB_ID]?.edit).toBeDefined() })
      return {
        face, signal, draft: () => instance.getSnapshot().byTab[TAB_ID]?.edit, mounted: () => keepMounted.getSnapshot(),
      }
    }
    const leavesPage = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    return { ...h, edit, leavesPage }
  }

  it('saves drafts through the workspace Remote and keeps the tab mounted throughout edit mode', async () => {
    const { edit, readBytes, writeBytes, stat } = await bootEditing()
    const { face, signal, mounted } = await edit(SESSION)
    expect(mounted()).toBe(true)
    face.setDirty(TAB_ID, true)

    // The file changed on disk, so the first save is refused and the second one overwrites it.
    writeBytes.mockResolvedValueOnce({ ok: false, error: new RemoteError('workspace-file/conflict', 'changed', { path: FILE.path }) })
    readBytes.mockResolvedValueOnce(complete('theirs\n', 'v2'))
    await expect(face.saveEdit(TAB_ID, FILE, signal, 'é')).resolves.toBe(false)
    expect(stat).not.toHaveBeenCalled()
    await expect(face.saveEdit(TAB_ID, FILE, signal, 'é')).resolves.toBe(true)
    expect(stat).toHaveBeenCalledExactlyOnceWith(FILE.sessionId, { path: FILE.path }, expect.any(AbortSignal))
    expect(writeBytes.mock.calls.map(call => call.slice(0, 4))).toEqual(['v1', 'v3'].map(
      baseVersion => [FILE.sessionId, { path: FILE.path }, 'w6k=', { kind: 'replace', baseVersion }],
    ))
    face.setDirty(TAB_ID, false)
    expect(mounted()).toBe(true)
    face.exitEdit(TAB_ID)
    expect(mounted()).toBe(false)
  })

  it('keeps an unsaved tab and the page open until the user agrees to lose the text, then closes the tab', async () => {
    const { edit, closeIn, closed, focus, leavesPage } = await bootEditing()
    const { face, draft, mounted } = await edit(SESSION)
    expect(leavesPage()).toBe(true)
    face.setDirty(TAB_ID, true)
    expect(leavesPage()).toBe(false)
    closeIn(SESSION, TAB_ID)
    expect(draft()?.asking).toBe(true)
    expect(focus).toHaveBeenCalledExactlyOnceWith(TAB_ID, { reveal: true })
    face.answerUnsaved(TAB_ID, false)
    await Promise.resolve()
    expect(draft()).toMatchObject({ dirty: true, asking: false })
    expect(closed).not.toHaveBeenCalled()

    closeIn(SESSION, TAB_ID)
    face.answerUnsaved(TAB_ID, true)
    await vi.waitFor(() => { expect(closed).toHaveBeenCalledExactlyOnceWith(SESSION, TAB_ID) })
    expect(draft()).toBeUndefined()
    expect(mounted()).toBe(false)
    expect(leavesPage()).toBe(true)
  })

  it('closes a tab without an answer once its text is saved, and one without unsaved text at once', async () => {
    const { edit, closeIn, closed } = await bootEditing()
    const { face, signal, draft } = await edit(SESSION)
    face.setDirty(TAB_ID, true)
    const saved = face.saveEdit(TAB_ID, FILE, signal, 'two\n')
    closeIn(SESSION, TAB_ID)
    await expect(saved).resolves.toBe(true)
    expect(closed).not.toHaveBeenCalled()
    face.setDirty(TAB_ID, false)
    await vi.waitFor(() => { expect(closed).toHaveBeenCalledOnce() })
    // The tab record ends the edit; closing had nothing to discard.
    expect(draft()).toMatchObject({ dirty: false, asking: false })
    closeIn(SESSION, TAB_ID)
    expect(closed).toHaveBeenCalledTimes(2)
  })

  it('asks in a background Session without taking focus, and lets go of every tab when the plugin is disposed', async () => {
    const { edit, closeIn, closed, closeHandlers, focus, fiber, leavesPage } = await bootEditing()
    const { face, draft, mounted } = await edit('s-background' as SessionId)
    face.setDirty(TAB_ID, true)
    closeIn('s-background' as SessionId, TAB_ID)
    expect(draft()?.asking).toBe(true)
    expect(focus).not.toHaveBeenCalled()
    expect(mounted()).toBe(true)

    await fiber.dispose()
    expect(mounted()).toBe(false)
    expect(closed).not.toHaveBeenCalled()
    expect(closeHandlers.size).toBe(0)
    expect(leavesPage()).toBe(true)
  })
})
