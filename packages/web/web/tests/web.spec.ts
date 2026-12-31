import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import WebRuntime, {
  WebError,
  type WebFetchProvider,
  type WebFetchResult,
  type WebImageSearchRequest,
  type WebImageSearchResult,
  type WebSearchProvider,
  type WebSearchRequest,
  type WebSearchResult,
} from '@deepseek-ai/dsh-web'

/** A scripted search provider for contract tests. */
function makeSearchProvider(
  id: string,
  available: boolean,
  search: (request: WebSearchRequest) => Promise<WebSearchResult>,
): WebSearchProvider {
  return { id, available: () => available, search: request => search(request) }
}

function makeFetchProvider(id: string, available: boolean, result: WebFetchResult): WebFetchProvider {
  return { id, available: () => available, fetch: () => Promise.resolve(result) }
}

const available = true
const unavailable = false

function searchResult(marker: string, overrides: Partial<WebSearchResult> = {}): WebSearchResult {
  return { content: marker, sources: [], truncated: false, ...overrides }
}

function fetchResult(marker: string): WebFetchResult {
  return { url: 'https://example.com', statusCode: 200, body: { kind: 'text', content: marker }, truncated: false }
}

/** Mount a WebRuntime on a fresh root context with the given config. */
async function mountWeb(config: { searchProvider?: string; fetchProvider?: string } = {}): Promise<{ ctx: Context; web: WebRuntime }> {
  const ctx = new Context()
  await ctx.use(WebRuntime, config)
  return { ctx, web: ctx.web }
}

describe('WebRuntime registration', () => {
  it('registers a search provider and unregisters it via the returned disposer', async () => {
    const { web } = await mountWeb()

    const dispose = web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa'))))
    await expect(web.search({ query: 'q' })).resolves.toMatchObject({ content: 'exa' })

    dispose()
    await expect(web.search({ query: 'q' })).rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_UNAVAILABLE' }))
  })

  it('throws WEB_DUPLICATE_PROVIDER on a duplicate search id', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa'))))
    expect(() => web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa')))))
      .toThrow(expect.objectContaining({ code: 'WEB_DUPLICATE_PROVIDER' }))
  })

  it('keeps search and fetch id namespaces independent', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(makeSearchProvider('shared', available, () => Promise.resolve(searchResult('shared'))))
    expect(() => web.registerFetchProvider(makeFetchProvider('shared', available, fetchResult('shared')))).not.toThrow()
  })

  it('disposes provider registrations when the contributing fiber is disposed (HMR safety)', async () => {
    const { ctx, web } = await mountWeb()
    const fiber = ctx.use(Object.assign((inner: Context) => {
      inner.web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa'))))
    }, { inject: ['web'] }))
    await fiber
    await expect(web.search({ query: 'q' })).resolves.toMatchObject({ content: 'exa' })
    await fiber.dispose()
    await expect(web.search({ query: 'q' })).rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_UNAVAILABLE' }))
  })
})

