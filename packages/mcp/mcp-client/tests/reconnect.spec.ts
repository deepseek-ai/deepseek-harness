/**
 * Tests for the mcp-client connection supervisor: crash-driven reconnection
 * with bounded backoff, generation-safe tool re-registration, the failure
 * cap, the stability-window budget reset, recovery from an expired Streamable
 * HTTP session, and disposal stopping reconnection.
 * Isolated file so vi.mock of the MCP SDK doesn't pollute other test suites.
 */
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { describe, expect, it, vi, beforeEach, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ProtocolError, SdkError, SdkErrorCode, SdkHttpError, type Transport } from '@modelcontextprotocol/client'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import McpResources from '@deepseek-ai/dsh-mcp-resources'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import { TestCredentials } from './credential-fixture.ts'
import type { Config } from '@deepseek-ai/dsh-mcp-client'

// ---- Mock MCP SDK ----

// vi.mock factories are hoisted above every import/const, so the mock fns and
// class must be created inside vi.hoisted to exist when the factories run.
const {
  mockConnect, mockClose,
  mockListTools, mockCallTool, mockPing, mockSetNotificationHandler, MockClient, instances,
} = vi.hoisted(() => {
  const mockConnect = vi.fn<() => Promise<void>>()
  const mockClose = vi.fn<() => Promise<void>>()
  const mockListTools = vi.fn<(_params?: Record<string, unknown>) => Promise<unknown>>()
  const mockCallTool = vi.fn<(
    _params?: Record<string, unknown>, _options?: unknown,
  ) => Promise<unknown>>()
  const mockPing = vi.fn<(_options?: unknown) => Promise<unknown>>()
  const mockSetNotificationHandler = vi.fn()
  class MockClient {
    transport: Transport | undefined
    onclose: (() => void) | undefined
    onerror: ((error: Error) => void) | undefined
    async connect(transport: Transport): Promise<void> {
      this.transport = transport
      const onclose = transport.onclose
      transport.onclose = () => { onclose?.(); this.onclose?.() }
      await transport.start()
      await mockConnect.call(this)
    }
    close = mockClose
    getServerCapabilities = (): object => ({ tools: {} })
    getInstructions(): string | undefined { return undefined }
    listResources = async () => ({ resources: [] })
    listTools = mockListTools
    callTool = mockCallTool
    ping = mockPing
    constructor(_info: unknown, options: { listChanged: { tools: { onChanged: () => void } } }) {
      instances.push(this)
      mockSetNotificationHandler('notifications/tools/list_changed', options.listChanged.tools.onChanged)
    }
  }
  const instances: MockClient[] = []
  return {
    mockConnect, mockClose,
    mockListTools, mockCallTool, mockPing, mockSetNotificationHandler, MockClient, instances,
  }
})

vi.mock('@modelcontextprotocol/client', async importOriginal => ({
  ...await importOriginal<typeof import('@modelcontextprotocol/client')>(),
  Client: MockClient,
  StreamableHTTPClientTransport: vi.fn(function () {
    return {
      onclose: undefined as (() => void) | undefined,
      start: () => Promise.resolve(),
      send: () => Promise.resolve(),
      close() { this.onclose?.(); return Promise.resolve() },
    }
  }),
}))

vi.mock('@modelcontextprotocol/client/stdio', () => ({
  StdioClientTransport: vi.fn(function () {
    return {
      onclose: undefined as (() => void) | undefined,
      start: () => Promise.resolve(),
      send: () => Promise.resolve(),
      close() { this.onclose?.(); return Promise.resolve() },
    }
  }),
}))

// vi.mock is hoisted above static imports, so the modules under test see the
// mocked SDK even through a static import.
import { Config as ConfigSchema, apply } from '@deepseek-ai/dsh-mcp-client/src/index.ts'
import { connectionStatusIn as connectionStatusOf } from '@deepseek-ai/dsh-mcp-client/src/status.ts'
import { RECONNECT_DEFAULTS, resolveReconnectPolicy, startConnection } from '@deepseek-ai/dsh-mcp-client/src/connection.ts'
import { McpStatusCell } from '@deepseek-ai/dsh-mcp-client/src/status.ts'
import { McpGeneration } from '@deepseek-ai/dsh-mcp-client/src/generation.ts'

// ---- Helpers ----

const testToolSignal = new AbortController().signal

async function mountRegistry(): Promise<Context> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  return ctx
}

function sleep(ms: number): Promise<void> {
  // Annotated binding (not withResolvers<void>()): the tests lint layer runs
  // no-invalid-void-type with default options, which rejects the explicit
  // type argument in call position but accepts the inferred form.
  const gate: PromiseWithResolvers<void> = Promise.withResolvers()
  setTimeout(gate.resolve, ms)
  return gate.promise
}

/** Capture the supervisor's logger lines by level on one context. */
function captureLogs(ctx: Context): { warns: string[]; errors: string[]; infos: string[] } {
  const warns: string[] = []
  const errors: string[] = []
  const infos: string[] = []
  ctx.logger.warn = ((message: unknown) => { warns.push(String(message)) }) as typeof ctx.logger.warn
  ctx.logger.error = ((message: unknown) => { errors.push(String(message)) }) as typeof ctx.logger.error
  ctx.logger.info = ((message: unknown) => { infos.push(String(message)) }) as typeof ctx.logger.info
  return { warns, errors, infos }
}

function stdioConfig(reconnect?: Config['reconnect']): Config {
  return ConfigSchema({
    transport: 'stdio',
    serverName: 'srv',
    command: 'echo',
    args: [],
    env: {},
    cwd: '',
    toolCallTimeoutMs: 60_000,
    startupTimeoutMs: 30_000,
    failOnStartupError: false,
    ...reconnect === undefined ? {} : { reconnect },
  })
}

function httpConfig(reconnect?: Config['reconnect']): Config {
  return ConfigSchema({
    transport: 'streamable-http',
    serverName: 'srv',
    url: 'http://127.0.0.1/mcp',
    headers: {},
    toolCallTimeoutMs: 60_000,
    startupTimeoutMs: 30_000,
    failOnStartupError: false,
    ...reconnect === undefined ? {} : { reconnect },
  })
}

/** The error the SDK reports when the server answers a POST with a non-OK status. */
function postRejected(status: number, text: string): SdkHttpError {
  return new SdkHttpError(SdkErrorCode.ClientHttpNotImplemented, `Error POSTing to endpoint: ${text}`, { status, text })
}

/** The error the SDK reports when the server answers the event-stream GET with a non-OK status. */
function eventStreamRefused(status: number): SdkHttpError {
  return new SdkHttpError(SdkErrorCode.ClientHttpFailedToOpenStream, 'Failed to open SSE stream: ', { status })
}

/** A request whose POST `client`'s server rejects: the SDK reports the error to `onerror`, then rejects the request with it. */
function rejected(client: InstanceType<typeof MockClient>, status = 404, text = 'Session not found'): () => Promise<never> {
  return () => {
    const error = postRejected(status, text)
    client.onerror?.(error)
    return Promise.reject(error)
  }
}

/** Make the next tool call meet a POST that `client`'s server rejects. */
function rejectNextCall(client: InstanceType<typeof MockClient>, status?: number, text?: string): void {
  mockCallTool.mockImplementationOnce(rejected(client, status, text))
}

/** A request the server accepted and never answers; the SDK rejects an aborted request as a timeout carrying the abort reason's text. */
function unanswered(options: unknown): Promise<never> {
  const { signal } = options as { signal: AbortSignal }
  return new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => { reject(new SdkError(SdkErrorCode.RequestTimeout, String(signal.reason))) })
  })
}

const SESSION_EXPIRED_NOT_RUN = {
  message: 'MCP server session expired; this call was not run. A new call may succeed after the client reconnects. State the server kept for the expired session may be lost.',
  info: { name: 'McpToolError', code: 'MCP_SERVER_UNAVAILABLE' },
}

