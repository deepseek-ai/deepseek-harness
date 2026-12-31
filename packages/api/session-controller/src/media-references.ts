/**
 * Authenticated GET/HEAD /api/file reads bounded file responses through
 * the composed local filesystem or, when `sessionId` or `host` is specified,
 * through the Session's authorized host via `ctx.workspaceFiles`. The connection
 * service authenticates requests before this handler. A request without the current
 * `v` version is redirected, uncached, to the versioned URL, whose response
 * is cacheable indefinitely.
 * @module @deepseek-ai/dsh-api-session-controller/media-references
 */

import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { WorkspaceLocation } from '@deepseek-ai/dsh-api-workspace-files'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-attachment'
import { FsError, type FileSystem } from '@deepseek-ai/dsh-fs'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import { isAbsoluteWorkspacePath } from '@deepseek-ai/dsh-util-workspace-path'
import mime from 'mime-types'

const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  // HTML and SVG files may be opened directly on the authenticated API origin.
  'Content-Security-Policy': "sandbox; default-src 'none'",
}
const NO_STORE = { ...BASE_HEADERS, 'Cache-Control': 'private, no-store' }
// A versioned URL names one file version, so its response never changes.
const VERSIONED = { ...BASE_HEADERS, 'Cache-Control': 'private, max-age=31536000, immutable' }

/** HTTP status for each filesystem failure `/api/file` reports; other codes answer 500. */
const FS_STATUSES: Partial<Record<FsError['code'], number>> = {
  FS_NOT_FOUND: 404,
  FS_NOT_REGULAR_FILE: 403,
  FS_PERMISSION_DENIED: 403,
  FS_SANDBOX_DENIED: 403,
  FS_TOO_LARGE: 413,
  FS_ABORTED: 499,
}

/** HTTP status for each Workspace Files failure `/api/file` reports; other codes answer 500. */
const REMOTE_STATUSES: Partial<Record<string, number>> = {
  'gateway/bad-request': 400,
  'gateway/cancelled': 499,
  'workspace-file/not-found': 404,
  'workspace-file/not-regular-file': 403,
  'workspace-file/host-not-authorized': 403,
  'workspace-file/too-large': 413,
  'workspace-file/host-unavailable': 503,
}

function failResponse(request: Request, status: number, text: string): Response {
  return new Response(request.method === 'HEAD' ? null : text, { status, headers: NO_STORE })
}

function redirectResponse(query: URLSearchParams, version: string): Response {
  query.set('v', version)
  // Relative to the request URL, so deployment prefixes and the Desktop scheme are kept.
  return new Response(null, { status: 302, headers: { ...NO_STORE, Location: `?${query.toString()}` } })
}

function fileHeaders(path: string, bytes: number | undefined): Record<string, string> {
  return {
    ...VERSIONED,
    'Content-Type': mime.lookup(path) || 'application/octet-stream',
    ...(bytes === undefined ? {} : { 'Content-Length': String(bytes) }),
  }
}

async function serveLocalFile(
  request: Request,
  fs: FileSystem,
  path: string,
  version: string | null,
  maxBytes: number,
): Promise<Response> {
  if (!isAbsolute(path)) return failResponse(request, 400, 'absolute path required')
  try {
    const target = await fs.resolve(path, { signal: request.signal })
    const info = await fs.stat(target, request.signal)
    if (info === undefined) return failResponse(request, 404, 'not found')
    if (info.type !== 'file') return failResponse(request, 403, 'not a regular file')
    if (info.size !== undefined && info.size > maxBytes) return failResponse(request, 413, 'file exceeds byte limit')
    if (version !== info.version) return redirectResponse(new URLSearchParams({ path }), info.version)
    if (request.method === 'HEAD') return new Response(null, { headers: fileHeaders(target.displayPath, info.size) })
    const bytes = await fs.readBytes(target, request.signal, maxBytes)
    return new Response(bytes.slice(), { headers: fileHeaders(target.displayPath, bytes.byteLength) })
  } catch (error: unknown) {
    if (!(error instanceof FsError)) throw error
    return failResponse(request, FS_STATUSES[error.code] ?? 500, error.code)
  }
}

