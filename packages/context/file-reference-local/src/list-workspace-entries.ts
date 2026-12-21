/**
 * Reads of one workspace tree for `@file` completion. {@link listWorkspaceEntries} is self-contained, so the same function
 * reads the Harness host through `node:fs/promises` and an execution host through `ctx.execHosts.define()`.
 *
 * @module @deepseek-ai/dsh-file-reference-local/src/list-workspace-entries
 */

import type * as nodeFs from 'node:fs/promises'
import type * as nodePath from 'node:path'
import type { FileReferenceCandidate } from '@deepseek-ai/dsh-file-reference'
import { z } from 'zod'

/** One read of a workspace tree: a bounded traversal of the whole tree, or the entries of one directory. */
export type WorkspaceReadRequest = {
  /** Absolute workspace root on the machine that holds the tree. */
  readonly root: string
  /** Directory basenames neither returned nor traversed, and not listed when the directory lies inside one. */
  readonly excludedDirectories: readonly string[]
} & ({
  /** Traverse the whole tree breadth-first. */
  readonly kind: 'tree'
  /** Largest number of entries to return; a positive integer. */
  readonly maxEntries: number
} | {
  /** List one directory without descending. */
  readonly kind: 'directory'
  /**
   * The directory as the query spells it: `''` for the root, otherwise a path ending in `/` that is relative to the
   * root or absolute inside it.
   */
  readonly directory: string
  /** Whether entries whose names start with `.` are listed. */
  readonly hidden: boolean
})

/** The machine access {@link listWorkspaceEntries} uses; an execution host's function context satisfies it. */
export interface WorkspaceReadHost {
  /** `node:fs/promises` of the machine that holds the tree. */
  readonly fs: Pick<typeof nodeFs, 'lstat' | 'readdir'>
  /** `node:path` of that machine's platform. */
  readonly path: Pick<typeof nodePath, 'isAbsolute' | 'join' | 'relative' | 'resolve' | 'sep'>
  /** Cancels the read. */
  readonly signal: AbortSignal
  /**
   * Message bound of an execution-host run: the read ends at the entries one message holds. Omitted on the Harness
   * host, where no message bounds the result.
   */
  readonly limits?: { readonly maxMessageBytes: number }
}

/** Valid result of {@link listWorkspaceEntries}. */
export const workspaceEntriesSchema: z.ZodType<FileReferenceCandidate[]> = z.array(z.object({
  path: z.string(),
  kind: z.enum(['file', 'directory']),
}))

/**
 * Read the regular files and directories of one workspace tree in name order, without following symbolic links.
 * A traversal returns each entry's path relative to the root. A directory listing returns each entry's path as the
 * request's `directory` followed by the entry's name, and returns nothing for a directory that is outside the root,
 * lies inside an excluded directory, is reached through a symbolic link, is missing, or cannot be read.
 *
 * Sent as source text through `ctx.execHosts.define()`, so it references only its parameters and JavaScript globals.
 *
 * @param request - the root, the traversal or directory to read, and the entry bounds.
 * @param host - filesystem and path access of the machine that holds the tree, and cancellation.
 * @returns entries with `/`-separated paths: at most `maxEntries` of a traversal, and at most what `host.limits` lets
 *   one message hold.
 * @throws the filesystem error when a traversal cannot read its root, so a caller never takes an unreadable workspace
 *   for an empty one, and the abort reason once `host.signal` aborts. An unreadable directory below the root contributes
 *   no entries.
 */
export async function listWorkspaceEntries(
  request: WorkspaceReadRequest,
  host: WorkspaceReadHost,
): Promise<FileReferenceCandidate[]> {
  host.signal.throwIfAborted()
  const root = host.path.resolve(request.root)
  const excluded = new Set(request.excludedDirectories)
  const maxEntries = request.kind === 'tree' ? request.maxEntries : Number.POSITIVE_INFINITY
  // Each entry is charged its largest structured-clone encoding: two bytes per UTF-16 code unit of its path, plus
  // its other fields and framing.
  let messageBytes = Number.POSITIVE_INFINITY
  if (host.limits !== undefined) messageBytes = host.limits.maxMessageBytes - 4096
  const entries: FileReferenceCandidate[] = []
  if (maxEntries <= 0) return entries
  const directories: { absolute: string; display: string }[] = []
  if (request.kind === 'tree') {
    directories.push({ absolute: root, display: '' })
  } else {
    const absolute = host.path.resolve(root, request.directory)
    const fromRoot = host.path.relative(root, absolute)
    if (fromRoot === '..' || fromRoot.startsWith(`..${host.path.sep}`)) return entries
    /* v8 ignore next -- only Windows can produce a cross-volume absolute relative path */
    if (host.path.isAbsolute(fromRoot)) return entries
    let current = root
    for (const segment of fromRoot.split(host.path.sep).filter(Boolean)) {
      if (excluded.has(segment)) return entries
      current = host.path.join(current, segment)
      try {
        const status = await host.fs.lstat(current)
        host.signal.throwIfAborted()
        if (status.isSymbolicLink() || !status.isDirectory()) return entries
      } catch (_missing) {
        host.signal.throwIfAborted()
        return entries
      }
    }
    directories.push({ absolute, display: request.directory })
  }
  // A traversal appends the directories it finds, and this loop reaches them in that order.
  for (const directory of directories) {
    host.signal.throwIfAborted()
    let listed
    try {
      listed = await host.fs.readdir(directory.absolute, { withFileTypes: true })
    } catch (error) {
      host.signal.throwIfAborted()
      if (request.kind === 'tree' && directory.absolute === root) throw error
      continue
    }
    host.signal.throwIfAborted()
    listed.sort((left, right) => Number(left.name > right.name) - Number(left.name < right.name))
    for (const entry of listed) {
      const isDirectory = entry.isDirectory()
      if (isDirectory && excluded.has(entry.name)) continue
      // Symbolic links and other special entries are neither kind.
      if (!isDirectory && !entry.isFile()) continue
      if (request.kind === 'directory' && !request.hidden && entry.name.startsWith('.')) continue
      const path = `${directory.display}${entry.name}`
      messageBytes -= 2 * path.length + 64
      if (messageBytes < 0) return entries
      entries.push({ path, kind: isDirectory ? 'directory' : 'file' })
      if (entries.length >= maxEntries) return entries
      if (request.kind === 'tree' && isDirectory) {
        directories.push({ absolute: host.path.join(directory.absolute, entry.name), display: `${path}/` })
      }
    }
  }
  return entries
}
