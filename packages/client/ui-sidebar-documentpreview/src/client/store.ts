/**
 * Retain pages, scroll position and wrap state by tab ID until the layout record closes. Switching tabs
 * may unmount the body, and two tabs on the same file scroll independently.
 * @see [How it reads](../../README.md#how-it-reads)
 */
import type { RemoteFailure } from '@deepseek-ai/dsh-api-remotes/client'
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { WorkspaceFileText } from '@deepseek-ai/dsh-api-workspace-files/types'
import type { DocumentFileBytes } from './rpc.ts'
import type { DocumentLoadMode } from './document/registry.ts'
import type { TextFormat } from './utf8.ts'

/**
 * One page as the store keeps it: its text and the Host's line count, which
 * tells a page past the file's last line (`lines: 0`) from a page holding one
 * empty line (`lines: 1`, `text: ''`).
 */
export interface TextPage {
  readonly text: string
  readonly lines: number
}

/** One tab's pages and view. */
export interface TextTabState {
  autoRefresh: boolean
  resourcesDirty: boolean
  /** Explicit viewer choice for this tab; absence follows automatic matching. */
  rendererId?: string
  /** Current display-loading mode; absent before the first read. */
  mode?: DocumentLoadMode
  /** Implementation owning source loading; absent for ordinary file reads. */
  contentRendererId?: string
  /** Current content revision, incremented whenever loaded content is discarded. */
  loadRevision: number
  /** Full byte result used by complete-file renderers. */
  complete?: DocumentFileBytes
  /** The file version the loaded pages belong to; absent before the first page. */
  version: string | undefined
  /** Metadata version observed when this tab began its current read generation. */
  observedVersion: string | undefined
  /** Pages by the 1-based line each starts at. */
  pages: Record<number, TextPage>
  /** Whether the last loaded page reached the end of the file. */
  eof: boolean
  /** Edit state; present only in edit mode, when one page holds the complete saved text. */
  edit?: EditDraft
  /**
   * The complete read in flight: `replace` starts edit mode, or drops unsaved text as the user asked; `refresh` follows
   * a change of the file and never drops unsaved text.
   */
  editLoading?: 'replace' | 'refresh'
  /** Why the last load or save for editing failed. An automatic reload passes over its `failedDiskVersion`. */
  editFailure?: EditFailureRecord
  /** File version that a load for editing found not to be UTF-8; the file cannot be edited while the disk still holds it. */
  nonUtf8Version?: string
  /** A page read is in flight. */
  loading: boolean
  /** Why the last page read failed; cleared by the next page. */
  failure: RemoteFailure | undefined
  /** Scroll offset of the body, in px. */
  scrollTop: number
  /** Whether long lines wrap instead of scrolling horizontally; on until the reader turns it off. */
  wrap: boolean
  /** The `navigation.revision` the body already answered; absent before the first. */
  revision: number | undefined
}

/** Every tab's state, keyed by tab id. */
export interface TextState {
  byTab: Record<TabId, TextTabState>
}

/** Edit state of a tab in edit mode; the code viewer's editor holds the unsaved text itself. */
export interface EditDraft {
  /**
   * The document that the last load for editing read; the editor holds its text. Only such a load makes another object,
   * which tells the editor to take the loaded text and to drop its own text and undo history.
   */
  readonly document: TextFormat
  /** Whether the editor's text differs from the last loaded or stored one. */
  readonly dirty: boolean
  /** Whether the answer of a save is outstanding. */
  readonly saving: boolean
  /** Whether the non-blocking outside-change notice is shown above the editor, until reloaded, saved, or undone. */
  readonly outsideChange: boolean
  /** Refused save awaiting the user's choice whether to force save over a modified or deleted file. */
  readonly saveConflict?: 'modified' | 'deleted' | undefined
  /** Whether the confirmation to discard unsaved text is open in this tab. */
  readonly asking?: boolean | undefined
}

/** The state that decides what a draft allows; only a `clean` one can be left without a question or follow the disk. */
export type EditPhase = 'clean' | 'unsaved' | 'saving' | 'conflict'

