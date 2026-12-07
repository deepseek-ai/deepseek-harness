// @vitest-environment jsdom

import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply } from '../src/client/index.ts'
import { ClientRealmSource } from '../src/client/inspection/realm.ts'
import type { InspectorClientBootstrap } from '../src/shared/bridge/messages/control.ts'
import { INSPECTOR_BOOTSTRAP_ROUTE } from '../src/shared/web.ts'

class FakeWebSocket extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  static readonly sockets: FakeWebSocket[] = []

  readonly sent: string[] = []
  readonly url: string
  readonly protocol: string
  readyState = FakeWebSocket.CONNECTING
  bufferedAmount = 0

  constructor(url: string | URL, protocols?: string | string[]) {
    super()
    this.url = String(url)
    this.protocol = typeof protocols === 'string' ? protocols : protocols?.[0] ?? ''
    FakeWebSocket.sockets.push(this)
  }

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    if (this.readyState === FakeWebSocket.CLOSED) return
    this.readyState = FakeWebSocket.CLOSED
    this.dispatchEvent(new Event('close'))
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN
    this.dispatchEvent(new Event('open'))
  }

  receive(value: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) }))
  }
}

const bootstrap: InspectorClientBootstrap = {
  endpoint: 'ws://127.0.0.1:9230/ingest',
  protocol: 'dsh-inspector-v0-token',
  maxQueuedRecords: 16,
  maxQueuedBytes: 16_384,
  maxRecordsPerFrame: 8,
  maxFrameBytes: 32_768,
  reconnectBaseMs: 10,
  reconnectMaxMs: 20,
  queryTimeoutMs: 100,
  maxRuntimeObjectsPerSession: 100,
  maxRuntimePropertiesPerResult: 100,
  maxClientSourceBytes: 1_048_576,
  maxCordisNodes: 100,
}

