/**
 * DeepSeek Search API provider: one direct request per search or image search,
 * without an auxiliary model request.
 * @module @deepseek-ai/dsh-web-deepseek-api/search
 */
import { WebError } from '@deepseek-ai/dsh-web'
import type {
  WebImageSearchRequest, WebImageSearchResult, WebSearchProvider, WebSearchQueryImage, WebSearchRequest, WebSearchResult,
  WebSearchSource, WebSearchSourceImage,
} from '@deepseek-ai/dsh-web'
import {
  dispatchDeepSeekWeb, hasDeepSeekWebCredential, invalidResponse, isRecord, searchAborted,
  type DeepSeekWebAuth, type DeepSeekWebGuidance,
} from './transport.ts'

/** Stable id the Search API provider registers under in the search registry. */
export const DEEPSEEK_SEARCH_API_PROVIDER_ID = 'deepseek-search-api'

/** Default Search and Fetch API base, including its `/v1/tools` prefix; `/search` and `/fetch` are appended. */
export const DEEPSEEK_WEB_API_BASE_URL = 'https://api.deepseek.com/v1/tools'

/** Default Search API result count, the service's own default. */
export const DEEPSEEK_DEFAULT_COUNT = 10

/** Default Search requests started per second, the service's account-wide 5 QPS limit. */
export const DEEPSEEK_SEARCH_REQUESTS_PER_SECOND = 5

/** Longest `ori_question` the Search API accepts, in characters. */
const ORIGINAL_QUESTION_MAX_CHARS = 128

/** Text of the Search API's HTTP 400 for a query image URL it could not download. */
const IMAGE_UNREACHABLE_PATTERN = /unable to fetch image/iu

/** Authentication, endpoint, and result settings snapshotted for one search. */
export interface DeepSeekSearchApiOptions {
  /** Ordered authentication sources of the search, each bound to the Search endpoint its credential is sent to. */
  auth: DeepSeekWebAuth
  /** Settings that endpoint failures of the search name. */
  guidance: DeepSeekWebGuidance
  /** Results requested per search, from 1 through 50; a smaller request bound wins. */
  count: number
  /** Most Search requests this provider starts in any one-second window. */
  requestsPerSecond: number
  /** Read the user question that triggered the search; undefined or blank sends none. */
  originalQuestion?: () => string | undefined
}

/**
 * Validate a Search API response and project its sources into the web service.
 * @param response - untrusted JSON from the Search endpoint.
 * @returns sources with provider order, the display `snippet`, the model-facing `summary`, and nullable
 *   publication dates preserved.
 * @throws {@link WebError} when the response does not contain valid search results.
 */
export function mapSearchResponse(response: unknown): WebSearchResult {
  if (!isRecord(response) || !Array.isArray(response.results)) throw invalidResponse()
  return { sources: response.results.map((item: unknown) => pageSource(resultRecord(item))), truncated: false }
}

/**
 * Validate an image Search API response and project its sources into the web service.
 * @param response - untrusted JSON from the Search endpoint for a `text_to_image` or `image_to_image` request.
 * @returns sources in provider order, each with its page fields as {@link mapSearchResponse} projects them and its
 *   matched image. A result that names no image address is dropped.
 * @throws {@link WebError} when the response does not contain valid image search results.
 */
export function mapImageSearchResponse(response: unknown): WebImageSearchResult {
  if (!isRecord(response) || !Array.isArray(response.results)) throw invalidResponse()
  const sources = response.results.flatMap((item: unknown) => {
    const result = resultRecord(item)
    const page = pageSource(result)
    const image = sourceImage(result.image)
    return image === undefined ? [] : [{ ...page, image }]
  })
  return { sources, truncated: false }
}

/** One Search API result as an object; any other JSON value is an invalid response. */
function resultRecord(item: unknown): Record<string, unknown> {
  if (!isRecord(item)) throw invalidResponse()
  return item
}

