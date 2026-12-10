/** Browser presence and resource subscriptions follow their plugin and access lifetimes. */
import { Context } from '@deepseek-ai/cordis'
import * as gateway from '@deepseek-ai/dsh-api-gateway/client'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import { ResourceRegistry } from '@deepseek-ai/dsh-client-resources/src/client/resources.ts'
import { StaticRemoteAccess } from '@deepseek-ai/dsh-client-test-runtime'
import type { BrowserDeviceInfo } from '@deepseek-ai/dsh-client-ui-device-info/types'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { expect, it, onTestFinished, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'
import * as profile from '../src/client/browser-profile.ts'
import type { BrowserDetailsReport } from '../src/types.ts'

async function setup(interactions: ConnectionHandle['interactions'], allowed: boolean | ((action: string) => boolean), recognition: string | null = null) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const ended = vi.fn()
  let finish: () => void
  const nextSource = Promise.withResolvers<string | null>()
  const hostId = '4e468c37-eb27-48ae-a318-8797fbcbc39e'
  const open = vi.fn<NonNullable<ConnectionHandle['rpc']['open']>>(async function* (_channel, endpoint, _payload, signal) {
    if (endpoint !== 'deviceHub/presence') throw new Error(`Unexpected stream ${endpoint}`)
    const end = Promise.withResolvers<undefined>()
    finish = () => { end.resolve(undefined) }
    try {
      yield { hostId, recognition }
      if (!signal.aborted) {
        signal.addEventListener('abort', finish, { once: true })
        const source = await Promise.race([end.promise, nextSource.promise])
        if (source !== undefined) yield { hostId, recognition: source }
        await end.promise
      }
    } finally { ended() }
  })
  const call = vi.fn<ConnectionHandle['rpc']['call']>(async (_channel, endpoint) => {
    if (endpoint === 'deviceHub/reportRecognition') return { ok: true, value: null }
    if (endpoint === 'deviceHub/reportBrowserDetails') return { ok: true, value: null }
    if (endpoint === 'deviceHub/list') return { ok: true, value: { hostId, currentDeviceId: null, devices: [], pollIntervalMs: 1000 } }
    throw new Error(`Unexpected call ${endpoint}`)
  })
  ctx.provide('connection', {
    interactions, isLoopback: true, openWebSocket: () => { throw new Error('In-process transport') },
    generation: { getSnapshot: () => undefined, subscribe: () => () => {} },
    state: { getSnapshot: () => undefined, subscribe: () => () => {} },
    reconnect: () => {}, registerGenerationSource: () => () => {}, start: () => ({ stop: () => {} }), rpc: { open, call },
  } satisfies ConnectionHandle)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(gateway)
  ctx.provide('resources', new ResourceRegistry(ctx))
  new StaticRemoteAccess(ctx, typeof allowed === 'boolean' ? () => allowed : allowed)
  const fiber = ctx.plugin({ inject, apply })
  await fiber
  return { ctx, fiber, open, call, ended, finish: () => { finish() }, nextSource }
}

const ipadInfo: BrowserDeviceInfo = {
  source: 'browser',
  platform: 'iOS',
  formFactor: 'tablet',
  browserName: 'Safari',
  browserVersion: '18.6',
  evidence: { platform: 'browser-feature', formFactor: 'browser-feature', browserName: 'user-agent' },
  missing: { osVersion: 'unavailable', model: 'unavailable' },
}

it('holds presence without directory subscribers and refreshes a pinned directory when the connection resets', async () => {
  const stored = vi.spyOn(profile, 'browserProfileKey')
  onTestFinished(() => { stored.mockRestore() })
  const { ctx, fiber, open, call, ended } = await setup('answer', true)
  await vi.waitFor(() => { expect(open).toHaveBeenCalledOnce() })
  expect(open.mock.calls[0]?.[2]).toEqual({ args: {} })
  expect(call).not.toHaveBeenCalled()
  const holder = new AbortController()
  ctx.resources.pin('dsh-resource://device-hub/devices', holder.signal)
  await vi.waitFor(() => { expect(call).toHaveBeenCalledOnce() })
  ctx.emit('connection/reset')
  await vi.waitFor(() => { expect(call).toHaveBeenCalledTimes(2) })
  expect(open).toHaveBeenCalledOnce()
  holder.abort()
  expect(ended).not.toHaveBeenCalled()
  await fiber.dispose()
  expect(ended).toHaveBeenCalledOnce()
  expect(stored).not.toHaveBeenCalled()
})

