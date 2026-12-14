/** Browser-supplied details in the Host's authenticated device directory. */
import type { Context } from '@deepseek-ai/cordis'
import type { BrowserDetailsReport, DeviceObservation } from '@deepseek-ai/dsh-device-hub/types'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { expect, it, onTestFinished, vi } from 'vitest'
import { browserProfileId, newDeviceId } from '../src/identity.ts'
import { caller, fixture, gateway, reportProfile } from './host-fixture.ts'

async function openPresence(ctx: Context, peer: PeerScope) {
  const presence = gateway(ctx, peer)
  onTestFinished(async () => { await presence.return?.() })
  expect((await presence.next()).done).toBe(false)
  return presence
}

function report(ctx: Context, peer: PeerScope, details: BrowserDetailsReport, signal = peer.signal): void {
  caller(ctx, peer, 'reportBrowserDetails', signal).reportBrowserDetails(details, signal)
}

it('fills missing display fields and keeps more precise HTTPS login details', async () => {
  const { ctx, device, hub, peer } = await fixture(5, false)
  const http = { platform: 'android', platformVersion: '15.0.0', browser: { name: 'Chrome', version: '145.0.7212.17' } }
  hub.bindLogin(peer, { ...device, ...http })
  await openPresence(ctx, peer)

  const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const list = () => caller(ctx, owner, 'list').list(owner.signal)
  const observer = vi.fn<(event: DeviceObservation) => void>()
  hub.observeDevice(device.id, observer)
  report(ctx, peer, {
    platform: 'Android', platformVersion: '10', browser: { name: 'Chrome', version: '145' }, model: 'Pixel 8',
  })
  expect(list().devices).toEqual([{ ...device, ...http, platform: 'Android', model: 'Pixel 8', states: [{ source: 'dsh/gateway', status: 'live' }] }])

  report(ctx, peer, {
    platform: 'Android', platformVersion: '10', browser: { name: 'Chrome', version: '145' }, model: 'Pixel 8',
  })
  expect(observer.mock.calls.map(([event]) => event.type)).toEqual(['snapshot', 'updated'])
})

it('uses browser details for login fields that the provider could not identify', async () => {
  const { ctx, device, hub, peer } = await fixture(5, false)
  hub.bindLogin(peer, device)
  await openPresence(ctx, peer)
  const reportDetails = {
    platform: 'Linux', platformVersion: '6.12', browser: { name: 'Firefox', version: '149.0' },
  } satisfies BrowserDetailsReport
  report(ctx, peer, reportDetails)
  const bound = hub.lookup(peer)
  expect(bound).toMatchObject(reportDetails)
  expect(bound?.id).toBe(device.id)

  hub.bindLogin(peer, { ...device, platform: 'linux', browser: { name: 'Firefox' } })
  expect(hub.lookup(peer)).toMatchObject(reportDetails)
  hub.bindLogin(peer, { ...device, platform: 'windows', browser: { name: 'Microsoft Edge' } })
  expect(hub.lookup(peer)).toMatchObject({ platform: 'Linux', platformVersion: '6.12', browser: { name: 'Microsoft Edge' } })
  expect(hub.lookup(peer)?.browser).not.toHaveProperty('version')
})

it('keeps the page spelling and uses login details only for the same platform', async () => {
  const { ctx, device, hub, peer } = await fixture(5, false)
  const login = { ...device, platform: 'chromeos', model: 'Chromebook Plus', platformVersion: '147.0.7680.112' }
  hub.bindLogin(peer, login)
  await openPresence(ctx, peer)

  report(ctx, peer, { browser: { name: 'Chrome' } })
  expect(hub.lookup(peer)).toMatchObject(login)
  report(ctx, peer, { platform: 'Chrome OS', platformVersion: '147', model: 'Chromebook' })
  expect(hub.lookup(peer)).toMatchObject({ ...login, platform: 'Chrome OS' })

  report(ctx, peer, { platform: 'FreeBSD' })
  const display = hub.lookup(peer)
  expect(display).toMatchObject({ id: device.id, platform: 'FreeBSD' })
  expect(display).not.toHaveProperty('model')
  expect(display).not.toHaveProperty('platformVersion')
})

