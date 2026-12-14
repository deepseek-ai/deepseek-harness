/** Published directory codecs carry device information from independently built plugins. */
import { existsSync } from 'node:fs'
import Gateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { DeviceId, DeviceRevokeResult } from '@deepseek-ai/dsh-device-hub/types'
import type { InvocationDescriptor, TypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol'
import Registry, { type TypertContribution } from '@deepseek-ai/dsh-typert-registry'
import { expect, it, vi } from 'vitest'
import { fixture, gateway } from './host-fixture.ts'

const lib = new URL('../lib/', import.meta.url)

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    /** Login-management test issuer subject to explicit Gateway action grants. */
    'device-login-operator': { readonly kind: 'device-login-operator' }
  }
}

it.skipIf(!existsSync(new URL('index.js', lib)))('preserves device metadata and independent presence states in both directory codecs', async () => {
  const { TYPERT } = await import(new URL('typert.host.js', lib).href) as { TYPERT: { invocations: readonly InvocationDescriptor[] } }
  const { TYPERT_REMOTE } = await import(new URL('typert.remote-client.js', lib).href) as { TYPERT_REMOTE: TypertRemoteInfo }
  const host = TYPERT.invocations.find(item => item.method === 'list')
  const client = TYPERT_REMOTE.methods['deviceHub/list']
  const gateway = { source: 'dsh/gateway', status: 'live' }
  const ssh = { source: 'example/ssh', status: 'reconnecting', streamId: '7448ba26-6ae7-486c-9b91-2c7af9236dc2' }
  const device = { id: 'device-id', kind: 'ssh', states: [gateway, ssh], secure: true }
  const list = { hostId: 'host-id', currentDeviceId: null, devices: [device], pollIntervalMs: 2000 }
  for (const method of [host, client]) {
    if (method?.result.mode !== 'strict') throw new Error('Expected strict deviceHub/list result codec')
    const schema = method.result.create()
    expect(schema.parse(list)).toEqual(list)
    const identified = { ...list, currentDeviceId: device.id }
    expect(schema.parse(identified)).toEqual(identified)
    const withPlatform = { ...list, devices: [{ ...device, platform: 'freebsd' }] }
    expect(schema.parse(withPlatform)).toEqual(withPlatform)
    const withDeviceDetails = {
      ...list,
      devices: [{
        ...device, model: 'Pixel 9', platform: 'android', platformVersion: '15',
        browser: { name: 'Chrome', version: '130' },
      }, {
        ...device, browser: { name: 'Firefox' },
      }],
    }
    expect(schema.parse(withDeviceDetails)).toEqual(withDeviceDetails)
    const withLoginTime = { ...list, devices: [{ ...device, lastLoginAt: Date.UTC(2026, 10, 26, 2) }] }
    expect(schema.parse(withLoginTime)).toEqual(withLoginTime)
    const attributes = {
      'inventory/author': 'remote',
      'audit/lastAccessAt': '2026-11-25T06:30:00Z',
      'inventory/details': { labels: ['lab', null], ports: [22], managed: false },
    }
    const withAttributes = { ...list, devices: [{ ...device, attributes }] }
    expect(schema.parse(withAttributes)).toEqual(withAttributes)
    expect(() => schema.parse({ ...list, devices: [{ ...device, attributes: ['remote'] }] })).toThrow()
    expect(() => schema.parse({ ...list, devices: [{ ...device, attributes: { 'inventory/details': { score: Infinity } } }] })).toThrow()
    expect(() => schema.parse({ ...list, devices: [{ ...device, platform: 1 }] })).toThrow()
    expect(() => schema.parse({ ...list, devices: [{ ...device, kind: 1 }] })).toThrow()
    expect(() => schema.parse({ ...list, devices: [{ ...device, lastLoginAt: '2026-11-26T02:00:00Z' }] })).toThrow()
    expect(() => schema.parse({ ...list, devices: [{ ...device, browser: { version: '130' } }] })).toThrow()
    expect(() => schema.parse({ ...list, devices: [{ ...device, browser: { name: 'Chrome', version: 130 } }] })).toThrow()
    for (const state of [
      { ...gateway, status: 'reconnecting' },
      { source: ssh.source, status: ssh.status },
      { ...ssh, source: 7 },
      { ...ssh, status: 7 },
      { ...ssh, streamId: 7 },
    ]) {
      expect(() => schema.parse({ ...list, devices: [{ ...device, states: [state] }] })).toThrow()
    }
  }
})

