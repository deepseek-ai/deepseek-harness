/**
 * Exposes workspace previews, conditional file writes, listings, searches and changes over local or remote
 * execution hosts. Every RPC resolves the Session's authorized `(host, rootDir)` bindings through
 * the single `workspaceFileScope` lookup and addresses files or directories via `WorkspaceLocation`.
 * Single-file operations require an authorized host and absolute path (except `readBytes` with an
 * absolute `baseFile`); directory operations also confine `location.path` to the authorized roots on
 * that host.
 * @see [Addressing and paths](../README.md#addressing-and-paths)
 */

import { Buffer } from 'node:buffer'
import { posix, win32 } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ExecHostHandle, ExecHostRegistry } from '@deepseek-ai/dsh-exec-host'
import type {} from '@deepseek-ai/dsh-fs'
import type { FileSystem, FsDirEntry, FsInfo, FsTarget, FsVersion, FsWriteIntent } from '@deepseek-ai/dsh-fs'
import { ExecHostFiles, type ExecHostFileOperations } from '@deepseek-ai/dsh-fs-exec-host'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-session'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { Remote, RemoteError, TypertRemoteService, type TypertLookup } from '@deepseek-ai/dsh-typert-protocol'
import { WorkspaceChangeFeed } from './changes.ts'
import { DesktopFiles } from './desktop-files.ts'
import {
  authorizeLocation, NUL, resolveWorkspaceFileScope,
  type WorkspaceFileHost, type WorkspaceFileScope, type WorkspaceRootBinding,
} from './scope-auth.ts'
import {
  execHostSearchResultSchema, execHostWorkspaceSearch, searchWorkspace, searchWorkspaceRemote,
  type ExecHostWorkspaceSearchRunner, type RunRemoteListing, type SearchLimits,
} from './search.ts'
import type {
  WorkspaceByteRange,
  WorkspaceByteReadOptions,
  WorkspaceByteWriteOptions,
  WorkspaceDirectoryEntry,
  WorkspaceDirectoryListing,
  WorkspaceFileBytes,
  WorkspaceFileRange,
  WorkspaceFileSearchRequest,
  WorkspaceFileSearchResult,
  WorkspaceFileStat,
  WorkspaceFileText,
  WorkspaceFileWatchFrame,
  WorkspaceLocation,
} from './types.ts'

export type * from './types.ts'
export type { WorkspaceFileScope } from './scope-auth.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host owner of the `workspaceFiles` Remote namespace. */
    workspaceFiles: WorkspaceFiles
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertLookupMap {
    /** Authorize a Session's workspace host and directory roots without activating an Agent. */
    workspaceFileScope: TypertLookup<WorkspaceFileScope, SessionId>
  }
}

/** Desktop-opener override and deployment caps on one page, one listing, or one search. */
export interface Config {
  /** Override platform desktop-opener detection for `desktopFiles`. */
  readonly nativeOpen?: boolean
  /**
   * Inclusive byte cap on one page's text and on one byte window.
   *
   * A page above this fails; it is not shortened, because a silently cut page
   * reads as the whole page. A byte window asking for more is refused the same
   * way. The file itself has no size cap: a caller pages through it.
   */
  readonly maxBytes: number
  /** Inclusive byte cap on a complete-file read or write; larger files are refused, never truncated. */
  readonly maxFileBytes: number
  /** Default and largest page size in lines; a request asking for more is refused. */
  readonly maxLines: number
  /** Cap on returned directory entries; the rest is dropped and reported cut. */
  readonly maxEntries: number
  /** Budgets on one search's matches, listed files, deadline and ripgrep process. */
  readonly search: SearchLimits
}

/** File operations shared by local `ctx.fs` and `ExecHostFiles.files(handle)`. */
type WorkspaceFileOperations = Pick<
  FileSystem,
  'resolve' | 'processPath' | 'stat' | 'lstat' | 'streamText' | 'readBytes' | 'readByteRange' | 'writeBytes' | 'listDir'
>

