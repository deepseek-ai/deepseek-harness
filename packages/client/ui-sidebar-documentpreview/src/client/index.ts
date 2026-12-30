import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client'
/**
 * Registers the text tab body and title under the same definition ID. The file resource supplies
 * metadata while the preview owns page reads and the writes of edited files.
 * @see [What it registers](../../README.md#what-it-registers)
 */
import { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-resources/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-api-gateway/client'
import type {} from '@deepseek-ai/dsh-api-workspace-files/remote'
import type { WorkspaceFileParams } from '@deepseek-ai/dsh-api-workspace-files/client'
import { bytesToBase64 } from '@deepseek-ai/dsh-util-crypto'
import { SummaryPreview, SummaryTitle } from './SummaryPreview.tsx'
import { TextPreview } from './TextPreview.tsx'
import type { TextPreviewInjected } from './TextPreview.tsx'
import { TextTitle } from './TextTitle.tsx'
import { TEXTPREVIEW_ID, TEXTPREVIEW_KIND, textDefinition } from './definition.ts'
import { FILES_PAGE_KIND } from './directory-handoff.ts'
import { textFace } from './face.ts'
import { createReadPage, locationOf } from './rpc.ts'
import { createTextStore, type TextStore } from './store.ts'
import { UnsavedTabs } from './unsaved.ts'
import { createEditToastSource, EditToast } from './EditToast.tsx'
import { en, ja, es, fr, de, ru, pt, zh } from './locales.ts'
import { DocumentPreviewRegistry } from './document/registry.ts'
import { documentTabInfoFactory } from './document/contract.ts'
import { apply as registerMarkdown } from './markdown/index.ts'
import { apply as registerHtml } from './html/index.ts'
import { apply as registerImage } from './image/index.ts'
import { apply as registerPdf } from './pdf/index.ts'
import { apply as registerCode } from './code/index.ts'
import { apply as registerOffice } from './office/index.ts'
import { apply as registerExcel } from './excel/index.ts'
import type { SyncedConfig } from '@deepseek-ai/dsh-client-config/types'
import type { DocumentPreviewConfig } from '../types.ts'
import { EXCEL_DEFAULTS, OFFICE_DEFAULTS } from '../defaults.ts'

// Values stay package-private unless another package needs them; the plugin
// surface is `apply`, `inject`, and the store factory another registration may
// share, plus the types a consumer of the seat or the store names.
export type { SidebarDocumentPreviewKey } from './locales.ts'
export type { TextPreviewProps } from './TextPreview.tsx'
export type { TextInjected } from './face.ts'
export type { ReadDocumentBytes, DocumentFileBytes, ReadWorkspaceFilePage, SessionFile, WorkspaceFilesReadRemote } from './rpc.ts'
export type { TextPage, TextState, TextStore, TextTabState } from './store.ts'
export type {
  DocumentContent, DocumentEditController, DocumentPreviewProps, DocumentScrollNavigation, DocumentTextPage,
} from './document/contract.ts'
export type { DocumentLoadMode, DocumentPreviewDefinition } from './document/registry.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** File-extension renderer registrations, independent from their keyed document bodies. */
    documentPreviews: DocumentPreviewRegistry
  }
}

/** This package's copy namespace. */
const NS = 'sidebarDocumentPreview'

declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
  interface SidebarRightResourceParamsMap {
    /** File line navigation supported by the text preview. */
    file: WorkspaceFileParams
  }

  interface SidebarRightTabParamsMap {
    /** Transient Markdown supplied when a compaction row is opened. */
    'compaction-summary': { readonly summaryMarkdown: string }
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Text-preview progress, paging, change, control, and failure lines. */
    sidebarDocumentPreview: import('./locales.ts').SidebarDocumentPreviewKey
  }
}

/**
 * Required browser services: the tab registry and its controller, the slot registry, copy, the
 * workspace Remote for bytes, paged text reads, and writes.
 */
export const inject = [
  'slots', 'locale', 'sidebarRight', 'sidebarRightTabs', 'remote', 'remote:workspaceFiles', 'configForms', 'resources', 'fileDrag',
]

/**
 * Client plugin body: register the type, its dictionaries, its body, and its chip title.
 * @param ctx - client root context carrying the registry, slots, copy, and file access.
 * @param config - Host-synced Office and Excel limits, read once here; an absent value uses the schema defaults.
 */
