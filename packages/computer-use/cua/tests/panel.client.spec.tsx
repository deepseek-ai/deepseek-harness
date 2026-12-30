// @vitest-environment jsdom
/** Permission UI distinguishes missing privileges, uncertainty, and application consent. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { CuaApplicationId, CuaApplicationState, CuaSystemPermissionState } from '../src/access-types.ts'
import { afterEach, expect, it, vi } from 'vitest'
import { ComputerUseControl, ComputerUsePreview, ComputerUseSettings } from '../src/client/ComputerUseSettings.tsx'
import { PermissionPanel, PermissionSetup, PermissionToast, type PermissionPanelProps } from '../src/client/PermissionPanel.tsx'
import type { PermissionView } from '../src/client/controller.ts'
import { en, zh } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.useRealTimers() })
const value: CuaApplicationState & { system: Extract<CuaSystemPermissionState, { platform: 'darwin' }> } = { system: { platform: 'darwin' as const, accessibility: false, screenRecording: true,
  helper: { pid: 9, path: '/native/helper' }, parent: { pid: 8, path: '/host/node' } },
allowedApps: [], blockedApps: [], persistentAvailable: true }

function observe(value: CuaApplicationState & { system: CuaSystemPermissionState }) {
  return { system: { value: value.system, busy: false, error: null },
    applications: { value, busy: false, error: null },
    icons: { value: {}, busy: false, error: null }, busy: false }
}

function fixture() {
  const state = createSnapshotStore<PermissionView>({
    systemInput: { value: { blocked: true, writable: true }, busy: false, error: null },
    previewAvailable: { value: false, busy: false, error: null },
    animationsAvailable: { value: false, busy: false, error: null },
    windowsProvider: { value: null, busy: false, error: null },
    system: { value: null, busy: true, error: null }, applications: { value: null, busy: true, error: null },
    icons: { value: null, busy: true, error: null }, busy: true, changing: false, toast: null,
  })
  const refresh = vi.fn()
  const input = createSnapshotStore({ status: 'ready' as const, writable: true,
    value: { enabled: true, blockSystemInput: true, blockPreview: false, blockAnimations: false },
    base: {}, user: {}, revision: 0 })
  const props = { useCuaPermissions: bindSnapshotSelector(state), useCuaInputPreference: bindSnapshotSelector(input), t: makeTranslate(en),
    desktopApp: true,
    setSystemInputBlocked: vi.fn(async (_blocked: boolean) => true),
    setPreviewBlocked: vi.fn(async (_blocked: boolean) => true),
    setAnimationsBlocked: vi.fn(async (_blocked: boolean) => true),
    refresh, request: vi.fn(), openSettings: vi.fn(), revoke: vi.fn(),
    retryApproval: vi.fn(), dismissToast: vi.fn(),
  } satisfies PermissionPanelProps
  return { state, props, input,
    publish(patch: Partial<PermissionView>) { act(() => { state.set({ ...state.getSnapshot(), ...patch }) }) },
  }
}

it('shows whether requests are allowed and saves the inverse block policy when toggled', async () => {
  const f = fixture()
  render(<PermissionPanel {...f.props} />)
  const control = screen.getByRole('switch', { name: en.allowInputTitle })
  expect(control.getAttribute('aria-checked')).toBe('false')
  expect(screen.getByText(en.allowInputBody)).toBeTruthy()
  const write = Promise.withResolvers<boolean>()
  f.props.setSystemInputBlocked.mockReturnValueOnce(write.promise)
  fireEvent.click(control)
  expect(control.hasAttribute('disabled')).toBe(true)
  await act(async () => { write.reject(new Error('read-only profile')); await Promise.allSettled([write.promise]) })
  expect(screen.getByRole('alert').textContent).toContain('read-only profile')
  f.props.setSystemInputBlocked.mockResolvedValueOnce(false)
  fireEvent.click(control)
  await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain(en.inputNotSaved) })
  expect(control.getAttribute('aria-checked')).toBe('false')
  fireEvent.click(control)
  await waitFor(() => { expect(control.hasAttribute('disabled')).toBe(false) })
  f.publish({ systemInput: { value: { blocked: false, writable: true }, busy: false, error: null } })
  expect(control.getAttribute('aria-checked')).toBe('true')
  fireEvent.click(control)
  await waitFor(() => { expect(f.props.setSystemInputBlocked.mock.calls).toEqual([[false], [false], [false], [true]]) })
  f.publish({ systemInput: { value: { blocked: null, writable: false }, busy: false, error: null } })
  expect(screen.queryByRole('switch')).toBeNull()
})

it('offers retry when the input setting cannot be read and keeps a failed write visible', async () => {
  const f = fixture()
  f.publish({ systemInput: { value: null, busy: true, error: null } })
  render(<PermissionPanel {...f.props} />)
  expect(screen.getByRole('switch', { hidden: true }).hasAttribute('disabled')).toBe(true)
  f.publish({ systemInput: { value: null, busy: false, error: 'offline' } })
  fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: en.retry }))
  expect(f.props.refresh).toHaveBeenCalledTimes(2)
  f.publish({ systemInput: { value: { blocked: true, writable: false }, busy: false, error: null } })
  expect(screen.getByRole('switch').hasAttribute('disabled')).toBe(true)
  f.publish({ systemInput: { value: { blocked: true, writable: true }, busy: false, error: null } })
  f.props.setSystemInputBlocked.mockRejectedValueOnce('write refused')
  fireEvent.click(screen.getByRole('switch'))
  await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain('write refused') })
})

it('offers preview and animation switches above system input with positive polarity only while their plugins are loaded', async () => {
  const f = fixture()
  render(<PermissionPanel {...f.props} />)
  expect(screen.queryByRole('switch', { name: en.showPreviewTitle })).toBeNull()
  expect(screen.queryByRole('switch', { name: en.showAnimationsTitle })).toBeNull()
  f.publish({ previewAvailable: { value: null, busy: true, error: null }, animationsAvailable: { value: null, busy: true, error: null } })
  expect(screen.getByRole('switch', { name: en.showPreviewTitle, hidden: true }).hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('switch', { name: en.showAnimationsTitle, hidden: true }).hasAttribute('disabled')).toBe(true)
  f.publish({ previewAvailable: { value: null, busy: false, error: 'offline' }, animationsAvailable: { value: null, busy: false, error: 'offline' } })
  expect(screen.queryByText(en.showPreviewTitle)).toBeNull()
  expect(screen.queryByText(en.showAnimationsTitle)).toBeNull()
  f.publish({ previewAvailable: { value: true, busy: false, error: null }, animationsAvailable: { value: true, busy: false, error: null } })
  const prefs = screen.getByRole('region', { name: en.preferencesTitle })
  const switches = within(prefs).getAllByRole('switch')
  expect(switches.map(control => control.getAttribute('aria-label'))).toEqual([
    en.showPreviewTitle, en.showAnimationsTitle, en.allowInputTitle,
  ])
  const preview = switches[0]!
  const animations = switches[1]!
  expect(preview.getAttribute('aria-checked')).toBe('true')
  expect(animations.getAttribute('aria-checked')).toBe('true')
  expect(screen.getByText(en.showPreviewBody)).toBeTruthy()
  expect(screen.getByText(en.showAnimationsBody)).toBeTruthy()
  const write = Promise.withResolvers<boolean>()
  f.props.setPreviewBlocked.mockReturnValueOnce(write.promise)
  fireEvent.click(preview)
  expect(preview.hasAttribute('disabled')).toBe(true)
  expect(f.props.setPreviewBlocked).toHaveBeenCalledExactlyOnceWith(true)
  await act(async () => { write.resolve(false); await write.promise })
  expect(screen.getByRole('alert').textContent).toBe(en.settingFailed.replace('{message}', en.inputNotSaved))
  f.props.setPreviewBlocked.mockRejectedValueOnce(new Error('read-only profile'))
  fireEvent.click(preview)
  await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en.settingFailed.replace('{message}', 'read-only profile')) })
  fireEvent.click(preview)
  await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
  act(() => {
    f.input.set({ ...f.input.getSnapshot(), value: { enabled: true, blockSystemInput: true, blockPreview: true, blockAnimations: false } })
  })
  expect(preview.getAttribute('aria-checked')).toBe('false')
  fireEvent.click(preview)
  await waitFor(() => { expect(f.props.setPreviewBlocked).toHaveBeenLastCalledWith(false) })
  fireEvent.click(animations)
  await waitFor(() => { expect(f.props.setAnimationsBlocked).toHaveBeenCalledExactlyOnceWith(true) })
  act(() => {
    f.input.set({ ...f.input.getSnapshot(), value: { enabled: true, blockSystemInput: true, blockPreview: false, blockAnimations: true } })
  })
  expect(animations.getAttribute('aria-checked')).toBe('false')
  fireEvent.click(animations)
  await waitFor(() => { expect(f.props.setAnimationsBlocked).toHaveBeenLastCalledWith(false) })
  act(() => { f.input.set({ ...f.input.getSnapshot(), writable: false }) })
  expect(preview.hasAttribute('disabled')).toBe(true)
  expect(animations.hasAttribute('disabled')).toBe(true)
  expect(f.props.setSystemInputBlocked).not.toHaveBeenCalled()
})

it('keeps live previews off the browser while operation animations stay available there', () => {
  const f = fixture()
  f.publish({ previewAvailable: { value: true, busy: false, error: null }, animationsAvailable: { value: true, busy: false, error: null } })
  render(<PermissionPanel {...f.props} desktopApp={false} t={makeTranslate(zh)} />)
  expect(screen.queryByText(zh.showPreviewTitle)).toBeNull()
  expect(screen.queryByText(zh.showPreviewBody)).toBeNull()
  expect(screen.queryByRole('switch', { name: zh.showPreviewTitle })).toBeNull()
  const animations = screen.getByRole('switch', { name: zh.showAnimationsTitle })
  expect(animations.hasAttribute('disabled')).toBe(false)
  fireEvent.click(animations)
  expect(f.props.setAnimationsBlocked).toHaveBeenCalledExactlyOnceWith(true)
  f.publish({
    animationsAvailable: { value: false, busy: false, error: null },
    systemInput: { value: { blocked: null, writable: false }, busy: false, error: null },
  })
  expect(screen.queryByRole('region', { name: zh.preferencesTitle })).toBeNull()
})

it('requests only a missing privilege and leaves OS attribution to the system prompt', () => {
  const f = fixture()
  const shown = render(<PermissionPanel {...f.props} />)
  expect(f.props.refresh).toHaveBeenCalledOnce()
  f.publish({ ...observe(value) })
  fireEvent.click(screen.getByRole('button', { name: en.request }))
  expect(f.props.request).toHaveBeenCalledWith('accessibility')
  expect(screen.queryByRole('button', { name: en.settings })).toBeNull()
  const allowed = screen.getByRole('button', { name: en.granted })
  expect(allowed.getAttribute('title')).toBe(en.settings)
  fireEvent.click(allowed)
  expect(f.props.openSettings.mock.calls).toEqual([['screenRecording']])
  fireEvent.focus(window)
  expect(f.props.refresh).toHaveBeenCalledTimes(2)
  shown.unmount()
  fireEvent.focus(window)
  expect(f.props.refresh).toHaveBeenCalledTimes(2)
})

it('dismisses activation when permissions are ready', () => {
  const f = fixture(), onDismiss = vi.fn()
  f.publish({ ...observe({ ...value, system: { ...value.system, accessibility: true } }) })
  render(<PermissionSetup {...f.props} onDismiss={onDismiss} onOpenDetails={vi.fn()} />)
  expect(onDismiss).toHaveBeenCalledOnce()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('shows query failures as unknown while retaining previously displayed apps', () => {
  const f = fixture(), app = { id: 'a'.repeat(64) as CuaApplicationId, name: 'Fixture', executablePath: '/fixture/app' }
  render(<PermissionPanel {...f.props} />)
  f.publish({ ...observe({ ...value, allowedApps: [app] }), system: { value: value.system, busy: false, error: 'offline' }, busy: false })
  expect(screen.getAllByRole('button', { name: en.revoke })).toHaveLength(1)
  expect(screen.getAllByText(en.unknown)).toHaveLength(2)
  expect(screen.queryByText(en.granted)).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain('offline')
  fireEvent.click(screen.getAllByRole('button', { name: en.revoke })[0]!)
  expect(f.props.revoke).toHaveBeenCalledWith(app.id)
  fireEvent.click(screen.getByRole('button', { name: en.retry }))
  expect(f.props.refresh).toHaveBeenCalledTimes(2)
  f.publish({ system: { ...f.state.getSnapshot().system, busy: true }, busy: true })
  expect(screen.getByRole('button', { name: en.retry }).hasAttribute('disabled')).toBe(true)
  f.publish({ system: { ...f.state.getSnapshot().system, busy: false, error: null }, busy: false })
  expect(screen.queryByRole('button', { name: en.retry })).toBeNull()
  f.publish(observe(value))
  expect(screen.getByText(en.noApps)).toBeTruthy()
  expect(screen.queryByRole('button', { name: en.revoke })).toBeNull()
})

it.each([en, zh])('waits for platform identification before offering system permission actions', (dictionary) => {
  const f = fixture()
  render(<PermissionPanel {...f.props} t={makeTranslate(dictionary)} />)
  expect(screen.queryByRole('group', { name: dictionary.accessibility })).toBeNull()
  expect(screen.getByText(dictionary.permissionsIntro).getAttribute('aria-hidden')).toBe('true')
  f.publish({ system: { ...f.state.getSnapshot().system, busy: false, error: 'connection lost' }, busy: false })
  // The provider lookup has not answered yet, so neither platform's layout or failure appears.
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryAllByText(dictionary.unknown)).toHaveLength(0)
  expect(screen.getByText(dictionary.permissionsIntro).getAttribute('aria-hidden')).toBe('true')
  f.publish({ windowsProvider: { value: false, error: null, busy: false } })
  expect(screen.getAllByText(dictionary.unknown)).toHaveLength(2)
  expect(screen.queryByText(dictionary.granted)).toBeNull()
  expect(screen.queryByRole('button', { name: dictionary.request })).toBeNull()
  expect(screen.queryByRole('button', { name: dictionary.unknown })).toBeNull()
  expect(screen.queryByText(dictionary.permissionsIntro)).toBeNull()
  const alert = screen.getByRole('alert')
  expect(within(alert).getByText(dictionary.queryFailedHint)).toBeTruthy()
  const heading = screen.getByRole('heading', { name: dictionary.title })
  expect(heading.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(alert.compareDocumentPosition(screen.getByRole('group', { name: dictionary.accessibilityUse })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  f.publish({ ...observe({ ...value, system: { ...value.system, accessibility: true, screenRecording: false } }) })
  fireEvent.click(screen.getByRole('button', { name: dictionary.request }))
  expect(f.props.request).toHaveBeenCalledWith('screenRecording')
})

it('offers setup after inspection, permits dismissal, and dismisses once both privileges are observed', () => {
  const f = fixture(), onDismiss = vi.fn(), onOpenDetails = vi.fn()
  render(<PermissionSetup {...f.props} onDismiss={onDismiss} onOpenDetails={onOpenDetails} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  f.publish({ ...observe(value) })
  const dialog = screen.getByRole('dialog', { name: en.setupTitle })
  expect(within(dialog).getByText(en.setupBody)).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: en.openSetup }))
  expect(onOpenDetails).toHaveBeenCalledOnce()
  fireEvent.click(within(dialog).getByRole('button', { name: en.later }))
  expect(onDismiss).toHaveBeenCalledOnce()
  f.publish({ ...observe({ ...value, system: { ...value.system, accessibility: true } }) })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(onDismiss).toHaveBeenCalledTimes(2)
})

it('offers the details page when permission inspection fails', () => {
  const f = fixture()
  render(<PermissionSetup {...f.props} onDismiss={vi.fn()} onOpenDetails={vi.fn()} />)
  f.publish({ system: { ...f.state.getSnapshot().system, busy: false, error: 'offline' }, busy: false })
  expect(screen.getByRole('dialog')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText(en.setupQueryFailed)).toBeTruthy()
  expect(screen.queryByText(en.setupBody)).toBeNull()
})

it('exposes a new-request action for a blocked application without calling grant or revoke', () => {
  const f = fixture(), app = { id: 'a'.repeat(64) as CuaApplicationId, name: 'Fixture', executablePath: '/fixture/app' }
  render(<PermissionPanel {...f.props} />)
  f.publish({ ...observe({ ...value, blockedApps: [app] }) })
  expect(screen.queryByText(en.noApps)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en.retryApproval }))
  expect(f.props.retryApproval).toHaveBeenCalledWith(app.id)
  expect(f.props.revoke).not.toHaveBeenCalled()
  expect(f.props.request).not.toHaveBeenCalled()
})

it('renders action outcomes outside the permission page and clears finished toasts', async () => {
  vi.useFakeTimers()
  const f = fixture()
  render(<PermissionToast {...f.props} />)
  expect(screen.queryByRole('alert')).toBeNull()
  f.publish({ toast: { id: 1, kind: 'revoked' } })
  expect(screen.getByRole('alert').textContent).toBe(en.revoked)
  await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
  expect(f.props.dismissToast).toHaveBeenCalledOnce()
  f.publish({ toast: { id: 2, kind: 'failed', message: 'write refused' } })
  expect(screen.getByRole('alert').textContent).toContain('write refused')
})

it('keeps permission guidance open while a fresh observation is pending', () => {
  const f = fixture()
  render(<PermissionSetup {...f.props} onDismiss={vi.fn()} onOpenDetails={vi.fn()} />)
  f.publish({ ...observe(value) })
  const dialog = screen.getByRole('dialog')
  f.publish({ system: { ...f.state.getSnapshot().system, busy: true }, busy: true })
  expect(screen.getByRole('dialog')).toBe(dialog)
})

it.each(['/Applications/Calculator.app/Contents/MacOS/Calculator', 'C:\\Applications\\Calculator.exe'])(
  'shows the application name and icon with %s available as a tooltip', (executablePath) => {
    const f = fixture()
    render(<PermissionPanel {...f.props} />)
    f.publish({ ...observe({ ...value, allowedApps: [{ id: 'a'.repeat(64) as CuaApplicationId,
      name: 'Calculator', executablePath }] }),
    icons: { value: { [executablePath]: 'data:image/png;base64,aWNvbg==' }, busy: false, error: null }, busy: false })
    expect(screen.getByText('Calculator')).toBeTruthy()
    expect(screen.queryByText(executablePath)).toBeNull()
    const identity = screen.getByTitle(executablePath)
    expect(identity.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,aWNvbg==')
  })

it('uses a Shell icon for a packaged application without an executable path', () => {
  const f = fixture(), iconPath = 'shell:AppsFolder\\Package!App'
  render(<PermissionPanel {...f.props} />)
  f.publish({ ...observe({ ...value, allowedApps: [{ id: 'b'.repeat(64) as CuaApplicationId, name: 'Notepad', iconPath }] }),
    icons: { value: { [iconPath]: 'data:image/png;base64,aWNvbg==' }, busy: false, error: null } })
  expect(screen.getByText('Notepad').closest('li')?.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,aWNvbg==')
})

it('separates pending artwork from vanished, failed, and pathless application entries', () => {
  const f = fixture()
  const withPath = { id: 'a'.repeat(64) as CuaApplicationId, name: 'Fixture', executablePath: '/fixture/app' }
  const withoutPath = { id: 'b'.repeat(64) as CuaApplicationId, name: 'Pathless' }
  render(<PermissionPanel {...f.props} />)
  const iconState = (name: string) => screen.getByText(name).closest('li')?.querySelector('[data-cua-app-icon]')
    ?.getAttribute('data-cua-app-icon')
  f.publish({ ...observe({ ...value, allowedApps: [withPath, withoutPath] }), icons: { value: null, busy: true, error: null } })
  expect(iconState('Fixture')).toBe('placeholder')
  expect(iconState('Pathless')).toBe('unavailable')
  // Artwork resolves per application, so the platform icon query supplies no entry for an installation that vanished.
  f.publish({ ...f.state.getSnapshot(), icons: { value: {}, busy: false, error: null } })
  expect(iconState('Fixture')).toBe('unavailable')
  expect(iconState('Pathless')).toBe('unavailable')
  // A refresh retains the previous map, so a grant added meanwhile stays pending until the icon query settles.
  const added = { id: 'c'.repeat(64) as CuaApplicationId, name: 'Added', executablePath: '/fixture/added' }
  f.publish({ ...observe({ ...value, allowedApps: [withPath, withoutPath, added] }), icons: { value: {}, busy: true, error: null } })
  expect(iconState('Added')).toBe('placeholder')
  expect(iconState('Pathless')).toBe('unavailable')
  f.publish({ ...f.state.getSnapshot(), icons: { value: { '/fixture/app': 'data:image/png;base64,aWNvbg==' }, busy: false, error: null } })
  expect(iconState('Fixture')).toBe('resolved')
  expect(iconState('Added')).toBe('unavailable')
  f.publish({ ...f.state.getSnapshot(), icons: { value: null, busy: true, error: 'icons unavailable' } })
  expect(iconState('Fixture')).toBe('unavailable')
  expect(iconState('Pathless')).toBe('unavailable')
  expect(iconState('Added')).toBe('unavailable')
})

it.each<CuaSystemPermissionState>([value.system,
  { platform: 'windows', sessionLocked: false, captureAvailable: true, elevated: false, helper: {} },
])('shows the same application groups and actions on $platform', (system) => {
  const f = fixture()
  const allowed = { id: 'b'.repeat(64) as CuaApplicationId, name: 'Allowed application' }
  const blocked = { id: 'c'.repeat(64) as CuaApplicationId, name: 'Blocked application' }
  render(<PermissionPanel {...f.props} />)
  f.publish(observe({ ...value, system, allowedApps: [allowed], blockedApps: [blocked] }))
  const applications = within(screen.getByRole('region', { name: en.applicationsTitle }))
  expect(applications.getAllByRole('heading').map(heading => heading.textContent))
    .toEqual([en.applicationsTitle, en.allowedApps, en.blockedApps])
  fireEvent.click(within(applications.getByText(allowed.name).closest('li')!).getByRole('button', { name: en.revoke }))
  fireEvent.click(within(applications.getByText(blocked.name).closest('li')!).getByRole('button', { name: en.retryApproval }))
  expect(f.props.revoke).toHaveBeenCalledWith(allowed.id)
  expect(f.props.retryApproval).toHaveBeenCalledWith(blocked.id)
  expect(screen.queryByText(en.noApps)).toBeNull()
})

it.each([en, zh])('shows system permissions with the target application beside each system permission', (dictionary) => {
  const f = fixture()
  render(<PermissionPanel {...f.props} t={makeTranslate(dictionary)} />)
  const application = { name: 'Visual Studio Code.app', path: '/Applications/Visual Studio Code.app', icon: 'data:image/png;base64,aWNvbg==' }
  f.publish({ ...observe({ ...value, system: { ...value.system, parent: { pid: 1, path: '/sbin/launchd' }, launchApplication: application } }) })
  const requirements = screen.getByRole('region', { name: dictionary.title })
  expect(within(requirements).getAllByRole('group')).toHaveLength(2)
  expect(screen.getByRole('region', { name: dictionary.applicationsTitle })).toBeTruthy()
  const accessibility = within(requirements).getByRole('group', { name: dictionary.accessibility })
  expect(within(accessibility).getByText(application.name)).toBeTruthy()
  expect(accessibility.textContent).toContain(dictionary.accessibilityPermission.replace('{application}', application.name))
  expect(accessibility.querySelector('img')?.getAttribute('src')).toBe(application.icon)
  const recording = within(requirements).getByRole('group', { name: dictionary.screenRecording })
  expect(within(recording).getByText(application.name)).toBeTruthy()
  expect(recording.textContent).toContain(dictionary.screenRecordingPermission.replace('{application}', application.name))
  expect(within(requirements).getByText(dictionary.permissionsIntro)).toBeTruthy()
  f.publish({ system: { ...f.state.getSnapshot().system, error: 'offline' } })
  expect(screen.queryByText(application.name)).toBeNull()
  expect(within(requirements).getByText(dictionary.permissionsIntro)).toBeTruthy()
})

it('names the authorization target even when its icon is unavailable', () => {
  const f = fixture()
  render(<PermissionPanel {...f.props} />)
  f.publish({ ...observe({ ...value, system: { ...value.system,
    launchApplication: { name: 'iTerm.app', path: '/Applications/iTerm.app' } } }) })
  const accessibility = screen.getByRole('group', { name: en.accessibility })
  expect(within(accessibility).getByText('iTerm.app')).toBeTruthy()
  expect(accessibility.querySelector('img')).toBeNull()
})

it('waits for the first current observation instead of opening setup with a stale error', () => {
  const f = fixture()
  render(<PermissionSetup {...f.props} onDismiss={vi.fn()} onOpenDetails={vi.fn()} />)
  f.publish({ system: { ...f.state.getSnapshot().system, busy: true, error: 'provider is reloading' }, busy: true })
  expect(screen.queryByRole('dialog')).toBeNull()
  f.publish({ ...observe(value) })
  expect(screen.getByRole('dialog', { name: en.setupTitle })).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})


it('shows both permissions as allowed without a redundant macOS footer', () => {
  const f = fixture()
  render(<PermissionPanel {...f.props} />)
  f.publish({ ...observe({ ...value, system: { ...value.system, accessibility: true, screenRecording: true } }) })
  expect(screen.getAllByText(en.granted)).toHaveLength(2)
  expect(screen.getByText(en.permissionsIntro)).toBeTruthy()
})


it('keeps system permissions visible before the first permission response', () => {
  const f = fixture()
  render(<PermissionPanel {...f.props} />)
  const requirements = screen.getByRole('region', { name: en.title })
  expect(within(requirements).getAllByRole('group')).toHaveLength(2)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('button', { name: en.request })).toBeNull()
  for (const permission of [en.accessibilityUse, en.screenRecordingUse]) expect(within(screen.getByRole('group', { name: permission })).queryByRole('button')).toBeNull()
})

it('keeps content mounted and disables actions while management changes are pending', () => {
  const f = fixture()
  f.publish({ ...observe(value), system: { value: value.system, busy: false, error: 'provider is reloading' }, busy: false })
  f.publish({ changing: true })
  const view = render(<PermissionPanel {...f.props} />)
  const requirements = screen.getByRole('region', { name: en.title })
  expect(within(requirements).getAllByRole('group')).toHaveLength(2)
  expect(screen.getByRole('alert').textContent).toContain('provider is reloading')
  expect(within(screen.getByRole('group', { name: en.accessibility })).getByRole('button', { name: en.unknown }).hasAttribute('disabled')).toBe(true)
  fireEvent.focus(window)
  expect(f.props.refresh).toHaveBeenCalledTimes(2)
  f.publish({ system: { ...f.state.getSnapshot().system, busy: true, error: null }, busy: true })
  f.publish({ changing: false })
  view.rerender(<PermissionPanel {...f.props} />)
  expect(screen.getByRole('region', { name: en.title })).toBe(requirements)
  expect(f.props.refresh).toHaveBeenCalledTimes(2)
  f.publish({ system: { ...f.state.getSnapshot().system, busy: false }, busy: false })
  expect(screen.getByRole('button', { name: en.request }).hasAttribute('disabled')).toBe(false)
})

it('fills application names, system permissions, and icons as their observations arrive', () => {
  const f = fixture()
  render(<PermissionPanel {...f.props} />)
  const requirements = screen.getByRole('region', { name: en.title })
  const access = screen.getByRole('region', { name: en.applicationsTitle })
  const app = { id: 'a'.repeat(64) as CuaApplicationId, name: 'Calculator', executablePath: '/Applications/Calculator.app' }
  f.publish({ applications: { value: { ...value, allowedApps: [app] }, busy: false, error: null } })
  expect(within(access).getByText(app.name)).toBeTruthy()
  expect(within(access).getByRole('button', { name: en.revoke }).hasAttribute('disabled')).toBe(false)
  expect(screen.queryByText(en.granted)).toBeNull()
  const identity = within(access).getByTitle(app.executablePath)
  expect(identity.querySelector('img')).toBeNull()
  const placeholder = identity.querySelector('[aria-hidden]')!
  expect(placeholder).toBeTruthy()
  f.publish({ system: { value: value.system, busy: false, error: null } })
  expect(within(requirements).getByText(en.granted)).toBeTruthy()
  expect(within(requirements).getByRole('button', { name: en.request }).hasAttribute('disabled')).toBe(false)
  expect(within(access).getByTitle(app.executablePath)).toBe(identity)
  expect(identity.querySelector('[aria-hidden]')).toBe(placeholder)
  f.publish({ icons: { value: { [app.executablePath]: 'data:image/png;base64,aWNvbg==' }, busy: false, error: null } })
  expect(identity.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,aWNvbg==')
  expect(identity.querySelector('[aria-hidden]')).toBeNull()
  expect(screen.getByRole('region', { name: en.title })).toBe(requirements)
})

it('shows and revokes an application whose executable path is unavailable', () => {
  const f = fixture()
  const app = { id: 'a'.repeat(64) as CuaApplicationId, name: 'Path unavailable fixture' }
  f.publish({ ...observe({ ...value, allowedApps: [app] }) })
  render(<PermissionPanel {...f.props} />)
  const access = screen.getByRole('region', { name: en.applicationsTitle })
  const row = within(access).getByText(app.name).closest('li')!
  expect(row.querySelector('[title]')).toBeNull()
  expect(row.querySelector('img')).toBeNull()
  expect(row.querySelector('[aria-hidden]')).not.toBeNull()
  fireEvent.click(within(row).getByRole('button', { name: en.revoke }))
  expect(f.props.revoke).toHaveBeenCalledWith(app.id)
})

it('keeps new grants visible and revoked apps absent while icons load', () => {
  const f = fixture()
  const old = { id: 'a'.repeat(64) as CuaApplicationId, name: 'Revoked application', executablePath: '/old/app' }
  const app = { id: 'b'.repeat(64) as CuaApplicationId, name: 'New application', iconPath: 'shell:AppsFolder\\Package!App' }
  f.publish({ ...observe({ ...value, allowedApps: [old] }) })
  render(<PermissionPanel {...f.props} />)
  f.publish({ applications: { value: { ...value, allowedApps: [app] }, busy: false, error: null },
    icons: { value: {}, busy: true, error: null } })
  expect(screen.queryByText(old.name)).toBeNull()
  expect(screen.getByText(app.name)).toBeTruthy()
  expect(screen.getByRole('button', { name: en.revoke }).hasAttribute('disabled')).toBe(false)
  f.publish({ icons: { value: { [old.executablePath]: 'data:image/png;base64,b2xk' }, busy: false, error: null } })
  expect(screen.queryByText(old.name)).toBeNull()
  expect(screen.getByText(app.name)).toBeTruthy()
  expect(screen.getByText(app.name).parentElement?.querySelector('img')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en.revoke }))
  expect(f.props.revoke).toHaveBeenCalledWith(app.id)
})

it.each(['applications', 'icons'] as const)('contains a failed %s query in the application section', (key) => {
  const f = fixture()
  f.publish({ ...observe(value), [key]: { value: null, busy: false, error: 'offline' } })
  const view = render(<PermissionPanel {...f.props} />)
  const requirements = screen.getByRole('region', { name: en.title })
  const access = screen.getByRole('region', { name: en.applicationsTitle })
  expect(within(requirements).getByText(en.granted)).toBeTruthy()
  expect(within(requirements).queryByRole('alert')).toBeNull()
  expect(within(access).getByRole('alert').textContent).toContain('offline')
  fireEvent.click(within(access).getByRole('button', { name: en.retry }))
  expect(f.props.refresh).toHaveBeenCalledTimes(2)
  f.publish({ changing: true })
  view.rerender(<PermissionPanel {...f.props} />)
  expect(within(access).getByRole('alert').textContent).toContain('offline')
})

it('finishes activation guidance without waiting for application icons', () => {
  const f = fixture(), onDismiss = vi.fn()
  render(<PermissionSetup {...f.props} onDismiss={onDismiss} onOpenDetails={vi.fn()} />)
  f.publish({ system: { value: { ...value.system, accessibility: true }, busy: false, error: null } })
  expect(onDismiss).toHaveBeenCalledOnce()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(f.state.getSnapshot().icons.busy).toBe(true)
})

it('retains uncertainty and the diagnostic until a refresh succeeds', () => {
  const f = fixture()
  f.publish(observe(value))
  render(<PermissionPanel {...f.props} />)
  f.publish({ system: { value: value.system, busy: true, error: 'stale error' }, busy: true })
  for (const button of screen.getAllByRole('button', { name: en.unknown })) expect(button.hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('alert').textContent).toContain('stale error')
})


it('retains a known query failure throughout management and refresh', () => {
  const f = fixture()
  f.publish({ ...observe(value),
    applications: { value, busy: false, error: 'offline' } })
  const view = render(<PermissionPanel {...f.props} />)
  const query = screen.getByText(en.applicationsFailed.replace('{message}', 'offline'))
  f.publish({ changing: true, busy: true,
    applications: { ...f.state.getSnapshot().applications, busy: true } })
  expect(screen.getByText(en.applicationsFailed.replace('{message}', 'offline'))).toBe(query)
  view.unmount()
  expect(f.state.getSnapshot().changing).toBe(true)
})

it.each([
  [en, 'Agent Mode'],
  [zh, '智能体模式'],
] as const)('shows the intro caution above the recommendation and outside the system permissions section', (dictionary, mode) => {
  const f = fixture()
  f.publish({ ...observe(value) })
  render(<PermissionPanel {...f.props} t={makeTranslate(dictionary)} />)
  expect(screen.queryByRole('note')).toBeNull()
  const caution = screen.getByText(dictionary.introCaution)
  expect(caution.tagName).toBe('STRONG')
  const introParagraph = caution.closest('p')!
  expect(introParagraph.textContent).toBe(dictionary.intro.replace('{caution}', dictionary.introCaution))
  const recommendation = screen.getByText(dictionary.agentModeRecommendation)
  expect(recommendation.textContent).toContain(mode)
  const heading = screen.getByRole('heading', { name: dictionary.title })
  const requirements = screen.getByRole('region', { name: dictionary.title })
  expect(within(requirements).queryByText(dictionary.introCaution)).toBeNull()
  expect(within(requirements).queryByText(dictionary.agentModeRecommendation)).toBeNull()
  expect(introParagraph.compareDocumentPosition(recommendation) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(recommendation.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

it('lets a Windows user allow system input requests without macOS permission controls', async () => {
  const f = fixture()
  f.publish({ system: { value: { platform: 'windows', sessionLocked: false, captureAvailable: true,
    elevated: false, helper: {} }, error: null, busy: false } })
  render(<PermissionPanel {...f.props} />)
  const toggle = screen.getByRole('switch', { name: en.allowInputTitle })
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  fireEvent.click(toggle)
  await waitFor(() => { expect(f.props.setSystemInputBlocked).toHaveBeenCalledExactlyOnceWith(false) })
  f.publish({ systemInput: { value: { blocked: false, writable: true }, error: null, busy: false } })
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  fireEvent.click(toggle)
  await waitFor(() => { expect(f.props.setSystemInputBlocked).toHaveBeenLastCalledWith(true) })
  expect(screen.queryByRole('group', { name: en.accessibility })).toBeNull()
})

it('keeps the preferences in one titled section and removes the section when none applies', () => {
  const f = fixture()
  f.publish({ system: { value: { platform: 'windows', sessionLocked: false, captureAvailable: true,
    elevated: false, helper: {} }, error: null, busy: false },
  previewAvailable: { value: true, busy: false, error: null },
  animationsAvailable: { value: true, busy: false, error: null } })
  render(<PermissionPanel {...f.props} />)
  const prefs = screen.getByRole('region', { name: en.preferencesTitle })
  expect(within(prefs).getByRole('heading', { name: en.preferencesTitle })).toBeTruthy()
  const switches = within(prefs).getAllByRole('switch')
  expect(switches.map(control => control.getAttribute('aria-label'))).toEqual([
    en.showPreviewTitle, en.showAnimationsTitle, en.allowInputTitle,
  ])
  f.publish({ systemInput: { value: { blocked: null, writable: false }, busy: false, error: null },
    animationsAvailable: { value: false, busy: false, error: null } })
  expect(within(prefs).getAllByRole('switch').map(control => control.getAttribute('aria-label'))).toEqual([en.showPreviewTitle])
  f.publish({ previewAvailable: { value: false, busy: false, error: null } })
  expect(screen.queryByRole('switch')).toBeNull()
  expect(screen.queryByRole('region', { name: en.preferencesTitle })).toBeNull()
  expect(prefs.isConnected).toBe(false)
})

it.each([true, false, null] as const)('omits system permissions on Windows and places warnings above the intro for lock=%s', (sessionLocked) => {
  const f = fixture()
  f.publish({ ...observe(value), system: { value: { platform: 'windows', sessionLocked, captureAvailable: true,
    elevated: false, helper: { path: 'C:\\helper.exe' } }, error: null, busy: false } })
  render(<PermissionPanel {...f.props} />)
  expect(screen.queryByRole('heading', { name: en.title })).toBeNull()
  expect(screen.queryByRole('region', { name: en.title })).toBeNull()
  expect(screen.queryByRole('group')).toBeNull()
  expect(screen.queryByRole('button', { name: en.request })).toBeNull()
  expect(screen.queryByRole('button', { name: en.granted })).toBeNull()
  expect(screen.queryByText('C:\\helper.exe')).toBeNull()
  expect(screen.queryByText(/helperPath/)).toBeNull()
  expect(screen.queryByText(/pnpm run build:native/)).toBeNull()
  const intro = screen.getByText(en.introCaution)
  const instructions = screen.getByText(en.windowsInstructions)
  const privileges = screen.getByText(en.standardPrivileges)
  const recommendation = screen.getByText(en.agentModeRecommendation)
  expect(intro.compareDocumentPosition(instructions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(instructions.compareDocumentPosition(privileges) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(privileges.compareDocumentPosition(recommendation) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  if (sessionLocked === true) {
    const note = screen.getByText(en.windowsLockedTitle).closest('[role="note"]')!
    expect(within(note as HTMLElement).getByText(en.windowsLockedBody)).toBeTruthy()
    expect(note.compareDocumentPosition(intro) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  } else if (sessionLocked === null) {
    const note = screen.getByText(en.windowsSessionUnknownTitle).closest('[role="note"]')!
    expect(within(note as HTMLElement).getByText(en.windowsSessionUnknown)).toBeTruthy()
    expect(note.compareDocumentPosition(intro) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  }
  // Standing desktop conditions never interrupt assistive technology.
  expect(screen.queryByRole('alert')).toBeNull()
  f.publish({ system: { value: { platform: 'windows', sessionLocked: false, captureAvailable: false,
    elevated: true, helper: {} }, error: null, busy: false } })
  expect(screen.queryByRole('alert')).toBeNull()
  // Administrator privileges add no warning; they only withhold the standard-privilege limitation.
  expect(screen.queryAllByRole('note').filter(note => note.textContent?.includes('administrator'))).toEqual([])
  const captureNotice = screen.getByText(en.windowsCaptureUnavailableTitle)
  expect(screen.getByText(en.windowsCaptureUnavailableNotice)).toBeTruthy()
  expect(captureNotice.compareDocumentPosition(intro) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(screen.queryByText(en.standardPrivileges)).toBeNull()
  f.publish({ system: { ...f.state.getSnapshot().system, error: 'offline' } })
  const helperAlert = screen.getByRole('alert')
  expect(within(helperAlert).getByText(en.windowsHelperFailed.replace('{message}', 'offline'))).toBeTruthy()
  expect(within(helperAlert).getByText(en.queryFailedHint)).toBeTruthy()
  expect(helperAlert.compareDocumentPosition(intro) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(screen.queryByText(en.windowsCaptureUnavailableTitle)).toBeNull()
  fireEvent.click(within(helperAlert).getByRole('button', { name: en.retry }))
  expect(f.props.refresh).toHaveBeenCalledTimes(2)
})

it('shows the Windows helper warning above the intro when startup fails before reporting platform', () => {
  const f = fixture()
  f.publish({ system: { value: null, error: 'Native helper not found', busy: false },
    windowsProvider: { value: true, error: null, busy: false } })
  render(<PermissionPanel {...f.props} />)
  expect(screen.queryByRole('heading', { name: en.title })).toBeNull()
  expect(screen.queryByRole('group')).toBeNull()
  const alert = screen.getByRole('alert')
  expect(within(alert).getByText(en.windowsHelperFailed.replace('{message}', 'Native helper not found'))).toBeTruthy()
  expect(within(alert).getByText(en.queryFailedHint)).toBeTruthy()
  const intro = screen.getByText(en.introCaution)
  expect(alert.compareDocumentPosition(intro) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

it('reports a failed provider lookup instead of the native error until the platform is known', () => {
  const f = fixture()
  f.publish({ system: { value: null, error: 'helper missing', busy: false }, windowsProvider: { value: null, error: 'offline', busy: false } })
  render(<PermissionPanel {...f.props} />)
  const alert = screen.getByRole('alert')
  expect(within(alert).getByText(en.providerLookupFailed.replace('{message}', 'offline'))).toBeTruthy()
  expect(within(alert).getByText(en.queryFailedHint)).toBeTruthy()
  expect(screen.queryByText(en.queryFailed.replace('{message}', 'helper missing'))).toBeNull()
  fireEvent.click(within(alert).getByRole('button', { name: en.retry }))
  expect(f.props.refresh).toHaveBeenCalledTimes(2)
  f.publish({ system: { value: null, error: 'helper missing', busy: false }, windowsProvider: { value: false, error: null, busy: false } })
  expect(within(screen.getByRole('alert')).getByText(en.queryFailed.replace('{message}', 'helper missing'))).toBeTruthy()
  f.publish({ system: { value: value.system, error: null, busy: false } })
  expect(screen.queryByRole('alert')).toBeNull()
})

it.each([[true, true], [false, true], [false, false], [null, true]] as const)('offers Windows setup for lock=%s and capture=%s', (sessionLocked, captureAvailable) => {
  const f = fixture(), onDismiss = vi.fn()
  f.publish({ system: { value: { platform: 'windows', sessionLocked, captureAvailable,
    elevated: false, helper: {} }, error: null, busy: false } })
  render(<PermissionSetup {...f.props} onDismiss={onDismiss} onOpenDetails={vi.fn()} />)
  const needsSetup = sessionLocked !== false || !captureAvailable
  expect(screen.queryByRole('dialog') !== null).toBe(needsSetup)
  if (needsSetup) {
    expect(screen.getByRole('dialog', { name: en.windowsSetupTitle })).toBeTruthy()
    const explanation = sessionLocked === null ? en.windowsSessionUnknown
      : sessionLocked ? en.windowsSetupBody : en.windowsCaptureUnavailable
    expect(screen.getByText(explanation)).toBeTruthy()
  } else expect(onDismiss).toHaveBeenCalledOnce()
})

it('supplies the localized feature image to the shared preview independently of activation', () => {
  const renderFactorySlot = vi.fn((_name: string, _input: unknown) => null)
  const view = render(<ComputerUsePreview t={makeTranslate(en)} chinese={() => false} renderFactorySlot={renderFactorySlot} />)
  expect(renderFactorySlot.mock.lastCall?.[0]).toBe('plugins.detail.preview')
  expect(renderFactorySlot.mock.lastCall?.[1]).toMatchObject({ title: en.computerUse, image: { alt: en.computerUseDescription } })
  expect(renderFactorySlot.mock.lastCall?.[1]).toHaveProperty('image.src', expect.stringContaining('preview.svg'))
  view.rerender(<ComputerUsePreview t={makeTranslate(zh)} chinese={() => true} renderFactorySlot={renderFactorySlot} />)
  expect(renderFactorySlot.mock.lastCall?.[0]).toBe('plugins.detail.preview')
  expect(renderFactorySlot.mock.lastCall?.[1]).toMatchObject({ title: zh.computerUse, image: { alt: zh.computerUseDescription } })
  expect(renderFactorySlot.mock.lastCall?.[1]).toHaveProperty('image.src', expect.stringContaining('preview.zh.svg'))
})

it('shows the built-in description and hides permissions when the switch is off', () => {
  const f = fixture()
  const view = render(<ComputerUseSettings {...f.props} view="summary" />)
  expect(screen.getByText(en.computerUseDescription)).toBeTruthy()
  view.rerender(<ComputerUseSettings {...f.props} view="page" />)
  expect(document.querySelector('[data-cua-settings]')).toBeTruthy()
  act(() => { f.input.set({ ...f.input.getSnapshot(), value: { ...f.input.getSnapshot().value, enabled: false } }) })
  expect(document.querySelector('[data-cua-settings]')).toBeNull()
})

it('uses the standard detail button with the current profile state while keeping the sidebar switch separate', () => {
  const f = fixture()
  const renderFactorySlot = vi.fn(() => null)
  render(<ComputerUseControl {...f.props} view="detail" renderFactorySlot={renderFactorySlot} setEnabled={vi.fn()} openDetails={vi.fn()} />)
  expect(screen.queryByRole('switch')).toBeNull()
  expect(renderFactorySlot).toHaveBeenCalledWith('plugins.detail.toggle', expect.objectContaining({
    label: en.enableComputerUse, checked: true, primary: true, busy: false, disabled: false,
  }))
  act(() => { f.publish({ changing: true }) })
  expect(renderFactorySlot).toHaveBeenLastCalledWith('plugins.detail.toggle', expect.objectContaining({ busy: true, disabled: true }))
})

it('shows setup only after a saved activation and reports rejected profile writes', async () => {
  const f = fixture()
  const openDetails = vi.fn()
  const setEnabled = vi.fn(async (enabled: boolean) => {
    f.input.set({ ...f.input.getSnapshot(), value: { ...f.input.getSnapshot().value, enabled } })
    return true
  })
  const initial = () => { f.input.set({ ...f.input.getSnapshot(), value: { ...f.input.getSnapshot().value, enabled: false } }) }
  initial()
  f.publish(observe(value))
  render(<ComputerUseControl {...f.props} view="sidebar" renderFactorySlot={vi.fn()} setEnabled={setEnabled} openDetails={openDetails} />)
  const toggle = screen.getByRole('switch', { name: en.enableComputerUse })
  for (const error of [false, new Error('offline'), 'denied']) {
    if (error === false) setEnabled.mockResolvedValueOnce(false)
    else setEnabled.mockRejectedValueOnce(error)
    fireEvent.click(toggle)
    const toast = await screen.findByRole('alert')
    expect(toast.textContent).toBe(en.failedEnable)
    expect(toast.parentElement).toBe(document.body)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
  }
  for (const button of [en.later, en.openSetup]) {
    fireEvent.click(toggle)
    fireEvent.click(await screen.findByRole('button', { name: button }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    setEnabled.mockRejectedValueOnce(new Error('Failed to fetch'))
    fireEvent.click(toggle)
    expect((await screen.findByRole('alert')).textContent).toBe(en.failedDisable)
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(toggle)
    await waitFor(() => { expect(toggle.getAttribute('aria-checked')).toBe('false') })
  }
  expect(openDetails).toHaveBeenCalledOnce()
})
