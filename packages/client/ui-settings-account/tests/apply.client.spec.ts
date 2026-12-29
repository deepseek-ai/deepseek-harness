// @vitest-environment jsdom
/** Account operations in the shipped client composition, in Desktop and in a plain browser. */
import { afterEach, beforeEach, expect, onTestFinished, vi } from 'vitest'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { createClientTest, type TestClient, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import type {
  AccountDetails, AccountUserId, AccountView, SignInAttemptId,
} from '@deepseek-ai/dsh-deepseek-account/types'
import type { QuotaNoticeOwnerProps } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ThemeRuntime } from '@deepseek-ai/dsh-client-ui-theme/client'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { Config as OnboardingConfig } from '../src/config.ts'
import { ChatSettingsSchema as ChatConfig } from '../../ui-chat/src/chat-settings.ts'
import { DeveloperToolsSettingsSchema as SettingsConfig } from '../../ui-settings/src/developer-tools-settings.ts'
import type { DesktopOnboardingInjected } from '../src/client/DesktopOnboardingEntry.tsx'
import type { AccountSectionInjected } from '../src/client/AccountSection.tsx'
import { CONTACT_CONFIG_GLOBAL } from '../src/contact-config.ts'
import { AccountPlatformHost } from '../src/client/AccountPlatformHost.tsx'
import type { AccountPlatformHostInjected } from '../src/client/AccountPlatformHost.tsx'
import { AccountQuotaNotice } from '../src/client/AccountQuotaNotice.tsx'
import type { AccountQuotaNoticeInjected } from '../src/client/AccountQuotaNotice.tsx'
import { HeroGreeting } from '../src/client/HeroGreeting.tsx'
import type { HeroGreetingInjected } from '../src/client/HeroGreeting.tsx'

const it = createClientTest({ roster: webApp })
const withoutAccountAccess = createClientTest({ roster: webApp }, { access: action => action !== 'account/watch' })
const SELF = '@deepseek-ai/dsh-client-ui-settings-account'
const view: AccountView = {
  status: 'signed-out', attempt: null,
  links: { usageUrl: 'https://platform.deepseek.com/usage', topUpUrl: 'https://platform.deepseek.com/top_up' },
}
const stored: AccountView = { ...view, status: 'credential-stored' }
const profile: AccountDetails['profile'] = { status: 'ready', value: { id: 'account-user' as AccountUserId, name: 'User', contact: null } }
function operations(c: TestClient): AccountSectionInjected {
  const injected: object = c.ctx.slots.entries('settings.launcher')[0]!.inject!()
  return injected as AccountSectionInjected
}
/** The account take-over registered into the Chat-owned frame-wide quota notice chain. */
function quotaNoticeEntry(c: TestClient) {
  return c.ctx.slots.entries('shell.quota-notice').find(entry => entry.component === AccountQuotaNotice)
}
/** The account greeting layer registered into the Conversation-owned blank-home headline. */
function greetingEntry(c: TestClient) {
  return c.ctx.slots.entries('conversation.hero.headline').find(entry => entry.component === HeroGreeting)
}
/** The account feature's one shared native Platform page host. */
function platformHostEntry(c: TestClient) {
  return c.ctx.slots.entries('shell.overlay').find(entry => entry.component === AccountPlatformHost)
}
/** One registered entry's injected share, read through the same object-narrowing the account operations use. */
function injectedOf(entry: { inject?: (() => object) | undefined }): object {
  const injected: object = entry.inject!()
  return injected
}
beforeEach(() => {
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
  vi.stubGlobal('screen', { width: 1512, height: 982 })
  vi.stubGlobal('devicePixelRatio', 2)
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks() })

it('registers account sign-in in a plain browser without the Desktop-only surfaces, including after reload', async ({ start }) => {
  const c = await start()
  for (const reload of [false, true]) {
    if (reload) await c.reload(SELF)
    await c.mock.streams.opened('account/watch', reload ? 2 : 1)
    expect(c.ctx.slots.entries('settings.launcher')).toHaveLength(1)
    expect(c.ctx.slots.entries('settings.models.sign-in')).toHaveLength(1)
    expect(quotaNoticeEntry(c)).toBeDefined()
    expect(greetingEntry(c)).toBeDefined()
    expect(platformHostEntry(c)).toBeUndefined()
    expect(c.ctx.slots.entries('shell.overlay').some(entry => entry.options.id === 'desktop-onboarding')).toBe(false)
    expect(operations(c).hooks.account.getSnapshot().desktopOnboardingVisible).toBe(false)
  }
}, 60_000)

withoutAccountAccess('opens no account stream and registers no account surface while the current Peer may not watch the account', async ({ start }) => {
  const c = await start()
  expect(c.mock.streams.end('account/watch')).toBe(0)
  expect(c.ctx.slots.entries('settings.launcher')).toHaveLength(0)
  expect(quotaNoticeEntry(c)).toBeUndefined()
  expect(greetingEntry(c)).toBeUndefined()
  expect(c.ctx.slots.entries('settings.models.sign-in')).toHaveLength(0)
  expect(c.ctx.slots.entries('settings.section').some(entry => entry.options.id === 'account')).toBe(false)
  expect(c.ctx.get('accountSignIn')).toBeUndefined()
}, 60_000)

