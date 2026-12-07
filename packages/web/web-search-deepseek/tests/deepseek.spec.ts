import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import LocalCredentialProvider from '@deepseek-ai/dsh-credentials-local'
import { createLaunchEnvironmentSnapshot, DSH_LAUNCH_ENVIRONMENT_KEY } from '@deepseek-ai/dsh-launch-environment'
import type { DeepSeekAccount } from '@deepseek-ai/dsh-deepseek-account'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import * as AccountRoute from '@deepseek-ai/dsh-llm-deepseek-account'
import DeepSeekAuth from '@deepseek-ai/dsh-deepseek-auth'
import { type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import WebRuntime, { WebError, type WebSearchResult } from '@deepseek-ai/dsh-web'
import {
  DeepSeekSearchProvider,
  DEEPSEEK_PROVIDER_ID,
} from '@deepseek-ai/dsh-web-search-deepseek'
import * as deepseekPlugin from '@deepseek-ai/dsh-web-search-deepseek'
import { citationSnippets, mapAnthropicResponse } from '../src/provider.ts'
import type { AnthropicResponse } from '@deepseek-ai/dsh-web-search-deepseek/src/types.ts'
import { accountStub } from '../../../account/deepseek-account/tests/account-stub.ts'

/** Construct the provider over a fixed options value; production passes a live thunk. */
import type { DeepSeekSearchProviderOptions } from '@deepseek-ai/dsh-web-search-deepseek'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'

/** Client identity headers an authorization carries under its credential headers. */
const CLIENT_HEADERS = { 'x-client-platform': 'web' }

const searchProvider = (options: DeepSeekSearchProviderOptions): DeepSeekSearchProvider =>
  new DeepSeekSearchProvider(() => options)

/** The provider's credential resolver. */
type Authorize = NonNullable<DeepSeekSearchProviderOptions['authorize']>

/**
 * A resolver releasing the account sign-in over `token`, as `ctx.deepseekAuth` releases one, with `reject` observing
 * each invalidated token; a throwing observer rejects the invalidation, as an owner that does not contain its storage
 * failures does. `revoked` is the sign-out signal the authorization carries, when given.
 */
function accountCredential(
  token: (endpoint: string) => Promise<string | undefined>, reject?: (token: string) => Promise<void>, revoked?: AbortSignal,
): Authorize {
  return async (endpoint) => {
    const value = await token(endpoint)
    if (value === undefined || value.length === 0) return undefined
    return {
      kind: 'account', headers: { ...CLIENT_HEADERS, 'x-dsh-auth-token': value },
      ...reject === undefined ? {} : { reject: () => reject(value) },
      ...revoked === undefined ? {} : { revoked },
    }
  }
}

/**
 * A resolver releasing the referenced API key that `key` reads, in both API-key headers as `ctx.deepseekAuth` releases
 * it for this provider; no key releases nothing.
 */
function keyCredential(key: () => Promise<string | undefined>): Authorize {
  return async () => {
    const value = await key()
    return value === undefined ? undefined : { kind: 'api-key', headers: { 'x-api-key': value, 'authorization': `Bearer ${value}` } }
  }
}

/** Return the provider's rejected WebError, or propagate an unexpected outcome. */
async function rejectedWebError(operation: Promise<unknown>): Promise<WebError> {
  try {
    await operation
  } catch (error: unknown) {
    if (error instanceof WebError) return error
    throw error
  }
  throw new Error('expected search operation to reject')
}

/**
 * Base URL of the account route the composed suites mount, set in the route's config so that a `DEEPSEEK_BASE_URL` in
 * the environment running them cannot move the route off the origin of the default search endpoint.
 */
const ACCOUNT_ROUTE_BASE = 'https://api.deepseek.com/anthropic'

const options = {
  apiKey: 'ds-key',
  baseURL: 'https://api.deepseek.test/anthropic/v1',
  model: 'deepseek-chat',
  apiVersion: '2023-06-01',
  maxTokens: 4096,
  maxUses: 5,
}

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' }, ...init })
}

