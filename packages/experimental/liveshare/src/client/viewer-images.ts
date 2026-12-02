/**
 * Viewer-local plugin that shows the owner's local images a visible Session's messages reference.
 *
 * The page renders such an image as `<img src=".../api/file?path=...">`, the owner's authenticated file
 * route. The Relay serves no such route, so on a viewer page that load fails and the image falls back to
 * its alt text. This plugin replaces each such source, before its load can fail, with a transparent
 * placeholder, reads the bytes through the owner's `liveshareViewer/image` call, and sets the image to an
 * object URL of them. A refused read restores the original source, so the image shows the page's own
 * failure state.
 *
 * The client face mounts this plugin only on a viewer page; the owner's own page keeps its file route.
 *
 * @module @deepseek-ai/dsh-experimental-liveshare/src/client/viewer-images
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import { VIEWER_IMAGE_ENDPOINT, type ViewerAssetBody, type ViewerImageRequest } from '../viewer-channel.ts'

export const name = 'liveshare-viewer-images'

/** The Connection carries the image reads. */
export const inject: readonly string[] = ['connection']

/** Transparent 1x1 GIF an image shows while its bytes are read; it never fires the image's `error`. */
export const VIEWER_IMAGE_PENDING_SOURCE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

/**
 * Waits before re-reading an image the owner does not yet find referenced, in milliseconds.
 *
 * A message that is still streaming is not committed until its step ends, so its image is read again
 * on this schedule before the page gives up on it.
 */
export const VIEWER_IMAGE_RETRY_DELAYS_MS: readonly number[] = [1000, 2000, 4000, 8000, 16000]

/** Outcome of one image read as this plugin uses it. */
export type ViewerImageReadResult =
  | { readonly ok: true; readonly value: ViewerAssetBody }
  | { readonly ok: false; readonly code: string }

/**
 * Read one image's bytes from the owner.
 * @param path - Absolute path the page's file route names.
 * @param signal - Aborted when the plugin unmounts.
 * @returns The image, or the refusal code.
 */
export type ViewerImageRead = (path: string, signal: AbortSignal) => Promise<ViewerImageReadResult>

/** Browser members this module uses, so a test can supply its own. */
export interface ViewerImageHost {
  readonly document: Document
  readonly createObjectURL: (blob: Blob) => string
  readonly revokeObjectURL: (url: string) => void
  readonly setTimeout: (callback: () => void, ms: number) => unknown
  readonly clearTimeout: (handle: unknown) => void
}

/**
 * The owner file one image source names, when it is the page's own file route.
 * @param document - Page document; its base URL resolves the source.
 * @param src - The image's `src` attribute.
 * @returns The absolute path in the route's `path` parameter, or undefined for any other source.
 */
export function viewerImagePath(document: Document, src: string | null): string | undefined {
  if (src === null || src === '') return undefined
  let url: URL
  let base: URL
  try {
    base = new URL(document.baseURI)
    url = new URL(src, base)
  } catch {
    return undefined // A source this page cannot resolve names no file route.
  }
  if (url.origin !== base.origin || !url.pathname.endsWith('/api/file')) return undefined
  const path = url.searchParams.get('path')
  return path === null || path === '' ? undefined : path
}

/**
 * Whether one owner answer carries image bytes.
 * @param value - Success value of one image read, as the wire delivered it.
 * @returns True for an image media type with base64 bytes.
 */
export function isImageBody(value: unknown): value is ViewerAssetBody {
  if (typeof value !== 'object' || value === null) return false
  const body = value as Partial<Record<keyof ViewerAssetBody, unknown>>
  return typeof body.contentType === 'string' && body.contentType.startsWith('image/') && typeof body.base64 === 'string'
}

/**
 * Decode one image answer into an object URL.
 * @param host - Browser members that create the URL.
 * @param body - The owner's image bytes and media type.
 * @returns The object URL.
 */
function objectUrlOf(host: ViewerImageHost, body: ViewerAssetBody): string {
  const bytes = Uint8Array.from(atob(body.base64), character => character.charCodeAt(0))
  return host.createObjectURL(new Blob([bytes], { type: body.contentType }))
}

/**
 * Replace every file-route image source in one document with the owner's bytes, now and as the page
 * renders more.
 * @param host - Page document and the browser members this module uses.
 * @param read - Reads one image from the owner.
 * @returns Disposer that stops observing, cancels pending reads, and revokes every object URL it made.
 */