it.skipIf(!existsSync(new URL('index.js', lib)))('opens presence without evidence and advertises a separate recognition endpoint', async () => {
  const { TYPERT } = await import(new URL('typert.host.js', lib).href) as { TYPERT: TypertContribution }
  const { TYPERT_REMOTE } = await import(new URL('typert.remote-client.js', lib).href) as { TYPERT_REMOTE: TypertRemoteInfo }
  const host = (method: string) => TYPERT.invocations.find(item => item.method === method)
  for (const method of [host('presence'), TYPERT_REMOTE.methods['deviceHub/presence']]) {
    if (method?.result.mode !== 'strict') throw new Error('Expected strict deviceHub/presence result codec')
    expect(method.parameters).toHaveLength(0)
    const schema = method.result.create()
    for (const recognition of [null, 'browser-profile', 'example/enterprise']) {
      const frame = { hostId: 'host-id', recognition }
      expect(schema.parse(frame)).toEqual(frame)
    }
    expect(() => schema.parse('host-id')).toThrow()
  }
  for (const method of [host('reportRecognition'), TYPERT_REMOTE.methods['deviceHub/reportRecognition']]) {
    expect(method?.parameters.map(parameter => parameter.wire)).toEqual(['source', 'evidence'])
  }

  const { ctx, hub, peer, device } = await fixture(5, false)
  await ctx.plugin(Registry).await()
  await ctx.plugin(RemoteAccess).await()
  await ctx.plugin(Gateway).await()
  ctx.typert.register(TYPERT)
  const source = 'example/inventory'
  const verify = vi.fn((value: unknown) => value === 'verified-proof' ? 'asset-42' : undefined)
  hub.registerRecognition(source, (_peer, evidence) => verify(evidence))
  hub.bindLogin(peer, device)
  const request = { namespace: 'deviceHub', method: 'reportRecognition', args: { source, evidence: 'verified-proof' } }
  const guest = ctx.connection.createPeer({ principal: { kind: 'device-login-operator' } })
  await expect(ctx.typertGateway.invoke({ ...request, peer: guest })).rejects.toMatchObject({ code: 'remote-access/denied' })
  expect(verify).not.toHaveBeenCalled()
  await ctx.typertGateway.invoke({ ...request, peer })
  expect(verify).toHaveBeenCalledExactlyOnceWith('verified-proof')
  expect(hub.lookup(peer)?.id).not.toBe(device.id)
})