describe('WebRuntime provider listing', () => {
  it('lists registered providers per capability in registration order, including unavailable ones', async () => {
    const { web } = await mountWeb()
    expect(web.listProviders()).toEqual({ search: [], fetch: [] })
    web.registerSearchProvider({ ...makeSearchProvider('b', available, () => Promise.resolve(searchResult('b'))), title: 'B search' })
    const disposeA = web.registerSearchProvider(makeSearchProvider('a', unavailable, () => Promise.resolve(searchResult('a'))))
    const description = { en: 'Fetches from this machine.', zh: '本机获取' }
    web.registerFetchProvider({ ...makeFetchProvider('http', available, fetchResult('http')), title: 'Direct fetch', description })
    expect(web.listProviders()).toEqual({
      search: [{ id: 'b', title: 'B search' }, { id: 'a' }],
      fetch: [{ id: 'http', title: 'Direct fetch', description }],
    })

    disposeA()
    expect(web.listProviders().search).toEqual([{ id: 'b', title: 'B search' }])
  })

  it('emits web/providers-changed once after each registration and each disposal', async () => {
    const { ctx, web } = await mountWeb()
    const observed: Array<readonly string[]> = []
    ctx.on('web/providers-changed', () => {
      observed.push(web.listProviders().fetch.map(provider => provider.id))
    })
    const dispose = web.registerFetchProvider(makeFetchProvider('http', available, fetchResult('http')))
    expect(observed).toEqual([['http']])
    dispose()
    expect(observed).toEqual([['http'], []])
  })

  it('does not emit web/providers-changed for a rejected duplicate registration', async () => {
    const { ctx, web } = await mountWeb()
    web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa'))))
    let changes = 0
    ctx.on('web/providers-changed', () => { changes += 1 })
    expect(() => web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa'))))).toThrow()
    expect(changes).toBe(0)
  })

  it('contains a throwing or rejecting listener so later listeners still run and registration commits', async () => {
    const { ctx, web } = await mountWeb()
    let later = 0
    ctx.on('web/providers-changed', () => { throw new Error('sync listener failure') })
    // oxlint-disable-next-line typescript/no-misused-promises -- exercises rejected-listener containment
    ctx.on('web/providers-changed', () => Promise.reject(new Error('async listener failure')))
    ctx.on('web/providers-changed', () => { later += 1 })
    web.registerFetchProvider(makeFetchProvider('http', available, fetchResult('http')))
    await Promise.resolve()
    expect(later).toBe(1)
    expect(web.listProviders().fetch).toEqual([{ id: 'http' }])
  })

  it('removes a contributing fiber\'s providers from the list and announces it (HMR safety)', async () => {
    const { ctx, web } = await mountWeb()
    let changes = 0
    ctx.on('web/providers-changed', () => { changes += 1 })
    const fiber = ctx.use(Object.assign((inner: Context) => {
      inner.web.registerSearchProvider({ ...makeSearchProvider('custom', available, () => Promise.resolve(searchResult('custom'))), title: 'Custom' })
    }, { inject: ['web'] }))
    await fiber
    expect(web.listProviders().search).toEqual([{ id: 'custom', title: 'Custom' }])
    expect(changes).toBe(1)
    await fiber.dispose()
    expect(web.listProviders().search).toEqual([])
    expect(changes).toBe(2)
  })
})

describe('WebRuntime execution resolution', () => {
  it('throws WEB_PROVIDER_UNAVAILABLE when nothing is registered', async () => {
    const { web } = await mountWeb()
    await expect(web.search({ query: 'q' })).rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_UNAVAILABLE' }))
  })

  it('throws WEB_PROVIDER_UNAVAILABLE when providers exist but none are usable', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(makeSearchProvider('exa', unavailable, () => Promise.resolve(searchResult('exa'))))
    await expect(web.search({ query: 'q' })).rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_UNAVAILABLE' }))
  })

  it('throws WEB_PROVIDER_CONFIGURED_MISSING for an unregistered configured id', async () => {
    const { web } = await mountWeb({ searchProvider: 'perplexity' })
    web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa'))))
    await expect(web.search({ query: 'q' })).rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_CONFIGURED_MISSING' }))
  })

  it('throws WEB_PROVIDER_CONFIGURED_UNAVAILABLE for an unusable configured id', async () => {
    const { web } = await mountWeb({ searchProvider: 'exa' })
    web.registerSearchProvider(makeSearchProvider('exa', unavailable, () => Promise.resolve(searchResult('exa'))))
    await expect(web.search({ query: 'q' })).rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_CONFIGURED_UNAVAILABLE' }))
  })

  it('throws WEB_PROVIDER_AMBIGUOUS rather than picking by order', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa'))))
    web.registerSearchProvider(makeSearchProvider('perplexity', available, () => Promise.resolve(searchResult('perplexity'))))
    await expect(web.search({ query: 'q' })).rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_AMBIGUOUS' }))
  })

  it('runs the configured provider even when another usable provider is registered', async () => {
    const { web } = await mountWeb({ searchProvider: 'perplexity' })
    web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa'))))
    web.registerSearchProvider(makeSearchProvider('perplexity', available, () => Promise.resolve(searchResult('perplexity'))))
    await expect(web.search({ query: 'q' })).resolves.toMatchObject({ content: 'perplexity' })
  })

  it('ignores unusable providers when auto-selecting', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa'))))
    web.registerSearchProvider(makeSearchProvider('perplexity', unavailable, () => Promise.resolve(searchResult('perplexity'))))
    await expect(web.search({ query: 'q' })).resolves.toMatchObject({ content: 'exa' })
  })

  it('does not let registration order change auto-selection', async () => {
    const a = await mountWeb()
    a.web.registerSearchProvider(makeSearchProvider('exa', unavailable, () => Promise.resolve(searchResult('exa'))))
    a.web.registerSearchProvider(makeSearchProvider('perplexity', available, () => Promise.resolve(searchResult('perplexity'))))
    await expect(a.web.search({ query: 'q' })).resolves.toMatchObject({ content: 'perplexity' })

    const b = await mountWeb()
    b.web.registerSearchProvider(makeSearchProvider('perplexity', available, () => Promise.resolve(searchResult('perplexity'))))
    b.web.registerSearchProvider(makeSearchProvider('exa', unavailable, () => Promise.resolve(searchResult('exa'))))
    await expect(b.web.search({ query: 'q' })).resolves.toMatchObject({ content: 'perplexity' })
  })

  describe('with both DeepSeek search providers and none configured', () => {
    /** Mount the seam with Messages search and the Search API registered. */
    async function mountDeepSeek(
      usable: { messages?: boolean; api?: boolean } = {}, config: Parameters<typeof mountWeb>[0] = {},
    ): Promise<WebRuntime> {
      const { web } = await mountWeb(config)
      web.registerSearchProvider(makeSearchProvider('deepseek-search-api', usable.api ?? available, () => Promise.resolve(searchResult('api'))))
      web.registerSearchProvider(makeSearchProvider('deepseek-official', usable.messages ?? available, () => Promise.resolve(searchResult('messages'))))
      return web
    }

    it('runs the Search API', async () => {
      const web = await mountDeepSeek()
      await expect(web.search({ query: 'q' })).resolves.toMatchObject({ content: 'api' })
    })

    it('runs Messages search when the Search API is unavailable', async () => {
      await expect((await mountDeepSeek({ api: unavailable })).search({ query: 'q' })).resolves.toMatchObject({ content: 'messages' })
    })

    it('runs the configured Messages search', async () => {
      const web = await mountDeepSeek({}, { searchProvider: 'deepseek-official' })
      await expect(web.search({ query: 'q' })).resolves.toMatchObject({ content: 'messages' })
    })

    it('runs the Search API beside another usable provider, and fails as ambiguous without it', async () => {
      const { web } = await mountWeb()
      web.registerSearchProvider(makeSearchProvider('deepseek-official', available, () => Promise.resolve(searchResult('messages'))))
      web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa'))))
      await expect(web.search({ query: 'q' })).rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_AMBIGUOUS' }))
      web.registerSearchProvider(makeSearchProvider('deepseek-search-api', available, () => Promise.resolve(searchResult('api'))))
      await expect(web.search({ query: 'q' })).resolves.toMatchObject({ content: 'api' })
    })
  })

  it('runs the selected provider and returns its result', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(
      searchResult('exa', { content: 'answer', sources: [{ url: 'https://a' }] }),
    )))
    const result = await web.search({ query: 'q' })
    expect(result.content).toBe('answer')
    expect(result.sources).toEqual([{ url: 'https://a' }])
  })

  it('propagates the abort signal to the provider', async () => {
    const { web } = await mountWeb()
    const seen: (AbortSignal | undefined)[] = []
    web.registerSearchProvider({
      id: 'exa',
      available: () => available,
      search: (_request, signal) => { seen.push(signal); return Promise.resolve(searchResult('exa')) },
    })
    const controller = new AbortController()
    await web.search({ query: 'q' }, controller.signal)
    expect(seen[0]).toBe(controller.signal)
  })
})