it('lets other plugins open sign-in from a click and withdraws the entry on unload', async ({ start, mock }) => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  const c = await start()
  mock.remote.account.startSignIn.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'offline', {}) })
  c.ctx.get('accountSignIn')!.open()
  // The tab preopens synchronously inside the caller's click, before the Host responds.
  expect(open).toHaveBeenCalledOnce()
  expect(operations(c).hooks.account.getSnapshot()).toMatchObject({ loginVisible: true })
  await vi.waitFor(() => { expect(operations(c).hooks.account.getSnapshot()).toMatchObject({ loginFailed: true }) })
  await c.unload(SELF)
  expect(c.ctx.get('accountSignIn')).toBeUndefined()
}, 60_000)

it('gives the home greeting the shared account state, and withdraws the layer on unload', async ({ start }) => {
  const c = await start()
  const entry = greetingEntry(c)
  expect(entry?.options.id).toBe('account-greeting')
  const injected = injectedOf(entry!) as HeroGreetingInjected
  expect(injected.hooks.account).toBe(operations(c).hooks.account)
  await c.unload(SELF)
  expect(greetingEntry(c)).toBeUndefined()
}, 60_000)

it('claims account balance notices from the frame-wide quota chain and declines generic quota', async ({ start }) => {
  vi.stubGlobal('dshDesktop', {})
  const c = await start()
  const entry = quotaNoticeEntry(c)
  expect(entry).toBeDefined()
  const select = entry!.select! as (owner: QuotaNoticeOwnerProps) => QuotaNoticeOwnerProps | null
  const notice: QuotaNoticeOwnerProps = {
    code: 'ACCOUNT_QUOTA', message: 'Request quota exhausted.', dismiss: vi.fn(), keepOpen: vi.fn(() => () => {}),
  }
  expect(select(notice)).toBe(notice)
  expect(select({ ...notice, code: 'QUOTA' })).toBeNull()
}, 60_000)

it('shares account actions across seats, publishes dialog ownership, and opens contextual support', async ({ start }) => {
  vi.stubGlobal(CONTACT_CONFIG_GLOBAL, { contactFormUrl: 'https://example.test/form/?prefill_device_model=old&hide_device_model=1', contactSource: 'harness' })
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  vi.stubGlobal('dshDesktop', {})
  const c = await start()
  const actions = operations(c)
  expect(c.ctx.slots.entries('settings.models.sign-in')[0]!.inject!()).toBe(actions)
  // The account UI reads the theme through the global `useTheme` standard prop, not an injected source.
  expect(actions.hooks).not.toHaveProperty('theme')
  await actions.refreshAccount()
  expect(c.mock.remote.account.getProfile).not.toHaveBeenCalled()
  const listener = vi.fn()
  const off = actions.hooks.account.subscribe(listener)
  actions.showLogin(true)
  actions.setOnboarding(true)
  expect(actions.hooks.account.getSnapshot()).toMatchObject({ loginVisible: true, onboarding: true })
  expect(listener).toHaveBeenCalledTimes(2)
  off()
  actions.showLogin(false)
  expect(listener).toHaveBeenCalledTimes(2)
  actions.contactUs()
  const signedOut = new URL(String(open.mock.calls.at(-1)![0]))
  expect(signedOut.searchParams.has('prefill_uid')).toBe(false)
  expect(signedOut.searchParams.get('hide_uid')).toBe('1')
  c.mock.remote.account.getProfile.mockResolvedValue(ok(profile))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  await vi.waitFor(() => { expect(actions.hooks.account.getSnapshot().details?.profile).toEqual(profile) })
  const entry = c.ctx.slots.entries('settings.section').find(entry => entry.options.id === 'account')!
  expect(entry.inject!()).toBe(actions)
  expect(resolveSlotLabel(entry.options.label)).toBe('Account')
  actions.contactUs()
  const support = new URL(String(open.mock.calls.at(-1)![0]))
  expect(support.searchParams.get('prefill_uid')).toBe('account-user')
  expect(support.searchParams.get('hide_uid')).toBe('1')
  expect(support.searchParams.get('hide_harness_version')).toBe('1')
  expect(support.searchParams.get('prefill_harness_version')).toBe('0.0.0-test')
  expect(support.searchParams.get('hide_device_info')).toBe('1')
  expect(support.searchParams.get('prefill_device_info')).toBe(`${navigator.userAgent}; screen_resolution=3024x1964`)
  expect(support.searchParams.has('prefill_device_model')).toBe(false)
  expect(support.searchParams.has('hide_device_model')).toBe(false)
  for (const field of ['os_version', 'device_brand', 'app_locale', 'screen_resolution']) {
    expect(support.searchParams.has(`prefill_${field}`)).toBe(false)
    expect(support.searchParams.has(`hide_${field}`)).toBe(false)
  }
  expect(support.searchParams.has('prefill_app_version')).toBe(false)
  c.mock.streams.push('account/watch', { type: 'snapshot', state: view })
  await vi.waitFor(() => { expect(actions.hooks.account.getSnapshot().view).toEqual(view) })
  actions.contactUs()
  const signedOutAgain = new URL(String(open.mock.calls.at(-1)![0]))
  expect(signedOutAgain.searchParams.has('prefill_uid')).toBe(false)
  expect(signedOutAgain.searchParams.get('hide_uid')).toBe('1')
  await c.unload(SELF)
  expect(c.ctx.slots.entries('settings.launcher')).toHaveLength(0)
}, 60_000)