it('retains earlier details on sparse page reports and normalizes browser names', async () => {
  const { ctx, device, hub, peer } = await fixture(5, false)
  hub.bindLogin(peer, device)
  await openPresence(ctx, peer)

  report(ctx, peer, { browser: { name: 'Edge' } })
  expect(hub.lookup(peer)).toMatchObject({ browser: { name: 'Microsoft Edge' } })
  expect(hub.lookup(peer)).not.toHaveProperty('platform')
  report(ctx, peer, { browser: { name: 'Edge', version: '145' } })
  expect(hub.lookup(peer)).toMatchObject({ browser: { name: 'Microsoft Edge', version: '145' } })
  expect(hub.lookup(peer)).not.toHaveProperty('platform')
  report(ctx, peer, { browser: { name: 'Edge', version: '145.0.7212.17' } })
  report(ctx, peer, { browser: { name: 'Microsoft Edge', version: '145' } })
  expect(hub.lookup(peer)).toMatchObject({ browser: { name: 'Microsoft Edge', version: '145.0.7212.17' } })

  report(ctx, peer, {
    platform: 'Android', model: 'Pixel 8', platformVersion: '15',
    browser: { name: 'Samsung Internet', version: '29.0' },
  })
  const details = {
    platform: 'Android', model: 'Pixel 8', platformVersion: '15',
    browser: { name: 'Samsung Internet for Android', version: '29.0' },
  }
  expect(hub.lookup(peer)).toMatchObject(details)
  report(ctx, peer, { browser: { name: 'Samsung Internet' } })
  expect(hub.lookup(peer)).toMatchObject(details)
  report(ctx, peer, { platform: 'Android', model: 'K' })
  expect(hub.lookup(peer)).toMatchObject(details)

  report(ctx, peer, { platform: 'FreeBSD', browser: { name: 'Edge' } })
  expect(hub.lookup(peer)).toMatchObject({ platform: 'FreeBSD', browser: { name: 'Microsoft Edge' } })
  expect(hub.lookup(peer)).not.toHaveProperty('model')
  expect(hub.lookup(peer)).not.toHaveProperty('platformVersion')
  expect(hub.lookup(peer)?.browser).not.toHaveProperty('version')
})

it.each(['before', 'after'] as const)('corrects an iPad display when details arrive %s profile recognition', async (timing) => {
  const { ctx, device, hub, peer } = await fixture()
  const loginAt = Date.UTC(2026, 10, 26, 2)
  const mac = {
    ...device, kind: 'browser' as const, platform: 'macos', platformVersion: '10.15.7',
    model: 'MacBook Pro', browser: { name: 'Safari', version: '18.6' }, loginAt,
  }
  const profile = newDeviceId()
  const id = browserProfileId(profile)!
  hub.bindLogin(peer, mac)
  await openPresence(ctx, peer)

  if (timing === 'after') await reportProfile(ctx, peer, profile)
  report(ctx, peer, { platform: 'iOS', desktopModeIPad: true, browser: { name: 'Safari' } })
  if (timing === 'before') {
    expect(hub.get(device.id)).toMatchObject({ kind: 'phone', platform: 'iOS' })
    await reportProfile(ctx, peer, profile)
  }
  expect(hub.get(device.id)).toBeUndefined()
  const display = { id, kind: 'phone', secure: true, platform: 'iOS', browser: { name: 'Safari', version: '18.6' }, lastLoginAt: loginAt }
  expect(hub.get(id)).toMatchObject(display)
  expect(hub.get(id)).not.toHaveProperty('model')
  expect(hub.get(id)).not.toHaveProperty('platformVersion')

  report(ctx, peer, { platform: 'macOS', platformVersion: '10.15.7' })
  expect(hub.get(id)).toMatchObject({ id, kind: 'browser', platform: 'macOS', model: 'MacBook Pro', platformVersion: '10.15.7' })
  report(ctx, peer, { platform: 'iOS', desktopModeIPad: true })
  expect(hub.get(id)).toMatchObject(display)

  hub.bindLogin(peer, mac)
  expect(hub.get(id)).toMatchObject(display)
  expect(hub.get(id)).not.toHaveProperty('platformVersion')
  await peer.dispose()
  expect(hub.get(id)).toMatchObject({ ...display, states: [{ source: 'dsh/gateway', status: 'disconnected' }] })
})

