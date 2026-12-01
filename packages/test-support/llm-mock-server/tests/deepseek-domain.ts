/** Exercise the model adapter's destination policy against a loopback HTTP fixture. */
import { onTestFinished, vi } from 'vitest'

/**
 * Route a DeepSeek subdomain to this test's server at the fetch call.
 * @param baseURL - loopback server URL, including any API path.
 * @returns the model base URL to configure for this test.
 */
export function mockDeepSeekDomain(baseURL: string): string {
  const local = new URL(baseURL)
  const remote = new URL(baseURL)
  remote.hostname = 'fixture.deepseek.com'
  const original = globalThis.fetch
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.origin !== remote.origin) return original(input, init)
    url.host = local.host
    return original(url, input instanceof Request ? new Request(input, init) : init)
  })
  onTestFinished(() => { spy.mockRestore() })
  return remote.href
}
