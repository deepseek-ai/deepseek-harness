/**
 * Real-SDK probes of an entry without OAuth. The endpoint is hand-written so that each case
 * chooses the JSON-RPC request that receives HTTP 401 or 403.
 */
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { text } from 'node:stream/consumers'
import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished } from 'vitest'
import { Config } from '../src/index.ts'
import { probeServer } from '../src/probe.ts'

interface Reply { status: number; result?: unknown }

const unauthorized: Reply = { status: 401 }

/** Start an endpoint that answers each JSON-RPC method as `reply` says; a GET carries no method. */
async function endpoint(reply: (method: string | undefined) => Reply): Promise<{ config: Config; methods: Array<string | undefined> }> {
  const methods: Array<string | undefined> = []
  const answer = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const body = await text(request)
    const message = (body === '' ? {} : JSON.parse(body)) as { method?: string; id?: unknown }
    methods.push(message.method)
    const { status, result } = reply(message.method)
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(result === undefined ? '{"error":"fixture"}' : JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
  }
  const server = createServer((request, response) => {
    answer(request, response).catch((error: unknown) => { response.writeHead(500).end(String(error)) })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  onTestFinished(async () => {
    const closed = once(server, 'close')
    server.closeAllConnections()
    server.close()
    await closed
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('probe fixture has no TCP address')
  return {
    methods,
    config: Config({
      transport: 'streamable-http', serverName: 'probe', url: `http://127.0.0.1:${String(address.port)}/mcp`, headers: {},
      toolCallTimeoutMs: 60_000, startupTimeoutMs: 30_000, failOnStartupError: false,
    }),
  }
}

/** A server that predates version negotiation and accepts the handshake from anyone. */
function openHandshake(method: string | undefined): Reply | undefined {
  if (method === 'server/discover') return { status: 404 }
  if (method === 'initialize') {
    return { status: 200, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1.0.0' } } }
  }
  return method === 'notifications/initialized' ? { status: 202 } : undefined
}

it('reports a 401 to the version-negotiation request as authorization required', async () => {
  const { config, methods } = await endpoint(() => unauthorized)
  const result = await probeServer(new Context(), config)
  expect(result).toMatchObject({ ok: false, stage: 'connect', authorizationRequired: 'rejected', closeConfirmed: true })
  expect(result).toMatchObject({ message: expect.stringContaining('HTTP 401') as string })
  expect(methods).toEqual(['server/discover'])
})

it('reports a 401 to initialize after the negotiation request fell back', async () => {
  const { config, methods } = await endpoint(method => method === 'server/discover' ? { status: 404 } : unauthorized)
  const result = await probeServer(new Context(), config)
  expect(result).toMatchObject({ ok: false, stage: 'connect', authorizationRequired: 'rejected', closeConfirmed: true })
  expect(methods).toEqual(['server/discover', 'initialize'])
})

it('reports a 401 to the tool listing after an accepted handshake', async () => {
  const { config, methods } = await endpoint(method => openHandshake(method) ?? (method === 'tools/list' ? unauthorized : { status: 405 }))
  const result = await probeServer(new Context(), config)
  expect(result).toMatchObject({ ok: false, stage: 'list', authorizationRequired: 'rejected', closeConfirmed: true })
  expect(methods).toContain('tools/list')
})

it('does not report a 403 as authorization required', async () => {
  const { config } = await endpoint(method => openHandshake(method) ?? { status: method === 'tools/list' ? 403 : 405 })
  const result = await probeServer(new Context(), config)
  expect(result).toMatchObject({ ok: false, stage: 'list', closeConfirmed: true })
  expect(result).not.toHaveProperty('authorizationRequired')
})
