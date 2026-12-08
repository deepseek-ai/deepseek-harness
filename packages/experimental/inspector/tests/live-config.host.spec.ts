/** Live Inspector configuration through the Host plugin: fetch capture, the trace skill, stall limits, and refused updates. */

import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Context } from '@deepseek-ai/cordis'
import type { Fiber, Message } from '@deepseek-ai/cordis'
import { createVolatile, updateVolatile } from '@deepseek-ai/cosmokit'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import type { WebServer } from '@deepseek-ai/dsh-host-webserver'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import { afterEach, describe, expect, it, onTestFinished, vi, type MockInstance } from 'vitest'
import { apply, Config, inject, name } from '../src/index.ts'
import { startInspector, type InspectorHandle } from '../src/host/bridge/controller.ts'
import { TestCdpClient } from './fixtures/cdp-client.host.ts'

/** Deadline for one Host-to-Worker round trip to become observable. */
const ROUND_TRIP = { timeout: 5_000 }

vi.mock('../src/host/bridge/controller.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/host/bridge/controller.ts')>()
  return { ...actual, startInspector: vi.fn(actual.startInspector) }
})

type LiveValues = Partial<
  Record<'captureFetch' | 'traceSkill' | 'profileStalls', boolean>
  & Record<'stallThresholdMs' | 'stallHeartbeatIntervalMs' | 'stallWindowMs' | 'stallMaxCaptureMs' | 'maxStallProfiles', number>
>