it('prefills the native device description from the Desktop bridge on every click', async ({ start }) => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  const deviceInfo = vi.fn(async () => 'platform=darwin; os=15.0; app_arch=arm64; cpu=Apple M3; memory_gib=16.0')
  vi.stubGlobal('dshDesktop', { deviceInfo })
  const c = await start()
  const actions = operations(c)
  actions.contactUs()
  await vi.waitFor(() => { expect(open).toHaveBeenCalledOnce() })
  const first = new URL(String(open.mock.calls.at(-1)![0]))
  expect(first.searchParams.get('prefill_device_info'))
    .toBe('platform=darwin; os=15.0; app_arch=arm64; cpu=Apple M3; memory_gib=16.0; screen_resolution=3024x1964')
  expect(first.searchParams.get('hide_device_info')).toBe('1')
  deviceInfo.mockResolvedValue('platform=win32; os=10.0; app_arch=x64; memory_gib=32.0')
  vi.stubGlobal('screen', { width: 1920, height: 1080 })
  vi.stubGlobal('devicePixelRatio', 1)
  actions.contactUs()
  await vi.waitFor(() => { expect(open).toHaveBeenCalledTimes(2) })
  expect(new URL(String(open.mock.calls.at(-1)![0])).searchParams.get('prefill_device_info'))
    .toBe('platform=win32; os=10.0; app_arch=x64; memory_gib=32.0; screen_resolution=1920x1080')
  expect(deviceInfo).toHaveBeenCalledTimes(2)
}, 60_000)

it('opens the questionnaire with screen resolution when the native read fails', async ({ start }) => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  const deviceInfo = vi.fn(async (): Promise<string> => { throw new Error('platform ipc unavailable') })
  vi.stubGlobal('dshDesktop', { deviceInfo })
  const c = await start()
  operations(c).contactUs()
  await vi.waitFor(() => { expect(open).toHaveBeenCalledOnce() })
  const url = new URL(String(open.mock.calls.at(-1)![0]))
  expect(url.searchParams.get('prefill_device_info')).toBe('screen_resolution=3024x1964')
  expect(url.searchParams.get('hide_device_info')).toBe('1')
  expect(url.searchParams.has('prefill_app_locale')).toBe(false)
  expect(deviceInfo).toHaveBeenCalledOnce()
}, 60_000)

it('reports the account sampled by the click when a native read outlasts a sign-out', async ({ start }) => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  const device = Promise.withResolvers<string>()
  vi.stubGlobal('dshDesktop', { deviceInfo: vi.fn(() => device.promise) })
  const c = await start()
  const actions = operations(c)
  c.mock.remote.account.getProfile.mockResolvedValue(ok(profile))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  await vi.waitFor(() => { expect(actions.hooks.account.getSnapshot().details?.profile).toEqual(profile) })
  actions.contactUs()
  c.mock.streams.push('account/watch', { type: 'snapshot', state: view })
  await vi.waitFor(() => { expect(actions.hooks.account.getSnapshot().view).toEqual(view) })
  device.resolve('platform=darwin; os=15.0; app_arch=arm64; memory_gib=16.0')
  await vi.waitFor(() => { expect(open).toHaveBeenCalledOnce() })
  expect(new URL(String(open.mock.calls.at(-1)![0])).searchParams.get('prefill_uid')).toBe('account-user')
}, 60_000)

it('publishes one avatar load and retries it through the shared Settings refresh action', async ({ start }) => {
  const images: HTMLImageElement[] = []
  vi.stubGlobal('Image', function () {
    const image = document.createElement('img')
    images.push(image)
    return image
  })
  const c = await start()
  const actions = operations(c)
  const picture: AccountDetails['profile'] = {
    status: 'ready', value: { id: 'account-user' as AccountUserId, name: 'User', contact: null, avatarUrl: 'https://example.test/avatar.png' },
  }
  c.mock.remote.account.getProfile.mockResolvedValue(ok(picture))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  await vi.waitFor(() => { expect(images).toHaveLength(1) })
  images[0]!.dispatchEvent(new Event('error'))
  expect(actions.hooks.account.getSnapshot().avatar?.status).toBe('failed')
  await actions.refreshAccount()
  await actions.refreshAccount()
  expect(images).toHaveLength(2)
  images[1]!.dispatchEvent(new Event('error'))
  await actions.refreshAccount()
  expect(images).toHaveLength(3)
  images[2]!.dispatchEvent(new Event('load'))
  expect(actions.hooks.account.getSnapshot().avatar).toEqual({ url: picture.value.avatarUrl, status: 'ready' })
  await actions.refreshAccount()
  expect(images).toHaveLength(3)
  const ready = actions.hooks.account.getSnapshot().avatar!
  actions.avatarFailed(ready)
  expect(actions.hooks.account.getSnapshot().avatar?.status).toBe('failed')
  await actions.refreshAccount()
  expect(images).toHaveLength(4)
  images[3]!.dispatchEvent(new Event('load'))
  const successor = actions.hooks.account.getSnapshot().avatar!
  actions.avatarFailed(ready)
  expect(actions.hooks.account.getSnapshot().avatar).toBe(successor)
  c.mock.streams.push('account/watch', { type: 'snapshot', state: view })
  await vi.waitFor(() => { expect(actions.hooks.account.getSnapshot().view).toEqual(view) })
  expect(actions.hooks.account.getSnapshot().avatar).toBeUndefined()
  expect(images[3]!.getAttribute('src')).toBeNull()
}, 60_000)