/** Resolved filesystem access for one authorized host: local `ctx.fs` or a remote execution host. */
interface HostAccess {
  readonly fs: WorkspaceFileOperations
  /** The execution host's file operations, message limit, and listing runner; absent for the local filesystem. */
  readonly remote?: {
    readonly files: ExecHostFileOperations
    readonly maxMessageBytes: number
    readonly search: RunRemoteListing
  }
}

/** One page cut from a decoded text stream. */
interface Page {
  readonly text: string
  /** Lines in `text`; `0` for a page past the last line. */
  readonly lines: number
  readonly eof: boolean
}

/** Refuse anything the wire schema admits as a number but a window cannot use: only safe integers index a file. */
function integerAtLeast(value: number, min: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < min) {
    throw new RemoteError('gateway/bad-request', `${name} must be a safe integer of at least ${min}`, {})
  }
  return value
}

/**
 * Cut lines `offset` through `offset + limit - 1` from decoded chunks, stopping
 * at the first character past the page so the rest of the file is never read.
 * Lines before the page are counted, not kept, and the page is refused the
 * moment its bytes exceed `maxBytes`, so one giant line cannot grow memory past
 * the cap either.
 */
async function cutPage(
  chunks: AsyncIterable<string>,
  offset: number,
  limit: number,
  maxBytes: number,
  path: string,
): Promise<Page> {
  const last = offset + limit - 1
  const lines: string[] = []
  let current = ''
  let bytes = 0
  let lineNumber = 1
  const admit = (size: number): void => {
    bytes += size
    if (bytes > maxBytes) {
      throw new RemoteError(
        'workspace-file/too-large',
        `lines ${offset}-${last} of "${path}" exceed the ${maxBytes} byte cap`,
        { path, limit: maxBytes },
      )
    }
  }
  const complete = (): void => {
    if (lines.length > 0) admit(1)
    lines.push(current)
    current = ''
  }
  for await (const chunk of chunks) {
    let position = 0
    while (position < chunk.length) {
      if (lineNumber > last) return { text: lines.join('\n'), lines: lines.length, eof: false }
      const newline = chunk.indexOf('\n', position)
      const segment = newline === -1 ? chunk.slice(position) : chunk.slice(position, newline)
      if (lineNumber >= offset) {
        admit(Buffer.byteLength(segment, 'utf8'))
        current += segment
      }
      if (newline === -1) break
      if (lineNumber >= offset) complete()
      lineNumber += 1
      position = newline + 1
    }
  }
  // Only an in-page line can be pending here: earlier lines were never kept,
  // and a character past the page returned above.
  if (current.length > 0) complete()
  return { text: lines.join('\n'), lines: lines.length, eof: true }
}

/** Strip the resolved child target: the wire carries names and metadata only. */
function directoryEntry(child: FsDirEntry): WorkspaceDirectoryEntry {
  return {
    name: child.name,
    type: child.type,
    ...child.size === undefined ? {} : { size: child.size },
  }
}

/** Host Remote file reads, conditional writes, and workspace directory observations over local or remote execution hosts. */
export class WorkspaceFiles extends TypertRemoteService {
  static inject = ['fs', 'sandboxPolicy', 'sessions', 'typert']