/** A response with one result block plus a text block carrying the snippet. */
function searchResponse(): AnthropicResponse {
  return {
    content: [
      { type: 'text', text: 'Here is what I found.', citations: [{ type: 'web_search_result_location', url: 'https://a.test', cited_text: 'excerpt for A' }] },
      {
        type: 'web_search_tool_result',
        content: [
          { type: 'web_search_result', url: 'https://a.test', title: 'A', page_age: '2026-02-02' },
          { type: 'web_search_result', url: 'https://b.test', title: 'B' },
        ],
      },
    ],
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('citationSnippets', () => {
  it('maps url → cited_text from text blocks, first occurrence wins', () => {
    const map = citationSnippets([
      { type: 'text', citations: [{ url: 'https://a.test', cited_text: 'first' }, { url: 'https://a.test', cited_text: 'second' }] },
      { type: 'text', citations: [{ url: 'https://b.test', cited_text: 'b text' }] },
    ])
    expect(map.get('https://a.test')).toBe('first')
    expect(map.get('https://b.test')).toBe('b text')
  })

  it('ignores citations missing url or cited_text', () => {
    const map = citationSnippets([
      { type: 'text', citations: [{ url: 'https://a.test' }, { cited_text: 'orphan' }, { url: '', cited_text: 'empty url' }] },
    ])
    expect(map.size).toBe(0)
  })
})

describe('mapAnthropicResponse', () => {
  it('joins result items to citation snippets and maps page_age to publishedAt', () => {
    const result = mapAnthropicResponse(searchResponse())
    expect(result).toEqual({
      sources: [
        { url: 'https://a.test', title: 'A', snippet: 'excerpt for A', publishedAt: '2026-02-02' },
        { url: 'https://b.test', title: 'B' },
      ],
      truncated: false,
    })
  })

  it('takes the snippet an item carries, and the citation excerpt only for an item without one', () => {
    const result = mapAnthropicResponse({
      content: [
        { type: 'text', citations: [
          { url: 'https://own.test', cited_text: 'answer text citing own' },
          { url: 'https://empty.test', cited_text: 'excerpt for empty' },
          { url: 'https://null.test', cited_text: 'excerpt for null' },
        ] },
        {
          type: 'web_search_tool_result',
          content: [
            { type: 'web_search_result', url: 'https://own.test', snippet: 'page excerpt' },
            { type: 'web_search_result', url: 'https://uncited.test', snippet: 'uncited page excerpt' },
            { type: 'web_search_result', url: 'https://empty.test', snippet: '' },
            { type: 'web_search_result', url: 'https://null.test', snippet: null },
          ],
        },
      ],
    })
    expect(result.sources).toEqual([
      { url: 'https://own.test', snippet: 'page excerpt' },
      { url: 'https://uncited.test', snippet: 'uncited page excerpt' },
      { url: 'https://empty.test', snippet: 'excerpt for empty' },
      { url: 'https://null.test', snippet: 'excerpt for null' },
    ])
  })

  it('dedupes repeated urls across result blocks (first wins)', () => {
    const result = mapAnthropicResponse({
      content: [
        { type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://a.test', title: 'first' }] },
        { type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://a.test', title: 'second' }] },
      ],
    })
    expect(result.sources).toEqual([{ url: 'https://a.test', title: 'first' }])
  })

  it('skips non-result items and items with an empty url', () => {
    const result = mapAnthropicResponse({
      content: [{
        type: 'web_search_tool_result',
        content: [
          { type: 'web_search_result_error', url: 'https://err.test' },
          { type: 'web_search_result', url: '' },
          { type: 'web_search_result', url: 'https://ok.test' },
        ],
      }],
    })
    expect(result.sources).toEqual([{ url: 'https://ok.test' }])
  })

  it('omits optional fields when absent or empty', () => {
    const result = mapAnthropicResponse({
      content: [{ type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://a.test', title: '', page_age: '' }] }],
    })
    expect(result.sources).toEqual([{ url: 'https://a.test' }])
  })

  it('tolerates a text block with no citations', () => {
    const result = mapAnthropicResponse({
      content: [
        { type: 'text', text: 'no citations here' },
        { type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://a.test', title: 'A' }] },
      ],
    })
    expect(result.sources).toEqual([{ url: 'https://a.test', title: 'A' }])
  })

  it('tolerates a result block with no content array', () => {
    const result = mapAnthropicResponse({
      content: [
        { type: 'web_search_tool_result' },
        { type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://a.test' }] },
      ],
    })
    expect(result.sources).toEqual([{ url: 'https://a.test' }])
  })

  it('throws WEB_PROVIDER_ERROR (strict mode) when no result block is present', () => {
    expect(() => mapAnthropicResponse({ content: [{ type: 'text', text: 'just prose, no search' }] }))
      .toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_ERROR' }))
  })

  it('throws WEB_PROVIDER_ERROR when content is absent entirely', () => {
    expect(() => mapAnthropicResponse({}))
      .toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_ERROR' }))
  })
})

describe('DeepSeekSearchProvider availability', () => {
  it('is unavailable without a key', () => {
    expect(searchProvider({ ...options, apiKey: '' }).available()).toBe(false)
  })

  it('is available with a key', () => {
    expect(searchProvider(options).available()).toBe(true)
  })

  it('is available with only a credential resolver', () => {
    expect(searchProvider({ ...options, apiKey: '', authorize: accountCredential(async () => 'account-token') }).available()).toBe(true)
  })

  it.each(['not a url', 'https://user@api.deepseek.test/anthropic/v1', 'https://:secret@api.deepseek.test/anthropic/v1'])(
    'is misconfigured when the base URL is %s, which does not parse or embeds credentials', (baseURL) => {
      expect(searchProvider({ ...options, baseURL }).available()).toBe(false)
    })

  it('is misconfigured when request limits are not positive integers', () => {
    expect(searchProvider({ ...options, maxTokens: 0 }).available()).toBe(false)
    expect(searchProvider({ ...options, maxUses: 0 }).available()).toBe(false)
    expect(searchProvider({ ...options, maxUses: 1.5 }).available()).toBe(false)
  })
})

describe('DeepSeekSearchProvider request mapping', () => {
  it.each(['bad key', '非法密钥'])('rejects malformed referenced keys before a legacy request: %s', async (value) => {
    const ctx = new Context()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    try {
      ctx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, createLaunchEnvironmentSnapshot([{ source: 'process', values: { DEEPSEEK_API_KEY: value } }]))
      await ctx.plugin(WebRuntime, { searchProvider: DEEPSEEK_PROVIDER_ID })
      await ctx.plugin(DeepSeekAuth)
      await ctx.plugin(deepseekPlugin)
      await expect(ctx.web.search({ query: 'q' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
      expect(fetchMock).not.toHaveBeenCalled()
    } finally { await ctx.fiber.dispose() }
  })

  it('records and posts the same Anthropic Messages request with the web_search server tool', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init: RequestInit = {}) => jsonResponse(searchResponse()))
    const recordRequest = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await searchProvider({ ...options, recordRequest }).search({ query: 'hello' })
    const [url, init = {}] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://api.deepseek.test/anthropic/v1/messages')
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
    const headers = init.headers as Record<string, string>
    expect(headers['x-api-key']).toBe('ds-key')
    expect(headers['authorization']).toBe('Bearer ds-key')
    expect(headers['anthropic-version']).toBe('2023-06-01')
    const body = {
      model: 'deepseek-chat',
      max_tokens: 4096,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Perform a web search for the query: hello' }] }],
      tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }],
      thinking: { type: 'disabled' },
    }
    expect(JSON.parse(init.body as string)).toEqual(body)
    expect(recordRequest).toHaveBeenCalledOnce()
    expect(recordRequest).toHaveBeenCalledWith({
      endpoint: url,
      apiVersion: '2023-06-01',
      body,
    })
    expect(recordRequest.mock.invocationCallOrder[0]).toBeLessThan(fetchMock.mock.invocationCallOrder[0] ?? 0)
  })

  it('forwards the abort signal', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init: RequestInit = {}) => jsonResponse(searchResponse()))
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    await searchProvider(options).search({ query: 'q' }, controller.signal)
    const [, init = {}] = fetchMock.mock.calls[0]!
    expect(init.signal).toBe(controller.signal)
  })
})

describe('DeepSeekSearchProvider account authentication', () => {
  /** Stub fetch and read back the endpoint and headers of its first call. */
  function captureFetch() {
    // The provider always passes the endpoint as a string.
    const fetchMock = vi.fn(async (_input: string, _init?: RequestInit) => jsonResponse(searchResponse()))
    vi.stubGlobal('fetch', fetchMock)
    return {
      fetchMock,
      first: () => {
        const [url, init] = fetchMock.mock.calls[0] ?? []
        return { url: url ?? '', headers: (init?.headers ?? {}) as Record<string, string> }
      },
    }
  }

  it('sends only the released account token for the dispatched endpoint, ahead of the literal key', async () => {
    const { first } = captureFetch()
    const resolveAccountToken = vi.fn(async (_endpoint: string) => 'account-token')
    await searchProvider({ ...options, authorize: accountCredential(resolveAccountToken) }).search({ query: 'q' })
    const { url, headers } = first()
    expect(resolveAccountToken).toHaveBeenCalledWith(url)
    expect(headers['x-dsh-auth-token']).toBe('account-token')
    expect(headers['x-client-platform']).toBe('web')
    expect(headers).not.toHaveProperty('x-api-key')
    expect(headers).not.toHaveProperty('authorization')
  })

  it.each([undefined, ''])('sends the literal key when the account resolves %j and no credential is released', async (token) => {
    const { first } = captureFetch()
    await searchProvider({ ...options, authorize: accountCredential(async () => token) }).search({ query: 'q' })
    const { headers } = first()
    expect(headers['x-api-key']).toBe('ds-key')
    expect(headers).not.toHaveProperty('x-dsh-auth-token')
  })

  it('maps an account resolver rejection to WEB_PROVIDER_ERROR without dispatching', async () => {
    const { fetchMock } = captureFetch()
    await expect(searchProvider({
      ...options,
      authorize: accountCredential(() => Promise.reject(new Error('account storage failed'))),
    }).search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({
        code: 'WEB_PROVIDER_ERROR',
        message: 'DeepSeek search credential resolution failed: Error: account storage failed',
      }))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('replaces endpoint guidance with sign-in guidance when DeepSeek rejects the account token', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: { message: 'invalid token' } }, { status: 401 })))
    const error = await rejectedWebError(searchProvider({
      ...options,
      authorize: accountCredential(async () => 'account-token'),
    }).search({ query: 'q' }))
    expect(error).toMatchObject({
      code: 'WEB_PROVIDER_ERROR',
      message: 'DeepSeek API error (HTTP 401): invalid token\n\n'
        + 'DeepSeek rejected the account sign-in used for this web search. '
        + 'Guide the user to sign in to DeepSeek again; the search endpoint does not need changing.',
    })
  })

  it.each([false, true])('invalidates the sent account token on 401 and keeps the sign-in guidance whether or not removal fails: %s', async (fails) => {
    const rejectAccountToken = vi.fn(async (_token: string) => { if (fails) throw new Error('storage failed') })
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'invalid token' }, { status: 401 })))
    const error = await rejectedWebError(searchProvider({
      ...options, authorize: accountCredential(async () => 'sent-token', rejectAccountToken),
    }).search({ query: 'q' }))
    expect(error.code).toBe('WEB_PROVIDER_ERROR')
    expect(error.message).toBe('DeepSeek API error (HTTP 401): invalid token\n\n'
      + 'DeepSeek rejected the account sign-in used for this web search. '
      + 'Guide the user to sign in to DeepSeek again; the search endpoint does not need changing.')
    expect(rejectAccountToken).toHaveBeenCalledExactlyOnceWith('sent-token')
  })

  it.each([[401, undefined], [403, 'account-token']] as const)('does not invalidate a token for status %s and account token %s', async (status, token) => {
    const rejectAccountToken = vi.fn(async (_token: string) => {})
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({}, { status })))
    const error = await rejectedWebError(searchProvider({
      ...options, authorize: accountCredential(async () => token, rejectAccountToken),
    }).search({ query: 'q' }))
    expect(error.code).toBe('WEB_PROVIDER_ERROR')
    expect(rejectAccountToken).not.toHaveBeenCalled()
  })

  it('invalidates the sent account token once when cancellation interrupts reading the 401 body', async () => {
    const controller = new AbortController()
    const response = jsonResponse({ error: 'invalid token' }, { status: 401 })
    vi.spyOn(response, 'json').mockImplementation(async (): Promise<unknown> => {
      controller.abort(new Error('caller stopped'))
      throw new DOMException('The operation was aborted.', 'AbortError')
    })
    vi.stubGlobal('fetch', vi.fn(async () => response))
    const rejectAccountToken = vi.fn(async (_token: string) => {})
    const error = await rejectedWebError(searchProvider({
      ...options, authorize: accountCredential(async () => 'sent-token', rejectAccountToken),
    }).search({ query: 'q' }, controller.signal))
    expect(error.code).toBe('WEB_ABORTED')
    expect(rejectAccountToken).toHaveBeenCalledExactlyOnceWith('sent-token')
  })

  const ACCOUNT_SIGNED_OUT = 'The DeepSeek account signed out before this web search finished. Guide the user to sign in to DeepSeek'
    + ' again; the search endpoint does not need changing.'
  /** A provider authenticating with an account credential whose sign-out signal is `revoked`. */
  const signedIn = (revoked: AbortSignal): DeepSeekSearchProvider =>
    searchProvider({ ...options, authorize: accountCredential(async () => 'account-token', undefined, revoked) })

  it('ends an open search when the account signs out and reports sign-in guidance instead of a cancellation', async () => {
    for (const signal of [undefined, new AbortController().signal]) {
      const signedOut = new AbortController()
      const sent = Promise.withResolvers<AbortSignal>()
      vi.stubGlobal('fetch', vi.fn((_input: string, init?: RequestInit) => {
        const request = init!.signal!
        sent.resolve(request)
        return new Promise<Response>((_resolve, reject) => {
          request.addEventListener('abort', () => { reject(request.reason as Error) }, { once: true })
        })
      }))
      const pending = rejectedWebError(signedIn(signedOut.signal).search({ query: 'q' }, signal))
      const request = await sent.promise
      expect(request.aborted).toBe(false)
      signedOut.abort()
      const error = await pending
      expect(error).toMatchObject({ code: 'WEB_PROVIDER_ERROR', message: ACCOUNT_SIGNED_OUT })
      expect(error.cause).toBe(signedOut.signal.reason)
      expect(request.aborted).toBe(true)
    }
  })

  it.each([200, 500])('reports a sign-out that interrupts reading an HTTP %i body', async (status) => {
    const signedOut = new AbortController()
    const body = new Response('', { status })
    vi.spyOn(body, 'json').mockImplementation(async (): Promise<unknown> => {
      signedOut.abort()
      throw new DOMException('The operation was aborted.', 'AbortError')
    })
    vi.stubGlobal('fetch', vi.fn(async () => body))
    const error = await rejectedWebError(signedIn(signedOut.signal).search({ query: 'q' }))
    expect(error).toMatchObject({ code: 'WEB_PROVIDER_ERROR', message: ACCOUNT_SIGNED_OUT })
  })

  it('reports the caller\'s cancellation when the caller and the sign-out both ended the search', async () => {
    const signedOut = new AbortController()
    const controller = new AbortController()
    vi.stubGlobal('fetch', vi.fn(async () => {
      signedOut.abort()
      controller.abort(new Error('caller stopped'))
      throw new DOMException('The operation was aborted.', 'AbortError')
    }))
    await expect(signedIn(signedOut.signal).search({ query: 'q' }, controller.signal))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))
  })

  it('keeps endpoint guidance for other account-authenticated HTTP failures', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({}, { status: 503 })))
    const error = await rejectedWebError(searchProvider({
      ...options,
      authorize: accountCredential(async () => 'account-token'),
    }).search({ query: 'q' }))
    expect(error.message).toContain('Search endpoint configuration is separate from chat.')
  })

  it('maps a synchronous resolver throw to WEB_PROVIDER_ERROR', async () => {
    const { fetchMock } = captureFetch()
    await expect(searchProvider({
      ...options,
      authorize: accountCredential(() => { throw new Error('account service threw') }),
    }).search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({
        code: 'WEB_PROVIDER_ERROR',
        message: 'DeepSeek search credential resolution failed: Error: account service threw',
      }))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not send the literal key after cancellation during credential resolution', async () => {
    const { fetchMock } = captureFetch()
    const controller = new AbortController()
    await expect(searchProvider({
      ...options,
      authorize: accountCredential(async () => {
        controller.abort(new Error('caller stopped'))
        return undefined
      }),
    }).search({ query: 'q' }, controller.signal))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('aborts while the account resolver remains pending', async () => {
    const { fetchMock } = captureFetch()
    const controller = new AbortController()
    const search = searchProvider({
      ...options,
      authorize: accountCredential(() => new Promise<string>(() => {})),
    }).search({ query: 'q' }, controller.signal)
    controller.abort(new Error('deadline'))
    await expect(search).rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('DeepSeekSearchProvider settings changes mid-search', () => {
  it('serves one search from one section even when settings land during credential resolution', async () => {
    // The section the search starts on, and the one a user commits while the
    // credential is still resolving.
    const before = { ...options, apiKey: '', baseURL: 'https://before.test/v1', model: 'model-before', maxUses: 2 }
    const after = { ...options, apiKey: '', baseURL: 'https://after.test/v1', model: 'model-after', maxUses: 9 }
    let current = before
    let commitSettings = () => {}
    const resolveApiKey = () => new Promise<string>((resolve) => {
      commitSettings = () => { current = after; resolve('key-from-before') }
    })
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init: RequestInit = {}) => jsonResponse(searchResponse()))
    vi.stubGlobal('fetch', fetchMock)

    const provider = new DeepSeekSearchProvider(() => ({ ...current, authorize: keyCredential(resolveApiKey) }))
    const search = provider.search({ query: 'q' })
    await vi.waitFor(() => { expect(typeof commitSettings).toBe('function') })
    commitSettings()
    await search

    const [endpoint, init = {}] = fetchMock.mock.calls[0]!
    // The key resolved from `before` must never reach `after`'s origin.
    expect(endpoint).toBe('https://before.test/v1/messages')
    expect(new Headers(init.headers).get('x-api-key')).toBe('key-from-before')
    if (typeof init.body !== 'string') throw new Error('expected JSON request body')
    expect(JSON.parse(init.body)).toMatchObject({ model: 'model-before' })
  })
})

describe('DeepSeekSearchProvider error handling', () => {
  it('does not start credential resolution or dispatch for a pre-aborted call', async () => {
    const resolveApiKey = vi.fn(async () => 'late-key')
    const recordRequest = vi.fn()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    controller.abort(new Error('caller stopped'))
    await expect(searchProvider({
      ...options,
      apiKey: '',
      authorize: keyCredential(resolveApiKey),
      recordRequest,
    }).search({ query: 'q' }, controller.signal))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))
    expect(resolveApiKey).not.toHaveBeenCalled()
    expect(recordRequest).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('aborts while an uncooperative credential resolver remains pending', async () => {
    const resolveApiKey = vi.fn(() => new Promise<string>(() => {}))
    const recordRequest = vi.fn()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    const search = searchProvider({
      ...options,
      apiKey: '',
      authorize: keyCredential(resolveApiKey),
      recordRequest,
    }).search({ query: 'q' }, controller.signal)
    controller.abort(new Error('deadline'))
    await expect(search).rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))
    expect(resolveApiKey).toHaveBeenCalledOnce()
    expect(recordRequest).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('resolves credentials under an active cancellation signal', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init: RequestInit = {}) => jsonResponse(searchResponse()))
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    await expect(searchProvider({
      ...options,
      apiKey: '',
      authorize: keyCredential(async () => 'resolved-key'),
    }).search({ query: 'q' }, controller.signal)).resolves.toMatchObject({ truncated: false })
    const [, init = {}] = fetchMock.mock.calls[0]!
    expect((init.headers as Record<string, string>)['x-api-key']).toBe('resolved-key')
  })

  it('maps a credential resolver rejection under an active signal to WEB_PROVIDER_ERROR', async () => {
    const controller = new AbortController()
    await expect(searchProvider({
      ...options,
      apiKey: '',
      authorize: keyCredential(() => Promise.reject(new Error('credential backend failed'))),
    }).search({ query: 'q' }, controller.signal))
      .rejects.toThrow(expect.objectContaining({
        code: 'WEB_PROVIDER_ERROR',
        message: 'DeepSeek search credential resolution failed: Error: credential backend failed',
      }))
  })

  it('uses the default credential reference when no resolver is configured', async () => {
    await expect(searchProvider({ ...options, apiKey: '' }).search({ query: 'q' }))
      .rejects.toThrow('DeepSeek search has no API key for "DEEPSEEK_API_KEY"')
  })

  it('observes cancellation triggered synchronously by credential resolution', async () => {
    const controller = new AbortController()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(searchProvider({
      ...options,
      apiKey: '',
      authorize: keyCredential(() => {
        controller.abort(new Error('resolver cancelled caller'))
        return Promise.resolve('unused-key')
      }),
    }).search({ query: 'q' }, controller.signal))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps an HTTP error to WEB_PROVIDER_ERROR with the provider message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: { message: 'rate limited' } }, { status: 429 })))
    await expect(searchProvider(options).search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({
        code: 'WEB_PROVIDER_ERROR',
        message: 'DeepSeek API error (HTTP 429): rate limited\n\n'
          + 'The web request used endpoint "https://api.deepseek.test/anthropic/v1/messages". '
          + 'Search endpoint configuration is separate from chat. If that endpoint is not intended, '
          + 'guide the user to Plugins > Built-in plugin settings > Web search and fetch, select DeepSeek server-side search under Search, '
          + 'and change and save its Base URL. If that settings page is unavailable, the user can set '
          + 'web-search-deepseek.baseURL to a trusted DeepSeek endpoint. Only the user should choose or change the endpoint.',
      }))
  })

  it('handles a string-form error body', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'bad request' }, { status: 400 })))
    const error = await rejectedWebError(searchProvider(options).search({ query: 'q' }))
    expect(error.message).toContain('DeepSeek API error (HTTP 400): bad request')
  })

  it('keeps a status-line message when the error body is not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('upstream error', { status: 503 })))
    const error = await rejectedWebError(searchProvider(options).search({ query: 'q' }))
    expect(error.message).toContain('DeepSeek API error (HTTP 503)')
  })

  it('keeps the status-line message when the JSON error body carries no detail', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({}, { status: 500 })))
    const error = await rejectedWebError(searchProvider(options).search({ query: 'q' }))
    expect(error.message).toContain('DeepSeek API error (HTTP 500)')
  })

  it('maps an abort to WEB_ABORTED', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new DOMException('aborted', 'AbortError'))))
    await expect(searchProvider(options).search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))
  })

  it('maps a custom abort reason to WEB_ABORTED', async () => {
    const controller = new AbortController()
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => { reject(new Error('custom abort reason')) }, { once: true })
      })))
    const search = searchProvider(options).search({ query: 'q' }, controller.signal)
    controller.abort(new Error('timeout reason'))
    await expect(search).rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))
  })

  it('maps an unparseable success body to WEB_PROVIDER_ERROR', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', { status: 200 })))
    await expect(searchProvider(options).search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_ERROR' }))
  })

  it('maps a well-formed body of the wrong shape to WEB_PROVIDER_ERROR, not a raw TypeError', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ content: {} }, { status: 200 })))
    await expect(searchProvider(options).search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_ERROR' }))
  })

  it('surfaces an abort during success-body parse as WEB_ABORTED', async () => {
    const body = new Response('', { status: 200 })
    vi.spyOn(body, 'json').mockRejectedValue(new DOMException('aborted', 'AbortError'))
    vi.stubGlobal('fetch', vi.fn(async () => body))
    await expect(searchProvider(options).search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))
  })

  it('surfaces an abort during error-body parse as WEB_ABORTED', async () => {
    const body = new Response('', { status: 500 })
    vi.spyOn(body, 'json').mockRejectedValue(new DOMException('aborted', 'AbortError'))
    vi.stubGlobal('fetch', vi.fn(async () => body))
    await expect(searchProvider(options).search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))
  })

  it('maps a network failure to WEB_PROVIDER_ERROR', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('connection refused'))))
    const error = await rejectedWebError(searchProvider(options).search({ query: 'q' }))
    expect(error.code).toBe('WEB_PROVIDER_ERROR')
    expect(error.message).toContain('The web request used endpoint "https://api.deepseek.test/anthropic/v1/messages".')
  })

  it('strict mode flows through search(): a prose-only response throws WEB_PROVIDER_ERROR', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ content: [{ type: 'text', text: 'no search happened' }] })))
    const error = await rejectedWebError(searchProvider(options).search({ query: 'q' }))
    expect(error.code).toBe('WEB_PROVIDER_ERROR')
    expect(error.message).toContain('Search endpoint configuration is separate from chat.')
  })
})

