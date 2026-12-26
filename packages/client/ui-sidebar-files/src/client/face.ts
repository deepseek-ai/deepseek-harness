/**
 * Coordinates directory reads and search per pane. A new query or preference change aborts the previous
 * search and invalidates its result. Preserve separate scroll positions for the tree and search results.
 * @see [Search](../../README.md#search)
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ClientRemote, RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { PaneId, TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { SidebarRightTabNavigation } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { relativeDirectoryUnder, sessionFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import {
  childPath, locateFile, relativeFileOf, type DirLevel, type FilesSearchResult, type FilesStoreInstance,
} from './store.ts'
import type { WorkspaceFileWatchFrame, WorkspaceLocation } from '@deepseek-ai/dsh-api-workspace-files/types'
import { RemoteError, remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import { DirectoryNode } from './directory-node.ts'
import { FILL_BELOW, FULLSCREEN_QUERY } from './navigator-layout.ts'
import type { WorkspaceSearchPreferenceBook } from './search-preferences.ts'
import { enabledPaths, type WorkspaceSearchPreferences } from './search-rules.ts'
import type { SearchWorkspace } from './search-workspace.ts'
import { buildSearchTree } from './search-tree.ts'

/**
 * The box an element is laid out in: its nearest ancestor that generates one,
 * passing over wrappers drawn with `display: contents`.
 * @param element - the laid-out element.
 * @returns that ancestor, or `null` for a detached element.
 */
function layoutParent(element: HTMLElement): HTMLElement | null {
  let parent = element.parentElement
  while (parent !== null && getComputedStyle(parent).display === 'contents') parent = parent.parentElement
  return parent
}

/**
 * Observe one directory without recursively watching its descendants.
 * @param sessionId - Session authorizing the directory watch.
 * @param location - target host and absolute directory path.
 * @param signal - node lifetime.
 * @returns readiness and invalidation notifications.
 */
export type WatchWorkspaceDirectory = (
  sessionId: SessionId,
  location: WorkspaceLocation,
  signal: AbortSignal,
) => AsyncIterable<'ready' | 'change'>

/**
 * Bind directory observation to the Remote stream supervisor.
 * @param remote - Client Remote with workspace file streams.
 * @returns a watcher that awaits stream disposal when its node ends.
 */
export function createWatch(remote: ClientRemote): WatchWorkspaceDirectory {
  return async function* (sessionId, location, signal) {
    const aborted = (): boolean => signal.aborted
    if (aborted()) return
    const stream = remote.$stream<WorkspaceFileWatchFrame>({
      name: `directory ${location.path}`,
      open: lifetime => remote.workspaceFiles.changes(sessionId, location, lifetime),
      ended: () => /* plain-error: local stream-end sentinel classified as terminal by the Gateway supervisor */ new Error(
        `Directory watch ended: ${location.path}`,
      ),
    })
    const abort = (): void => { void stream.dispose() }
    signal.addEventListener('abort', abort, { once: true })
    try {
      for await (const item of stream) {
        if (aborted()) return
        if (item.value.kind === 'ready') item.accept()
        yield item.value.kind
      }
    } finally {
      signal.removeEventListener('abort', abort)
      await stream.dispose()
    }
  }
}

/**
 * One directory listing, bound to a Remote face.
 * A Remote call does not reject — the result carries the failure.
 */
export type ListWorkspaceDirectory = (
  sessionId: SessionId,
  location: WorkspaceLocation,
  signal: AbortSignal,
) => Promise<RemoteResult<DirLevel>>

/**
 * The slice of the Client Remote face this package calls: the `workspaceFiles`
 * namespace's `list`, exactly as the Host's generated client declares it.
 */
export type WorkspaceFilesListRemote = {
  readonly workspaceFiles: Pick<ClientRemote['workspaceFiles'], 'list'>
}

/**
 * Bind the listing to one Remote face.
 * @param remote - the Client Remote face carrying the `workspaceFiles` namespace.
 * @returns the listing the tree's face performs.
 */
export function createList(remote: WorkspaceFilesListRemote): ListWorkspaceDirectory {
  return async (sessionId, location, signal) => {
    const result = await remote.workspaceFiles.list(sessionId, location, signal)
    if (!result.ok) return result
    return { ok: true, value: { entries: result.value.entries, truncated: result.value.truncated } }
  }
}