it('keeps successful account refreshes silent and reports only failed reads', async ({ start }) => {
  vi.stubGlobal('dshDesktop', {})
  const output = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
  const c = await start()
  const actions = operations(c)
  await actions.refreshAccount()
  c.mock.remote.account.getProfile.mockResolvedValue(ok(profile))
  c.mock.remote.account.getBalance.mockResolvedValue(ok({ status: 'ready', value: [], bonusWallets: [] }))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  await vi.waitFor(() => { expect(actions.hooks.account.getSnapshot().details?.profile).toEqual(profile) })
  await actions.refreshAccount()
  for (const spy of [output, info, log]) {
    expect(spy.mock.calls.filter(call => String(call[0]).startsWith('[deepseek-account]'))).toEqual([])
  }
  c.mock.remote.account.getProfile.mockResolvedValueOnce(ok({ status: 'failed' }))
  c.mock.remote.account.getBalance.mockRejectedValueOnce(new Error('private-transport-detail'))
  await actions.refreshAccount()
  expect(output).toHaveBeenCalledWith('[deepseek-account] account read failed', expect.objectContaining({
    field: 'profile',
  }))
  expect(output).toHaveBeenCalledWith('[deepseek-account] account read failed', expect.objectContaining({
    field: 'balance',
  }))
  expect(JSON.stringify(output.mock.calls)).not.toContain('private-transport-detail')
  c.mock.remote.account.getBalance.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'private-rpc-detail', {}) })
  await actions.refreshAccount()
  expect(output).toHaveBeenCalledWith('[deepseek-account] account read failed', expect.objectContaining({
    field: 'balance',
  }))
  expect(JSON.stringify(output.mock.calls)).not.toContain('private-rpc-detail')
}, 60_000)

it('coalesces refreshes, publishes independent failures, and rejects stale responses after sign-out or unload', async ({ start }) => {
  vi.stubGlobal('dshDesktop', {})
  const c = await start()
  const actions = operations(c)
  const pending = Promise.withResolvers<ReturnType<typeof ok<AccountDetails['profile'] | null>>>()
  c.mock.remote.account.getProfile.mockReturnValueOnce(pending.promise)
  c.mock.remote.account.getBalance.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'offline', {}) })
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  await vi.waitFor(() => { expect(c.mock.remote.account.getProfile).toHaveBeenCalledOnce() })
  // Two concurrent account refreshes share the one in-flight request, so the
  // second call adds no second read of the profile or the balance.
  const a = actions.refreshAccount()
  const concurrently = actions.refreshAccount()
  expect(c.mock.remote.account.getProfile).toHaveBeenCalledOnce()
  expect(c.mock.remote.account.getBalance).toHaveBeenCalledOnce()
  c.mock.streams.push('account/watch', { type: 'snapshot', state: view })
  await vi.waitFor(() => { expect(actions.hooks.account.getSnapshot().view).toEqual(view) })
  pending.resolve(ok(profile))
  await Promise.all([a, concurrently])
  expect(actions.hooks.account.getSnapshot().details).toBeUndefined()
  c.mock.remote.account.getProfile.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'offline', {}) })
  c.mock.remote.account.getBalance.mockRejectedValueOnce(new Error('offline'))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  await vi.waitFor(() => { expect(actions.hooks.account.getSnapshot().details).toEqual({ profile: { status: 'failed' }, balance: { status: 'failed' } }) })
  const pendingAgain = Promise.withResolvers<ReturnType<typeof ok<AccountDetails['profile'] | null>>>()
  c.mock.remote.account.getProfile.mockReturnValueOnce(pendingAgain.promise)
  const request = actions.refreshAccount()
  await c.unload(SELF)
  pendingAgain.resolve(ok(profile))
  await request
  // Unloading ends the grant, which clears the account state; the late profile publishes nothing.
  expect(actions.hooks.account.getSnapshot()).toMatchObject({ view: undefined, details: undefined })
}, 60_000)

