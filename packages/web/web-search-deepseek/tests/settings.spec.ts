/** The `web-search-deepseek` settings section layered over the composition entry. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { liveConfig } from '../../../settings/settings/tests/live-config.ts'
import WebRuntime from '@deepseek-ai/dsh-web'
import DeepSeekAuth from '@deepseek-ai/dsh-deepseek-auth'
import * as deepseekPlugin from '@deepseek-ai/dsh-web-search-deepseek'

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

/** The smallest Anthropic-shaped answer the provider accepts — enough to observe the request. */
const ONE_RESULT = {
  content: [
    { type: 'text', text: 'ok' },
    {
      type: 'web_search_tool_result',
      content: [{ type: 'web_search_result', url: 'https://a.test', title: 'A' }],
    },
  ],
}

async function boot() {
  const ctx = new Context()
  await ctx.plugin(WebRuntime, {})
  await ctx.plugin(DeepSeekAuth)
  const live = await liveConfig(ctx, deepseekPlugin, { apiKey: 'ds-key', baseURL: 'https://search.entry.test/v1' })
  return { ctx, live }

}

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * Run one search and answer the endpoint it reached. A fresh `Response` per
 * call because a body can only be read once, and the call history is cleared
 * because repeated `spyOn` returns the same spy.
 * @param ctx - context whose `ctx.web` serves the search.
 * @returns the URL the provider fetched.
 */
async function searchOnce(ctx: Context): Promise<string> {
  const fetchSpy = vi.spyOn(globalThis, 'fetch')
    .mockImplementation(() => Promise.resolve(jsonResponse(ONE_RESULT)))
  fetchSpy.mockClear()
  await ctx.web.search({ query: 'anything' })
  return String((fetchSpy.mock.calls.at(-1)?.[0] as URL | string | undefined) ?? '')
}

describe('web-search-deepseek settings section', () => {
  it('serves a stored endpoint to the next search without re-registering the provider', async () => {
    const bench = await boot()
    expect(await searchOnce(bench.ctx)).toContain('https://search.entry.test/v1')

    await bench.live.update({
      baseURL: 'https://search.stored.test/v1',
    })

    expect(await searchOnce(bench.ctx)).toContain('https://search.stored.test/v1')
    await bench.ctx.fiber.dispose()
  })

  it('lists the provider with its description for the Search menu', async () => {
    const bench = await boot()
    const [listed] = bench.ctx.web.listProviders().search
    expect(listed).toMatchObject({ id: 'deepseek-official' })
    expect(listed).not.toHaveProperty('title')
    expect(listed?.description).toMatchObject({
      en: 'No per-search charge, but every search uses extra model tokens. Does not support image search. Requires a DeepSeek account or API key.',
      zh: '搜索不按次收费，每次搜索都会额外消耗模型 token。不支持图片搜索。需要 DeepSeek 账号或 API Key。',
    })
    await bench.ctx.fiber.dispose()
  })

  it('refuses an image search through the seam and names the provider the user can select', async () => {
    const bench = await boot()
    await expect(bench.ctx.web.searchImages({ query: 'poster' })).rejects.toMatchObject({
      code: 'WEB_IMAGE_SEARCH_UNSUPPORTED',
      message: 'Image search is not available with the selected search provider, DeepSeek server-side search. Guide the user to'
        + ' Plugins > Built-in plugin settings > Web search and fetch, and select DeepSeek Search API under Search. Only the'
        + ' user should change the provider.',
    })
    await bench.ctx.fiber.dispose()
  })
})
