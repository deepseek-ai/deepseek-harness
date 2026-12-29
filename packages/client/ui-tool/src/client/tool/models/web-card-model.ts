/** Pure web-card derivation from raw web result metadata. @module */
import { webImagePreviews, type WebBlockProps } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MessageImageSource } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ToolCallBlock } from './tool-call-model.ts'
import { parsedToolCall } from './raw-tool-call.ts'

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never

/** Web-card data owned by the presenter; render sites add localized labels and classes. */
export type WebCardModelProps = DistributiveOmit<WebBlockProps, 'labels' | 'className'>

function validWebCall(block: ToolCallBlock): 'web_search' | 'web_fetch' | null {
  const call = parsedToolCall(block)
  if (call === null) return null
  if (call.name === 'web_search') return validSearchArgs(call.args) ? call.name : null
  if (call.name === 'web_fetch') {
    const { url } = call.args
    return typeof url === 'string' && url.trim() !== '' ? call.name : null
  }
  return null
}

/** Narrow parsed JSON to an object with readable fields. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether a value is absent or a string. */
function optionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string'
}

/** Whether a value is a string with content besides whitespace. */
function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

/**
 * Whether `web_search` arguments are one of the forms the tool accepts: queries
 * alone, queries with a result `type`, or a query `image` with optional queries
 * and `region`.
 * @param args - the parsed call arguments.
 * @returns false for a missing or malformed declared argument.
 */
function validSearchArgs(args: Record<string, unknown>): boolean {
  const { queries, type, image } = args
  if (type !== undefined && type !== 'web' && type !== 'image') return false
  if (queries !== undefined && !(Array.isArray(queries) && queries.every(nonBlank))) return false
  const queried = Array.isArray(queries) && queries.length > 0
  if (image === undefined) return queried
  if (!isRecord(image) || !nonBlank(image.source)) return false
  const { region } = image
  if (region === undefined) return true
  return isRecord(region)
    && [region.x_min, region.y_min, region.x_max, region.y_max].every(bound => bound === undefined || typeof bound === 'number')
}

interface WebSourceImage {
  url: string
  thumbnailUrl?: string
  alt?: string
}

interface WebSource {
  url: string
  title?: string
  snippet?: string
  publishedAt?: string
  image?: WebSourceImage
}

/**
 * Read the image of one persisted source. The origin address is validated and
 * left out: the card loads only the address the result names for display.
 * @param value - the source's `image` field.
 * @returns the image, undefined when the source has none, or null when it is malformed.
 */
function webSourceImage(value: unknown): WebSourceImage | undefined | null {
  if (value === undefined) return undefined
  if (!isRecord(value)) return null
  const { url, thumbnailUrl, originUrl, alt } = value
  if (typeof url !== 'string') return null
  if (!optionalString(thumbnailUrl) || !optionalString(originUrl) || !optionalString(alt)) return null
  return {
    url,
    ...thumbnailUrl === undefined ? {} : { thumbnailUrl },
    ...alt === undefined ? {} : { alt },
  }
}

function webSources(value: unknown): WebSource[] | null {
  if (!Array.isArray(value)) return null
  const sources: WebSource[] = []
  for (const source of value) {
    if (!isRecord(source)) return null
    const { url, title, snippet, publishedAt } = source
    if (typeof url !== 'string') return null
    if (!optionalString(title) || !optionalString(snippet) || !optionalString(publishedAt)) return null
    const image = webSourceImage(source.image)
    if (image === null) return null
    sources.push({
      url,
      ...title === undefined ? {} : { title },
      ...snippet === undefined ? {} : { snippet },
      ...publishedAt === undefined ? {} : { publishedAt },
      ...image === undefined ? {} : { image },
    })
  }
  return sources
}

/**
 * Derive a settled web-search or web-fetch card from persisted metadata, for a root call and for a call a
 * program made. A nested record without that metadata keeps the generic path, as a malformed one does.
 * @param block - running or settled Tool block.
 * @returns web-card props, or null for the generic path.
 */
export function webCardModel(block: ToolCallBlock): WebCardModelProps | null {
  if (!('kind' in block) || block.isError) return null
  const tool = validWebCall(block)
  if (tool === null || typeof block.meta !== 'object' || block.meta === null || Array.isArray(block.meta)) return null
  const meta = block.meta as Record<string, unknown>
  if (typeof meta.truncated !== 'boolean') return null
  if (tool === 'web_search') {
    const sources = webSources(meta.sources)
    if (sources === null || (meta.answer !== undefined && typeof meta.answer !== 'string')) return null
    return {
      kind: 'search',
      answer: meta.answer,
      sources,
      truncated: meta.truncated,
    }
  }
  if (typeof meta.url !== 'string') return null
  if (typeof meta.statusCode !== 'number' || !Number.isInteger(meta.statusCode)) return null
  return {
    kind: 'fetch',
    url: meta.url,
    statusCode: meta.statusCode,
    truncated: meta.truncated,
  }
}

/**
 * List the images of a search card as gallery entries, for the preview at the end of its collapsed row.
 * @param web - the row's web card, or null without one.
 * @returns the images the card's tiles load, in source order; empty for a fetch card or a search without images.
 */
export function webPreviewImages(web: WebCardModelProps | null): MessageImageSource[] {
  return web?.kind === 'search' ? webImagePreviews(web.sources).map(remote => ({ remote })) : []
}

/**
 * Tell whether a `web_search` call searches by an image of the conversation and carries no query text. Such a
 * call names its image by a content id or a read-only path, which says nothing to a reader, so its row words
 * the summary itself.
 * @param block - running or settled Tool block.
 * @returns true when the call's only search input is a conversation image.
 */
export function searchesByConversationImage(block: ToolCallBlock): boolean {
  const call = parsedToolCall(block)
  if (call?.name !== 'web_search') return false
  const { queries, image } = call.args
  if (Array.isArray(queries) && queries.some(nonBlank)) return false
  return isRecord(image) && nonBlank(image.source) && !/^https?:\/\//iu.test(image.source.trim())
}

/**
 * Read the openable URL of a web_fetch call from its arguments.
 * @param block - running or settled Tool block.
 * @returns the http(s) URL, or undefined for another tool, protocol, or unparsable argument.
 */
export function webFetchHref(block: ToolCallBlock): string | undefined {
  const call = parsedToolCall(block)
  if (call?.name !== 'web_fetch' || typeof call.args.url !== 'string') return undefined
  const { url } = call.args
  try {
    const { protocol } = new URL(url)
    return protocol === 'http:' || protocol === 'https:' ? url : undefined
  } catch {
    // An unparsable URL stays plain summary text.
    return undefined
  }
}
