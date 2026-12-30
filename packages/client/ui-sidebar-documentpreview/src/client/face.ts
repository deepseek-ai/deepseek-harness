/**
 * Reads pages under the file address's Session. Restart from page one on version changes. Reloads and tab
 * disposal invalidate pending results so stale reads cannot refill a cleared tab. Edit mode reads the complete
 * file instead and saves it as a whole.
 * @see [How it reads](../../README.md#how-it-reads)
 */
import type { BoundActions } from '@deepseek-ai/dsh-client-store'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import {
  locationOf, type ReadDocumentBytes, type ReadWorkspaceFilePage, type SessionFile, type StatDocument, type WriteDocumentBytes,
} from './rpc.ts'
import { editPhase, type EditDraft, type EditFailure, type EditResult, type TextStore } from './store.ts'
import type { UnsavedTabs } from './unsaved.ts'
import { decodeUtf8, encodeUtf8, sameBytes } from './utf8.ts'
import type { DocumentLoadMode } from './document/registry.ts'
import type { Resources } from '@deepseek-ai/dsh-client-resources/client'
import { ResourceGroup } from './document/resource-group.ts'

/** The preview's injected business face, as the body receives it. */
export interface TextInjected {
  /** Observe one renderer dependency. @param tabId - owning tab. @param address - resource address. @param signal - tab lifetime. */
  readonly addResource: (tabId: TabId, address: string, signal: AbortSignal) => void
  /** Replace dependency membership. @param tabId - owning tab. @param addresses - resource addresses. @param signal - tab lifetime. */
  readonly setResources: (tabId: TabId, addresses: readonly string[], signal: AbortSignal) => void
  /**
   * Read one page into the store. A page of a newer file version than the pages
   * held, arriving past the first line, is not kept: the tab's pages are dropped
   * and the first page read again. The tab's first read arms the abort listener
   * that forgets its bucket when the record ends.
   * @param tabId - the tab being drawn.
   * @param file - the session and workspace path the tab's address names.
   * @param offset - 1-based line the page starts at.
   * @param signal - the tab record's lifetime.
   * @param observedVersion - metadata version observed at read start.
   */
  readonly loadPage: (tabId: TabId, file: SessionFile, offset: number, signal: AbortSignal, observedVersion?: string) => void
  /**
   * Drop every page and read the first one again, for a file the Host reports
   * changed. The view is kept, so the reader stays where they were; a page read
   * still in flight writes nothing when it settles.
   * @param tabId - the tab being drawn.
   * @param file - the session and workspace path the tab's address names.
   * @param signal - the tab record's lifetime.
   * @param observedVersion - metadata version observed at read start.
   */
  readonly reloadPages: (tabId: TabId, file: SessionFile, signal: AbortSignal, observedVersion?: string) => void
  /**
   * Read the complete file for a whole-file renderer.
   * @param tabId - owning tab.
   * @param file - the session and workspace path the tab's address names.
   * @param signal - tab lifetime.
   * @param observedVersion - metadata version observed at read start.
   */
  readonly loadAll: (
    tabId: TabId, file: SessionFile, signal: AbortSignal, observedVersion?: string,
  ) => void
  /**
   * Discard the old complete result and read again.
   * @param tabId - owning tab.
   * @param file - the session and workspace path the tab's address names.
   * @param signal - tab lifetime.
   * @param observedVersion - metadata version observed at read start.
   */
  readonly reloadAll: (
    tabId: TabId, file: SessionFile, signal: AbortSignal, observedVersion?: string,
  ) => void
  /**
   * Begin a renderer-owned load without reading source bytes.
   * @param tabId - owning tab.
   * @param signal - tab lifetime.
   * @param rendererId - selected implementation.
   * @param observedVersion - metadata version observed at request start.
   * @param reload - discard the previous content revision.
   */
  readonly prepareRenderer: (tabId: TabId, signal: AbortSignal, rendererId: string, observedVersion?: string, reload?: boolean) => void
  /**
   * Read the complete file and start editing it, or bring the file that is being edited up to date. The content and any
   * draft stay until the read ends, so a failure loses nothing. A file with the same bytes keeps the text and its undo
   * history, because its version also changes with its metadata alone. Other bytes replace saved text, or raise a
   * non-blocking outside-change notice when text is unsaved unless `discard` is set.
   * @param tabId - owning tab.
   * @param file - the session and workspace path the tab's address names.
   * @param signal - tab lifetime.
   * @param observedVersion - metadata version observed at read start.
   * @param discard - whether the user agreed to lose the text that is unsaved now.
   */
  readonly loadEdit: (tabId: TabId, file: SessionFile, signal: AbortSignal, observedVersion?: string, discard?: boolean) => void
  /** Drop the draft and return to the read-only preview of the last loaded or saved text. @param tabId - owning tab. */
  readonly exitEdit: (tabId: TabId) => void
  /** Record whether the editor's text differs from the one on disk. @param tabId - owning tab. @param dirty - whether it differs. */
  readonly setDirty: (tabId: TabId, dirty: boolean) => void
  /** Close the force-save confirmation without writing, keeping the draft as it is. @param tabId - owning tab. */
  readonly cancelSaveConflict: (tabId: TabId) => void
  /**
   * Save the draft with the BOM and line ending of the loaded file. This replaces only the content that the draft is
   * based on, or, when a refused save is confirmed as a force save, whatever the disk holds now. The draft stays dirty
   * until {@link TextInjected.setDirty} reports that nothing was typed after `text` was read.
   * @param tabId - owning tab.
   * @param file - the session and workspace path the tab's address names.
   * @param signal - tab lifetime.
   * @param text - editor text with LF line breaks.
   * @returns whether the text reached the disk; the store records why it did not.
   */
  readonly saveEdit: (tabId: TabId, file: SessionFile, signal: AbortSignal, text: string) => Promise<boolean>
}