describe('web-search-deepseek plugin registration', () => {
  it('registers the provider into ctx.web (HMR-safe)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, _init: RequestInit = {}) => jsonResponse(searchResponse())))
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { searchProvider: DEEPSEEK_PROVIDER_ID })
    await ctx.plugin(DeepSeekAuth)
    const fiber = await ctx.plugin(deepseekPlugin, { apiKey: 'ds-key' })
    await expect(ctx.web.search({ query: 'q' })).resolves.toMatchObject({ truncated: false })
    await fiber.dispose()
    await expect(ctx.web.search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_CONFIGURED_MISSING' }))
  })

  it('rejects maxTokens: 0 at plugin construction', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { searchProvider: DEEPSEEK_PROVIDER_ID })
    await ctx.plugin(DeepSeekAuth)
    await expect(ctx.plugin(deepseekPlugin, { apiKey: 'ds-key', maxTokens: 0 }))
      .rejects.toThrow(/maxTokens expected number >= 1/)
  })

  it('rejects maxUses: 0 at plugin construction', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { searchProvider: DEEPSEEK_PROVIDER_ID })
    await ctx.plugin(DeepSeekAuth)
    await expect(ctx.plugin(deepseekPlugin, { apiKey: 'ds-key', maxUses: 0 }))
      .rejects.toThrow(/maxUses expected number >= 1/)
  })

  it('rejects a fractional maxUses at plugin construction', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { searchProvider: DEEPSEEK_PROVIDER_ID })
    await ctx.plugin(DeepSeekAuth)
    await expect(ctx.plugin(deepseekPlugin, { apiKey: 'ds-key', maxUses: 1.5 }))
      .rejects.toThrow(/maxUses expected number multiple of 1/)
  })

  it('has no default export (namespace plugin export shape)', () => {
    expect('default' in deepseekPlugin).toBe(false)
  })

  it('survives the real Loader unwrapExports path keeping name/inject/Config', () => {
    // A default export would make `unwrapExports` collapse the namespace and drop `inject`.
    // Drive the real Loader path because hand-built namespace mounting cannot expose that failure.
    const loader = Object.create(Loader.prototype) as Loader
    const unwrapped = loader.unwrapExports(deepseekPlugin) as Record<string, unknown>
    expect(unwrapped).toBe(deepseekPlugin)
    expect(unwrapped.name).toBe('web-search-deepseek')
    expect(unwrapped.inject).toEqual(['web', 'deepseekAuth'])
    expect(typeof unwrapped.apply).toBe('function')
  })

  it('boots over ctx.web through the unwrapped module without an inject error', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, _init: RequestInit = {}) => jsonResponse(searchResponse())))
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { searchProvider: DEEPSEEK_PROVIDER_ID })
    const loader = Object.create(Loader.prototype) as Loader
    const unwrapped = loader.unwrapExports(deepseekPlugin) as Parameters<Context['plugin']>[0]
    // A collapsed export shape (dropped inject) would throw "without inject" here.
    await ctx.plugin(DeepSeekAuth)
    const fiber = await ctx.plugin(unwrapped, { apiKey: 'ds-key' })
    await expect(ctx.web.search({ query: 'q' })).resolves.toMatchObject({ truncated: false })
    await fiber.dispose()
  })

  it('falls back to the env key and defaults when config omits them', async () => {
    const prev = process.env.DEEPSEEK_API_KEY
    process.env.DEEPSEEK_API_KEY = 'env-key'
    try {
      const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init: RequestInit = {}) => jsonResponse(searchResponse()))
      vi.stubGlobal('fetch', fetchMock)
      const ctx = new Context()
      await ctx.plugin(WebRuntime, { searchProvider: DEEPSEEK_PROVIDER_ID })
      await ctx.plugin(DeepSeekAuth)
      deepseekPlugin.apply(ctx, deepseekPlugin.Config({}))
      await ctx.web.search({ query: 'q' })
      const [url, init = {}] = fetchMock.mock.calls[0]!
      expect(url).toBe('https://api.deepseek.com/anthropic/v1/messages')
      expect((init.headers as Record<string, string>)['x-api-key']).toBe('env-key')
      expect(JSON.parse(init.body as string)).toMatchObject({ model: 'deepseek-v4-flash' })
      await ctx.fiber.dispose()
    } finally {
      if (prev === undefined) delete process.env.DEEPSEEK_API_KEY
      else process.env.DEEPSEEK_API_KEY = prev
    }
  })

  it('resolves the credential for each search so a stored or rotated key needs no restart', async () => {
    const previous = process.env.DEEPSEEK_API_KEY
    delete process.env.DEEPSEEK_API_KEY
    const dir = await mkdtemp(join(tmpdir(), 'dsh-web-search-credentials-'))
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(searchResponse()))
    vi.stubGlobal('fetch', fetchMock)
    const ctx = new Context()
    try {
      await ctx.plugin(WebRuntime, { searchProvider: DEEPSEEK_PROVIDER_ID })
      await ctx.plugin(LocalCredentialProvider, { path: join(dir, '.credentials.yaml'), watch: false })
      await ctx.plugin(DeepSeekAuth)
      await ctx.plugin(deepseekPlugin, { baseURL: 'https://api.deepseek.test/anthropic/v1' })

      await expect(ctx.web.search({ query: 'missing' }))
        .rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_CREDENTIAL_MISSING' }))

      const ref = credentialRef('DEEPSEEK_API_KEY')
      await ctx.credentials.set(ref, 'stored-key')
      await ctx.web.search({ query: 'stored' })
      await ctx.credentials.set(ref, 'rotated-key')
      await ctx.web.search({ query: 'rotated' })

      const headers = fetchMock.mock.calls.map(([, init]) => (init as RequestInit).headers as Record<string, string>)
      expect(headers.map(value => value['x-api-key'])).toEqual(['stored-key', 'rotated-key'])
    } finally {
      await ctx.fiber.dispose()
      await rm(dir, { recursive: true, force: true })
      if (previous === undefined) delete process.env.DEEPSEEK_API_KEY
      else process.env.DEEPSEEK_API_KEY = previous
    }
  })

  it('reports an actionable credential error when neither config nor env supplies a key', async () => {
    const prev = process.env.DEEPSEEK_API_KEY
    delete process.env.DEEPSEEK_API_KEY
    try {
      const ctx = new Context()
      await ctx.plugin(WebRuntime, { searchProvider: DEEPSEEK_PROVIDER_ID })
      await ctx.plugin(DeepSeekAuth)
      await ctx.plugin(deepseekPlugin, {})
      let caught: unknown
      try {
        await ctx.web.search({ query: 'q' })
      } catch (error: unknown) {
        caught = error
      }
      expect(caught).toMatchObject({ code: 'WEB_PROVIDER_CREDENTIAL_MISSING' })
      if (!(caught instanceof Error)) throw new Error('search did not throw an Error')
      expect(caught.message).toMatch(/store it through the credentials service.*Models page/s)
    } finally {
      if (prev !== undefined) process.env.DEEPSEEK_API_KEY = prev
    }
  })
})

