/**
 * Renders stored pages against live file metadata. Keep loaded content on metadata failure and hand
 * directories to the file browser. A document handling Escape must prevent the default so the navigator
 * stays open.
 * @see [How it reads](../../README.md#how-it-reads)
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import clsx from 'clsx'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRenderFactories, PropsRenderSlots, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  FileTypeIcon, IconNowrapFillRegular, IconPauseOutlineRegular, IconPlayOutlineRegular,
  IconRefreshOutlineRegular, IconWrapFillRegular, Menu, Tooltip, classifyFileType,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { pathPartsOf, resolveWorkingDirectory } from '@deepseek-ai/dsh-util-workspace-path'
import type {} from '@deepseek-ai/dsh-working-directory/types'
// The `files` page type's parameters travel with an open of that kind.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-files/client'
import type { TextInjected } from './face.ts'
import { revealableDirectory } from './directory-handoff.ts'
import { EditNotice, SaveConflictDialog, UnsavedDialog } from './EditNotices.tsx'
import { emptyFailureRecourse, failureLine, namesDirectory } from './failure-line.ts'
import { LoadingIndicator } from './LoadingIndicator.tsx'
import { PreviewFrame } from './PreviewFrame.tsx'
import { hostFileOf } from './rpc.ts'
import { diskChanged, editPhase, type TextStore } from './store.ts'
import type { DocumentContent, DocumentEditController, DocumentScrollNavigation } from './document/contract.ts'
import { binaryDocumentPath, matchingDocumentPreviews } from './document/registry.ts'
import type { DocumentPreviewDefinition } from './document/registry.ts'
import { unviewableBinaryPath } from './document/unviewable.ts'
import { CODE_BODY_ID } from './code/index.ts'
import { clearLineMark, loadedPages, lastLineLoaded, markLine, scrollToLine } from './text/lines.ts'
import css from './TextPreview.module.css'

export { loadedPages, lastLineLoaded, scrollToLine } from './text/lines.ts'
export type { LoadedPage } from './text/lines.ts'

/** Private registration inputs; the framework binds each `hooks` source to its `use<Name>` hook. */
export interface TextPreviewInjected extends TextInjected {
  /** Whether opening a resource shows a tab that this Session already has. @param address - complete resource address. */
  readonly isOpen: (address: string) => boolean
  readonly hooks: {
    /** The registered document renderers, bound to `useDocumentPreviews`. */
    readonly documentPreviews: ObservableSnapshot<readonly DocumentPreviewDefinition[]>
    /** Whether the `files` page type is registered to show a directory, bound to `useDirectoryPreviews`. */
    readonly directoryPreviews: ObservableSnapshot<boolean>
  }
}

/** The body's composed props: the tab, its navigation, the shared store and face, and copy. */
export type TextPreviewProps =
  & PropsRuntime<'sidebar.right.pane.tab'>
  & PropsRenderSlots<
    | 'sidebar.right.tab.document' | 'sidebar.right.tab.document.action' | 'sidebar.right.tab.document.actions'
    | 'sidebar.right.tab.document.unpreviewable'
  >
  & PropsRenderFactories
  & PropsStore<TextStore>
  & InjectFace<TextPreviewInjected>
  & PropsLocale<'sidebarDocumentPreview'>

/**
 * The text type's body, registered under `sidebar.right.pane.tab` as `text`.
 * @param props - composed slot props.
 * @returns the content read so far with its controls, or a progress line.
 */
