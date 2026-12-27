/** A local DeepSeek endpoint for the two streaming protocols used by published DSH releases. */
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { text } from 'node:stream/consumers'
import { z } from 'zod'
import { messagesResponse } from '../profiles/sdk/fixtures/messages-response.ts'

const requestSchema = z.object({
  model: z.string(),
  messages: z.array(z.looseObject({ role: z.string(), content: z.unknown() })),
  tools: z.array(z.record(z.string(), z.unknown())).optional(),
})

/** Provider input observed after DSH builds the conversation. */
export type Request = z.infer<typeof requestSchema>

/** Scripted call to a tool implemented by the installed DSH profile. */
export interface Call { name: string; input: Record<string, unknown> }

/** A model answer, an executable call or a deliberate protocol failure. */
export type Reply = string | Call | { status: number }

function completion(model: string, reply: string | Call, id: string): string {
  const delta = typeof reply === 'string'
    ? { content: reply }
    : { tool_calls: [{ index: 0, id, type: 'function', function: { name: reply.name, arguments: JSON.stringify(reply.input) } }] }
  const chunks = [
    { delta: { role: 'assistant', ...delta }, finish_reason: null },
    { delta: {}, finish_reason: typeof reply === 'string' ? 'stop' : 'tool_calls' },
  ]
  return chunks.map(chunk => 'data: ' + JSON.stringify({
    id, model, created: 1, object: 'chat.completion.chunk', choices: [{ index: 0, ...chunk }],
  }) + '\n\n').join('') + 'data: [DONE]\n\n'
}

function stream(path: string, model: string, reply: string | Call, id: string): string {
  if (path.endsWith('/chat/completions')) return completion(model, reply, id)
  if (path.endsWith('/messages')) {
    if (typeof reply === 'string') return messagesResponse({ type: 'text', text: reply }, 'end_turn')
    return messagesResponse({ type: 'tool_use', id, ...reply }, 'tool_use')
  }
  throw new Error(`Unexpected model route ${path}`)
}

/**
 * Bind a private loopback listener before starting the CLI. Handler failures are
 * reported to the test even when the client retries or accepts the error body.
 * @param respond - one synchronous reply per accepted model request, indexed from zero.
 * @returns The endpoint, captured requests and a close operation that waits for teardown.
 */
export async function startModel(respond: (request: Request, index: number) => Reply) {
  const requests: Request[] = []
  const failures: unknown[] = []
  async function answer(incoming: IncomingMessage, response: ServerResponse) {
    if (incoming.method !== 'POST') {
      response.writeHead(404).end()
      return
    }
    if (incoming.url?.endsWith('/files')) {
      incoming.resume()
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        id: 'file-reef-marker', type: 'file', size_bytes: 69, created_at: new Date().toISOString(),
        filename: 'red.png', mime_type: 'image/png',
      }))
      return
    }
    if (incoming.url === '/v1/tools/search' || incoming.url === '/v1/tools/fetch') {
      incoming.resume()
      const page = { url: 'https://example.com/south', title: 'Reef survey', snippet: 'South area', date: null }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify(incoming.url.endsWith('/search') ? { results: [page] } : { content: 'South area' }))
      return
    }
    const request = requestSchema.parse(JSON.parse(await text(incoming)))
    const index = requests.push(request) - 1
    const reply = respond(request, index)
    if (typeof reply !== 'string' && 'status' in reply) {
      response.writeHead(reply.status, { 'content-type': 'application/json' })
      const error = reply.status === 400
        ? { type: 'invalid_request_error', code: 'context_length_exceeded', message: 'Input exceeds the model context window' }
        : { type: 'overloaded_error', message: 'Scripted provider failure' }
      response.end(JSON.stringify({ error }))
      return
    }
    const body = stream(incoming.url ?? '', request.model, reply, `call_${randomUUID()}`)
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(body)
  }
  const server = createServer((incoming, response) => {
    void answer(incoming, response).catch((error: unknown) => {
      failures.push(error)
      response.writeHead(400).end()
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Expected a loopback TCP port')
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    async close() {
      const closed = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await closed
      if (failures.length) throw new AggregateError(failures, 'The scripted provider rejected a request')
    },
  }
}