it('warns once when the Host ends presence and waits for a new connection', async () => {
  const { ctx, open, finish } = await setup('answer', true)
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  await vi.waitFor(() => { expect(open).toHaveBeenCalledOnce() })
  finish()
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('Device presence stopped'), expect.any(Error)) })
  expect(open).toHaveBeenCalledOnce()
})

it('reports collected details once per presence stream, including after reconnect', async () => {
  const { ctx, open, call, finish, nextSource } = await setup('answer', true)
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const getClientInfo = vi.fn(() => ipadInfo)
  ctx.provide('deviceInfo', { getClientInfo })
  await vi.waitFor(() => { expect(call).toHaveBeenCalledOnce() })
  expect(call.mock.calls[0]?.slice(1, 3)).toEqual(['deviceHub/reportBrowserDetails', {
    args: { details: { platform: 'iOS', browser: { name: 'Safari', version: '18.6' }, desktopModeIPad: true } },
  }])
  nextSource.resolve('enterprise')
  await vi.waitFor(() => { expect(ctx.get('deviceRecognition')?.source).toBe('enterprise') })
  expect(getClientInfo).toHaveBeenCalledOnce()
  expect(call).toHaveBeenCalledOnce()

  finish()
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('Device presence stopped'), expect.any(Error)) })
  ctx.emit('connection/reset')
  await vi.waitFor(() => { expect(call).toHaveBeenCalledTimes(2) })
  expect(open).toHaveBeenCalledTimes(2)
  expect(getClientInfo).toHaveBeenCalledTimes(2)
  expect(call.mock.calls[1]?.slice(1, 3)).toEqual(call.mock.calls[0]?.slice(1, 3))
})

it('keeps presence without reading device details when reporting is unavailable', async () => {
  const { ctx, fiber, call, ended, nextSource } = await setup('answer', action => action !== 'deviceHub/reportBrowserDetails')
  const getClientInfo = vi.fn(() => ipadInfo)
  ctx.provide('deviceInfo', { getClientInfo })
  nextSource.resolve('enterprise')
  await vi.waitFor(() => { expect(ctx.get('deviceRecognition')?.source).toBe('enterprise') })
  expect(getClientInfo).not.toHaveBeenCalled()
  expect(call).not.toHaveBeenCalled()
  expect(ended).not.toHaveBeenCalled()
  await fiber.dispose()
})

it('skips reporting when the collector has no display details', async () => {
  const { ctx, call } = await setup('answer', true)
  const getClientInfo = vi.fn<() => BrowserDeviceInfo>(() => ({
    source: 'browser', missing: { platform: 'unavailable' }, evidence: {},
  }))
  ctx.provide('deviceInfo', { getClientInfo })
  await vi.waitFor(() => { expect(getClientInfo).toHaveBeenCalledOnce() })
  expect(call).not.toHaveBeenCalled()
})

it.each([
  {
    name: 'an Android page with model and version',
    info: { platform: 'Android', osVersion: '15', model: 'Pixel 8', browserName: 'Edge' },
    details: { platform: 'Android', platformVersion: '15', model: 'Pixel 8', browser: { name: 'Edge' } },
  },
  {
    name: 'a platform reported with a space',
    info: { platform: 'Chrome OS' },
    details: { platform: 'Chrome OS' },
  },
  {
    name: 'a platform newly supported by the collector',
    info: { platform: 'FreeBSD', osVersion: '14', model: 'Workstation', browserName: 'Firefox' },
    details: { platform: 'FreeBSD', platformVersion: '14', model: 'Workstation', browser: { name: 'Firefox' } },
  },
  {
    name: 'a browser with no platform',
    info: { browserName: 'Firefox' },
    details: { browser: { name: 'Firefox' } },
  },
  {
    name: 'an iPad identified from its User-Agent',
    info: { platform: 'iOS', formFactor: 'tablet', evidence: { platform: 'user-agent', formFactor: 'user-agent' } },
    details: { platform: 'iOS' },
  },
  {
    name: 'a mobile iOS browser',
    info: { platform: 'iOS', formFactor: 'mobile' },
    details: { platform: 'iOS' },
  },
  {
    name: 'an iPad whose form factor is only corroborated by its User-Agent',
    info: { platform: 'iOS', formFactor: 'tablet', evidence: { platform: 'browser-feature', formFactor: 'user-agent' } },
    details: { platform: 'iOS' },
  },
] satisfies { name: string; info: Partial<BrowserDeviceInfo>; details: BrowserDetailsReport }[])('reports usable directory fields for $name', async ({ info, details }) => {
  const { ctx, call } = await setup('answer', true)
  ctx.provide('deviceInfo', { getClientInfo: () => ({ source: 'browser', evidence: {}, missing: {}, ...info }) })
  await vi.waitFor(() => { expect(call).toHaveBeenCalledOnce() })
  expect(call.mock.calls[0]?.slice(1, 3)).toEqual(['deviceHub/reportBrowserDetails', { args: { details } }])
})