for (const desktop of [false, true]) it(`uses the browser or Desktop login carrier (Desktop: ${desktop}) and exposes operation errors`, async ({ start, mock }) => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  if (desktop) vi.stubGlobal('dshDesktop', {})
  const c = await start()
  const actions = operations(c)
  mock.remote.account.startSignIn.mockResolvedValue(ok(view))
  await actions.start()
  expect(mock.remote.account.startSignIn).toHaveBeenCalledWith(expect.objectContaining({ locale: 'en', version: '0.0.0-test' }),
    window.location.origin, desktop ? 'desktop' : 'web')
  // Only a plain browser preopens the authorization tab during the click.
  expect(open).toHaveBeenCalledTimes(desktop ? 0 : 1)
  const failure = { ok: false as const, error: new RemoteError('gateway/internal', 'offline', {}) }
  mock.remote.account.startSignIn.mockResolvedValueOnce(failure)
  await expect(actions.start()).rejects.toThrow('account start failed')
  expect(actions.hooks.account.getSnapshot()).toMatchObject({ loginVisible: true, loginFailed: true })
  const id = 'cancel-me' as SignInAttemptId
  mock.remote.account.cancelSignIn.mockResolvedValueOnce(ok(view)).mockResolvedValueOnce(failure)
  await actions.cancel(id)
  await expect(actions.cancel(id)).rejects.toThrow('account cancel failed')
  mock.remote.account.signOut.mockResolvedValueOnce(ok(view)).mockResolvedValueOnce(failure)
  await actions.signOut()
  // The launcher renders nothing, so the refused Remote call reaches the caller unchanged.
  await expect(actions.signOut()).rejects.toBe(failure.error)
}, 60_000)

it('navigates the preopened browser tab to the themed authorization page', async ({ start, mock }) => {
  const replace = vi.fn()
  const popup: Pick<Window, 'closed' | 'close' | 'opener'> & { location: Pick<Location, 'replace'> } = { closed: false, close: vi.fn(), opener: window, location: { replace } }
  // jsdom opens no real tab; the UI only touches these members of the preopened window.
  vi.spyOn(window, 'open').mockReturnValue(popup as Window)
  const c = await start()
  const actions = operations(c)
  const attempt = { id: 'attempt' as SignInAttemptId, phase: 'waiting-browser' as const, authorizeUrl: 'https://platform.deepseek.com/dsh/authorize' }
  mock.remote.account.startSignIn.mockResolvedValue(ok({ ...view, attempt: { id: attempt.id, phase: 'initializing' } }))
  await actions.start()
  c.mock.streams.push('account/watch', { type: 'snapshot', state: { ...view, attempt } })
  const theme = (c.ctx.get('theme') as ThemeRuntime).getTheme().active.colorScheme
  await vi.waitFor(() => { expect(replace).toHaveBeenCalledExactlyOnceWith(`${attempt.authorizeUrl}?theme=${theme}`) })
}, 60_000)

it('uses the Desktop stream origin and exposes the native platform bridge', async ({ start, mock }) => {
  vi.stubGlobal('dshDesktop', {})
  const c = await start()
  vi.stubGlobal('__DSH_TRANSPORT__', { streamBaseUrl: 'http://localhost:9876/stream' })
  const platform = { open: vi.fn(), setBounds: vi.fn(), close: vi.fn() }
  vi.stubGlobal('dshPlatform', platform)
  await c.reload(SELF)
  const actions = operations(c)
  // The native commands reach the one shared host through the account page channel.
  const host = injectedOf(platformHostEntry(c)!) as AccountPlatformHostInjected
  expect(host.platform).toBe(platform)
  const notice = injectedOf(quotaNoticeEntry(c)!) as AccountQuotaNoticeInjected
  // Both surfaces inject the page opener callback, not the channel object; the
  // read policies each opener applies are asserted in their own cases.
  expect(typeof actions.openPlatformPage).toBe('function')
  expect(typeof notice.openPlatformPage).toBe('function')
  expect('platformPages' in actions).toBe(false)
  expect('platformPages' in notice).toBe(false)
  expect(notice.hooks.platformPage.getSnapshot()).toBeNull()

  // One surface requests a page; the viewer returning through the host's own
  // close action retires that owner exactly once and clears the observable.
  const owner = vi.fn()
  actions.openPlatformPage!('usage', owner)
  expect(host.hooks.page.getSnapshot()).toEqual({ page: 'usage' })
  expect(notice.hooks.platformPage.getSnapshot()).toEqual({ page: 'usage' })
  host.closePage()
  expect(host.hooks.page.getSnapshot()).toBeNull()
  expect(owner).toHaveBeenCalledExactlyOnceWith('returned')
  mock.remote.account.startSignIn.mockResolvedValue(ok(view))
  await actions.start()
  expect(mock.remote.account.startSignIn).toHaveBeenCalledWith(expect.objectContaining({ locale: 'en' }), 'http://localhost:9876', 'desktop')
}, 60_000)