/** Validate the page fields of one Search API result, shared by text and image results. */
function pageSource(item: Record<string, unknown>): WebSearchSource {
  if (typeof item.url !== 'string' || item.url.length === 0
    || typeof item.title !== 'string' || typeof item.snippet !== 'string'
    || (item.summary !== undefined && typeof item.summary !== 'string')
    || (item.date !== null && typeof item.date !== 'string')) throw invalidResponse()
  return {
    url: item.url,
    ...item.title.length > 0 ? { title: item.title } : {},
    ...item.snippet.length > 0 ? { snippet: item.snippet } : {},
    ...typeof item.summary === 'string' && item.summary.length > 0 ? { summary: item.summary } : {},
    ...item.date !== null && item.date.length > 0 ? { publishedAt: item.date } : {},
  }
}

/**
 * Validate the `image` object of one image result. The hosted copy is the address the image loads from; the origin
 * address replaces it when the service returned no hosted copy.
 * @returns the image, or undefined when the result names neither address.
 */
function sourceImage(image: unknown): WebSearchSourceImage | undefined {
  if (!isRecord(image)) throw invalidResponse()
  const hosted = optionalText(image.url), origin = optionalText(image.originurl)
  const thumbnailUrl = optionalText(image.thumbnail_url), alt = optionalText(image.image_alt)
  const url = hosted ?? origin
  if (url === undefined) return undefined
  return {
    url,
    ...thumbnailUrl === undefined ? {} : { thumbnailUrl },
    ...origin === undefined || origin === url ? {} : { originUrl: origin },
    ...alt === undefined ? {} : { alt },
  }
}

/** A string field the Search API may omit, null, or leave empty; any other type is an invalid response. */
function optionalText(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') throw invalidResponse()
  return value
}

/** The request fields that select text-to-image or image-to-image search and carry its input. */
function imageSearchInput(request: WebImageSearchRequest): object {
  const query = request.query === undefined ? {} : { query: request.query }
  if (request.image === undefined) return { type: 'text_to_image', ...query }
  return { type: 'image_to_image', image: queryImage(request.image), ...query }
}

/** The Search API `image` object of one query image; bytes travel as standard Base64 without a `data:` prefix. */
function queryImage(image: WebSearchQueryImage): object {
  const { region } = image
  const source = image.kind === 'url'
    ? { url: image.url }
    : { base64: Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength).toString('base64') }
  if (region === undefined) return source
  return { ...source, region: { x_min: region.xMin, y_min: region.yMin, x_max: region.xMax, y_max: region.yMax } }
}

/**
 * Search through the DeepSeek Search API. HTTP redirects fail as `WEB_PROVIDER_ERROR`;
 * failures after dispatch name the endpoint and tell the model how the user can configure it.
 * Text and image searches share one request-rate window.
 */
export class DeepSeekSearchApiProvider implements WebSearchProvider {
  readonly id = DEEPSEEK_SEARCH_API_PROVIDER_ID
  /** Monotonic start times (ms) of requests inside the current window, oldest first. */
  private readonly starts: number[] = []
  /** Picker description: what this provider suits and what it costs or cannot do. */
  readonly description: NonNullable<WebSearchProvider['description']> = {
    en: 'Incurs charges, paid by the account or API key chosen under Billing.',
    zh: '会产生费用，由「计费方式」选定的账号或 API Key 支付。',
    ja: '料金が発生し、「課金方法」で選んだアカウントまたは API キーに請求されます。',
    es: 'Genera cargos, que paga la cuenta o la clave de API elegida en Facturación.',
    fr: 'Entraîne des frais, payés par le compte ou la clé API choisi dans Facturation.',
    de: 'Verursacht Kosten, die das unter Abrechnung gewählte Konto oder der API-Schlüssel trägt.',
    ru: 'Услуга платная: оплата идёт с аккаунта или ключа API, выбранного в разделе «Оплата».',
    pt: 'Gera cobranças, pagas pela conta ou chave de API escolhida em Cobrança.',
  }

  /**
   * @param resolveOptions - the options for the NEXT search, read once at each
   * search's entry so one search never mixes two settings sections.
   */
  constructor(private readonly resolveOptions: () => DeepSeekSearchApiOptions) {}

