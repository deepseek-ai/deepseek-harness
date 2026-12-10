/**
 * Which directory links the preview may hand to the file browser.
 *
 * A `file` address the Host refuses as a directory is not something this
 * preview can show, but the file browser can — when it is there to take the
 * address. Three facts decide that: the `files` page type is registered, the
 * address names a directory of this panel's own Session (a cross-Session
 * address reads under the Session it names, which is not the one the pane's
 * tree lists), and the directory is one that Session's workspace tree can
 * expand to. The registration arrives through the `directoryPreviews` hook;
 * this module decides the other two. The last check is the page's own rule,
 * so a tab never trades its failure line for a browser opened at a folder it
 * cannot reveal.
 */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { relativeDirectoryUnder, resolveWorkspacePath } from '@deepseek-ai/dsh-util-workspace-path'
import type { SessionFile } from './rpc.ts'

/** The `files` page's kind. Spelled here, not imported: that page ships in a plugin this one loads without. */
export const FILES_PAGE_KIND = 'files'

/**
 * Whether the file browser of one panel can reveal a directory address.
 * @param file - the session and workspace path the tab's address names.
 * @param sessionId - the Session the panel shows.
 * @param directory - that Session's workspace root, when known.
 * @returns whether the address names a directory the panel's workspace tree can expand to.
 */
export function revealableDirectory(file: SessionFile, sessionId: SessionId, directory: string | undefined): boolean {
  if (file.sessionId !== sessionId || directory === undefined) return false
  return relativeDirectoryUnder(directory, resolveWorkspacePath(directory, file.path)) !== undefined
}