describe('WebRuntime search readiness', () => {
  /** A search provider whose readiness answer is scripted and whose calls are recorded. */
  function readyProvider(id: string, isAvailable: boolean, ready: boolean, asked: (string | undefined)[] = []): WebSearchProvider {
    return {
      ...makeSearchProvider(id, isAvailable, () => Promise.resolve(searchResult(id))),
      ready: (llmProvider) => {
        asked.push(llmProvider)
        return Promise.resolve(ready)
      },
    }
  }

  it('answers from the selected provider and passes it the request route', async () => {
    const { web } = await mountWeb({ searchProvider: 'deepseek' })
    const asked: (string | undefined)[] = []
    web.registerSearchProvider(readyProvider('deepseek', available, false, asked))
    await expect(web.searchReady('deepseek-official')).resolves.toBe(false)
    expect(asked).toEqual(['deepseek-official'])
  })

  it('does not ask a provider that search() would not select', async () => {
    const { web } = await mountWeb({ searchProvider: 'exa' })
    const deepseekAsked: (string | undefined)[] = []
    web.registerSearchProvider(readyProvider('exa', available, true))
    web.registerSearchProvider(readyProvider('deepseek', available, false, deepseekAsked))
    await expect(web.searchReady('deepseek-official')).resolves.toBe(true)
    expect(deepseekAsked).toEqual([])
  })

  it('asks the single usable provider when none is configured', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(readyProvider('usable', available, false))
    web.registerSearchProvider(readyProvider('unusable', unavailable, true))
    await expect(web.searchReady(undefined)).resolves.toBe(false)
  })

  it('asks the Search API on every route when none is configured', async () => {
    const { web } = await mountWeb()
    const legacyAsked: (string | undefined)[] = []
    const apiAsked: (string | undefined)[] = []
    web.registerSearchProvider(readyProvider('deepseek-official', available, false, legacyAsked))
    web.registerSearchProvider(readyProvider('deepseek-search-api', available, true, apiAsked))
    await expect(web.searchReady('deepseek-official')).resolves.toBe(true)
    await expect(web.searchReady('other')).resolves.toBe(true)
    await expect(web.searchReady(undefined)).resolves.toBe(true)
    expect(legacyAsked).toEqual([])
    expect(apiAsked).toEqual(['deepseek-official', 'other', undefined])
  })

  it('treats a selected provider without ready() as ready', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(makeSearchProvider('plain', available, () => Promise.resolve(searchResult('plain'))))
    await expect(web.searchReady('deepseek-official')).resolves.toBe(true)
  })

  it.each([
    ['nothing is registered', {}, []],
    ['the configured provider is not registered', { searchProvider: 'missing' }, [readyProvider('other', available, false)]],
    ['the configured provider is unavailable', { searchProvider: 'down' }, [readyProvider('down', unavailable, false)]],
    ['several usable providers are registered', {}, [readyProvider('a', available, false), readyProvider('b', available, false)]],
  ] as const)('answers true when %s, leaving search() to report the failure', async (_label, config, providers) => {
    const { web } = await mountWeb(config)
    for (const provider of providers) web.registerSearchProvider(provider)
    await expect(web.searchReady('deepseek-official')).resolves.toBe(true)
    await expect(web.search({ query: 'q' })).rejects.toBeInstanceOf(WebError)
  })
})