it('re-reads the account when the shared host returns from top-up, and not from usage or an absent page', async ({ start, mock }) => {
  vi.stubGlobal('dshDesktop', {})
  const c = await start()
  vi.stubGlobal('dshPlatform', { open: vi.fn(), setBounds: vi.fn(), close: vi.fn() })
  await c.reload(SELF)
  const actions = operations(c)
  const host = injectedOf(platformHostEntry(c)!) as AccountPlatformHostInjected
  c.mock.remote.account.getProfile.mockResolvedValue(ok(profile))
  c.mock.remote.account.getBalance.mockResolvedValue(ok(null))
  c.mock.remote.accountNotifications.getNotifications.mockResolvedValue(ok({ nextPollAfterSeconds: 300, notifications: [] }))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  await vi.waitFor(() => { expect(actions.hooks.account.getSnapshot().view).toEqual(stored) })
  // The account becoming active already ran one shared refresh; measure only the
  // reads each return triggers from here.
  await vi.waitFor(() => { expect(c.mock.remote.accountNotifications.getNotifications).toHaveBeenCalled() })
  await c.flush()
  c.mock.remote.accountNotifications.getNotifications.mockClear()
  c.mock.remote.account.getProfile.mockClear()

  // Usage changes nothing the account owns, so returning from it reads nothing.
  actions.openPlatformPage!('usage', vi.fn())
  host.closePage()
  await c.flush()
  expect(mock.remote.accountNotifications.getNotifications).not.toHaveBeenCalled()

  // Closing with no page showing is not a return, so it reads nothing either.
  host.closePage()
  await c.flush()
  expect(mock.remote.accountNotifications.getNotifications).not.toHaveBeenCalled()

  // Top up may have changed what the account holds, so its return runs the one
  // shared refresh: the wallet reads and the unnotified-bonus read.
  actions.openPlatformPage!('top-up', vi.fn())
  host.closePage()
  await vi.waitFor(() => { expect(mock.remote.accountNotifications.getNotifications).toHaveBeenCalledOnce() })
  expect(mock.remote.account.getProfile).toHaveBeenCalledOnce()
}, 60_000)

it('re-reads profile and balance but no bonus for the onboarding recharge return, and nothing on supersede or release', async ({ start }) => {
  vi.stubGlobal('dshDesktop', {})
  const c = await start()
  vi.stubGlobal('dshPlatform', { open: vi.fn(), setBounds: vi.fn(), close: vi.fn() })
  await c.reload(SELF)
  const actions = operations(c)
  const track = vi.spyOn(c.ctx.productAnalytics, 'track')
  expect(actions).not.toHaveProperty('track')
  const onboarding = injectedOf(c.ctx.slots.entries('shell.overlay')
    .find(entry => entry.options.id === 'desktop-onboarding')!) as DesktopOnboardingInjected
  onboarding.track?.('onboarding_page_view', { page_name: 'onboarding_recharge' })
  expect(track).toHaveBeenCalledWith('onboarding_page_view', { page_name: 'onboarding_recharge' })
  const host = injectedOf(platformHostEntry(c)!) as AccountPlatformHostInjected
  c.mock.remote.account.getProfile.mockResolvedValue(ok(profile))
  c.mock.remote.account.getBalance.mockResolvedValue(ok(null))
  c.mock.remote.accountNotifications.getNotifications.mockResolvedValue(ok({ nextPollAfterSeconds: 300, notifications: [] }))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  await vi.waitFor(() => { expect(actions.hooks.account.getSnapshot().view).toEqual(stored) })
  await vi.waitFor(() => { expect(c.mock.remote.accountNotifications.getNotifications).toHaveBeenCalled() })
  await c.flush()
  const bonusesBefore = c.mock.remote.accountNotifications.getNotifications.mock.calls.length
  // The account becoming active already ran the shared refresh; measure only the
  // reads each later event triggers.
  c.mock.remote.account.getProfile.mockClear()
  c.mock.remote.account.getBalance.mockClear()

  // A superseded page is not a return, so it reads nothing for either caller.
  onboarding.openPlatformPage!('top-up', () => {})
  actions.openPlatformPage!('top-up', () => {})
  await c.flush()
  expect(c.mock.remote.account.getProfile).not.toHaveBeenCalled()

  // Releasing a request is not a return either.
  const release = actions.openPlatformPage!('top-up', () => {})
  release()
  await c.flush()
  expect(c.mock.remote.account.getProfile).not.toHaveBeenCalled()

  // The onboarding return re-reads profile and balance, and never the bonus: an
  // unseen award must not be acknowledged behind the onboarding surface.
  onboarding.openPlatformPage!('top-up', () => {})
  host.closePage()
  await vi.waitFor(() => { expect(c.mock.remote.account.getProfile).toHaveBeenCalledOnce() })
  await vi.waitFor(() => { expect(c.mock.remote.account.getBalance).toHaveBeenCalledOnce() })
  await c.flush()
  expect(c.mock.remote.accountNotifications.getNotifications.mock.calls.length).toBe(bonusesBefore)
}, 60_000)

