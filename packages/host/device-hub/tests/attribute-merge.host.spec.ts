/** Attribute conflicts when an admitted browser identifies its existing profile. */
import type { DeviceId, DeviceInfo } from '@deepseek-ai/dsh-device-hub/types'
import { expect, expectTypeOf, it, onTestFinished, vi } from 'vitest'
import { browserProfileId, newDeviceId } from '../src/identity.ts'
import { fixture, gateway, reportProfile } from './host-fixture.ts'

declare module '@deepseek-ai/dsh-device-hub/types' {
  interface DeviceAttributeMap {
    'merge/lastAccessAt': string
    'merge/tags': string[]
    'merge/attempts': number | null
  }
}

async function pendingIdentification() {
  const { ctx, hub, peer, device } = await fixture()
  const key = newDeviceId()
  const profile = browserProfileId(key)!
  hub.bind(peer, { ...device, id: profile })
  const login = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  hub.bindLogin(login, device)
  const browser = gateway(ctx, login)
  await browser.next()
  onTestFinished(async () => { await browser.return?.() })
  return { ctx, hub, profile, provisional: device.id, login, identify: () => reportProfile(ctx, login, key) }
}

it('merges each conflicting field in profile and login order and owns the resulting values', async () => {
  const { hub, profile, provisional, login, identify } = await pendingIdentification()
  const accessed = hub.registerAttribute('merge/lastAccessAt', {
    merge(profileValue, loginValue) {
      expectTypeOf(profileValue).toEqualTypeOf<string>()
      return profileValue > loginValue ? profileValue : loginValue
    },
  })
  accessed.set(profile, '2026-11-25T09:00:00Z')
  accessed.set(provisional, '2026-11-25T10:00:00Z')
  const mergedTags: string[] = []
  const tags = hub.registerAttribute('merge/tags', {
    merge(profileValue, loginValue) {
      mergedTags.push(...profileValue, ...loginValue)
      return mergedTags
    },
  })
  tags.set(profile, ['known profile'])
  tags.set(provisional, ['new login'])
  const mergeAttempts = vi.fn((_profile: number | null, _login: number | null) => null)
  const attempts = hub.registerAttribute('merge/attempts', { merge: mergeAttempts })
  attempts.set(provisional, 2)

  await identify()
  mergedTags.push('changed by caller')
  expect(mergeAttempts).not.toHaveBeenCalled()
  expect(hub.lookup(login)).toMatchObject({ id: profile, attributes: {
    'merge/lastAccessAt': '2026-11-25T10:00:00Z', 'merge/tags': ['known profile', 'new login'], 'merge/attempts': 2,
  } })
  expect(hub.get(provisional)).toBeUndefined()
})

it('keeps profile values on resolver errors and continues merging other fields and identifying the browser', async () => {
  const { ctx, hub, profile, provisional, login, identify } = await pendingIdentification()
  const warning = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  onTestFinished(() => { warning.mockRestore() })
  const failure = new Error('could not merge tags')
  const tags = hub.registerAttribute('merge/tags', {
    merge(profileValue) {
      profileValue.push('discarded mutation')
      throw failure
    },
  })
  const attempts = hub.registerAttribute('merge/attempts', { merge: () => Number.NaN })
  const accessed = hub.registerAttribute('merge/lastAccessAt', { merge: (_profile, recent) => recent })
  tags.set(profile, ['known profile'])
  tags.set(provisional, ['new login'])
  attempts.set(profile, null)
  attempts.set(provisional, 0)
  accessed.set(profile, 'before')
  accessed.set(provisional, 'after')

  await identify()
  expect(hub.lookup(login)).toMatchObject({ id: profile, attributes: {
    'merge/tags': ['known profile'], 'merge/attempts': null, 'merge/lastAccessAt': 'after',
  } })
  expect(hub.get(provisional)).toBeUndefined()
  expect(warning).toHaveBeenCalledWith(expect.any(String), 'merge/tags', failure)
  expect(warning).toHaveBeenCalledWith(expect.any(String), 'merge/attempts', expect.objectContaining({ code: 'DEVICE_HUB_INVALID_ATTRIBUTE' }))
})

it('publishes the retired login and final merged profile to a directory subscriber', async () => {
  const { hub, profile, provisional, identify } = await pendingIdentification()
  const tags = hub.registerAttribute('merge/tags', { merge: (existing, login) => [...existing, ...login] })
  tags.set(profile, ['profile'])
  tags.set(provisional, ['login'])

  const inventory = new Map<DeviceId, DeviceInfo>()
  const changes: DeviceId[] = []
  hub.observeDirectory((event) => {
    switch (event.type) {
      case 'snapshot':
        for (const device of event.devices) inventory.set(device.id, device)
        break
      case 'updated':
        inventory.set(event.device.id, event.device)
        changes.push(event.device.id)
        break
      case 'removed':
        inventory.delete(event.deviceId)
        changes.push(event.deviceId)
        break
    }
  })
  expect(new Set(inventory.keys())).toEqual(new Set([profile, provisional]))
  await identify()
  expect(changes.sort()).toEqual([provisional, profile].sort())
  expect([...inventory.values()]).toEqual([hub.get(profile)])
  expect(inventory.get(profile)?.attributes).toEqual({ 'merge/tags': ['profile', 'login'] })
})