const SESSION_EXPIRED = {
  message: 'MCP server session expired; this call returned no result and may not have run. A new call may succeed after the client reconnects. State the server kept for the expired session may be lost.',
  info: { name: 'McpLocalError', code: 'MCP_CONNECTION_CLOSED' },
}

/** The tool list the mock server advertises after a successful (re)connect. */
function listing(...names: string[]): { tools: { name: string; inputSchema: { type: string } }[]; nextCursor: undefined } {
  return {
    tools: names.map(name => ({ name, inputSchema: { type: 'object' } })),
    nextCursor: undefined,
  }
}

let callSeq = 0
function nextCallId(): ToolCallId {
  return brandString<ToolCallId>(`reconnect-${++callSeq}`)
}

// ---- Tests ----

describe('reconnect supervisor', () => {
  let ctx: Context

  beforeEach(async () => {
    vi.clearAllMocks()
    instances.length = 0
    mockConnect.mockResolvedValue(undefined)
    mockClose.mockImplementation(function (this: { transport?: Transport }) {
      this.transport?.onclose?.()
      return Promise.resolve()
    })
    mockListTools.mockResolvedValue(listing('remote'))
    mockCallTool.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] })
    mockPing.mockResolvedValue({})
    ctx = await mountRegistry()
  })

  it('keeps instructions withdrawn when disposal interrupts initial discovery', async () => {
    const listingGate: PromiseWithResolvers<ReturnType<typeof listing>> = Promise.withResolvers()
    const instructionSpy = vi.spyOn(MockClient.prototype, 'getInstructions').mockReturnValue('Instructions after discovery.')
    mockListTools.mockImplementation(() => listingGate.promise)
    const handle = startConnection(ctx, stdioConfig(), resolveReconnectPolicy(undefined, 'reconnect'), new McpStatusCell(() => {}))
    try {
      await vi.waitFor(() => { expect(mockListTools).toHaveBeenCalled() })
      const disposing = handle.dispose()
      listingGate.resolve(listing('remote'))
      await disposing
      expect(handle.instructions()).toBe('')
    } finally {
      instructionSpy.mockRestore()
      listingGate.resolve(listing('remote'))
      await handle.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('records tool cleanup failure after transport closure and removes the tools', async () => {
    const register = ctx.tools.register.bind(ctx.tools)
    const spy = vi.spyOn(ctx.tools, 'register').mockImplementation((tool) => {
      const unregister = register(tool)
      return () => { unregister(); throw new Error('tool cleanup failed') }
    })
    const status = new McpStatusCell(() => {})
    const handle = startConnection(ctx, stdioConfig(), resolveReconnectPolicy(undefined, 'test'), status)
    try {
      await handle.ready
      expect(ctx.tools.get('mcp__srv__remote')).toBeDefined()
      await handle.dispose()
      expect(status.current()).toEqual({
        state: 'closed', result: { closeConfirmed: true, cleanupError: 'Error: tool cleanup failed' },
      })
      expect(ctx.tools.getAll()).toEqual([])
    } finally {
      spy.mockRestore()
      await handle.dispose()
    }
  })

  it('redacts resolved credentials from tool and resource failures when template expansion is enabled', async () => {
    await ctx.plugin(McpResources)
    await ctx.plugin(TestCredentials)
    ;(ctx.credentials as TestCredentials).values.set('MCP_TOKEN', 'private-token')
    const config = { ...stdioConfig({ enabled: false }), env: { TOKEN: '${credential:MCP_TOKEN}' }, expandTemplates: true }
    const handle = startConnection(ctx, config, resolveReconnectPolicy(config.reconnect, 'test'), new McpStatusCell(() => {}))
    try {
      await handle.ready
      ctx.mcpResources.register('srv', handle.resources)
      const failure = new Error('transport rejected private-token')
      mockCallTool.mockRejectedValue(failure)
      vi.spyOn(instances[0]!, 'listResources').mockRejectedValue(failure)
      vi.spyOn(instances[0]!, 'getServerCapabilities').mockReturnValue({ tools: {}, resources: {} })
      for (const name of ['mcp__srv__remote', 'list_mcp_resources']) {
        const result = await executeToolFixture(ctx, {
          name, arguments: name === 'list_mcp_resources' ? { server: 'srv' } : {},
          callId: nextCallId(), signal: testToolSignal,
        })
        expect(result.isError).toBe(true)
        if (!result.isError) throw new Error('expected transport failure')
        expect(result.error.message).toContain('transport rejected [redacted]')
        expect(result.error.message).not.toContain('private-token')
        expect(result.error.info).toEqual({ name: 'McpToolError', code: 'MCP_REQUEST_FAILED' })
      }
    } finally {
      await handle.dispose()
    }
  })

  it.each([true, false])('reports MCP tool error text for expandTemplates=%s, redacting resolved values', async (expandTemplates) => {
    await ctx.plugin(TestCredentials)
    ;(ctx.credentials as TestCredentials).values.set('MCP_TOKEN', 'test-secret')
    const config = { ...stdioConfig({ enabled: false }), env: { TOKEN: '${credential:MCP_TOKEN}' }, expandTemplates }
    const handle = startConnection(ctx, config, resolveReconnectPolicy(config.reconnect, 'test'), new McpStatusCell(() => {}))
    try {
      await handle.ready
      const message = 'upstream rejected Bearer test-secret'
      mockCallTool.mockResolvedValue({ isError: true, content: [{ type: 'text', text: message }] })
      const result = await executeToolFixture(ctx, { name: 'mcp__srv__remote', arguments: {}, callId: nextCallId(), signal: testToolSignal })
      expect(result.isError).toBe(true)
      if (!result.isError) throw new Error('expected MCP failure')
      expect(result.error.message).toBe(expandTemplates ? 'upstream rejected Bearer [redacted]' : message)
      expect(result.error.info).toEqual({ name: 'McpToolError', code: 'MCP_TOOL_ERROR' })
    } finally {
      await handle.dispose()
    }
  })

  it.each([
    [new ProtocolError(-32602, 'unknown window'), 'JSON-RPC error -32602: unknown window', 'MCP_REQUEST_FAILED'],
    [new SdkError(SdkErrorCode.ConnectionClosed, 'Connection closed'), 'CONNECTION_CLOSED: Connection closed', 'MCP_CONNECTION_CLOSED'],
    [new SdkError(SdkErrorCode.RequestTimeout, 'Request timed out'), 'REQUEST_TIMEOUT: Request timed out', 'MCP_TIMEOUT'],
    [new SdkError(SdkErrorCode.NotConnected, 'Not connected'), 'NOT_CONNECTED: Not connected', 'MCP_SERVER_UNAVAILABLE'],
    [new SdkError(SdkErrorCode.InvalidResult, 'bad result'), 'INVALID_RESULT: bad result', 'MCP_INVALID_RESULT'],
    [new SdkError(SdkErrorCode.SendFailed, 'write failed'), 'SEND_FAILED: write failed', 'MCP_REQUEST_FAILED'],
    [new TypeError('fetch failed'), 'TypeError: fetch failed', 'MCP_REQUEST_FAILED'],
  ] as const)('classifies a rejected tool call (%s), keeping the code when redacting', async (failure, detail, code) => {
    await ctx.plugin(TestCredentials)
    ;(ctx.credentials as TestCredentials).values.set('MCP_TOKEN', 'test-secret')
    for (const expandTemplates of [false, true]) {
      const config = { ...stdioConfig({ enabled: false }), env: { TOKEN: '${credential:MCP_TOKEN}' }, expandTemplates }
      const handle = startConnection(ctx, config, resolveReconnectPolicy(config.reconnect, 'test'), new McpStatusCell(() => {}))
      try {
        await handle.ready
        mockCallTool.mockRejectedValue(failure)
        const result = await executeToolFixture(ctx, { name: 'mcp__srv__remote', arguments: {}, callId: nextCallId(), signal: testToolSignal })
        expect(result.error).toEqual({
          message: `MCP tool "remote" failed: ${detail}`,
          info: { name: 'McpToolError', code },
        })
      } finally {
        await handle.dispose()
      }
    }
  })

  it('reports generation closure and caller cancellation during a tool call as their own failures', async () => {
    const handle = startConnection(ctx, stdioConfig({ enabled: false }), resolveReconnectPolicy({ enabled: false }, 'test'), new McpStatusCell(() => {}))
    try {
      await handle.ready
      const started: PromiseWithResolvers<void> = Promise.withResolvers()
      // The SDK rejects an aborted request as a timeout carrying the abort reason's text.
      mockCallTool.mockImplementation((_params, options) => new Promise((_resolve, reject) => {
        const { signal } = options as { signal: AbortSignal }
        signal.addEventListener('abort', () => { reject(new SdkError(SdkErrorCode.RequestTimeout, String(signal.reason))) })
        started.resolve()
      }))
      const caller = new AbortController()
      const cancelled = executeToolFixture(ctx, { name: 'mcp__srv__remote', arguments: {}, callId: nextCallId(), signal: caller.signal })
      await started.promise
      caller.abort()
      expect((await cancelled).error?.info).toEqual({ name: 'AbortError', code: 'ABORTED' })

      const closed = executeToolFixture(ctx, { name: 'mcp__srv__remote', arguments: {}, callId: nextCallId(), signal: testToolSignal })
      await vi.waitFor(() => { expect(mockCallTool).toHaveBeenCalledTimes(2) })
      instances[0]!.transport?.onclose?.()
      expect((await closed).error).toEqual({
        message: 'MCP connection closed',
        info: { name: 'McpLocalError', code: 'MCP_CONNECTION_CLOSED' },
      })

      // The closed generation's tools stay registered until re-sync; a new call is refused unsent.
      const calls = mockCallTool.mock.calls.length
      const unsent = await executeToolFixture(ctx, { name: 'mcp__srv__remote', arguments: {}, callId: nextCallId(), signal: testToolSignal })
      expect(unsent.error).toEqual({
        message: 'mcp-client(srv): server is disconnected',
        info: { name: 'McpToolError', code: 'MCP_SERVER_UNAVAILABLE' },
      })
      expect(mockCallTool).toHaveBeenCalledTimes(calls)
    } finally {
      await handle.dispose()
    }
  })

  const quickReconnect = (): Config => httpConfig({ initialDelayMs: 5, maxDelayMs: 40, maxAttempts: 5 })

  /** Connect over HTTP with a session id. */
  async function connectWithSession(
    config: Config,
  ): Promise<{ cell: McpStatusCell; client: InstanceType<typeof MockClient>; handle: ReturnType<typeof startConnection> }> {
    const cell = new McpStatusCell(() => {})
    const handle = startConnection(ctx, config, resolveReconnectPolicy(config.reconnect, 'test'), cell)
    onTestFinished(() => handle.dispose())
    await handle.ready
    const client = instances[0]!
    client.transport!.sessionId = 'session-1'
    return { cell, client, handle }
  }

  /** Connect over HTTP with a session id; the first tool call then meets a POST the server rejects for its session. */
  async function refuseFirstCall(
    config: Config,
  ): Promise<{ cell: McpStatusCell; expired: InstanceType<typeof MockClient>; dispose: () => Promise<void> }> {
    const { cell, client, handle } = await connectWithSession(config)
    rejectNextCall(client)
    return { cell, expired: client, dispose: () => handle.dispose() }
  }

  function callRemote(signal: AbortSignal = testToolSignal): ReturnType<typeof executeToolFixture> {
    return executeToolFixture(ctx, { name: 'mcp__srv__remote', arguments: { key: 'value' }, callId: nextCallId(), signal })
  }

  it.each([
    [404, 'Session not found'],
    [400, 'Bad Request: No valid session ID provided'],
    [400, 'Bad Request: Server not initialized'],
  ])('reconnects after the server rejects the session with %i "%s" and sends the rejected call again', async (status, text) => {
    const { cell, expired } = await refuseFirstCall(quickReconnect())
    mockCallTool.mockReset().mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] })
    rejectNextCall(expired, status, text)
    const reconnecting: string[] = []
    cell.onChange((value) => { if (value.state === 'reconnecting') reconnecting.push(value.lastError) })
    mockListTools.mockResolvedValue(listing('remote', 'revived'))

    expect(await callRemote()).toMatchObject({ isError: false, content: [{ type: 'text', text: 'ok' }] })

    expect(reconnecting).toEqual(['server session expired'])
    expect(cell.current()).toMatchObject({ state: 'connected', toolCount: 2 })
    expect(mockConnect).toHaveBeenCalledTimes(2)
    // The same request goes to the expired connection and once to its replacement.
    expect(mockCallTool.mock.calls.map(call => call[0])).toEqual(Array.from({ length: 2 }, () => ({ name: 'remote', arguments: { key: 'value' } })))
    expect(mockCallTool.mock.contexts).toEqual([instances[0], instances[1]])
  })

  it('sends again every call the server rejects before the reconnect delay ends, and no call still awaiting its answer then', async () => {
    const { cell, client: expired } = await connectWithSession(quickReconnect())
    const first: PromiseWithResolvers<void> = Promise.withResolvers()
    const later: PromiseWithResolvers<void> = Promise.withResolvers()
    // The other answers arrive after the first rejection, in a later turn of the event loop.
    cell.onChange((value) => { if (value.state === 'reconnecting') setImmediate(() => { later.resolve() }) })
    let sent = 0
    mockCallTool.mockImplementation(async function (this: unknown, _params, options) {
      if (this !== expired) return { content: [{ type: 'text', text: 'sent again' }] }
      const order = ++sent
      if (order === 5) return await unanswered(options)
      await (order === 1 ? first : later).promise
      return order === 4 ? { content: [{ type: 'text', text: 'answered' }] } : await rejected(expired)()
    })
    const calls = Array.from({ length: 5 }, () => callRemote())
    await vi.waitFor(() => { expect(mockCallTool).toHaveBeenCalledTimes(5) })
    first.resolve()

    const results = await Promise.all(calls)
    expect(results.filter(result => result.isError).map(result => result.error)).toEqual([SESSION_EXPIRED])
    const answers = results.filter(result => !result.isError).map(result => result.content)
    expect(answers).toHaveLength(4)
    // The server accepted this call; its result arrived while the expired connection stayed open.
    expect(answers).toContainEqual([{ type: 'text', text: 'answered' }])
    expect(mockCallTool.mock.contexts.slice(5)).toEqual([instances[1], instances[1], instances[1]])

    // An answer that arrives on the closed connection changes nothing.
    expired.onerror?.(postRejected(404, 'Session not found'))
    await sleep(30)
    expect(instances).toHaveLength(2)
    expect(mockConnect).toHaveBeenCalledTimes(2)
  })

  it('does not send again a call in flight when another request meets the expired session', async () => {
    const { client } = await connectWithSession(quickReconnect())
    mockCallTool.mockImplementationOnce((_params, options) => unanswered(options))
    const accepted = callRemote()
    await vi.waitFor(() => { expect(mockCallTool).toHaveBeenCalledTimes(1) })

    // The server accepted the call; what it rejects is the ping that follows a refused event stream.
    mockPing.mockImplementationOnce(rejected(client))
    client.onerror?.(eventStreamRefused(404))

    expect((await accepted).error).toEqual(SESSION_EXPIRED)
    await vi.waitFor(() => { expect(instances).toHaveLength(2) })
    await sleep(30)
    expect(mockCallTool).toHaveBeenCalledTimes(1)
  })

  it('reconnects once when the expired connection also reports that it closed', async () => {
    const { cell, client } = await connectWithSession(quickReconnect())
    client.onerror?.(postRejected(404, 'Session not found'))
    client.transport?.onclose?.()

    await vi.waitFor(() => { expect(cell.current()).toMatchObject({ state: 'connected' }) })
    await sleep(30)
    expect(instances).toHaveLength(2)
    expect(mockConnect).toHaveBeenCalledTimes(2)
  })

  it('reports a resource request the server rejected for its session as not run, and reconnects', async () => {
    await ctx.plugin(McpResources)
    const { cell, client, handle } = await connectWithSession(quickReconnect())
    ctx.mcpResources.register('srv', handle.resources)
    vi.spyOn(client, 'getServerCapabilities').mockReturnValue({ tools: {}, resources: {} })
    vi.spyOn(client, 'listResources').mockImplementation(rejected(client))

    const result = await executeToolFixture(ctx, {
      name: 'list_mcp_resources', arguments: { server: 'srv' }, callId: nextCallId(), signal: testToolSignal,
    })
    expect(result.error).toEqual(SESSION_EXPIRED_NOT_RUN)
    await vi.waitFor(() => { expect(instances).toHaveLength(2) })
    await vi.waitFor(() => { expect(cell.current()).toMatchObject({ state: 'connected' }) })
  })

  it('reconnects without a re-sync failure report when the tool listing meets an expired session', async () => {
    const { errors } = captureLogs(ctx)
    const { cell } = await connectWithSession(quickReconnect())
    mockListTools.mockImplementationOnce(rejected(instances[0]!))
    const notify = mockSetNotificationHandler.mock.calls[0]![1] as () => void
    notify()

    await vi.waitFor(() => { expect(instances).toHaveLength(2) })
    await vi.waitFor(() => { expect(cell.current()).toMatchObject({ state: 'connected' }) })
    expect(mockListTools).toHaveBeenCalledTimes(3)
    expect(errors.some(line => line.includes('tool re-sync failed'))).toBe(false)
  })

  it('reports the rejected call as not run when reconnect is disabled', async () => {
    const { cell } = await refuseFirstCall(httpConfig({ enabled: false }))
    expect((await callRemote()).error).toEqual(SESSION_EXPIRED_NOT_RUN)
    expect(cell.current()).toEqual({ state: 'failed', reason: 'reconnect-disabled', lastError: 'server session expired' })
    expect(mockCallTool).toHaveBeenCalledTimes(1)
  })

  it('reports the rejected call as not run when the next connection attempt fails', async () => {
    const { cell } = await refuseFirstCall(quickReconnect())
    mockConnect.mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
    expect((await callRemote()).error).toEqual(SESSION_EXPIRED_NOT_RUN)
    expect(mockCallTool).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => { expect(cell.current()).toMatchObject({ state: 'connected' }) })
    expect(mockCallTool).toHaveBeenCalledTimes(1)
  })

  it('reports the rejected call as not run when the new connection does not list the tool', async () => {
    const { cell } = await refuseFirstCall(quickReconnect())
    mockListTools.mockResolvedValue(listing('revived'))
    expect((await callRemote()).error).toEqual(SESSION_EXPIRED_NOT_RUN)
    expect(cell.current()).toMatchObject({ state: 'connected', toolCount: 1 })
    expect(mockCallTool).toHaveBeenCalledTimes(1)
  })

  it('sends the rejected call again once, also when the new session is rejected', async () => {
    await refuseFirstCall(quickReconnect())
    mockCallTool.mockImplementationOnce(function (this: InstanceType<typeof MockClient>) {
      this.transport!.sessionId = 'session-2'
      const error = postRejected(404, 'Session not found')
      this.onerror?.(error)
      return Promise.reject(error)
    })
    expect((await callRemote()).error).toEqual(SESSION_EXPIRED_NOT_RUN)
    expect(mockCallTool.mock.contexts).toEqual([instances[0], instances[1]])
    await vi.waitFor(() => { expect(instances).toHaveLength(3) })
    await sleep(30)
    expect(mockCallTool).toHaveBeenCalledTimes(2)
  })

  it('reports another failure of the call sent again unchanged', async () => {
    await refuseFirstCall(quickReconnect())
    mockCallTool.mockRejectedValueOnce(new ProtocolError(-32602, 'Invalid params'))
    expect((await callRemote()).error).toMatchObject({
      message: 'MCP tool "remote" failed: JSON-RPC error -32602: Invalid params',
      info: { name: 'McpToolError', code: 'MCP_REQUEST_FAILED' },
    })
    expect(mockCallTool).toHaveBeenCalledTimes(2)
  })

  describe('while a rejected call waits for the new connection', () => {
    const waiting = (): Config => httpConfig({ initialDelayMs: 10_000, maxDelayMs: 10_000, maxAttempts: 5 })

    it('ends the call with its cancellation when the caller cancels', async () => {
      const { cell } = await refuseFirstCall(waiting())
      const caller = new AbortController()
      const cancelled = callRemote(caller.signal)
      await vi.waitFor(() => { expect(cell.current()).toMatchObject({ state: 'reconnecting' }) })
      caller.abort()
      expect((await cancelled).error?.info).toEqual({ name: 'AbortError', code: 'ABORTED' })
      expect(mockCallTool).toHaveBeenCalledTimes(1)
    })

    it('reports the call as not run when its timeout elapses first', async () => {
      await refuseFirstCall({ ...waiting(), toolCallTimeoutMs: 20 })
      expect((await callRemote()).error).toEqual(SESSION_EXPIRED_NOT_RUN)
      expect(mockCallTool).toHaveBeenCalledTimes(1)
    })

    it('reports the call as not run when the client is disposed', async () => {
      const { cell, dispose } = await refuseFirstCall(waiting())
      const pending = callRemote()
      await vi.waitFor(() => { expect(cell.current()).toMatchObject({ state: 'reconnecting' }) })
      await dispose()
      expect((await pending).error).toEqual(SESSION_EXPIRED_NOT_RUN)
      expect(mockCallTool).toHaveBeenCalledTimes(1)
    })

    it('sends a call that starts meanwhile to the expired connection, and again on the new one', async () => {
      const { cell, expired } = await refuseFirstCall(waiting())
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      onTestFinished(() => { vi.useRealTimers() })
      const waited = callRemote()
      await vi.waitFor(() => { expect(cell.current()).toMatchObject({ state: 'reconnecting' }) })
      rejectNextCall(expired)
      const meanwhile = callRemote()
      await vi.waitFor(() => { expect(mockCallTool).toHaveBeenCalledTimes(2) })

      await vi.advanceTimersByTimeAsync(10_000)
      expect((await waited).isError).toBe(false)
      expect((await meanwhile).isError).toBe(false)
      expect(mockCallTool.mock.contexts).toEqual([instances[0], instances[0], instances[1], instances[1]])
    })

    it('keeps the call waiting when the expired connection lists its tools meanwhile', async () => {
      const { cell } = await refuseFirstCall(waiting())
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      onTestFinished(() => { vi.useRealTimers() })
      const waited = callRemote()
      await vi.waitFor(() => { expect(cell.current()).toMatchObject({ state: 'reconnecting' }) })
      const states: string[] = []
      cell.onChange((value) => { states.push(value.state) })
      const notify = mockSetNotificationHandler.mock.calls[0]![1] as () => void
      notify()
      await vi.waitFor(() => { expect(mockListTools).toHaveBeenCalledTimes(2) })

      await vi.advanceTimersByTimeAsync(10_000)
      expect((await waited).isError).toBe(false)
      expect(states).toEqual(['connecting', 'connected'])
      expect(mockCallTool.mock.contexts).toEqual([instances[0], instances[1]])
    })
  })

  it('does not send a rejected call again after its caller cancelled it', async () => {
    const { expired } = await refuseFirstCall(quickReconnect())
    const caller = new AbortController()
    mockCallTool.mockReset().mockImplementationOnce(() => {
      caller.abort()
      const error = postRejected(404, 'Session not found')
      expired.onerror?.(error)
      return Promise.reject(error)
    })
    expect((await callRemote(caller.signal)).error?.info).toEqual({ name: 'AbortError', code: 'ABORTED' })
    await vi.waitFor(() => { expect(instances).toHaveLength(2) })
    await sleep(30)
    expect(mockCallTool).toHaveBeenCalledTimes(1)
  })

  it('keeps the connection when a rejected request does not mean an expired session', async () => {
    const cell = new McpStatusCell(() => {})
    const config = httpConfig({ initialDelayMs: 5, maxDelayMs: 40, maxAttempts: 5 })
    const listed: PromiseWithResolvers<ReturnType<typeof listing>> = Promise.withResolvers()
    mockListTools.mockImplementationOnce(() => listed.promise)
    const handle = startConnection(ctx, config, resolveReconnectPolicy(config.reconnect, 'test'), cell)
    try {
      await vi.waitFor(() => { expect(mockListTools).toHaveBeenCalled() })
      const client = instances[0]!
      // Startup has not completed: the session id exists, but tool discovery is still pending.
      client.transport!.sessionId = 'session-1'
      client.onerror?.(postRejected(404, 'Session not found'))
      listed.resolve(listing('remote'))
      await handle.ready
      expect(cell.current()).toMatchObject({ state: 'connected' })

      // A server that validates requests answers a malformed one with 400.
      rejectNextCall(client, 400, 'Bad Request: invalid JSON')
      const failed = await executeToolFixture(ctx, { name: 'mcp__srv__remote', arguments: {}, callId: nextCallId(), signal: testToolSignal })
      expect(failed.error?.info).toEqual({ name: 'McpToolError', code: 'MCP_REQUEST_FAILED' })

      delete client.transport!.sessionId
      client.onerror?.(postRejected(404, 'Not Found'))
      client.onerror?.(eventStreamRefused(404))

      await sleep(30)
      expect(cell.current()).toMatchObject({ state: 'connected' })
      expect(instances).toHaveLength(1)
      expect(mockPing).not.toHaveBeenCalled()
    } finally {
      listed.resolve(listing('remote'))
      await handle.dispose()
    }
  })

  it('asks the server with a ping after a refused event stream and reconnects only when the ping meets an expired session', async () => {
    const config = httpConfig({ initialDelayMs: 5, maxDelayMs: 40, maxAttempts: 5 })
    const handle = startConnection(ctx, config, resolveReconnectPolicy(config.reconnect, 'test'), new McpStatusCell(() => {}))
    try {
      await handle.ready
      const client = instances[0]!
      client.transport!.sessionId = 'session-1'

      // A server without an event stream refuses the GET while the session is alive.
      client.onerror?.(eventStreamRefused(404))
      await vi.waitFor(() => { expect(mockPing).toHaveBeenCalledTimes(1) })
      expect(mockPing).toHaveBeenLastCalledWith({ signal: expect.any(AbortSignal) as AbortSignal, timeout: 60_000 })

      // A ping that fails for another reason says nothing about the session.
      mockPing.mockRejectedValueOnce(new TypeError('fetch failed'))
      client.onerror?.(eventStreamRefused(404))
      await vi.waitFor(() => { expect(mockPing).toHaveBeenCalledTimes(2) })
      await sleep(30)
      expect(instances).toHaveLength(1)

      mockPing.mockImplementationOnce(rejected(client))
      client.onerror?.(eventStreamRefused(404))
      await vi.waitFor(() => { expect(instances).toHaveLength(2) })
      expect(mockPing).toHaveBeenCalledTimes(3)
    } finally {
      await handle.dispose()
    }
  })

  it('reports an expired session as a lost connection when reconnect is disabled', async () => {
    const { errors } = captureLogs(ctx)
    const cell = new McpStatusCell(() => {})
    const config = httpConfig({ enabled: false })
    const handle = startConnection(ctx, config, resolveReconnectPolicy(config.reconnect, 'test'), cell)
    try {
      await handle.ready
      instances[0]!.transport!.sessionId = 'session-1'
      instances[0]!.onerror?.(postRejected(404, 'Session not found'))

      await vi.waitFor(() => {
        expect(cell.current()).toEqual({ state: 'failed', reason: 'reconnect-disabled', lastError: 'server session expired' })
      })
      expect(errors.some(line => line.includes('connection lost and reconnect is disabled'))).toBe(true)
      expect(ctx.tools.get('mcp__srv__remote')).toBeDefined()
      expect(mockConnect).toHaveBeenCalledTimes(1)
      // The expired connection is closed although no reconnect follows.
      await vi.waitFor(() => { expect(mockClose).toHaveBeenCalledTimes(1) })
    } finally {
      await handle.dispose()
    }
  })

  it('gives up when each new session expires inside the stability window', async () => {
    const cell = new McpStatusCell(() => {})
    const config = httpConfig({ initialDelayMs: 2, maxDelayMs: 10_000, maxAttempts: 1 })
    const handle = startConnection(ctx, config, resolveReconnectPolicy(config.reconnect, 'test'), cell)
    try {
      await handle.ready
      instances[0]!.transport!.sessionId = 'session-1'
      instances[0]!.onerror?.(postRejected(404, 'Session not found'))
      await vi.waitFor(() => { expect(instances).toHaveLength(2) })
      await vi.waitFor(() => { expect(cell.current()).toMatchObject({ state: 'connected' }) })

      instances[1]!.transport!.sessionId = 'session-2'
      instances[1]!.onerror?.(postRejected(404, 'Session not found'))
      await vi.waitFor(() => {
        expect(cell.current()).toEqual({ state: 'failed', reason: 'gave-up', lastError: 'server session expired' })
      })
      await vi.waitFor(() => { expect(ctx.tools.get('mcp__srv__remote')).toBeUndefined() })
      await vi.waitFor(() => { expect(mockClose).toHaveBeenCalledTimes(2) })
      expect(instances).toHaveLength(2)
    } finally {
      await handle.dispose()
    }
  })

  it('publishes no tools when disposal follows connection completion before discovery', async () => {
    const connected: PromiseWithResolvers<void> = Promise.withResolvers()
    const continueStartup: PromiseWithResolvers<void> = Promise.withResolvers()
    // oxlint-disable-next-line typescript/unbound-method -- the wrapper supplies the same generation receiver.
    const connect = McpGeneration.prototype.connect
    const spy = vi.spyOn(McpGeneration.prototype, 'connect').mockImplementation(async function (this: McpGeneration, ...args) {
      await connect.apply(this, args)
      connected.resolve()
      await continueStartup.promise
    })
    const handle = startConnection(ctx, stdioConfig(), resolveReconnectPolicy(undefined, 'test'), new McpStatusCell(() => {}))
    try {
      await connected.promise
      const disposing = handle.dispose()
      continueStartup.resolve()
      await disposing
      expect(mockClose).toHaveBeenCalledTimes(1)
      expect(mockListTools).not.toHaveBeenCalled()
      expect(ctx.tools.getAll()).toEqual([])
    } finally {
      continueStartup.resolve()
      spy.mockRestore()
      await handle.dispose()
    }
  })

  it('starts no retry when a status observer disposes during reconnect scheduling', async () => {
    vi.useFakeTimers()
    const status = new McpStatusCell(() => {})
    const config = stdioConfig({ initialDelayMs: 5, maxDelayMs: 10, maxAttempts: 2 })
    const handle = startConnection(ctx, config, resolveReconnectPolicy(config.reconnect, 'test'), status)
    let disposing: Promise<void> | undefined
    status.onChange((value) => { if (value.state === 'reconnecting') disposing = handle.dispose() })
    try {
      await handle.ready
      instances[0]!.transport?.onclose?.()
      await vi.advanceTimersByTimeAsync(5)
      await disposing
      expect(status.current()).toEqual({ state: 'closed', result: { closeConfirmed: true } })
      expect(instances).toHaveLength(1)
      expect(ctx.tools.getAll()).toEqual([])
    } finally {
      await handle.dispose()
      vi.useRealTimers()
    }
  })

  it('rejects resource reads while a replacement connection is still negotiating', async () => {
    await ctx.plugin(McpResources)
    const config = stdioConfig({ initialDelayMs: 2, maxDelayMs: 8, maxAttempts: 2 })
    const handle = startConnection(ctx, config, resolveReconnectPolicy(config.reconnect, 'reconnect'), new McpStatusCell(() => {}))
    const reconnectGate: PromiseWithResolvers<void> = Promise.withResolvers()
    try {
      await handle.ready
      ctx.mcpResources.register('srv', handle.resources)
      mockConnect.mockImplementationOnce(() => reconnectGate.promise)
      instances[0]!.transport?.onclose?.()
      await vi.waitFor(() => { expect(instances).toHaveLength(2) })
      const result = await executeToolFixture(ctx, {
        name: 'list_mcp_resources', arguments: { server: 'srv' },
        callId: nextCallId(), signal: testToolSignal,
      })
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result.content)).toContain('server is disconnected')
      expect(result.error?.info).toEqual({ name: 'McpToolError', code: 'MCP_SERVER_UNAVAILABLE' })
    } finally {
      reconnectGate.resolve()
      await handle.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('reconnects after a transport close, re-syncs tools through the new generation, and serves calls', async () => {
    const { warns, infos } = captureLogs(ctx)
    await apply(ctx, stdioConfig({ initialDelayMs: 5, maxDelayMs: 40, maxAttempts: 5 }))
    await vi.waitFor(() => { expect(ctx.tools.get('mcp__srv__remote')).toBeDefined() })
    expect(instances).toHaveLength(1)

    // The recovered server advertises a different list: the swap must neither
    // duplicate nor leak the pre-crash generation.
    mockListTools.mockResolvedValue(listing('revived'))
    instances[0]!.transport?.onclose?.()

    await vi.waitFor(() => { expect(ctx.tools.get('mcp__srv__revived')).toBeDefined() })
    expect(ctx.tools.get('mcp__srv__remote')).toBeUndefined()
    expect(instances).toHaveLength(2)
    expect(mockConnect).toHaveBeenCalledTimes(2)

    // Post-recovery calls execute through the re-registered definition.
    const result = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: nextCallId(), name: 'mcp__srv__revived', arguments: {},
    })
    expect(result.isError).toBe(false)

    // User-visible state: reconnecting and recovered are distinct lines.
    expect(warns.some(line => line.includes('reconnecting in 5ms (attempt 1/5)'))).toBe(true)
    expect(infos.some(line => line.includes('reconnected and re-synced tools'))).toBe(true)

    // A late close signal from the replaced generation is ignored.
    instances[0]!.transport?.onclose?.()
    await sleep(30)
    expect(instances).toHaveLength(2)
  })

  it('a startup listing that outlives the budget publishes no tools', async () => {
    vi.useFakeTimers()
    const { errors } = captureLogs(ctx)
    const gate: PromiseWithResolvers<unknown> = Promise.withResolvers()
    mockListTools.mockImplementation(() => gate.promise)
    const applying = apply(ctx, { ...stdioConfig({ enabled: false }), startupTimeoutMs: 40 })
    try {
      await vi.advanceTimersByTimeAsync(40)
      expect(mockClose).toHaveBeenCalledTimes(1)
      gate.resolve(listing('late'))
      await applying
      expect(errors.some(line => line.includes('no tools were registered'))).toBe(true)
      expect(ctx.tools.get('mcp__srv__late')).toBeUndefined()
    } finally {
      gate.resolve(listing('late'))
      await applying
      vi.useRealTimers()
    }
  })

  it('stops at the failure cap, unregisters the tools, and reports final failure', async () => {
    const { warns, errors } = captureLogs(ctx)
    await apply(ctx, stdioConfig({ initialDelayMs: 2, maxDelayMs: 8, maxAttempts: 2 }))
    await vi.waitFor(() => { expect(ctx.tools.get('mcp__srv__remote')).toBeDefined() })

    mockConnect.mockRejectedValue(new Error('server gone'))
    instances[0]!.transport?.onclose?.()

    await vi.waitFor(() => {
      expect(errors.some(line => line.includes('giving up after 2 consecutive failed reconnect attempts'))).toBe(true)
    })
    // Stale tools do not leak past final failure.
    expect(ctx.tools.get('mcp__srv__remote')).toBeUndefined()
    // Initial connect + exactly maxAttempts reconnect attempts.
    expect(mockConnect).toHaveBeenCalledTimes(3)
    expect(warns.some(line => line.includes('connection attempt failed: Error: server gone'))).toBe(true)
    expect(warns.some(line => line.includes('connection failed; retrying in 4ms (attempt 2/2)'))).toBe(true)
    await sleep(30)
    expect(mockConnect).toHaveBeenCalledTimes(3)
  })

  it('waits for an in-flight re-sync before retrying and removes its late tools', async () => {
    const { errors } = captureLogs(ctx)
    await apply(ctx, stdioConfig({ initialDelayMs: 2, maxDelayMs: 8, maxAttempts: 1 }))
    await vi.waitFor(() => { expect(ctx.tools.get('mcp__srv__remote')).toBeDefined() })

    const gate: PromiseWithResolvers<unknown> = Promise.withResolvers()
    mockListTools.mockImplementation(() => gate.promise)
    const handler = mockSetNotificationHandler.mock.calls[0]![1] as () => void
    handler()
    await vi.waitFor(() => { expect(mockListTools).toHaveBeenCalledTimes(2) })

    mockConnect.mockRejectedValue(new Error('server gone'))
    instances[0]!.transport?.onclose?.()
    expect(mockConnect).toHaveBeenCalledTimes(1)
    gate.resolve(listing('late'))
    await vi.waitFor(() => {
      expect(errors.some(line => line.includes('giving up after 1 consecutive failed reconnect attempts'))).toBe(true)
    })
    await vi.waitFor(() => {
      expect(ctx.tools.get('mcp__srv__remote')).toBeUndefined()
      expect(ctx.tools.get('mcp__srv__late')).toBeUndefined()
    })
    expect(mockConnect).toHaveBeenCalledTimes(2)
  })

  it('does not start a replacement until a failed generation reports that it closed', async () => {
    const { warns } = captureLogs(ctx)
    mockConnect.mockRejectedValueOnce(new Error('initialize failed'))
    // Model the SDK's fire-and-forget close after initialize fails: the
    // harness's second close call returns, but the child has not exited yet.
    mockClose.mockResolvedValue(undefined)

    const applying = apply(ctx, stdioConfig({ initialDelayMs: 2, maxDelayMs: 8, maxAttempts: 2 }))
    await vi.waitFor(() => { expect(mockClose).toHaveBeenCalled() })
    await sleep(30)
    expect(instances).toHaveLength(1)

    instances[0]!.transport?.onclose?.()
    mockClose.mockImplementation(function (this: { transport?: Transport }) {
      this.transport?.onclose?.()
      return Promise.resolve()
    })
    await applying
    await vi.waitFor(() => { expect(instances).toHaveLength(2) })
    expect(warns.some(line => line.includes('connection failed; retrying in 2ms (attempt 1/2)'))).toBe(true)
  })

  it('stops reconnecting when a failed generation never reports that it closed', async () => {
    vi.useFakeTimers()
    try {
      captureLogs(ctx)
      mockConnect.mockRejectedValue(new Error('initialize failed'))
      mockClose.mockResolvedValue(undefined)

      const applying = apply(ctx, stdioConfig({ initialDelayMs: 2, maxDelayMs: 8, maxAttempts: 2 }))
      await vi.advanceTimersByTimeAsync(5_000)
      await applying

      expect(instances).toHaveLength(1)
      expect(connectionStatusOf(ctx.fiber)!.current()).toMatchObject({ state: 'failed', reason: 'unclosed-generation' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('suppresses retry reporting when disposal owns a pending connect rejection', async () => {
    const { warns } = captureLogs(ctx)
    const gate: PromiseWithResolvers<void> = Promise.withResolvers()
    mockConnect.mockImplementation(() => gate.promise)
    const handle = startConnection(ctx, stdioConfig(), resolveReconnectPolicy(undefined, 'reconnect'), new McpStatusCell(() => {}))
    await vi.waitFor(() => { expect(mockConnect).toHaveBeenCalledTimes(1) })

    const disposing = handle.dispose()
    gate.reject(new Error('disposed connect'))
    await disposing
    await handle.ready

    expect(warns.some(line => line.includes('connection attempt failed'))).toBe(false)
    expect(instances).toHaveLength(1)
  })

  it('stops reconnecting when disposal overlaps failed-generation cleanup', async () => {
    vi.useFakeTimers()
    const entered: PromiseWithResolvers<void> = Promise.withResolvers()
    const closed: PromiseWithResolvers<void> = Promise.withResolvers()
    const { warns } = captureLogs(ctx)
    mockConnect.mockRejectedValue(new Error('initialize failed'))
    mockClose.mockImplementation(async function (this: { transport?: Transport }) {
      entered.resolve()
      await closed.promise
      this.transport?.onclose?.()
    })
    const handle = startConnection(ctx, stdioConfig(), resolveReconnectPolicy(undefined, 'reconnect'), new McpStatusCell(() => {}))
    try {
      await entered.promise
      expect(warns.some(line => line.includes('connection attempt failed'))).toBe(false)
      const disposing = handle.dispose()
      closed.resolve()
      await disposing
      await handle.ready
      await vi.runAllTimersAsync()
      expect(instances).toHaveLength(1)
      expect(mockListTools).not.toHaveBeenCalled()
      expect(warns.some(line => line.includes('retrying'))).toBe(false)
    } finally {
      closed.resolve()
      await handle.dispose()
      await ctx.fiber.dispose()
      vi.useRealTimers()
    }
  })

  it.each(['connect', 'discovery'] as const)('bounds disposal during %s when the transport never reports closure', async (phase) => {
    vi.useFakeTimers()
    try {
      const { errors } = captureLogs(ctx)
      const gate: PromiseWithResolvers<void> = Promise.withResolvers()
      if (phase === 'connect') mockConnect.mockImplementation(() => gate.promise)
      else mockListTools.mockImplementation(() => gate.promise.then(() => listing('late')))
      mockClose.mockResolvedValue(undefined)
      const handle = startConnection(ctx, stdioConfig(), resolveReconnectPolicy(undefined, 'reconnect'), new McpStatusCell(() => {}))
      await vi.advanceTimersByTimeAsync(0)

      const disposing = handle.dispose()
      await vi.advanceTimersByTimeAsync(5_000)
      gate.resolve()
      await vi.advanceTimersByTimeAsync(5_000)
      await disposing

      expect(mockListTools).toHaveBeenCalledTimes(phase === 'connect' ? 0 : 1)
      expect(ctx.tools.get('mcp__srv__late')).toBeUndefined()
      expect(errors.some(line => line.includes('cleanup incomplete'))).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('closes the raw transport while SDK attachment is still pending', async () => {
    const gate: PromiseWithResolvers<void> = Promise.withResolvers()
    let pendingTransport: Transport | undefined
    mockConnect.mockImplementation(function (this: InstanceType<typeof MockClient>) {
      pendingTransport = this.transport
      this.transport = undefined
      return gate.promise.then(() => { this.transport = pendingTransport })
    })
    const handle = startConnection(ctx, stdioConfig(), resolveReconnectPolicy(undefined, 'reconnect'), new McpStatusCell(() => {}))
    try {
      await vi.waitFor(() => { expect(mockConnect).toHaveBeenCalledTimes(1) })
      const close = vi.spyOn(pendingTransport!, 'close')
      const disposing = handle.dispose()
      gate.resolve()
      await disposing
      expect(close).toHaveBeenCalledTimes(1)
      expect(mockClose).not.toHaveBeenCalled()
      expect(mockListTools).not.toHaveBeenCalled()
    } finally {
      gate.resolve()
      await handle.dispose()
    }
  })

  it('discards a queued tool refresh when disposal starts before it runs', async () => {
    const handle = startConnection(ctx, stdioConfig(), resolveReconnectPolicy(undefined, 'reconnect'), new McpStatusCell(() => {}))
    await handle.ready
    const notify = mockSetNotificationHandler.mock.calls[0]![1] as () => void
    notify()
    await handle.dispose()
    expect(mockListTools).toHaveBeenCalledTimes(1)
    expect(ctx.tools.get('mcp__srv__remote')).toBeUndefined()
  })

  it('dispose during the backoff wait cancels the pending reconnect', async () => {
    await apply(ctx, stdioConfig({ initialDelayMs: 60_000, maxDelayMs: 60_000, maxAttempts: 5 }))
    await vi.waitFor(() => { expect(ctx.tools.get('mcp__srv__remote')).toBeDefined() })

    instances[0]!.transport?.onclose?.()
    // Now waiting out a 60s backoff; disposal must return promptly anyway.
    await ctx.fiber.dispose()
    await sleep(30)
    expect(mockConnect).toHaveBeenCalledTimes(1)
    expect(instances).toHaveLength(1)
  })

  it('a transport close after dispose schedules nothing', async () => {
    const fiber = ctx.plugin({ name: 'mcp-client', inject: ['tools'], apply }, stdioConfig())
    await vi.waitFor(() => { expect(ctx.tools.get('mcp__srv__remote')).toBeDefined() })

    await fiber.dispose()
    expect(ctx.tools.get('mcp__srv__remote')).toBeUndefined()

    // The disposer's client.close() fires onclose in the real SDK.
    instances[0]!.transport?.onclose?.()
    await sleep(30)
    expect(instances).toHaveLength(1)
    expect(mockConnect).toHaveBeenCalledTimes(1)
  })

  it('reconnect disabled keeps the registered tools and reports manual recovery', async () => {
    const { errors } = captureLogs(ctx)
    await apply(ctx, stdioConfig({ enabled: false }))
    await vi.waitFor(() => { expect(ctx.tools.get('mcp__srv__remote')).toBeDefined() })

    instances[0]!.transport?.onclose?.()
    await sleep(30)
    expect(mockConnect).toHaveBeenCalledTimes(1)
    // Pre-reconnect contract: the generation stays registered until disposal.
    expect(ctx.tools.get('mcp__srv__remote')).toBeDefined()
    expect(errors.some(line => line.includes('connection lost and reconnect is disabled'))).toBe(true)
  })
  it('reconnect disabled after a failed initial connect reports no registered tools', async () => {
    const { errors } = captureLogs(ctx)
    mockConnect.mockRejectedValue(new Error('refused'))
    await apply(ctx, stdioConfig({ enabled: false }))
    await sleep(30)
    expect(ctx.tools.get('mcp__srv__remote')).toBeUndefined()
    expect(errors.some(line => line.includes('connection failed and reconnect is disabled'))).toBe(true)
    expect(errors.some(line => line.includes('no tools were registered'))).toBe(true)
  })

  it('an uptime past the stability window resets the attempt budget', async () => {
    const { errors } = captureLogs(ctx)
    await apply(ctx, stdioConfig({ initialDelayMs: 2, maxDelayMs: 30, maxAttempts: 1 }))
    await vi.waitFor(() => { expect(ctx.tools.get('mcp__srv__remote')).toBeDefined() })

    instances[0]!.transport?.onclose?.()
    await vi.waitFor(() => { expect(instances).toHaveLength(2) })
    await vi.waitFor(() => { expect(ctx.tools.get('mcp__srv__remote')).toBeDefined() })

    // Outlive the stability window (= maxDelayMs), then crash again: the
    // budget restarts at attempt 1 instead of exceeding maxAttempts.
    await sleep(40)
    instances[1]!.transport?.onclose?.()
    await vi.waitFor(() => { expect(instances).toHaveLength(3) })
    await vi.waitFor(() => { expect(ctx.tools.get('mcp__srv__remote')).toBeDefined() })
    expect(errors).toHaveLength(0)
  })

  it('a crash loop with briefly successful connects still exhausts the cap', async () => {
    const { errors } = captureLogs(ctx)
    await apply(ctx, stdioConfig({ initialDelayMs: 2, maxDelayMs: 10_000, maxAttempts: 1 }))
    await vi.waitFor(() => { expect(ctx.tools.get('mcp__srv__remote')).toBeDefined() })

    // Crash, recover (attempt 1 of 1), crash again well inside the stability
    // window: the successful connect must not launder the budget.
    instances[0]!.transport?.onclose?.()
    await vi.waitFor(() => { expect(instances).toHaveLength(2) })
    await vi.waitFor(() => { expect(ctx.tools.get('mcp__srv__remote')).toBeDefined() })
    instances[1]!.transport?.onclose?.()

    await vi.waitFor(() => {
      expect(errors.some(line => line.includes('giving up after 1 consecutive failed reconnect attempts'))).toBe(true)
    })
    expect(instances).toHaveLength(2)
    expect(ctx.tools.get('mcp__srv__remote')).toBeUndefined()
  })

  it('a connect rejection racing its own transport close schedules exactly one retry per attempt', async () => {
    const { errors } = captureLogs(ctx)
    await apply(ctx, stdioConfig({ initialDelayMs: 2, maxDelayMs: 8, maxAttempts: 3 }))
    await vi.waitFor(() => { expect(ctx.tools.get('mcp__srv__remote')).toBeDefined() })

    // Each reconnect attempt sees the stdio transport die (onclose) AND its
    // connect() reject — the real SDK emits both for a spawn failure.
    mockConnect.mockImplementation(async () => {
      instances.at(-1)!.transport?.onclose?.()
      throw new Error('spawn failed')
    })
    instances[0]!.transport?.onclose?.()

    await vi.waitFor(() => {
      expect(errors.some(line => line.includes('giving up after 3 consecutive failed reconnect attempts'))).toBe(true)
    })
    // Initial generation + exactly one generation per budgeted attempt: a
    // double-scheduled retry would create more.
    expect(instances).toHaveLength(4)
    expect(errors.filter(line => line.includes('giving up')).length).toBe(1)
  })

  it('a transport that closes during a resolving connect registers nothing from the dead generation', async () => {
    await apply(ctx, stdioConfig({ initialDelayMs: 2, maxDelayMs: 8, maxAttempts: 2 }))
    await vi.waitFor(() => { expect(ctx.tools.get('mcp__srv__remote')).toBeDefined() })
    expect(mockListTools).toHaveBeenCalledTimes(1)

    mockConnect.mockImplementation(async () => {
      instances.at(-1)!.transport?.onclose?.()
    })
    instances[0]!.transport?.onclose?.()

    await vi.waitFor(() => { expect(ctx.tools.get('mcp__srv__remote')).toBeUndefined() })
    // The dead generations never reached tool discovery.
    expect(mockListTools).toHaveBeenCalledTimes(1)
  })

  it('dispose during an in-flight initial sync quiesces without leaking tools', async () => {
    const fiber = ctx.plugin({ name: 'mcp-client', inject: ['tools'], apply }, stdioConfig({ initialDelayMs: 2, maxDelayMs: 8, maxAttempts: 5 }))
    await vi.waitFor(() => { expect(ctx.tools.get('mcp__srv__remote')).toBeDefined() })

    // Block the reconnect attempt's tool discovery until after dispose starts.
    const gate: PromiseWithResolvers<unknown> = Promise.withResolvers()
    mockListTools.mockImplementation(() => gate.promise)
    instances[0]!.transport?.onclose?.()
    await vi.waitFor(() => { expect(mockListTools).toHaveBeenCalledTimes(2) })

    const disposing = fiber.dispose()
    await sleep(10)
    gate.resolve(listing('late'))
    await disposing

    // The late sync's swap ran, then disposal unregistered its result: no
    // generation survives the plugin.
    expect(ctx.tools.get('mcp__srv__remote')).toBeUndefined()
    expect(ctx.tools.get('mcp__srv__late')).toBeUndefined()
  })

  it('a re-sync failing because dispose closed the transport stays silent', async () => {
    const { errors } = captureLogs(ctx)
    const fiber = ctx.plugin({ name: 'mcp-client', inject: ['tools'], apply }, stdioConfig())
    await vi.waitFor(() => { expect(ctx.tools.get('mcp__srv__remote')).toBeDefined() })

    const gate: PromiseWithResolvers<unknown> = Promise.withResolvers()
    mockListTools.mockImplementation(() => gate.promise)
    const handler = mockSetNotificationHandler.mock.calls[0]![1] as () => void
    handler()
    await vi.waitFor(() => { expect(mockListTools).toHaveBeenCalledTimes(2) })

    const disposing = fiber.dispose()
    await sleep(10)
    gate.reject(new Error('Connection closed'))
    await disposing

    expect(errors.some(line => line.includes('tool re-sync failed'))).toBe(false)
  })

  it('a stale notification handler from a replaced generation is ignored', async () => {
    await apply(ctx, stdioConfig({ initialDelayMs: 2, maxDelayMs: 8, maxAttempts: 5 }))
    await vi.waitFor(() => { expect(ctx.tools.get('mcp__srv__remote')).toBeDefined() })

    instances[0]!.transport?.onclose?.()
    await vi.waitFor(() => { expect(instances).toHaveLength(2) })
    await vi.waitFor(() => { expect(ctx.tools.get('mcp__srv__remote')).toBeDefined() })
    const listCalls = mockListTools.mock.calls.length

    const staleHandler = mockSetNotificationHandler.mock.calls[0]![1] as () => void
    staleHandler()
    expect(mockListTools).toHaveBeenCalledTimes(listCalls)
  })
})

// ---- Policy resolution ----

describe('resolveReconnectPolicy', () => {
  const path = 'mcp-client(srv): reconnect'

  it('resolves omission to the defaults, frozen', () => {
    const policy = resolveReconnectPolicy(undefined, path)
    expect(policy).toEqual(RECONNECT_DEFAULTS)
    expect(Object.isFrozen(policy)).toBe(true)
  })

  it('keeps explicit values', () => {
    expect(resolveReconnectPolicy(
      { enabled: false, initialDelayMs: 1, maxDelayMs: 2, maxAttempts: 7 },
      path,
    )).toEqual({ enabled: false, initialDelayMs: 1, maxDelayMs: 2, maxAttempts: 7 })
  })

  it('rejects unknown keys', () => {
    expect(() => resolveReconnectPolicy({ jitterRatio: 0.5 } as never, path))
      .toThrow(/reconnect\.jitterRatio is not a reconnect option/)
  })

  it('rejects out-of-range delays', () => {
    expect(() => resolveReconnectPolicy({ initialDelayMs: 0 }, path)).toThrow(/initialDelayMs must be a positive finite number/)
    expect(() => resolveReconnectPolicy({ initialDelayMs: Number.POSITIVE_INFINITY }, path)).toThrow(/initialDelayMs/)
    expect(() => resolveReconnectPolicy({ maxDelayMs: -1 }, path)).toThrow(/maxDelayMs must be a positive finite number/)
  })

  it('rejects an initial delay above the ceiling', () => {
    expect(() => resolveReconnectPolicy({ initialDelayMs: 100, maxDelayMs: 5 }, path))
      .toThrow(/initialDelayMs must be less than or equal to maxDelayMs/)
  })

  it('rejects non-positive-integer attempt caps', () => {
    expect(() => resolveReconnectPolicy({ maxAttempts: 0 }, path)).toThrow(/maxAttempts must be a positive integer/)
    expect(() => resolveReconnectPolicy({ maxAttempts: 1.5 }, path)).toThrow(/maxAttempts must be a positive integer/)
  })

  it('apply fails loud at load on a misconfigured reconnect', async () => {
    const ctx = await mountRegistry()
    await expect(apply(ctx, stdioConfig({ initialDelayMs: 100, maxDelayMs: 5 })))
      .rejects.toThrow(/initialDelayMs must be less than or equal to maxDelayMs/)
  })
})
