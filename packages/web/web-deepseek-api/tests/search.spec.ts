import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import DeepSeekAuth from '@deepseek-ai/dsh-deepseek-auth'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import WebRuntime from '@deepseek-ai/dsh-web'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import {
  DeepSeekSearchApiProvider,
  DEEPSEEK_WEB_API_BASE_URL,
  mapSearchResponse,
  type DeepSeekSearchApiOptions,
} from '@deepseek-ai/dsh-web-deepseek-api'
import * as webApiPlugin from '@deepseek-ai/dsh-web-deepseek-api'
import { mapImageSearchResponse } from '../src/search.ts'
import { DSH_LAUNCH_ENVIRONMENT_KEY, createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { customGuidance } from './guidance.ts'
import { keyCandidate } from './sources.ts'

/** Construct the provider over a fixed options value; production passes a live thunk. */
const searchProvider = (options: DeepSeekSearchApiOptions): DeepSeekSearchApiProvider =>
  new DeepSeekSearchApiProvider(() => options)

const BASE = 'https://api.deepseek.test/api/v1/tools'
const auth = (key: string): DeepSeekSearchApiOptions['auth'] => ({ sources: [keyCandidate(`${BASE}/search`, key)] })

const options = {
  auth: auth('ds-key'),
  count: 10,
  requestsPerSecond: 5,
  guidance: customGuidance('search'),
}

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' }, ...init })
}

/** Search API response with present and absent source metadata. */
function searchResponse() {
  return { results: [
    {
      rerank_score: 2.5, title: 'A', url: 'https://a.test', snippet: 'excerpt for A', summary: 'longer summary for A',
      content: '', site_name: 'A News', site_icon: 'https://a.test/favicon.ico', date: '2026-02-02T16:00:00+00:00', authority: 4,
    },
    {
      rerank_score: 1.2, title: 'B', url: 'https://b.test', snippet: '', summary: '',
      content: '', site_name: null, site_icon: null, date: null, authority: -1,
    },
  ] }
}

/** One image Search API result with every `image` field the service documents. */
function imageResult(image: Record<string, unknown>, page: Record<string, unknown> = {}) {
  return {
    rerank_score: 3, title: 'Poster', url: 'https://page.test/poster', snippet: 'short', summary: 'long',
    content: [], site_name: 'Page', site_icon: null, date: '2026-06-01T08:00:00+08:00', authority: 2, image, ...page,
  }
}

const HOSTED = 'https://search-image.test/image/k1.full'
const THUMBNAIL = 'https://search-image.test/image/k1.thumb'
const ORIGIN = 'https://img.page.test/poster.png'

afterEach(() => { vi.unstubAllGlobals() })

describe('mapSearchResponse', () => {
  it('maps source titles, snippets, summaries and nullable dates in provider order', () => {
    expect(mapSearchResponse(searchResponse())).toEqual({ sources: [
      { url: 'https://a.test', title: 'A', snippet: 'excerpt for A', summary: 'longer summary for A', publishedAt: '2026-02-02T16:00:00+00:00' },
      { url: 'https://b.test', title: 'B' },
    ], truncated: false })
  })
  it('accepts an empty search', () => {
    expect(mapSearchResponse({ results: [] })).toEqual({ sources: [], truncated: false })
  })
  it('omits empty optional source text', () => {
    expect(mapSearchResponse({ results: [{ url: 'https://a.test', title: '', snippet: '', date: '' }] }).sources)
      .toEqual([{ url: 'https://a.test' }])
  })
  it.each([null, {}, { results: {} }, { results: [null] }, { results: [{ url: '' }] },
    { results: [{ url: 'https://a.test', title: 1, snippet: '', date: null }] },
    { results: [{ url: 'https://a.test', title: '', snippet: 1, date: null }] },
    { results: [{ url: 'https://a.test', title: '', snippet: '', date: 1 }] },
    { results: [{ url: 'https://a.test', title: '', snippet: '', summary: 1, date: null }] },
  ])('rejects malformed remote JSON %j', (body) => {
    expect(() => mapSearchResponse(body)).toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_ERROR' }))
  })
})