describe('WebRuntime maxResults enforcement', () => {
  it('truncates sources and sets truncated when a provider over-returns', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa', {
      sources: [{ url: 'https://1' }, { url: 'https://2' }, { url: 'https://3' }],
    }))))
    const result = await web.search({ query: 'q', maxResults: 2 })
    expect(result.sources).toHaveLength(2)
    expect(result.truncated).toBe(true)
  })

  it('leaves truncated false when within the bound', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa', {
      sources: [{ url: 'https://1' }],
    }))))
    const result = await web.search({ query: 'q', maxResults: 8 })
    expect(result.sources).toHaveLength(1)
    expect(result.truncated).toBe(false)
  })

  it('does not bound when maxResults is omitted', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa', {
      sources: [{ url: 'https://1' }, { url: 'https://2' }],
    }))))
    const result = await web.search({ query: 'q' })
    expect(result.sources).toHaveLength(2)
    expect(result.truncated).toBe(false)
  })
})

describe('WebRuntime image search', () => {
  const image = { url: 'https://img.test/a.png' }

  /** A search provider that also answers image searches and records their requests. */
  function imageProvider(id: string, sources: WebImageSearchResult['sources'], seen: WebImageSearchRequest[] = []): WebSearchProvider {
    return {
      ...makeSearchProvider(id, available, () => Promise.resolve(searchResult('pages'))),
      searchImages: (request) => {
        seen.push(request)
        return Promise.resolve({ sources, truncated: false })
      },
    }
  }

  it('runs the image search of the provider search() selects and passes the request through', async () => {
    const { web } = await mountWeb()
    const seen: WebImageSearchRequest[] = []
    web.registerSearchProvider(imageProvider('deepseek-search-api', [{ url: 'https://page.test', image }], seen))
    web.registerSearchProvider(makeSearchProvider('deepseek-official', available, () => Promise.resolve(searchResult('messages'))))
    const request: WebImageSearchRequest = { query: 'q', image: { kind: 'url', url: 'https://query.test/q.png' }, maxResults: 5 }
    await expect(web.searchImages(request)).resolves.toEqual({ sources: [{ url: 'https://page.test', image }], truncated: false })
    expect(seen).toEqual([request])
  })

  it('fails as WEB_IMAGE_SEARCH_UNSUPPORTED when the selected provider has no image search, without trying another', async () => {
    const { web } = await mountWeb({ searchProvider: 'deepseek-official' })
    const seen: WebImageSearchRequest[] = []
    web.registerSearchProvider(imageProvider('deepseek-search-api', [], seen))
    web.registerSearchProvider(makeSearchProvider('deepseek-official', available, () => Promise.resolve(searchResult('messages'))))
    await expect(web.searchImages({ query: 'q' })).rejects.toThrow(expect.objectContaining({ code: 'WEB_IMAGE_SEARCH_UNSUPPORTED' }))
    expect(seen).toEqual([])
  })

  it('reports the selection failure of search()', async () => {
    const { web } = await mountWeb()
    await expect(web.searchImages({ query: 'q' })).rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_UNAVAILABLE' }))
  })

  it('truncates sources to maxResults and sets truncated', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(imageProvider('img', [
      { url: 'https://1', image }, { url: 'https://2', image }, { url: 'https://3', image },
    ]))
    const result = await web.searchImages({ query: 'q', maxResults: 2 })
    expect(result.sources.map(source => source.url)).toEqual(['https://1', 'https://2'])
    expect(result.truncated).toBe(true)
  })

  it('propagates the abort signal to the provider', async () => {
    const { web } = await mountWeb()
    let received: AbortSignal | undefined
    web.registerSearchProvider({
      ...makeSearchProvider('img', available, () => Promise.resolve(searchResult('pages'))),
      searchImages: (_request, signal) => {
        received = signal
        return Promise.resolve({ sources: [], truncated: false })
      },
    })
    const controller = new AbortController()
    await web.searchImages({ query: 'q' }, controller.signal)
    expect(received).toBe(controller.signal)
  })
})