/** Host access and unsaved-tab records for edit mode. */
export interface DocumentEditing {
  readonly write: WriteDocumentBytes
  readonly stat: StatDocument
  readonly unsaved: UnsavedTabs
}

/**
 * What the face remembers of one tab: the read generation a settlement must
 * match, and the version of the pages held. Created by the tab's first read,
 * which also arms the one abort listener that forgets the tab.
 */
interface TabReads {
  group: ResourceGroup
  generation: number
  version: string | undefined
  mode: DocumentLoadMode
  rendererId?: string
  controller?: AbortController
  /** Present only in edit mode; `data` is the file as last loaded or saved. */
  edit?: { readonly draft: EditDraft; readonly data: Uint8Array }
  /** Disk version already compared while unsaved; a newer disk version compares again. */
  comparedVersion?: string | undefined
  /** Cancels the latest edit operation: a load, a save, or a version check. */
  editWork: AbortController
  /** Ends the edit-mode record; present throughout edit mode. */
  edited?: () => void
  /** Ends the unsaved-tab record; present only while the draft has unsaved changes. */
  unsaved?: () => void
}

/**
 * Bind the preview's face to one paged read and one complete-byte read.
 * @param read - the bound `workspaceFiles.read` call.
 * @param readAll - complete-byte workspace Remote read.
 * @param resources - shared metadata sources for the document and its dependencies.
 * @param editing - writes, version checks, and unsaved-tab records for edit mode.
 * @returns the Slot `inject` factory: bound actions in, face out. Reads and writes use the session in the file's address;
 * the Slot's own session only names the tab. One store keeps one face, because the renderer asks again whenever another
 * plugin changes the Session's standard sources, and the face holds the drafts of the store's tabs.
 */