describe('mapImageSearchResponse', () => {
  it('maps the page fields and the hosted, thumbnail and origin image addresses in provider order', () => {
    const response = { type: 'text_to_image', results: [
      imageResult({ originurl: ORIGIN, image_alt: 'Launch poster', url: HOSTED, thumbnail_url: THUMBNAIL }),
      imageResult({ originurl: ORIGIN, image_alt: '', url: null, thumbnail_url: null }, { url: 'https://page.test/b', title: '', snippet: '', summary: '', date: null }),
    ] }
    expect(mapImageSearchResponse(response)).toEqual({ sources: [
      {
        url: 'https://page.test/poster', title: 'Poster', snippet: 'short', summary: 'long', publishedAt: '2026-06-01T08:00:00+08:00',
        image: { url: HOSTED, thumbnailUrl: THUMBNAIL, originUrl: ORIGIN, alt: 'Launch poster' },
      },
      { url: 'https://page.test/b', image: { url: ORIGIN } },
    ], truncated: false })
  })
  it('omits the origin address that equals the address the image loads from', () => {
    const response = { results: [imageResult({ originurl: HOSTED, url: HOSTED })] }
    expect(mapImageSearchResponse(response).sources[0]?.image).toEqual({ url: HOSTED })
  })
  it('drops a result that names no image address and keeps the others', () => {
    const response = { results: [imageResult({ image_alt: 'no address', url: null }), imageResult({ url: HOSTED })] }
    expect(mapImageSearchResponse(response).sources.map(source => source.image)).toEqual([{ url: HOSTED }])
  })
  it('accepts an empty search', () => {
    expect(mapImageSearchResponse({ type: 'image_to_image', results: [] })).toEqual({ sources: [], truncated: false })
  })
  it.each([null, { results: {} }, { results: [null] },
    { results: [{ url: 'https://page.test', title: '', snippet: '', date: null }] },
    { results: [imageResult({ url: HOSTED }, { title: 1 })] },
    { results: [imageResult({ url: 1 })] },
    { results: [imageResult({ url: HOSTED, thumbnail_url: 1 })] },
    { results: [imageResult({ url: HOSTED, originurl: {} })] },
    { results: [imageResult({ url: HOSTED, image_alt: 1 })] },
  ])('rejects malformed remote JSON %j', (body) => {
    expect(() => mapImageSearchResponse(body)).toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_ERROR' }))
  })
})

