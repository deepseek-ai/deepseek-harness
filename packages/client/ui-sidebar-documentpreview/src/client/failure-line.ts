/**
 * The failure line one Remote code deserves.
 *
 * Kept apart from the component so the mapping is testable on its own. Codes
 * this reader does not name fall to the generic line carrying the carrier's
 * message.
 */
import type { RemoteFailure } from '@deepseek-ai/dsh-api-remotes/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import type { EditFailure } from './store.ts'

/** Render a byte count the way a person reads one. */
function humanBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

/**
 * Say what went wrong, in terms of the file rather than of the transport.
 * @param t - namespace-bound translate.
 * @param failure - the settled Remote failure.
 * @returns the line to show in place of the file.
 */
export function failureLine(t: TranslateNS<'sidebarDocumentPreview'>, failure: RemoteFailure): string {
  switch (failure.code) {
    case 'workspace-file/not-found': return t('error.notFound')
    case 'workspace-file/too-large':
      return t('error.tooLarge', { limit: humanBytes(failure.details.limit) })
    case 'workspace-file/not-text': return t('error.notText')
    case 'workspace-file/not-regular-file': return t('error.notRegularFile')
    // Carrier and unclassified host failures reach the reader as themselves:
    // this panel knows nothing useful to add to a transport-level message.
    default: return t('error.unavailable', { message: failure.message })
  }
}

/**
 * Say why a file could not be loaded for editing, or not be saved.
 * @param t - namespace-bound translate.
 * @param failure - the failed load or save.
 * @returns the line to show above the file.
 */
export function editFailureLine(t: TranslateNS<'sidebarDocumentPreview'>, failure: EditFailure): string {
  if (failure.kind === 'not-utf8') return t('error.notUtf8')
  const { kind, error } = failure
  if (error.code === 'workspace-file/too-large') return t('error.editTooLarge', { limit: humanBytes(error.details.limit) })
  return kind === 'load' ? failureLine(t, error) : t('error.saveFailed', { message: error.message })
}

/**
 * Whether a read failed because the address named a directory. The preview
 * hands such a tab to the file browser, which can show a folder's contents.
 * @param failure - a settled failure, or `undefined` before one arrives.
 * @returns `true` for a path the Host refused as a directory.
 */
export function namesDirectory(failure: RemoteFailure | undefined): boolean {
  return failure?.code === 'workspace-file/not-regular-file' && failure.details.kind === 'directory'
}

/** The action an empty preview offers beside its failure line. */
export type EmptyFailureRecourse = 'open' | 'retry' | 'none'

/**
 * Choose the empty state's action for one settled read failure.
 * @param failure - the settled Remote failure.
 * @returns `open` for a readable file this preview cannot render, `none` for a
 * path with nothing to show or open, `retry` for the rest: carrier and
 * unclassified failures a second read may resolve.
 */
export function emptyFailureRecourse(failure: RemoteFailure): EmptyFailureRecourse {
  switch (failure.code) {
    case 'workspace-file/not-text':
    case 'workspace-file/too-large':
      return 'open'
    case 'workspace-file/not-found':
    case 'workspace-file/not-regular-file':
      return 'none'
    default: return 'retry'
  }
}