  static Config: z<Config> = z.object({
    nativeOpen: z.boolean(),
    maxBytes: z.number().step(1).min(1).default(2 * 1024 * 1024),
    maxFileBytes: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER - 1).default(32 * 1024 * 1024),
    maxLines: z.number().step(1).min(1).default(5000),
    maxEntries: z.number().step(1).min(1).default(2000),
    search: z.object({
      maxResults: z.number().step(1).min(1).default(512),
      maxEntries: z.number().step(1).min(1).default(100000),
      graceMs: z.number().step(1).min(1).max(2147483647).default(3000),
      timeoutMs: z.number().step(1).min(1).max(2147483647).default(30000),
      stderrMaxBytes: z.number().step(1).min(1).default(65536),
    }),
  })

  private readonly feed: WorkspaceChangeFeed
  private execHost: {
    readonly execHosts: ExecHostRegistry
    readonly files: ExecHostFiles
    readonly search: ExecHostWorkspaceSearchRunner
  } | undefined

  /**
   * @param ctx - Host context carrying the filesystem, Session store, and Typert registry.
   * @param config - deployment caps on one page, one listing, or one search, and the desktop-opener override.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'workspaceFiles')
    ctx.use(DesktopFiles, config)
    this.feed = new WorkspaceChangeFeed(ctx)
    ctx.inject(['execHosts'], (scope) => {
      this.execHost = {
        execHosts: scope.execHosts,
        files: new ExecHostFiles(scope.execHosts),
        search: scope.execHosts.define(execHostWorkspaceSearch, { result: execHostSearchResultSchema }),
      }
      scope.effect(() => () => { this.execHost = undefined }, 'workspace-files: exec-host files')
    })
    ctx.inject(['sessions', 'typert'], (scope) => {
      scope.typert.lookups.register('workspaceFileScope', {
        parameter: 'workspaceFileScope',
        wire: 'workspaceFileScopeId',
        resource: 'session',
        hostTypeSymbol: '@deepseek-ai/dsh-api-workspace-files#WorkspaceFileScope',
        wireTypeSymbol: '@deepseek-ai/dsh-session/types#SessionId',
        resolve: sessionId => resolveWorkspaceFileScope(scope, sessionId),
      })
    })
  }

  /**
   * Resolve the authorized scope other Host services use to open files of one Session.
   * @param sessionId - Session identity.
   * @param signal - cancellation for cold-Session reads.
   * @returns the authorized scope, or undefined when no live or stored Session has that identity.
   */
  scopeOf(sessionId: SessionId, signal?: AbortSignal): Promise<WorkspaceFileScope | undefined> {
    return resolveWorkspaceFileScope(this.ctx, sessionId, signal)
  }

  /**
   * Read one page of lines from a UTF-8 file readable by the authorized host's filesystem.
   * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
   * @param location - target host and absolute file path.
   * @param range - the line window; omitted fields take the page defaults.
   * @param signal - caller cancellation.
   * @returns the page, the file's version at the stat before it, and whether it reaches the last line.
   */
  @Remote
  async read(
    workspaceFileScope: WorkspaceFileScope,
    location: WorkspaceLocation,
    range: WorkspaceFileRange,
    signal: AbortSignal,
  ): Promise<WorkspaceFileText> {
    const { offset, limit } = this.resolvePage(range)
    return this.withAuthorizedFile(workspaceFileScope, location, async (access) => {
      const { target, info } = await this.locateFile(access, location.path, signal)
      const page = await this.cutPage(access, target, offset, limit, signal, location.path)
      if (page.text.includes(NUL)) {
        throw new RemoteError('workspace-file/not-text', `"${location.path}" contains NUL bytes`, { path: location.path })
      }
      return { ...this.statOf(access, target, info), offset, text: page.text, lines: page.lines, eof: page.eof }
    })
  }

  /**
   * Read a complete regular file or one byte range without text decoding.
   * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
   * @param location - target host and absolute file path, or path relative to `options.baseFile`'s directory.
   * @param options - optional absolute `baseFile` and byte range; without a range the complete-file cap applies.
   * @param signal - caller cancellation.
   * @returns native bytes with the file's version and size at the preceding stat, byte offset, and EOF marker.
   */
  @Remote
  async readBytes(
    workspaceFileScope: WorkspaceFileScope,
    location: WorkspaceLocation,
    options: WorkspaceByteReadOptions,
    signal: AbortSignal,
  ): Promise<WorkspaceFileBytes> {
    const window = options.range === undefined ? undefined : this.resolveWindow(options.range, location.path)
    const targetLocation = options.baseFile === undefined ? location : { ...location, path: options.baseFile }
    const pathField = options.baseFile === undefined ? 'path' : 'baseFile'
    return this.withAuthorizedFile(workspaceFileScope, targetLocation, async (access) => {
      const resolved = options.baseFile === undefined
        ? location.path
        : await this.relativePath(access, options.baseFile, location.path, signal)
      const { target, info } = await this.locateFile(access, resolved, signal)
      if (window !== undefined) {
        const { offset, length } = window
        const data = await access.fs.readByteRange(target, window, signal).catch((cause: unknown) => {
          if (hasErrorCode(cause, 'FS_TOO_LARGE')) {
            const limit = effectiveCap(this.config.maxBytes, access)
            throw new RemoteError(
              'workspace-file/too-large',
              `${length} bytes of "${location.path}" exceed the ${limit} byte cap`,
              { path: location.path, limit },
              { cause },
            )
          }
          throw cause
        })
        const eof = info.size === undefined ? data.length < length : offset + data.length >= info.size
        return { ...this.statOf(access, target, info), offset, data, eof }
      }
      const limit = this.config.maxFileBytes
      const data = await access.fs.readBytes(target, signal, limit).catch((cause: unknown) => {
        if (hasErrorCode(cause, 'FS_TOO_LARGE')) {
          const reported = effectiveCap(limit, access)
          throw new RemoteError(
            'workspace-file/too-large',
            `"${location.path}" exceeds the ${reported} byte full-file cap`,
            { path: location.path, limit: reported },
            { cause },
          )
        }
        throw cause
      })
      return { ...this.statOf(access, target, info), offset: 0, data, eof: true }
    }, pathField)
  }

  /**
   * Read one regular file's complete bytes on the host authorized for `location.hostId`, chunking
   * remote reads to fit the exec-host message limit and rejecting mid-read changes with
   * `workspace-file/changed`. Host services such as Office conversion use this instead of the
   * Remote methods, whose wire caps bound a single response.
   * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
   * @param location - target host and absolute file path.
   * @param maxBytes - inclusive byte cap; exceeding it rejects with `workspace-file/too-large`.
   * @param signal - cancels the active read and prevents subsequent range requests.
   * @returns the file's absolute path, version at the preceding stat, and complete bytes.
   */
  async readFileBytes(
    workspaceFileScope: WorkspaceFileScope,
    location: WorkspaceLocation,
    maxBytes: number,
    signal: AbortSignal,
  ): Promise<{ readonly absolutePath: string; readonly version: string; readonly data: Uint8Array }> {
    return this.withAuthorizedFile(workspaceFileScope, location, async (access) => {
      const { target, info } = await this.locateFile(access, location.path, signal)
      const absolutePath = access.fs.processPath(target)
      const tooLarge = (cause?: unknown): RemoteError => new RemoteError(
        'workspace-file/too-large', `"${location.path}" exceeds the ${maxBytes} byte cap`, { path: location.path, limit: maxBytes }, { cause },
      )
      if (info.size !== undefined && info.size > maxBytes) throw tooLarge()
      const refuseTooLarge = (cause: unknown): never => { throw hasErrorCode(cause, 'FS_TOO_LARGE') ? tooLarge(cause) : cause }
      const { remote } = access
      if (remote === undefined) {
        const data = await access.fs.readBytes(target, signal, maxBytes).catch(refuseTooLarge)
        return { absolutePath, version: info.version, data }
      }
      const chunks: Uint8Array[] = []
      let offset = 0
      let ended = false
      while (!ended) {
        // Reading one byte past the cap detects an oversized file whose stat omits its size.
        const length = effectiveCap(maxBytes - offset + 1, access)
        const part = await remote.files.readByteRange(target, { offset, length }, signal).catch(refuseTooLarge)
        signal.throwIfAborted()
        offset += part.length
        if (offset > maxBytes) throw tooLarge()
        chunks.push(part)
        ended = part.length < length
      }
      const changed = (cause?: unknown): RemoteError => new RemoteError(
        'workspace-file/changed', `"${location.path}" changed while reading`, { path: location.path }, { cause },
      )
      let after: { target: FsTarget; info: FsInfo }
      try {
        after = await this.locateFile(access, location.path, signal)
      } catch (cause: unknown) {
        if (cause instanceof RemoteError && (cause.code === 'workspace-file/not-found' || cause.code === 'workspace-file/not-regular-file')) {
          throw changed(cause)
        }
        throw cause
      }
      if (access.fs.processPath(after.target) !== absolutePath
        || after.info.version !== info.version
        || (info.size !== undefined && offset !== info.size)) {
        throw changed()
      }
      const [first] = chunks
      const data = first !== undefined && chunks.length === 1 ? first : Buffer.concat(chunks, offset)
      return { absolutePath, version: info.version, data }
    })
  }

  /**
   * Atomically create or replace one regular file with exact bytes. A `create` write takes place only while nothing
   * exists at the path, and a `replace` write only while the file still has `options.baseVersion`; otherwise it fails
   * with `workspace-file/conflict` and leaves the disk unchanged. Directories, symlinks, and content above
   * `maxFileBytes` are refused. The Session's sandbox mode confines its Agent, not the user, so it does not apply here.
   * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
   * @param location - target host and absolute file path.
   * @param data - canonical base64 encoding of the complete new content.
   * @param options - whether to create a missing file or replace `baseVersion`.
   * @param signal - caller cancellation.
   * @returns the written file's absolute path, version, and byte size.
   */
  @Remote
  async writeBytes(
    workspaceFileScope: WorkspaceFileScope,
    location: WorkspaceLocation,
    data: string,
    options: WorkspaceByteWriteOptions,
    signal: AbortSignal,
  ): Promise<WorkspaceFileStat> {
    const { path } = location
    const host = authorizeLocation(workspaceFileScope, location)
    const { rootDir } = workspaceFileScope.roots.find(root => root.host === host) as WorkspaceRootBinding
    const bytes = Buffer.from(data, 'base64')
    // `Buffer.from` skips characters outside the alphabet, which would store other bytes than the caller sent.
    if (bytes.toString('base64') !== data) {
      throw new RemoteError('gateway/bad-request', 'data must be canonical base64', {})
    }
    return this.withHostAccess(host, async (access) => {
      const limit = effectiveCap(this.config.maxFileBytes, access)
      if (bytes.byteLength > limit) {
        throw new RemoteError('workspace-file/too-large', `"${path}" exceeds the ${limit} byte limit`, { path, limit })
      }
      const entry = await access.fs.lstat(path, undefined, signal)
      if (entry !== undefined && entry.type !== 'file') {
        throw new RemoteError('workspace-file/not-regular-file', `"${path}" is a ${entry.type}`, { path, kind: entry.type })
      }
      const expected = writeIntentOf(options)
      try {
        const target = await access.fs.resolve(path, { signal })
        const { version } = await access.fs.writeBytes(
          target, bytes, { createMode: 0o600, expected }, signal, { mode: 'danger-full-access', workspaceRoot: rootDir },
        )
        return { absolutePath: access.fs.processPath(target), version, bytes: bytes.byteLength }
      } catch (cause: unknown) {
        if (hasErrorCode(cause, 'FS_STALE_VERSION') || hasErrorCode(cause, 'FS_NOT_OBSERVED')) {
          throw new RemoteError('workspace-file/conflict', `"${path}" changed on disk`, { path }, { cause })
        }
        if (hasErrorCode(cause, 'FS_NOT_FOUND')) {
          throw new RemoteError('workspace-file/not-found', `no entry at "${path}"`, { path }, { cause })
        }
        throw cause
      }
    })
  }

  /**
   * Report one regular file's identity, version, and size without its content.
   * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
   * @param location - target host and absolute file path.
   * @param signal - caller cancellation.
   * @returns the file's absolute path, current version, and byte size.
   */
  @Remote
  async stat(
    workspaceFileScope: WorkspaceFileScope,
    location: WorkspaceLocation,
    signal: AbortSignal,
  ): Promise<WorkspaceFileStat> {
    return this.withAuthorizedFile(workspaceFileScope, location, async (access) => {
      const { target, info } = await this.locateFile(access, location.path, signal)
      return this.statOf(access, target, info)
    })
  }

  /**
   * Watch one file or a directory's direct entries on an authorized host.
   * Files use the backend's read authority; a directory passes the same workspace containment check as `list`.
   * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
   * @param location - target host and absolute path; Host metadata determines whether it is a file or directory.
   * @param signal - generation cancellation.
   * @returns `ready` once the target watch is active, then current metadata for queued and live invalidations.
   * @throws RemoteError when watching is unavailable, the host is not authorized, the path is not absolute,
   *   or a directory neither resolves inside an authorized root nor descends from one.
   */
  @Remote({ mode: 'stream' })
  async *changes(
    workspaceFileScope: WorkspaceFileScope,
    location: WorkspaceLocation,
    signal: AbortSignal,
  ): AsyncIterable<WorkspaceFileWatchFrame> {
    const host = authorizeLocation(workspaceFileScope, location)
    if (host.kind === 'exec-host') {
      throw new RemoteError(
        'workspace-file/watch-unsupported',
        'Watching files or directories on a remote execution host is not supported',
        { path: location.path },
      )
    }
    yield* this.feed.follow(workspaceFileScope, location, signal)
  }

  /**
   * List the direct children of one directory confined to the Session's authorized roots on
   * `location.hostId`: one that resolves inside an authorized root, or one whose path, as the
   * backend spells it before following links, descends from a root by child names through a link
   * that resolves outside it.
   * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
   * @param location - target host and absolute directory path.
   * @param signal - caller cancellation.
   * @returns the directory's children in the backend's stable name order, bounded by the entry cap.
   */
  @Remote
  async list(
    workspaceFileScope: WorkspaceFileScope,
    location: WorkspaceLocation,
    signal: AbortSignal,
  ): Promise<WorkspaceDirectoryListing> {
    return this.withAuthorizedDirectory(workspaceFileScope, location, signal, async ({ access, target, workspacePath }) => {
      const entry = await access.fs.lstat(location.path, undefined, signal)
      if (entry === undefined) {
        throw new RemoteError('workspace-file/not-found', `no entry at "${location.path}"`, { path: location.path })
      }
      // A final link — a Windows junction or a symlink — is listed through the
      // directory it resolves to, matching the child type `listDir` reports for
      // that entry; `read` keeps its own no-follow gate on the final component.
      if (entry.type !== 'directory' && entry.type !== 'symlink') {
        throw new RemoteError(
          'workspace-file/not-directory',
          `"${location.path}" is a ${entry.type}`,
          { path: location.path, kind: entry.type },
        )
      }
      if (entry.type === 'symlink') {
        const info = await access.fs.stat(target, signal)
        if (info?.type !== 'directory') {
          throw new RemoteError(
            'workspace-file/not-directory',
            `"${location.path}" does not resolve to a directory`,
            { path: location.path, kind: 'symlink' },
          )
        }
      }
      const children = await access.fs.listDir(target, signal)
      return {
        path: workspacePath,
        entries: children.slice(0, this.config.maxEntries).map(directoryEntry),
        truncated: children.length > this.config.maxEntries,
      }
    })
  }

  /**
   * Search files and their inferred ancestor directories inside an authorized directory
   * with ripgrep, locally or on the authorized execution host.
   * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
   * @param location - target host and absolute directory path confined to an authorized root.
   * @param request - the query, literal exclusions, and hidden/ignore switches.
   * @param signal - caller cancellation, forwarded to the subprocess or exec host; rejection preserves its reason.
   * @returns matches capped by search.maxResults; incomplete marks excess rg files or exit 2.
   */
  @Remote
  async search(
    workspaceFileScope: WorkspaceFileScope,
    location: WorkspaceLocation,
    request: WorkspaceFileSearchRequest,
    signal: AbortSignal,
  ): Promise<WorkspaceFileSearchResult> {
    const query = request.query.trim()
    if (query.length === 0) throw new RemoteError('gateway/bad-request', 'query must not be blank', {})
    signal.throwIfAborted()
    return this.withAuthorizedDirectory(workspaceFileScope, location, signal, async ({ access, target }) => {
      const info = await access.fs.stat(target, signal)
      if (info === undefined) {
        throw new RemoteError('workspace-file/not-found', `no entry at "${location.path}"`, { path: location.path })
      }
      if (info.type !== 'directory') {
        throw new RemoteError(
          'workspace-file/not-directory',
          `"${location.path}" is a ${info.type}`,
          { path: location.path, kind: info.type },
        )
      }
      const spec = {
        cwd: access.fs.processPath(target),
        query,
        excludedPaths: request.excludedPaths,
        includeHidden: request.includeHidden,
        respectGitignore: request.respectGitignore,
        ...this.config.search,
      }
      if (access.remote !== undefined) return searchWorkspaceRemote(access.remote.search, spec, signal)
      const subprocess = this.ctx.get('subprocess')
      if (subprocess === undefined) {
        throw new RemoteError('workspace-file/search-failed', 'Workspace file search requires a subprocess provider', {})
      }
      return searchWorkspace(subprocess, spec, signal)
    })
  }

  /** Authorize a file location's host and absolute path, then open read-only access on that host. */
  private withAuthorizedFile<T>(
    scope: WorkspaceFileScope,
    location: WorkspaceLocation,
    run: (access: HostAccess) => Promise<T>,
    pathField = 'path',
  ): Promise<T> {
    return this.withHostAccess(authorizeLocation(scope, location, pathField), run)
  }

  /** Authorize a directory location on its host and confine it to the Session's authorized roots. */
  private withAuthorizedDirectory<T>(
    scope: WorkspaceFileScope,
    location: WorkspaceLocation,
    signal: AbortSignal,
    run: (authorized: {
      readonly access: HostAccess
      readonly target: FsTarget
      readonly workspacePath: string
    }) => Promise<T>,
  ): Promise<T> {
    return this.withAuthorizedFile(scope, location, async (access) => {
      const { target, workspacePath } = await authorizeLocation(scope, location, { fs: access.fs, signal })
      return run({ access, target, workspacePath })
    })
  }

  private async withHostAccess<T>(host: WorkspaceFileHost, run: (access: HostAccess) => Promise<T>): Promise<T> {
    if (host.kind === 'local') return run({ fs: this.ctx.fs })
    const execHost = this.execHost
    if (execHost === undefined) {
      throw new RemoteError(
        'workspace-file/host-unavailable',
        `Execution host "${host.id}" is unavailable: no exec-host registry is loaded`,
        { host: host.id },
      )
    }
    const handle = host.id as ExecHostHandle
    try {
      const files = execHost.files.files(handle)
      return await run({
        fs: files,
        remote: {
          files,
          maxMessageBytes: execHost.execHosts.limits.maxMessageBytes,
          search: (request, runSignal) => execHost.search(handle, request, { signal: runSignal }),
        },
      })
    } catch (error: unknown) {
      if (error instanceof RemoteError) throw error
      const unavailable = ExecHostFiles.unavailableMessage(error)
      if (unavailable === undefined) throw error
      throw new RemoteError('workspace-file/host-unavailable', unavailable, { host: host.id }, { cause: error })
    }
  }

  private async relativePath(
    access: HostAccess,
    baseFile: string,
    path: string,
    signal: AbortSignal,
  ): Promise<string> {
    const relative = path.replace(/\\/g, '/')
    if (relative.length === 0 || relative.startsWith('/') || /^[a-z][a-z\d+.-]*:/iu.test(relative) || relative.includes(NUL)) {
      throw new RemoteError('gateway/bad-request', 'path must be relative when baseFile is provided', {})
    }
    const { target } = await this.locateFile(access, baseFile, signal)
    const absolute = access.fs.processPath(target)
    const paths = absolute.startsWith('/') ? posix : win32
    return paths.resolve(paths.dirname(absolute), relative)
  }

  /** Apply the page defaults and caps here, so the request never carries them implicitly. */
  private resolvePage(range: WorkspaceFileRange): { offset: number; limit: number } {
    const offset = range.offset === undefined ? 1 : integerAtLeast(range.offset, 1, 'offset')
    const limit = range.limit === undefined ? this.config.maxLines : integerAtLeast(range.limit, 1, 'limit')
    if (limit > this.config.maxLines) {
      throw new RemoteError('gateway/bad-request', `limit must be at most ${this.config.maxLines}`, {})
    }
    return { offset, limit }
  }

  /** Apply the byte-window defaults and cap; a window above the cap is refused, not shortened. */
  private resolveWindow(range: WorkspaceByteRange, path: string): { offset: number; length: number } {
    const offset = range.offset === undefined ? 0 : integerAtLeast(range.offset, 0, 'offset')
    const length = range.length === undefined ? this.config.maxBytes : integerAtLeast(range.length, 1, 'length')
    if (offset + length > Number.MAX_SAFE_INTEGER) {
      throw new RemoteError('gateway/bad-request', 'offset plus length must stay a safe integer', {})
    }
    if (length > this.config.maxBytes) {
      throw new RemoteError(
        'workspace-file/too-large',
        `${length} bytes of "${path}" exceed the ${this.config.maxBytes} byte cap`,
        { path, limit: this.config.maxBytes },
      )
    }
    return { offset, length }
  }

  /**
   * All gates for a regular file at an absolute path, ending in the one stat that names its
   * version and size. The stat re-checks what `lstat` saw: the file may have gone or changed kind.
   */
  private async locateFile(
    access: HostAccess,
    path: string,
    signal: AbortSignal,
  ): Promise<{ target: FsTarget; info: FsInfo }> {
    const entry = await access.fs.lstat(path, undefined, signal)
    if (entry === undefined) {
      throw new RemoteError('workspace-file/not-found', `no entry at "${path}"`, { path })
    }
    if (entry.type !== 'file') {
      throw new RemoteError('workspace-file/not-regular-file', `"${path}" is a ${entry.type}`, { path, kind: entry.type })
    }
    const target = await access.fs.resolve(path, { signal })
    const info = await access.fs.stat(target, signal)
    if (info === undefined) {
      throw new RemoteError('workspace-file/not-found', `no entry at "${path}"`, { path })
    }
    if (info.type !== 'file') {
      throw new RemoteError('workspace-file/not-regular-file', `"${path}" is a ${info.type}`, { path, kind: info.type })
    }
    return { target, info }
  }

  private statOf(access: HostAccess, target: FsTarget, info: FsInfo): WorkspaceFileStat {
    return {
      absolutePath: access.fs.processPath(target),
      version: info.version,
      ...info.size === undefined ? {} : { bytes: info.size },
    }
  }

  /** Stream the file as text and cut the page, classifying the backend's non-text and size refusals. */
  private async cutPage(
    access: HostAccess,
    target: FsTarget,
    offset: number,
    limit: number,
    signal: AbortSignal,
    path: string,
  ): Promise<Page> {
    try {
      return await cutPage(await access.fs.streamText(target, signal), offset, limit, this.config.maxBytes, path)
    } catch (error: unknown) {
      if (hasErrorCode(error, 'FS_NOT_TEXT')) {
        throw new RemoteError('workspace-file/not-text', `"${path}" is not UTF-8 text`, { path }, { cause: error })
      }
      if (hasErrorCode(error, 'FS_TOO_LARGE')) {
        const cap = effectiveCap(this.config.maxBytes, access)
        throw new RemoteError('workspace-file/too-large', `"${path}" exceeds the ${cap} byte cap`, { path, limit: cap }, { cause: error })
      }
      throw error
    }
  }
}