describe('DeepSeekSearchApiProvider image search', () => {
  const imageResponse = () => ({ type: 'text_to_image', results: [imageResult({ url: HOSTED })] })

  /** Stub `fetch` and return the parsed JSON body of the first request. */
  async function sentBody(
    run: (provider: DeepSeekSearchApiProvider) => Promise<unknown>, providerOptions: DeepSeekSearchApiOptions = options,
  ): Promise<unknown> {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(imageResponse()))
    vi.stubGlobal('fetch', fetchMock)
    await run(searchProvider(providerOptions))
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://api.deepseek.test/api/v1/tools/search')
    if (typeof init?.body !== 'string') throw new Error('expected JSON request body')
    const body: unknown = JSON.parse(init.body)
    return body
  }

  it('posts a text-to-image search with the smaller of count and maxResults', async () => {
    await expect(sentBody(provider => provider.searchImages({ query: 'poster', maxResults: 4 })))
      .resolves.toEqual({ type: 'text_to_image', query: 'poster', count: 4, need_content: false })
  })

  it('posts an image-to-image search by URL, without a query when none is given', async () => {
    await expect(sentBody(provider => provider.searchImages({ image: { kind: 'url', url: 'https://query.test/q.png' } })))
      .resolves.toEqual({ type: 'image_to_image', image: { url: 'https://query.test/q.png' }, count: 10, need_content: false })
  })

  it('posts image bytes as standard Base64 with the region and the narrowing query', async () => {
    // A view into a larger buffer: only the viewed bytes are encoded.
    const data = new Uint8Array(new Uint8Array([0, 0xfb, 0xff, 0xfe, 0]).buffer, 1, 3)
    const region = { xMin: 0.2, yMin: 0.1, xMax: 0.8, yMax: 0.9 }
    await expect(sentBody(provider => provider.searchImages({ query: 'night', image: { kind: 'bytes', data, region } })))
      .resolves.toEqual({
        type: 'image_to_image', image: { base64: '+//+', region: { x_min: 0.2, y_min: 0.1, x_max: 0.8, y_max: 0.9 } },
        query: 'night', count: 10, need_content: false,
      })
  })

  it('sends the triggering question and returns the mapped images', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(imageResponse()))
    vi.stubGlobal('fetch', fetchMock)
    const result = await searchProvider({ ...options, originalQuestion: () => 'find a poster' }).searchImages({ query: 'poster' })
    expect(result.sources).toEqual([expect.objectContaining({ url: 'https://page.test/poster', image: { url: HOSTED } })])
    const body = fetchMock.mock.calls[0]?.[1]?.body
    if (typeof body !== 'string') throw new Error('expected JSON request body')
    expect(JSON.parse(body)).toMatchObject({ ori_question: 'find a poster' })
  })

  it('shares the request-rate window with text search', async () => {
    vi.useFakeTimers({ now: 0 })
    try {
      const startedAt: number[] = []
      vi.stubGlobal('fetch', vi.fn(async () => {
        startedAt.push(performance.now())
        return jsonResponse(imageResponse())
      }))
      const provider = searchProvider({ ...options, requestsPerSecond: 1 })
      const text = provider.search({ query: 'a' }).catch(() => undefined)
      const images = provider.searchImages({ query: 'b' })
      await vi.advanceTimersByTimeAsync(0)
      expect(startedAt).toEqual([0])
      await vi.advanceTimersByTimeAsync(1001)
      expect(startedAt).toEqual([0, 1001])
      await Promise.all([text, images])
    } finally { vi.useRealTimers() }
  })

  it('reports a query image URL the service could not download as WEB_SEARCH_IMAGE_UNREACHABLE, without endpoint guidance', async () => {
    const detail = "unable to fetch image from 'image.url' (request_id: 8843b53a)"
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: { message: detail, type: 'invalid_request_error' } }, { status: 400 })))
    await expect(searchProvider(options).searchImages({ image: { kind: 'url', url: 'https://query.test/q.png' } })).rejects.toMatchObject({
      code: 'WEB_SEARCH_IMAGE_UNREACHABLE',
      message: `DeepSeek API error (HTTP 400): ${detail}\n\nThe search service could not download the query image from its URL.`,
    })
  })

  it.each([
    ['another HTTP 400 of a URL search', 400, { error: { message: 'Content Exists Risk' } }, 'url'],
    ['HTTP 429 with the same error text', 429, { error: { message: "unable to fetch image from 'image.url'" } }, 'url'],
    ['HTTP 503 with the same error text', 503, { error: { message: "unable to fetch image from 'image.url'" } }, 'url'],
    ['HTTP 400 whose body is not JSON', 400, 'unable to fetch image', 'url'],
    ['HTTP 400 with the same text for a search by bytes', 400, { error: { message: 'unable to fetch image' } }, 'bytes'],
  ] as const)('keeps %s a WEB_PROVIDER_ERROR', async (_case, status, body, kind) => {
    vi.stubGlobal('fetch', vi.fn(async () => typeof body === 'string'
      ? new Response(body, { status })
      : jsonResponse(body, { status })))
    const image = kind === 'url' ? { kind, url: 'https://query.test/q.png' } : { kind, data: new Uint8Array([1]) }
    await expect(searchProvider(options).searchImages({ image })).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
  })

  it('forwards the abort signal', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(imageResponse()))
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    await searchProvider(options).searchImages({ query: 'q' }, controller.signal)
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(controller.signal)
  })
})

describe('DeepSeekSearchApiProvider availability', () => {
  it('is unavailable without a source, and available with a key whose presence only ready() reads', () => {
    expect(searchProvider({ ...options, auth: { sources: [] } }).available()).toBe(false)
    expect(searchProvider({ ...options, auth: auth('') }).available()).toBe(true)
  })

  it('is available with a key', () => {
    expect(searchProvider(options).available()).toBe(true)
  })

  it('is available with only an account credential', () => {
    const account = { kind: 'account', endpoint: `${BASE}/search`, configured: async () => true, resolve: async () => undefined } as const
    expect(searchProvider({ ...options, auth: { sources: [account] } }).available()).toBe(true)
  })

  it('is available with only a misconfigured source, which the search reports', () => {
    expect(searchProvider({ ...options, auth: { sources: [{ kind: 'misconfigured', message: 'route settings do not resolve' }] } }).available()).toBe(true)
  })

  it.each([0, 1.5])('is unavailable with invalid count %j', (count) => {
    expect(searchProvider({ ...options, count }).available()).toBe(false)
  })

  it.each([0, 1.5])('is unavailable with invalid requestsPerSecond %j', (requestsPerSecond) => {
    expect(searchProvider({ ...options, requestsPerSecond }).available()).toBe(false)
  })
})