describe('web-search-deepseek account route selection', () => {
  /**
   * Mount the provider with a signed-in account and run one search inside an
   * initiator whose latest request context names `provider`.
   * @param provider - route recorded by the initiating Session's request context; undefined runs the
   *   search without an initiator while a Session on the account route exists.
   * @param routeBaseURL - base URL of the mounted account route, whose origin receives the account sign-in.
   * @returns the headers the search sent and the URLs the account was asked about.
   */
  async function searchAs(
    provider: string | undefined, routeBaseURL = ACCOUNT_ROUTE_BASE,
  ): Promise<{ headers: Record<string, string>; asked: string[] }> {
    const fetchMock = vi.fn(async (_input: string, _init?: RequestInit) => jsonResponse(searchResponse()))
    vi.stubGlobal('fetch', fetchMock)
    const asked: string[] = []
    const ctx = new Context()
    try {
      await ctx.plugin(SessionStore)
      await ctx.plugin(PersistedSessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(WebRuntime, { searchProvider: DEEPSEEK_PROVIDER_ID })
      await ctx.plugin(LlmRuntime)
      await ctx.plugin(DeepSeekAuth)
      await ctx.plugin(AccountRoute, { baseURL: routeBaseURL })
      ctx.provide('deepseekAccount', accountStub({ token: (url) => { asked.push(url); return 'account-token' } }))
      await ctx.plugin(deepseekPlugin, { apiKey: 'ds-key' })
      const session = await createLiveSession(ctx, { id: brandString<SessionId>(`web-search-account-${provider ?? 'none'}`) })
      session.append('turn/start', { turn: 1 })
      session.append('request/context', { provider: provider ?? 'deepseek-account', model: 'deepseek-v4-flash' })
      const agent = { session } as Agent
      const search = () => ctx.web.search({ query: 'q' })
      await (provider === undefined ? search() : ctx.agents.withInitiator(agent, search))
      const [, init] = fetchMock.mock.calls[0] ?? []
      return { headers: (init?.headers ?? {}) as Record<string, string>, asked }
    } finally {
      await ctx.fiber.dispose()
    }
  }

  it('authenticates with the account token when the initiating Session uses the account route', async () => {
    const { headers, asked } = await searchAs('deepseek-account')
    expect(asked).toEqual(['https://api.deepseek.com/anthropic/v1/messages'])
    expect(headers['x-dsh-auth-token']).toBe('account-token')
    expect(headers).not.toHaveProperty('x-api-key')
  })

  it('sends the API key when the account route serves another origin, without asking the account', async () => {
    // The stand-in account releases its token for every destination, so only the origin comparison withholds it.
    const { headers, asked } = await searchAs('deepseek-account', 'https://other-deployment.test/anthropic')
    expect(asked).toEqual([])
    expect(headers['x-api-key']).toBe('ds-key')
    expect(headers).not.toHaveProperty('x-dsh-auth-token')
  })

  it('keeps a sign-in that replaced the sent token before its late 401', async () => {
    let current = 'old-token'
    const rejectToken = vi.fn(async (token: string) => { if (token === current) current = '' })
    vi.stubGlobal('fetch', vi.fn(async () => {
      current = 'new-token'
      return jsonResponse({ error: 'invalid token' }, { status: 401 })
    }))
    const ctx = new Context()
    try {
      await ctx.plugin(SessionStore)
      await ctx.plugin(PersistedSessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(WebRuntime, { searchProvider: DEEPSEEK_PROVIDER_ID })
      await ctx.plugin(LlmRuntime)
      await ctx.plugin(DeepSeekAuth)
      await ctx.plugin(AccountRoute, { baseURL: ACCOUNT_ROUTE_BASE })
      ctx.provide('deepseekAccount', accountStub({ token: () => current, reject: rejectToken }))
      await ctx.plugin(deepseekPlugin, { apiKey: 'ds-key' })
      const session = await createLiveSession(ctx, { id: brandString<SessionId>('web-search-account-late-401') })
      session.append('turn/start', { turn: 1 })
      session.append('request/context', { provider: 'deepseek-account', model: 'deepseek-v4-flash' })
      const error = await rejectedWebError(ctx.agents.withInitiator({ session } as Agent, () => ctx.web.search({ query: 'q' })))
      expect(error.message).toContain('HTTP 401')
      expect(rejectToken).toHaveBeenCalledExactlyOnceWith('old-token')
      expect(current).toBe('new-token')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('does not read the API key after the caller cancels during the account read', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    const readKey = vi.fn(async () => ({ value: 'stored-key' }))
    const ctx = new Context()
    try {
      await ctx.plugin(SessionStore)
      await ctx.plugin(PersistedSessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(WebRuntime, { searchProvider: DEEPSEEK_PROVIDER_ID })
      await ctx.plugin(LlmRuntime)
      await ctx.plugin(DeepSeekAuth)
      await ctx.plugin(AccountRoute, { baseURL: ACCOUNT_ROUTE_BASE })
      ctx.provide('credentials', { resolve: readKey } as never)
      ctx.provide('deepseekAccount', accountStub({ token: () => { controller.abort(new Error('caller stopped')); return undefined } }))
      await ctx.plugin(deepseekPlugin)
      const session = await createLiveSession(ctx, { id: brandString<SessionId>('web-search-account-cancelled') })
      session.append('turn/start', { turn: 1 })
      session.append('request/context', { provider: 'deepseek-account', model: 'deepseek-v4-flash' })
      const search = ctx.agents.withInitiator({ session } as Agent, () => ctx.web.search({ query: 'q' }, controller.signal))
      await expect(search).rejects.toMatchObject({ code: 'WEB_ABORTED' })
      expect(readKey).not.toHaveBeenCalled()
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it.each(['deepseek-official', undefined])('keeps API-key authentication for route %j, which the account does not bill', async (provider) => {
    const { headers, asked } = await searchAs(provider)
    expect(asked).toEqual([])
    expect(headers['x-api-key']).toBe('ds-key')
    expect(headers).not.toHaveProperty('x-dsh-auth-token')
  })
})

describe('web-search-deepseek search readiness', () => {
  const mounted: Context[] = []
  let savedKey: string | undefined

  beforeEach(() => {
    savedKey = process.env.DEEPSEEK_API_KEY
    delete process.env.DEEPSEEK_API_KEY
  })

  afterEach(async () => {
    await Promise.all(mounted.splice(0).map(ctx => ctx.fiber.dispose()))
    if (savedKey === undefined) delete process.env.DEEPSEEK_API_KEY
    else process.env.DEEPSEEK_API_KEY = savedKey
  })

  interface Setup {
    config?: Record<string, unknown>
    account?: DeepSeekAccount
    credentialsDir?: string
  }

  /**
   * An account double applying the account service's token policy: a token is
   * released only for the official inference origin.
   * @param asked - receives every URL the account is asked to authenticate.
   * @returns the account double.
   */
  function officialOriginAccount(asked: string[] = []): DeepSeekAccount {
    return accountStub({ token: (url) => {
      asked.push(url)
      return new URL(url).origin === 'https://api.deepseek.com' ? 'account-token' : undefined
    } })
  }

  /**
   * Mount the web seam with the DeepSeek provider selected for search, beside the DeepSeek authentication service and
   * the account model route that connects the account deployment.
   * @param setup - provider config, account double, and credential store.
   * @returns the composed context.
   */
  async function compose(setup: Setup = {}): Promise<Context> {
    const ctx = new Context()
    mounted.push(ctx)
    await ctx.plugin(WebRuntime, { searchProvider: DEEPSEEK_PROVIDER_ID })
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(DeepSeekAuth)
    await ctx.plugin(AccountRoute, { baseURL: ACCOUNT_ROUTE_BASE })
    if (setup.credentialsDir !== undefined) {
      await ctx.plugin(LocalCredentialProvider, { path: join(setup.credentialsDir, '.credentials.yaml'), watch: false })
    }
    if (setup.account !== undefined) ctx.provide('deepseekAccount', setup.account)
    await ctx.plugin(deepseekPlugin, setup.config ?? {})
    return ctx
  }

  it('is not ready on an API-key route without a search key', async () => {
    const ctx = await compose()
    expect(await ctx.web.searchReady('deepseek-official')).toBe(false)
  })

  it('becomes ready once a search key is stored', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-web-search-ready-'))
    try {
      const ctx = await compose({ credentialsDir: dir })
      expect(await ctx.web.searchReady('deepseek-official')).toBe(false)
      await ctx.credentials.set(credentialRef('DEEPSEEK_API_KEY'), 'stored-key')
      expect(await ctx.web.searchReady('deepseek-official')).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('is ready when the provider config carries a literal key', async () => {
    const ctx = await compose({ config: { apiKey: 'ds-key' } })
    expect(await ctx.web.searchReady('deepseek-official')).toBe(true)
  })

  it('is ready when the launch environment supplies the key', async () => {
    process.env.DEEPSEEK_API_KEY = 'env-key'
    const ctx = await compose()
    expect(await ctx.web.searchReady('deepseek-official')).toBe(true)
  })

  it('is ready on the account route when the account authenticates the search endpoint', async () => {
    const asked: string[] = []
    const ctx = await compose({ account: officialOriginAccount(asked) })
    expect(await ctx.web.searchReady('deepseek-account')).toBe(true)
    expect(asked).toEqual(['https://api.deepseek.com/anthropic/v1/messages'])
  })

  it('asks the account only for the account route', async () => {
    const asked: string[] = []
    const ctx = await compose({ account: officialOriginAccount(asked) })
    expect(await ctx.web.searchReady('deepseek-official')).toBe(false)
    expect(await ctx.web.searchReady(undefined)).toBe(false)
    expect(asked).toEqual([])
  })

  it('does not ask the account about a search endpoint at another origin than the account route\'s base URL', async () => {
    const asked: string[] = []
    // The stand-in account releases its token for every destination, so only the origin comparison withholds it.
    const account = accountStub({ token: (url) => { asked.push(url); return 'account-token' } })
    const ctx = await compose({ config: { baseURL: 'https://gateway.test/anthropic/v1' }, account })
    expect(await ctx.web.searchReady('deepseek-account')).toBe(false)
    expect(asked).toEqual([])
  })

  it.each<[string, Setup]>([
    ['a search endpoint outside the account origin', { config: { baseURL: 'https://gateway.test/anthropic/v1' }, account: officialOriginAccount() }],
    ['a signed-out account', { account: accountStub({ token: () => undefined }) }],
    ['an unreadable account grant', { account: accountStub({ token: () => Promise.reject(new Error('unreadable grant')) }) }],
    ['no account service', {}],
  ])('is not ready on the account route with %s and no search key', async (_label, setup) => {
    const ctx = await compose(setup)
    expect(await ctx.web.searchReady('deepseek-account')).toBe(false)
  })

  it.each<[string, Record<string, unknown>, Record<string, string>, boolean]>([
    ['the DeepSeek key', {}, { DEEPSEEK_API_KEY: 'env-key' }, true],
    ['a literal key', { apiKey: 'ds-key' }, {}, true],
    ['no key', {}, {}, false],
  ])('answers for a model request on another provider route with %s, as on any route', async (_label, config, env, expected) => {
    const saved = Object.fromEntries(Object.keys(env).map(name => [name, process.env[name]]))
    Object.assign(process.env, env)
    try {
      const ctx = await compose({ config })
      expect(await ctx.web.searchReady('openai')).toBe(expected)
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) Reflect.deleteProperty(process.env, name)
        else process.env[name] = value
      }
    }
  })

  it('is ready without a model route when a search key exists', async () => {
    process.env.DEEPSEEK_API_KEY = 'env-key'
    const ctx = await compose()
    expect(await ctx.web.searchReady(undefined)).toBe(true)
  })

  it('is not ready when the credential store cannot be read', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-web-search-store-'))
    try {
      const ctx = await compose({ credentialsDir: dir })
      await ctx.credentials.set(credentialRef('DEEPSEEK_API_KEY'), 'stored-key')
      vi.spyOn(ctx.credentials, 'describe').mockRejectedValue(new Error('credential store unreadable'))
      expect(await ctx.web.searchReady('deepseek-official')).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it.each<[string, () => { baseURL: string }, string]>([
    ['settings do not resolve', () => { throw new Error('route settings do not resolve') }, 'route settings do not resolve'],
    ['base URL does not parse', () => ({ baseURL: 'not a url' }), 'Invalid URL'],
  ])('is not ready and fails the search when the initiating route\'s %s, despite a literal key', async (_fault, accountRoute, diagnostic) => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init: RequestInit = {}) => jsonResponse(searchResponse()))
    vi.stubGlobal('fetch', fetchMock)
    const ctx = new Context()
    mounted.push(ctx)
    await ctx.plugin(WebRuntime, { searchProvider: DEEPSEEK_PROVIDER_ID })
    await ctx.plugin(DeepSeekAuth)
    // The account route plugin connects its settings this way; here they fail as broken route settings do.
    ctx.effect(() => ctx.deepseekAuth.connect('account', 'deepseek-account', accountRoute))
    await ctx.plugin(deepseekPlugin, { apiKey: 'ds-key' })
    expect(await ctx.web.searchReady('deepseek-account')).toBe(false)
    expect(await ctx.web.searchReady(undefined)).toBe(true)
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('web-search-unresolved-route') })
    session.append('turn/start', { turn: 1 })
    session.append('request/context', { provider: 'deepseek-account', model: 'deepseek-v4-flash' })
    const failure = await rejectedWebError(ctx.agents.withInitiator({ session } as Agent, () => ctx.web.search({ query: 'q' })))
    expect(failure.code).toBe('WEB_PROVIDER_ERROR')
    expect(failure.message).toContain(diagnostic)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each<[string, Setup, string | undefined]>([
    ['a literal key', { config: { apiKey: 'ds-key' } }, undefined],
    ['a launch environment key', {}, 'env-key'],
  ])('is not ready on the account route when the account grant cannot be read, even with %s', async (_label, setup, envKey) => {
    if (envKey !== undefined) process.env.DEEPSEEK_API_KEY = envKey
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init: RequestInit = {}) => jsonResponse(searchResponse()))
    vi.stubGlobal('fetch', fetchMock)
    const ctx = await compose({ ...setup, account: accountStub({ token: () => Promise.reject(new Error('account storage unreadable')) }) })
    expect(await ctx.web.searchReady('deepseek-account')).toBe(false)
    // A search on that route reads the same grant before any key and fails instead of trying the key.
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('web-search-unreadable-grant') })
    session.append('turn/start', { turn: 1 })
    session.append('request/context', { provider: 'deepseek-account', model: 'deepseek-v4-flash' })
    const failure = await rejectedWebError(ctx.agents.withInitiator({ session } as Agent, () => ctx.web.search({ query: 'q' })))
    expect(failure.code).toBe('WEB_PROVIDER_ERROR')
    expect(failure.message).toContain('account storage unreadable')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('web-search-deepseek on any model route', () => {
  /**
   * Run one search for a Session whose latest model request used `route`.
   * @param route - provider route the Session's request context records.
   * @param config - provider config; without it the search uses `DEEPSEEK_API_KEY`, here set to `env-key`.
   * @returns the fetch mock with the search result or its rejection.
   */
  async function searchOn(route: string, config: Record<string, unknown> = {}) {
    const fetchMock = vi.fn(async (_input: string, _init?: RequestInit) => jsonResponse(searchResponse()))
    vi.stubGlobal('fetch', fetchMock)
    const savedKey = process.env.DEEPSEEK_API_KEY
    process.env.DEEPSEEK_API_KEY = 'env-key'
    const ctx = new Context()
    try {
      await ctx.plugin(SessionStore)
      await ctx.plugin(PersistedSessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(WebRuntime, { searchProvider: DEEPSEEK_PROVIDER_ID })
      await ctx.plugin(DeepSeekAuth)
      await ctx.plugin(deepseekPlugin, config)
      const session = await createLiveSession(ctx, { id: brandString<SessionId>(`web-search-route-${route}`) })
      session.append('turn/start', { turn: 1 })
      session.append('request/context', { provider: route, model: 'gpt-5' })
      const search = ctx.agents.withInitiator({ session } as Agent, () => ctx.web.search({ query: 'q' }))
      const outcome: { result?: WebSearchResult; error?: unknown } = await search.then(
        result => ({ result }), (error: unknown) => ({ error }))
      return { fetchMock, ...outcome }
    } finally {
      await ctx.fiber.dispose()
      if (savedKey === undefined) Reflect.deleteProperty(process.env, 'DEEPSEEK_API_KEY')
      else process.env.DEEPSEEK_API_KEY = savedKey
    }
  }

  it.each<[string, Record<string, unknown>, string]>([
    ['the DeepSeek key', {}, 'env-key'],
    ['a literal key', { apiKey: 'search-key' }, 'search-key'],
  ])('searches with %s for a conversation on another provider route', async (_label, config, key) => {
    const { fetchMock, result } = await searchOn('openai', config)
    expect(result).toMatchObject({ truncated: false })
    const [, init] = fetchMock.mock.calls[0] ?? []
    expect((init?.headers as Record<string, string>)['x-api-key']).toBe(key)
  })
})
