/** Exercise the credentialed test's loopback server with synthetic Chat Completions. */
import { expect, it, onTestFinished, vi } from 'vitest'
import { startDeepSeekResponsesBridge } from './deepseek-responses-bridge.ts'

const nonce = 'DSH_CODEX_DEEPSEEK_fixture'

async function fixture() {
  const upstream = vi.fn<typeof fetch>()
  const bridge = await startDeepSeekResponsesBridge(nonce, upstream)
  onTestFinished(() => bridge.close())
  const request = () => fetch(`${bridge.baseUrl}/responses`, {
    method: 'POST',
    headers: { authorization: 'Bearer fixture-key', 'content-type': 'application/json' },
    body: JSON.stringify({ input: [{ content: [{ type: 'input_text', text: `Reply with ${nonce}` }] }] }),
  })
  return { upstream, bridge, request }
}

it('reserves the token budget for the answer and forwards the upstream text unchanged', async () => {
  const { upstream, bridge, request } = await fixture()
  upstream.mockResolvedValue(Response.json({
    choices: [{ finish_reason: 'stop', message: { content: 'different answer' } }],
  }))
  const response = await request()
  expect(response.status).toBe(200)
  expect(await response.text()).toContain('"delta":"different answer"')
  expect(bridge.completedRequests).toBe(1)
  expect(bridge.failure).toBeUndefined()
  const [, init] = upstream.mock.calls[0]!
  if (typeof init?.body !== 'string') throw new Error('Expected a JSON Chat Completions request body')
  expect(JSON.parse(init.body)).toMatchObject({
    thinking: { type: 'disabled' }, max_tokens: 64,
  })
})

it.each([
  ['length', 'DSH_CO', 'DeepSeek bridge upstream hit the token limit (finish_reason=length)'],
  ['length', '', 'DeepSeek bridge upstream hit the token limit (finish_reason=length)'],
  ['stop', '   ', 'DeepSeek bridge upstream returned no text'],
  ['private-value', nonce, 'DeepSeek bridge upstream did not report finish_reason=stop'],
  [undefined, nonce, 'DeepSeek bridge upstream did not report finish_reason=stop'],
])('rejects finish_reason=%s with content %j and preserves the first failure on retry', async (reason, content, failure) => {
  const { upstream, bridge, request } = await fixture()
  upstream.mockResolvedValue(Response.json({
    choices: [{ finish_reason: reason, message: { content } }],
  }))
  const response = await request()
  expect(response.status).toBe(502)
  expect(await response.json()).toEqual({ error: { message: 'DeepSeek bridge request failed' } })
  expect((await request()).status).toBe(409)
  expect(upstream).toHaveBeenCalledTimes(1)
  expect(bridge.completedRequests).toBe(0)
  expect(bridge.failure).toBe(failure)
})

it('retains only the upstream HTTP status when a request fails', async () => {
  const { upstream, bridge, request } = await fixture()
  upstream.mockResolvedValue(new Response('private message', { status: 429 }))
  const response = await request()
  expect(response.status).toBe(502)
  expect(bridge.failure).toBe('DeepSeek bridge upstream returned HTTP 429')
})

it('keeps transport error details out of the response and assertion', async () => {
  const { upstream, bridge, request } = await fixture()
  upstream.mockRejectedValue(new Error('private message'))
  const response = await request()
  expect(response.status).toBe(502)
  expect(await response.text()).not.toContain('private message')
  expect(bridge.failure).toBe('DeepSeek bridge request failed')
})