export function installViewerImages(host: ViewerImageHost, read: ViewerImageRead): () => void {
  const { document } = host
  const lifetime = new AbortController()
  // One object URL per path for the page's lifetime; a refused read is not kept, so a later image retries.
  const loads = new Map<string, Promise<string | undefined>>()
  const objectUrls = new Set<string>()
  const timers = new Set<unknown>()
  // Sources this module restored after a refused read; adopting them again would loop.
  const restored = new WeakMap<Element, string>()
  // The page's own source of every image this module replaced, so disposal can give each one back.
  const originals = new WeakMap<Element, string>()

  const wait = (ms: number): Promise<void> => new Promise((resolve) => {
    const handle = host.setTimeout(() => {
      timers.delete(handle)
      resolve()
    }, ms)
    timers.add(handle)
  })

  // Read through a call: disposal can abort the lifetime during any await below.
  const stopped = (): boolean => lifetime.signal.aborted
  const fetchImage = async (path: string): Promise<string | undefined> => {
    for (let attempt = 0; ; attempt++) {
      let result: ViewerImageReadResult
      try {
        result = await read(path, lifetime.signal)
      } catch {
        return undefined // A lost or cancelled read shows the page's own failure state.
      }
      if (stopped()) return undefined
      if (result.ok) {
        const url = objectUrlOf(host, result.value)
        objectUrls.add(url)
        return url
      }
      const delay = VIEWER_IMAGE_RETRY_DELAYS_MS[attempt]
      if (result.code !== 'liveshare/image-not-referenced' || delay === undefined) return undefined
      await wait(delay)
      if (stopped()) return undefined
    }
  }

  const load = (path: string): Promise<string | undefined> => {
    const known = loads.get(path)
    if (known !== undefined) return known
    const pending = fetchImage(path).then((url) => {
      if (url === undefined) loads.delete(path)
      return url
    })
    loads.set(path, pending)
    return pending
  }

  const adopt = (image: Element): void => {
    const src = image.getAttribute('src')
    if (src === null || restored.get(image) === src) return
    const path = viewerImagePath(document, src)
    if (path === undefined) return
    // Replacing the source before the browser answers it cancels the file-route load, whose failure
    // would otherwise switch the page's image to its alt text.
    originals.set(image, src)
    image.setAttribute('src', VIEWER_IMAGE_PENDING_SOURCE)
    void load(path).then((url) => {
      // The page set another source meanwhile; that source is adopted on its own.
      if (lifetime.signal.aborted || image.getAttribute('src') !== VIEWER_IMAGE_PENDING_SOURCE) return
      if (url === undefined) restored.set(image, src)
      image.setAttribute('src', url ?? src)
    })
  }

  const visit = (node: Node): void => {
    if (node.nodeType !== 1) return
    const element = node as Element
    if (element.nodeName === 'IMG') adopt(element)
    for (const image of element.querySelectorAll('img')) adopt(image)
  }

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes') visit(record.target)
      else for (const node of record.addedNodes) visit(node)
    }
  })
  observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] })
  for (const image of document.querySelectorAll('img')) adopt(image)

  return () => {
    observer.disconnect()
    // An image still showing this module's placeholder or object URL gets the page's own source back, so a
    // successor installed in the same document (a client reload) adopts and reads it again instead of
    // keeping an empty placeholder or a revoked URL. A source the page set itself is left alone.
    for (const image of document.querySelectorAll('img')) {
      const original = originals.get(image)
      const current = image.getAttribute('src')
      if (original === undefined || current === null) continue
      if (current === VIEWER_IMAGE_PENDING_SOURCE || objectUrls.has(current)) image.setAttribute('src', original)
    }
    lifetime.abort()
    for (const handle of timers) host.clearTimeout(handle)
    timers.clear()
    for (const url of objectUrls) host.revokeObjectURL(url)
    objectUrls.clear()
    loads.clear()
  }
}

/**
 * Read images through the page's Connection and replace the page's file-route images with them.
 * @param ctx - Viewer page context carrying the Connection.
 */
export function apply(ctx: ClientContext): void {
  const connection = ctx.get('connection') as ConnectionHandle
  const read: ViewerImageRead = async (path, signal) => {
    const payload: ViewerImageRequest = { path }
    const result = await connection.rpc.call('/api', VIEWER_IMAGE_ENDPOINT, payload, signal)
    if (!result.ok) return { ok: false, code: result.error.code }
    return isImageBody(result.value) ? { ok: true, value: result.value } : { ok: false, code: 'liveshare/image-invalid' }
  }
  ctx.effect(() => installViewerImages({
    document,
    createObjectURL: blob => URL.createObjectURL(blob),
    revokeObjectURL: (url) => { URL.revokeObjectURL(url) },
    setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
    clearTimeout: (handle) => { globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>) },
  }, read), 'liveshare: show shared local images through the viewer read')
}