it('waits for an in-flight pre-return read before the post-top-up read', async ({ start }) => {
  vi.stubGlobal('dshDesktop', {})
  const c = await start()
  vi.stubGlobal('dshPlatform', { open: vi.fn(), setBounds: vi.fn(), close: vi.fn() })
  await c.reload(SELF)
  const actions = operations(c)
  const host = injectedOf(platformHostEntry(c)!) as AccountPlatformHostInjected
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  await vi.waitFor(() => { expect(actions.hooks.account.getSnapshot().view).toEqual(stored) })
  await vi.waitFor(() => { expect(c.mock.remote.accountNotifications.getNotifications).toHaveBeenCalled() })
  await c.flush()
  c.mock.remote.account.getProfile.mockClear()
  c.mock.remote.account.getBalance.mockClear()
  c.mock.remote.accountNotifications.getNotifications.mockClear()
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof ok<AccountDetails['balance'] | null>>>>()
  c.mock.remote.account.getBalance.mockReturnValueOnce(pending.promise)
  try {
    c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
    await vi.waitFor(() => { expect(c.mock.remote.account.getProfile).toHaveBeenCalledOnce() })
    // The baseline includes the frame's own notice read, which is not the return read.
    const bonusesBeforeReturn = c.mock.remote.accountNotifications.getNotifications.mock.calls.length

    actions.openPlatformPage!('top-up', vi.fn())
    host.closePage()
    await c.flush()
    // The return read has not started: the host is still waiting on the older one.
    expect(c.mock.remote.account.getProfile).toHaveBeenCalledOnce()
    expect(c.mock.remote.account.getBalance).toHaveBeenCalledOnce()

    pending.resolve(ok(null))
    await vi.waitFor(() => { expect(c.mock.remote.account.getProfile).toHaveBeenCalledTimes(2) })
    await vi.waitFor(() => { expect(c.mock.remote.account.getBalance).toHaveBeenCalledTimes(2) })
    await vi.waitFor(() => {
      expect(c.mock.remote.accountNotifications.getNotifications.mock.calls.length).toBeGreaterThan(bonusesBeforeReturn)
    })
  } finally {
    // A failed assertion above must not strand the read the host is awaiting.
    pending.resolve(ok(null))
  }
}, 60_000)

it('publishes a terminal state-stream failure without mistaking it for plugin disposal', async ({ start }) => {
  vi.stubGlobal('dshDesktop', {})
  const c = await start()
  const actions = operations(c)
  await c.mock.streams.opened('account/watch', 1)
  c.mock.streams.end('account/watch')
  await vi.waitFor(() => { expect(actions.hooks.account.getSnapshot().failed).toBe(true) })
}, 60_000)

it('ignores a terminal stream error when plugin disposal already owns teardown', async ({ start }) => {
  vi.stubGlobal('dshDesktop', {})
  const c = await start()
  let disposal: Promise<void> | undefined
  const original = c.ctx.remote.$stream.bind(c.ctx.remote)
  const spy = vi.spyOn(c.ctx.remote, '$stream').mockImplementation((options) => {
    const stream = original(options)
    stream.signal.addEventListener('abort', () => { disposal = c.unload(SELF) }, { once: true })
    return stream
  })
  await c.reload(SELF)
  spy.mockRestore()
  const actions = operations(c)
  await c.mock.streams.opened('account/watch', 2)
  c.mock.streams.end('account/watch')
  await vi.waitFor(() => { expect(disposal).toBeDefined() })
  await disposal
  expect(actions.hooks.account.getSnapshot().failed).toBe(false)
}, 60_000)

it('samples the build version, language, and UTC offset for every account call', async ({ start }) => {
  vi.stubGlobal('dshDesktop', {})
  const c = await start()
  const actions = operations(c)
  const offset = vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(480)
  c.mock.remote.accountNotifications.getNotifications.mockResolvedValue(ok(null))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  await vi.waitFor(() => { expect(c.mock.remote.accountNotifications.getNotifications).toHaveBeenCalledTimes(1) })
  expect(c.mock.remote.accountNotifications.getNotifications).toHaveBeenLastCalledWith({
    version: '0.0.0-test', locale: 'en', timezoneOffsetSeconds: -28_800,
  })
  // The next call reads the zone again instead of reusing the first sample.
  offset.mockReturnValue(-300)
  await actions.refreshAccount()
  expect(c.mock.remote.accountNotifications.getNotifications).toHaveBeenLastCalledWith({
    version: '0.0.0-test', locale: 'en', timezoneOffsetSeconds: 18_000,
  })
}, 60_000)

it('reads the account task impact and reports a refused query', async ({ start, mock }) => {
  vi.stubGlobal('dshDesktop', {})
  const c = await start()
  const actions = operations(c)
  mock.remote.account.hasRunningAccountTasks.mockResolvedValueOnce(ok(true))
  expect(await actions.hasRunningAccountTasks()).toBe(true)
  mock.remote.account.hasRunningAccountTasks.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'offline', {}) })
  await expect(actions.hasRunningAccountTasks()).rejects.toThrow('account task query failed')
}, 60_000)