it.each([
  { kind: 'unknown' },
  { kind: 'phone', platform: 'ios' },
] as const)('displays an iPad with additional login information %j', async (login) => {
  const { ctx, device, hub, peer } = await fixture(5, false)
  hub.bindLogin(peer, { ...device, ...login })
  await openPresence(ctx, peer)

  report(ctx, peer, { platform: 'iOS', platformVersion: '18.6' })
  report(ctx, peer, { platform: 'iOS', desktopModeIPad: true })
  expect(hub.lookup(peer)).toMatchObject({ kind: 'phone', platform: 'iOS', platformVersion: '18.6' })
})

it('moves only the reported details from the Peer identified in a shared provisional row', async () => {
  const { ctx, device, hub, peer } = await fixture()
  const other = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const login = { ...device, platform: 'ios' }
  hub.bindLogin(peer, login)
  hub.bindLogin(other, login)
  await openPresence(ctx, peer)
  await openPresence(ctx, other)

  report(ctx, peer, { platform: 'iOS', model: 'iPhone 16' })
  const key = newDeviceId()
  await reportProfile(ctx, peer, key)
  expect(hub.lookup(peer)).toMatchObject({ id: browserProfileId(key), model: 'iPhone 16' })
  expect(hub.lookup(other)?.id).toBe(device.id)
  expect(hub.lookup(other)).not.toHaveProperty('model')

  report(ctx, other, { platform: 'iOS', model: 'iPhone SE' })
  expect(hub.lookup(other)).toMatchObject({ id: device.id, model: 'iPhone SE' })
  expect(hub.lookup(peer)?.model).toBe('iPhone 16')
})

it('displays the returning browser report over retained details for the same device', async () => {
  const { ctx, device, hub, peer } = await fixture()
  const key = newDeviceId()
  const id = browserProfileId(key)!
  hub.bindLogin(peer, device)
  await openPresence(ctx, peer)
  await reportProfile(ctx, peer, key)
  report(ctx, peer, { platform: 'Chrome OS', platformVersion: '147', model: 'Chromebook' })
  await peer.dispose()
  expect(hub.get(id)).toMatchObject({ platform: 'Chrome OS', states: [{ source: 'dsh/gateway', status: 'disconnected' }] })

  const returning = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  hub.bindLogin(returning, { ...device, id: newDeviceId() })
  await openPresence(ctx, returning)
  await reportProfile(ctx, returning, key)
  report(ctx, returning, { platform: 'FreeBSD' })
  const display = hub.get(id)
  expect(display).toMatchObject({ id, platform: 'FreeBSD', states: [{ source: 'dsh/gateway', status: 'live' }] })
  expect(display).not.toHaveProperty('model')
  expect(display).not.toHaveProperty('platformVersion')
})

it('drops a departing browser report while another login still occupies its provisional row', async () => {
  const { ctx, device, hub, peer } = await fixture()
  const other = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const mac = {
    ...device, kind: 'browser' as const, model: 'MacBook Pro', platform: 'macos', platformVersion: '10.15.7',
  }
  hub.bindLogin(peer, mac)
  hub.bindLogin(other, mac)
  await openPresence(ctx, peer)
  await openPresence(ctx, other)

  report(ctx, peer, { platform: 'iOS', desktopModeIPad: true })
  expect(hub.get(device.id)).toMatchObject({ kind: 'phone', platform: 'iOS' })

  await peer.dispose()
  expect(hub.lookup(other)).toMatchObject({ ...mac, states: [{ source: 'dsh/gateway', status: 'live' }] })
  expect(hub.get(device.id)).toEqual(hub.lookup(other))
})

