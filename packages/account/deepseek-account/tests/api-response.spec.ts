/** Parsing the responses of account-authenticated APIs: rejection, the envelope, the size limit, and diagnostics. */
import { afterEach, expect, it, vi } from 'vitest'
import { parseAccountApiResponse } from '@deepseek-ai/dsh-deepseek-account/api-response'

afterEach(() => { vi.restoreAllMocks() })

/** A response in the envelope, optionally padded so its body has exactly `bytes` bytes. */
function answer(data: unknown, init: ResponseInit = {}, bytes?: number): Response {
  const body = JSON.stringify({ code: 0, msg: '', data })
  const padding = bytes === undefined ? '' : ' '.repeat(bytes - Buffer.byteLength(body))
  return new Response(body + padding, { headers: { 'content-type': 'application/json' }, ...init })
}

/** A response that records the URL it answered, as a fetched response does. */
function from(url: string, response: Response): Response {
  Object.defineProperty(response, 'url', { value: url })
  return response
}

it.each([
  [0, { items: [1] }],
  [3, null],
])('returns business code %d with its data, whatever the code', async (bizCode, bizData) => {
  const report = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  expect(await parseAccountApiResponse(answer({ biz_code: bizCode, biz_msg: '', biz_data: bizData }))).toEqual({ rejected: false, bizCode, bizData })
  expect(report).not.toHaveBeenCalled()
})

it.each([
  ['HTTP 401', new Response('{}', { status: 401 })],
  ['code 40003', Response.json({ code: 40003, msg: 'token-detail', data: null })],
])('reports %s as a rejected sign-in', async (_name, response) => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  expect(await parseAccountApiResponse(response)).toEqual({ rejected: true })
})

it.each([
  ['a server error', new Response('{}', { status: 500 }), 'account: network'],
  ['a response without a body', new Response(null, { status: 200 }), 'account: network'],
  ['a body that is no JSON', new Response('<html>private-page</html>'), 'account: protocol'],
  ['a failure code other than 40003', Response.json({ code: 50000, msg: 'private-message', data: null }), 'account: protocol'],
  ['an envelope without a business code', Response.json({ code: 0, data: { biz_data: { secret: 'private-data' } } }), 'account: protocol'],
])('fails for %s and prints no response content', async (_name, response, message) => {
  const report = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  await expect(parseAccountApiResponse(from('https://harness.example.test/api/v0/things?id=private-id', response))).rejects.toThrow(message)
  const printed = JSON.stringify(report.mock.calls)
  expect(printed).toContain('/api/v0/things')
  for (const secret of ['private-page', 'private-message', 'private-data', 'private-id']) expect(printed).not.toContain(secret)
})

it('reads a body of exactly 64 KiB and fails for one byte more', async () => {
  const report = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const data = { biz_code: 0, biz_msg: '', biz_data: null }
  expect(await parseAccountApiResponse(answer(data, {}, 65_536))).toMatchObject({ rejected: false, bizCode: 0 })
  await expect(parseAccountApiResponse(answer(data, {}, 65_537))).rejects.toThrow('account: protocol')
  expect(report).toHaveBeenCalledExactlyOnceWith('[deepseek-account] response rejected', expect.objectContaining({ stage: 'body-limit' }))
})

it('prints no diagnostic for a failure after the caller cancelled, and prints one after a timeout', async () => {
  const report = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const cancelled = AbortSignal.abort()
  await expect(parseAccountApiResponse(new Response('{}', { status: 500 }), cancelled)).rejects.toThrow('account: network')
  expect(await parseAccountApiResponse(new Response('{}', { status: 401 }), cancelled)).toEqual({ rejected: true })
  expect(report).not.toHaveBeenCalled()
  const timedOut = AbortSignal.timeout(1)
  await vi.waitFor(() => { expect(timedOut.aborted).toBe(true) })
  await expect(parseAccountApiResponse(new Response('{}', { status: 500 }), timedOut)).rejects.toThrow('account: network')
  expect(report).toHaveBeenCalledOnce()
})
