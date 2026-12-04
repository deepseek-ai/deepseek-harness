import { createServer } from 'node:http'
import { once } from 'node:events'
import { expect, it } from 'vitest'
import { Config } from '../src/config.ts'
import { requestConfiguration } from '../src/request.ts'

it('uses real HTTP, bounds a stalled body and never follows a redirect', async () => {
  const seen: string[] = []
  const server = createServer((req, res) => {
    seen.push(req.url ?? '')
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/valid' }); res.end()
    } else if (req.url === '/stalled') {
      res.writeHead(200, { 'content-type': 'application/yaml' }); res.write('schema_version: 1\n')
    } else {
      res.end('schema_version: 1\nrevision: real-http\nfeatures: {}\n')
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected TCP server address')
  const base = `http://127.0.0.1:${address.port}`
  const request = (path: string, timeoutMs = 10_000) =>
    requestConfiguration(Config({ endpoint: base + path, timeoutMs }), new AbortController().signal)
  try {
    expect(await request('/valid')).toMatchObject({ kind: 'success', configuration: { revision: 'real-http' } })
    expect(await request('/redirect')).toEqual({ kind: 'failure', reason: 'http', status: 302 })
    expect(seen.filter(path => path === '/valid')).toHaveLength(1)
    expect(await request('/stalled', 1000)).toEqual({ kind: 'failure', reason: 'timeout' })
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error)
        else resolve()
      })
    })
  }
})
