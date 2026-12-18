/** Restorable PDF viewing preferences; document objects and canvases remain component-local. */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { ZoomPreference } from '../zoom/types.ts'

/** One tab's last visible page, optional zoom preference, and corrupted pages for the current load. */
export interface PdfView {
  readonly page: number
  readonly zoom?: ZoomPreference
  /** Sorted 1-based page numbers that failed to load or render in the active preview. */
  readonly failedPages?: readonly number[]
}

/** Page state isolated by the owning tab record. */
export interface PdfState {
  byTab: Record<TabId, PdfView>
}

type PdfActions = {
  page: (draft: PdfState, tabId: TabId, page: number) => void
  zoom: (draft: PdfState, tabId: TabId, zoom: ZoomPreference) => void
  failPage: (draft: PdfState, tabId: TabId, page: number) => void
  clearFailedPages: (draft: PdfState, tabId: TabId) => void
  forget: (draft: PdfState, tabId: TabId) => void
}

/**
 * Declare the last visible page and zoom preference isolated by tab identity.
 * @returns a store declaration instantiated by the document slot for each Session.
 */
export function createPdfStore(): EngineStoreHandle<PdfState, PdfActions> {
  return defineStore({
    init: (): PdfState => ({ byTab: {} }),
    actions: {
      /** Record the last visible page. @param draft - view state. @param tabId - owning tab. @param page - selected 1-based page. */
      page: (draft, tabId: TabId, page: number) => {
        draft.byTab[tabId] = { ...draft.byTab[tabId], page }
      },
      /**
       * Record the selected zoom preference.
       * @param draft - view state. @param tabId - owning tab. @param zoom - selected scale multiplier.
       */
      zoom: (draft, tabId: TabId, zoom: ZoomPreference) => {
        draft.byTab[tabId] = { ...draft.byTab[tabId], page: draft.byTab[tabId]?.page ?? 1, zoom }
      },
      /**
       * Record a corrupted 1-based page for the active load.
       * @param draft - view state. @param tabId - owning tab. @param page - failed 1-based page.
       */
      failPage: (draft, tabId: TabId, page: number) => {
        const existing = draft.byTab[tabId]
        const pages = existing?.failedPages ?? []
        if (pages.includes(page)) return
        draft.byTab[tabId] = {
          ...existing,
          page: existing?.page ?? 1,
          failedPages: [...pages, page].sort((left, right) => left - right),
        }
      },
      /** Clear failed-page notices when reloading or leaving the PDF view. @param draft - view state. @param tabId - owning tab. */
      clearFailedPages: (draft, tabId: TabId) => {
        const existing = draft.byTab[tabId]
        if (existing?.failedPages === undefined) return
        const { failedPages: _, ...rest } = existing
        draft.byTab[tabId] = rest
      },
      /** Discard all state for a closed tab. @param draft - view state. @param tabId - closed tab whose preferences are discarded. */
      forget: (draft, tabId: TabId) => {
        const remaining: PdfState['byTab'] = {}
        for (const [id, view] of Object.entries(draft.byTab) as [TabId, PdfView][]) {
          if (id !== tabId) remaining[id] = view
        }
        draft.byTab = remaining
      },
    },
  })
}

/** Store declaration used by the PDF body registration. */
export type PdfStore = ReturnType<typeof createPdfStore>