export function textFace(
  read: ReadWorkspaceFilePage,
  readAll: ReadDocumentBytes,
  resources: Resources,
  editing: DocumentEditing,
): (sessionId: SessionId, actions: BoundActions<TextStore>) => TextInjected {
  const create = (sessionId: SessionId, actions: BoundActions<TextStore>): TextInjected => {
    const tabs = new Map<TabId, TabReads>()
    const trackUnsaved = (tabId: TabId, reads: TabReads): void => {
      if (reads.edit !== undefined) {
        reads.edited ??= editing.unsaved.edit(sessionId, tabId)
      } else {
        reads.edited?.()
        delete reads.edited
      }
      if (editPhase(reads.edit?.draft) !== 'clean') {
        reads.unsaved ??= editing.unsaved.add(sessionId, tabId, (closing) => { actions.closing(tabId, closing) })
      } else {
        reads.unsaved?.()
        delete reads.unsaved
      }
    }
    const publishEdit = (tabId: TabId, reads: TabReads, edit: TabReads['edit'], result: EditResult = {}): void => {
      if (edit === undefined) delete reads.edit
      else reads.edit = edit
      if (result.version !== undefined) reads.version = result.version
      actions.edited(tabId, edit?.draft, result)
      trackUnsaved(tabId, reads)
    }
    /** End an operation that leaves the edited text, if there is one, as it is. */
    const settleEdit = (tabId: TabId, reads: TabReads, change: Partial<EditDraft>, result?: EditResult): void => {
      publishEdit(tabId, reads, reads.edit && { ...reads.edit, draft: { ...reads.edit.draft, saving: false, ...change } }, result)
    }
    /** Start an edit operation; a later one, the end of edit mode, or the end of the tab aborts it. */
    const beginEditWork = (reads: TabReads, signal: AbortSignal): AbortSignal => {
      reads.editWork.abort()
      reads.editWork = new AbortController()
      return AbortSignal.any([signal, reads.editWork.signal])
    }
    /** Read the complete file into memory; a Blob that cannot be read fails like the request for it. */
    const readContent = async (file: SessionFile, signal: AbortSignal): Promise<RemoteResult<{ data: Uint8Array; version: string }>> => {
      const result = await readAll(file, signal)
      if (!result.ok) return result
      const { data, version } = result.value
      try {
        return { ok: true, value: { data: new Uint8Array(await data.arrayBuffer()), version } }
      } catch (error) {
        return { ok: false, error: new RemoteError('gateway/internal', String(error), {}) }
      }
    }
    const endEdit = (tabId: TabId, reads: TabReads): void => {
      reads.editWork.abort()
      delete reads.comparedVersion
      publishEdit(tabId, reads, undefined)
    }
    // Reached with a live signal only: the record's end forgets the tab's
    // bucket and this bookkeeping in one listener, however often its body mounts.
    const readsOf = (tabId: TabId, signal: AbortSignal): TabReads => {
      const held = tabs.get(tabId)
      if (held !== undefined) return held
      const created: TabReads = {
        generation: 0, version: undefined, mode: 'text-pages', editWork: new AbortController(),
        group: new ResourceGroup(resources, (version) => { actions.resourceChanged(tabId, version) }),
      }
      tabs.set(tabId, created)
      signal.addEventListener('abort', () => {
        created.controller?.abort()
        endEdit(tabId, created)
        created.group.close()
        tabs.delete(tabId)
        actions.forget(tabId)
      }, { once: true })
      return created
    }
    const modeOf = (tabId: TabId, signal: AbortSignal, mode: DocumentLoadMode, rendererId?: string): TabReads => {
      const reads = readsOf(tabId, signal)
      if (reads.mode !== mode || reads.rendererId !== rendererId) {
        reads.controller?.abort()
        endEdit(tabId, reads)
        if (rendererId === undefined) delete reads.rendererId
        else reads.rendererId = rendererId
        reads.mode = mode
        reads.generation++
        reads.version = undefined
        actions.reset(tabId)
      }
      return reads
    }
    const loadPage = (tabId: TabId, file: SessionFile, offset: number, signal: AbortSignal, observedVersion?: string): void => {
      if (signal.aborted) return
      const reads = modeOf(tabId, signal, 'text-pages')
      const { generation } = reads
      actions.loading(tabId, 'text-pages', observedVersion)
      void read(file.sessionId, locationOf(file), offset, signal).then((result) => {
        if (signal.aborted || reads.generation !== generation) return
        if (!result.ok) {
          actions.failed(tabId, result.error)
          return
        }
        // Pages of two versions never meet: a newer file past the first line
        // restarts the walk from line 1, where the store adopts the new version.
        if (offset !== 1 && reads.version !== undefined && result.value.version !== reads.version) {
          restart(tabId, file, signal, observedVersion)
          return
        }
        reads.version = result.value.version
        actions.page(tabId, result.value)
      })
    }
    const loadAll = (
      tabId: TabId, file: SessionFile, signal: AbortSignal, observedVersion?: string,
    ): void => {
      if (signal.aborted) return
      const reads = modeOf(tabId, signal, 'bytes-complete')
      reads.controller?.abort()
      const controller = new AbortController()
      reads.controller = controller
      const lifetime = AbortSignal.any([signal, controller.signal])
      actions.loading(tabId, 'bytes-complete', observedVersion)
      void readAll(file, lifetime).then((result) => {
        if (lifetime.aborted) return
        if (!result.ok) {
          actions.failed(tabId, result.error)
          return
        }
        const file = result.value
        reads.version = file.version
        actions.complete(tabId, file)
      }, (error: unknown) => {
        if (lifetime.aborted) return
        actions.failed(tabId, Object.assign(
          new Error(error instanceof Error ? error.message : String(error), { cause: error }),
          { name: 'RemoteError', isDSHRemoteError: true as const, code: 'gateway/internal' as const, details: {} },
        ))
      })
    }
    const restart = (
      tabId: TabId, file: SessionFile, signal: AbortSignal, observedVersion?: string, mode: DocumentLoadMode = 'text-pages',
    ): void => {
      if (signal.aborted) return
      const reads = readsOf(tabId, signal)
      reads.controller?.abort()
      endEdit(tabId, reads)
      reads.generation += 1
      reads.version = undefined
      actions.reset(tabId)
      if (mode === 'text-pages') loadPage(tabId, file, 1, signal, observedVersion)
      else loadAll(tabId, file, signal, observedVersion)
    }
    return {
      addResource: (tabId, address, signal) => {
        if (!signal.aborted) readsOf(tabId, signal).group.add(address)
      },
      setResources: (tabId, addresses, signal) => {
        if (!signal.aborted) readsOf(tabId, signal).group.set(addresses)
      },
      loadPage, reloadPages: restart, loadAll,
      prepareRenderer: (tabId, signal, rendererId, observedVersion, reload = false) => {
        if (signal.aborted) return
        modeOf(tabId, signal, 'renderer', rendererId)
        if (reload) actions.reset(tabId)
        actions.loading(tabId, 'renderer', observedVersion, rendererId)
      },
      reloadAll: (tabId, file, signal, observedVersion) => { restart(tabId, file, signal, observedVersion, 'bytes-complete') },
      loadEdit: (tabId, file, signal, observedVersion, discard = false) => {
        if (signal.aborted) return
        const reads = modeOf(tabId, signal, 'text-pages')
        const alreadyCompared = observedVersion !== undefined && reads.comparedVersion === observedVersion
        if (!discard && reads.edit?.draft.dirty === true && alreadyCompared) return
        // A page still in flight must not join the complete text or restart the preview.
        reads.generation += 1
        const replaces = reads.edit === undefined || (discard && reads.edit.draft.dirty)
        const lifetime = beginEditWork(reads, signal)
        actions.editLoading(tabId, replaces ? 'replace' : 'refresh')
        void readContent(file, lifetime).then((result) => {
          if (lifetime.aborted) return
          const { edit } = reads
          // Text typed since the read started counts as well.
          const unsaved = !replaces && edit?.draft.dirty === true
          const fail = (failure: EditFailure): void => {
            settleEdit(tabId, reads, {}, { failure })
          }
          if (!result.ok) {
            fail({ kind: 'load', error: result.error, failedDiskVersion: observedVersion })
            return
          }
          const { data, version } = result.value
          if (!replaces && edit !== undefined && sameBytes(data, edit.data)) {
            delete reads.comparedVersion
            settleEdit(tabId, reads, { outsideChange: false, saveConflict: undefined }, { version, observedVersion })
            return
          }
          if (unsaved) {
            reads.comparedVersion = observedVersion
            settleEdit(tabId, reads, { outsideChange: true })
            return
          }
          const decoded = decodeUtf8(data)
          if (decoded === undefined) {
            fail({ kind: 'not-utf8', failedDiskVersion: observedVersion })
            return
          }
          const { text, ...document } = decoded
          delete reads.comparedVersion
          const draft = { document, dirty: false, saving: false, outsideChange: false }
          publishEdit(tabId, reads, { draft, data }, { version, text, observedVersion })
        })
      },
      exitEdit: (tabId) => {
        const reads = tabs.get(tabId)
        if (reads !== undefined) endEdit(tabId, reads)
      },
      setDirty: (tabId, dirty) => {
        const reads = tabs.get(tabId)
        if (reads?.edit === undefined || reads.edit.draft.dirty === dirty) return
        if (!dirty) delete reads.comparedVersion
        const draft = { ...reads.edit.draft, dirty, ...(!dirty ? { outsideChange: false } : {}) }
        reads.edit = { ...reads.edit, draft }
        actions.dirtied(tabId, draft)
        trackUnsaved(tabId, reads)
      },
      cancelSaveConflict: (tabId) => {
        const reads = tabs.get(tabId)
        if (reads?.edit?.draft.saveConflict === undefined) return
        const draft = { ...reads.edit.draft, saveConflict: undefined }
        reads.edit = { ...reads.edit, draft }
        actions.dirtied(tabId, draft)
        trackUnsaved(tabId, reads)
      },
      saveEdit: async (tabId, file, signal, text) => {
        const reads = tabs.get(tabId)
        if (signal.aborted || reads?.edit === undefined || reads.version === undefined || reads.edit.draft.saving) return false
        const { draft: { document, saveConflict }, data: base } = reads.edit
        const force = saveConflict !== undefined
        let replaced: string | null = reads.version
        const lifetime = beginEditWork(reads, signal)
        settleEdit(tabId, reads, { saving: true, saveConflict: undefined })
        if (force) {
          const disk = await editing.stat(file, lifetime)
          if (lifetime.aborted) return false
          if (!disk.ok && disk.error.code !== 'workspace-file/not-found') {
            settleEdit(tabId, reads, { dirty: true }, { failure: { kind: 'save', error: disk.error } })
            return false
          }
          replaced = disk.ok ? disk.value.version : null
        }
        const data = encodeUtf8(text, document)
        let result = await editing.write(file, data, replaced, lifetime)
        let conflictKind: 'modified' | 'deleted' = 'modified'
        const aborted = (): boolean => lifetime.aborted
        if (!lifetime.aborted && !result.ok && result.error.code === 'workspace-file/conflict') {
          const disk = await readContent(file, lifetime)
          if (aborted()) return false
          if (!force && disk.ok && sameBytes(disk.value.data, base)) {
            result = await editing.write(file, data, disk.value.version, lifetime)
          } else if (!disk.ok && disk.error.code === 'workspace-file/not-found') {
            conflictKind = 'deleted'
          }
        }
        if (aborted()) return false
        if (!result.ok) {
          if (result.error.code === 'workspace-file/conflict') settleEdit(tabId, reads, { dirty: true, saveConflict: conflictKind })
          // The Host may have stored the text before its answer was lost, so text that was undone meanwhile is unsaved, too.
          else settleEdit(tabId, reads, { dirty: true }, { failure: { kind: 'save', error: result.error } })
          return false
        }
        const { version } = result.value
        delete reads.comparedVersion
        // Text typed or undone since the save started is unsaved; `dirty` holds until the viewer has compared it.
        const draft = { ...reads.edit.draft, saving: false, outsideChange: false, saveConflict: undefined, dirty: true }
        publishEdit(tabId, reads, { draft, data }, { version, text })
        return true
      },
    }
  }
  const faces = new WeakMap<BoundActions<TextStore>, TextInjected>()
  return (sessionId, actions) => {
    const face = faces.get(actions) ?? create(sessionId, actions)
    faces.set(actions, face)
    return face
  }
}