export function TextPreview({
  useTabInfo, useResource, useStore, actions, loadPage, reloadPages,
  loadAll, reloadAll, prepareRenderer, loadEdit, exitEdit, setDirty, cancelSaveConflict, saveEdit, isOpen,
  useDocumentPreviews, renderSlot, renderFactorySlot, t,
  addResource, setResources, useContextMenu, sessionId, useDirectoryPreviews, useSession, useProjection,
}: TextPreviewProps): ReactNode {
  const { tab, panel } = useTabInfo()
  const { getTriggerProps } = useContextMenu()
  const { navigation, signal } = tab
  const meta = useResource<'file'>(tab.contentId)
  const canRead = meta.status !== 'none'
  const file = useMemo(() => hostFileOf(tab.contentId), [tab.contentId])
  const state = useStore(s => s.byTab[tab.id])
  const definitions = useDocumentPreviews(value => value)
  const unviewable = useMemo(() => unviewableBinaryPath(file.path), [file.path])
  const candidates = useMemo(() => {
    const matched = matchingDocumentPreviews(definitions, file.path)
    if (matched.length > 0 && binaryDocumentPath(definitions, file.path)) return matched
    if (matched.length === 0 && unviewable) return matched
    const fallback = definitions.find(definition => definition.id === CODE_BODY_ID)
    return fallback === undefined || matched.includes(fallback) ? matched : [...matched, fallback]
  }, [definitions, file.path, unviewable])
  const selected = candidates.find(candidate => candidate.id === state?.rendererId) ?? candidates[0]
  const mode = selected?.loading
  const contentRendererId = mode === 'renderer' ? selected?.id : undefined
  const current = (state?.mode ?? 'text-pages') === mode && state?.contentRendererId === contentRendererId ? state : undefined
  const add = useCallback((address: string) => {
    addResource(tab.id, address, signal)
  }, [addResource, tab.id, signal])
  const set = useCallback((addresses: readonly string[]) => {
    setResources(tab.id, [tab.contentId, ...addresses], signal)
  }, [setResources, tab.id, tab.contentId, signal])
  useEffect(() => {
    set([])
  }, [set, selected?.id])
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const [scrollport, setScrollport] = useState<HTMLElement | null>(null)
  const [scrollportRevision, setScrollportRevision] = useState(0)
  const navigationRef = useRef<DocumentScrollNavigation | undefined>(undefined)
  const storedScrollTopRef = useRef(0)
  const [menuOpen, setMenuOpen] = useState(false)
  const absolutePath = meta.value?.absolutePath ?? current?.complete?.absolutePath
  const displayPath = absolutePath ?? file.path
  // Contributions that hand the file to the Host wait for its Host path and carry its explicit hostId.
  const hostField = file.hostId === undefined ? {} : { hostId: file.hostId }
  const fileOwner = absolutePath === undefined ? undefined : { absolutePath, ...hostField }
  // Every tab of this type is a `file` resource address, so its params are the
  // `file` type's; the union is narrowed on the one field read, not validated.
  const line = navigation.params !== undefined && 'line' in navigation.params ? navigation.params.line : undefined
  const pages = current?.pages
  const loaded = useMemo(() => loadedPages(pages ?? {}), [pages])
  const loadedThrough = lastLineLoaded(loaded)
  const hasContent = mode === 'renderer' ? current?.version !== undefined : loaded.length > 0 || current?.complete !== undefined
  storedScrollTopRef.current = state?.scrollTop ?? 0
  const bindBody = useCallback((body: HTMLDivElement | null): void => {
    const previous = bodyRef.current
    bodyRef.current = body
    setScrollport(current => current === null || current === previous ? body : current)
  }, [])
  const bindScrollport = useCallback((scrollport: HTMLElement | null, owned?: DocumentScrollNavigation): void => {
    const next = scrollport ?? bodyRef.current
    setScrollport(next)
    setScrollportRevision(revision => revision + 1)
    navigationRef.current = owned
    if (owned !== undefined) owned.restoreScroll(storedScrollTopRef.current)
    else if (next !== null) next.scrollTop = storedScrollTopRef.current
  }, [])

  // First mount reads the first page; a body coming back to a tab with content
  // reads nothing, because the store outlives the body.
  const started = current !== undefined
  useEffect(() => {
    if (started || !canRead || mode === undefined || selected === undefined) return
    if (mode === 'text-pages') loadPage(tab.id, file, 1, signal, meta.value?.version)
    else if (mode === 'bytes-complete') loadAll(tab.id, file, signal, meta.value?.version)
    else prepareRenderer(tab.id, signal, selected.id, meta.value?.version)
  }, [started, tab.id, file, signal, loadPage, loadAll, prepareRenderer, canRead, mode, selected, meta.value?.version])

  // Come back where the reader was once there is content to scroll: on a remount,
  // after a reload rebuilt the content, after the selected renderer changed, or
  // after another text page arrived. The offset only moves down to the remembered
  // one, and the next page is read while the remembered offset lies past the
  // loaded pages. A line navigation not answered yet positions the body itself.
  // Scroll writes preserve every identity here, so they never re-land.
  useEffect(() => {
    const body = scrollport
    if (!hasContent || body === null || state === undefined) return
    if (mode === 'text-pages' && line !== undefined && current?.revision !== navigation.revision) return
    const top = Math.max(body.scrollTop, state.scrollTop)
    // A renderer-owned scrollport lands after its own layout measurement; its
    // current height bounds the offset the loaded pages can reach.
    const owned = navigationRef.current
    if (owned !== undefined) owned.restoreScroll(top)
    else body.scrollTop = top
    const reached = owned === undefined ? body.scrollTop : body.scrollHeight - body.clientHeight
    if (mode === 'text-pages' && reached + 1 < state.scrollTop && current !== undefined
      && !current.eof && !current.loading && current.failure === undefined && canRead) {
      loadPage(tab.id, file, loadedThrough + 1, signal, meta.value?.version)
    }
  }, [hasContent, selected?.id, pages, current?.revision, scrollport])

  // Answer a navigation once: a line the pages do not reach yet loads the next
  // page (again, until the pages cover it or the file ends); a line they hold
  // is scrolled to and marked with a fading band. A renderer without source-line
  // anchors answers it without moving. The store remembers the answer, so a
  // remount restores the reader's place instead.
  useEffect(() => {
    const body = scrollport
    if (current === undefined || body === null || current.revision === navigation.revision) return
    if (line === undefined || mode !== 'text-pages' || selected?.sourceLines !== true) {
      actions.navigated(tab.id, navigation.revision)
      return
    }
    if (line > loadedThrough && !current.eof) {
      if (!current.loading && current.failure === undefined && canRead) {
        loadPage(tab.id, file, loadedThrough + 1, signal, meta.value?.version)
      }
      return
    }
    if (navigationRef.current !== undefined) {
      navigationRef.current.revealLine(line)
    } else {
      const row = scrollToLine(body, line)
      if (row === undefined && line <= loadedThrough) return
      if (row !== undefined) markLine(body, row, line)
    }
    actions.navigated(tab.id, navigation.revision)
    // A DOM row has landed already, so the store holds it before any later
    // navigation reads it; a renderer-owned reveal scrolls after its next
    // measurement, and its scroll event records the landing.
    if (navigationRef.current === undefined) actions.scrolled(tab.id, body.scrollTop)
  }, [
    navigation.revision, line, loadedThrough, current?.eof, current?.loading, current?.failure, started,
    selected?.id, mode, file, canRead, meta.value?.version, scrollport, scrollportRevision,
  ])

  const rendererReload = useCallback((): void => {
    if (canRead && selected !== undefined) prepareRenderer(tab.id, signal, selected.id, meta.value?.version, true)
  }, [canRead, prepareRenderer, tab.id, signal, selected?.id, meta.value?.version])
  const diskVersion = meta.value?.version
  const edit = state?.edit
  const editing = edit !== undefined
  const phase = editPhase(edit)
  const saving = phase === 'saving'
  const saveConflict = edit?.saveConflict
  const outsideChange = edit?.outsideChange === true && saveConflict === undefined
  const diverged = current?.version !== undefined && diskVersion !== undefined && diskChanged(current, diskVersion)
  const changed = diverged || state?.resourcesDirty === true
  // A version that could not be read is not read again until the user asks.
  const unreadable = state?.editFailure !== undefined && state.editFailure.failedDiskVersion === diskVersion
  // An action that drops unsaved text waits until the user agrees or a pending save stores the text.
  const [waiting, setWaiting] = useState<(() => void) | undefined>(undefined)
  const guardUnsaved = useCallback((action: () => void): void => {
    if (phase === 'clean') action()
    else setWaiting(() => action)
  }, [phase])
  const reloadNow = useCallback((): void => {
    if (!canRead) return
    if (editing) loadEdit(tab.id, file, signal, diskVersion, true)
    else if (mode === 'text-pages') reloadPages(tab.id, file, signal, diskVersion)
    else if (mode === 'bytes-complete') reloadAll(tab.id, file, signal, diskVersion)
    else rendererReload()
  }, [canRead, editing, mode, loadEdit, reloadPages, reloadAll, rendererReload, tab.id, file, signal, diskVersion])
  const reload = useCallback((): void => { guardUnsaved(reloadNow) }, [guardUnsaved, reloadNow])
  const selectViewer = useCallback((id: string): void => {
    setMenuOpen(false)
    if (id === selected?.id) return
    guardUnsaved(() => {
      exitEdit(tab.id)
      actions.selected(tab.id, id)
    })
  }, [actions, tab.id, selected?.id, guardUnsaved, exitEdit])
  const navigate = useCallback((address: string): void => {
    const open = (): void => { tab.actions.openResource(address, { replaceTab: true }) }
    // The tab that already shows the file comes to the front, so this one stays as it is.
    if (isOpen(address)) {
      open()
      return
    }
    guardUnsaved(() => {
      exitEdit(tab.id)
      open()
    })
  }, [tab.id, tab.actions, guardUnsaved, exitEdit, isOpen])
  const forceSave = useCallback((): void => { navigationRef.current?.save?.() }, [])
  const cancelConflict = useCallback((): void => { cancelSaveConflict(tab.id) }, [cancelSaveConflict, tab.id])
  const keepEditing = useCallback((): void => {
    setWaiting(undefined)
    actions.closing(tab.id, false)
  }, [actions, tab.id])
  const discard = useCallback((): void => {
    setWaiting(undefined)
    // Without an action the tab itself is closing, which follows once the draft is gone.
    if (waiting === undefined) exitEdit(tab.id)
    else waiting()
  }, [waiting, exitEdit, tab.id])
  const closeViewerMenu = useCallback((): void => { setMenuOpen(false) }, [])
  useEffect(() => tab.actions.bindCommands({ refresh: reload }), [tab.actions, reload])
  // A link may name a directory, which the Host refuses to read as a file: the
  // tab hands its place to the file browser, which reveals that folder. When
  // the browser is already open, the open focuses it and this tab closes. A
  // folder the browser cannot take — no `files` page registered, another
  // Session's workspace, or a folder that Session's tree cannot expand to (it
  // lies outside the tree, is the tree's root itself, or carries a `..`
  // segment) — keeps this tab and the failure that says what could not be read.
  const directory = namesDirectory(meta.failure) || namesDirectory(current?.failure)
  const host = useProjection('workingDirectoryHost') ?? undefined
  const cwd = resolveWorkingDirectory(useProjection('workingDirectory'), useSession(s => s.cwd))
  const browsable = useDirectoryPreviews(registered => registered)
  const handOver = !editing && directory && browsable && revealableDirectory(file, sessionId, host?.cwd ?? cwd, host?.id)
  useEffect(() => {
    if (!handOver) return
    tab.actions.openTab('files', { params: { path: file.path }, replaceTab: true })
    tab.actions.close()
  }, [handOver, tab.actions, file])
  useEffect(() => {
    if (phase !== 'clean') return
    if (state?.closing) tab.actions.close()
    if (waiting === undefined) return
    setWaiting(undefined)
    waiting()
  }, [state?.closing, phase, waiting, tab.actions])
  // Clean text follows the disk. Unsaved text is compared with it, since a new version may hold the content it is based
  // on; any other outcome is a conflict. While a save is pending, the new version may be the one that it is writing.
  const follows = phase === 'clean' && current?.autoRefresh === true && changed && !unreadable && meta.status === 'live'
  const compares = phase === 'unsaved' && diverged && !unreadable && meta.status === 'live'
  useEffect(() => {
    if (current === undefined || current.loading) return
    if (follows) reloadNow()
    if (compares) loadEdit(tab.id, file, signal, diskVersion)
  }, [follows, compares, current?.loading, reloadNow, loadEdit, tab.id, file, signal, diskVersion])
  const replacing = state?.editLoading === 'replace'
  const editController = useMemo((): DocumentEditController | undefined => {
    // Metadata may go away while the file is edited, which must not drop the text.
    if (selected?.loading !== 'text-pages' || (!canRead && !editing)) return undefined
    return {
      editing, document: edit?.document, dirty: edit?.dirty, saving, loading: replacing,
      onEnterEdit: () => {
        // The edited text belongs to this viewer, so one registered later must not take the tab over.
        actions.selected(tab.id, selected.id)
        loadEdit(tab.id, file, signal, diskVersion)
      },
      onExitEdit: () => { guardUnsaved(() => { exitEdit(tab.id) }) },
      onDirtyChange: (value) => { setDirty(tab.id, value) },
      onSave: text => saveEdit(tab.id, file, signal, text),
    }
  }, [
    canRead, selected, editing, edit?.document, edit?.dirty, saving, replacing,
    actions, loadEdit, exitEdit, setDirty, saveEdit, guardUnsaved, tab.id, file, signal, diskVersion,
  ])
  const content = useMemo((): DocumentContent | undefined => {
    if (mode === 'renderer') {
      if (current === undefined) return undefined
      const revision = current.loadRevision
      return { kind: 'renderer', revision, reload: rendererReload,
        failed: () => { actions.rendererFailed(tab.id, revision) },
        loaded: (version) => { actions.rendered(tab.id, revision, version) } }
    }
    if (mode === 'bytes-complete') {
      return current?.complete === undefined ? undefined : {
        kind: 'bytes', data: current.complete.data,
      }
    }
    if (current === undefined || loaded.length === 0) return undefined
    return { kind: 'text', pages: loaded, text: loaded.filter(page => page.lines > 0).map(page => page.text).join('\n'), eof: current.eof }
  }, [mode, loaded, current?.complete, current?.eof, current?.loadRevision, rendererReload, actions, tab.id])

  const frame = {
    path: displayPath,
    pathTrigger: getTriggerProps({
      kind: 'file',
      value: {
        sessionId: file.sessionId,
        path: displayPath,
        paneId: panel.id,
        ...hostField,
        ...(line === undefined ? {} : { line }),
      },
    }),
    useTabInfo,
    renderFactorySlot,
    onNavigate: navigate,
  }
  const handoff = fileOwner !== undefined && renderSlot('sidebar.right.tab.document.actions', fileOwner)

  // The tab is on its way to the file browser: it shows the ordinary progress
  // line rather than the file's failure, which never described what the reader
  // asked for.
  if (handOver) {
    return (
      <PreviewFrame {...frame} handoff={handoff} data-textpreview-state="directory" data-textpreview-url={tab.contentId}>
        <div className={css.status}>
          <LoadingIndicator label={t('loading')} />
        </div>
      </PreviewFrame>
    )
  }
  // A known binary suffix with no matching renderer never reads: no code viewer
  // fallback, no viewer control, only the path, the unsupported line, and the
  // contributions that hand the file to the Host.
  if (selected === undefined && unviewable) {
    const { name: unsupportedName } = pathPartsOf(displayPath)
    return (
      <PreviewFrame {...frame} handoff={handoff} data-textpreview-state="unsupported" data-textpreview-url={tab.contentId}>
        <div className={css.body} data-textpreview-body>
          <div className={css.empty} data-textpreview-unsupported>
            <FileTypeIcon kind={classifyFileType(unsupportedName)} size={36} className={css.emptyIcon} />
            <p className={css.emptyLine}>{t('unsupportedFile')}</p>
            {fileOwner !== undefined && renderSlot('sidebar.right.tab.document.unpreviewable', fileOwner)}
          </div>
        </div>
      </PreviewFrame>
    )
  }
  if (state === undefined || selected === undefined) {
    return (
      <PreviewFrame {...frame} handoff={handoff} data-textpreview-state="loading">
        <div className={css.status}>
          {meta.status === 'none'
            ? <p className={css.statusLine}>{t('resourceUnavailable')}</p>
            : <LoadingIndicator label={t('loading')} />}
        </div>
      </PreviewFrame>
    )
  }
  const next = loadedThrough + 1
  const { name } = pathPartsOf(displayPath)
  const loadNext = (): void => {
    if (!canRead || current?.loading || current?.eof) return
    loadPage(tab.id, file, next, signal, meta.value?.version)
  }
  return (
    <PreviewFrame
      {...frame}
      data-textpreview-state="text"
      data-textpreview-url={tab.contentId}
      data-document-preview={selected.id}
      banner={meta.failure !== undefined && hasContent && !outsideChange && saveConflict === undefined
        ? (
          // The file's metadata failed — gone, or its workspace unknown — which
          // outranks a pending change; the pages already read stay under it.
          // With nothing read the body's own failure already says it, so the
          // bar would only repeat the same line.
          <p className={css.changed} data-textpreview-meta-failed={meta.failure.code}>
            <span>{failureLine(t, meta.failure)}</span>
            <button
              type="button"
              className={css.action}
              data-textpreview-reload-now
              onClick={reload}
            >
              {t('reloadNow')}
            </button>
          </p>
        )
        : changed && state.editLoading === undefined && phase === 'clean' && !(editing && follows) && (
          <p className={css.changed} data-textpreview-changed>
            <span>{t('changed')}</span>
            <button
              type="button"
              className={css.action}
              data-textpreview-reload-now
              onClick={reload}
            >
              {t('reloadNow')}
            </button>
          </p>
        )}
      tools={(
        <>
          {candidates.length > 1
            && (
              <Menu
                open={menuOpen}
                anchor={(
                  <button type="button" className={clsx(css.tool, css.viewerTool)} aria-label={t('openWith')} title={selected.title()} data-document-viewer-menu onClick={() => { setMenuOpen(value => !value) }}>
                    {selected.title()}
                  </button>
                )}
                items={candidates.map(candidate => ({ id: candidate.id, label: candidate.title() }))}
                selectedId={selected.id}
                onSelect={selectViewer}
                onClose={closeViewerMenu}
                align="end"
                portal
                dense
              />
            )}
          {selected.wrap === true && (
            // The tooltip names the action while the stable aria name and
            // `aria-pressed` expose the control and its current state.
            <Tooltip label={t(state.wrap ? 'wrap.disable' : 'wrap.enable')} side="bottom" delayMs={500}>
              <button
                type="button"
                className={css.tool}
                aria-pressed={state.wrap}
                aria-label={t('wrap.aria')}
                data-textpreview-tool="wrap"
                onClick={() => {
                  actions.toggledWrap(tab.id)
                  // Wrapping reflows the lines under a line mark without resizing its scrollport.
                  const body = scrollport
                  /* v8 ignore next -- callback refs bind the scrollport during commit, before user input. */
                  if (body !== null) clearLineMark(body)
                }}
              >
                {state.wrap ? <IconNowrapFillRegular /> : <IconWrapFillRegular />}
              </button>
            </Tooltip>
          )}
          {content !== undefined && renderSlot('sidebar.right.tab.document.action', { content }, { entryKey: selected.id, hookContext: useTabInfo })}
          <span hidden>
            <Tooltip label={t(state.autoRefresh ? 'autoRefresh.disable' : 'autoRefresh.enable')} side="bottom" delayMs={500}>
              <button type="button" className={css.tool} aria-label={t('autoRefresh')}
                aria-pressed={state.autoRefresh} data-textpreview-tool="auto-refresh"
                onClick={() => { actions.toggledAutoRefresh(tab.id) }}>
                {state.autoRefresh ? <IconPauseOutlineRegular /> : <IconPlayOutlineRegular />}
              </button>
            </Tooltip>
          </span>
          {/* Preview and file-tree refresh controls own different reload lifecycles and locale namespaces. */}
          {/* jscpd:ignore-start */}
          <Tooltip label={t('reload')} shortcutKeys={tab.refreshShortcut?.keys} side="bottom" delayMs={500}>
            <button
              type="button"
              className={css.tool}
              aria-label={t('reload')}
              data-textpreview-tool="reload"
              aria-keyshortcuts={tab.refreshShortcut?.aria}
              onClick={reload}
            >
              <IconRefreshOutlineRegular />
            </button>
          </Tooltip>
          {/* jscpd:ignore-end */}
        </>
      )}
      handoff={handoff}
    >
      <div
        ref={bindBody}
        className={clsx(css.body, state.wrap && css.wrap)}
        data-textpreview-body
        data-textpreview-wrap={state.wrap ? '' : undefined}
        onScrollCapture={(event) => {
          const body = scrollport
          /* v8 ignore next -- callback refs bind the scrollport during commit, before user input. */
          if (body === null) return
          if (event.target !== body) return
          // Shorter or emptied content pins the body to its end below the remembered
          // offset; that clamp is layout, not the reader, so the offset survives it.
          const clamped = body.scrollTop >= body.scrollHeight - body.clientHeight - 1
            && body.scrollTop < state.scrollTop
          if (!clamped) actions.scrolled(tab.id, body.scrollTop)
          if (mode === 'text-pages' && current?.failure === undefined && body.clientHeight > 0
            && body.scrollTop + body.clientHeight >= body.scrollHeight - 1) loadNext()
        }}
      >
        <EditNotice
          t={t}
          outsideChange={outsideChange}
          failure={state.editFailure}
        />
        {mode !== 'renderer' && !hasContent && current?.failure === undefined && (
          <LoadingIndicator label={t('loading')} />
        )}
        {content !== undefined && renderSlot('sidebar.right.tab.document', {
          resourceAddress: tab.contentId, content, wrap: state.wrap, scrollportRef: bindScrollport,
          addResource: add, setResources: set, edit: editController,
        }, {
          entryKey: selected.id, hookContext: useTabInfo,
          fallback: <p className={css.statusLine}>{t('rendererUnavailable', { name: selected.title() })}</p>,
        })}
        {current?.failure !== undefined && (hasContent
          ? (
            <p className={css.statusLine} data-textpreview-failed={current.failure.code}>
              <span>{failureLine(t, current.failure)}</span>
              <button
                type="button"
                className={css.action}
                data-textpreview-retry
                onClick={loadNext}
              >
                {t('retry')}
              </button>
            </p>
          )
          : (
            // With no content, the failure names its recourse: retry the
            // selected renderer's read when a second read may resolve it, hand
            // a file this preview cannot render to the unpreviewable
            // contributions, and offer nothing for a path with nothing to show.
            // Metadata observation remains owned by the resource provider.
            <div className={css.empty} data-textpreview-failed={current.failure.code}>
              <FileTypeIcon kind={classifyFileType(name)} size={36} className={css.emptyIcon} />
              <p className={css.emptyLine}>{failureLine(t, current.failure)}</p>
              {emptyFailureRecourse(current.failure) === 'open' && fileOwner !== undefined
                && renderSlot('sidebar.right.tab.document.unpreviewable', fileOwner)}
              {emptyFailureRecourse(current.failure) === 'retry' && (
                <button
                  type="button"
                  className={css.retry}
                  data-textpreview-retry
                  onClick={reload}
                >
                  <IconRefreshOutlineRegular size={14} />
                  {t('retry')}
                </button>
              )}
            </div>
          ))}
        {mode === 'text-pages' && current !== undefined && loaded.length > 0 && !current.eof && current.failure === undefined && (
          <button
            type="button"
            className={css.more}
            disabled={current.loading}
            data-textpreview-more
            onClick={loadNext}
          >
            {current.loading ? <LoadingIndicator inline label={t('loading')} /> : t('loadMore')}
          </button>
        )}
      </div>
      <UnsavedDialog
        t={t}
        open={tab.visible && phase !== 'clean' && (waiting !== undefined || state.closing === true)}
        onCancel={keepEditing}
        onDiscard={discard}
      />
      <SaveConflictDialog
        t={t}
        open={tab.visible && saveConflict !== undefined}
        deleted={saveConflict === 'deleted'}
        onCancel={cancelConflict}
        onForceSave={forceSave}
      />
    </PreviewFrame>
  )
}