async function serveSessionFile(
  ctx: Context,
  request: Request,
  path: string,
  sessionId: string | null,
  host: string | null,
  version: string | null,
  maxBytes: number,
): Promise<Response> {
  if (host !== null && (host.length === 0 || host.includes('\0'))) return failResponse(request, 400, 'invalid host')
  if (sessionId === null || sessionId.length === 0) return failResponse(request, 400, 'sessionId required')
  if (sessionId.includes('\0')) return failResponse(request, 400, 'invalid sessionId')
  if (!isAbsoluteWorkspacePath(path)) return failResponse(request, 400, 'absolute path required')
  const workspaceFiles = ctx.get('workspaceFiles')
  if (workspaceFiles === undefined) return failResponse(request, 503, 'workspace files unavailable')
  const redirect = (current: string): Response =>
    redirectResponse(new URLSearchParams({ path, sessionId, ...(host === null ? {} : { host }) }), current)
  const location: WorkspaceLocation = host === null ? { path } : { path, hostId: host }
  try {
    const scope = await workspaceFiles.scopeOf(sessionId as SessionId, request.signal)
    if (scope === undefined) return failResponse(request, 404, 'session not found')
    const info = await workspaceFiles.stat(scope, location, request.signal)
    if (info.bytes !== undefined && info.bytes > maxBytes) return failResponse(request, 413, 'file exceeds byte limit')
    if (version !== info.version) return redirect(info.version)
    if (request.method === 'HEAD') return new Response(null, { headers: fileHeaders(info.absolutePath, info.bytes) })
    const result = await workspaceFiles.readFileBytes(scope, location, maxBytes, request.signal).catch((error: unknown) => {
      // A changed file may have disappeared or become a directory.
      if (remoteErrorOf(error)?.code === 'workspace-file/changed') return undefined
      throw error
    })
    if (result === undefined) return redirect((await workspaceFiles.stat(scope, location, request.signal)).version)
    if (result.version !== version) return redirect(result.version)
    return new Response(result.data.slice(), { headers: fileHeaders(info.absolutePath, result.data.byteLength) })
  } catch (error: unknown) {
    if (error instanceof FsError) return failResponse(request, FS_STATUSES[error.code] ?? 500, error.code)
    const remote = remoteErrorOf(error)
    if (remote === undefined) throw error
    return failResponse(request, REMOTE_STATUSES[remote.code] ?? 500, remote.code)
  }
}

async function serveFile(ctx: Context, request: Request, maxBytes: number): Promise<Response> {
  const params = new URL(request.url).searchParams
  const path = params.get('path')
  if (path === null || path.length === 0) return failResponse(request, 400, 'missing path')
  if (path.includes('\0')) return failResponse(request, 400, 'absolute path required')
  const sessionId = params.get('sessionId')
  const host = params.get('host')
  const version = params.get('v')
  if (host === null && sessionId === null) return serveLocalFile(request, ctx.fs, path, version, maxBytes)
  return serveSessionFile(ctx, request, path, sessionId, host, version, maxBytes)
}

/**
 * File-display contribution. The connection service supplies authentication;
 * `ctx.fs` serves requests without a Session, and `ctx.workspaceFiles`
 * authorizes and serves requests that name a Session or an execution host.
 */
export const SessionMediaReferences = {
  inject: ['connection', 'fs', 'attachments'],
  apply(ctx: Context): void {
    const maxBytes = ctx.attachments.imageLimits.maxImageBytes
    ctx.effect(() => ctx.connection.fetch.register({
      path: '/api/file',
      methods: ['GET', 'HEAD'],
      requestBody: 'buffered',
      fetch: request => serveFile(ctx, request, maxBytes),
    }), 'session-controller: /api/file')
  },
}