/** The tree's injected business face, as the navigator receives it. */
export interface FilesInjected {
  /**
   * Register a navigator mounted for one tab in one pane, until the returned
   * release. A pane's records — the store's tree, the scroll offset, the file
   * revealed last — last while a navigator is registered there or an open tab,
   * judged by its `tabSignal`, whose latest navigator was there. Once neither
   * holds when the task ends, they are forgotten, the listing closes, and a
   * listing that settles afterwards writes nothing. A tab replaced in place
   * keeps them because its successor registers in the same task; floating or
   * docking a tab never ends them by itself.
   * @param paneId - the pane being drawn.
   * @param tabId - the tab the navigator is drawn for.
   * @param tabSignal - that tab's lifetime.
   * @returns the release.
   */
  readonly attach: (paneId: PaneId, tabId: TabId, tabSignal: AbortSignal) => () => void
  /**
   * Place this face beside a tab's content for the workspace command, while a
   * navigator that can draw a tree is mounted there, until the returned
   * release; the pane's records do not depend on it.
   * @param tabId - the tab whose content the navigator sits beside.
   * @returns the release.
   */
  readonly placeBeside: (tabId: TabId) => () => void
  /**
   * List an attached pane's tree at a workspace directory, with its watches,
   * while a navigator draws it. A tree the store keeps at that root is listed
   * again in place, its kept rows still drawn; one at another root, or none, is
   * replaced, resetting the scroll offset and the revealed file. A hold taken
   * in the same task as the last release, as a tab switch's next drawing does,
   * keeps the listing open and lists nothing.
   * @param paneId - the pane being drawn.
   * @param root - absolute path of the workspace root.
   * @param hostId - non-local execution host of `root`; omitted for the local filesystem.
   * @returns the release; the listing closes once no hold remains when the current task ends.
   */
  readonly hold: (paneId: PaneId, root: string, hostId?: string) => () => void
  /**
   * Refresh the open directory tree, and run the pane's search again when it
   * has a query, since its results are a snapshot of one search.
   * @param paneId - owning pane.
   */
  readonly refresh: (paneId: PaneId) => void
  /** Control automatic rereads without closing watches. @param paneId - owning pane. @param enabled - automatic-refresh setting. */
  readonly setAutoRefresh: (paneId: PaneId, enabled: boolean) => void
  /**
   * Open or collapse one directory, retaining intent during ancestor restoration.
   * @param paneId - the pane being drawn.
   * @param parentPath - the listed parent directory's exact tree key.
   * @param path - absolute directory path.
   * @param expanded - current expansion preferences, including descendants to restore.
   */
  readonly toggle: (paneId: PaneId, parentPath: string, path: string, expanded: readonly string[]) => void
  /**
   * Record where a pane's tree, or its search results while they are shown,
   * is scrolled to, without rendering anything.
   * @param paneId - the pane being drawn.
   * @param scrollTop - the scroll offset in px.
   */
  readonly scrolled: (paneId: PaneId, scrollTop: number) => void
  /**
   * Hide a pane's navigator; when its drawing held keyboard focus, the pane's
   * toggle takes it once the commit ends, as on Escape.
   * @param paneId - the pane to hide it in.
   */
  readonly hide: (paneId: PaneId) => void
  /**
   * Show a pane's navigator and its search bar, and give the field keyboard focus now,
   * or when it is next drawn; a pane drawn but not yet attached shows it once attached.
   * Focusing the always-visible files page leaves the pane's preview-navigator show choice unchanged.
   * A pane with no drawing recorded is left alone.
   * @param paneId - the pane whose search field takes focus.
   */
  readonly focus: (paneId: PaneId) => void
  /**
   * Record an attached pane's search text. Text with more than whitespace
   * searches the whole workspace with the workspace's current preferences,
   * aborting the pane's running search and dropping its answer; while it holds
   * such text, a change to those preferences searches again. Blank text ends
   * the search, aborting a running one, and the pane draws its tree again.
   * @param paneId - the pane being drawn.
   * @param cwd - the Session's working directory, which the search and its result tree are rooted at; a
   *   `hold` with another directory searches the held text again there.
   * @param query - the text as typed.
   * @param hostId - non-local execution host of `cwd`; omitted for the local filesystem.
   */
  readonly setQuery: (paneId: PaneId, cwd: string, query: string, hostId?: string) => void
  /**
   * Open or collapse one directory of a pane's search results, leaving the tree's own expansion alone.
   * @param paneId - the pane being drawn.
   * @param path - absolute directory path.
   */
  readonly toggleSearch: (paneId: PaneId, path: string) => void
  /**
   * Run an attached pane's search again with its current query and the
   * workspace's current preferences, as after a failure; a pane without a
   * query is left alone.
   * @param paneId - the pane being drawn.
   */
  readonly retrySearch: (paneId: PaneId) => void
  /**
   * Change the search preferences of a workspace for every Session and pane
   * rooted there. Only the fields the patch names change; the others keep
   * their value at the time of the call, not at the time the caller read them.
   * @param cwd - the Session's working directory.
   * @param patch - any of the exclusion rules, the hidden-entry choice, and the `.gitignore` choice.
   */
  readonly setSearchPreferences: (cwd: string, patch: Partial<WorkspaceSearchPreferences>) => void
  /**
   * Register the drawn search field, or with `null` as gone. Drawing takes
   * keyboard focus that `focus` asked for, or that the previous drawing's
   * field held when it went in the same task.
   * @param paneId - the pane being drawn.
   * @param input - the field, or `null` once it is removed.
   */
  readonly searchDrawn: (paneId: PaneId, input: HTMLElement | null) => void
  /**
   * Register the tree's scroll container as drawn for one tab, or with `null`
   * as gone. Drawing restores the pane's scroll offset for what it shows — the
   * tree, or the search results, each with its own offset — takes keyboard
   * focus that the previous drawing held when it went, and reveals the tab's
   * file in the tree unless the pane revealed it last. A drawing registers
   * again when it switches between the tree and the results.
   * @param paneId - the pane being drawn.
   * @param address - the tab's content address.
   * @param body - the scroll container, or `null` once it is removed.
   */
  readonly bodyDrawn: (paneId: PaneId, address: string, body: HTMLElement | null) => void
  /**
   * Point this pane's tree at a directory: expand it and its ancestors one
   * listed level at a time, mark its row, and scroll it into view. A page tab
   * that names a directory calls this when it opens, so a link to a folder
   * lands on the folder rather than at the workspace root.
   * @param paneId - the pane being drawn.
   * @param path - absolute path of the directory, or `undefined` to drop the mark.
   */
  readonly reveal: (paneId: PaneId, path: string | undefined) => void
  /**
   * Register the drawn row of the tab's file, or with `null` as gone; a reveal
   * that completed before the row was drawn scrolls it into view then.
   * @param paneId - the pane being drawn.
   * @param row - the row, or `null` once it is removed or no longer current.
   */
  readonly currentDrawn: (paneId: PaneId, row: HTMLElement | null) => void
  /**
   * Register a navigator's element, or with `null` as gone. While it is
   * drawn, the face measures the row it is laid out in and, when `closable`,
   * closes the navigator on Escape in that row. When a new width leaves the
   * focused resize edge removed or hidden, the tree takes keyboard focus.
   * When a closable navigator starts filling the row, including its first
   * drawing, focus in the covered content moves to the tree without closing it;
   * so does focus that hiding the covered content left on the document body,
   * unless the reader moved the keyboard or pointer or the window lost focus
   * before the width was reported.
   * @param paneId - the pane being drawn.
   * @param navigator - the navigator element, or `null` once it is removed.
   * @param closable - whether Escape closes this drawing; the `files` page's tree stays shown.
   */
  readonly navigatorDrawn: (paneId: PaneId, navigator: HTMLElement | null, closable: boolean) => void
  /**
   * Register the drawn show/hide control of a pane's navigator, or with `null` as gone.
   * @param paneId - the pane the control is drawn in.
   * @param toggle - the control, or `null` once it is removed.
   */
  readonly toggleDrawn: (paneId: PaneId, toggle: HTMLElement | null) => void
  readonly hooks: {
    /** Whether some registered tab type can open an address; a new predicate whenever the tab types change. */
    readonly canOpen: HostObservable<(address: string) => boolean>
  }
  readonly keyedHooks: {
    /** The measured width of the row a pane's navigator is laid out in, in CSS pixels, keyed by pane id; `undefined` until measured. */
    readonly rowWidth: (paneId: string) => HostObservable<number | undefined>
    /** A workspace's search preferences, keyed by the Session's working directory; shared by every Session rooted there. */
    readonly searchPreferences: (cwd: string) => HostObservable<WorkspaceSearchPreferences>
  }
}

