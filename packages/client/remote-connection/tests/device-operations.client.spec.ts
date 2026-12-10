/** Confirmed device sign-out gestures and their shell notices. */
import { expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { DeviceId, DeviceLogoutResult } from '@deepseek-ai/dsh-device-hub/types'
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { DeviceOperations } from '../src/client/device-operations.ts'

const phone = brandString<DeviceId>('phone')
const tablet = brandString<DeviceId>('tablet')

function fixture() {
  const request = vi.fn<ConstructorParameters<typeof DeviceOperations>[0]['requestLogout']>()
  const operations = new DeviceOperations({ requestLogout: request })
  const face = operations.inject()
  const state = () => face.hooks.deviceLogout.getSnapshot()
  return { request, operations, face, state }
}

it('submits once per device and shows each outcome in completion order', async () => {
  const { request, operations, face, state } = fixture()
  await face.logoutDevice(phone, 'Phone')
  expect(request).not.toHaveBeenCalled()
  operations.setAvailable(true)
  const first = Promise.withResolvers<RemoteResult<DeviceLogoutResult>>()
  const second = Promise.withResolvers<RemoteResult<DeviceLogoutResult>>()
  request.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const phoneResult = face.logoutDevice(phone, 'Phone')
  const tabletResult = face.logoutDevice(tablet, 'Tablet')
  await face.logoutDevice(phone, 'Phone')
  expect(request).toHaveBeenCalledTimes(2)
  expect([...state().pending.keys()]).toEqual([phone, tablet])
  expect(state().notices).toEqual([])
  second.resolve({ ok: true, value: { status: 'rejected', reason: 'unsupported' } })
  await tabletResult
  expect([...state().pending.keys()]).toEqual([phone])
  first.resolve({ ok: true, value: { status: 'completed', deviceId: phone, issuers: [{ issuer: 'token', state: 'revoked' }] } })
  await phoneResult
  const [unsupported, completed] = state().notices
  expect(state().pending.size).toBe(0)
  expect(unsupported).toMatchObject({ name: 'Tablet', outcome: 'unsupported' })
  expect(completed).toMatchObject({ name: 'Phone', outcome: 'completed' })
  face.dismissDeviceNotice(completed!.sequence)
  expect(state().notices).toHaveLength(2)
  face.dismissDeviceNotice(unsupported!.sequence)
  expect(state().notices).toEqual([completed])
})

it.each([
  [['partial'], 'partial'], [['failed', 'revoked'], 'partial'], [['failed', 'unsupported'], 'failed'],
] as const)('reports the confirmed progress of failed issuers %j', async (states, outcome) => {
  const { request, operations, face, state } = fixture()
  operations.setAvailable(true)
  request.mockResolvedValue({ ok: true, value: { status: 'failed', deviceId: phone,
    issuers: states.map((state, index) => ({ issuer: String(index), state })) } })
  await face.logoutDevice(phone, 'Phone')
  expect(state().notices[0]?.outcome).toBe(outcome)
})

it.each(['not-found', 'in-progress', 'no-known-issuer', 'unsupported'] as const)(
  'reports the immediate refusal %s', async (reason) => {
    const { request, operations, face, state } = fixture()
    operations.setAvailable(true)
    request.mockResolvedValue({ ok: true, value: { status: 'rejected', reason } })
    await face.logoutDevice(phone, 'Phone')
    expect(state().notices[0]?.outcome).toBe(reason)
  },
)

it('reports identification errors and uncertain transport results', async () => {
  const { request, operations, face, state } = fixture()
  operations.setAvailable(true)
  for (const code of ['device-hub/current-device', 'device-hub/device-required', 'device-hub/owner-required'] as const) {
    request.mockResolvedValueOnce({ ok: false, error: new RemoteError(code, 'denied', {}) })
    await face.logoutDevice(phone, 'Phone')
  }
  request.mockRejectedValueOnce(new Error('Connection closed'))
  await face.logoutDevice(phone, 'Phone')
  expect(state().notices.map(notice => notice.outcome)).toEqual(['current-device', 'device-required', 'unknown', 'unknown'])
})

it.each(['reset', 'revoke'] as const)('reports an interrupted request on %s and ignores its late result', async (event) => {
  const { request, operations, face, state } = fixture()
  operations.reset()
  expect(state().available).toBe(false)
  operations.setAvailable(true)
  const response = Promise.withResolvers<RemoteResult<DeviceLogoutResult>>()
  request.mockReturnValue(response.promise)
  const submitted = face.logoutDevice(phone, 'Phone')
  const signal = request.mock.calls[0]![1]
  if (event === 'reset') operations.reset()
  else operations.setAvailable(false)
  expect(signal?.aborted).toBe(true)
  response.resolve({ ok: true, value: { status: 'rejected', reason: 'in-progress' } })
  await submitted
  expect(state().available).toBe(event === 'reset')
  expect(state().notices).toEqual([expect.objectContaining({ outcome: 'unknown', name: 'Phone' })])
  expect(state().pending.size).toBe(0)
})
