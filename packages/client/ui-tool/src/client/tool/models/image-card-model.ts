/** Pure image-card derivation from raw result content and metadata. @module */
import type { AttachmentId } from '@deepseek-ai/dsh-attachment/types'
import type { ImageAttachmentRef, ImageMediaType } from '@deepseek-ai/dsh-attachment/types'
import type { ToolCallBlock } from './tool-call-model.ts'
import { parsedToolCall } from './raw-tool-call.ts'

/**
 * The image-card material one settled call contributes: the read path plus the
 * durable references the attachment slot renders as a gallery.
 *
 * The bytes are not here. `attachmentId` is opaque and provider-owned, so a UI
 * resolves it to a Gateway-authorized URL at render time; this model never parses
 * it nor derives a path from it.
 */
export interface ImageCardModel {
  /** The resolved path as recorded, unshortened; the row summary already shows the short form. */
  path: string
  /** The durable images this result returned, in result order. */
  images: readonly { readonly attachment: ImageAttachmentRef }[]
  /**
   * Text blocks other than the model-facing envelope (for example, text a
   * post-execute hook appended), joined in order; null when there are none.
   * The envelope itself is not repeated: its path and image facts are already
   * `path` and `images`.
   */
  extraText: string | null
}

/**
 * Only the resolved display path belongs in metadata. Nested calls can fall back to file_path. Read
 * the image from settled content because post-execute hooks may have replaced it.
 */
interface ImageMeta {
  path: string
}

/**
 * Whether a wire value is a usable pixel or byte measure.
 * @param value - unvalidated wire value.
 * @returns true when it is a positive integer.
 */
function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

/** The envelope `formatImageReadOutput` writes, matched by shape. */
const IMAGE_ENVELOPE = /^<path>[^\n]*<\/path>\n<type>image<\/type>\n<content>\n[\s\S]*\n<\/content>$/u

/** The media types a durable image block may claim; anything else declines.
 *  Hand-written mirror of `ImageMediaType` from dsh-attachment — the wire
 *  boundary needs a runtime check and feature plugins must not import values
 *  from each other; a new member added there must be added here too, or the
 *  decline point below silently degrades that image to the generic card. */
const IMAGE_MEDIA_TYPES: ReadonlySet<ImageMediaType> = new Set([
  'image/png', 'image/jpeg', 'image/webp', 'image/gif',
])

/** Runtime membership check; the cast is safe because the set holds exactly the four members. */
function isImageMediaType(value: string): value is ImageMediaType {
  return IMAGE_MEDIA_TYPES.has(value as ImageMediaType)
}

/**
 * Reject malformed replay metadata without throwing. Nested calls can lack metadata and use the
 * original file_path. Treat attachment IDs as opaque across providers.
 * @param meta - persisted presentation metadata of unknown shape.
 * @returns the narrowed path, or null when it does not match.
 */
function imageMeta(meta: unknown): ImageMeta | null {
  if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) return null
  const { path } = meta as Record<string, unknown>
  if (typeof path !== 'string' || path === '') return null
  return { path }
}

/**
 * Read references from settled image blocks in order. A malformed block requires the generic fallback
 * for the entire card. IDs are opaque across providers.
 * @param content - the settled result's content blocks.
 * @returns the narrowed references, or null when no valid image block is present.
 */
function imageReferences(content: readonly unknown[]): ImageAttachmentRef[] | null {
  const refs: ImageAttachmentRef[] = []
  for (const part of content) {
    if (typeof part !== 'object' || part === null) continue
    const { type, attachment } = part as { type?: unknown; attachment?: unknown }
    if (type !== 'image') continue
    if (typeof attachment !== 'object' || attachment === null || Array.isArray(attachment)) return null
    const {
      attachmentId, mediaType, bytes, width, height, name, originalDimensions,
    } = attachment as Record<string, unknown>
    if (typeof attachmentId !== 'string' || attachmentId === '') return null
    if (typeof mediaType !== 'string' || !isImageMediaType(mediaType)) return null
    // Narrowed one at a time: a loop over the three does validate them, but the
    // control-flow analysis does not carry that back to the object below.
    if (!positiveInteger(bytes) || !positiveInteger(width) || !positiveInteger(height)) return null
    if (name !== undefined && typeof name !== 'string') return null
    // The store records input dimensions when normalization downsampled the
    // image; rebuild the pair so a renderer that needs the original size gets
    // it, and decline on a malformed pair like any other field.
    let inputDimensions: ImageAttachmentRef['originalDimensions'] | undefined
    if (originalDimensions !== undefined) {
      if (typeof originalDimensions !== 'object' || originalDimensions === null || Array.isArray(originalDimensions)) return null
      const { width: inputWidth, height: inputHeight } = originalDimensions as Record<string, unknown>
      if (!positiveInteger(inputWidth) || !positiveInteger(inputHeight)) return null
      inputDimensions = { width: inputWidth, height: inputHeight }
    }
    refs.push({
      attachmentId: attachmentId as AttachmentId,
      mediaType,
      bytes,
      width,
      height,
      ...name === undefined ? {} : { name },
      ...inputDimensions === undefined ? {} : { originalDimensions: inputDimensions },
    })
  }
  return refs.length > 0 ? refs : null
}

