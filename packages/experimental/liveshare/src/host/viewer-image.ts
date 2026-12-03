/**
 * Owner-side read of one local image a share reader's page renders from a visible Session.
 *
 * An assistant message can show a file on the owner's machine with Markdown image syntax. The owner's own
 * page loads it from the authenticated file route, which the Relay does not serve, so a viewer page asks
 * through {@link VIEWER_IMAGE_ENDPOINT} instead. The read is narrower than that route: it serves a path only
 * when an assistant message of a Session the reader can see references it as an image, only when the
 * file's leading bytes are a supported raster image, and only within the owner's image byte limit.
 *
 * Image references are read with the grammar the Chat renderer uses — CommonMark with GFM and TeX math —
 * so text the page shows literally, such as a code span or an escaped `\![x](...)`, grants nothing, and a
 * relative destination resolves from the Session's current `workingDirectory`, as the page resolves it.
 * @module @deepseek-ai/dsh-experimental-liveshare/src/host/viewer-image
 */

import { isAbsolute, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { FsError, type FsInfo, type FsTarget } from '@deepseek-ai/dsh-fs'
import type { ViewerAssetBody, ViewerImageRefusalCode } from '../viewer-channel.ts'
import type { Definition, Nodes, Paragraph } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { mathFromMarkdown } from 'mdast-util-math'
import { gfm } from 'micromark-extension-gfm'
import { math } from 'micromark-extension-math'
// Type-only: pulls the `workingDirectory` projection value into `SessionProjectionMap`.
import type {} from '@deepseek-ai/dsh-working-directory'
import type { ProjectionSnapshot } from '@deepseek-ai/dsh-session-projection'
import { isRecord } from './wire-json.ts'

/** Outcome of one image read: the image bytes, or the refusal the page reports. */
export type ViewerImageResult =
  | { readonly ok: true; readonly value: ViewerAssetBody }
  | { readonly ok: false; readonly code: ViewerImageRefusalCode; readonly message: string }

/**
 * Read one referenced image for a reader.
 * @param sessionIds - Sessions the reader can see: the share's sources and the reader's own forks.
 * @param path - Absolute path the page's file route names.
 * @param signal - Cancellation of the forwarded request.
 * @returns The image, or the refusal.
 */
export type ViewerImageReader = (
  sessionIds: readonly string[],
  path: string,
  signal?: AbortSignal,
) => Promise<ViewerImageResult>

/** One Session observation as this read uses it. */
interface ObservedSession extends Disposable {
  readonly header: { readonly cwd?: string }
  readonly events: readonly { readonly type: string; readonly data?: unknown }[]
  readonly projections?: Pick<ProjectionSnapshot, 'values'>
}

/** Session query members this read uses. */
interface SessionObservations {
  observeSession(
    sessionId: string,
    options: { readonly signal?: AbortSignal; readonly projectionMode: 'all' },
  ): Promise<ObservedSession>
}

/** Filesystem members this read uses. */
interface ImageFileSystem {
  resolve(path: string, options?: { readonly signal?: AbortSignal }): Promise<FsTarget>
  stat(target: FsTarget, signal?: AbortSignal): Promise<FsInfo | undefined>
  readBytes(target: FsTarget, signal: AbortSignal | undefined, maxBytes: number): Promise<Uint8Array>
}

/** Attachment service member this read uses: the same byte limit the owner's file route applies. */
interface ImageLimits {
  readonly imageLimits: { readonly maxImageBytes: number }
}

// The Chat renderer's settled grammar; `singleTilde: false` matches its strikethrough option.
const MARKDOWN_OPTIONS = {
  extensions: [gfm({ singleTilde: false }), math()],
  mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
}

// A paragraph the renderer reads as one image although CommonMark does not: a local path with bare spaces.
const SPACED_LOCAL_IMAGE = /^!\[[^\]\n]*\]\(((?:\/(?!\/)|\.{1,2}\/|[a-z]:[\\/])[^\n<>()[\]"']+\.[a-z\d]+)\)$/iu
// Raster extensions only: the renderer recovers a spaced path only for an image extension, and this read
// serves raster bytes only, so the recovered set never exceeds what the page shows.
const RASTER_EXTENSION = /\.(?:png|jpe?g|gif|webp|avif)$/iu

/**
 * The destination of a paragraph the renderer shows as a spaced local image.
 * @param paragraph - Paragraph node.
 * @param text - Markdown source the node's offsets point into.
 * @returns The authored destination, or undefined for any other paragraph.
 */
function spacedLocalImage(paragraph: Paragraph, text: string): string | undefined {
  const [only, ...rest] = paragraph.children
  if (only?.type !== 'text' || rest.length > 0) return undefined
  // An escape or entity changed the text, so the source was not literally an image.
  /* v8 ignore next -- fromMarkdown positions every node it parses, with offsets. */
  const source = only.position === undefined ? undefined : text.slice(only.position.start.offset, only.position.end.offset)
  if (source !== only.value) return undefined
  const destination = SPACED_LOCAL_IMAGE.exec(only.value)?.[1]
  return destination !== undefined && destination.includes(' ') && RASTER_EXTENSION.test(destination) ? destination : undefined
}

/**
 * Destinations of every image the Chat renderer shows for one Markdown text, as written.
 * @param text - Markdown text of one assistant text block.
 * @returns The destinations of inline images, resolved reference images, and spaced local images, in order.
 */
export function markdownImageDestinations(text: string): string[] {
  const root = fromMarkdown(text, MARKDOWN_OPTIONS)
  const definitions = new Map<string, Definition>()
  const references: string[] = []
  const destinations: string[] = []
  const visit = (node: Nodes): void => {
    if (node.type === 'image' && node.url !== '') destinations.push(node.url)
    else if (node.type === 'imageReference') references.push(node.identifier.toUpperCase())
    else if (node.type === 'definition' && !definitions.has(node.identifier.toUpperCase())) definitions.set(node.identifier.toUpperCase(), node)
    else if (node.type === 'paragraph') {
      const spaced = spacedLocalImage(node, text)
      if (spaced !== undefined) destinations.push(spaced)
    }
    if ('children' in node) for (const child of node.children) visit(child)
  }
  visit(root)
  for (const identifier of references) {
    const url = definitions.get(identifier)?.url
    if (url !== undefined && url !== '') destinations.push(url)
  }
  return destinations
}

/**
 * The local file one authored image destination names, decoded the way the page decodes it.
 * @param destination - Destination as written in Markdown.
 * @param cwd - Working directory of the Session the message belongs to; relative destinations resolve from it.
 * @returns The normalized absolute path, or undefined for a URL, a malformed escape, or a relative
 *   destination without a working directory.
 */
export function referencedImagePath(destination: string, cwd: string | undefined): string | undefined {
  let path: string
  try { path = decodeURIComponent(destination.replace(/[?#][\s\S]*$/u, '')) }
  catch { return undefined } // A malformed URL escape names no file, as on the owner's page.
  if (path === '' || /^[a-z][a-z0-9+.-]*:\/\//iu.test(path) || /^[/\\]{2}/u.test(path)) return undefined
  if (isAbsolute(path)) return resolve(path)
  return cwd === undefined ? undefined : resolve(cwd, path)
}

/**
 * The image type of one file's leading bytes.
 * @param bytes - The file's bytes.
 * @returns The media type for PNG, JPEG, GIF, WebP, or AVIF; undefined for anything else, including SVG.
 */
export function sniffImageType(bytes: Uint8Array): string | undefined {
  const ascii = (from: number, to: number): string => String.fromCharCode(...bytes.subarray(from, to))
  if (bytes.length >= 8 && ascii(0, 8) === '\u0089PNG\r\n\u001a\n') return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 6 && (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a')) return 'image/gif'
  if (bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp'
  if (bytes.length >= 12 && ascii(4, 8) === 'ftyp' && /^avi[fs]$/u.test(ascii(8, 12))) return 'image/avif'
  return undefined
}

/**
 * The directory a Session's relative image destinations resolve from, as the Chat page resolves them.
 * @param observed - The Session observation.
 * @returns The projected current `workingDirectory`, else the header's original directory.
 */
export function imageDirectory(observed: Pick<ObservedSession, 'header' | 'projections'>): string | undefined {
  const projected = observed.projections?.values.workingDirectory
  return typeof projected === 'string' ? projected : observed.header.cwd
}

/**
 * Whether one observed Session's assistant messages reference a path as an image.
 * @param observed - The Session observation.
 * @param path - Normalized absolute path the reader asks for.
 * @returns True when an image the renderer shows for an assistant message resolves to `path`.
 */
function referencesImage(observed: ObservedSession, path: string): boolean {
  const cwd = imageDirectory(observed)
  for (const event of observed.events) {
    if (event.type !== 'assistant/message' || !isRecord(event.data) || !isRecord(event.data.message)) continue
    const content = event.data.message.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') continue
      for (const destination of markdownImageDestinations(block.text)) {
        if (referencedImagePath(destination, cwd) === path) return true
      }
    }
  }
  return false
}

function refused(code: ViewerImageRefusalCode, message: string): ViewerImageResult {
  return { ok: false, code, message }
}

/**
 * Build the image read against the owner's own Session query, filesystem, and attachment limit.
 *
 * Each service is read per call, so a composition that mounts one later serves the next read; a
 * composition without one refuses with `liveshare/image-unavailable`.
 * @param ctx - Owner Host context.
 * @returns The reader the viewer dispatch calls.
 */
export function createViewerImageReader(ctx: Context): ViewerImageReader {
  return async (sessionIds, requested, signal) => {
    if (requested === '' || requested.includes('\0') || !isAbsolute(requested)) {
      return refused('liveshare/image-invalid', 'an absolute image path is required')
    }
    const query = ctx.get('sessionQuery') as SessionObservations | undefined
    const fs = ctx.get('fs') as ImageFileSystem | undefined
    const limits = ctx.get('attachments') as ImageLimits | undefined
    if (query === undefined || fs === undefined || limits === undefined) {
      return refused('liveshare/image-unavailable', 'this owner serves no shared images')
    }
    const path = resolve(requested)
    let referenced = false
    for (const sessionId of sessionIds) {
      using observed = await query.observeSession(sessionId, { ...(signal === undefined ? {} : { signal }), projectionMode: 'all' })
      if (referencesImage(observed, path)) {
        referenced = true
        break
      }
    }
    if (!referenced) return refused('liveshare/image-not-referenced', `no visible message shows ${path} as an image`)
    const maxBytes = limits.imageLimits.maxImageBytes
    let bytes: Uint8Array
    try {
      const target = await fs.resolve(path, signal === undefined ? {} : { signal })
      const info = await fs.stat(target, signal)
      if (info === undefined || info.type !== 'file') return refused('liveshare/image-not-found', `${path} is not a file`)
      if (info.size !== undefined && info.size > maxBytes) {
        return refused('liveshare/image-too-large', `${path} exceeds ${String(maxBytes)} bytes`)
      }
      bytes = await fs.readBytes(target, signal, maxBytes)
    } catch (error: unknown) {
      if (!(error instanceof FsError)) throw error
      if (error.code === 'FS_TOO_LARGE') return refused('liveshare/image-too-large', `${path} exceeds ${String(maxBytes)} bytes`)
      if (error.code === 'FS_ABORTED') throw error
      // Missing, denied, and non-regular targets read the same to a reader: the file cannot be shown.
      return refused('liveshare/image-not-found', `${path} cannot be read (${error.code})`)
    }
    const contentType = sniffImageType(bytes)
    if (contentType === undefined) return refused('liveshare/image-unsupported', `${path} is not a supported image`)
    return { ok: true, value: { contentType, base64: Buffer.from(bytes).toString('base64') } }
  }
}