describe('WebRuntime fetch capability', () => {
  it('resolves and runs the fetch provider independently of search', async () => {
    const { web } = await mountWeb()
    web.registerFetchProvider(makeFetchProvider('http', available, fetchResult('http')))
    const result = await web.fetch({ url: 'https://example.com' })
    expect(result.body.content).toBe('http')
    expect(result.statusCode).toBe(200)
  })

  it('throws WEB_PROVIDER_UNAVAILABLE for fetch when no fetch provider is registered', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa'))))
    await expect(web.fetch({ url: 'https://example.com' })).rejects.toThrow(
      expect.objectContaining({ code: 'WEB_PROVIDER_UNAVAILABLE' }),
    )
  })
})

describe('WebRuntime fetch readiness', () => {
  /** A fetch provider whose readiness answer is scripted and whose calls are recorded. */
  function readyFetchProvider(id: string, isAvailable: boolean, ready: boolean, asked: (string | undefined)[] = []): WebFetchProvider {
    return {
      ...makeFetchProvider(id, isAvailable, fetchResult(id)),
      ready: (llmProvider) => {
        asked.push(llmProvider)
        return Promise.resolve(ready)
      },
    }
  }

  it('answers from the provider fetch() selects and passes it the request route', async () => {
    const { web } = await mountWeb({ fetchProvider: 'deepseek' })
    const asked: (string | undefined)[] = []
    const httpAsked: (string | undefined)[] = []
    web.registerFetchProvider(readyFetchProvider('deepseek', available, false, asked))
    web.registerFetchProvider(readyFetchProvider('http', available, true, httpAsked))
    await expect(web.fetchReady('deepseek-official')).resolves.toBe(false)
    expect(asked).toEqual(['deepseek-official'])
    expect(httpAsked).toEqual([])
  })

  it('treats a selected provider without ready() as ready', async () => {
    const { web } = await mountWeb()
    web.registerFetchProvider(makeFetchProvider('http', available, fetchResult('http')))
    await expect(web.fetchReady('deepseek-official')).resolves.toBe(true)
  })

  it('answers true when no provider qualifies, leaving fetch() to report the failure', async () => {
    const { web } = await mountWeb({ fetchProvider: 'down' })
    web.registerFetchProvider(readyFetchProvider('down', unavailable, false))
    await expect(web.fetchReady('deepseek-official')).resolves.toBe(true)
    await expect(web.fetch({ url: 'https://example.com' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_CONFIGURED_UNAVAILABLE' })
  })
})

describe('WebError', () => {
  it('is a HarnessError carrying its code', () => {
    const error = new WebError('boom', 'WEB_INVALID_URL')
    expect(error.code).toBe('WEB_INVALID_URL')
    expect(error.name).toBe('WebError')
  })
})

describe('live provider selection', () => {
  it('applies a saved search and fetch selection to the next operation without remounting', async () => {
    const { liveConfig } = await import('../../../settings/settings/tests/live-config.ts')
    const ctx = new Context()
    try {
      const live = await liveConfig(ctx, WebRuntime, { searchProvider: 'first', fetchProvider: 'first' })
      const fiber = live.fiber
      for (const id of ['first', 'second']) {
        ctx.web.registerSearchProvider(makeSearchProvider(id, true, () => Promise.resolve(searchResult(id))))
        ctx.web.registerFetchProvider(makeFetchProvider(id, true, fetchResult(id)))
      }
      await expect(ctx.web.search({ query: 'q' })).resolves.toMatchObject({ content: 'first' })
      await expect(ctx.web.fetch({ url: 'https://example.com' })).resolves.toMatchObject({ body: { content: 'first' } })
      await live.update({ searchProvider: 'second', fetchProvider: 'second' })
      expect(Object.is(live.entry.fiber, fiber)).toBe(true)
      await expect(ctx.web.search({ query: 'q' })).resolves.toMatchObject({ content: 'second' })
      await expect(ctx.web.fetch({ url: 'https://example.com' })).resolves.toMatchObject({ body: { content: 'second' } })
    } finally { await ctx.fiber.dispose() }
  })
})