/**
 * Tell a draft's state. A pending save outranks the other states so the version being written is not treated as an
 * outside change and text undone meanwhile stays protected until the save settles. A refused save awaiting force-save
 * confirmation otherwise outranks `unsaved`.
 * @param edit - the draft, or `undefined` outside edit mode.
 * @returns the one state that every decision about the draft reads.
 */
export function editPhase(edit: EditDraft | undefined): EditPhase {
  if (edit === undefined) return 'clean'
  if (edit.saving) return 'saving'
  if (edit.saveConflict !== undefined) return 'conflict'
  return edit.dirty ? 'unsaved' : 'clean'
}

/** Why the complete file could not be loaded for editing, or not be saved. */
export type EditFailure = {
  /** Disk version when the failed load started; an automatic reload waits for another one. */
  readonly failedDiskVersion?: string | undefined
} & (
  | { readonly kind: 'not-utf8' }
  | { readonly kind: 'load' | 'save'; readonly error: RemoteFailure }
)

/** Recorded edit failure with its one-shot toast identity and dismissal state. */
export type EditFailureRecord = EditFailure & {
  readonly toastId: number
  dismissed?: true
}

/** What an edit operation found out; version fields update the tab's existing `TextTabState` fields. */
export type EditResult = Partial<Pick<TextTabState, 'version' | 'observedVersion' | 'nonUtf8Version'>> & {
  readonly failure?: EditFailure | undefined
  /** That content's text, unless the preview shows it already. */
  readonly text?: string
}

/**
 * A tab's state before it reads, scrolls, toggles, or answers anything.
 * @returns the empty bucket.
 */
export function fresh(): TextTabState {
  return {
    autoRefresh: true,
    resourcesDirty: false,
    loadRevision: 0,
    version: undefined,
    observedVersion: undefined,
    pages: {},
    eof: false,
    loading: false,
    failure: undefined,
    scrollTop: 0,
    wrap: true,
    revision: undefined,
  }
}

/** The bucket for one tab, created on first write. */
function bucket(state: TextState, tabId: TabId): TextTabState {
  return state.byTab[tabId] ??= fresh()
}

/**
 * Whether metadata reports a disk state that this tab has neither read nor written.
 * @param state - tab holding loaded content.
 * @param disk - reported version.
 * @returns false for the version last read or written; metadata that lags further behind counts as a change.
 */
export function diskChanged(state: TextTabState, disk: string): boolean {
  return disk !== state.version && disk !== state.observedVersion
}

/** The preview store's write set; every action names the tab it writes. */
type TextActions = {
  toggledAutoRefresh: (draft: TextState, tabId: TabId) => void
  resourceChanged: (draft: TextState, tabId: TabId, version?: string) => void
  editLoading: (draft: TextState, tabId: TabId, loading: 'replace' | 'refresh') => void
  edited: (draft: TextState, tabId: TabId, edit: EditDraft | undefined, result: EditResult) => void
  dismissedEditFailure: (draft: TextState, tabId: TabId) => void
  dirtied: (draft: TextState, tabId: TabId, edit: EditDraft) => void
  selected: (draft: TextState, tabId: TabId, rendererId: string | undefined) => void
  loading: (draft: TextState, tabId: TabId, mode?: DocumentLoadMode, observedVersion?: string, contentRendererId?: string) => void
  rendered: (draft: TextState, tabId: TabId, revision: number, version: string) => void
  rendererFailed: (draft: TextState, tabId: TabId, revision: number) => void
  complete: (draft: TextState, tabId: TabId, file: DocumentFileBytes) => void
  page: (draft: TextState, tabId: TabId, page: WorkspaceFileText) => void
  failed: (draft: TextState, tabId: TabId, failure: RemoteFailure) => void
  reset: (draft: TextState, tabId: TabId) => void
  scrolled: (draft: TextState, tabId: TabId, scrollTop: number) => void
  toggledWrap: (draft: TextState, tabId: TabId) => void
  navigated: (draft: TextState, tabId: TabId, revision: number) => void
  forget: (draft: TextState, tabId: TabId) => void
}