it.skipIf(!existsSync(new URL('index.js', lib)))('checks device logout grants, targets and results through the published codecs', async () => {
  const { ctx, hub, peer } = await fixture()
  await ctx.plugin(Registry).await()
  await ctx.plugin(RemoteAccess).await()
  await ctx.plugin(Gateway).await()
  const { TYPERT } = await import(new URL('typert.host.js', lib).href) as { TYPERT: TypertContribution }
  const { TYPERT_REMOTE } = await import(new URL('typert.remote-client.js', lib).href) as { TYPERT_REMOTE: TypertRemoteInfo }
  ctx.typert.register(TYPERT)

  const action = 'deviceHub/requestLogout'
  const host = TYPERT.invocations.find(item => item.method === 'requestLogout')
  const client = TYPERT_REMOTE.methods[action]
  const schemas = [host, client].map((method) => {
    if (method?.result.mode !== 'strict') throw new Error('Expected strict deviceHub/requestLogout result codec')
    return method.result.create()
  })
  for (const method of ['getLogoutStatus', 'cancelPendingLogout', 'notifyDeviceCredentialsChanged']) {
    expect(TYPERT.invocations.some(item => item.method === method)).toBe(false)
    expect(TYPERT_REMOTE.methods).not.toHaveProperty('deviceHub/' + method)
  }
  const guest = ctx.connection.createPeer({ principal: { kind: 'device-login-operator' } })
  const current = brandString<DeviceId>('device-1')
  const target = brandString<DeviceId>('device-2')
  hub.bind(guest, { id: current, kind: 'desktop', secure: true })
  hub.bind(peer, { id: target, kind: 'desktop', secure: true })
  const ownsDevice = vi.fn((id: DeviceId) => id === target)
  const revokeDevice = vi.fn<() => Promise<DeviceRevokeResult>>().mockResolvedValue({ state: 'revoked' })
  hub.registerLogoutProvider('ssh', { mode: 'revoke', ownsDevice, revokeDevice, onLogoutFailed: vi.fn() })
  const invoke = (deviceId: DeviceId) => ctx.typertGateway.invoke({ namespace: 'deviceHub', method: 'requestLogout', args: { deviceId }, peer: guest })
  await expect(invoke(target)).rejects.toMatchObject({ code: 'remote-access/denied', details: { action } })
  expect(ownsDevice).not.toHaveBeenCalled()
  const revokeAccess = ctx.remoteAccess.registerPolicy('device-login-operator', { bindings: () => [{
    resource: { kind: 'global' }, role: { resource: 'global', name: 'manage-devices', actions: [action] },
  }] })
  const offline = await invoke(target)
  expect(revokeDevice).toHaveBeenCalledOnce()
  const stream = gateway(ctx, peer)
  try {
    await stream.next()
    ownsDevice.mockReturnValueOnce(false)
    const unowned = await invoke(target)
    expect(revokeDevice).toHaveBeenCalledOnce()
    const started = Promise.withResolvers<undefined>()
    const finish = Promise.withResolvers<DeviceRevokeResult>()
    revokeDevice.mockImplementationOnce(() => { started.resolve(undefined); return finish.promise })
    const first = invoke(target)
    try {
      await started.promise
      const overlapping = await invoke(target)
      for (const schema of schemas) {
        expect(schema.parse(overlapping)).toEqual({ status: 'rejected', reason: 'in-progress' })
      }
      expect(revokeDevice).toHaveBeenCalledTimes(2)
    } finally {
      finish.reject(new Error('Private issuer failure'))
    }
    const failed = await first
    const completed = await invoke(target)
    expect(revokeDevice).toHaveBeenCalledTimes(3)
    const sshDetails = { transports: [{ closed: true }], remaining: 0 }
    const cookieDetails = { sessions: { revoked: 2, pending: ['browser', null] } }
    revokeDevice.mockResolvedValueOnce({ state: 'revoked', details: sshDetails })
    hub.registerLogoutProvider('example/cookie', {
      mode: 'revoke', ownsDevice: id => id === target, onLogoutFailed: vi.fn(),
      revokeDevice: () => ({ state: 'partial', details: cookieDetails }),
    })
    const mixed = await invoke(target)
    expect(mixed).toMatchObject({ status: 'failed', issuers: [{ state: 'revoked' }, { state: 'partial' }] })
    for (const schema of schemas) {
      expect(schema.parse(offline)).toEqual({ deviceId: target, status: 'completed', issuers: [{ issuer: 'ssh', state: 'revoked' }] })
      expect(() => schema.parse({ status: 'rejected', reason: 'offline' })).toThrow()
      expect(schema.parse(unowned)).toEqual({ status: 'rejected', reason: 'no-known-issuer' })
      expect(schema.parse(failed)).toEqual({ deviceId: target, status: 'failed', issuers: [{ issuer: 'ssh', state: 'failed' }] })
      expect(schema.parse(completed)).toEqual({ deviceId: target, status: 'completed', issuers: [{ issuer: 'ssh', state: 'revoked' }] })
      expect(schema.parse(mixed)).toEqual({
        deviceId: target, status: 'failed', issuers: [
          { issuer: 'ssh', state: 'revoked', details: sshDetails },
          { issuer: 'example/cookie', state: 'partial', details: cookieDetails },
        ],
      })
      for (const row of [
        { issuer: 'example/cookie', state: 'needs-sync' },
        { issuer: 'example/cookie', state: 'partial', details: { remaining: Infinity } },
      ]) {
        expect(() => schema.parse({ deviceId: target, status: 'failed', issuers: [row] })).toThrow()
      }
      for (const status of ['pendingLogout', 'cancelled']) {
        expect(() => schema.parse({ deviceId: target, status, issuers: [], operationVersion: 1 })).toThrow()
      }
    }
  } finally {
    await stream.return?.()
  }
  await expect(invoke(current)).rejects.toMatchObject({ code: 'device-hub/current-device' })
  revokeAccess()
  await expect(invoke(target)).rejects.toMatchObject({ code: 'remote-access/denied' })
})