/**
 * Join the text blocks other than the image envelope, in order. A post-execute
 * hook that appends further text blocks keeps them visible under the gallery
 * instead of being dropped.
 * @param content - the settled result's text blocks.
 * @returns the joined text, or null when there is none.
 */
function extraTexts(content: readonly { type: string; text?: string }[]): string | null {
  const parts = content.flatMap(part => part.type === 'text' && typeof part.text === 'string' && !IMAGE_ENVELOPE.test(part.text)
    ? [part.text]
    : [])
  return parts.length > 0 ? parts.join('\n') : null
}

/**
 * Whether the content carries only blocks the card consumes.
 *
 * `ContentBlock` is a merge-extensible union, so a post-execute hook could
 * append a block of a type this card does not render (reasoning, an extension
 * type, or a non-object). Rendering the card anyway would silently hide that
 * block, so anything beyond a well-formed text or image object declines to the
 * generic card, which shows the flattened content.
 * @param content - the settled result's content blocks.
 * @returns true when every block is a text or image object with usable fields.
 */
function fullyRendered(content: readonly unknown[]): boolean {
  return content.every((part) => {
    if (typeof part !== 'object' || part === null) return false
    const { type, text } = part as { type?: unknown; text?: unknown }
    return type === 'image' || (type === 'text' && typeof text === 'string')
  })
}

/**
 * Collect the images that `read_image` calls nested in a program call returned.
 * @param block - program Tool block, in any stage.
 * @returns the images in call order, including those of programs nested in it.
 */
export function programImages(block: ToolCallBlock): ImageCardModel['images'] {
  return block.subCalls.flatMap(subCall => [...imageCardModel(subCall)?.images ?? [], ...programImages(subCall)])
}

/**
 * Derive a settled image card after validating the call head, persisted
 * metadata (or its argument fallback), and the model-facing image envelope.
 *
 * The card is result-side only: a call carries no content until `execute`
 * returns, so a running `read_image` has none and this returns null for it.
 * Both root and nested calls settle as ToolResultNode. Historical nested
 * records without presentation metadata fall back to the call's own
 * `file_path` argument for the path.
 * @param block - running or settled Tool block.
 * @returns the image-card props, or null for the generic path.
 */
export function imageCardModel(block: ToolCallBlock): ImageCardModel | null {
  // Result-side only: a running call is not a ToolResultNode and carries no
  // content, so it has no card here.
  if (!('kind' in block) || block.isError) return null
  const call = parsedToolCall(block)
  if (call?.name !== 'read_image') return null
  const { file_path: filePath } = call.args
  if (typeof filePath !== 'string' || filePath.trim() === '') return null
  // Historical nested records without metadata use the authored file_path
  // for the path. A root call with missing or malformed meta
  // declines — malformed tool data falls back to the generic card, which shows
  // the flattened content rather than an author-typed path.
  const metaPath = imageMeta(block.meta)?.path
  const path = metaPath ?? (block.parentCallId !== undefined ? filePath : null)
  if (path === null) return null
  // The card renders only text and image blocks; a block of any other type must
  // not be silently hidden, so the whole card declines to the generic form.
  if (!fullyRendered(block.content)) return null
  // The references come from the result's own image blocks, the single source of
  // truth; `meta` contributes only the path, which the content does not carry.
  const refs = imageReferences(block.content)
  if (refs === null) return null
  // A result without the envelope is not a well-formed image read.
  if (!block.content.some(part => part.type === 'text' && typeof part.text === 'string' && IMAGE_ENVELOPE.test(part.text))) return null
  return {
    path,
    images: refs.map(ref => ({ attachment: ref })),
    extraText: extraTexts(block.content),
  }
}
