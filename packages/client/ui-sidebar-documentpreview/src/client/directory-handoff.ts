/**
 * Which directory links the preview may hand to the file browser.
 *
 * A `file` address the Host refuses as a directory is not something this
 * preview can show, but the file browser can — when it is there to take the
 * address. Three facts decide that, and this module is the one place they meet:
 * the `files` page type is registered, the address names a directory of this
 * panel's own Session (a cross-Session address reads under the Session it
 * names, which is not the one the pane's tree lists), and the directory is one
 * that Session's workspace tree can expand to. The last check is the page's own
 * rule, so a tab never trades its failure line for a browser opened at a folder
 * it cannot reveal.
 */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { relativeDirectoryUnder, resolveWorkspacePath } from '@deepseek-ai/dsh-util-workspace-path'
import type { SessionFile } from './rpc.ts'

/** The `files` page's kind. Spelled here, not imported: that page ships in a plugin this one loads without. */
export const FILES_PAGE_KIND = 'files'

/**
 * Bind the decision to one panel's Session.
 * @param registered - whether the `files` page type is registered to take a directory.
 * @param sessionId - the Session the panel shows.
 * @returns whether one address may give its tab's place to the file browser.
 */
export function browserHandoff(
  registered: () => boolean,
  sessionId: SessionId,
): (file: SessionFile, directory: string | undefined) => boolean {
  return (file, directory) => {
    if (file.sessionId !== sessionId || !registered()) return false
    if (directory === undefined) return false
    return relativeDirectoryUnder(directory, resolveWorkspacePath(directory, file.path)) !== undefined
  }
}
