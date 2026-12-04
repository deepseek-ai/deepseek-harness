import { once } from 'node:events'
import { createServer } from 'node:http'
import { installProxyFromEnvironment } from '@deepseek-ai/dsh-http-proxy'
import { expect, it } from 'vitest'
import { Config } from '../src/config.ts'
import { requestConfiguration } from '../src/request.ts'

it('retrieves a remote configuration through the configured HTTP proxy', async () => {
  const endpoint = 'http://remote-config-probe.invalid/config'
  const routes: string[] = []
  const proxy = createServer((request, response) => {
    routes.push(request.url ?? '')
    response.end('schema_version: 1\nrevision: proxy\nfeatures: {}\n')
  })
  proxy.listen(0, '127.0.0.1')
  try {
    await once(proxy, 'listening')
    const address = proxy.address()
    if (!address || typeof address === 'string') throw new Error('Expected TCP proxy address')
    const dispose = await installProxyFromEnvironment({
      get: name => name === 'HTTP_PROXY' ? { value: `http://127.0.0.1:${address.port}` } : undefined,
    }, () => undefined)
    try {
      const result = await requestConfiguration(Config({ endpoint }), new AbortController().signal)
      expect(result).toMatchObject({ kind: 'success', configuration: { revision: 'proxy' } })
      expect(routes).toEqual([endpoint])
    } finally {
      await dispose()
    }
  } finally {
    await new Promise<void>((resolve, reject) => {
      proxy.close((error) => { if (error) reject(error); else resolve() })
    })
  }
})
