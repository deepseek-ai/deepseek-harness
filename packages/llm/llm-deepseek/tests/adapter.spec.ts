/** HTTP lifecycle, routing and optional Cordis services under real composition. */
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { accountStub } from '../../../account/deepseek-account/tests/account-stub.ts'
import type { AnonymousUserId } from '@deepseek-ai/dsh-anonymous-user-id'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, LoggerLevel, Service } from '@deepseek-ai/cordis'
import LocalAttachments from '@deepseek-ai/dsh-attachment-local'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment/types'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import LlmRuntime, { createAssistantMessage, createDeveloperMessage, createSystemMessage, createToolResultMessage, createUserMessage, lastAssistantStreamChunk, LlmError, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Message } from '@deepseek-ai/dsh-llm'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import LocalCredentials from '@deepseek-ai/dsh-credentials-local'
import { profileComposition } from '../../../settings/settings/tests/profile-composition.ts'
import { type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import DeepSeekLlmApiExtensionRegistry from '@deepseek-ai/dsh-deepseek-llm-api-extensions'
import * as SessionLogDeepSeek from '@deepseek-ai/dsh-session-log-deepseek'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { DeepSeekAdapter } from '../src/adapter.ts'
import { object } from '../src/replay.ts'
import { DeepSeekFileStore } from '../src/file-store.ts'
import { resolveAdapterOptions } from '../src/config.ts'
import * as Messages from '@deepseek-ai/dsh-llm-deepseek-api-key'
import * as AccountProvider from '@deepseek-ai/dsh-llm-deepseek-account'
import DeepSeekAuth from '@deepseek-ai/dsh-deepseek-auth'
import { createTestAgent, createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { adapter, assemble, chunks, MODEL, options, prepareExtensions, server, sse, textEvents, user, sourceModuleLoader } from './helpers.ts'

const cleanup: (() => Promise<unknown>)[] = []
afterEach(async () => {
  vi.useRealTimers()
  while (cleanup.length) await cleanup.pop()!()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
async function endpoint(...args: Parameters<typeof server>) {
  const instance = await server(...args)
  cleanup.push(() => instance.close())
  return instance
}
async function context() {
  const home = await mkdtemp(join(tmpdir(), 'dsh-messages-test-'))
  cleanup.push(() => rm(home, { recursive: true, force: true }))
  vi.stubEnv('DSH_HOME', home)
  const ctx = new Context()
  cleanup.push(() => ctx.fiber.dispose())
  return { ctx, home }
}

async function send(agent: Agent, text: string) {
  agent.followup(user(text))
  await agent.whenIdle()
  expect(agent.session.snapshotEvents().at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
}

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'saved-notice': { kind: 'saved-notice' }
  }
}

declare module '@deepseek-ai/dsh-deepseek-llm-api-extensions/types' {
  interface DeepSeekLlmApiHeaderMap {
    'x-deepseek-harness-test-credential': string
  }
}

describe('direct Messages HTTP', () => {
  it('continues through Messages with assistant blocks in saved user history', async () => {
    const http = await endpoint()
    const notice = createUserMessage({ source: { kind: 'saved-notice' }, content: [
      { type: 'text', text: 'Background subagent finished.' },
      { type: 'reasoning', text: 'child reasoning' },
      { type: 'tool-call', id: brandString<ToolCallId>('child-call'), name: 'read', arguments: '{}' },
      { type: 'text', text: 'Its closing message: answer.' },
    ] })
    const empty = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'reasoning', text: 'no closing text' }] })
    const history = [notice, empty]
    const saved = JSON.stringify(history)
    const llm = adapter({ baseURL: http.url })
    const first = await assemble(llm.stream(options({ messages: history })))
    const second = await assemble(llm.stream(options({ messages: [...history, first.message, user('continue')] })))

    expect(first.assembler.finish.kind).toBe('stop')
    expect(second.assembler.finish.kind).toBe('stop')
    expect(http.requests).toHaveLength(2)
    const wireNotice = { role: 'user', content: [
      { type: 'text', text: 'Background subagent finished.' },
      { type: 'text', text: 'Its closing message: answer.' },
    ] }
    expect(http.requests[0]?.body.messages).toEqual([wireNotice])
    expect(http.requests[1]?.body.messages).toEqual([
      wireNotice,
      { role: 'assistant', content: [{ type: 'text', text: 'Hello 世界' }] },
      { role: 'user', content: [{ type: 'text', text: 'continue' }] },
    ])
    expect(JSON.stringify(history)).toBe(saved)
  })

  it('continues without a diagnostic callback when replay metadata is unusable', async () => {
    const http = await endpoint()
    const message = createAssistantMessage({ content: [{ type: 'text', text: 'Remember 731.' }], source: {
      provider: 'deepseek-official', model: MODEL, replayState: { response: {}, blocks: [] },
    } })
    const response = await assemble(adapter({ baseURL: http.url }).stream(options({ messages: [user(), message, user()] })))
    expect(response.assembler.finish.kind).toBe('stop')
    expect(http.requests[0]?.body.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'hello' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Remember 731.' }] },
      { role: 'user', content: [{ type: 'text', text: 'hello' }] },
    ])
  })

  it('sends the tool-changes beta header only when update blocks are present', async () => {
    const http = await endpoint()
    const llm = adapter({ baseURL: http.url })
    const tools = [{ name: 'search', description: 'Search', parameters: {}, deferLoading: true as const }]
    const changes = createDeveloperMessage({ source: { kind: 'tool-registry' }, content: [{ type: 'tool-addition', toolName: 'search' }] })
    await assemble(llm.stream(options({ messages: [user(), changes], tools })))
    expect(http.requests[0]).toMatchObject({
      headers: { 'anthropic-beta': 'mid-conversation-tool-changes-2026-07-01' },
      body: { tools: [{ name: 'search', defer_loading: true }], messages: [
        { role: 'user' }, { role: 'system', content: [{ type: 'tool_addition', tool: { type: 'tool_reference', name: 'search' } }] },
      ] },
    })
    await assemble(llm.stream(options({ tools })))
    expect(http.requests[1]?.headers).not.toHaveProperty('anthropic-beta')
  })

  it('surfaces provider rejection of an all-deferred request without adding tools', async () => {
    const message = 'At least one tool must not be deferred'
    const http = await endpoint((response) => {
      response.statusCode = 400
      response.end(JSON.stringify({ error: { type: 'invalid_request_error', message } }))
    })
    const tools = [{ name: 'search', description: 'Search', parameters: {}, deferLoading: true as const }]
    await expect(chunks(adapter({ baseURL: http.url }).stream(options({ tools }))))
      .rejects.toMatchObject({ code: 'INVALID_REQUEST', message, failure: { status: 400 } })
    expect(http.requests).toHaveLength(1)
    expect(http.requests[0]?.body.tools).toEqual([
      { name: 'search', description: 'Search', input_schema: {}, defer_loading: true },
    ])
  })

  it('uses the Messages endpoint, authentication, attribution and final usage', async () => {
    const http = await endpoint()
    const llm = adapter({ baseURL: http.url })
    const response = await assemble(llm.stream(options({ model: 'deepseek-flash', sessionId: brandString<SessionId>('session-test'), purpose: 'compaction' })), 'deepseek-flash')
    expect(response.message.content).toEqual([{ type: 'text', text: 'Hello 世界' }])
    expect(response.message.source).toMatchObject({
      model: 'deepseek-flash', replayState: { response: { model: 'deepseek-flash' } },
    })
    expect(http.requests[0]).toMatchObject({ path: '/anthropic/v1/messages', headers: {
      'x-api-key': 'test-key', 'anthropic-version': '2023-06-01',
      'user-agent': expect.stringContaining('deepseek-harness/') as string, 'x-deepseek-harness-user-id': 'test-user',
      'x-deepseek-harness-session-id': 'session-test', 'x-deepseek-harness-compact': '1',
    }, body: { thinking: { type: 'enabled' }, output_config: { effort: 'high' } } })
    expect(llm.providerInfo('deepseek-official')).toEqual({ id: 'deepseek-official', name: 'DeepSeek' })
    expect(await llm.listModels('deepseek-official')).toEqual([])
    expect(await llm.resolveModel('deepseek-official', 'deepseek-flash')).toMatchObject({
      name: 'DeepSeek-V4.1-Flash', inputModalities: ['text', 'image'], systemPromptUpdate: 'in-history',
    })
    expect(await llm.resolveModel('deepseek-official', MODEL)).toMatchObject({ id: MODEL })
    expect(llm.imageRequestPricing('deepseek-official', MODEL)).toBeDefined()
  })

  it.each([
    ['https://provider.example', 'https://provider.example/v1/messages'],
    ['https://provider.example/v1/', 'https://provider.example/v1/messages'],
    ['https://provider.example/v1beta', 'https://provider.example/v1beta/v1/messages'],
    ['https://provider.example/v2', 'https://provider.example/v2/v1/messages'],
    ['https://provider.example/anthropic', 'https://provider.example/anthropic/v1/messages'],
    ['https://v1.provider.example', 'https://v1.provider.example/v1/messages'],
  ])('resolves the Messages endpoint from %s', async (baseURL, expected) => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(sse(textEvents), {
      headers: { 'content-type': 'text/event-stream' },
    }))
    vi.stubGlobal('fetch', fetchImpl)

    await chunks(adapter({ baseURL }).stream(options()))

    expect(fetchImpl.mock.calls[0]?.[0]).toBe(expected)
  })

  it.each([true, false])('maps non-2xx responses (JSON=%s)', async (json) => {
    const http = await endpoint((response) => { response.statusCode = 429; response.setHeader('retry-after', '3'); response.end(json ? JSON.stringify({ error: { type: 'rate_limit_error', message: 'slow down' } }) : '<html>busy</html>') })
    await expect(chunks(adapter({ baseURL: http.url }).stream(options()))).rejects.toMatchObject({ code: 'RATE_LIMIT', failure: { status: 429, providerRetryAfterMs: 3000 } })
  })

  it('refuses redirects before credentials reach another origin or request extensions are accepted', async () => {
    const destination = await endpoint()
    const source = await endpoint((response) => {
      response.writeHead(307, { location: `${destination.url}/v1/messages` })
      response.end()
    })
    const accept = vi.fn(async () => {})
    const prepare = vi.fn(async () => ({ fields: {}, accept }))
    const files = new DeepSeekFileStore()
    const llm = new DeepSeekAdapter({
      options: () => resolveAdapterOptions({ baseURL: source.url }),
      resolveAuth: () => Promise.resolve({ headers: { 'x-api-key': 'test-key' } }), resolveUserId: () => 'test-user' as AnonymousUserId,
      resolveAttachments: () => undefined, resolveImageAccess: () => undefined, resolveFiles: () => files,
      prepareExtensions: prepare,
    })
    const error = await chunks(llm.stream(options())).catch((cause: unknown) => cause)
    expect(source.requests).toHaveLength(1)
    expect(source.requests[0]?.headers['x-api-key']).toBe('test-key')
    expect(destination.requests).toEqual([])
    expect(error).toMatchObject({ code: 'TRANSPORT' })
    expect(prepare).toHaveBeenCalledOnce()
    expect(accept).not.toHaveBeenCalled()
  })

  it('freezes endpoint and defaults for a prepared call while the next call sees new settings', async () => {
    const first = await endpoint(), second = await endpoint()
    let config = resolveAdapterOptions({ baseURL: first.url, maxTokens: 10, models: [{ id: MODEL, systemPromptUpdate: 'in-history' }] })
    const files = new DeepSeekFileStore()
    const llm = new DeepSeekAdapter({ options: () => config, resolveAuth: snapshot => Promise.resolve({ headers: { 'x-api-key': snapshot.maxTokens === 10 ? 'first' : 'second' } }), resolveUserId: () => 'user' as AnonymousUserId, resolveAttachments: () => undefined, resolveImageAccess: () => undefined, resolveFiles: () => files, prepareExtensions })
    const prepared = await llm.prepareCall('deepseek-official', MODEL)
    config = resolveAdapterOptions({ baseURL: second.url, maxTokens: 20 })
    expect(prepared.model.systemPromptUpdate).toBe('in-history')
    expect((await llm.resolveModel('deepseek-official', MODEL)).systemPromptUpdate).toBeUndefined()
    await chunks(prepared.stream(options()))
    await chunks(llm.stream(options()))
    expect(first.requests[0]).toMatchObject({ headers: { 'x-api-key': 'first' }, body: { max_tokens: 10 } })
    expect(second.requests[0]).toMatchObject({ headers: { 'x-api-key': 'second' }, body: { max_tokens: 20 } })
  })

  it('aborts an open provider response when its consumer stops', async () => {
    let closed!: () => void
    const stopped = new Promise<void>((resolve) => { closed = resolve })
    const http = await endpoint((response) => {
      response.once('close', closed)
      response.write(sse(textEvents.slice(0, 3)))
    })
    const stream = adapter({ baseURL: http.url }).stream(options())[Symbol.asyncIterator]()
    expect((await stream.next()).value).toMatchObject({ type: 'block-start' })
    await stream.return!()
    await stopped
  })

  it('ends an open provider response when its credential is withdrawn and lets the provider name the failure', async () => {
    const stopped = Promise.withResolvers<undefined>()
    const http = await endpoint((response) => {
      response.once('close', () => { stopped.resolve(undefined) })
      response.write(sse(textEvents.slice(0, 3)))
    })
    const withdrawn = new AbortController()
    const onRequestError = vi.fn(async (error: unknown) => new LlmError('credential withdrawn', 'ACCOUNT_SIGN_IN_REQUIRED', { cause: error }))
    const stream = adapter({ baseURL: http.url }, {
      resolveAuth: () => Promise.resolve({ headers: { 'x-api-key': 'test-key' }, revoked: withdrawn.signal, onRequestError }),
    }).stream(options())[Symbol.asyncIterator]()
    expect((await stream.next()).value).toMatchObject({ type: 'block-start' })
    expect((await stream.next()).value).toMatchObject({ type: 'text-delta' })
    const failed = expect(stream.next()).rejects.toMatchObject({ code: 'ACCOUNT_SIGN_IN_REQUIRED', message: 'credential withdrawn' })
    withdrawn.abort()
    await failed
    await stopped.promise
    expect(onRequestError).toHaveBeenCalledExactlyOnceWith(withdrawn.signal.reason)
  })

  it('reports a withdrawal the provider does not name as a transport failure, without contacting the provider', async () => {
    const http = await endpoint()
    const llm = adapter({ baseURL: http.url }, {
      resolveAuth: () => Promise.resolve({ headers: { 'x-api-key': 'test-key' }, revoked: AbortSignal.abort() }),
    })
    await expect(chunks(llm.stream(options()))).rejects.toMatchObject({ code: 'TRANSPORT' })
    expect(http.requests).toEqual([])
  })

  it('times out an idle HTTP response and closes the connection', async () => {
    const stopped = Promise.withResolvers<undefined>()
    const http = await endpoint((response) => {
      response.once('close', () => { stopped.resolve(undefined) })
      response.setHeader('x-ds-trace-id', 'trace-idle')
      response.write(sse(textEvents.slice(0, 2)))
    })
    // Advance the idle clock after the response is readable, independently of connection setup time.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const stream = adapter({ baseURL: http.url, streamIdleTimeoutMs: 30 }).stream(options())[Symbol.asyncIterator]()
    try {
      expect((await stream.next()).value).toMatchObject({ type: 'block-start' })
      const rejected = expect(stream.next()).rejects.toMatchObject({ code: 'TIMEOUT', failure: { traceId: 'trace-idle' } })
      await vi.advanceTimersByTimeAsync(30)
      await rejected
      await stopped.promise
    } finally {
      vi.useRealTimers()
      await stream.return?.()
    }
  })

  it('classifies an already cancelled request without contacting the provider', async () => {
    const http = await endpoint()
    const controller = new AbortController(); controller.abort()
    await expect(chunks(adapter({ baseURL: http.url }).stream(options({ signal: controller.signal })))).rejects.toMatchObject({ code: 'ABORTED' })
    expect(http.requests).toEqual([])
  })

  it('classifies a transport failure', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('network down') })
    await expect(chunks(adapter().stream(options()))).rejects.toMatchObject({ code: 'TRANSPORT' })
  })

  it('preserves the transport failure when a provider error callback rejects', async () => {
    vi.stubGlobal('fetch', async () => new Response('Unauthorized', { status: 401 }))
    const llm = new DeepSeekAdapter({
      options: () => resolveAdapterOptions({}),
      resolveAuth: () => Promise.resolve({ headers: { 'x-api-key': 'fixture-key' },
        onRequestError: async () => { throw new Error('credential storage unavailable') },
      }),
      resolveUserId: () => 'fixture-user' as import('@deepseek-ai/dsh-anonymous-user-id').AnonymousUserId,
      prepareExtensions,
    })
    await expect(chunks(llm.stream(options()))).rejects.toMatchObject({ code: 'AUTH', failure: { status: 401 } })
  })

  it('rejects a successful response with no readable body', async () => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 200 }))
    await expect(chunks(adapter().stream(options()))).rejects.toMatchObject({ code: 'EMPTY_RESPONSE' })
  })

  it('reports the request and trace identifiers of a completed response on its finish chunk, each only when the response carries it', async () => {
    const http = await endpoint((response, count) => {
      if (count === 1) response.setHeader('x-ds-request-id', 'request-1')
      if (count <= 2) response.setHeader('x-ds-trace-id', `trace-${String(count)}`)
      if (count === 3) response.setHeader('x-request-id', 'gateway-3')
      response.end(sse(textEvents))
    })
    const llm = adapter({ baseURL: http.url })
    const finish = async () => (await chunks(llm.stream(options()))).at(-1)
    expect(await finish()).toMatchObject({ type: 'finish', reason: { kind: 'stop' }, requestId: 'request-1', traceId: 'trace-1' })
    const traceOnly = await finish()
    expect(traceOnly).toMatchObject({ type: 'finish', traceId: 'trace-2' })
    expect(traceOnly).not.toHaveProperty('requestId')
    const gatewayOnly = await finish()
    expect(gatewayOnly).toMatchObject({ type: 'finish', requestId: 'gateway-3' })
    expect(gatewayOnly).not.toHaveProperty('traceId')
    const neither = await finish()
    expect(neither).not.toHaveProperty('requestId')
    expect(neither).not.toHaveProperty('traceId')
  })

  it.each([
    ['an in-band provider error', [...textEvents.slice(0, 2), { type: 'error', error: { type: 'overloaded_error', message: 'busy' } }], 'SERVER'],
    ['a body that ends before message_stop', textEvents.slice(0, 2), 'STREAM_CLOSED'],
  ])('reports the response identifiers on %s', async (_case, events, code) => {
    const http = await endpoint((response) => {
      response.setHeader('x-ds-request-id', 'request-late')
      response.setHeader('x-ds-trace-id', 'trace-late')
      response.end(sse(events))
    })
    await expect(chunks(adapter({ baseURL: http.url }).stream(options()))).rejects.toMatchObject({
      code, failure: { code, requestId: 'request-late', traceId: 'trace-late' },
    })
  })

  it('reports the identifiers of an error response whose provider message is empty', async () => {
    const http = await endpoint((response) => {
      response.writeHead(503, { 'x-ds-request-id': 'request-empty', 'x-ds-trace-id': 'trace-empty' })
      response.end(JSON.stringify({ error: { message: '' } }))
    })
    await expect(chunks(adapter({ baseURL: http.url }).stream(options()))).rejects.toMatchObject({
      failure: { requestId: 'request-empty', traceId: 'trace-empty' },
    })
  })

  it('reports the identifiers when credential handling of a rejected response outlasts the idle limit', async () => {
    const http = await endpoint((response) => {
      response.writeHead(401, { 'x-ds-request-id': 'request-auth', 'x-ds-trace-id': 'trace-auth' })
      response.end(JSON.stringify({ error: { type: 'authentication_error', message: 'invalid token' } }))
    })
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<unknown>()
    // Advance the idle clock after credential handling started, independently of connection setup time.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const stream = adapter({ baseURL: http.url, streamIdleTimeoutMs: 30 }, {
      resolveAuth: () => Promise.resolve({
        headers: { 'x-api-key': 'test-key' },
        onRequestError: (error) => {
          entered.resolve(undefined)
          return release.promise.then(() => error)
        },
      }),
    }).stream(options())[Symbol.asyncIterator]()
    try {
      const rejected = expect(stream.next()).rejects.toMatchObject({
        code: 'TIMEOUT', failure: { requestId: 'request-auth', traceId: 'trace-auth' },
      })
      await entered.promise
      await vi.advanceTimersByTimeAsync(30)
      await rejected
    } finally {
      vi.useRealTimers()
      release.resolve(undefined)
      await stream.return?.()
    }
  })

  it('reports the identifiers of an error response whose body stalls', async () => {
    const stopped = Promise.withResolvers<undefined>()
    const http = await endpoint((response) => {
      response.once('close', () => { stopped.resolve(undefined) })
      response.writeHead(503, { 'x-ds-request-id': 'request-stalled', 'x-ds-trace-id': 'trace-stalled' })
      response.write('{"error":')
    })
    const responded = Promise.withResolvers<undefined>()
    const send = globalThis.fetch
    vi.stubGlobal('fetch', async (...request: Parameters<typeof fetch>) => {
      const response = await send(...request)
      responded.resolve(undefined)
      return response
    })
    // Advance the idle clock after the response headers arrived, independently of connection setup time.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const stream = adapter({ baseURL: http.url, streamIdleTimeoutMs: 30 }).stream(options())[Symbol.asyncIterator]()
    try {
      const rejected = expect(stream.next()).rejects.toMatchObject({
        code: 'TIMEOUT', failure: { requestId: 'request-stalled', traceId: 'trace-stalled' },
      })
      await responded.promise
      await vi.advanceTimersByTimeAsync(30)
      await rejected
      await stopped.promise
    } finally {
      vi.useRealTimers()
      await stream.return?.()
    }
  })
})

