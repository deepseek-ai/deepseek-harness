/** Restorable PDF viewing preferences; document objects and canvases remain component-local. */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { ZoomPreference } from '../zoom/types.ts'

/** Reading anchor in unscaled PDF user-space points; omitted axis coordinates keep that axis at 0. */
export interface PdfPosition {
  readonly page: number
  readonly top?: number
  readonly left?: number
}

/** One tab's reading anchor, optional zoom preference, and corrupted pages for the current load. */
export interface PdfView {
  readonly position: PdfPosition
  readonly zoom?: ZoomPreference
  /** Sorted 1-based page numbers that failed to load or render in the active preview. */
  readonly failedPages?: readonly number[]
}

/** Page state isolated by the owning tab record. */
export interface PdfState {
  byTab: Record<TabId, PdfView>
}

const INITIAL_POSITION: PdfPosition = { page: 1 }

type PdfActions = {
  position: (draft: PdfState, tabId: TabId, position: PdfPosition) => void
  zoom: (draft: PdfState, tabId: TabId, zoom: ZoomPreference) => void
  failPage: (draft: PdfState, tabId: TabId, page: number) => void
  clearFailedPages: (draft: PdfState, tabId: TabId) => void
  forget: (draft: PdfState, tabId: TabId) => void
}

/**
 * Declare the reading anchor and zoom preference isolated by tab identity.
 * @returns a store declaration instantiated by the document slot for each Session.
 */
export function createPdfStore(): EngineStoreHandle<PdfState, PdfActions> {
  return defineStore({
    init: (): PdfState => ({ byTab: {} }),
    actions: {
      /**
       * Record the current reading anchor in PDF user-space points.
       * @param draft - view state.
       * @param tabId - owning tab.
       * @param position - 1-based page and optional unscaled PDF coordinates.
       */
      position: (draft, tabId: TabId, position: PdfPosition) => {
        const current = draft.byTab[tabId]?.position
        if (current?.page === position.page && current.top === position.top && current.left === position.left) return
        draft.byTab[tabId] = { ...draft.byTab[tabId], position }
      },
      /**
       * Record the selected zoom preference.
       * @param draft - view state.
       * @param tabId - owning tab.
       * @param zoom - selected scale multiplier.
       */
      zoom: (draft, tabId: TabId, zoom: ZoomPreference) => {
        draft.byTab[tabId] = { ...draft.byTab[tabId], position: draft.byTab[tabId]?.position ?? INITIAL_POSITION, zoom }
      },
      /**
       * Record a corrupted 1-based page for the active load.
       * @param draft - view state.
       * @param tabId - owning tab.
       * @param page - failed 1-based page.
       */
      failPage: (draft, tabId: TabId, page: number) => {
        const existing = draft.byTab[tabId]
        const pages = existing?.failedPages ?? []
        if (pages.includes(page)) return
        draft.byTab[tabId] = {
          ...existing,
          position: existing?.position ?? INITIAL_POSITION,
          failedPages: [...pages, page].sort((left, right) => left - right),
        }
      },
      /**
       * Clear failed-page notices when reloading or leaving the PDF view.
       * @param draft - view state.
       * @param tabId - owning tab.
       */
      clearFailedPages: (draft, tabId: TabId) => {
        const existing = draft.byTab[tabId]
        if (existing?.failedPages === undefined) return
        const { failedPages: _, ...rest } = existing
        draft.byTab[tabId] = rest
      },
      /**
       * Discard all state for a closed tab.
       * @param draft - view state.
       * @param tabId - closed tab whose preferences are discarded.
       */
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
