/**
 * Browser-safe Workspace path and display helpers.
 * @module @deepseek-ai/dsh-util-workspace-path
 */
import { sessionFileAddress } from './file-address.ts'

/**
 * Resolve a local working directory from a projection and its fallback.
 * @param projected - Value received from the Session projection stream.
 * @param fallback - Original project directory or a previously listed value.
 * @returns A projected string, otherwise the fallback.
 */
export function resolveWorkingDirectory(projected: unknown, fallback: string | undefined): string | undefined {
  return typeof projected === 'string' ? projected : fallback
}

/**
 * Read one local directory from a Session's catalog row without opening the Session.
 * @param list - Catalog rows; a row carries the Session's projection values once any are known.
 * @param id - Session whose paths the caller resolves.
 * @returns The row's projected working directory, otherwise its original project directory; undefined without a row.
 */
export function listedWorkingDirectory<Id extends string>(
  list: { readonly byId: Readonly<Partial<Record<Id, { cwd?: string; projectionValues?: { workingDirectory?: unknown } }>>> },
  id: Id,
): string | undefined {
  // An id may equal an inherited property name such as `toString`, which is not a row.
  const row = Object.hasOwn(list.byId, id) ? list.byId[id] : undefined
  return resolveWorkingDirectory(row?.projectionValues?.workingDirectory, row?.cwd)
}

/** Whether a path uses a Windows drive or UNC prefix. */
function isWindowsStylePath(value: string): boolean {
  return /^[A-Za-z]:[/\\]/.test(value) || value.startsWith('\\\\')
}

/**
 * Whether a path is absolute in either spelling the Host accepts: POSIX (`/a/b`) or Windows drive or UNC.
 * @param path - the path to classify.
 * @returns `true` for an absolute path; `false` for a Workspace-relative one.
 */
export function isAbsoluteWorkspacePath(path: string): boolean {
  return path.startsWith('/') || isWindowsStylePath(path)
}

/**
 * Resolve a Workspace-relative path into the Host-facing spelling used by path operations.
 * @param cwd - Session Workspace root, when known.
 * @param path - Absolute or Workspace-relative path; leading `./` segments are dropped when joining.
 * @returns an absolute path when a Workspace root is available, otherwise the original path.
 */
export function resolveWorkspacePath(cwd: string | undefined, path: string): string {
  if (isAbsoluteWorkspacePath(path)) return path
  if (cwd === undefined || cwd === '') return path
  const separator = isWindowsStylePath(cwd) && cwd.includes('\\') ? '\\' : '/'
  const base = cwd.replace(/[/\\]+$/, '')
  const relative = path.replace(/^(?:\.?[/\\])+/, '')
  return `${base}${separator}${relative}`
}

/**
 * Whether a path under a root keeps that root's spelling: a Windows drive or
 * UNC root matches regardless of case, a POSIX root only exactly.
 * @param root - the root, `/`-separated and without a trailing separator.
 * @returns whether a comparison of the two prefixes ignores case.
 */
function caselessRoot(root: string): boolean {
  return /^[A-Za-z]:\//.test(root) || root.startsWith('//')
}

/**
 * The part of an absolute `/`-separated path below a root, as spelled after the
 * root's separator. Segments are not inspected: a caller decides what a `.`,
 * `..`, or empty segment means for it.
 * @param root - the root, in either separator spelling.
 * @param path - the `/`-separated absolute path.
 * @returns the rest of the path, or `undefined` when it is not under the root.
 */
export function relativePathUnder(root: string, path: string): string | undefined {
  const prefix = `${root.replace(/\\/g, '/').replace(/\/+$/, '')}/`
  const head = path.slice(0, prefix.length)
  const under = caselessRoot(prefix) ? head.toLowerCase() === prefix.toLowerCase() : head === prefix
  return under ? path.slice(prefix.length) : undefined
}

/**
 * The path of an absolute directory relative to a workspace root, as a tree
 * keys one: separators normalized, trailing ones dropped, and `.` segments —
 * which name the directory they sit in — removed.
 *
 * Everything a tree cannot look up by name is `undefined`: a relative spelling,
 * a path outside the root, the root itself, and an empty or `..` segment, whose
 * target is a directory the listing never names.
 * @param root - the workspace root, in either separator spelling.
 * @param path - the absolute directory path, or `undefined` for none.
 * @returns the `/`-separated path under the root, or `undefined`.
 */
export function relativeDirectoryUnder(root: string, path: string | undefined): string | undefined {
  if (path === undefined) return undefined
  const normalized = path.replace(/\\/g, '/')
  if (!isAbsoluteWorkspacePath(normalized)) return undefined
  const relative = relativePathUnder(root, normalized.split('/').filter(part => part !== '.').join('/'))
    ?.replace(/\/+$/, '')
  if (relative === undefined || relative === '') return undefined
  return relative.split('/').some(part => part === '' || part === '..') ? undefined : relative
}