export function apply(ctx: ClientContext, config: SyncedConfig<DocumentPreviewConfig>): void {
  const previews = new DocumentPreviewRegistry()
  const disposePreviews = ctx[ClientContext.services].provide('documentPreviews', previews)
  ctx.effect(() => disposePreviews)
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-sidebar-documentpreview: dictionaries')

  const handle = createTextStore()
  const instances = new Map<string, ReturnType<TextStore['create']>>()
  const store: typeof handle = {
    ...handle,
    create: (scopeKey) => {
      const instance = handle.create(scopeKey)
      if (scopeKey !== undefined) instances.set(scopeKey, instance)
      return { ...instance, clearPersisted() {
        instance.clearPersisted()
        if (scopeKey !== undefined) instances.delete(scopeKey)
      } }
    },
  }
  const unsaved = new UnsavedTabs()
  const lifetime = new AbortController()
  ctx.effect(() => () => { lifetime.abort() }, 'ui-sidebar-documentpreview: lifetime')
  ctx.effect(() => ctx.sidebarRightTabs.register(textDefinition()), 'ui-sidebar-documentpreview: text type')
  ctx.effect(() => unsaved.guardPage(), 'ui-sidebar-documentpreview: leaving the page')
  ctx.effect(() => ctx.sidebarRight.registerCloseHandler(TEXTPREVIEW_KIND, (sessionId, tab) => {
    const confirmed = unsaved.confirm(sessionId, tab.id)
    if (confirmed === undefined) return undefined
    // The question shows in the tab's body, which only the selected tab renders.
    if (ctx.sidebarRight.mounted.getSnapshot() === sessionId) ctx.sidebarRight.focus(tab.id, { reveal: true })
    void confirmed.then((ok) => {
      if (!ok) return
      unsaved.discard(sessionId, tab.id)
      ctx.sidebarRight.closeIn(sessionId, tab.id)
    })
    return false
  }), 'ui-sidebar-documentpreview: closing an unsaved tab')
  const toast = createEditToastSource()
  const face = textFace(
    createReadPage(ctx.remote),
    (file, signal) => ctx.remote.workspaceFiles.readBytes(file.sessionId, locationOf(file), {}, signal),
    ctx.resources,
    {
      write: (file, data, options, signal) => ctx.remote.workspaceFiles.writeBytes(
        file.sessionId, locationOf(file), bytesToBase64(data), options, signal,
      ),
      stat: (file, signal) => ctx.remote.workspaceFiles.stat(file.sessionId, locationOf(file), signal),
      unsaved,
      tabState: (sessionId, tabId) => instances.get(sessionId)?.getSnapshot().byTab[tabId],
      signal: lifetime.signal,
      // The mounted editor holds edited text, its undo history, and its find panel.
      retain: (sessionId, tabId) => ctx.sidebarRight.tabDomain.occurrence(sessionId, { id: tabId }).retain(),
      markDirty: (sessionId, tabId) => ctx.sidebarRight.tabDomain.occurrence(sessionId, { id: tabId }).markDirty(),
      notifyFailure: toast.report,
    },
  )
  const source = { getSnapshot: previews.getSnapshot, subscribe: previews.subscribe }
  const directorySource = {
    getSnapshot: () => ctx.sidebarRightTabs.get(FILES_PAGE_KIND) !== undefined,
    subscribe: (listener: () => void) => ctx.sidebarRightTabs.subscribe(listener),
  }
  const hooks = { documentPreviews: source, directoryPreviews: directorySource }
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
    {
      name: 'sidebar.right.pane.tab', key: TEXTPREVIEW_ID, locale: NS, store,
      children: {
        'sidebar.right.tab.document': { kind: 'keyed', scope: 'session', inject: { hooks: { tabInfo: documentTabInfoFactory } } },
        'sidebar.right.tab.document.actions': { kind: 'list', scope: 'session' },
        'sidebar.right.tab.document.unpreviewable': { kind: 'list', scope: 'session' },
        'sidebar.right.tab.document.action': { kind: 'keyed', scope: 'session', inject: { hooks: { tabInfo: documentTabInfoFactory } } },
      },
      inject: (sessionId, actions): TextPreviewInjected => ({
        ...face(sessionId, actions),
        isOpen: (address) => {
          const { kind } = ctx.sidebarRightTabs.claim(address)
          return ctx.sidebarRight.tabsIn(sessionId).some(tab => tab.contentId === address && tab.kind === kind)
        },
        hooks,
      }),
    },
    TextPreview,
  )), 'ui-sidebar-documentpreview: text body')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register(
    { name: 'sidebar.right.pane.tab.title', key: TEXTPREVIEW_ID },
    TextTitle,
  )), 'ui-sidebar-documentpreview: text title')
  ctx.effect(() => {
    const dispose = ctx.slots.inject('shell.overlay', () => ctx.slots.register({
      name: 'shell.overlay', id: 'document-preview.edit-toast', locale: NS,
      inject: () => ({ hooks: toast.hooks, dismiss: toast.dismiss }),
    }, EditToast))
    return () => {
      dispose()
      toast.dismiss()
    }
  }, 'ui-sidebar-documentpreview: edit failures')
  registerMarkdown(ctx)
  registerHtml(ctx)
  registerImage(ctx)
  registerPdf(ctx)
  registerOffice(ctx, config.office.get() ?? OFFICE_DEFAULTS)
  registerExcel(ctx, config.excel.get() ?? EXCEL_DEFAULTS)
  registerCode(ctx)
  const summaryId = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/compaction'
  const t = ctx.locale.bind('documentMarkdown')
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: summaryId, kind: 'compaction-summary',
    priority: 'builtin', title: () => t('summary.title'),
  }), 'ui-sidebar-documentpreview: compaction summaries')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: summaryId, locale: 'documentMarkdown',
  }, SummaryPreview)), 'ui-sidebar-documentpreview: summary body')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title', key: summaryId, locale: 'documentMarkdown',
  }, SummaryTitle)), 'ui-sidebar-documentpreview: summary title')
}

export type { OfficeBodyProps } from './office/OfficeBody.tsx'
