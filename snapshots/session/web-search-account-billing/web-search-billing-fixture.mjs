/**
 * Signed-in DeepSeek account source and Search API endpoint for the billing snapshots. The account releases one fixed
 * token, and the endpoint answers only a request that carries that token and no API key. With the plugin config
 * `signOutDuringSearch: true`, the account signs out when that request arrives and the endpoint leaves it unanswered.
 */
import { applyLoopbackServerEffect } from '../loopback-fixture-server.mjs'

/** Search endpoint under the default account route origin, routed to the current loopback listener. */
const RECORDED_ENDPOINT = 'https://api.deepseek.com/v1/tools/search'

/** Token the stand-in account releases. */
const ACCOUNT_TOKEN = 'snapshot-account-token'

/** Cordis plugin name. */
export const name = 'web-search-billing-fixture'

/** The authentication service the account stand-in registers its source with. */
export const inject = ['deepseekAuth']

function requestUrl(input) {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  if (input instanceof Request) return input.url
  return undefined
}

function transportInput(input, transportEndpoint) {
  const url = requestUrl(input)
  if (url === RECORDED_ENDPOINT) {
    return input instanceof Request ? new Request(transportEndpoint, input) : transportEndpoint
  }
  if (url !== undefined && url.startsWith('https://api.deepseek.com/')) {
    throw new Error(`web-search-billing-fixture: unexpected DeepSeek request: ${url}`)
  }
  return input
}

/** Register the signed-in account source and start the Search endpoint; both end with the plugin fiber. */
export async function apply(ctx, config) {
  const signedOut = new AbortController()
  ctx.effect(() => ctx.deepseekAuth.registerSource({
    kind: 'account',
    deployments: {},
    resolve: async ({ endpoint }) => endpoint.startsWith('https://api.deepseek.com/')
      ? { headers: { 'x-dsh-auth-token': ACCOUNT_TOKEN }, revoked: signedOut.signal, reject: async () => {} }
      : undefined,
  }), 'web-search-billing-fixture: account source')
  let restoreFetch = () => {}
  await applyLoopbackServerEffect(ctx, {
    label: 'web-search-billing-fixture',
    requestListener: (request, response) => {
      if (request.method === 'POST' && request.url === '/v1/tools/search') {
        if (request.headers['x-dsh-auth-token'] !== ACCOUNT_TOKEN || request.headers.authorization !== undefined) {
          response.writeHead(401, { 'content-type': 'application/json' })
          response.end(JSON.stringify({ error: { message: 'expected only the account token' } }))
          return
        }
        request.resume()
        if (config?.signOutDuringSearch === true) {
          // The sign-out withdraws the credential this request carries, which ends the request on the client side.
          signedOut.abort()
          return
        }
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({
          results: [{
            url: 'https://billing.example.test/guide', title: 'Billing guide', snippet: 'Account billing for web search.',
            summary: 'Web search bills the signed-in account.', date: null,
          }],
        }))
        return
      }
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('not found')
    },
    onListening: (address) => {
      const transportEndpoint = `http://127.0.0.1:${String(address.port)}/v1/tools/search`
      const originalFetch = globalThis.fetch
      const fixtureFetch = async (input, init) => originalFetch(transportInput(input, transportEndpoint), init)
      globalThis.fetch = fixtureFetch
      restoreFetch = () => {
        if (globalThis.fetch !== fixtureFetch) {
          throw new Error('web-search-billing-fixture: global fetch owner changed before cleanup')
        }
        globalThis.fetch = originalFetch
      }
    },
    onCleanup: () => restoreFetch(),
  })
}