/**
 * Abbreviate a POSIX home directory for display.
 * @param path - Absolute or already-short display path.
 * @param home - Host account home; absent skips abbreviation.
 * @returns `~` or `~/…` for the POSIX home and its descendants, otherwise `path`.
 */
export function abbreviateHomePath(path: string, home?: string): string {
  if (home === undefined || home === '') return path
  if (isWindowsStylePath(path) || isWindowsStylePath(home)) return path
  const root = home.replace(/\/+$/, '')
  if (root === '' || root === '/') return path
  if (path.replace(/\/+$/, '') === root) return '~'
  if (path.startsWith(`${root}/`)) return `~${path.slice(root.length)}`
  return path
}

/**
 * Read the final non-empty segment of a Workspace path for display.
 * Workspace-label surfaces use this helper instead of deriving another basename.
 * @param path - Workspace directory path using POSIX or Windows separators.
 * @returns the final segment, or an empty string for a separator-only path.
 */
export function workspaceTitleOf(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, '')
  const separator = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return trimmed.slice(separator + 1)
}

/**
 * Split a path for display: the directories through their last separator, and
 * the final segment after it. Both `/` and `\` separate, so a Windows path
 * splits where its own segments end; trailing separators are dropped first, so
 * a directory path names its own last segment. A path with no separator, or a
 * separator-only path, is all name.
 * @param path - file or directory path using POSIX or Windows separators.
 * @returns the directory prefix (possibly empty) and the final segment.
 */
export function pathPartsOf(path: string): { readonly directory: string; readonly name: string } {
  const trimmed = path.replace(/[/\\]+$/, '')
  if (trimmed === '') return { directory: '', name: path }
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1
  return { directory: trimmed.slice(0, cut), name: trimmed.slice(cut) }
}

export * from './file-address.ts'

/**
 * The address of a file as a caller holds its path. The address carries the
 * absolute path whenever one is known, so it names the same file after the
 * Session's directory moves: an absolute path is kept, and a relative path is
 * joined to `cwd`.
 * @param sessionId - the Session the path is read in.
 * @param cwd - the directory that Session works in, when known.
 * @param path - absolute path or path relative to `cwd`, in either separator spelling.
 * @param hostId - non-local execution host identifier; omit for the local filesystem.
 * @returns the `dsh-resource://file/session/…` address.
 */
export function fileAddressFor(
  sessionId: string,
  cwd: string | undefined,
  path: string,
  hostId?: string,
): string {
  return sessionFileAddress(sessionId, resolveWorkspacePath(cwd, path), hostId)
}

/**
 * Strip the workspace root from a workspace-rooted absolute path (display only).
 * @param text - the path to shorten.
 * @param cwd - session workspace root; absent or empty leaves the path unchanged.
 * @returns the path relative to the workspace root, or unchanged when it is not rooted there.
 */
export function relativizeToCwd(text: string, cwd: string | undefined): string {
  if (cwd === undefined || cwd === '') return text
  const root = cwd.replace(/[/\\]+$/, '')
  if (text.startsWith(`${root}/`) || text.startsWith(`${root}\\`)) return text.slice(root.length + 1)
  return text
}

/** Session and execution-host coordinates for `/api/file`. */
export interface FileMediaTarget {
  /** Session authorizing the execution host. */
  readonly sessionId: string
  /** Non-local execution host identifier; omit for the local filesystem. */
  readonly hostId?: string | undefined
}

/**
 * Address a decoded absolute file path through the authenticated file route.
 * @param base - HTTP(S) application base, including its deployment prefix, or `dsh-app://app/`.
 * @param path - Native file path; URL escapes in authored Markdown must already be decoded.
 * @param target - Session and execution host; the URL names them only when `hostId` is set.
 * @returns File URL, or undefined for unsupported transports and non-absolute paths.
 */
export function fileMediaUrl(base: string, path: string, target?: FileMediaTarget): string | undefined {
  if ((!/^https?:/u.test(base) && !base.startsWith('dsh-app://app/')) || !isAbsoluteWorkspacePath(path)
    || /^[/\\]{2}/u.test(path) || /[\u0000-\u001f\u007f]/u.test(path)) return undefined
  const query = target?.hostId === undefined
    ? ''
    : `&sessionId=${encodeURIComponent(target.sessionId)}&host=${encodeURIComponent(target.hostId)}`
  return new URL(`api/file?path=${encodeURIComponent(path)}${query}`, base).href
}
