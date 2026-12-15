/** Login-link credentials stay in memory and clipboard feedback follows the actual write. */
import { expect, it, onTestFinished, vi } from 'vitest'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { LoginLinkController } from '../src/client/login-link-controller.ts'
import type { RemoteConnectionApi } from '../src/client/remote-connection-controller.ts'

const pageOrigin = 'http://192.0.2.1:3456'
const url = 'https://host.example/app/?token=private-login-token'

function setup(accessAddress: () => string | null = () => null, canCopyCredential: () => boolean = () => true) {
  const remote = { loginUrl: vi.fn<RemoteConnectionApi['loginUrl']>().mockResolvedValue({ ok: true, value: url }) }
  const write = vi.fn<(text: string) => Promise<boolean>>().mockResolvedValue(true)
  const checkSession = vi.fn<(signal: AbortSignal) => Promise<boolean>>().mockResolvedValue(true)
  const controller = new LoginLinkController(remote, write, accessAddress, canCopyCredential, pageOrigin, checkSession)
  controller.setActive(true)
  return { remote, write, checkSession, controller, state: () => controller.store.getSnapshot() }
}

it('prefetches the tokenized link and writes it during the copy gesture without a second request', async () => {
  const { remote, write, controller, state } = setup()
  await controller.copy()
  expect(write).not.toHaveBeenCalled()
  await controller.load()
  expect(state()).toMatchObject({ phase: 'ready', url, copied: false, notice: null })
  const copying = controller.copy()
  expect(write).toHaveBeenCalledWith(url)
  await copying
  expect(state()).toMatchObject({ phase: 'ready', copied: true, notice: 'linkCopied', sequence: 1 })
  await controller.copy()
  expect(remote.loginUrl).toHaveBeenCalledOnce()
  expect(state().sequence).toBe(2)
  controller.inject().dismissCopyNotice(1)
  expect(state().notice).toBe('linkCopied')
  controller.inject().dismissCopyNotice(2)
  expect(state().notice).toBeNull()
  expect(state().copied).toBe(true)
  await controller.dispose()
  expect(state()).toMatchObject({ url: null, notice: null, copied: false })
})

it('reports clipboard refusal and rejection without claiming that a link was copied', async () => {
  const { write, controller, state } = setup()
  await controller.load()
  write.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('clipboard denied'))
  await controller.copy()
  expect(state()).toMatchObject({ copied: false, notice: 'copyFailed', url })
  await controller.copy()
  expect(state()).toMatchObject({ copied: false, notice: 'copyFailed', sequence: 2 })
  await controller.copy()
  expect(state()).toMatchObject({ copied: true, notice: 'linkCopied', sequence: 3 })
  await controller.dispose()
})

it('withdraws the link on leaving settings and reports an earlier clipboard write without restoring it', async () => {
  const { remote, write, controller, state } = setup()
  const writing = Promise.withResolvers<boolean>()
  onTestFinished(async () => { writing.resolve(true); await controller.dispose() })
  await controller.load()
  write.mockReturnValueOnce(writing.promise)
  const copying = controller.copy()
  controller.leave()
  expect(controller.captureAccessCheck()).toBeUndefined()
  await controller.load()
  expect(state()).toMatchObject({ pageOrigin, url: null, phase: 'unverified', copied: false, notice: null })
  writing.resolve(true)
  await copying
  expect(state()).toMatchObject({ url: null, phase: 'unverified', copied: false, notice: 'linkCopied' })
  await controller.copy()
  expect(write).toHaveBeenCalledOnce()
  expect(remote.loginUrl).toHaveBeenCalledOnce()
  controller.setActive(true)
  await controller.load()
  expect(remote.loginUrl).toHaveBeenCalledTimes(2)
  expect(state()).toMatchObject({ url, phase: 'ready', copied: false, notice: null })
})

it('keeps failed link reads retryable and shares an outstanding read', async () => {
  const { remote, controller, write, state } = setup()
  remote.loginUrl.mockRejectedValueOnce(new Error('connection unavailable'))
  const first = controller.load()
  expect(controller.load()).toBe(first)
  await first
  expect(state()).toMatchObject({ phase: 'error', url: null, copied: false })
  await controller.copy()
  expect(write).not.toHaveBeenCalled()
  remote.loginUrl.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'unavailable', {}) })
  await controller.load()
  expect(state().phase).toBe('error')
  controller.inject().reloadLink()
  await vi.waitFor(() => { expect(state().phase).toBe('ready') })
  await controller.dispose()
})

