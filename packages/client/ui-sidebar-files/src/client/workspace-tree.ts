/**
 * The workspace navigator's input to the `sidebar.files.tree` Factory: a pane's
 * listed levels as the tree's flat entries and directory states.
 *
 * The store keys a level by absolute path and a child by `childPath`, which
 * joins the parent with `/` after dropping its trailing separators, so every
 * key below the root is already a tree key. Only the root differs: its tree
 * key drops its trailing separators too, so `/` becomes the empty key and a
 * Windows drive root `C:\` becomes `C:`, and a top-level child's key still
 * ends at its parent's last `/`.
 *
 * Unless the reader shows them, hidden entries are left out, and a directory
 * whose every entry is hidden says so. The same conversion draws a search's
 * results, whose directories hold only the matches.
 */
import type { RemoteFailure } from '@deepseek-ai/dsh-api-remotes/client'
import type { TreeDirectoryState, TreeEntry } from './FileTree.tsx'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from './locales.ts'
import { isHiddenEntry } from './search-rules.ts'
import { childPath, type DirLevel, type FilesTreeState } from './store.ts'

/**
 * Say why a directory could not be listed, in terms of the directory.
 * @param t - namespace-bound translate.
 * @param failure - the settled Remote failure.
 * @returns the line to show under the directory.
 */
export function failureLine(t: TranslateNS<'sidebarFiles'>, failure: RemoteFailure): string {
  switch (failure.code) {
    case 'workspace-file/not-found': return t('error.notFound')
    case 'workspace-file/outside-workspace': return t('error.outsideWorkspace')
    case 'workspace-file/not-directory': return t('error.notDirectory')
    // Carrier and unclassified host failures reach the reader as themselves:
    // this tree knows nothing useful to add to a transport-level message.
    default: return t('error.unavailable', { message: failure.message })
  }
}

/**
 * The tree key of a workspace root.
 * @param root - the root's absolute path as the Host reports it.
 * @returns the path without trailing separators.
 */
export function treeRootOf(root: string): string {
  return root.replace(/[/\\]+$/, '')
}

/**
 * The store key of the directory a tree key's entry is listed in.
 * @param tree - the pane's tree.
 * @param path - an entry's tree key.
 * @returns the absolute path of its parent, the root spelled as the store keeps it.
 */
export function parentOf(tree: FilesTreeState, path: string): string {
  const parent = path.slice(0, path.lastIndexOf('/'))
  return parent === treeRootOf(tree.root) ? tree.root : parent
}

/**
 * A listing's entries as drawn.
 * @param level - one ready listing.
 * @param showHidden - whether hidden entries are drawn.
 * @returns the entries, without hidden ones unless they are shown.
 */
function drawnEntries(level: DirLevel, showHidden: boolean): DirLevel['entries'] {
  return showHidden ? level.entries : level.entries.filter(entry => !isHiddenEntry(entry))
}

/**
 * Every ancestor of an absolute path, ending with the path itself, `/`-separated
 * and without trailing separators.
 * @param path - the absolute path.
 * @returns the path's prefixes, shallowest first.
 */
function ancestorPaths(path: string): string[] {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '')
  const parts = normalized.split('/')
  return parts.map((_part, index) => parts.slice(0, index + 1).join('/')).slice(1)
}

/**
 * Every listed entry of a pane's tree, collapsed levels included, each named
 * as its listing spells it. Unless hidden entries are drawn, the kept levels
 * below a hidden directory are left out with it, so a directory listed while
 * hidden entries were shown is not drawn again through its descendants.
 * @param levels - the pane's level states.
 * @param showHidden - whether hidden entries are drawn.
 * @param revealedDirectory - the folder a link opened the page at, whose hidden
 *   ancestors and row are drawn with it even while hidden entries stay hidden.
 * @returns the entries keyed as the tree draws them.
 */
export function workspaceEntries(
  levels: FilesTreeState['levels'],
  showHidden: boolean,
  revealedDirectory?: string,
): TreeEntry[] {
  const ready = Object.entries(levels).flatMap(([path, level]) => level.kind === 'ready' ? [{ path, level: level.level }] : [])
  // The reader asked for this folder by name, so the tree shows the way to it.
  const asked = new Set(showHidden || revealedDirectory === undefined ? [] : ancestorPaths(revealedDirectory))
  const drawsEntry = (parent: string, entry: DirLevel['entries'][number]): boolean =>
    showHidden || !isHiddenEntry(entry) || asked.has(childPath(parent, entry.name))
  const hiddenPrefixes = ready.flatMap(({ path, level }) => level.entries
    .filter(entry => entry.type === 'directory' && !drawsEntry(path, entry))
    .map(entry => childPath(childPath(path, entry.name), '')))
  return ready
    .filter(({ path }) => !hiddenPrefixes.some(prefix => `${path}/`.startsWith(prefix)))
    .flatMap(({ path, level }) => level.entries
      .filter(entry => drawsEntry(path, entry))
      .map(entry => ({ path: childPath(path, entry.name), name: entry.name, meta: { kind: entry.type } })))
}

/**
 * Each directory's listing state: loading until its first listing settles, then
 * its latest failure, whether its listing is truncated, and whether it holds
 * only hidden entries that are not drawn.
 * @param tree - the pane's root, level states, and expanded directories.
 * @param t - namespace-bound translate, for failure lines.
 * @param showHidden - whether hidden entries are drawn.
 * @returns the states keyed as the tree draws them.
 */
export function workspaceDirectories(
  tree: Pick<FilesTreeState, 'root' | 'levels' | 'expanded'>,
  t: TranslateNS<'sidebarFiles'>,
  showHidden: boolean,
): Record<string, TreeDirectoryState> {
  const { root, levels, expanded } = tree
  const directories: Record<string, TreeDirectoryState> = {}
  const keyOf = (path: string): string => path === root ? treeRootOf(path) : path
  for (const path of expanded) directories[keyOf(path)] = { loading: true }
  for (const [path, level] of Object.entries(levels)) {
    const key = keyOf(path)
    if (level.kind === 'loading') directories[key] = { loading: true }
    else if (level.kind === 'failed') directories[key] = { failure: failureLine(t, level.failure) }
    else {
      const state: { failure?: string; truncated?: true; omitted?: 'hidden' } = {}
      if (level.failure !== undefined) state.failure = failureLine(t, level.failure)
      if (level.level.truncated) state.truncated = true
      if (level.level.entries.length > 0 && drawnEntries(level.level, showHidden).length === 0) state.omitted = 'hidden'
      directories[key] = state
    }
  }
  return directories
}

/**
 * Each directory of a search's results, which holds only the matches below it,
 * so a matched directory without matched descendants draws no empty line.
 * @param tree - the results as a tree.
 * @returns the states keyed as the tree draws them.
 */
export function searchDirectories(tree: Pick<FilesTreeState, 'root' | 'levels'>): Record<string, TreeDirectoryState> {
  return Object.fromEntries(Object.keys(tree.levels)
    .map(path => [path === tree.root ? treeRootOf(path) : path, { omitted: 'unmatched' } as const]))
}