/** The slice of the right Sidebar's tab type registry (`ctx.sidebarRightTabs`) that tells whether an address can be opened. */
export type TabTypeRegistry = Pick<Context['sidebarRightTabs'], 'entries' | 'candidates' | 'subscribe'>

/**
 * Observe whether any registered tab type can open an address.
 * @param registry - the right Sidebar's tab type registry.
 * @returns a source whose snapshot is a predicate, replaced whenever registrations change.
 */
export function canOpenOf(registry: TabTypeRegistry): HostObservable<(address: string) => boolean> {
  let seen = registry.entries()
  let check = (address: string): boolean => registry.candidates(address).length > 0
  return {
    getSnapshot: () => {
      const entries = registry.entries()
      if (entries !== seen) {
        seen = entries
        check = address => registry.candidates(address).length > 0
      }
      return check
    },
    subscribe: listener => registry.subscribe(listener),
  }
}

/** One pane's listing and drawings, outside React. */
interface PaneRecord {
  /** Ends when the records are forgotten; set once a navigator attached the pane. */
  lifetime: AbortController | undefined
  /** Navigators registered in the pane. */
  mounts: number
  /** Open tabs whose latest navigator was in the pane. */
  readonly tabs: Set<TabId>
  /** Navigators drawing the tree. */
  holds: number
  /** The listing and its watches, while the tree is held. */
  root: DirectoryNode | undefined
  /** Non-local execution host identifier for the current tree; absent for local. */
  hostId: string | undefined
  /** Where the tree was last scrolled to, in px. */
  scrollTop: number
  /** Where the search results were last scrolled to, in px. */
  searchScrollTop: number
  /** The trimmed query the pane's search asks for; empty while no search is shown. */
  searchQuery: string
  /** The preferences the pane's search follows, while its query is not blank. */
  following: { readonly cwd: string; readonly hostId: string | undefined; readonly stop: () => void } | undefined
  /** The running search, whose answer the pane draws only while it is still this one. */
  searching: AbortController | undefined
  /** The drawn search field. */
  input: HTMLElement | undefined
  /** The row revealed last, so a remount does not reveal it again. */
  revealed: string | undefined
  /** The row a reveal is walking to: a tab's file, or the directory a page named. */
  revealing: string | undefined
  /** The directory the reveal under way reveals, when it reveals one rather than a file. */
  revealingDirectory: string | undefined
  /** The directory revealed last, so a remount of the page that named it does not reveal it again. */
  revealedDirectory: string | undefined
  /** The reveal under way is ending a search, whose drawing it replaces before the row shows. */
  revealReplacesDrawing: boolean
  /** The directory a page tab asked for and the tab that asked, kept across that tab's drawings. */
  directoryRequest: { readonly address: string; readonly path: string } | undefined
  /** The drawn tree's scroll container and the address of the tab it is drawn for. */
  drawn: { readonly body: HTMLElement; readonly address: string } | undefined
  /** The drawn row of the tab's file. */
  current: HTMLElement | undefined
  /** A completed reveal waits for its row to be drawn. */
  scrollToCurrent: boolean
  /** Who asked for keyboard focus at the next drawing, and whether the tree or the search field takes it. */
  focus: { readonly target: 'tree' | 'search' } | undefined
  /** `focus` asked to show the navigator before the pane attached; attaching shows it. */
  show: boolean
  /** The measured width of the row the navigator shares with the preview or the page's line. */
  readonly width: SnapshotStore<number | undefined>
  /** The drawn navigator element. */
  navigator: HTMLElement | undefined
  /** Whether the drawn navigator may close to expose its content. */
  closable: boolean
  /** Stop measuring the row and listening for Escape in it. */
  unobserve: (() => void) | undefined
  /** The drawn show/hide control. */
  toggle: HTMLElement | undefined
}

/** One tab's navigation consumption and latest drawing, retained until the tab closes. */
interface TabHome {
  paneId: PaneId
  pane: PaneRecord
  mounts: number
  revision: number
  readonly navigation: HostObservable<SidebarRightTabNavigation>
}

/** `focus` asked for the search field's keyboard focus. */
const REQUESTED = { target: 'search' } as const

/**
 * Place a face beside a tab's content, where the workspace command finds it,
 * until the returned release.
 * @param tabId - the tab whose content a navigator sits beside.
 * @param face - the face that navigator draws through.
 * @returns the release.
 */
export type PlaceFace = (tabId: TabId, face: FilesInjected) => () => void

/**
 * Bind the tree's face to one directory listing and one workspace search.
 * @param list - the bound `workspaceFiles.list` call.
 * @param watch - target-scoped directory observation.
 * @param canOpen - whether some tab type can open an address.
 * @param navigationOf - the attached tab's navigation; subscriptions end with this plugin or their disposer.
 * @param search - the workspace search.
 * @param preferences - every workspace's search preferences, shared by every Session.
 * @returns the face factory: session, its store instance, and where to place the face beside tabs in, face out.
 */