describe('Cordis provider composition', () => {
  it('declares the replacement immediately after the last baseline tool is removed', async () => {
    const { ctx, http } = await boot()
    const baseline = { name: 'old_tool', description: 'Old tool', parameters: {} }
    const added = { name: 'new_tool', description: 'New tool', parameters: {} }
    const update = createDeveloperMessage({ source: { kind: 'tool-registry' }, content: [
      { type: 'tool-removal', toolName: baseline.name }, { type: 'tool-addition', toolName: added.name },
    ] })
    const request = options({ model: 'deepseek-flash', messages: [user(), update], tools: [added],
      toolHistory: { tools: [baseline], updates: [{ messageId: update.id, additions: [added] }] },
    })
    const saved = JSON.stringify(request)
    const response = await assemble(ctx.llm.stream(request), 'deepseek-flash')
    expect(response.assembler.finish.kind).toBe('stop')
    expect(http.requests[0]?.body.tools).toEqual([
      { name: added.name, description: added.description, input_schema: {} },
    ])
    expect(http.requests[0]?.body.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'hello' }] },
    ])
    expect(JSON.stringify(request)).toBe(saved)
  })

  it('resolves an attachment service loaded after the adapter and maps its read-only path', async () => {
    const http = await endpoint()
    const { ctx, home } = await context()
    vi.stubEnv('DEEPSEEK_API_KEY', 'test-key')
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(DeepSeekAuth)
    await ctx.plugin(Messages, { baseURL: http.url })
    const model = 'deepseek-flash'
    const price = () => ctx.llm.imageRequestPricing('deepseek-official', model)!
    const dummy = { attachmentId: brandString<AttachmentId>(`sha256:${'a'.repeat(64)}`), width: 1, height: 1, bytes: 3, mediaType: 'image/png' as const }
    expect(price().priceImages([{ type: 'image', attachment: dummy }])[0]?.text).toBeDefined()
    await ctx.plugin(LocalAttachments, { dshHome: home })
    const attachment = await ctx.attachments.saveImage({ data: await readFile(new URL('fixtures/red.png', import.meta.url)), mediaType: 'image/png' })
    expect(price().priceImages([{ type: 'image', attachment }])[0]?.text).not.toContain('/mounted/image.png')
    class MappedFiles extends Service {
      constructor(context: Context) { super(context, 'fs') }
      processPathFromHostPath(_path: string) { return '/mounted/image.png' }
    }
    await ctx.plugin(MappedFiles)
    const message = user()
    await chunks(ctx.llm.stream(options({ model, messages: [{ ...message, content: [...message.content, { type: 'image', attachment }] }] })))
    expect(JSON.stringify(http.requests[0]?.body)).toContain('/mounted/image.png')
    expect(price().priceImages([{ type: 'image', attachment }])[0]?.text).toContain('/mounted/image.png')
  })

  async function boot(...args: Parameters<typeof server>) {
    const http = await endpoint(...args)
    const { ctx, home } = await context()
    vi.stubEnv('DEEPSEEK_API_KEY', '')
    await writeFile(join(home, '.credentials.yaml'), 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: stored-key\n', { mode: 0o600 })
    const template = await readFile(new URL('fixtures/cordis.yml', import.meta.url), 'utf8')
    await writeFile(join(home, 'cordis.yml'), template.replaceAll('{{endpoint}}', JSON.stringify(http.url)).replaceAll('{{credentials}}', JSON.stringify(join(home, '.credentials.yaml'))))
    ctx.baseUrl = pathToFileURL(home).href + '/'
    await ctx.plugin(Loader)
    ctx.loader.builtins.include = Include
    const modules = new Map<string, unknown>([
      ['@deepseek-ai/dsh-llm', LlmRuntime], ['@deepseek-ai/dsh-llm-deepseek-api-key', Messages], ['@deepseek-ai/dsh-llm-deepseek-account', AccountProvider],
      ['@deepseek-ai/dsh-credentials-local', LocalCredentials], ['@deepseek-ai/dsh-deepseek-auth', DeepSeekAuth],
      ['@deepseek-ai/dsh-agent', AgentRegistry], ['@deepseek-ai/dsh-agent-loop', AgentLoop],
      ['@deepseek-ai/dsh-session-store', SessionStore], ['@deepseek-ai/dsh-session-data-persisted', PersistedSessionDataService],
      ['@deepseek-ai/dsh-session-projection', SessionProjectionRegistry],
      ['@deepseek-ai/dsh-system-prompt', SystemPrompt], ['@deepseek-ai/dsh-tools', ToolRuntime],
      ['@deepseek-ai/dsh-tool-registry-native', NativeToolRegistry],
    ])
    // The importer supplies source modules while Loader still owns configuration and effects.
    for (const name of modules.keys()) {
      const directory = join(home, 'node_modules', name)
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, 'package.json'), JSON.stringify({ name, version: '0.1.3-alpha.1', type: 'module' }))
    }
    ctx.loader.internal = sourceModuleLoader(async (name) => {
      if (!modules.has(name)) throw new Error(`unexpected module ${name}`)
      return modules.get(name)
    })
    await profileComposition(ctx, home, join(home, 'cordis.yml'))
    return { ctx, http }
  }

  it.each(['deepseek-account', 'deepseek-official'].flatMap(provider => [
    { provider, body: JSON.stringify({ error: { type: 'authentication_error', message: 'API key is invalid' } }) },
    { provider, body: JSON.stringify({ error: { message: 'Authentication Fails (invalid dsh token)' } }) },
    { provider, body: 'Unauthorized' },
    { provider, body: '' },
  ]))('handles $provider HTTP 401 independently of the response body ($body)', async ({ provider, body }) => {
    const { ctx } = await boot((response) => {
      response.writeHead(401, { 'content-type': 'application/json' })
      response.end(body)
    })
    const rejectToken = vi.fn(async (_token: string) => {})
    ctx.provide('deepseekAccount', accountStub({ token: () => 'fixture-token', reject: rejectToken }))
    expect((await chunks(ctx.llm.stream(options({ provider })))).at(-1)).toMatchObject({
      type: 'finish', reason: { kind: 'error', failure: { code: provider === 'deepseek-account' ? 'ACCOUNT_TOKEN_INVALID' : 'AUTH' } },
    })
    expect(rejectToken.mock.calls).toEqual(provider === 'deepseek-account' ? [['fixture-token']] : [])
  })

  it('reports the request token when credentials change before a 401 response', async () => {
    let token = 'first-login'
    const { ctx } = await boot((response) => {
      token = 'replacement-login'
      response.writeHead(401)
      response.end('Unauthorized')
    })
    const rejectToken = vi.fn(async (_token: string) => {})
    ctx.provide('deepseekAccount', accountStub({ token: () => token, reject: rejectToken }))
    await chunks(ctx.llm.stream(options({ provider: 'deepseek-account' })))
    expect(token).toBe('replacement-login')
    expect(rejectToken).toHaveBeenCalledExactlyOnceWith('first-login')
  })

  it('finishes the active account turn when rejected credentials publish sign-out', async () => {
    const { ctx } = await boot((response) => {
      response.writeHead(401)
      response.end(JSON.stringify({ error: { message: 'Authentication Fails (invalid dsh token)' } }))
    })
    ctx.provide('deepseekAccount', accountStub({ token: () => 'fixture-token', reject: () => { ctx.emit('deepseek-account/signed-out') } }))
    const agent = await createTestAgent(ctx, brandString<SessionId>('inference-account-expiry'), { provider: 'deepseek-account', model: MODEL })
    agent.followup(user('hello'))
    await agent.whenIdle()
    expect(agent.session.snapshotEvents().at(-1)?.data).toMatchObject({
      reason: { kind: 'aborted', reason: { kind: 'hook', reason: 'deepseek-account/signed-out' } },
    })
  })

  it('preserves the inference error when rejected credential removal fails', async () => {
    const { ctx } = await boot((response) => {
      response.writeHead(401)
      response.end(JSON.stringify({ error: { message: 'Authentication Fails (invalid dsh token)' } }))
    })
    ctx.provide('deepseekAccount', accountStub({ token: () => 'fixture-token', reject: () => { throw new Error('credential storage unavailable') } }))
    expect((await chunks(ctx.llm.stream(options({ provider: 'deepseek-account' })))).at(-1)).toMatchObject({
      type: 'finish', reason: { kind: 'error', failure: { code: 'ACCOUNT_TOKEN_INVALID' } },
    })
  })

  it('serves the account listing through the Loader composition and refuses models this build cannot serve', async () => {
    const { ctx, http } = await boot(undefined, { data: [
      {
        id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', context_window: 1_048_576, max_output_tokens: 100_000,
        input_modalities: ['text', 'image'], output_modalities: ['text'],
        api_capabilities: { anthropic_messages: { system_prompt_update: 'in-history' } },
      },
      {
        id: 'deepseek-v5', name: 'DeepSeek-V5', api_capabilities: { anthropic_messages: {} },
        client_requirements: { 'deepseek-harness': { min_version: '99.0.0' } },
      },
    ] })
    ctx.provide('deepseekAccount', accountStub({ token: () => 'fixture-token' }))
    expect((await ctx.llm.listModels('deepseek-account')).map(model => [model.id, model.name])).toEqual([['deepseek-flash', 'DeepSeek-V4.1-Flash']])
    await expect(ctx.llm.prepareCall({ provider: 'deepseek-account', model: 'deepseek-v5' }))
      .rejects.toMatchObject({ code: 'CLIENT_UPGRADE_REQUIRED' })
    await assemble(ctx.llm.stream(options({ provider: 'deepseek-account', model: 'deepseek-flash' })), 'deepseek-flash')
    expect(http.requests.map(request => [request.path, request.body.max_tokens])).toEqual([['/anthropic/v1/messages', 100_000]])
  })

  it('logs the response identifiers in the finish record of the assistant message', async () => {
    const { ctx } = await boot((response) => {
      response.setHeader('x-ds-request-id', 'request-turn')
      response.setHeader('x-ds-trace-id', 'trace-turn')
      response.end(sse(textEvents))
    })
    const agent = await createTestAgent(ctx, brandString<SessionId>('response-identifier'), { provider: 'deepseek-official', model: MODEL })
    await send(agent, 'hello')
    const logged = agent.session.snapshotEvents().filter(event => event.type === 'assistant/message')
    expect(logged.map(event => lastAssistantStreamChunk(event.data.stream, 'finish'))).toMatchObject([{ requestId: 'request-turn', traceId: 'trace-turn' }])
  })

  it('does not remove account credentials for HTTP 403', async () => {
    const { ctx } = await boot((response) => {
      response.writeHead(403)
      response.end(JSON.stringify({ error: { type: 'authentication_error', message: 'API key is invalid' } }))
    })
    const rejectToken = vi.fn(async (_token: string) => {})
    ctx.provide('deepseekAccount', accountStub({ token: () => 'fixture-token', reject: rejectToken }))
    expect((await chunks(ctx.llm.stream(options({ provider: 'deepseek-account' })))).at(-1)).toMatchObject({
      type: 'finish', reason: { kind: 'error', failure: { code: 'AUTH' } },
    })
    expect(rejectToken).not.toHaveBeenCalled()
  })

  it.each([
    { model: MODEL, inHistory: false },
    { model: MODEL, inHistory: true },
    { model: 'deepseek-flash', inHistory: true },
  ])('updates, clears and restores prompts across continued and resumed sessions, model=$model in-history=$inHistory', async ({ model, inHistory }) => {
    const { ctx, http } = await boot()
    if (inHistory && model === MODEL) await ctx.settings.update(Messages.name, { models: [{ id: model, systemPromptUpdate: 'in-history' }] })
    let prompt = 'first prompt'
    ctx.on('system-prompt/assemble', async (_assembly, _context, next) => ({
      ...await next(), sections: [{ name: 'test', text: prompt, replacement: prompt === '' ? 'The prior prompt is inactive.' : '', order: 0 }],
    }))
    const agentOptions = { provider: 'deepseek-official', model }
    const agent = await createTestAgent(ctx, brandString<SessionId>('prompt-update'), agentOptions)
    await send(agent, 'first')
    prompt = 'second prompt'
    await send(agent, 'second')
    const count = agent.session.snapshotEvents().filter(event => event.type === 'system/message').length
    await send(agent, 'unchanged')
    expect(agent.session.snapshotEvents().filter(event => event.type === 'system/message')).toHaveLength(count)
    prompt = ''
    await send(agent, 'clear')
    const data = await ctx.sessionData.create(
      brandString<SessionId>('prompt-resume'),
      undefined,
      { seed: [...agent.session.snapshotEvents()] },
    )
    const { agent: resumed } = await ctx.agents.createFromData(data, { agentOptions })
    await send(resumed, 'resume cleared')
    prompt = 'restored prompt'
    await send(resumed, 'restore')
    expect(http.requests.map(request => request.body.system)).toEqual(inHistory
      ? Array(6).fill('first prompt')
      : ['first prompt', 'first prompt\n\nsecond prompt', 'first prompt\n\nsecond prompt',
        'first prompt\n\nsecond prompt\n\nThe prior prompt is inactive.',
        'first prompt\n\nsecond prompt\n\nThe prior prompt is inactive.',
        'first prompt\n\nsecond prompt\n\nThe prior prompt is inactive.\n\nrestored prompt'])
    for (const [index, request] of http.requests.entries()) {
      const messages = request.body.messages as { role: string; content: unknown[] }[]
      expect(messages.filter(message => message.role === 'assistant')).toHaveLength(index)
      const updates: string[] = []
      if (inHistory && index >= 1) updates.push('second prompt')
      if (inHistory && index >= 3) updates.push('The prior prompt is inactive.')
      if (inHistory && index >= 5) updates.push('restored prompt')
      expect(messages.filter(message => message.role === 'system').map(message => message.content))
        .toEqual(updates.map(text => [{ type: 'text', text }]))
      expect(JSON.stringify(messages.filter(message => message.role !== 'system'))).not.toMatch(/first prompt|second prompt|restored prompt/)
    }
    expect(resumed.session.requestContext()?.systemPromptUpdate).toBe(inHistory ? 'in-history' : undefined)
  })

  it.each([false, true])('continues and resumes sessions after a model capability change, in-history=%s', async (inHistory) => {
    const { ctx, http } = await boot()
    await ctx.settings.update(Messages.name, { baseURL: http.url, models: [{ id: MODEL, systemPromptUpdate: 'in-history' }] })
    let prompt = 'old prompt'
    ctx.on('system-prompt/assemble', async (_assembly, _context, next) => ({
      ...await next(), sections: [{ name: 'test', text: prompt, replacement: prompt === '' ? 'The prior prompt is inactive.' : '', order: 0 }],
    }))
    const agentOptions = { provider: 'deepseek-official', model: MODEL }
    const agent = await createTestAgent(ctx, brandString<SessionId>('capability-switch'), agentOptions)
    await send(agent, 'first')
    prompt = 'current prompt'
    await send(agent, 'second')
    expect((http.requests[1]?.body.messages as { role: string }[]).filter(message => message.role === 'system')).toHaveLength(1)
    const seed = [...agent.session.snapshotEvents()]
    const saved = JSON.stringify(seed)
    await ctx.settings.update(Messages.name, { models: [{ id: MODEL, ...inHistory ? { systemPromptUpdate: 'in-history' } : {} }] })
    await send(agent, 'switch')
    const data = await ctx.sessionData.create(brandString<SessionId>('switch-resume'), undefined, { seed })
    const { agent: resumed } = await ctx.agents.createFromData(data, { agentOptions })
    await send(resumed, 'resume')
    for (const request of http.requests.slice(2)) {
      expect(request.path).toBe('/anthropic/v1/messages')
      expect(request.body.system).toBe(inHistory ? 'old prompt' : 'old prompt\n\ncurrent prompt')
      const messages = request.body.messages as { role: string }[]
      expect(messages.filter(message => message.role === 'assistant')).toHaveLength(2)
      expect(messages.filter(message => message.role === 'system')).toHaveLength(inHistory ? 1 : 0)
      expect(JSON.stringify(messages.filter(message => message.role !== 'system'))).not.toMatch(/old prompt|current prompt/)
    }
    expect(JSON.stringify(seed)).toBe(saved)
    expect(agent.session.deriveMessages().filter(message => message.role === 'system')).toHaveLength(2)
    expect(resumed.session.deriveMessages().filter(message => message.role === 'system')).toHaveLength(2)
  })

  it('preserves all system additions on direct compaction calls', async () => {
    const { ctx, http } = await boot()
    const history = [createSystemMessage('old'), user(),
      createAssistantMessage({ content: [{ type: 'text', text: 'OK' }], source: { provider: 'deepseek-official', model: MODEL } }),
      createSystemMessage('current'), user('summarize')]
    const saved = JSON.stringify(history)
    const response = await assemble(ctx.llm.stream(options({ messages: history, purpose: 'compaction' })))
    expect(response.assembler.finish.kind).toBe('stop')
    expect(http.requests[0]?.body.system).toBe('old\n\ncurrent')
    expect((http.requests[0]?.body.messages as { role: string }[]).map(message => message.role)).toEqual(['user', 'assistant', 'user'])
    expect(JSON.stringify(history)).toBe(saved)
  })

  it('continues a recorded tool turn with a warning when its native replay version is unknown', async () => {
    const { ctx, http } = await boot()
    const warnings: unknown[][] = []
    ctx.logger.exporter({ levels: { default: LoggerLevel.WARN }, export: (message) => { if (message.type === 'warn') warnings.push(message.args) } })
    const fixture = await readFile(new URL('../../../../snapshots/session/deepseek-messages-degraded-replay/session.v2.jsonl', import.meta.url), 'utf8')
    const records = fixture.trim().split('\n').map(line => JSON.parse(line) as { type: string; data: { message?: Message } })
    const assistant = records.find(record => record.type === 'assistant/message')!.data.message!
    if (assistant.source.kind === 'model') assistant.source.provider = 'deepseek-official'
    // The released v2 row still wraps its tool result inside a user message.
    const released = object(records.find(record => record.type === 'tool/result')!.data.message)
    if (!Array.isArray(released.content)) throw new Error('fixture lacks released tool content')
    const releasedBlock = object(released.content[0])
    if (typeof releasedBlock.toolCallId !== 'string' || !Array.isArray(releasedBlock.content)) {
      throw new Error('fixture lacks released tool result')
    }
    const content = releasedBlock.content.map((value) => {
      const block = object(value)
      if (block.type !== 'text' || typeof block.text !== 'string') throw new Error('fixture tool result must contain text')
      return { type: 'text' as const, text: block.text }
    })
    const result = createToolResultMessage({
      callId: brandString<ToolCallId>(releasedBlock.toolCallId), content, isError: releasedBlock.isError === true,
    })
    const saved = JSON.stringify([assistant, result])
    const response = await assemble(ctx.llm.stream(options({ messages: [user(), assistant, result] })))
    expect(response.assembler.finish.kind).toBe('stop')
    expect((await assemble(ctx.llm.stream(options({ messages: [user(), assistant, result] })))).assembler.finish.kind).toBe('stop')
    expect(warnings).toEqual([[`llm-deepseek: unusable Messages replay state on assistant history for route "deepseek-official/${MODEL}"; sending provider-neutral content (DeepSeek Messages replay: unsupported kind or version)`]])
    expect(http.requests).toHaveLength(2)
    expect(http.requests[0]?.body.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'hello' }] },
      { role: 'assistant', content: [
        { type: 'thinking', thinking: 'The user wants me to run a simple bash command and then reply with "DONE".' },
        { type: 'tool_use', id: 'call_00_fkbBRJsUrGKd1pWVc4Gn8233', name: 'bash', input: { command: 'echo TERMINAL_OK', description: 'Echo TERMINAL_OK to verify terminal access' } },
      ] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_00_fkbBRJsUrGKd1pWVc4Gn8233', content: [{ type: 'text', text: 'TERMINAL_OK\n' }], is_error: false }] },
    ])
    expect(JSON.stringify([assistant, result])).toBe(saved)
  })

  it('loads one provider from YAML, rotates settings and credentials, then removes disposed registrations', async () => {
    const { ctx, http } = await boot()
    expect(ctx.llm.listProviders().map(provider => provider.id)).toEqual(['deepseek-official', 'deepseek-account'])
    expect((await assemble(ctx.llm.stream(options()))).assembler.finish.kind).toBe('stop')
    expect(http.requests[0]?.headers['x-api-key']).toBe('stored-key')
    const second = await endpoint()
    await ctx.settings.update(Messages.name, { baseURL: second.url, maxTokens: 51, retryPolicy: { mode: 'always' } })
    await ctx.credentials.set(credentialRef('DEEPSEEK_API_KEY'), 'rotated')
    await chunks(ctx.llm.stream(options()))
    expect(second.requests[0]).toMatchObject({ headers: { 'x-api-key': 'rotated' }, body: { max_tokens: 51 } })
    await ctx.settings.update(Messages.name, { models: [{ id: 'duplicate' }, { id: 'duplicate' }], baseURL: http.url })
    const refused: unknown = (await chunks(ctx.llm.stream(options()))).find(chunk => chunk.type === 'finish')
    expect(JSON.stringify(refused)).toContain('duplicate catalog model')
    expect(second.requests).toHaveLength(1)
    expect(http.requests).toHaveLength(1)
    await ctx.settings.update(Messages.name, { models: [{ id: MODEL }], baseURL: http.url })
    await chunks(ctx.llm.stream(options()))
    expect(http.requests).toHaveLength(2)
    const llm = ctx.llm
    await ctx.fiber.dispose()
    expect(llm.listProviders()).toEqual([])
    expect(llm.listConfigurableProviders()).toEqual([])
  })

  it('uses environment credentials and reports missing or malformed keys without network access', async () => {
    const http = await endpoint()
    const { ctx } = await context()
    vi.stubEnv('DEEPSEEK_BASE_URL', http.url)
    vi.stubEnv('DEEPSEEK_API_KEY', 'env-key')
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(DeepSeekAuth)
    const fiber = ctx.plugin(Messages)
    await fiber
    await chunks(ctx.llm.stream(options()))
    expect(http.requests[0]?.headers['x-api-key']).toBe('env-key')
    vi.stubEnv('DEEPSEEK_API_KEY', '')
    expect((await assemble(ctx.llm.stream(options()))).assembler.finish).toMatchObject({ kind: 'error', failure: { code: 'MISSING_CREDENTIAL' } })
    vi.stubEnv('DEEPSEEK_API_KEY', 'bad\nkey')
    expect((await assemble(ctx.llm.stream(options()))).assembler.finish).toMatchObject({ kind: 'error', failure: { code: 'INVALID_CREDENTIAL' } })
    await fiber.dispose()
    expect(ctx.llm.listProviders()).toEqual([])
  })
})