it('keeps a clean-address deployment display-only until the current session is confirmed', async () => {
  const address = 'http://127.0.0.1:5432/'
  const { checkSession, remote, write, controller, state } = setup(() => address, () => false)
  const confirmed = Promise.withResolvers<boolean>()
  checkSession.mockReturnValueOnce(confirmed.promise)
  expect(state()).toMatchObject({ url: null, pageOrigin, phase: 'unverified' })
  await controller.copy()
  const loading = controller.load()
  await controller.copy()
  expect(write).not.toHaveBeenCalled()
  confirmed.resolve(true)
  await loading
  expect(remote.loginUrl).not.toHaveBeenCalled()
  const copying = controller.copy()
  expect(write).toHaveBeenCalledExactlyOnceWith(address)
  await copying
  expect(state()).toMatchObject({ url: null, copied: false, notice: 'linkCopied' })
  await controller.dispose()
})

it.each(['rejection', 'missing Token provider'] as const)('copies the clean loopback address after credential-read %s', async (outcome) => {
  const address = 'http://127.0.0.1:5432/'
  const { remote, write, controller, state } = setup(() => address)
  if (outcome === 'rejection') remote.loginUrl.mockRejectedValueOnce(new Error('connection unavailable'))
  else remote.loginUrl.mockResolvedValueOnce({ ok: false, error: new RemoteError('remote-connection/token-unavailable', 'Token login is disabled', {}) })
  await controller.load()
  expect(state()).toMatchObject({ phase: 'error', url: null, copied: false })
  const copying = controller.copy()
  expect(write).toHaveBeenCalledExactlyOnceWith(address)
  await copying
  expect(state()).toMatchObject({ copied: false, notice: 'linkCopied' })
  expect(remote.loginUrl).toHaveBeenCalledOnce()
  await controller.dispose()
})

it('uses the current clean address instead of a cached credential once deployment disallows it', async () => {
  let address = 'https://host.example/app/'
  let available = true
  const { remote, write, controller, state } = setup(() => address, () => available)
  await controller.load()
  available = false
  address = 'http://127.0.0.1:5432/'
  await controller.copy()
  expect(write).toHaveBeenCalledExactlyOnceWith(address)
  expect(state()).toMatchObject({ url, copied: false, notice: 'linkCopied' })
  expect(remote.loginUrl).toHaveBeenCalledOnce()
  await controller.dispose()
  await controller.copy()
  expect(write).toHaveBeenCalledOnce()
})

it.each(['response', 'rejection', 'refusal'] as const)('keeps the pending credential-read %s from enabling an unverified copy', async (outcome) => {
  const address = 'https://host.example/app/'
  const { remote, write, controller, state } = setup(() => address)
  const reading = Promise.withResolvers<Awaited<ReturnType<RemoteConnectionApi['loginUrl']>>>()
  remote.loginUrl.mockReturnValueOnce(reading.promise)
  const loading = controller.load()
  await controller.copy()
  expect(write).not.toHaveBeenCalled()
  if (outcome === 'response') reading.resolve({ ok: true, value: url })
  else if (outcome === 'rejection') reading.reject(new Error('connection unavailable'))
  else reading.resolve({ ok: false, error: new RemoteError('gateway/internal', 'unavailable', {}) })
  await loading
  expect(state().notice).toBeNull()
  await controller.copy()
  expect(write).toHaveBeenCalledExactlyOnceWith(outcome === 'response' ? url : address)
  await controller.dispose()
})

it.each(['refused', 'network failure'] as const)('withdraws the credential and ignores prior clipboard success when the session check reports %s', async (outcome) => {
  const { checkSession, remote, write, controller, state } = setup(() => 'https://host.example/app/')
  await controller.load()
  const writing = Promise.withResolvers<boolean>()
  write.mockReturnValueOnce(writing.promise)
  const copying = controller.copy()
  const checking = Promise.withResolvers<boolean>()
  checkSession.mockReturnValueOnce(checking.promise)
  const checkAccess = controller.captureAccessCheck()!
  const checked = checkAccess()
  expect(state()).toMatchObject({ pageOrigin, url: null, phase: 'loading', copied: false, notice: null })
  if (outcome === 'refused') checking.resolve(false)
  else checking.reject(new Error('network unavailable'))
  await checked
  writing.resolve(true)
  await copying
  await controller.copy()
  expect(write).toHaveBeenCalledOnce()
  expect(remote.loginUrl).toHaveBeenCalledOnce()
  expect(state()).toMatchObject({ pageOrigin, url: null, phase: 'unverified', copied: false, notice: null })
  await checkAccess()
  expect(state()).toMatchObject({ phase: 'ready', url })
  await controller.dispose()
})