describe('experimental Inspector live configuration', () => {
  let context: Context | undefined

  afterEach(async () => {
    await context?.fiber.dispose()
    context = undefined
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  /**
   * Mount the plugin over a real Worker. Stall profiling starts off and the handle's stall configuration is recorded
   * instead of sent: a running V8 CPU profiler discards the coverage counts of code compiled before it started.
   */
  async function mount(config: LiveValues = {}, before?: (ctx: Context) => void | Promise<void>) {
    const ctx = context = new Context()
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const webServer: Pick<WebServer, 'register' | 'registerUpgrade'> = { register: () => () => {}, registerUpgrade: () => () => {} }
    ctx.provide('webServer', webServer as WebServer)
    await ctx.plugin(Connection).await()
    const messages: Message[] = []
    ctx.logger.exporter({ levels: { default: 3 }, export: (message) => { messages.push(message) } })
    await before?.(ctx)
    const started = Promise.withResolvers<{ handle: InspectorHandle; configureStalls: MockInstance<InspectorHandle['configureStalls']> }>()
    vi.mocked(startInspector).mockImplementationOnce(async (options) => {
      const actual = await vi.importActual<typeof import('../src/host/bridge/controller.ts')>('../src/host/bridge/controller.ts')
      const handle = await actual.startInspector(options)
      started.resolve({ handle, configureStalls: vi.spyOn(handle, 'configureStalls').mockImplementation(() => undefined) })
      return handle
    })
    const fiber = ctx.plugin(
      { name, inject: [...inject], Config, apply },
      { port: 0, captureFetch: false, profileStalls: false, ...config },
    )
    await fiber.await()
    const errors = (text: string): unknown[] => messages
      .filter(message => message.type === 'error' && message.args[0] === text).map((message): unknown => message.args[1])
    return { ctx, fiber, ...await started.promise, errors }
  }

  /** Commit new values into the running plugin's references and announce them as the Loader does. */
  function update(fiber: Fiber, values: LiveValues): void {
    const config = fiber.effectiveConfig as Config
    for (const [field, value] of Object.entries(values)) updateVolatile(config[field as keyof LiveValues], createVolatile(value))
    fiber.ctx.emit('loader/volatile-update', Object.keys(values).map(field => [field]))
  }

  it('starts and stops fetch capture on the running Inspector and keeps the requests already recorded', async () => {
    const server = createServer((request, response) => { response.end(`answer ${String(request.url)}`) })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    onTestFinished(() => new Promise<void>((resolve) => { server.close(() => { resolve() }) }))
    const origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
    const { fiber, handle } = await mount()
    const cdp = await TestCdpClient.connect(handle.endpoint.webSocketDebuggerUrl)
    onTestFinished(() => cdp.close())
    await cdp.call('Network.enable')
    const unobserved = globalThis.fetch
    const recorded = (path: string): string | undefined => {
      const started = cdp.events.find(event => event.method === 'Network.requestWillBeSent'
        && (event.params?.request as { url?: string } | undefined)?.url === `${origin}${path}`)
      const requestId = started?.params?.requestId
      const finished = cdp.events.some(event => event.method === 'Network.loadingFinished' && event.params?.requestId === requestId)
      return finished ? String(requestId) : undefined
    }
    const read = async (path: string): Promise<void> => { await (await fetch(`${origin}${path}`)).text() }

    update(fiber, { captureFetch: true })
    await vi.waitFor(() => { expect(globalThis.fetch).not.toBe(unobserved) }, ROUND_TRIP)
    await read('/first')
    await vi.waitFor(() => { expect(recorded('/first')).toBeDefined() }, ROUND_TRIP)

    // A caller that stored the wrapper while capture was on, as an SDK constructed then does, is no longer observed.
    const retained = globalThis.fetch
    update(fiber, { captureFetch: false })
    await vi.waitFor(() => { expect(globalThis.fetch).toBe(unobserved) }, ROUND_TRIP)
    await read('/unobserved')
    await (await retained(`${origin}/retained`, { headers: { authorization: 'Bearer hidden' } })).text()

    update(fiber, { captureFetch: true })
    await vi.waitFor(() => { expect(globalThis.fetch).not.toBe(unobserved) }, ROUND_TRIP)
    await read('/second')
    await vi.waitFor(() => { expect(recorded('/second')).toBeDefined() }, ROUND_TRIP)
    for (const path of ['/unobserved', '/retained']) {
      expect(cdp.events.some(event => JSON.stringify(event.params ?? {}).includes(path))).toBe(false)
    }
    const first = await cdp.call('Network.getResponseBody', { requestId: recorded('/first') })
    expect(Buffer.from(String(first.result?.body), 'base64').toString('utf8')).toBe('answer /first')

    await fiber.dispose()
    expect(globalThis.fetch).toBe(unobserved)
  })

  it('registers the trace skill only while its switch is on and a skill registry exists', async () => {
    const { ctx, fiber } = await mount({}, async (root) => { await root.plugin(SkillRegistry).await() })
    const listed = async (): Promise<boolean> => (await ctx.skills.get('inspector-trace')) !== undefined
    await vi.waitFor(async () => { expect(await listed()).toBe(true) }, ROUND_TRIP)

    update(fiber, { traceSkill: false })
    await vi.waitFor(async () => { expect(await listed()).toBe(false) }, ROUND_TRIP)
    update(fiber, { traceSkill: true })
    await vi.waitFor(async () => { expect(await listed()).toBe(true) }, ROUND_TRIP)

    await fiber.dispose()
    expect(await listed()).toBe(false)
  })

  it('leaves the trace skill unregistered when the plugin starts with its switch off', async () => {
    const { ctx, fiber } = await mount({ traceSkill: false }, async (root) => { await root.plugin(SkillRegistry).await() })
    expect(await ctx.skills.get('inspector-trace')).toBeUndefined()
    update(fiber, { traceSkill: true })
    await vi.waitFor(async () => { expect(await ctx.skills.get('inspector-trace')).toBeDefined() }, ROUND_TRIP)
  })

  it('passes the resolved stall options to the running Inspector on every update', async () => {
    const { fiber, configureStalls } = await mount()
    update(fiber, { profileStalls: true, stallThresholdMs: 300, maxStallProfiles: 3 })
    await vi.waitFor(() => { expect(configureStalls).toHaveBeenCalledTimes(1) }, ROUND_TRIP)
    expect(configureStalls).toHaveBeenLastCalledWith(expect.objectContaining({
      profileStalls: true, stallThresholdMs: 300, stallHeartbeatIntervalMs: 50, stallSamplingIntervalUs: 5000,
      stallWindowMs: 10_000, stallMaxCaptureMs: 10_000, maxStallProfiles: 3,
    }))

    update(fiber, { stallHeartbeatIntervalMs: 20, stallWindowMs: 2000, stallMaxCaptureMs: 4000 })
    await vi.waitFor(() => { expect(configureStalls).toHaveBeenCalledTimes(2) }, ROUND_TRIP)
    expect(configureStalls).toHaveBeenLastCalledWith(expect.objectContaining({
      profileStalls: true, stallThresholdMs: 300, stallHeartbeatIntervalMs: 20, stallWindowMs: 2000, stallMaxCaptureMs: 4000,
      maxStallProfiles: 3,
    }))

    update(fiber, { profileStalls: false })
    await vi.waitFor(() => { expect(configureStalls).toHaveBeenCalledTimes(3) }, ROUND_TRIP)
    expect(configureStalls).toHaveBeenLastCalledWith(expect.objectContaining({ profileStalls: false }))
  })

  it('rejects a candidate whose heartbeat interval is not smaller than the threshold before it is committed', async () => {
    const { ctx, fiber, handle, configureStalls } = await mount()
    const setFetchCapture = vi.spyOn(handle, 'setFetchCapture')
    const unordered = expect.objectContaining({
      name: 'InspectorError', code: 'INSPECTOR_INVALID_CONFIG',
      message: 'inspector: stallHeartbeatIntervalMs must be smaller than stallThresholdMs',
    }) as Error

    // The Loader and the configuration editor resolve a candidate through the running fiber before they commit it.
    expect(() => fiber.resolveConfig({ port: 0, captureFetch: true, stallHeartbeatIntervalMs: 200 })).toThrow(unordered)
    expect(() => fiber.resolveConfig({ port: 0, stallThresholdMs: 40 })).toThrow(unordered)
    expect(fiber.resolveConfig({ port: 0, stallThresholdMs: 500, stallHeartbeatIntervalMs: 200 })).toBeDefined()
    expect(setFetchCapture).not.toHaveBeenCalled()
    expect(configureStalls).not.toHaveBeenCalled()

    // Only this plugin's candidates are judged: another plugin may use the same field names freely.
    const limits = { stallThresholdMs: 1, stallHeartbeatIntervalMs: 9 }
    const other = ctx.plugin({ name: 'other-limits', apply: (_ctx: Context, _config: typeof limits) => undefined }, limits)
    await other.await()
    expect(other.resolveConfig(limits)).toBeDefined()
  })

  it('applies fetch capture, stall limits, and the trace skill independently and logs each failure', async () => {
    const { ctx, fiber, handle, configureStalls, errors } = await mount({}, async (root) => { await root.plugin(SkillRegistry).await() })
    await vi.waitFor(async () => { expect(await ctx.skills.get('inspector-trace')).toBeDefined() }, ROUND_TRIP)
    const fetchFailure = new Error('fixture fetch observer failed')
    const stallFailure = new Error('fixture Worker refused the limits')
    const setFetchCapture = vi.spyOn(handle, 'setFetchCapture').mockRejectedValueOnce(fetchFailure)
    configureStalls.mockImplementationOnce(() => { throw stallFailure })

    update(fiber, { captureFetch: true, traceSkill: false })
    await vi.waitFor(async () => { expect(await ctx.skills.get('inspector-trace')).toBeUndefined() }, ROUND_TRIP)
    expect(errors('experimental-inspector: live update of fetch capture failed')).toEqual([fetchFailure])
    expect(errors('experimental-inspector: live update of stall limits failed')).toEqual([stallFailure])
    expect(errors('experimental-inspector: live update of trace skill failed')).toEqual([])

    update(fiber, { maxStallProfiles: 2 })
    await vi.waitFor(() => { expect(configureStalls).toHaveBeenCalledTimes(2) }, ROUND_TRIP)
    expect(setFetchCapture).toHaveBeenLastCalledWith(true)
  })

  it('waits for a live step in progress before the Worker closes and applies nothing once disposal began', async () => {
    const { ctx, fiber, handle, configureStalls, errors } = await mount(
      { traceSkill: false }, async (root) => { await root.plugin(SkillRegistry).await() },
    )
    const pending = Promise.withResolvers<undefined>()
    const setFetchCapture = vi.spyOn(handle, 'setFetchCapture').mockReturnValueOnce(pending.promise)
    const close = vi.spyOn(handle, 'close')
    update(fiber, { captureFetch: true, traceSkill: true })
    await vi.waitFor(() => { expect(setFetchCapture).toHaveBeenCalledTimes(1) }, ROUND_TRIP)

    const disposed = fiber.dispose()
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(close).not.toHaveBeenCalled()
    pending.resolve(undefined)
    await disposed
    expect(close).toHaveBeenCalledTimes(1)
    expect(configureStalls).not.toHaveBeenCalled()
    expect(await ctx.skills.get('inspector-trace')).toBeUndefined()
    expect(errors('experimental-inspector: live update of trace skill failed')).toEqual([])

    update(fiber, { captureFetch: false })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(setFetchCapture).toHaveBeenCalledTimes(1)
  })

  it('tells an available Settings service that the plugin ships its own page, for the plugin lifetime', async () => {
    const release = vi.fn()
    const configure = vi.fn((_presentation: { auto?: boolean }, _owner: Fiber) => release)
    const { fiber } = await mount({}, (root) => { root.provide('settings', { configure } as never) })
    expect(configure).toHaveBeenCalledTimes(1)
    expect(configure.mock.calls[0]?.[0]).toEqual({ auto: false })
    // Settings keys the policy by the owner's own fiber; comparing identities avoids printing two fiber graphs.
    expect(configure.mock.calls[0]?.[1].ctx.fiber === fiber.ctx.fiber).toBe(true)
    expect(release).not.toHaveBeenCalled()
    await fiber.dispose()
    expect(release).toHaveBeenCalledTimes(1)
  })
})
