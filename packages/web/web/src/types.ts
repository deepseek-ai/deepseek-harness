/**
 * Vocabulary for the web capability seam (`ctx.web`). Search and fetch deliberately share one
 * seam so provider selection, cancellation, errors, and product configuration have one owner,
 * while retaining separate request and result types.
 * @module @deepseek-ai/dsh-web/types
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import type { LocalizedText } from '@deepseek-ai/dsh-package-manifest'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * The set of registered search or fetch providers changed: one provider
     * registered, or its registration was disposed. Payload-free; consumers
     * re-read `ctx.web.listProviders()` (Remote `web/listProviders`) for the
     * new list. Fires after each committed registry mutation. Observer failures
     * are contained and cannot veto the mutation.
     * @mode emit
     */
    'web/providers-changed'(): void
  }
}

/**
 * What one search-capable backend is asked to search. Each request carries one
 * query; a consumer may issue several requests. `maxResults` is a
 * `dsh-tool-web`-layer bound passed through unchanged and enforced on the way
 * back by the seam (see {@link WebSearchResult}).
 */
export interface WebSearchRequest {
  readonly query: string
  /**
   * Upper bound on returned sources; the seam truncates to it. Omitted = no
   * bound. `dsh-tool-web` always sets it. A provider whose API supports a
   * result-count control (the DeepSeek Search API's `count`) should apply it
   * at the request layer as a cost/latency optimization; the seam enforces the
   * bound regardless.
   */
  readonly maxResults?: number
}

/**
 * Normalized search outcome. `content` is optional provider-generated answer
 * text or summary (DeepSeek returns none; a provider whose API generates an
 * answer returns it here).
 * `sources[]` is the portable citation shape. `truncated` is set by the seam
 * when it cut `sources[]` down to `maxResults`.
 */
export interface WebSearchResult {
  /** Optional provider-generated answer text, search context, or summary. */
  readonly content?: string
  /** Citeable sources, already truncated to the request's `maxResults`. */
  readonly sources: readonly WebSearchSource[]
  /** True when the seam dropped sources to honor `maxResults`. */
  readonly truncated: boolean
}

/**
 * One citeable source. A source always has a URL; `title`, `snippet`, `summary`,
 * and `publishedAt` are optional because not every provider returns them — forcing
 * adapters to invent them would make the seam lie (some providers return
 * URL-only citations). `dsh-tool-web` renders `title ?? hostname(url)` for display.
 */
export interface WebSearchSource {
  readonly url: string
  readonly title?: string
  /** Short excerpt suited to display. */
  readonly snippet?: string
  /** Longer excerpt suited to model reading; consumers bound its length. */
  readonly summary?: string
  /** Publication/crawl timestamp as a provider-supplied ISO-8601 string. */
  readonly publishedAt?: string
  /** The matched image on the page at `url`; present on every source of an image search. */
  readonly image?: WebSearchSourceImage
}

/** The image one image-search source matched. */
export interface WebSearchSourceImage {
  /**
   * Address the image loads from: a provider-hosted copy when the provider has
   * one, which can expire, otherwise the address on the origin site.
   */
  readonly url: string
  /** Provider-hosted reduced copy; can expire. */
  readonly thumbnailUrl?: string
  /** Address on the origin site when it differs from `url`; it can be unreachable. */
  readonly originUrl?: string
  /** Alternative text of the image on its page. */
  readonly alt?: string
}

/**
 * Part of a query image as fractions of its width and height, from 0 at the
 * left and top edges to 1 at the right and bottom edges. `xMin < xMax` and
 * `yMin < yMax`.
 */
export interface WebSearchImageRegion {
  readonly xMin: number
  readonly yMin: number
  readonly xMax: number
  readonly yMax: number
}

/**
 * The image an image search matches against: an address the provider downloads,
 * or the bytes of a PNG, JPEG, GIF, or WebP image. `region` restricts the match
 * to that part of the image; omitted = the whole image.
 */
export type WebSearchQueryImage = (
  | { readonly kind: 'url'; readonly url: string }
  | { readonly kind: 'bytes'; readonly data: Uint8Array }
) & { readonly region?: WebSearchImageRegion }

/**
 * What one image-search-capable backend is asked to find: images matching
 * `query`, images matching `image`, or images matching `image` narrowed by
 * `query`. At least one of the two is present. `maxResults` bounds the sources
 * as in {@link WebSearchRequest}.
 */
export type WebImageSearchRequest = { readonly maxResults?: number } & (
  | { readonly query: string; readonly image?: WebSearchQueryImage }
  | { readonly query?: string; readonly image: WebSearchQueryImage }
)

/** Normalized image-search outcome: every source carries the image it matched. */
export interface WebImageSearchResult {
  /** Matched images with their source pages, already truncated to the request's `maxResults`. */
  readonly sources: readonly (WebSearchSource & { readonly image: WebSearchSourceImage })[]
  /** True when the seam dropped sources to honor `maxResults`. */
  readonly truncated: boolean
}

/**
 * What one fetch-capable backend is asked to retrieve. The request deliberately
 * omits timeout, format, prompt, and extraction controls: cancellation is a
 * direct execution argument, while presentation and higher-level LLM concerns
 * belong outside safe retrieval.
 */