it('forwards live account notices and removes their subscriptions', async ({ start }) => {
  vi.stubGlobal('dshDesktop', {})
  const c = await start()
  const actions = operations(c)
  const expired = vi.fn()
  const unavailable = vi.fn()
  const offExpired = actions.subscribeSessionExpired!(expired)
  const offUnavailable = actions.subscribeModelSignInRequired!(unavailable)
  for (const event of ['deepseek-account/session-expired', 'deepseek-account/model-sign-in-required']) {
    c.mock.streams.push('$events', { type: 'emit', event, args: [] })
  }
  await c.flush()
  expect(expired).toHaveBeenCalledOnce()
  expect(unavailable).toHaveBeenCalledOnce()
  offExpired()
  offUnavailable()
  for (const event of ['deepseek-account/session-expired', 'deepseek-account/model-sign-in-required']) {
    c.mock.streams.push('$events', { type: 'emit', event, args: [] })
  }
  await c.flush()
  expect(expired).toHaveBeenCalledOnce()
  expect(unavailable).toHaveBeenCalledOnce()
})
for (const native of [false, true]) it(`exposes desktop progress actions and disposes its subscriptions (native platform: ${native})`, async ({ start, mock }) => {
  vi.stubGlobal('dshDesktop', {})
  const platform = { open: vi.fn(), setBounds: vi.fn(), close: vi.fn() }
  if (native) vi.stubGlobal('dshPlatform', platform)
  const c = await start()
  const entry = c.ctx.slots.entries('shell.overlay').find(entry => entry.options.id === 'desktop-onboarding')!
  const injected = (entry.inject!() as object) as DesktopOnboardingInjected
  expect(injected.hooks.account.getSnapshot().desktopOnboardingVisible).toBe(true)
  injected.setVisible(false)
  expect(injected.hooks.account.getSnapshot().desktopOnboardingVisible).toBe(false)
  const revealed = injected.hooks.account.getSnapshot()
  injected.setVisible(false)
  expect(injected.hooks.account.getSnapshot()).toBe(revealed)
  // Onboarding requests the shared native page through the one host; it holds no
  // bridge of its own.
  if (native) expect(injected.openPlatformPage).toBeDefined()
  else expect(injected.openPlatformPage).toBeUndefined()
  expect(await injected.update({ step: 'credit' })).toBe(false)
  expect(await injected.complete('skipped')).toBe(false)
  expect(await injected.retry()).toBe(false)
  expect(injected.hooks.onboarding.getSnapshot().visible).toBe(false)
  await c.unload(SELF)
  expect(c.ctx.slots.entries('shell.overlay').some(entry => entry.options.id === 'desktop-onboarding')).toBe(false)
  expect(mock.remote.account.getBalance).not.toHaveBeenCalled()
}, 60_000)

it('applies API-key defaults through the desktop slot and shared configuration owners', async ({ start, mock }) => {
  vi.stubGlobal('dshDesktop', {})
  const values: Record<string, object> = {
    'ui-settings-account': { version: 1, step: 'welcome', purpose: null, process: null, completion: null, usage: 'compact', developerTools: false },
    'ui-chat': { transcriptView: 'compact', performanceUsage: 'detailed', linkOpening: 'sidebar' },
    'ui-settings': { enabled: false },
  }
  const schemas = { 'ui-settings-account': OnboardingConfig, 'ui-chat': ChatConfig, 'ui-settings': SettingsConfig }
  const namespace = (ns: keyof typeof schemas) => ({ ns, autoGenerate: false, schema: JSON.parse(JSON.stringify(schemas[ns].toJSON())) as JsonValue, value: values[ns] as JsonValue, applies: 'live' as const, secrets: [], revision: 0 })
  mock.remote.settings.describe.mockResolvedValue(ok({
    writable: true, hasDocument: true, namespaces: Object.keys(schemas).map(ns => namespace(ns as keyof typeof schemas)),
  }))
  const hasApiKey = vi.fn(async () => true)
  vi.stubGlobal('dshOnboarding', { hasApiKey })
  mock.remote.settings.mutate.mockImplementation(async (ns, ops) => {
    const key = ns as keyof typeof schemas
    const value: Record<string, unknown> = { ...values[key] }
    for (const op of ops) if (op.op === 'set') value[String(op.path[0])] = op.value
    values[key] = value
    return ok(namespace(key))
  })
  const c = await start()
  const injected = c.ctx.slots.entries('shell.overlay').find(entry => entry.options.id === 'desktop-onboarding')!.inject!() as object as DesktopOnboardingInjected
  await vi.waitFor(() => { expect(injected.hooks.onboarding.getSnapshot().progress.step).toBe('done') })
  expect(hasApiKey).toHaveBeenCalled()
  expect(values['ui-settings']).toEqual({ enabled: true })
  expect(values['ui-chat']).toMatchObject({ transcriptView: 'standard' })
}, 60_000)


it('ignores a delayed iterator rejection after the account plugin has unloaded', async ({ start }) => {
  const c = await start()
  const entered = Promise.withResolvers<undefined>()
  const failed = Promise.withResolvers<undefined>()
  onTestFinished(() => { failed.resolve(undefined) })
  const original = c.ctx.remote.$stream.bind(c.ctx.remote)
  vi.spyOn(c.ctx.remote, '$stream').mockImplementation((options) => {
    const stream = original(options)
    vi.spyOn(stream, Symbol.asyncIterator).mockImplementation(async function* () {
      entered.resolve(undefined)
      await failed.promise
    })
    return stream
  })
  await c.reload(SELF)
  await entered.promise
  const actions = operations(c)
  await c.unload(SELF)
  failed.reject(new Error('late stream rejection'))
  await c.flush()
  expect(actions.hooks.account.getSnapshot()).toMatchObject({ view: undefined, failed: false })
})