it('keeps provider display details on a row it shares with a reporting browser login', async () => {
  const { ctx, device, hub, peer } = await fixture()
  const provider = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const mac = { ...device, platform: 'macos', platformVersion: '15.1', model: 'Mac mini' }
  hub.bindLogin(peer, { ...device, kind: 'browser', platform: 'macos' })
  await openPresence(ctx, peer)
  const ipad = { platform: 'iOS', desktopModeIPad: true } satisfies BrowserDetailsReport
  report(ctx, peer, ipad)
  expect(hub.get(device.id)).toMatchObject({ kind: 'phone', platform: 'iOS' })

  hub.bind(provider, mac)
  report(ctx, peer, ipad)
  expect(hub.lookup(provider)).toMatchObject(mac)
  expect(hub.get(device.id)).toEqual(hub.lookup(provider))
})

it('limits reports to a live interactive browser login', async () => {
  const { ctx, device, hub, peer } = await fixture()
  const details = { platform: 'iOS' } satisfies BrowserDetailsReport
  expect(() => { hub.reportBrowserDetails(details, peer.signal) }).toThrow(expect.objectContaining({ code: 'device-hub/unbound' }))
  expect(() => { report(ctx, peer, details) }).toThrow(expect.objectContaining({ code: 'device-hub/unbound' }))

  const provider = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  hub.bind(provider, { ...device, id: newDeviceId() })
  await openPresence(ctx, provider)
  expect(() => { report(ctx, provider, details) }).toThrow(expect.objectContaining({ code: 'device-hub/browser-report-unavailable' }))

  const api = ctx.connection.createPeer({ principal: { kind: 'owner' }, interactions: 'none' })
  hub.bindLogin(api, { ...device, id: newDeviceId() })
  await openPresence(ctx, api)
  expect(() => { report(ctx, api, details) }).toThrow(expect.objectContaining({ code: 'device-hub/browser-report-unavailable' }))

  hub.bindLogin(peer, device)
  expect(() => { report(ctx, peer, details) }).toThrow(expect.objectContaining({ code: 'device-hub/browser-report-unavailable' }))
  const stream = await openPresence(ctx, peer)
  const cancellation = new Error('report was cancelled')
  expect(() => { report(ctx, peer, details, AbortSignal.abort(cancellation)) }).toThrow(cancellation)
  expect(hub.get(device.id)).not.toHaveProperty('platform')
  await stream.return?.()
  expect(() => { report(ctx, peer, details) }).toThrow(expect.objectContaining({ code: 'device-hub/browser-report-unavailable' }))
})

it('rejects oversized and inconsistent display reports before publishing any fields', async () => {
  const { ctx, device, hub, peer } = await fixture()
  hub.bindLogin(peer, device)
  await openPresence(ctx, peer)
  const initial = hub.get(device.id)
  const forgedTarget = { platform: 'iOS', deviceId: newDeviceId() } as const
  for (const details of [
    { platform: '' },
    { platform: '   ' },
    { platform: 'a'.repeat(129) },
    { platform: 'Chrome\u0000 OS' },
    { platform: 'Android', model: 'x'.repeat(4096) },
    { platform: 'Android', model: 'Pixel\u0000 8' },
    { platformVersion: '15' },
    { model: 'Pixel 8' },
    forgedTarget,
    { platform: 'Android', desktopModeIPad: true },
  ] satisfies BrowserDetailsReport[]) {
    expect(() => { report(ctx, peer, details) }).toThrow(expect.objectContaining({ code: 'device-hub/invalid-browser-report' }))
    expect(hub.get(device.id)).toEqual(initial)
  }
})