it('keeps presence running when the Host refuses browser details', async () => {
  const { ctx, call, ended } = await setup('answer', true)
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  call.mockResolvedValueOnce({ ok: false, error: { code: 'gateway/forbidden', message: 'Refused', details: {} } })
  ctx.provide('deviceInfo', { getClientInfo: () => ipadInfo })
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('Browser device details could not be reported', expect.any(Error)) })
  expect(ended).not.toHaveBeenCalled()
})

it('cancels a browser detail report when the collector is unloaded', async () => {
  const { ctx, call, ended } = await setup('answer', true)
  const started = Promise.withResolvers<AbortSignal>()
  const cancelled = Promise.withResolvers<undefined>()
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  call.mockImplementationOnce(async (_channel, _endpoint, _payload, signal) => {
    if (!signal) throw new Error('Expected browser detail report cancellation')
    started.resolve(signal)
    await new Promise<Event>((resolve) => { signal.addEventListener('abort', resolve, { once: true }) })
    cancelled.resolve(undefined)
    return { ok: false, error: { code: 'gateway/forbidden', message: 'Refused', details: {} } }
  })
  const collector = ctx.plugin((scope) => { scope.provide('deviceInfo', { getClientInfo: () => ipadInfo }) })
  const signal = await started.promise
  await collector.dispose()
  await cancelled.promise
  const replacement = vi.fn(() => ipadInfo)
  await ctx.plugin((scope) => { scope.provide('deviceInfo', { getClientInfo: replacement }) })
  expect(signal.aborted).toBe(true)
  expect(replacement).not.toHaveBeenCalled()
  expect(warn).not.toHaveBeenCalled()
  expect(ended).not.toHaveBeenCalled()
})

it('releases pending profile lookup on unload while presence is already open', async () => {
  const started = Promise.withResolvers<undefined>()
  const stored = vi.spyOn(profile, 'browserProfileKey').mockImplementation(async (signal) => {
    started.resolve(undefined)
    await new Promise<Event>((resolve) => { signal.addEventListener('abort', resolve, { once: true }) })
    return 'read before unload'
  })
  onTestFinished(() => { stored.mockRestore() })
  const { fiber, open, call, ended } = await setup('answer', true, 'browser-profile')
  await started.promise
  expect(open).toHaveBeenCalledOnce()
  await fiber.dispose()
  expect(call).not.toHaveBeenCalled()
  expect(ended).toHaveBeenCalledOnce()
})

it('reports the browser profile on each requested connection generation', async () => {
  const key = '2d49efed-a136-4d41-85e4-b019ddae53e6'
  const stored = vi.spyOn(profile, 'browserProfileKey').mockResolvedValue(key)
  onTestFinished(() => { stored.mockRestore() })
  const { ctx, call, open, finish, ended } = await setup('answer', true, 'browser-profile')
  await vi.waitFor(() => { expect(call).toHaveBeenCalledOnce() })
  expect(call.mock.calls[0]?.slice(1, 3)).toEqual(['deviceHub/reportRecognition', { args: { source: 'browser-profile', evidence: key } }])
  expect(open).toHaveBeenCalledOnce()
  expect(ended).not.toHaveBeenCalled()
  const first = ctx.deviceRecognition
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  finish()
  await vi.waitFor(() => { expect(warn).toHaveBeenCalled() })
  ctx.emit('connection/reset')
  await vi.waitFor(() => { expect(call).toHaveBeenCalledTimes(2) })
  expect(first.signal.aborted).toBe(true)
  expect(ctx.deviceRecognition.signal.aborted).toBe(false)
  expect(stored).toHaveBeenCalledTimes(2)
})

it('does not collect browser evidence without report access', async () => {
  const stored = vi.spyOn(profile, 'browserProfileKey')
  onTestFinished(() => { stored.mockRestore() })
  const { open, call, fiber } = await setup('answer', action => action !== 'deviceHub/reportRecognition', 'browser-profile')
  await vi.waitFor(() => { expect(open).toHaveBeenCalledOnce() })
  await fiber.dispose()
  expect(stored).not.toHaveBeenCalled()
  expect(call).not.toHaveBeenCalled()
})