/* v8 ignore start -- exhaustive WorkspaceByteWriteOptions discriminant */
function assertNever(value: never): never {
  throw new RemoteError('gateway/bad-request', `Unexpected workspace byte write option: ${JSON.stringify(value)}`, {})
}
/* v8 ignore stop */

function writeIntentOf(options: WorkspaceByteWriteOptions): FsWriteIntent {
  switch (options.kind) {
    case 'create':
      return { kind: 'createIfAbsent' }
    case 'replace':
      return { kind: 'replaceIfVersion', version: options.baseVersion as FsVersion }
    /* v8 ignore next 2 -- exhaustive WorkspaceByteWriteOptions discriminant */
    default:
      return assertNever(options)
  }
}

/** Effective byte cap for one read or write, bounded by the exec-host connection's message limit when remote. */
function effectiveCap(configured: number, { remote }: HostAccess): number {
  if (remote === undefined) return configured
  const messageCap = Math.max(1, remote.maxMessageBytes - 4096)
  return Math.min(configured, messageCap)
}

/**
 * Match a backend error by its code alone: the error class belongs to whichever
 * `dsh-fs` instance the provider loaded, so no class identity is shared across
 * the package boundary.
 */
function hasErrorCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

export default WorkspaceFiles

export { DesktopFiles } from './desktop-files.ts'