  available(): boolean {
    const options = this.resolveOptions()
    return hasDeepSeekWebCredential(options.auth)
      && isPositiveInteger(options.count) && isPositiveInteger(options.requestsPerSecond)
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const options = this.resolveOptions()
    const question = boundedQuestion(options.originalQuestion?.())
    return dispatchDeepSeekWeb(options.auth, {
      body: {
        query: request.query,
        count: Math.min(options.count, request.maxResults ?? options.count),
        need_content: false,
        ...question === undefined ? {} : { ori_question: question },
      },
      decode: mapSearchResponse,
      waitToSend: waitSignal => this.waitForRequestSlot(options.requestsPerSecond, waitSignal),
      guidance: options.guidance,
    }, signal)
  }

  /**
   * Search for images by text (`text_to_image`) or by a query image (`image_to_image`). A query image URL the
   * Search service cannot download fails as `WEB_SEARCH_IMAGE_UNREACHABLE`.
   */
  async searchImages(request: WebImageSearchRequest, signal?: AbortSignal): Promise<WebImageSearchResult> {
    const options = this.resolveOptions()
    const question = boundedQuestion(options.originalQuestion?.())
    try {
      return await dispatchDeepSeekWeb(options.auth, {
        body: {
          ...imageSearchInput(request),
          count: Math.min(options.count, request.maxResults ?? options.count),
          need_content: false,
          ...question === undefined ? {} : { ori_question: question },
        },
        decode: mapImageSearchResponse,
        waitToSend: waitSignal => this.waitForRequestSlot(options.requestsPerSecond, waitSignal),
        guidance: options.guidance,
      }, signal)
    } catch (error: unknown) {
      throw request.image?.kind === 'url' ? unreachableImage(error) : error
    }
  }

  /**
   * Wait until fewer than `limit` requests started within the last second,
   * inclusive of its first millisecond, then record this start.
   * @throws {@link WebError} `WEB_ABORTED` when `signal` aborts while waiting.
   */
  private async waitForRequestSlot(limit: number, signal?: AbortSignal): Promise<void> {
    for (;;) {
      if (signal?.aborted === true) throw searchAborted(signal)
      const now = performance.now()
      let oldest = this.starts[0]
      while (oldest !== undefined && oldest < now - 1000) {
        this.starts.shift()
        oldest = this.starts[0]
      }
      if (oldest === undefined || this.starts.length < limit) {
        this.starts.push(now)
        return
      }
      await abortableDelay(oldest + 1001 - now, signal)
    }
  }
}

/**
 * Reclassify the Search API's rejection of a query image URL it could not download. The endpoint answered, so the
 * endpoint guidance of the dispatch failure does not apply and only the service's own message is kept.
 * @param error - what the dispatch rejected with.
 * @returns the reclassified failure, or `error` itself for every other failure.
 */
function unreachableImage(error: unknown): unknown {
  if (!(error instanceof WebError) || error.code !== 'WEB_PROVIDER_ERROR' || !IMAGE_UNREACHABLE_PATTERN.test(error.message)) return error
  const [detail = error.message] = error.message.split('\n\n')
  return new WebError(
    `${detail}\n\nThe search service could not download the query image from its URL.`,
    'WEB_SEARCH_IMAGE_UNREACHABLE',
    { cause: error },
  )
}

/** Resolve after `ms`, or early when `signal` aborts; the caller rechecks the signal. */
function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Bound the triggering question to what `ori_question` accepts: whitespace
 * collapses to single spaces and the first 128 characters remain.
 * @param question - the user question, when one exists.
 * @returns the bounded question, or undefined when nothing remains.
 */
function boundedQuestion(question: string | undefined): string | undefined {
  const collapsed = question?.replace(/\s+/gu, ' ').trim() ?? ''
  if (collapsed.length === 0) return undefined
  return Array.from(collapsed).slice(0, ORIGINAL_QUESTION_MAX_CHARS).join('')
}

/** True for positive integral request limits. */
function isPositiveInteger(value: number): boolean {
  return Number.isInteger(value) && value > 0
}
