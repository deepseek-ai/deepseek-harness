/** A local DeepSeek endpoint for the two streaming protocols used by published DSH releases. */
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { arrayBuffer, text } from 'node:stream/consumers'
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
export type Reply = string | Call | Call[] | { status: number }

/** One synthetic search result and its fetchable page. */
export interface WebPage { url: string; title: string; snippet: string; content: string }

function completion(model: string, reply: string | Call | Call[], id: string): string {
  function payload() {
    if (typeof reply === 'string') return { content: reply }
    return { tool_calls: [reply].flat().map((call, index) => ({
      index, id: index ? `${id}_${index}` : id, type: 'function',
      function: { name: call.name, arguments: JSON.stringify(call.input) },
    })) }
  }
  const chunks = [
    { delta: { role: 'assistant', ...payload() }, finish_reason: null },
    { delta: {}, finish_reason: typeof reply === 'string' ? 'stop' : 'tool_calls' },
  ]
  return chunks.map(chunk => 'data: ' + JSON.stringify({
    id, model, created: 1, object: 'chat.completion.chunk', choices: [{ index: 0, ...chunk }],
  }) + '\n\n').join('') + 'data: [DONE]\n\n'
}

function stream(path: string, model: string, reply: string | Call | Call[], id: string): string {
  if (path.endsWith('/chat/completions')) return completion(model, reply, id)
  if (path.endsWith('/messages')) {
    if (typeof reply === 'string') return messagesResponse({ type: 'text', text: reply }, 'end_turn')
    if (Array.isArray(reply)) {
      return [
        { type: 'message_start', message: { id, model, usage: { input_tokens: 3, output_tokens: 0 } } },
        ...reply.flatMap((call, index) => [
          { type: 'content_block_start', index, content_block: { type: 'tool_use', id: `${id}_${index}`, ...call } },
          { type: 'content_block_stop', index },
        ]),
        { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: reply.length } },
        { type: 'message_stop' },
      ].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
    }
    return messagesResponse({ type: 'tool_use', id, ...reply }, 'tool_use')
  }
  throw new Error(`Unexpected model route ${path}`)
}

/**
 * Bind a private loopback listener before starting the CLI. Handler failures are
 * reported to the test even when the client retries or accepts the error body.
 * @param scripted - only bind a listener for scripted runs.
 * @param respond - one reply per accepted model request.
 * @param page - optional Search and Fetch responses for the web scenario.
 * @param duringTool - stop the writer after dispatch but before a result is delivered when supplied.
 * @returns The endpoint, captured requests and a close operation that waits for teardown.
 */
export async function startIfScripted(
  scripted: boolean, respond: (request: Request) => Reply | Promise<Reply>, page?: WebPage, duringTool?: AbortController,
) {
  if (!scripted) return
  const requests: Request[] = []
  const failures: unknown[] = []
  async function answer(incoming: IncomingMessage, response: ServerResponse) {
    if (incoming.method !== 'POST') {
      response.writeHead(404).end()
      return
    }
    if (incoming.url?.endsWith('/files')) {
      const headers = { 'content-type': incoming.headers['content-type'] ?? '' }
      const file = (await new Response(await arrayBuffer(incoming), { headers }).formData()).get('file')
      if (!(file instanceof File) || file.size === 0) throw new Error('Missing upload data')
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        id: 'file-' + randomUUID(), type: 'file', size_bytes: file.size, created_at: new Date().toISOString(),
        filename: file.name, mime_type: file.type,
      }))
      return
    }
    if (page && (incoming.url === '/v1/tools/search' || incoming.url === '/v1/tools/fetch')) {
      const body = JSON.parse(await text(incoming)) as Record<string, unknown>
      if (duringTool) {
        duringTool.abort()
        return
      }
      const { content, ...link } = page
      const search = incoming.url === '/v1/tools/search'
      if (!search && body.url !== link.url) throw new Error('No matching page in this scenario')
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify(search ? { results: [{ ...link, date: null }] } : { content }))
      return
    }
    const request = requestSchema.parse(JSON.parse(await text(incoming)))
    if (page && request.tools?.some(tool => tool.type === 'web_search_20250305')) {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ content: [
        { type: 'web_search_tool_result', content: [{ type: 'web_search_result', ...page }] },
        { type: 'text', text: page.content },
      ] }))
      return
    }
    requests.push(request)
    const reply = await respond(request)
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
  const pending = new Set<Promise<void>>()
  const server = createServer((incoming, response) => {
    const task = answer(incoming, response).catch((error: unknown) => {
      failures.push(error)
      if (!response.destroyed && !response.headersSent) response.writeHead(400).end()
    })
    pending.add(task)
    void task.then(() => { pending.delete(task) }, (error: unknown) => {
      failures.push(error)
      pending.delete(task)
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Expected a loopback TCP port')
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    async [Symbol.asyncDispose]() {
      const closed = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await closed
      await Promise.allSettled(pending)
      if (failures.length) throw new AggregateError(failures, 'The scripted provider rejected a request')
    },
  }
}