export function filesFace(
  list: ListWorkspaceDirectory,
  watch: WatchWorkspaceDirectory,
  canOpen: HostObservable<(address: string) => boolean>,
  navigationOf: (sessionId: SessionId, tabId: TabId) => HostObservable<SidebarRightTabNavigation>,
  search: SearchWorkspace,
  preferences: WorkspaceSearchPreferenceBook,
): (
  sessionId: SessionId,
  store: Pick<FilesStoreInstance, 'actions' | 'getSnapshot' | 'subscribe'>,
  place: PlaceFace,
) => FilesInjected {
  return (sessionId, store, place): FilesInjected => {
    const { actions } = store
    const panes = new Map<PaneId, PaneRecord>()
    const record = (paneId: PaneId): PaneRecord => {
      let pane = panes.get(paneId)
      if (pane === undefined) {
        pane = {
          lifetime: undefined, mounts: 0, tabs: new Set(), holds: 0, root: undefined, hostId: undefined, scrollTop: 0,
          searchScrollTop: 0, searchQuery: '', following: undefined, searching: undefined, input: undefined,
          revealed: undefined, revealing: undefined, revealingDirectory: undefined, revealedDirectory: undefined,
          revealReplacesDrawing: false,
          directoryRequest: undefined, drawn: undefined, current: undefined, scrollToCurrent: false,
          focus: undefined, show: false,
          width: createSnapshotStore<number | undefined>(undefined),
          navigator: undefined, closable: false, unobserve: undefined, toggle: undefined,
        }
        panes.set(paneId, pane)
      }
      return pane
    }
    /** Each open tab's latest pane. */
    const homes = new Map<TabId, TabHome>()
    const forget = (paneId: PaneId, pane: PaneRecord): void => {
      pane.lifetime?.abort()
      void pane.root?.close()
      pane.root = undefined
      pane.unobserve?.()
      endSearch(pane)
      panes.delete(paneId)
      actions.forget(paneId)
    }
    // A tab replaced in place goes before its successor mounts, in the same task.
    const settle = (paneId: PaneId, pane: PaneRecord): void => {
      if (pane.mounts > 0 || pane.tabs.size > 0) return
      queueMicrotask(() => {
        if (pane.mounts === 0 && pane.tabs.size === 0 && panes.get(paneId) === pane) forget(paneId, pane)
      })
    }
    const leave = (tabId: TabId, home: { readonly paneId: PaneId; readonly pane: PaneRecord }): void => {
      home.pane.tabs.delete(tabId)
      settle(home.paneId, home.pane)
    }
    const locationOf = (path: string, hostId: string | undefined): WorkspaceLocation => (
      hostId === undefined ? { path } : { hostId, path }
    )
    const load = async (
      paneId: PaneId,
      hostId: string | undefined,
      path: string,
      signal: AbortSignal,
    ): Promise<DirLevel | undefined> => {
      const aborted = (): boolean => signal.aborted
      // A closed node has nothing left to write, and its pane's tree may be gone.
      if (aborted()) return undefined
      actions.loading(paneId, path)
      const result = await list(sessionId, locationOf(path, hostId), signal)
      if (aborted()) return undefined
      if (result.ok) actions.loaded(paneId, path, result.value)
      else actions.failed(paneId, path, result.error)
      return result.ok ? result.value : undefined
    }
    // Store writes after which a reveal takes one step, rather than one per write.
    let batching = false
    const batch = (write: () => void): void => {
      batching = true
      try {
        write()
      } finally {
        batching = false
      }
    }
    // A kept level is listed again only once its directory's watch is ready;
    // until that listing settles, a reveal must not take its entries as current.
    const relisting = (paneId: PaneId, paths: readonly string[]): void => {
      for (const path of paths) {
        if (store.getSnapshot().byPane[paneId]?.tree?.levels[path]?.kind === 'ready') actions.loading(paneId, path)
      }
    }
    // A record made by a drawing whose navigator never attached, because its
    // tab had closed, has nothing else to end it.
    const drop = (paneId: PaneId): void => {
      const pane = panes.get(paneId)
      if (pane !== undefined && pane.lifetime === undefined) settle(paneId, pane)
    }
    // `manual` is the reader's toggle; a reveal's own expansions pass `false`.
    const expand = (paneId: PaneId, parentPath: string, path: string, expanded: readonly string[], manual: boolean): void => {
      const pane = panes.get(paneId)
      const root = pane?.root
      if (pane === undefined || root === undefined) return
      const parent = root.find(parentPath)
      if (parent === undefined && !expanded.includes(parentPath)) return
      const collapsing = expanded.includes(path)
      // A reader who collapses a directory ends the pane's reveal, so it neither
      // expands that directory again nor replays when the tree is drawn again.
      if (manual && collapsing && pane.revealing !== undefined) {
        pane.revealed = pane.revealing
        // The reader ended the walk here: the directory counts as revealed, so
        // switching back to the page does not open it again.
        pane.revealedDirectory = pane.revealingDirectory ?? pane.revealedDirectory
        pane.revealing = undefined
        pane.revealingDirectory = undefined
        // The walk ends here, so the scroll it still owed does not happen when
        // the row is drawn after the reader opens the folder again.
        pane.scrollToCurrent = false
        pane.revealReplacesDrawing = false
      }
      const next = collapsing ? expanded.filter(value => value !== path) : [...expanded, path]
      root.setExpanded(next)
      if (collapsing) void parent?.collapse(path)
      else parent?.expand(path, next)
      batch(() => {
        actions.toggled(paneId, path)
        if (!collapsing) relisting(paneId, next.filter(value => value === path || value.startsWith(childPath(path, ''))))
      })
      reveal()
    }
    const resultsShown = (paneId: PaneId): boolean => store.getSnapshot().byPane[paneId]?.search !== undefined
    const endSearch = (pane: PaneRecord): void => {
      pane.searchQuery = ''
      // The next search's results start at their top, even before its answer arrives.
      pane.searchScrollTop = 0
      pane.following?.stop()
      pane.following = undefined
      pane.searching?.abort()
      pane.searching = undefined
    }
    const runSearch = (paneId: PaneId, pane: PaneRecord, cwd: string, hostId: string | undefined, clear = false): void => {
      pane.searching?.abort()
      const controller = new AbortController()
      pane.searching = controller
      const query = pane.searchQuery
      const { rules, showHidden, respectGitignore } = preferences.source(cwd).getSnapshot()
      const excludedPaths = enabledPaths(rules)
      actions.searching(paneId, clear)
      const settle = (result: FilesSearchResult): void => {
        // A newer search, the end of the search, or the pane's end replaced this one.
        if (pane.searching !== controller) return
        pane.searching = undefined
        // New results start at their top; the tree drawn in their place keeps its offset.
        pane.searchScrollTop = 0
        if (pane.drawn !== undefined) pane.drawn.body.scrollTop = 0
        actions.searched(paneId, result)
      }
      search(
        sessionId,
        locationOf(cwd, hostId),
        { query, excludedPaths, includeHidden: showHidden, respectGitignore },
        controller.signal,
      ).then((answer) => {
        settle(answer.ok
          ? {
            kind: 'found', query, tree: buildSearchTree(cwd, answer.value.matches), count: answer.value.matches.length,
            truncated: answer.value.truncated, incomplete: answer.value.incomplete,
            hiddenLeftOut: !showHidden, excluded: excludedPaths.length > 0, ignored: respectGitignore,
          }
          : { kind: 'failed', query, failure: answer.error })
      }).catch((error: unknown) => {
        // A Remote call rejects only on an assembly fault, and drawing the answer
        // fails only on a defect; the pane reports either rather than wait forever.
        settle({ kind: 'failed', query, failure: new RemoteError('gateway/internal', error instanceof Error ? error.message : String(error), {}) })
      })
    }
    /** Run an attached pane's search again with its current query; a pane without a query is left alone. */
    const searchAgain = (paneId: PaneId): void => {
      const pane = panes.get(paneId)
      if (pane?.following === undefined) return
      runSearch(paneId, pane, pane.following.cwd, pane.following.hostId)
    }
    const follow = (paneId: PaneId, pane: PaneRecord, cwd: string, hostId: string | undefined): void => {
      if (pane.following?.cwd === cwd && pane.following.hostId === hostId) return
      pane.following?.stop()
      const source = preferences.source(cwd)
      let seen = source.getSnapshot()
      const stop = source.subscribe(() => {
        const now = source.getSnapshot()
        if (now === seen) return
        seen = now
        runSearch(paneId, pane, cwd, hostId)
      })
      pane.following = { cwd, hostId, stop }
    }
    const focusInput = (pane: PaneRecord): void => {
      pane.focus = undefined
      // As for the tree: the dock's inert host lifts later in this commit.
      queueMicrotask(() => { pane.input?.focus() })
    }
    const focusTree = (pane: PaneRecord): void => {
      const handoff = { target: 'tree' } as const
      pane.focus = handoff
      // The dock keeps a newly shown tab's host inert until its own layout
      // effect, later in this drawing's commit, and the tab's body may draw the
      // tree again before the task ends; focus moves once the commit ends, to
      // the drawing in place then.
      queueMicrotask(() => {
        if (pane.focus !== handoff) return
        pane.focus = undefined
        const target = pane.current ?? pane.drawn?.body
        target?.focus()
      })
    }
    // One step of a reveal: expand the next collapsed ancestor, wait while a
    // level on the way lists, or finish. Every store change takes the next step;
    // a kept tree without its listing waits for the hold that lists it again.
    const step = (paneId: PaneId, pane: PaneRecord): void => {
      const address = pane.revealing
      const tree = store.getSnapshot().byPane[paneId]?.tree
      if (address === undefined || tree === undefined || pane.root === undefined) return
      // A directory walk resolves the path the mark resolves, so both read a
      // trailing separator, a relative spelling, and containment the same way.
      const path = pane.revealingDirectory === undefined
        ? relativeFileOf(address, sessionId, tree.root, tree.hostId)
        : relativeDirectoryUnder(tree.root, pane.revealingDirectory)
      // Only a directory walk lets its last segment name a directory; a tab's own
      // file marks the file it shows, exactly as the baseline did.
      const last = pane.revealingDirectory === undefined ? 'file' : 'any'
      const location = path === undefined ? undefined : locateFile(tree, path, last)
      const next = location?.ancestors.find(ancestor => !tree.expanded.includes(ancestor.path))
      if (next !== undefined) {
        expand(paneId, next.parent, next.path, tree.expanded, false)
        return
      }
      if (location?.pending === true) return
      pane.revealing = undefined
      pane.revealed = address
      // Only a directory walk moves the directory record; a tab's own file leaves it as it was.
      pane.revealedDirectory = pane.revealingDirectory ?? pane.revealedDirectory
      pane.revealingDirectory = undefined
      // A drawing this walk replaced shows its own row, once it has registered
      // that row; the one drawn now goes away with the results it belongs to.
      const replaced = pane.revealReplacesDrawing
      pane.revealReplacesDrawing = false
      if (location?.current === undefined) return
      if (pane.current === undefined || replaced) pane.scrollToCurrent = true
      else {
        pane.scrollToCurrent = false
        pane.current.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }
    }
    // A page asked for a directory: walk the tree to it, and let the drawing of
    // its row scroll it into view rather than whatever row is marked now.
    const walkToDirectory = (pane: PaneRecord, path: string, replacesDrawing = false): void => {
      pane.revealing = sessionFileAddress(sessionId, path, pane.hostId)
      pane.revealingDirectory = path
      pane.revealReplacesDrawing = replacesDrawing
      pane.scrollToCurrent = true
    }
    /** The page's request when a drawing of the tab that made it comes back. */
    const requestFor = (pane: PaneRecord, address: string): string | undefined => {
      const request = pane.directoryRequest
      if (request === undefined || request.address !== address) return undefined
      return request.path === pane.revealedDirectory ? undefined : request.path
    }
    // A walk can finish before the drawing that shows its row exists: ending a
    // search rebinds the same body in the very commit that draws the tree, so
    // the scroll it still owes its row must survive the drawing that went.
    const owesRequestedScroll = (pane: PaneRecord, address: string): boolean => {
      const request = pane.directoryRequest
      return pane.scrollToCurrent && request !== undefined
        && request.address === address && request.path === pane.revealedDirectory
    }
    const reveal = (): void => {
      for (const [paneId, pane] of panes) if (pane.revealing !== undefined) step(paneId, pane)
    }
    store.subscribe(() => { if (!batching) reveal() })
    const open = (paneId: PaneId, pane: PaneRecord, signal: AbortSignal, root: string, hostId: string | undefined): void => {
      if (pane.root?.path === root && pane.hostId === hostId) return
      const tree = store.getSnapshot().byPane[paneId]?.tree
      const hostChanged = (pane.root !== undefined && pane.hostId !== hostId)
        || (tree !== undefined && tree.hostId !== hostId)
        || (pane.following !== undefined && pane.following.hostId !== hostId)
      void pane.root?.close()
      pane.hostId = hostId
      const kept = tree?.root === root && tree.hostId === hostId ? tree : undefined
      if (hostChanged) {
        actions.queried(paneId, '')
        endSearch(pane)
      }
      if (kept === undefined) {
        actions.start(paneId, root, hostId)
        pane.scrollTop = 0
        pane.revealed = undefined
        pane.revealedDirectory = undefined
        pane.revealing = undefined
        pane.revealingDirectory = undefined
        pane.scrollToCurrent = false
        // The tab drawing this tree reveals what it asked for: the page's
        // directory when it named one, otherwise its own file.
        const requested = pane.drawn === undefined ? undefined : requestFor(pane, pane.drawn.address)
        if (requested === undefined) {
          pane.revealing = pane.drawn?.address
          pane.revealingDirectory = undefined
        } else walkToDirectory(pane, requested)
      }
      // The node's own lifetime ends with the pane, the last hold, or a later root replacing it.
      const node = new DirectoryNode(root,
        (path, lifetime) => load(paneId, hostId, path, lifetime),
        (path, lifetime) => watch(sessionId, locationOf(path, hostId), lifetime),
        (path, error) => {
          if (pane.root !== node) return
          // A Host refusal keeps its code, which selects the line the tree draws for it. The Remote
          // face throws it from its own copy of the class, so the marker identifies it, not `instanceof`.
          actions.failed(paneId, path, remoteErrorOf(error)
            ?? new RemoteError('gateway/internal', error instanceof Error ? error.message : String(error), {}))
        }, signal, kept?.expanded,
      )
      if (kept !== undefined) node.setAutomatic(kept.autoRefresh)
      pane.root = node
      node.open()
      if (kept !== undefined) batch(() => { relisting(paneId, kept.expanded) })
      // Text held while the Session entered another checkout searches that checkout with its preferences.
      if (pane.searchQuery !== '' && pane.following?.cwd !== root) {
        follow(paneId, pane, root, hostId)
        runSearch(paneId, pane, root, hostId)
      }
      step(paneId, pane)
    }
    // A navigation belongs to its target tab, not the tree that initiated it.
    const answerNavigation = (home: TabHome): void => {
      if (home.mounts === 0) return
      const navigation = home.navigation.getSnapshot()
      if (navigation.revision <= home.revision) return
      const { pane, paneId } = home
      if (store.getSnapshot().byPane[paneId]?.open !== true) {
        home.revision = navigation.revision
        return
      }
      const navigator = pane.navigator
      if (navigator === undefined || pane.drawn?.address !== navigation.address) return
      const row = layoutParent(navigator)
      if (row === null) return
      home.revision = navigation.revision
      const window = row.ownerDocument.defaultView
      if (pane.closable && (row.getBoundingClientRect().width < FILL_BELOW
        || (typeof window?.matchMedia === 'function' && window.matchMedia(FULLSCREEN_QUERY).matches))) face.hide(paneId)
    }
    const answerDrawn = (pane: PaneRecord): void => {
      for (const home of homes.values()) if (home.pane === pane) answerNavigation(home)
    }
    const face: FilesInjected = {
      attach(paneId, tabId, tabSignal) {
        if (tabSignal.aborted) {
          drop(paneId)
          return () => {}
        }
        const pane = record(paneId)
        pane.lifetime ??= new AbortController()
        if (pane.show) {
          pane.show = false
          if (pane.navigator === undefined || pane.closable) actions.shown(paneId, true)
          else actions.searchBarShown(paneId, true)
        }
        pane.mounts += 1
        let home = homes.get(tabId)
        if (home === undefined) {
          const first: TabHome = { paneId, pane, mounts: 0, revision: 0, navigation: navigationOf(sessionId, tabId) }
          home = first
          homes.set(tabId, first)
          const unsubscribe = first.navigation.subscribe(() => { answerNavigation(first) })
          tabSignal.addEventListener('abort', () => {
            unsubscribe()
            homes.delete(tabId)
            leave(tabId, first)
          }, { once: true })
        } else if (home.pane !== pane) {
          leave(tabId, home)
          home.paneId = paneId
          home.pane = pane
        }
        home.mounts += 1
        pane.tabs.add(tabId)
        answerNavigation(home)
        let attached = true
        return () => {
          if (!attached) return
          attached = false
          pane.mounts -= 1
          home.mounts -= 1
          settle(paneId, pane)
        }
      },
      placeBeside: tabId => place(tabId, face),
      hold(paneId, root, hostId) {
        const pane = panes.get(paneId)
        if (pane?.lifetime === undefined) return () => {}
        pane.holds += 1
        open(paneId, pane, pane.lifetime.signal, root, hostId)
        let held = true
        return () => {
          if (!held) return
          held = false
          pane.holds -= 1
          // A tab switch draws the next tree in the same commit, which holds it again first.
          queueMicrotask(() => {
            if (pane.holds > 0) return
            void pane.root?.close()
            pane.root = undefined
          })
        }
      },
      refresh: (paneId) => {
        const pane = panes.get(paneId)
        void pane?.root?.refreshTree()
        searchAgain(paneId)
      },
      setAutoRefresh: (paneId, enabled) => {
        actions.autoRefresh(paneId, enabled)
        panes.get(paneId)?.root?.setAutomatic(enabled)
      },
      toggle: (paneId, parentPath, path, expanded) => { expand(paneId, parentPath, path, expanded, true) },
      scrolled: (paneId, scrollTop) => {
        const pane = panes.get(paneId)
        if (pane?.lifetime === undefined) return
        if (resultsShown(paneId)) pane.searchScrollTop = scrollTop
        else pane.scrollTop = scrollTop
      },
      hide(paneId) {
        const pane = panes.get(paneId)
        // The store keeps records only for attached panes.
        if (pane?.lifetime === undefined) return
        const navigator = pane.navigator
        const held = pane.focus !== undefined || navigator?.contains(navigator.ownerDocument.activeElement) === true
        pane.focus = undefined
        actions.shown(paneId, false)
        // The tab an open lands on draws its own toggle in the commit React
        // flushes in a microtask queued before this one, so this focus finds it.
        if (held) queueMicrotask(() => { panes.get(paneId)?.toggle?.focus() })
      },
      focus(paneId) {
        // A tab that just moved draws in its new pane before that drawing's
        // effects attach it, so its record, made by the drawing, is enough; the
        // store records the navigator shown once the pane attaches.
        const pane = panes.get(paneId)
        if (pane === undefined) return
        if (pane.lifetime === undefined) pane.show = true
        else {
          if (pane.navigator === undefined || pane.closable) actions.shown(paneId, true)
          else actions.searchBarShown(paneId, true)
        }
        if (pane.input === undefined) pane.focus = REQUESTED
        else focusInput(pane)
      },
      setQuery(paneId, cwd, query, hostId) {
        const pane = panes.get(paneId)
        if (pane?.lifetime === undefined) return
        actions.queried(paneId, query)
        const trimmed = query.trim()
        if (trimmed === '') {
          endSearch(pane)
          return
        }
        // Whitespace around the text does not change what the search matches.
        if (pane.searchQuery === trimmed && pane.following?.cwd === cwd && pane.following.hostId === hostId) return
        const targetChanged = pane.following !== undefined && (pane.following.cwd !== cwd || pane.following.hostId !== hostId)
        pane.searchQuery = trimmed
        follow(paneId, pane, cwd, hostId)
        runSearch(paneId, pane, cwd, hostId, targetChanged)
      },
      toggleSearch: (paneId, path) => { actions.searchToggled(paneId, path) },
      reveal(paneId, path) {
        const pane = panes.get(paneId)
        if (pane?.lifetime === undefined) return
        if (path === undefined) {
          pane.directoryRequest = undefined
          pane.revealing = undefined
          pane.revealingDirectory = undefined
          pane.revealReplacesDrawing = false
          return
        }
        // The request belongs to the drawing tab, so a body that goes and comes
        // back resumes it, and another tab's drawing does not inherit it. A pane
        // reaches here only with its navigator drawn, whose body this reads.
        /* v8 ignore next -- a pane without a drawing has no tree to walk, and `reveal` returns before this. */
        pane.directoryRequest = { address: pane.drawn?.address ?? '', path }
        // Like the file a tab shows, a directory is revealed once: a remount of
        // the page that named it changes neither expansion nor scroll.
        if (path === pane.revealedDirectory) {
          pane.revealing = undefined
          pane.revealingDirectory = undefined
          return
        }
        // A search owns the drawing while its results show, so the folder this
        // link named would stay behind them: naming one ends it, as clearing the
        // field does, and the tree it expands is the one the reader then sees.
        const replacesDrawing = store.getSnapshot().byPane[paneId]?.search !== undefined
        if (replacesDrawing) actions.queried(paneId, '')
        endSearch(pane)
        walkToDirectory(pane, path, replacesDrawing)
        step(paneId, pane)
      },
      retrySearch: searchAgain,
      setSearchPreferences: (cwd, patch) => { preferences.update(cwd, patch) },
      searchDrawn(paneId, input) {
        if (input === null) {
          const pane = panes.get(paneId)
          if (pane === undefined) return
          const gone = pane.input
          pane.input = undefined
          if (gone === undefined || gone.ownerDocument.activeElement !== gone) return
          const handoff = { target: 'search' } as const
          pane.focus = handoff
          queueMicrotask(() => { if (pane.focus === handoff) pane.focus = undefined })
          return
        }
        const pane = record(paneId)
        pane.input = input
        if (pane.focus?.target === 'search') focusInput(pane)
      },
      bodyDrawn(paneId, address, body) {
        if (body === null) {
          // A drawing goes after its pane may have been forgotten; that leaves nothing to record.
          const pane = panes.get(paneId)
          if (pane === undefined) return
          const gone = pane.drawn?.body
          pane.drawn = undefined
          pane.revealing = undefined
          pane.revealingDirectory = undefined
          if (!owesRequestedScroll(pane, address)) pane.scrollToCurrent = false
          drop(paneId)
          if (gone?.contains(gone.ownerDocument.activeElement) !== true) return
          // Only a drawing in the same commit, the next tab's, takes the keyboard over.
          const handoff = { target: 'tree' } as const
          pane.focus = handoff
          queueMicrotask(() => { if (pane.focus === handoff) pane.focus = undefined })
          return
        }
        const pane = record(paneId)
        pane.drawn = { body, address }
        body.scrollTop = resultsShown(paneId) ? pane.searchScrollTop : pane.scrollTop
        // The row this drawing marks can be drawn before this container is
        // registered, when the body it replaces comes back in one commit; its
        // scroll has to follow the restored offset, which would undo it here.
        const marked = pane.current
        if (pane.scrollToCurrent && marked !== undefined) {
          pane.scrollToCurrent = false
          marked.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }
        if (pane.focus?.target === 'tree') focusTree(pane)
        const requested = requestFor(pane, address)
        if (requested !== undefined) walkToDirectory(pane, requested)
        else {
          pane.revealing = pane.revealed === address ? undefined : address
          pane.revealingDirectory = undefined
        }
        step(paneId, pane)
      },
      currentDrawn(paneId, row) {
        if (row === null) {
          const pane = panes.get(paneId)
          if (pane !== undefined) pane.current = undefined
          drop(paneId)
          return
        }
        const pane = record(paneId)
        pane.current = row
        if (!pane.scrollToCurrent) return
        // A container that is not registered yet comes back in this commit, and
        // scrolls once it has restored the offset it shows.
        if (pane.drawn === undefined) return
        pane.scrollToCurrent = false
        row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      },
      navigatorDrawn(paneId, navigator, closable) {
        const pane = navigator === null ? panes.get(paneId) : record(paneId)
        if (pane === undefined) return
        pane.unobserve?.()
        pane.unobserve = undefined
        pane.navigator = navigator ?? undefined
        pane.closable = closable
        if (navigator === null) {
          drop(paneId)
          return
        }
        const row = layoutParent(navigator)
        if (row === null) return
        const document = row.ownerDocument
        // The resize edge while it holds the keyboard. A width at which the
        // tree fills the row removes it, and the fullscreen viewport hides it,
        // which blurs it before the row reports its new width; either way the
        // keyboard moves to the tree.
        let edge: Element | undefined
        const handOff = (): void => {
          const held = edge
          if (held === undefined) return
          const active = document.activeElement
          if (active !== held && active !== document.body && active !== null) {
            edge = undefined
            return
          }
          // An edge still drawn keeps the mark only while it still holds the keyboard.
          if (held.isConnected && getComputedStyle(held).display !== 'none') {
            if (active !== held) edge = undefined
            return
          }
          edge = undefined
          focusTree(pane)
        }
        const focusin = (event: FocusEvent): void => {
          const target = event.target as Element
          edge = target.hasAttribute('data-files-navigator-resize') ? target : undefined
        }
        const focusout = (event: FocusEvent): void => {
          if (event.relatedTarget === null) queueMicrotask(handOff)
          else edge = undefined
        }
        const viewport = closable && typeof matchMedia === 'function' ? matchMedia(FULLSCREEN_QUERY) : undefined
        let filling = false
        const hidden = (element: Element): boolean => getComputedStyle(element).visibility === 'hidden'
        // Covered content that a fill's `visibility: hidden` blurred to nowhere,
        // until the next measurement or until the reader moves the keyboard or
        // the pointer, or the window loses focus. The browser may blur it in a
        // task before the observer or the media query reports the fill.
        let covered: Element | undefined
        const release = (event: FocusEvent): void => {
          const target = event.target as Element
          covered = event.relatedTarget === null && !navigator.contains(target) && hidden(target)
            ? target
            : undefined
        }
        const forget = (): void => { covered = undefined }
        const measure = (): void => {
          // Layout can blur content that the fullscreen stylesheet hides.
          const active = document.activeElement
          const blurred = covered
          covered = undefined
          const width = row.getBoundingClientRect().width
          const fills = closable && (width < FILL_BELOW || viewport?.matches === true)
          const entering = fills && !filling
          filling = fills
          pane.width.set(width)
          answerDrawn(pane)
          const inContent = active !== null && row.contains(active) && !navigator.contains(active)
          const blurredByFill = blurred !== undefined && (active === null || active === document.body)
            && row.contains(blurred) && hidden(blurred)
          if (entering && store.getSnapshot().byPane[paneId]?.open === true
            && (inContent || blurredByFill) && pane.focus === undefined) focusTree(pane)
          // React removes the edge in the commit it flushes in a microtask
          // queued before this one, so the check sees the new drawing.
          if (edge !== undefined) queueMicrotask(handOff)
        }
        // On the document, so the row's own handlers see the key first and can keep it.
        const close = (event: KeyboardEvent): void => {
          if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing
            || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
          if (!row.contains(event.target as Node)) return
          event.preventDefault()
          pane.toggle?.focus()
          actions.shown(paneId, false)
        }
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(row)
        viewport?.addEventListener('change', measure)
        if (closable) {
          document.addEventListener('keydown', close)
          row.addEventListener('focusout', release)
          document.addEventListener('focusin', forget, true)
          document.addEventListener('pointerdown', forget, true)
          window.addEventListener('blur', forget)
        }
        navigator.addEventListener('focusin', focusin)
        navigator.addEventListener('focusout', focusout)
        pane.unobserve = () => {
          observer.disconnect()
          viewport?.removeEventListener('change', measure)
          document.removeEventListener('keydown', close)
          row.removeEventListener('focusout', release)
          document.removeEventListener('focusin', forget, true)
          document.removeEventListener('pointerdown', forget, true)
          window.removeEventListener('blur', forget)
          navigator.removeEventListener('focusin', focusin)
          navigator.removeEventListener('focusout', focusout)
        }
      },
      toggleDrawn(paneId, toggle) {
        if (toggle !== null) {
          record(paneId).toggle = toggle
          return
        }
        const pane = panes.get(paneId)
        if (pane !== undefined) pane.toggle = undefined
        drop(paneId)
      },
      hooks: { canOpen },
      keyedHooks: { rowWidth: paneId => record(paneId as PaneId).width, searchPreferences: cwd => preferences.source(cwd) },
    }
    return face
  }
}
