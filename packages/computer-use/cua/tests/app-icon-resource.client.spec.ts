/** The `cua-app-icon` provider reads one application's icon and reads it again when asked to refresh. */
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { CuaApplicationId } from '../src/access-types.ts'
import { appIconAddress, appIconResource } from '../src/client/app-icon-resource.ts'

const SESSION = 'session/one' as SessionId
const NOTES = 'a'.repeat(64) as CuaApplicationId
const ICON = 'data:image/png;base64,AAAA'

/** One open stream over a stubbed Host request. */
function stream(address = appIconAddress(SESSION, NOTES)) {
  const sessionAppIcon = vi.fn<(sessionId: SessionId, id: CuaApplicationId) => Promise<RemoteResult<string | null>>>()
    .mockResolvedValue({ ok: true, value: ICON })
  const resource = appIconResource({ sessionAppIcon })
  const controller = new AbortController()
  const frames = resource.provider.open(address, { signal: controller.signal })[Symbol.asyncIterator]()
  onTestFinished(async () => { controller.abort(); await frames.return?.() })
  return { sessionAppIcon, resource, controller, frames }
}

it('names one application of one Session and reads its icon from the Host', async () => {
  expect(appIconAddress(SESSION, NOTES)).toBe(`dsh-resource://cua-app-icon/session%2Fone/${NOTES}`)
  const f = stream()
  expect(await f.frames.next()).toEqual({ done: false, value: { ok: true, value: ICON } })
  expect(f.sessionAppIcon).toHaveBeenCalledExactlyOnceWith(SESSION, NOTES)
})

it('reads the icon again after a refresh and stops when released', async () => {
  const f = stream()
  await f.frames.next()
  const next = f.frames.next()
  f.sessionAppIcon.mockResolvedValueOnce({ ok: true, value: null })
  f.resource.refresh()
  expect(await next).toEqual({ done: false, value: { ok: true, value: null } })
  expect(f.sessionAppIcon).toHaveBeenCalledTimes(2)
  const released = f.frames.next()
  f.controller.abort()
  expect(await released).toEqual({ done: true, value: undefined })
  // A released stream no longer answers a refresh.
  f.resource.refresh()
  expect(f.sessionAppIcon).toHaveBeenCalledTimes(2)
})

it('reads once more after a refresh that arrives during a read', async () => {
  const f = stream()
  const pending = Promise.withResolvers<RemoteResult<string | null>>()
  f.sessionAppIcon.mockReturnValueOnce(pending.promise)
  const first = f.frames.next()
  await vi.waitFor(() => { expect(f.sessionAppIcon).toHaveBeenCalledOnce() })
  f.resource.refresh()
  pending.resolve({ ok: false, error: new RemoteError('gateway/internal', 'offline', {}) })
  expect(await first).toMatchObject({ value: { ok: false } })
  expect(await f.frames.next()).toEqual({ done: false, value: { ok: true, value: ICON } })
})

it('ends without a frame when it is released during a read', async () => {
  const f = stream()
  const pending = Promise.withResolvers<RemoteResult<string | null>>()
  f.sessionAppIcon.mockReturnValueOnce(pending.promise)
  const first = f.frames.next()
  await vi.waitFor(() => { expect(f.sessionAppIcon).toHaveBeenCalledOnce() })
  f.controller.abort()
  pending.resolve({ ok: true, value: ICON })
  expect(await first).toEqual({ done: true, value: undefined })
})

it('opens nothing for a stream that is already released', async () => {
  const f = stream()
  f.controller.abort()
  expect(await f.frames.next()).toEqual({ done: true, value: undefined })
  expect(f.sessionAppIcon).not.toHaveBeenCalled()
})

it.each([
  ['a typed error', new RemoteError('gateway/internal', 'offline', {}), 'offline'],
  ['another error', new Error('disconnected'), 'Could not load the application icon: Error: disconnected'],
])('yields a read that throws %s as a failure', async (_label, thrown, message) => {
  const f = stream()
  f.sessionAppIcon.mockRejectedValueOnce(thrown)
  expect(await f.frames.next()).toMatchObject({ value: { ok: false, error: { code: 'gateway/internal', message } } })
})

it.each([
  'dsh-resource://cua-app-icon/session',
  `dsh-resource://cua-app-icon/session/${NOTES}/extra`,
  `dsh-resource://cua-app-icon//${NOTES}`,
  `dsh-resource://other/session/${NOTES}`,
  `dsh-resource://cua-app-icon/%E0%A4%A/${NOTES}`,
])('refuses the malformed address %s', async (address) => {
  const f = stream(address)
  expect(await f.frames.next()).toMatchObject({ value: { ok: false, error: { code: 'gateway/bad-request' } } })
  expect(await f.frames.next()).toEqual({ done: true, value: undefined })
  expect(f.sessionAppIcon).not.toHaveBeenCalled()
})