it('aborts the root access check and discards a late successful response after connection loss', async () => {
  const { checkSession, remote, controller, state } = setup()
  const checking = Promise.withResolvers<boolean>()
  checkSession.mockReturnValueOnce(checking.promise)
  const checkAccess = controller.captureAccessCheck()!
  const checked = checkAccess()
  const [signal] = checkSession.mock.calls[0]!
  controller.setActive(false)
  expect(signal.aborted).toBe(true)
  checking.resolve(true)
  await checked
  expect(remote.loginUrl).not.toHaveBeenCalled()
  await checkAccess()
  expect(checkSession).toHaveBeenCalledOnce()
  expect(state()).toMatchObject({ url: null, pageOrigin, phase: 'unverified' })
  await controller.dispose()
})

it('skips an access check if withdrawing the link closes the settings visit', async () => {
  const { checkSession, controller, state } = setup()
  await controller.load()
  const check = controller.captureAccessCheck()!
  const stop = controller.store.subscribe(() => {
    if (state().phase !== 'unverified') return
    stop()
    controller.leave()
  })
  await check()
  expect(checkSession).not.toHaveBeenCalled()
  expect(state()).toMatchObject({ url: null, phase: 'unverified' })
  await controller.dispose()
})

it('keeps the clean address uncopyable when both a credential read and its session check fail', async () => {
  const { checkSession, remote, write, controller, state } = setup(() => 'https://host.example/app/')
  remote.loginUrl.mockRejectedValueOnce(new Error('request unavailable'))
  checkSession.mockResolvedValueOnce(false)
  await controller.load()
  await controller.copy()
  expect(write).not.toHaveBeenCalled()
  expect(state()).toMatchObject({ url: null, pageOrigin, phase: 'unverified' })
  await controller.dispose()
})

it('withdraws the old link before a pending clipboard write finishes on another deployment', async () => {
  const { remote, write, controller, state } = setup()
  await controller.load()
  const writing = Promise.withResolvers<boolean>()
  write.mockReturnValueOnce(writing.promise)
  const copying = controller.copy()
  controller.invalidate()
  expect(state()).toMatchObject({ url: null, copied: false, phase: 'unverified' })
  const next = 'http://127.0.0.1/?token=local'
  remote.loginUrl.mockResolvedValueOnce({ ok: true, value: next })
  const loading = controller.load()
  writing.resolve(true)
  await Promise.all([copying, loading])
  expect(state()).toMatchObject({ url: next, copied: false })
  await controller.dispose()
})

it('shares a copy reentered while its busy state is published', async () => {
  const { write, controller, state } = setup()
  await controller.load()
  const writing = Promise.withResolvers<boolean>()
  write.mockReturnValueOnce(writing.promise)
  let duplicate: Promise<void> | undefined
  const unsubscribe = controller.store.subscribe(() => {
    if (state().phase === 'copying') duplicate = controller.copy()
  })
  onTestFinished(async () => {
    unsubscribe()
    writing.resolve(true)
    await controller.dispose()
  })
  const copying = controller.copy()
  expect(duplicate).toBe(copying)
  expect(write).toHaveBeenCalledExactlyOnceWith(url)
  writing.resolve(true)
  await copying
  expect(state()).toMatchObject({ copied: true, notice: 'linkCopied' })
})

it('prevents overlapping clipboard writes and ignores completion after disposal', async () => {
  const { write, controller, state } = setup()
  await controller.load()
  let finish!: (copied: boolean) => void
  write.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
  const copying = controller.copy()
  expect(controller.copy()).toBe(copying)
  controller.inject().copyLink()
  const reloading = controller.load()
  expect(write).toHaveBeenCalledOnce()
  expect(state()).toMatchObject({ phase: 'copying', copied: false })
  let disposed = false
  const disposal = controller.dispose().then(() => { disposed = true })
  await Promise.resolve()
  expect(disposed).toBe(false)
  finish(true)
  await Promise.all([copying, reloading, disposal])
  expect(disposed).toBe(true)
  expect(state()).toMatchObject({ url: null, copied: false, notice: null })
  await controller.load()
  await controller.copy()
  expect(write).toHaveBeenCalledOnce()
})

it('refreshes the cached token after an outstanding clipboard write completes', async () => {
  const { remote, write, controller, state } = setup()
  await controller.load()
  let finish!: (copied: boolean) => void
  write.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
  const copying = controller.copy()
  const reloading = controller.load()
  expect(remote.loginUrl).toHaveBeenCalledOnce()
  remote.loginUrl.mockResolvedValueOnce({ ok: true, value: `${url}-new` })
  finish(true)
  await Promise.all([copying, reloading])
  expect(state()).toMatchObject({ phase: 'ready', url: `${url}-new`, copied: false, notice: null })
  await controller.copy()
  expect(write).toHaveBeenLastCalledWith(`${url}-new`)
  await controller.dispose()
})