describe('DeepSeekSearchApiProvider request mapping', () => {
  it.each([
    [undefined, { query: 'hello', count: 10, need_content: false }],
    [5, { query: 'hello', count: 5, need_content: false }],
    [80, { query: 'hello', count: 10, need_content: false }],
  ])('posts a direct search with result bound %j', async (maxResults, expected) => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(searchResponse()))
    vi.stubGlobal('fetch', fetchMock)
    await searchProvider(options).search({ query: 'hello', ...maxResults === undefined ? {} : { maxResults } })
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://api.deepseek.test/api/v1/tools/search')
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
    expect(init?.headers).toMatchObject({ authorization: 'Bearer ds-key', 'content-type': 'application/json' })
    expect(Object.keys(init?.headers ?? {}).sort()).toEqual(['accept', 'authorization', 'content-type', 'user-agent'])
    if (typeof init?.body !== 'string') throw new Error('expected JSON request body')
    expect(JSON.parse(init.body)).toEqual(expected)
  })

  it.each([
    ['the collapsed question', '  How do\n\tI  install it?  ', 'How do I install it?'],
    ['the first 128 characters', `${'问'.repeat(127)}题题`, `${'问'.repeat(127)}题`],
    ['whole surrogate pairs', `${'a'.repeat(127)}😀😀`, `${'a'.repeat(127)}😀`],
  ])('sends %s as ori_question', async (_case, question, expected) => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(searchResponse()))
    vi.stubGlobal('fetch', fetchMock)
    await searchProvider({ ...options, originalQuestion: () => question }).search({ query: 'q', maxResults: 8 })
    const body = fetchMock.mock.calls[0]?.[1]?.body
    if (typeof body !== 'string') throw new Error('expected JSON request body')
    expect(JSON.parse(body)).toEqual({ query: 'q', count: 8, need_content: false, ori_question: expected })
  })

  it.each([undefined, '', ' \n '])('omits ori_question for question %j', async (question) => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(searchResponse()))
    vi.stubGlobal('fetch', fetchMock)
    await searchProvider({ ...options, originalQuestion: () => question }).search({ query: 'q' })
    const body = fetchMock.mock.calls[0]?.[1]?.body
    if (typeof body !== 'string') throw new Error('expected JSON request body')
    expect(JSON.parse(body)).not.toHaveProperty('ori_question')
  })

  it('forwards the abort signal', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(searchResponse()))
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    await searchProvider(options).search({ query: 'q' }, controller.signal)
    const [, init] = fetchMock.mock.calls[0]!
    expect(init?.signal).toBe(controller.signal)
  })
})

