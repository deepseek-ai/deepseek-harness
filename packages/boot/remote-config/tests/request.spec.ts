import { afterEach, expect, it, vi } from 'vitest'
import { Config } from '../src/config.ts'
import { requestConfiguration } from '../src/request.ts'

const good = 'schema_version: 1\nrevision: test\nfeatures:\n  recommended_update_channel: develop\n  auto_enable_experimental_plugins: true\n'
const config = Config({})
afterEach(() => vi.unstubAllGlobals())
it('validates YAML and removes unknown fields', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(good + 'future: ignored\n')))
  expect(await requestConfiguration(config, new AbortController().signal)).toEqual({ kind: 'success', configuration: {
    schema_version: 1, revision: 'test', features: { recommended_update_channel: 'develop', auto_enable_experimental_plugins: true },
  } })
  expect(fetch).toHaveBeenCalledWith(config.endpoint, expect.objectContaining({ redirect: 'manual', credentials: 'omit' }))
})
it.each([
  [302, '', 'http'], [503, '', 'http'], [200, 'a: [', 'yaml'],
  [200, good.replace('schema_version: 1', 'schema_version: 2'), 'version'],
  [200, good.replace('develop', 'banana'), 'fields'], [200, '<html>login</html>', 'fields'],
])('rejects status %i and invalid content', async (status, body, reason) => {
  vi.stubGlobal('fetch', async () => new Response(body, { status }))
  expect(await requestConfiguration(config, new AbortController().signal)).toMatchObject({ kind: 'failure', reason })
})
it('enforces decoded byte limits including multibyte data', async () => {
  vi.stubGlobal('fetch', async () => new Response(good + '# 中文'))
  expect(await requestConfiguration({ ...config, maxResponseBytes: Buffer.byteLength(good) + 3 }, new AbortController().signal))
    .toEqual({ kind: 'failure', reason: 'too-large' })
})
it('does not start a request after disposal', async () => {
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher)
  expect(await requestConfiguration(config, AbortSignal.abort())).toEqual({ kind: 'cancelled' })
  expect(fetcher).not.toHaveBeenCalled()
})
it('classifies connection failures', async () => {
  vi.stubGlobal('fetch', async () => { throw new Error('private URL') })
  expect(await requestConfiguration(config, new AbortController().signal)).toEqual({ kind: 'failure', reason: 'network' })
})
it('rejects a missing body', async () => {
  vi.stubGlobal('fetch', async () => new Response(null))
  expect(await requestConfiguration(config, new AbortController().signal)).toEqual({ kind: 'failure', reason: 'fields' })
})
it.each(['timeout', 'cancelled'])('terminates a pending response on %s', async (mode) => {
  vi.useFakeTimers()
  const lifetime = new AbortController()
  vi.stubGlobal('fetch', (_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init.signal!.addEventListener('abort', () =>{  reject(new Error('cancelled')) }, { once: true })
  }))
  try {
    const pending = requestConfiguration(config, lifetime.signal)
    if (mode === 'timeout') await vi.advanceTimersByTimeAsync(config.timeoutMs)
    else lifetime.abort()
    expect(await pending).toEqual(mode === 'timeout' ? { kind: 'failure', reason: 'timeout' } : { kind: 'cancelled' })
  } finally { vi.useRealTimers() }
})
it.each(['file:///tmp/config', 'https://user:secret@example.com/config', 'https://example.com/#fragment'])('rejects an invalid endpoint %s', (endpoint) => {
  expect(() => Config({ endpoint })).toThrow()
})
it.each([{ retryIntervalsMs: [] }, { timeoutMs: 0 }, { refreshIntervalMs: 2 ** 31 }, { jitterRatio: 1 }])('rejects invalid scheduling configuration', (value) => {
  expect(() => Config(value)).toThrow()
})

it('sends the current account digest and home UUID only to the fixed endpoint', async () => {
  const headers: Headers[] = []
  vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
    headers.push(new Headers(init.headers))
    return Promise.resolve(new Response(good))
  })
  const anonymousId = vi.fn(() => 'home-id')
  const userId = vi.fn<() => Promise<string | undefined>>().mockResolvedValueOnce('abc')
    .mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('account unavailable')).mockResolvedValue('abc')
  const signal = new AbortController().signal
  const readers = { anonymousId, userId }
  const read = (endpoint: string) => requestConfiguration({ ...config, endpoint }, signal, readers)
  for (const endpoint of [config.endpoint, config.endpoint, config.endpoint, config.endpoint + '?test=1', 'https://other.test/config']) {
    expect((await read(endpoint)).kind).toBe('success')
  }
  anonymousId.mockImplementationOnce(() => { throw new Error('storage unavailable') })
  await read(config.endpoint)
  expect(headers.map(h => h.get('X-Harness-Anonymous-User-Id'))).toEqual(['home-id', 'home-id', 'home-id', null, null, null])
  const digest = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  expect(headers.map(h => h.get('X-Harness-User-Hash'))).toEqual([digest, null, null, null, null, digest])
  expect(userId).toHaveBeenCalledTimes(4)
  expect(anonymousId).toHaveBeenCalledTimes(4)
})

it('cancels a pending identity read before sending a request', async () => {
  const lifetime = new AbortController()
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  const pending = requestConfiguration(config, lifetime.signal, {
    anonymousId: () => 'home-id', userId: () => new Promise(() => {}),
  })
  lifetime.abort()
  await expect(pending).resolves.toEqual({ kind: 'cancelled' })
  expect(fetcher).not.toHaveBeenCalled()
})