it('switches collectors on a live presence stream and lets a newly mounted plugin respond', async () => {
  const reading = Promise.withResolvers<AbortSignal>()
  const stored = vi.spyOn(profile, 'browserProfileKey').mockImplementation(async (signal) => {
    reading.resolve(signal)
    await new Promise<Event>((resolve) => { signal.addEventListener('abort', resolve, { once: true }) })
    return null
  })
  onTestFinished(() => { stored.mockRestore() })
  const { ctx, open, call, nextSource, ended } = await setup('answer', true, 'browser-profile')
  const signal = await reading.promise
  const previous = ctx.deviceRecognition
  nextSource.resolve('enterprise')
  await vi.waitFor(() => { expect(ctx.get('deviceRecognition')?.source).toBe('enterprise') })
  await ctx.plugin({
    inject: ['deviceRecognition'],
    async apply(scope: Context) {
      const request = scope.deviceRecognition
      await request.report({ signedInventoryId: 'example' })
    },
  })
  await vi.waitFor(() => { expect(call).toHaveBeenCalledOnce() })
  await expect(previous.report('expired evidence')).rejects.toThrow()
  expect(call).toHaveBeenCalledOnce()
  expect(call.mock.calls[0]?.slice(1, 3)).toEqual(['deviceHub/reportRecognition', { args: { source: 'enterprise', evidence: { signedInventoryId: 'example' } } }])
  expect(signal.aborted).toBe(true)
  expect(stored).toHaveBeenCalledOnce()
  expect(ended).not.toHaveBeenCalled()
  expect(open).toHaveBeenCalledOnce()
})

it('keeps a login present when its browser cannot store a profile', async () => {
  const stored = vi.spyOn(profile, 'browserProfileKey').mockResolvedValue(null)
  onTestFinished(() => { stored.mockRestore() })
  const { call, ended } = await setup('answer', true, 'browser-profile')
  await vi.waitFor(() => { expect(stored).toHaveBeenCalledOnce() })
  expect(call).not.toHaveBeenCalled()
  expect(ended).not.toHaveBeenCalled()
})

it('reports a refused browser profile without ending presence', async () => {
  const stored = vi.spyOn(profile, 'browserProfileKey').mockResolvedValue('2d49efed-a136-4d41-85e4-b019ddae53e6')
  onTestFinished(() => { stored.mockRestore() })
  const { ctx, call, nextSource, ended } = await setup('answer', true)
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  call.mockResolvedValueOnce({ ok: false, error: { code: 'gateway/forbidden', message: 'Refused', details: {} } })
  nextSource.resolve('browser-profile')
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('Browser profile recognition failed'), expect.any(Error)) })
  expect(ended).not.toHaveBeenCalled()
})

it('silently abandons a cancelled collection when the Host withdraws recognition', async () => {
  const reading = Promise.withResolvers<AbortSignal>()
  const stored = vi.spyOn(profile, 'browserProfileKey').mockImplementation(async (signal) => {
    reading.resolve(signal)
    await new Promise<Event>((resolve) => { signal.addEventListener('abort', resolve, { once: true }) })
    throw new Error('Browser profile read cancelled')
  })
  onTestFinished(() => { stored.mockRestore() })
  const { ctx, call, ended, nextSource } = await setup('answer', true, 'browser-profile')
  const signal = await reading.promise
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  nextSource.resolve(null)
  await vi.waitFor(() => { expect(ctx.get('deviceRecognition')).toBeUndefined() })
  expect(signal.aborted).toBe(true)
  expect(warn).not.toHaveBeenCalled()
  expect(call).not.toHaveBeenCalled()
  expect(ended).not.toHaveBeenCalled()
})

it.each([['answer', false], ['none', true]] as const)('skips presence for %s interaction with access %s', async (interactions, allowed) => {
  const { ctx, fiber, open, call } = await setup(interactions, allowed)
  const holder = new AbortController()
  try {
    ctx.resources.pin('dsh-resource://device-hub/devices', holder.signal)
    if (allowed) await vi.waitFor(() => { expect(call).toHaveBeenCalledOnce() })
    else expect(ctx.resources.source('dsh-resource://device-hub/devices').getSnapshot().status).toBe('none')
    expect(open).not.toHaveBeenCalled()
  } finally {
    holder.abort()
    await fiber.dispose()
  }
})