/**
 * Declare the preview's store.
 *
 * Constructed once in apply and shared by the body and the tools registrations,
 * which the slot runtime allows because both are session-scoped.
 * @returns the store handle to declare on both registrations.
 */
export function createTextStore(): EngineStoreHandle<TextState, TextActions> {
  let nextToast = 0
  return defineStore({
    init: (): TextState => ({ byTab: {} }),
    actions: {
      toggledAutoRefresh: (d, tabId: TabId) => {
        const state = bucket(d, tabId)
        state.autoRefresh = !state.autoRefresh
      },
      /** @param d - draft. @param tabId - owning tab. @param version - new version of a live file; absent after a failure. */
      resourceChanged: (d, tabId: TabId, version?: string) => {
        const state = bucket(d, tabId)
        // An edited file has no other resources, and the preview compares its version while a save may be pending.
        if (state.edit !== undefined) return
        // Metadata may report this tab's own save only after edit mode has ended.
        if (version !== undefined && version === state.version) return
        state.resourcesDirty = true
      },
      /**
       * Start a complete read. An outside change stays reported until the read succeeds.
       * @param d - draft. @param tabId - owning tab. @param loading - what the read is for.
       */
      editLoading: (d, tabId: TabId, loading: 'replace' | 'refresh') => {
        const state = bucket(d, tabId)
        state.loading = true
        state.editLoading = loading
        delete state.editFailure
      },
      /**
       * Settle an edit operation.
       * @param d - draft state.
       * @param tabId - the edited tab.
       * @param edit - new edit state, or `undefined` once edit mode has ended.
       * @param result - what the operation found out; an absent `failure` clears the last one.
       */
      edited: (d, tabId: TabId, edit: EditDraft | undefined, { failure, version, text, observedVersion, nonUtf8Version }: EditResult) => {
        const state = bucket(d, tabId)
        if (state.editLoading !== undefined) state.loading = false
        delete state.editLoading
        if (edit === undefined) delete state.edit
        else state.edit = edit
        if (failure === undefined) delete state.editFailure
        else state.editFailure = { ...failure, toastId: ++nextToast }
        if (version !== undefined) {
          state.version = version
          if (observedVersion !== undefined) state.observedVersion = observedVersion
          state.resourcesDirty = false
          state.failure = undefined
          delete state.nonUtf8Version
        }
        if (nonUtf8Version !== undefined) state.nonUtf8Version = nonUtf8Version
        if (text !== undefined) {
          state.pages = { 1: { text, lines: text.split('\n').length } }
          state.eof = true
        }
      },
      /** @param d - draft. @param tabId - the edited tab. */
      dismissedEditFailure: (d, tabId: TabId) => {
        const failure = d.byTab[tabId]?.editFailure
        if (failure !== undefined) failure.dismissed = true
      },
      /** @param d - draft. @param tabId - the edited tab. @param edit - edit state with the new `dirty`; no operation ends. */
      dirtied: (d, tabId: TabId, edit: EditDraft) => { bucket(d, tabId).edit = edit },
      /** @param d - draft. @param tabId - owning tab. @param rendererId - manual choice, or automatic selection. */
      selected: (d, tabId: TabId, rendererId: string | undefined) => {
        if (rendererId === undefined) delete bucket(d, tabId).rendererId
        else bucket(d, tabId).rendererId = rendererId
      },
      /**
       * Mark a page read as in flight.
       * @param d - draft state.
       * @param tabId - the tab being drawn.
       * @param mode - selected renderer's loading mode.
       * @param observedVersion - metadata version at read start; later pages retain the initial observation.
       * @param contentRendererId - implementation owning source loading.
       */
      loading: (d, tabId: TabId, mode?: DocumentLoadMode, observedVersion?: string, contentRendererId?: string) => {
        const state = bucket(d, tabId)
        if (state.version === undefined && !state.loading) state.observedVersion = observedVersion
        if (contentRendererId === undefined) delete state.contentRendererId
        else state.contentRendererId = contentRendererId
        state.loading = true
        state.failure = undefined
        if (mode !== undefined) state.mode = mode
      },
      /**
       * @param d - draft. @param tabId - owning tab.
       * @param revision - active content revision. @param version - displayed source version.
       */
      rendered: (d, tabId: TabId, revision: number, version: string) => {
        const state = d.byTab[tabId]
        if (state?.mode !== 'renderer' || state.loadRevision !== revision) return
        state.version = version
        state.loading = false
      },
      /** @param d - draft. @param tabId - owning tab. @param revision - failed content revision. */
      rendererFailed: (d, tabId: TabId, revision: number) => {
        const state = d.byTab[tabId]
        if (state?.mode !== 'renderer' || state.loadRevision !== revision) return
        state.loading = false
      },
      /** @param d - draft. @param tabId - owning tab. @param file - complete byte result for this view. */
      complete: (d, tabId: TabId, file: DocumentFileBytes) => {
        const state = bucket(d, tabId)
        state.complete = file
        state.version = file.version
        state.eof = true
        state.loading = false
        state.failure = undefined
      },
      /**
       * Keep one page. A page from a newer file version invalidates the pages
       * of the older one, so the body never shows two versions at once.
       * @param d - draft state.
       * @param tabId - the tab being drawn.
       * @param page - the page the Host returned.
       */
      page: (d, tabId: TabId, page: WorkspaceFileText) => {
        const state = bucket(d, tabId)
        if (state.version !== undefined && state.version !== page.version) state.pages = {}
        state.version = page.version
        state.pages[page.offset] = { text: page.text, lines: page.lines }
        state.eof = page.eof
        state.loading = false
        state.failure = undefined
      },
      /**
       * Record why a page read failed; the pages already held stay.
       * @param d - draft state.
       * @param tabId - the tab being drawn.
       * @param failure - the settled Remote failure.
       */
      failed: (d, tabId: TabId, failure: RemoteFailure) => {
        const state = bucket(d, tabId)
        state.loading = false
        state.failure = failure
      },
      /**
       * Drop every page, keeping the view, for a re-read from the first line.
       * @param d - draft state.
       * @param tabId - the tab being drawn.
       */
      reset: (d, tabId: TabId) => {
        const state = bucket(d, tabId)
        state.resourcesDirty = false
        delete state.edit
        delete state.editLoading
        delete state.editFailure
        delete state.nonUtf8Version
        state.loadRevision++
        state.pages = {}
        delete state.complete
        state.eof = false
        state.version = undefined
        state.observedVersion = undefined
        state.loading = false
        state.failure = undefined
      },
      /**
       * Record where one tab's body is scrolled to.
       * @param d - draft state.
       * @param tabId - the tab being drawn.
       * @param scrollTop - the body's scroll offset, in px.
       */
      scrolled: (d, tabId: TabId, scrollTop: number) => {
        bucket(d, tabId).scrollTop = scrollTop
      },
      /**
       * Switch one tab between wrapped and unwrapped lines.
       * @param d - draft state.
       * @param tabId - the tab being drawn.
       */
      toggledWrap: (d, tabId: TabId) => {
        const state = bucket(d, tabId)
        state.wrap = !state.wrap
      },
      /**
       * Record that the body answered one navigation, so a remount restores the
       * reader's position instead of jumping again.
       * @param d - draft state.
       * @param tabId - the tab being drawn.
       * @param revision - the `navigation.revision` answered.
       */
      navigated: (d, tabId: TabId, revision: number) => {
        bucket(d, tabId).revision = revision
      },
      /**
       * Drop one tab's state, for a tab record that is gone.
       * @param d - draft state.
       * @param tabId - the tab that went away.
       */
      forget: (d, tabId: TabId) => {
        const byTab: TextState['byTab'] = {}
        // Keys were written from tab ids; reading them back as ids is exact.
        for (const [id, state] of Object.entries(d.byTab) as [TabId, TextTabState][]) {
          if (id !== tabId) byTab[id] = state
        }
        d.byTab = byTab
      },
    },
  })
}

/** The store handle type both registrations declare. */
export type TextStore = ReturnType<typeof createTextStore>