describe('Search API request pacing', () => {
  afterEach(() => { vi.useRealTimers() })

  it('starts at most requestsPerSecond searches in any one-second window', async () => {
    vi.useFakeTimers({ now: 0 })
    const startedAt: number[] = []
    vi.stubGlobal('fetch', vi.fn(async () => {
      startedAt.push(performance.now())
      return jsonResponse(searchResponse())
    }))
    const provider = searchProvider({ ...options, requestsPerSecond: 2 })
    const { signal } = new AbortController()
    const searches = Promise.all(['a', 'b', 'c', 'd', 'e'].map(query => provider.search({ query }, signal)))
    await vi.advanceTimersByTimeAsync(0)
    expect(startedAt).toEqual([0, 0])
    await vi.advanceTimersByTimeAsync(1000)
    expect(startedAt).toEqual([0, 0])
    await vi.advanceTimersByTimeAsync(1)
    expect(startedAt).toEqual([0, 0, 1001, 1001])
    await vi.advanceTimersByTimeAsync(1001)
    expect(startedAt).toEqual([0, 0, 1001, 1001, 2002])
    await expect(searches).resolves.toHaveLength(5)
  })

  it('fails a waiting search with WEB_ABORTED when its signal aborts', async () => {
    vi.useFakeTimers({ now: 0 })
    const fetchMock = vi.fn(async () => jsonResponse(searchResponse()))
    vi.stubGlobal('fetch', fetchMock)
    const provider = searchProvider({ ...options, requestsPerSecond: 1 })
    await provider.search({ query: 'first' })
    const controller = new AbortController()
    const waiting = provider.search({ query: 'second' }, controller.signal)
    const outcome = expect(waiting).rejects.toMatchObject({ code: 'WEB_ABORTED' })
    await vi.advanceTimersByTimeAsync(10)
    expect(vi.getTimerCount()).toBe(1)
    controller.abort(new Error('stop'))
    await outcome
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('Search API triggering question', () => {
  type DerivedMessage = ReturnType<Session['deriveMessages']>[number]

  /** One derived user-role message with the given source and blocks. */
  function userMessage(id: string, source: DerivedMessage['source'], content: DerivedMessage['content']): DerivedMessage {
    return { id: id as DerivedMessage['id'], role: 'user', source, content }
  }

  /**
   * Run one search inside an initiator whose derived history holds a human
   * prompt followed by injected user-role context.
   * @param config - extra plugin configuration.
   * @returns the parsed Search API request body.
   */
  async function searchFromPrompt(config: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(searchResponse()))
    vi.stubGlobal('fetch', fetchMock)
    const ctx = new Context()
    try {
      await ctx.plugin(PersistedSessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(WebRuntime, { searchProvider: 'deepseek-search-api' })
      ctx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, createLaunchEnvironmentSnapshot([{ source: 'process', values: { DEEPSEEK_API_KEY: 'ds-key' } }]))
      await ctx.plugin(DeepSeekAuth)
      await ctx.plugin(webApiPlugin, config)
      const messages = [
        userMessage('m1', { kind: 'user' }, [{ type: 'text', text: 'Earlier question' }]),
        userMessage('m2', { kind: 'user' }, [
          { type: 'text', text: 'What changed' }, { type: 'reasoning', text: 'not prompt text' }, { type: 'text', text: 'in DeepSeek V4?' },
        ]),
        userMessage('m3', { kind: 'system-prompt' }, [{ type: 'text', text: 'Injected instructions' }]),
      ]
      const session: Pick<Session, 'deriveMessages' | 'requestContext'> = { deriveMessages: () => messages, requestContext: () => undefined }
      const agent = { session } as Agent
      await ctx.agents.withInitiator(agent, () => ctx.web.search({ query: 'DeepSeek V4' }))
      const body = fetchMock.mock.calls[0]?.[1]?.body
      if (typeof body !== 'string') throw new Error('expected JSON request body')
      return JSON.parse(body) as Record<string, unknown>
    } finally { await ctx.fiber.dispose() }
  }

  it('sends the latest human prompt as ori_question', async () => {
    expect(await searchFromPrompt()).toMatchObject({ ori_question: 'What changed in DeepSeek V4?' })
  })

  it('omits ori_question when sending it is disabled', async () => {
    expect(await searchFromPrompt({ sendOriginalQuestion: false })).not.toHaveProperty('ori_question')
  })
})

describe('Search API configuration and failures', () => {
  it('uses the official Search API base by default', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(searchResponse()))
    vi.stubGlobal('fetch', fetchMock)
    const ctx = new Context()
    try {
      await ctx.plugin(WebRuntime, { searchProvider: 'deepseek-search-api' })
      ctx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, createLaunchEnvironmentSnapshot([{ source: 'process', values: { DEEPSEEK_API_KEY: 'ds-key' } }]))
      await ctx.plugin(DeepSeekAuth)
      await ctx.plugin(webApiPlugin, {})
      await ctx.web.search({ query: 'q' })
      expect(fetchMock.mock.calls[0]?.[0]).toBe(`${DEEPSEEK_WEB_API_BASE_URL}/search`)
      expect(DEEPSEEK_WEB_API_BASE_URL).toBe('https://api.deepseek.com/v1/tools')
    } finally { await ctx.fiber.dispose() }
  })

  it('reports an unparseable API base as an unavailable provider', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const ctx = new Context()
    try {
      await ctx.plugin(WebRuntime, { searchProvider: 'deepseek-search-api' })
      ctx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, createLaunchEnvironmentSnapshot([{ source: 'process', values: { DEEPSEEK_API_KEY: 'ds-key' } }]))
      await ctx.plugin(DeepSeekAuth)
      await ctx.plugin(webApiPlugin, { searchBaseURL: 'not a url' })
      await expect(ctx.web.search({ query: 'q' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_CONFIGURED_UNAVAILABLE' })
      expect(fetchMock).not.toHaveBeenCalled()
    } finally { await ctx.fiber.dispose() }
  })

  it('retains the HTTP status when the error body is not an object', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(null, { status: 502 })))
    await expect(searchProvider(options).search({ query: 'DeepSeek' })).rejects.toThrow('HTTP 502')
  })

  it('names the Search settings in endpoint guidance', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: { message: 'not found' } }, { status: 404 })))
    await expect(searchProvider(options).search({ query: 'DeepSeek' })).rejects.toMatchObject({
      code: 'WEB_PROVIDER_ERROR',
      message: 'DeepSeek API error (HTTP 404): not found\n\n'
        + 'The web request used endpoint "https://api.deepseek.test/api/v1/tools/search". '
        + 'Search sends the API key under web-deepseek-api.searchApiKeyEnv to web-deepseek-api.searchBaseURL. If that '
        + 'endpoint is not intended, guide the user to correct web-deepseek-api.searchBaseURL and '
        + 'web-deepseek-api.searchApiKeyEnv, or to remove both so Search uses the DeepSeek credential of the conversation. '
        + 'Only the user should choose or change the endpoint.',
    })
  })
})