it('rejects invalid catalog context windows at the options resolver', () => {
  expect(() => resolveAdapterOptions({ models: [{ id: 'invalid-window', contextWindow: 0 }] })).toThrow('contextWindow must be a positive integer')
})


it.each([
  ['https://api.deepseek.com', 'account-token'],
  ['https://custom.example.test', 'ambient-key'],
] as const)('selects account or API-key credentials from the actual endpoint %s', async (baseURL, expected) => {
  vi.stubEnv('DEEPSEEK_API_KEY', 'ambient-key')
  const { ctx } = await context()
  // The stand-in releases the credential by exact destination; the real service owns origin validation in its own suite.
  ctx.provide('deepseekAccount', accountStub({ token: url => url === 'https://api.deepseek.com' ? 'account-token' : undefined }))
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(DeepSeekLlmApiExtensionRegistry)
  await ctx.plugin(SessionLogDeepSeek, { enabled: false })
  await ctx.plugin(DeepSeekAuth)
  await ctx.plugin(expected === 'account-token' ? AccountProvider : Messages, { baseURL })
  const parent = await createLiveSession(ctx, { id: brandString<SessionId>('credential-endpoint-parent') })
  const child = await createLiveSession(ctx, { id: brandString<SessionId>('credential-endpoint-subagent'), meta: { origin: 'subagent', parentSession: parent.id } })
  const request = vi.fn<typeof fetch>((_input, init) => {
    const headers = new Headers(init?.headers)
    expect(headers.has('authorization')).toBe(false)
    expect(headers.get('x-api-key')).toBe(expected === 'account-token' ? null : expected)
    expect(headers.get('x-dsh-auth-token')).toBe(expected === 'account-token' ? expected : null)
    expect(init?.redirect).toBe('error')
    return Promise.resolve(new Response(sse(textEvents), { status: 200 }))
  })
  vi.stubGlobal('fetch', request)
  await assemble(ctx.llm.stream(options({ provider: expected === 'account-token' ? 'deepseek-account' : 'deepseek-official', sessionId: child.id })))
  expect(request).toHaveBeenCalledOnce()
  const headers = new Headers(request.mock.calls[0]?.[1]?.headers)
  expect(headers.get('x-deepseek-harness-session-type')).toBe('subagent')
  expect(headers.get('x-deepseek-harness-subagent-parent-session-id')).toBe(parent.id)
})

it('keeps the route credential when a registered header reuses its name', async () => {
  const { ctx } = await context()
  await ctx.plugin(DeepSeekLlmApiExtensionRegistry)
  const name = 'x-deepseek-harness-test-credential'
  ctx.deepseekLlmApiExtensions.registerHeader(name, { value: () => 'plugin-value' })

  const http = await endpoint()
  const llm = adapter({ baseURL: http.url }, {
    resolveHeaders: request => ctx.deepseekLlmApiExtensions.headers(request),
    resolveAuth: async () => ({ headers: { [name]: 'route-value' } }),
  })
  await assemble(llm.stream(options()))
  expect(http.requests[0]?.headers[name]).toBe('route-value')
})
