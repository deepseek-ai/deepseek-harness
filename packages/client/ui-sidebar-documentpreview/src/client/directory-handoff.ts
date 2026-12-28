/**
 * Hand off a directory only when the file browser is registered and the current Session's workspace tree
 * can reveal it. A cross-Session preview must keep its own error state.
 * @see [Navigation](../../README.md#navigation)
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
 * @param hostId - Active execution host ID, omitted for a local tree.
 * @returns whether the address names a directory the panel's workspace tree can expand to.
 */
export function revealableDirectory(file: SessionFile, sessionId: SessionId, directory: string | undefined, hostId?: string): boolean {
  if (file.sessionId !== sessionId || file.hostId !== hostId || directory === undefined) return false
  return relativeDirectoryUnder(directory, resolveWorkspacePath(directory, file.path)) !== undefined
}