export interface WebFetchRequest {
  readonly url: string
}

/**
 * Normalized fetch outcome. A successful network fetch of a non-2xx response is
 * a result, not an error: the status code is part of the fetched resource
 * state. {@link WebError} is reserved for failures to safely retrieve or
 * represent the resource.
 */
export interface WebFetchResult {
  /** The final URL after allowed redirects (the request URL is in the request). */
  readonly url: string
  /** HTTP status code of the fetched response. */
  readonly statusCode: number
  /** Decoded body, classified by content kind. */
  readonly body: WebFetchBody
  /** True when the provider capped the decoded body. */
  readonly truncated: boolean
}

/**
 * The decoded body of a fetched resource. A CLOSED discriminated union owned by
 * `dsh-web`: the provider decodes the kind and `dsh-tool-web` renders it, so a
 * new kind is a coordinated change across known packages, not a plugin
 * extension. Consumers `switch` on `kind` ending in `default: assertNever(...)`
 * so adding a kind breaks compilation at every consumer until handled. Each arm
 * stays its own object literal even where fields coincide, so an arm can gain
 * fields the others lack.
 */
export type WebFetchBody =
  | { readonly kind: 'html'; readonly content: string }
  | { readonly kind: 'text'; readonly content: string }

/**
 * A search-capable backend. Registered with `ctx.web.registerSearchProvider`.
 * `id` is a stable string, unique within the search capability kind.
 */
export interface WebSearchProvider {
  readonly id: string
  /** Display name of this provider; consumers display `id` when it is omitted. */
  readonly title?: string
  /**
   * What a provider picker shows under this provider when it is selected: what the provider
   * is suited for and what it costs or cannot do. Translations are keyed by lowercase language
   * id with a required English entry; consumers show nothing when it is omitted.
   */
  readonly description?: LocalizedText
  /** Cheap local usability check; must not make network calls. */
  available(): boolean
  /**
   * Whether a search made for a model request on the `llmProvider` chat route has a
   * credential to send. Checks configuration only and must not make network calls.
   * Omitted = ready.
   * @param llmProvider - the provider route id of the model request, when known.
   * @returns false when that request's searches could not authenticate.
   */
  ready?(llmProvider: string | undefined): Promise<boolean>
  /** Run one search; honor `signal` for cancellation. */
  search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult>
  /**
   * Run one image search; honor `signal` for cancellation. Omitted = the
   * provider has no image search, and the seam fails an image search that
   * selects it with `WEB_IMAGE_SEARCH_UNSUPPORTED`.
   */
  searchImages?(request: WebImageSearchRequest, signal?: AbortSignal): Promise<WebImageSearchResult>
}

/**
 * A fetch-capable backend. Registered with `ctx.web.registerFetchProvider`.
 * `id` is a stable string, unique within the fetch capability kind.
 */
export interface WebFetchProvider {
  readonly id: string
  /** Display name of this provider; consumers display `id` when it is omitted. */
  readonly title?: string
  /**
   * What a provider picker shows under this provider when it is selected: what the provider
   * is suited for and what it costs or cannot do. Translations are keyed by lowercase language
   * id with a required English entry; consumers show nothing when it is omitted.
   */
  readonly description?: LocalizedText
  /** Cheap local usability check; must not make network calls. */
  available(): boolean
  /**
   * Whether a fetch made for a model request on the `llmProvider` chat route has a
   * credential to send. Checks configuration only and must not make network calls.
   * Omitted = ready.
   * @param llmProvider - the provider route id of the model request, when known.
   * @returns false when that request's fetches could not authenticate.
   */
  ready?(llmProvider: string | undefined): Promise<boolean>
  /** Retrieve one URL; honor `signal` for cancellation. */
  fetch(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult>
}

/** One registered provider as listed by {@link WebProviderList}. */
export interface WebProviderInfo {
  /** The provider's registry id, the value `searchProvider` / `fetchProvider` select. */
  readonly id: string
  /** The provider's display name; absent when the provider declares none. */
  readonly title?: string
  /** The provider's picker description; absent when the provider declares none. */
  readonly description?: LocalizedText
}

/**
 * Every currently registered search and fetch provider, each list in
 * registration order. Availability does not filter the lists: a registered
 * provider whose `available()` answers false is still listed.
 */
export interface WebProviderList {
  /** Registered search providers. */
  readonly search: readonly WebProviderInfo[]
  /** Registered fetch providers. */
  readonly fetch: readonly WebProviderInfo[]
}

/**
 * Typed web error with a machine-routable, open-string `code` and chained `cause`.
 * Consumers must tolerate provider-specific codes. Shared codes cover unavailable,
 * missing, unusable, ambiguous, or duplicate providers, a selected provider without image
 * search (`WEB_IMAGE_SEARCH_UNSUPPORTED`), a query image URL the provider could not download
 * (`WEB_SEARCH_IMAGE_UNREACHABLE`), cancellation, and provider failure;
 * the local fetch provider additionally distinguishes invalid or blocked URLs, redirects,
 * size and timeout limits, and unsupported content types. Tool execution exposes the code in
 * structured error metadata.
 */
export class WebError extends HarnessError {}
