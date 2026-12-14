// @vitest-environment jsdom
/** Device identity, availability and sign-out confirmation in Remote connection settings. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { ResourceSnapshot } from '@deepseek-ai/dsh-client-resources/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import type { DeviceId, DeviceInfo, DeviceList, DevicePresenceId } from '@deepseek-ai/dsh-device-hub/types'
import { DeviceSection } from '../src/client/DeviceSection.tsx'
import { deviceLocales } from '../src/client/device-locales.ts'
import type { DeviceOperationsFace } from '../src/client/device-operations.ts'

afterEach(cleanup)

const macId = brandString<DeviceId>('mac')
const phoneId = brandString<DeviceId>('phone')
const phone: DeviceInfo = {
  id: phoneId, model: 'Pixel 8', kind: 'phone', platform: 'android', platformVersion: '15', browser: { name: 'Chrome', version: '130' },
  lastLoginAt: 1701000000000, states: [{ source: 'dsh/gateway', status: 'disconnected' }], secure: true,
}
const list: DeviceList = {
  currentDeviceId: macId, hostId: brandString<DeviceId>('host'), pollIntervalMs: 100,
  devices: [
    { id: brandString<DeviceId>('legacy'), kind: 'plugin-device', secure: false, states: [] },
    phone,
    { id: macId, kind: 'browser', platform: 'macos', browser: { name: 'Safari', version: '26' },
      states: [{ source: 'dsh/gateway', status: 'live' }], secure: true, lastLoginAt: 0 },
  ],
}
type LogoutState = ReturnType<DeviceOperationsFace['hooks']['deviceLogout']['getSnapshot']>

function setup(value = list) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const locale = new LocaleRuntime(ctx)
  locale.register('remoteDevices', deviceLocales)
  locale.register('common', 'en', { cancel: 'Cancel', close: 'Close' })
  locale.setLocale('en')
  const state = createSnapshotStore<LogoutState>({ available: true, pending: new Map(), notices: [] })
  const frame = createSnapshotStore<ResourceSnapshot<DeviceList>>({ status: 'live', value, failure: undefined })
  const useFrame = bindSnapshotSelector(frame)
  const read = vi.fn((_address: string) => useFrame(state => state))
  const logoutDevice = vi.fn(async () => {})
  render(<DeviceSection t={locale.bind('remoteDevices')} useResource={read as React.ComponentProps<typeof DeviceSection>['useResource']}
    useLocale={bindSnapshotSelector(locale)} useDeviceLogout={bindSnapshotSelector(state)} logoutDevice={logoutDevice} />)
  const setFrame = (status: ResourceSnapshot<DeviceList>['status'], newList?: DeviceList) => {
    act(() => { frame.set({ status, value: newList, failure: undefined }) })
  }
  const setState = (change: Partial<LogoutState>) => { act(() => { state.set({ ...state.getSnapshot(), ...change }) }) }
  return { locale, read, logoutDevice, setFrame, setState }
}

it('pins the calling device and lists other devices by most recent sign-in', () => {
  const { locale, setFrame } = setup({ ...list, currentDeviceId: null })
  const rows = within(screen.getByRole('list', { name: 'Devices' })).getAllByRole('listitem')
  expect(rows.map(row => document.getElementById(row.getAttribute('aria-labelledby')!)?.textContent))
    .toEqual(['Pixel 8', 'Safari on macOS', 'Unknown device'])
  expect(screen.queryByText('This device')).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
  setFrame('live', list)
  expect(screen.getAllByRole('listitem')[0]).toBe(rows[1])
  expect(within(rows[1]!).getByText('This device')).toBeTruthy()
  expect(within(rows[1]!).getByText('Online')).toBeTruthy()
  expect(within(rows[1]!).queryByText('Browser version 26')).toBeNull()
  expect(within(rows[1]!).queryByRole('button')).toBeNull()
  for (const text of ['Mobile device', 'Android 15', 'Chrome 130']) {
    expect(within(rows[0]!).queryByText(text)).toBeNull()
  }
  for (const text of ['Last sign-in', 'Offline']) {
    expect(within(rows[0]!).getByText(text)).toBeTruthy()
  }
  expect(rows[0]!.querySelector('time')?.dateTime).toBe(new Date(phone.lastLoginAt!).toISOString())
  expect(within(rows[2]!).getByText('Connection unknown')).toBeTruthy()
  expect(within(rows[2]!).queryByText('Last sign-in')).toBeNull()
  act(() => { locale.setLocale('zh') })
  expect(screen.getByRole('listitem', { name: 'macOS 上的 Safari' })).toBeTruthy()
})

it('shows a loading indicator, retries failed reads and omits an empty directory', () => {
  const { setFrame, read } = setup()
  setFrame('loading')
  expect(screen.getByRole('status', { name: 'Loading devices' }).getAttribute('aria-busy')).toBe('true')
  for (const status of ['none', 'failed'] as const) {
    setFrame(status, list)
    expect(screen.getByRole('alert').textContent).toBe('Could not load devices')
    expect(screen.queryByRole('list')).toBeNull()
  }
  fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
  expect(read).toHaveBeenLastCalledWith('dsh-resource://device-hub/devices?retry=1')
  setFrame('live', list)
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Sign out on Pixel 8' }))
  setFrame('failed')
  fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
  setFrame('live', { ...list, devices: list.devices.filter(device => device.id === macId) })
  expect(document.activeElement).toBe(screen.getByRole('listitem', { name: 'Safari on macOS' }))
  setFrame('live', { ...list, devices: [] })
  expect(screen.queryByRole('region')).toBeNull()
})

it('asks for confirmation before signing out an offline device and initially focuses Cancel', () => {
  const { logoutDevice } = setup()
  const action = screen.getByRole('button', { name: 'Sign out on Pixel 8' })
  action.focus()
  fireEvent.click(action)
  const dialog = screen.getByRole('dialog', { name: deviceLocales.en['confirm.logout'].replace('{name}', 'Pixel 8') })
  expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel', description: deviceLocales.en['impact.logout'] }))
  for (const key of ['Enter', ' ']) {
    const held = new KeyboardEvent('keydown', { key, repeat: true, bubbles: true, cancelable: true })
    fireEvent(document.activeElement!, held)
    expect(held.defaultPrevented).toBe(true)
  }
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(action)
  expect(logoutDevice).not.toHaveBeenCalled()
  fireEvent.click(action)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))
  expect(logoutDevice).not.toHaveBeenCalled()
  fireEvent.click(action)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Sign out' }))
  expect(logoutDevice).toHaveBeenCalledExactlyOnceWith(phoneId, 'Pixel 8')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(within(screen.getByRole('listitem', { name: 'Pixel 8' })).queryByRole('status')).toBeNull()
})

it('disables an in-flight sign-out without blocking another device', () => {
  const { setState, logoutDevice } = setup()
  logoutDevice.mockImplementationOnce(async () => { setState({ pending: new Map([[phoneId, 'Pixel 8']]) }) })
  const action = screen.getByRole('button', { name: 'Sign out on Pixel 8' })
  action.focus()
  fireEvent.click(action)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Sign out' }))
  expect(document.activeElement).toBe(screen.getByRole('listitem', { name: 'Pixel 8' }))
  expect(action).toHaveProperty('disabled', true)
  expect(action.getAttribute('aria-busy')).toBe('true')
  fireEvent.click(action)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('button', { name: 'Sign out on Unknown device' })).toHaveProperty('disabled', false)
  setState({ pending: new Map() })
  expect(action).toHaveProperty('disabled', false)
  expect(document.activeElement).toBe(action)
})

it.each([
  { movesFocus: false, focusedAfterRefresh: 'Device management' },
  { movesFocus: true, focusedAfterRefresh: 'Sign out on Unknown device' },
])('focuses $focusedAfterRefresh when a signed-out device disappears', ({ movesFocus }) => {
  const { setState, setFrame, logoutDevice } = setup()
  logoutDevice.mockImplementationOnce(async () => { setState({ pending: new Map([[phoneId, 'Pixel 8']]) }) })
  const action = screen.getByRole('button', { name: 'Sign out on Pixel 8' })
  action.focus()
  fireEvent.click(action)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Sign out' }))
  setState({ pending: new Map() })
  expect(document.activeElement).toBe(action)

  const other = screen.getByRole('button', { name: 'Sign out on Unknown device' })
  if (movesFocus) other.focus()
  setFrame('live', { ...list, devices: list.devices.filter(device => device.id !== phoneId) })
  expect(screen.queryByRole('listitem', { name: 'Pixel 8' })).toBeNull()
  const target = movesFocus ? other : screen.getByRole('heading', { name: 'Device management' })
  expect(document.activeElement).toBe(target)
})

it('shows a pairing applicant without a sign-out action until its login is admitted', () => {
  const { locale, setFrame, logoutDevice } = setup()
  act(() => { locale.setLocale('zh') })
  const row = within(screen.getByRole('listitem', { name: 'Pixel 8' }))
  const setPresence = (states: DeviceInfo['states']) => {
    setFrame('live', { ...list, devices: list.devices.map(device => device.id === phoneId ? { ...device, states } : device) })
  }
  fireEvent.click(row.getByRole('button'))
  setPresence([{ source: 'dsh/admission', status: 'pending' }])
  expect(row.getByText('配对中')).toBeTruthy()
  expect(row.queryByRole('button')).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(logoutDevice).not.toHaveBeenCalled()

  setPresence([{ source: 'dsh/admission', status: 'preparing' }])
  expect(row.getByText('等待连接')).toBeTruthy()
  expect(row.getByRole('button', { name: '退出登录：Pixel 8' })).toBeTruthy()
  const provider = { source: 'observer', status: 'pending', streamId: brandString<DevicePresenceId>('probe') }
  setPresence([provider, { source: 'dsh/gateway', status: 'live' }])
  expect(row.getByText('在线')).toBeTruthy()
  setPresence([{ source: 'dsh/gateway', status: 'disconnected' }])
  expect(row.getByText('离线')).toBeTruthy()
  setPresence([{ source: 'dsh/admission', status: 'unknown' }])
  expect(row.getByText('连接状态未知')).toBeTruthy()
  setPresence([provider])
  expect(row.getByText('连接状态未知')).toBeTruthy()
})

it('dismisses an open confirmation when access is withdrawn or the target becomes the calling device', () => {
  const { setState, setFrame, logoutDevice } = setup()
  const row = screen.getByRole('listitem', { name: 'Pixel 8' })
  fireEvent.click(within(row).getByRole('button'))
  setState({ available: false })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
  expect(document.activeElement).toBe(row)
  setState({ available: true })
  fireEvent.click(within(row).getByRole('button'))
  setFrame('live', { ...list, currentDeviceId: phoneId })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(within(row).queryByRole('button')).toBeNull()
  expect(logoutDevice).not.toHaveBeenCalled()
})

it('returns focus to Device management if the selected device disappears', () => {
  const { setFrame, logoutDevice } = setup()
  const button = screen.getByRole('button', { name: 'Sign out on Pixel 8' })
  button.focus()
  fireEvent.click(button)
  setFrame('live', { ...list, devices: list.devices.filter(device => device.id !== phoneId) })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Device management' }))
  expect(logoutDevice).not.toHaveBeenCalled()
})

it('closes a confirmation when the browser switches to another Host listing the same device', () => {
  const { setFrame, logoutDevice } = setup()
  fireEvent.click(screen.getByRole('button', { name: 'Sign out on Pixel 8' }))
  setFrame('live', { ...list, hostId: brandString<DeviceId>('other-host') })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(logoutDevice).not.toHaveBeenCalled()
})

it('keeps sparse identities and unknown presence readable and omits unrepresentable dates', () => {
  const streamId = brandString<DevicePresenceId>('watcher')
  const devices: DeviceInfo[] = [
    { id: macId, kind: 'desktop', platform: 'freebsd', secure: false, states: [] },
    { id: phoneId, kind: 'phone', browser: { name: 'Safari' }, lastLoginAt: 1e20, secure: true, states: [
      ...phone.states, { source: 'observer', status: 'live', streamId },
    ] },
    { id: brandString<DeviceId>('tablet'), kind: 'phone', platform: 'ios', platformVersion: '26',
      browser: { name: 'Safari', version: '26.2' }, secure: true, states: [] },
  ]
  setup({ ...list, devices })
  expect(screen.getByRole('listitem', { name: 'Desktop client on freebsd' })).toBeTruthy()
  const safari = screen.getByRole('listitem', { name: 'Safari' })
  expect(within(safari).queryByText('Mobile device')).toBeNull()
  expect(within(safari).getByText('Connection unknown')).toBeTruthy()
  expect(safari.querySelector('time')).toBeNull()
  const ios = screen.getByRole('listitem', { name: 'Safari on iOS' })
  expect(within(ios).queryByText('iOS 26')).toBeNull()
})

it('keeps focus where the user moved it while reloading the directory', () => {
  const { setFrame } = setup()
  render(<button type="button">Elsewhere</button>)
  const outside = screen.getByRole('button', { name: 'Elsewhere' })
  setFrame('failed')
  fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
  setFrame('loading')
  outside.focus()
  setFrame('live', list)
  expect(document.activeElement).toBe(outside)
})