it.each(['response', 'failure'] as const)('discards a login-link %s arriving after disposal and refuses reactivation', async (outcome) => {
  const { remote, controller, state } = setup()
  let finish!: (result: Awaited<ReturnType<RemoteConnectionApi['loginUrl']>>) => void
  let reject!: (error: Error) => void
  remote.loginUrl.mockReturnValueOnce(new Promise((resolve, rejectRequest) => { finish = resolve; reject = rejectRequest }))
  const loading = controller.load()
  let disposed = false
  const disposal = controller.dispose().then(() => { disposed = true })
  await Promise.resolve()
  expect(disposed).toBe(false)
  if (outcome === 'response') finish({ ok: true, value: url })
  else reject(new Error('transport closed'))
  await Promise.all([loading, disposal])
  expect(disposed).toBe(true)
  expect(state()).toMatchObject({ url: null, copied: false, notice: null })
  controller.setActive(true)
  expect(controller.captureAccessCheck()).toBeUndefined()
  await controller.load()
  expect(remote.loginUrl).toHaveBeenCalledOnce()
})

it('resets copy success for a changed URL and preserves it for the same URL', async () => {
  const { remote, controller, state } = setup()
  await controller.load()
  await controller.copy()
  remote.loginUrl.mockResolvedValue({ ok: true, value: `${url}-new` })
  await controller.load()
  expect(state()).toMatchObject({ url: `${url}-new`, copied: false, notice: null })
  await controller.copy()
  await controller.load()
  expect(state()).toMatchObject({ url: `${url}-new`, copied: true, notice: null })
  await controller.dispose()
})

it.each(['success', 'failure'] as const)('ignores a late credential %s after the deployment changes', async (outcome) => {
  const { remote, controller, state } = setup()
  const previous = Promise.withResolvers<Awaited<ReturnType<RemoteConnectionApi['loginUrl']>>>()
  remote.loginUrl.mockReturnValueOnce(previous.promise)
  const oldRead = controller.load()
  controller.invalidate()
  const local = 'http://127.0.0.1/?token=local'
  remote.loginUrl.mockResolvedValueOnce({ ok: true, value: local })
  await controller.load()
  if (outcome === 'success') previous.resolve({ ok: true, value: url })
  else previous.reject(new Error('previous connection closed'))
  await oldRead
  expect(state()).toMatchObject({ url: local, phase: 'ready', copied: false })
  await controller.dispose()
})

it.each(['loading', 'copying'] as const)('honors a connection loss reported when the source enters %s', async (phase) => {
  const { controller, remote, write, state } = setup()
  if (phase === 'copying') await controller.load()
  const stop = controller.store.subscribe(() => {
    if (state().phase === phase) controller.setActive(false)
  })
  onTestFinished(stop)
  if (phase === 'copying') await controller.copy()
  else await controller.load()
  expect(state()).toMatchObject({ phase: 'unverified', url: null, notice: null })
  expect(remote.loginUrl).toHaveBeenCalledTimes(phase === 'copying' ? 1 : 0)
  expect(write).not.toHaveBeenCalled()
  await controller.dispose()
})

it('drops a reopened page’s read if its connection closes before the previous clipboard write settles', async () => {
  const { controller, remote, write, state } = setup()
  await controller.load()
  const writing = Promise.withResolvers<boolean>()
  write.mockReturnValueOnce(writing.promise)
  const copying = controller.copy()
  controller.leave()
  controller.setActive(true)
  const reading = controller.load()
  controller.setActive(false)
  writing.resolve(true)
  await Promise.all([copying, reading])
  expect(state()).toMatchObject({ phase: 'unverified', url: null, notice: null })
  expect(remote.loginUrl).toHaveBeenCalledOnce()
  await controller.dispose()
})

it('discards a positive session check if the visit ends before its clean address is published', async () => {
  const { controller, remote, checkSession, write, state } = setup(() => 'https://host.example/app/')
  remote.loginUrl.mockRejectedValueOnce(new Error('credential read failed'))
  const checking = Promise.withResolvers<boolean>()
  checkSession.mockReturnValueOnce(checking.promise)
  const reading = controller.load()
  await vi.waitFor(() => { expect(checkSession).toHaveBeenCalledOnce() })
  checking.resolve(true)
  await Promise.resolve()
  controller.leave()
  await reading
  await controller.copy()
  expect(write).not.toHaveBeenCalled()
  expect(state()).toMatchObject({ phase: 'unverified', url: null })
  await controller.dispose()
})
