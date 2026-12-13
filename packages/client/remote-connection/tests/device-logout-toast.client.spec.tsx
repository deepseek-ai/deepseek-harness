// @vitest-environment jsdom
/** Device sign-out results remain in the shell after the initiating view closes. */
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { DeviceId } from '@deepseek-ai/dsh-device-hub/types'
import { DeviceLogoutToast } from '../src/client/DeviceLogoutToast.tsx'
import { deviceLocales } from '../src/client/device-locales.ts'
import { DeviceOperations } from '../src/client/device-operations.ts'

afterEach(() => { cleanup(); vi.useRealTimers() })

it('shows named success and refusal toasts after their replies and dismisses each in turn', async () => {
  vi.useFakeTimers()
  const id = brandString<DeviceId>('phone')
  const request = vi.fn<ConstructorParameters<typeof DeviceOperations>[0]['requestLogout']>()
  const operations = new DeviceOperations({ requestLogout: request })
  operations.setAvailable(true)
  const face = operations.inject()
  render(<DeviceLogoutToast useDeviceLogout={bindSnapshotSelector(face.hooks.deviceLogout)}
    dismissDeviceNotice={face.dismissDeviceNotice} t={makeTranslate(deviceLocales.en)} />)
  expect(screen.queryByRole('alert')).toBeNull()
  await act(async () => {
    request.mockResolvedValueOnce({ ok: true, value: { status: 'completed', deviceId: id, issuers: [{ issuer: 'token', state: 'revoked' }] } })
    await face.logoutDevice(id, 'Phone')
    request.mockResolvedValueOnce({ ok: true, value: { status: 'rejected', reason: 'unsupported' } })
    await face.logoutDevice(id, 'Tablet')
  })
  expect(screen.getByRole('alert').textContent).toBe('Signed out associated sessions on Phone')
  act(() => { vi.advanceTimersByTime(4000) })
  expect(screen.getByRole('alert').textContent).toBe('Tablet does not support remote sign-out')
  act(() => { vi.advanceTimersByTime(4000) })
  expect(screen.queryByRole('alert')).toBeNull()
})