describe('experimental Inspector Client plugin', () => {
  const nativeWebSocket = globalThis.WebSocket
  const nativeFetch = globalThis.fetch

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    FakeWebSocket.sockets.length = 0
    globalThis.WebSocket = nativeWebSocket
    globalThis.fetch = nativeFetch
    sessionStorage.clear()
    delete globalThis.__DSH_INSPECTOR__
    Reflect.deleteProperty(globalThis, '__DSH_BOOT__')
  })

  it('removes the source on pagehide and reconnects once when the cached page resumes', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    globalThis.__DSH_INSPECTOR__ = bootstrap
    const ctx = new Context()
    try {
      await ctx.plugin({ apply }).await()
      const first = FakeWebSocket.sockets[0]!
      first.open()
      const opened = JSON.parse(first.sent[0]!) as { source: { sourceId: string; generation: string } }
      first.receive({ v: 0, t: 'source/accepted', sourceId: opened.source.sourceId, generation: opened.source.generation })
      window.dispatchEvent(new Event('visibilitychange'))
      expect(first.readyState).toBe(FakeWebSocket.OPEN)
      window.dispatchEvent(new Event('pagehide'))
      expect(first.readyState).toBe(FakeWebSocket.CLOSED)
      expect(first.sent.map(value => JSON.parse(value) as { t: string }).at(-1)?.t).toBe('source/close')
      window.dispatchEvent(new Event('pageshow'))
      window.dispatchEvent(new Event('pageshow'))
      expect(FakeWebSocket.sockets).toHaveLength(2)
      const second = FakeWebSocket.sockets[1]!
      second.open()
      const resumed = JSON.parse(second.sent[0]!) as { source: { sourceId: string; generation: string } }
      expect(resumed.source.sourceId).toBe(opened.source.sourceId)
      expect(resumed.source.generation).not.toBe(opened.source.generation)
    } finally { await ctx.fiber.dispose() }
    window.dispatchEvent(new Event('pageshow'))
    expect(FakeWebSocket.sockets).toHaveLength(2)
  })

  it('provides ctx.inspector and sends observations after the Worker accepts the source', async () => {
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
    globalThis.__DSH_INSPECTOR__ = bootstrap
    const ctx = new Context()
    const fiber = ctx.plugin({ apply })
    await fiber.await()
    const socket = FakeWebSocket.sockets[0]!
    expect(socket.url).toBe(bootstrap.endpoint)
    expect(socket.protocol).toBe(bootstrap.protocol)
    socket.open()
    const open = JSON.parse(socket.sent[0]!) as {
      source: { sourceId: string; generation: string }
    }
    socket.receive({
      v: 0,
      t: 'source/accepted',
      sourceId: open.source.sourceId,
      generation: open.source.generation,
    })
    expect(JSON.parse(socket.sent[1]!) as unknown).toMatchObject({
      t: 'source/replace',
      records: [{ topic: 'cordis/tree', payload: { schemaVersion: 0, truncated: false } }],
    })

    const treePromise = ctx.inspector.cordis.getTree()
    const treeRequest = socket.sent.map(value => JSON.parse(value) as { t: string; requestId?: string })
      .find(frame => frame.t === 'query/request')
    expect(treeRequest?.requestId).toBeTypeOf('string')
    socket.receive({
      v: 0,
      t: 'query/response',
      sourceId: open.source.sourceId,
      generation: open.source.generation,
      requestId: treeRequest!.requestId,
      outcome: {
        ok: true,
        result: { op: 'cordis-tree/get', tree: { schemaVersion: 0, host: null, clients: [] } },
      },
    })
    await expect(treePromise).resolves.toEqual({ schemaVersion: 0, host: null, clients: [] })

    ctx.inspector.publish('client/probe', { ready: true }, 7)
    const append = socket.sent.map(value => JSON.parse(value) as {
      t: string
      records: Array<{ topic: string; monotonicMs: number; payload: unknown }>
    }).find(frame => frame.t === 'source/append'
      && frame.records.some(record => record.topic === 'client/probe'))
    expect(append).toMatchObject({
      t: 'source/append',
      records: [{ topic: 'client/probe', monotonicMs: 7, payload: { ready: true } }],
    })

    document.title = 'Inspector Client Realm'
    socket.receive({
      v: 0,
      t: 'client-runtime/request',
      sourceId: open.source.sourceId,
      generation: open.source.generation,
      sessionId: 'devtools-1',
      requestId: 'runtime-1',
      command: { op: 'evaluate', expression: 'document.title', returnByValue: true },
    })
    await vi.waitFor(() => {
      const response = socket.sent.map(value => JSON.parse(value) as { requestId?: string })
        .find(frame => frame.requestId === 'runtime-1')
      expect(response).toMatchObject({
        t: 'client-runtime/response',
        sessionId: 'devtools-1',
        requestId: 'runtime-1',
        outcome: {
          ok: true,
          result: { op: 'evaluate', completion: { result: { descriptor: { value: 'Inspector Client Realm' } } } },
        },
      })
    })

    await fiber.dispose()
    expect(JSON.parse(socket.sent.at(-1)!)).toMatchObject({ t: 'source/close' })
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED)
  })

  it('keeps the realm source id and rotates the transport generation on reconnect', async () => {
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
    globalThis.__DSH_INSPECTOR__ = bootstrap
    const ctx = new Context()
    const fiber = ctx.plugin({ apply })
    await fiber.await()
    const firstSocket = FakeWebSocket.sockets[0]!
    firstSocket.open()
    const firstOpen = JSON.parse(firstSocket.sent[0]!) as {
      source: { sourceId: string; generation: string }
    }

    firstSocket.close()
    await vi.waitFor(() => { expect(FakeWebSocket.sockets).toHaveLength(2) })
    const secondSocket = FakeWebSocket.sockets[1]!
    secondSocket.open()
    const secondOpen = JSON.parse(secondSocket.sent[0]!) as {
      source: { sourceId: string; generation: string }
    }
    expect(secondOpen.source.sourceId).toBe(firstOpen.source.sourceId)
    expect(secondOpen.source.generation).not.toBe(firstOpen.source.generation)

    await fiber.dispose()
  })

  it('keeps the logical source id when the Client plugin is recreated after a page refresh', async () => {
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
    globalThis.__DSH_INSPECTOR__ = bootstrap
    const firstContext = new Context()
    const firstFiber = firstContext.plugin({ apply })
    await firstFiber.await()
    const firstSocket = FakeWebSocket.sockets[0]!
    firstSocket.open()
    const firstOpen = JSON.parse(firstSocket.sent[0]!) as {
      source: { sourceId: string; generation: string }
    }
    await firstFiber.dispose()

    const secondContext = new Context()
    const secondFiber = secondContext.plugin({ apply })
    await secondFiber.await()
    const secondSocket = FakeWebSocket.sockets[1]!
    secondSocket.open()
    const secondOpen = JSON.parse(secondSocket.sent[0]!) as {
      source: { sourceId: string; generation: string }
    }

    expect(secondOpen.source.sourceId).toBe(firstOpen.source.sourceId)
    expect(secondOpen.source.generation).not.toBe(firstOpen.source.generation)
    await secondFiber.dispose()
  })

  it('rotates a copied session identity while its original page remains live', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(navigator, 'locks')
    const held = new Set<string>()
    const request = async (
      name: string,
      _options: LockOptions,
      callback: (lock: Lock | null) => unknown,
    ): Promise<unknown> => {
      const acquired = !held.has(name)
      if (acquired) held.add(name)
      try {
        return await callback(acquired ? { name, mode: 'exclusive' } : null)
      } finally {
        if (acquired) held.delete(name)
      }
    }
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: { request },
    })
    let first: ClientRealmSource | undefined
    let duplicate: ClientRealmSource | undefined
    let refreshed: ClientRealmSource | undefined
    try {
      first = await ClientRealmSource.claim('first')
      duplicate = await ClientRealmSource.claim('duplicate')
      expect(duplicate.sourceId).not.toBe(first.sourceId)

      first.close()
      await vi.waitFor(() => { expect(held.size).toBe(1) })
      sessionStorage.setItem('dsh.experimental-inspector.client-source-id.v0', first.sourceId)
      refreshed = await ClientRealmSource.claim('refreshed')
      expect(refreshed.sourceId).toBe(first.sourceId)
    } finally {
      first?.close()
      duplicate?.close()
      refreshed?.close()
      if (descriptor === undefined) Reflect.deleteProperty(navigator, 'locks')
      else Object.defineProperty(navigator, 'locks', descriptor)
    }
  })

  it('falls back to a page-lifetime source id when session storage is unavailable', async () => {
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
    globalThis.__DSH_INSPECTOR__ = bootstrap
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('storage disabled', 'SecurityError')
    })
    const ctx = new Context()
    const fiber = ctx.plugin({ apply })
    await fiber.await()
    const socket = FakeWebSocket.sockets[0]!
    socket.open()
    const open = JSON.parse(socket.sent[0]!) as { source: { sourceId: string } }

    expect(open.source.sourceId).toMatch(/^client-/u)
    await fiber.dispose()
  })

  it('cancels an outstanding Client Runtime operation without sending a late response', async () => {
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
    globalThis.__DSH_INSPECTOR__ = bootstrap
    const ctx = new Context()
    const fiber = ctx.plugin({ apply })
    await fiber.await()
    const socket = FakeWebSocket.sockets[0]!
    socket.open()
    const open = JSON.parse(socket.sent[0]!) as {
      source: { sourceId: string; generation: string }
    }
    socket.receive({
      v: 0,
      t: 'source/accepted',
      sourceId: open.source.sourceId,
      generation: open.source.generation,
    })
    socket.receive({
      v: 0,
      t: 'client-runtime/request',
      sourceId: open.source.sourceId,
      generation: open.source.generation,
      sessionId: 'devtools-cancel',
      requestId: 'runtime-cancel',
      command: { op: 'evaluate', expression: 'new Promise(() => {})', awaitPromise: true },
    })
    socket.receive({
      v: 0,
      t: 'client-runtime/cancel',
      sourceId: open.source.sourceId,
      generation: open.source.generation,
      sessionId: 'devtools-cancel',
      requestId: 'runtime-cancel',
    })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(socket.sent.map(value => JSON.parse(value) as { requestId?: string })
      .some(frame => frame.requestId === 'runtime-cancel')).toBe(false)

    socket.receive({
      v: 0,
      t: 'client-runtime/request',
      sourceId: open.source.sourceId,
      generation: open.source.generation,
      sessionId: 'devtools-cancel',
      requestId: 'runtime-after-cancel',
      command: { op: 'evaluate', expression: '42', returnByValue: true },
    })
    await vi.waitFor(() => {
      expect(socket.sent.map(value => JSON.parse(value) as { requestId?: string })
        .some(frame => frame.requestId === 'runtime-after-cancel')).toBe(true)
    })

    await fiber.dispose()
  })

  it('does not report queue loss again after a replacement absorbs it', async () => {
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
    globalThis.__DSH_INSPECTOR__ = { ...bootstrap, maxQueuedRecords: 1 }
    const ctx = new Context()
    const fiber = ctx.plugin({ apply })
    await fiber.await()
    const socket = FakeWebSocket.sockets[0]!

    ctx.inspector.publish('client/first', { ordinal: 1 })
    ctx.inspector.publish('client/second', { ordinal: 2 })
    socket.open()
    const open = JSON.parse(socket.sent[0]!) as {
      source: { sourceId: string; generation: string }
    }
    socket.receive({
      v: 0,
      t: 'source/accepted',
      sourceId: open.source.sourceId,
      generation: open.source.generation,
    })

    const replacement = JSON.parse(socket.sent[1]!) as { nextSequence: number }
    const append = JSON.parse(socket.sent[2]!) as {
      firstSequence: number
      droppedBefore: number
      records: Array<{ topic: string }>
    }
    expect(append).toMatchObject({
      firstSequence: replacement.nextSequence,
      droppedBefore: 0,
      records: [{ topic: 'client/second' }],
    })

    await fiber.dispose()
  })

  it('discovers and serves its built Client bundle through the source protocol', async () => {
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
    globalThis.__DSH_INSPECTOR__ = bootstrap
    Reflect.set(globalThis, '__DSH_BOOT__', {
      rev: 'graph',
      entries: [{
        id: '@deepseek-ai/dsh-experimental-inspector',
        url: 'plugins/??@deepseek-ai/dsh-experimental-inspector/client.js&rev=bundle-rev',
        rev: 'bundle-rev',
      }],
    })
    const source = 'const clientBundleMarker = "你好"\n//# sourceMappingURL=??@deepseek-ai/dsh-experimental-inspector/client.js.map&rev=bundle-rev\n'
    const sourceMap = '{"version":3,"sources":["client/index.ts"]}'
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      return new Response(url.includes('.js.map') ? sourceMap : source)
    })

    const ctx = new Context()
    const fiber = ctx.plugin({ apply })
    await fiber.await()
    const socket = FakeWebSocket.sockets[0]!
    socket.open()
    const open = JSON.parse(socket.sent[0]!) as {
      source: { sourceId: string; generation: string; capabilities: Array<{ type: string }> }
    }
    expect(open.source.capabilities).toEqual(expect.arrayContaining([{ type: 'client-sources' }]))
    socket.receive({
      v: 0,
      t: 'source/accepted',
      sourceId: open.source.sourceId,
      generation: open.source.generation,
    })
    socket.receive({
      v: 0,
      t: 'client-sources/request',
      sourceId: open.source.sourceId,
      generation: open.source.generation,
      sessionId: 'source-session-1',
      requestId: 'source-request-1',
      command: { op: 'list-scripts' },
    })

    let scriptKey: string | undefined
    await vi.waitFor(() => {
      const response = socket.sent.map(value => JSON.parse(value) as {
        requestId?: string
        outcome?: { result?: { scripts?: Array<{ scriptKey: string; url: string; sourceMapUrl: string }> } }
      }).find(frame => frame.requestId === 'source-request-1')
      const script = response?.outcome?.result?.scripts?.[0]
      expect(script?.url).toContain('/plugins/??@deepseek-ai/dsh-experimental-inspector/client.js&rev=bundle-rev')
      expect(script?.sourceMapUrl)
        .toContain('/plugins/??@deepseek-ai/dsh-experimental-inspector/client.js.map&rev=bundle-rev')
      scriptKey = script?.scriptKey
    })
    socket.receive({
      v: 0,
      t: 'client-sources/request',
      sourceId: open.source.sourceId,
      generation: open.source.generation,
      sessionId: 'source-session-1',
      requestId: 'source-request-2',
      command: { op: 'get-content-chunk', scriptKey, content: 'source', offset: 0, maxBytes: 1_024 },
    })
    await vi.waitFor(() => {
      const response = socket.sent.map(value => JSON.parse(value) as {
        requestId?: string
        outcome?: { result?: { data?: string; eof?: boolean } }
      }).find(frame => frame.requestId === 'source-request-2')
      expect(response?.outcome?.result?.eof).toBe(true)
      const bytes = Uint8Array.from(atob(response?.outcome?.result?.data ?? ''), character => character.charCodeAt(0))
      expect(new TextDecoder().decode(bytes)).toBe(source)
    })

    await fiber.dispose()
  })

  it('connects without index injection and reuses the source after a connection reset', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    const fetch = vi.fn(async (url: string) => {
      expect(url).toBe(INSPECTOR_BOOTSTRAP_ROUTE)
      expect(new URL(url, 'https://host.example/tools/dsh/').pathname)
        .toBe('/tools/dsh/api/experimental-inspector/bootstrap')
      return Response.json(bootstrap)
    })
    vi.stubGlobal('fetch', fetch)
    const ctx = new Context()
    try {
      const fiber = ctx.plugin({ apply })
      await fiber.await()
      expect(ctx.get('inspector')).toBeDefined()
      expect(FakeWebSocket.sockets).toHaveLength(1)
      ctx.emit('connection/reset')
      await vi.waitFor(() => { expect(fetch).toHaveBeenCalledTimes(2) })
      expect(FakeWebSocket.sockets).toHaveLength(1)
      await fiber.dispose()
      expect(FakeWebSocket.sockets[0]!.readyState).toBe(FakeWebSocket.CLOSED)
    } finally { await ctx.fiber.dispose() }
  })

  it('rereads the bootstrap after a transport close and moves to a restarted Worker', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    let current = bootstrap
    const fetch = vi.fn(async () => Response.json(current))
    vi.stubGlobal('fetch', fetch)
    const ctx = new Context()
    try {
      await ctx.plugin({ apply }).await()
      const first = FakeWebSocket.sockets[0]!
      // The Worker restarted with the same address; the old token is rejected on every reconnect.
      first.close()
      await vi.waitFor(() => { expect(fetch).toHaveBeenCalledTimes(2) })
      current = { ...bootstrap, protocol: 'dsh-inspector-v0-restarted-worker' }
      await vi.waitFor(() => { expect(FakeWebSocket.sockets.length).toBeGreaterThan(1) })
      FakeWebSocket.sockets.at(-1)!.close()
      await vi.waitFor(() => {
        expect(FakeWebSocket.sockets.at(-1)!.protocol).toBe('dsh-inspector-v0-restarted-worker')
      })
      expect(FakeWebSocket.sockets.filter(socket => socket.protocol === bootstrap.protocol)
        .every(socket => socket.readyState === FakeWebSocket.CLOSED)).toBe(true)
      expect(ctx.get('inspector')).toBeDefined()
    } finally { await ctx.fiber.dispose() }
  })

  it('shares one bootstrap read among closes during a slow read and keeps an unchanged source', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    const reads: Array<() => void> = []
    const fetch = vi.fn(async () => {
      if (fetch.mock.calls.length > 1) await new Promise<void>((resolve) => { reads.push(resolve) })
      return Response.json(bootstrap)
    })
    vi.stubGlobal('fetch', fetch)
    const ctx = new Context()
    try {
      await ctx.plugin({ apply }).await()
      FakeWebSocket.sockets[0]!.close()
      await vi.waitFor(() => { expect(fetch).toHaveBeenCalledTimes(2) })
      await vi.waitFor(() => { expect(FakeWebSocket.sockets).toHaveLength(2) })
      FakeWebSocket.sockets[1]!.close()
      reads.splice(0).forEach((resolve) => { resolve() })
      await vi.waitFor(() => { expect(FakeWebSocket.sockets).toHaveLength(3) })
      expect(fetch).toHaveBeenCalledTimes(2)
      // A close after the shared read settled reads the bootstrap again.
      FakeWebSocket.sockets[2]!.close()
      await vi.waitFor(() => { expect(fetch).toHaveBeenCalledTimes(3) })
      reads.splice(0).forEach((resolve) => { resolve() })
      expect(FakeWebSocket.sockets.every(socket => socket.protocol === bootstrap.protocol)).toBe(true)
      expect(ctx.get('inspector')).toBeDefined()
    } finally { await ctx.fiber.dispose() }
  })

  it('rereads the bootstrap silently while the Host is unreachable', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    let reachable = true
    const fetch = vi.fn(async () => {
      if (!reachable) throw new TypeError('network unavailable')
      return Response.json(bootstrap)
    })
    vi.stubGlobal('fetch', fetch)
    const ctx = new Context()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    try {
      await ctx.plugin({ apply }).await()
      reachable = false
      FakeWebSocket.sockets[0]!.close()
      await vi.waitFor(() => { expect(fetch).toHaveBeenCalledTimes(2) })
      await vi.waitFor(() => { expect(FakeWebSocket.sockets.length).toBeGreaterThan(1) })
      expect(warn).not.toHaveBeenCalled()
    } finally { await ctx.fiber.dispose() }
  })

  it('retries a missing bootstrap and replaces a source after the Host generation changes', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    let response = new Response(null, { status: 503 })
    vi.stubGlobal('fetch', vi.fn(async () => response))
    const ctx = new Context()
    try {
      await ctx.plugin({ apply }).await()
      expect(ctx.get('inspector')).toBeUndefined()
      response = Response.json(bootstrap)
      ctx.emit('connection/reset')
      await vi.waitFor(() => { expect(FakeWebSocket.sockets).toHaveLength(1) })
      const first = FakeWebSocket.sockets[0]!
      response = Response.json({ ...bootstrap, protocol: 'dsh-inspector-v0-new-worker' })
      ctx.emit('connection/reset')
      await vi.waitFor(() => { expect(FakeWebSocket.sockets).toHaveLength(2) })
      expect(first.readyState).toBe(FakeWebSocket.CLOSED)
      expect(FakeWebSocket.sockets[1]!.protocol).toBe('dsh-inspector-v0-new-worker')
    } finally { await ctx.fiber.dispose() }
  })

  it('does not install a late bootstrap after disposal begins', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    globalThis.__DSH_INSPECTOR__ = bootstrap
    let respond!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => { respond = resolve })
    const fetch = vi.fn(() => pending)
    vi.stubGlobal('fetch', fetch)
    const ctx = new Context()
    try {
      const fiber = ctx.plugin({ apply })
      await fiber.await()
      ctx.emit('connection/reset')
      await vi.waitFor(() => { expect(fetch).toHaveBeenCalledOnce() })
      const disposed = fiber.dispose()
      respond(Response.json({ ...bootstrap, protocol: 'dsh-inspector-v0-late-worker' }))
      await disposed
      expect(FakeWebSocket.sockets).toHaveLength(1)
      expect(FakeWebSocket.sockets[0]!.readyState).toBe(FakeWebSocket.CLOSED)
    } finally {
      respond(Response.json(bootstrap))
      await ctx.fiber.dispose()
    }
  })

  it.each([true, false])('closes the Client source when registration fails (injected=%s)', async (injected) => {
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
    if (injected) globalThis.__DSH_INSPECTOR__ = bootstrap
    else vi.stubGlobal('fetch', vi.fn(async () => Response.json(bootstrap)))
    const ctx = new Context()
    ctx.provide('inspector', {
      publish: () => undefined,
      cordis: { getTree: () => Promise.reject(new Error('unused test service')) },
    })

    const fiber = ctx.plugin({ apply })
    await expect(fiber.await()).rejects.toThrow('service "inspector" has been registered')
    expect(FakeWebSocket.sockets).toHaveLength(1)
    expect(FakeWebSocket.sockets[0]?.readyState).toBe(FakeWebSocket.CLOSED)
    await fiber.dispose()
  })

  it.each([true, false])('retains reconnect recovery after transport setup fails (injected=%s)', async (injected) => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(bootstrap)))
    if (injected) globalThis.__DSH_INSPECTOR__ = bootstrap
    vi.spyOn(ClientRealmSource, 'claim').mockRejectedValueOnce(new Error('identity temporarily unavailable'))
    const ctx = new Context()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    try {
      await ctx.plugin({ apply }).await()
      expect(warn).toHaveBeenCalledOnce()
      expect(ctx.get('inspector')).toBeUndefined()
      ctx.emit('connection/reset')
      await vi.waitFor(() => { expect(ctx.get('inspector')).toBeDefined() })
      expect(FakeWebSocket.sockets).toHaveLength(1)
    } finally { await ctx.fiber.dispose() }
    expect(FakeWebSocket.sockets[0]?.readyState).toBe(FakeWebSocket.CLOSED)
    expect(ctx.get('inspector')).toBeUndefined()
  })

  it.each([true, false])('rejects invalid bootstrap data during startup (injected=%s)', async (injected) => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    if (injected) globalThis.__DSH_INSPECTOR__ = null
    else vi.stubGlobal('fetch', vi.fn(async () => Response.json(null)))
    const ctx = new Context()
    try {
      await expect(ctx.plugin({ apply }).await()).rejects.toThrow()
      expect(FakeWebSocket.sockets).toHaveLength(0)
      expect(ctx.get('inspector')).toBeUndefined()
    } finally { await ctx.fiber.dispose() }
  })

  it('retains recovery after a bootstrap network failure', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('network unavailable')).mockResolvedValue(Response.json(bootstrap)))
    const ctx = new Context()
    try {
      await ctx.plugin({ apply }).await()
      expect(ctx.get('inspector')).toBeUndefined()
      ctx.emit('connection/reset')
      await vi.waitFor(() => { expect(ctx.get('inspector')).toBeDefined() })
    } finally { await ctx.fiber.dispose() }
  })

  it('settles an aborted bootstrap refresh without warning after disposal', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    globalThis.__DSH_INSPECTOR__ = bootstrap
    const pending = Promise.withResolvers<Response>()
    const aborted = Promise.withResolvers<undefined>()
    const fetch = vi.fn((_url: string, init: RequestInit) => {
      init.signal?.addEventListener('abort', () => { aborted.resolve(undefined) }, { once: true })
      return pending.promise
    })
    vi.stubGlobal('fetch', fetch)
    const ctx = new Context()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const fiber = ctx.plugin({ apply })
    try {
      await fiber.await()
      ctx.emit('connection/reset')
      await vi.waitFor(() => { expect(fetch).toHaveBeenCalledOnce() })
      const disposed = fiber.dispose()
      await aborted.promise
      pending.reject(new Error('aborted request'))
      await disposed
      expect(warn).not.toHaveBeenCalled()
    } finally {
      pending.resolve(Response.json(bootstrap))
      await ctx.fiber.dispose()
    }
  })

  it('joins service-consumer cleanup before claiming a replacement source', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    globalThis.__DSH_INSPECTOR__ = bootstrap
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...bootstrap, protocol: 'replacement-worker' })))
    const claimed = vi.spyOn(ClientRealmSource, 'claim')
    const started = Promise.withResolvers<undefined>()
    const released = Promise.withResolvers<undefined>()
    const ctx = new Context()
    try {
      await ctx.plugin({ apply }).await()
      await ctx.plugin({ inject: ['inspector'], apply(child) {
        child.effect(() => async () => {
          started.resolve(undefined)
          await released.promise
        })
      } }).await()
      ctx.emit('connection/reset')
      await started.promise
      expect(claimed).toHaveBeenCalledTimes(1)
      expect(ctx.get('inspector')).toBeUndefined()
      released.resolve(undefined)
      await vi.waitFor(() => { expect(FakeWebSocket.sockets).toHaveLength(2) })
      expect(FakeWebSocket.sockets[0]?.readyState).toBe(FakeWebSocket.CLOSED)
      expect(ctx.get('inspector')).toBeDefined()
    } finally {
      released.resolve(undefined)
      await ctx.fiber.dispose()
    }
  })
})
