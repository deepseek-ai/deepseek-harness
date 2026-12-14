/** The `cua-session-apps` provider streams live Session applications and reconnects after a refresh. */
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { CuaApplicationId, CuaSessionApp } from '../src/access-types.ts'
import { sessionAppsAddress, sessionAppsResource } from '../src/client/session-apps-resource.ts'

const SESSION = 'session/one' as SessionId
const APP: CuaSessionApp = {
  appId: 'a'.repeat(64) as CuaApplicationId,
  appName: 'Safari',
  lastUsedAt: 1000,
  status: 'running',
}

/** One open resource stream over a stubbed Host stream method. */
function stream(
  impl: (sessionId: SessionId, signal?: AbortSignal) => AsyncIterable<readonly CuaSessionApp[]>,
  address = sessionAppsAddress(SESSION),
) {
  const sessionApps = vi.fn(impl)
  const resource = sessionAppsResource({ sessionApps })
  const controller = new AbortController()
  const frames = resource.provider.open(address, { signal: controller.signal })[Symbol.asyncIterator]()
  onTestFinished(async () => { controller.abort(); await frames.return?.() })
  return { sessionApps, resource, controller, frames }
}

it('names one Session and streams its live application snapshots', async () => {
  expect(sessionAppsAddress(SESSION)).toBe('dsh-resource://cua-session-apps/session%2Fone')
  const second = Promise.withResolvers<readonly CuaSessionApp[]>()
  const f = stream(async function* (_sessionId, signal) {
    yield []
    const next = await second.promise
    if (!signal?.aborted) yield next
    await new Promise<void>((resolve) => { signal?.addEventListener('abort', () => { resolve() }, { once: true }) })
  })
  expect(await f.frames.next()).toEqual({ done: false, value: { ok: true, value: [] } })
  expect(f.sessionApps).toHaveBeenCalledExactlyOnceWith(SESSION, expect.any(AbortSignal))
  second.resolve([APP])
  expect(await f.frames.next()).toEqual({ done: false, value: { ok: true, value: [APP] } })
  const released = f.frames.next()
  f.controller.abort()
  expect(await released).toEqual({ done: true, value: undefined })
})

it('clears live applications on clean stream close and reopens on refresh', async () => {
  let attempt = 0
  const f = stream(async function* () {
    attempt += 1
    if (attempt === 1) yield [APP]
    else yield []
  })
  expect(await f.frames.next()).toEqual({ done: false, value: { ok: true, value: [APP] } })
  expect(await f.frames.next()).toEqual({ done: false, value: { ok: true, value: [] } })
  const reopened = f.frames.next()
  f.resource.refresh()
  expect(await reopened).toEqual({ done: false, value: { ok: true, value: [] } })
  expect(f.sessionApps).toHaveBeenCalledTimes(2)
})

it('reopens immediately when refresh arrives while a stream is open', async () => {
  let attempt = 0
  const f = stream(async function* (_sessionId, signal) {
    attempt += 1
    if (attempt === 1) {
      yield [APP]
      await new Promise<void>((resolve) => { signal?.addEventListener('abort', () => { resolve() }, { once: true }) })
      return
    }
    if (attempt === 2) {
      await new Promise<void>((_, reject) => {
        signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
      })
    }
    yield []
  })
  expect(await f.frames.next()).toEqual({ done: false, value: { ok: true, value: [APP] } })
  const second = f.frames.next()
  // First refresh exits cleanly via abort; second refresh exits via catch(abort) and reaches attempt 3.
  f.resource.refresh()
  await vi.waitFor(() => { expect(f.sessionApps).toHaveBeenCalledTimes(2) })
  f.resource.refresh()
  expect(await second).toEqual({ done: false, value: { ok: true, value: [] } })
  expect(f.sessionApps).toHaveBeenCalledTimes(3)
})

it.each([
  ['a typed error', new RemoteError('gateway/internal', 'offline', {}), 'offline'],
  ['another error', new Error('disconnected'), 'Could not load session applications: Error: disconnected'],
])('yields a stream failure for %s and recovers after refresh', async (_label, thrown, message) => {
  let failed = false
  const f = stream(async function* () {
    if (!failed) { failed = true; throw thrown }
    yield [APP]
  })
  expect(await f.frames.next()).toMatchObject({ value: { ok: false, error: { code: 'gateway/internal', message } } })
  const recovered = f.frames.next()
  f.resource.refresh()
  expect(await recovered).toEqual({ done: false, value: { ok: true, value: [APP] } })
})

it('ends without emitting when released mid-stream or on failure', async () => {
  const yielded = Promise.withResolvers<undefined>()
  const f1 = stream(async function* () {
    await yielded.promise
    yield [APP]
  })
  const p1 = f1.frames.next()
  f1.controller.abort()
  yielded.resolve(undefined)
  expect(await p1).toEqual({ done: true, value: undefined })

  const failed = Promise.withResolvers<undefined>()
  const f2 = stream(async function* () {
    await failed.promise
    throw new Error('late failure')
  })
  const p2 = f2.frames.next()
  f2.controller.abort()
  failed.resolve(undefined)
  expect(await p2).toEqual({ done: true, value: undefined })

  const closed = Promise.withResolvers<undefined>()
  const f3 = stream(async function* () {
    await closed.promise
  })
  const p3 = f3.frames.next()
  f3.controller.abort()
  closed.resolve(undefined)
  expect(await p3).toEqual({ done: true, value: undefined })
})

it('opens nothing for a stream that is already released', async () => {
  const f = stream(async function* () { yield [] })
  f.controller.abort()
  expect(await f.frames.next()).toEqual({ done: true, value: undefined })
  expect(f.sessionApps).not.toHaveBeenCalled()
})

it.each([
  'dsh-resource://cua-session-apps/',
  'dsh-resource://cua-session-apps/session/extra',
  'dsh-resource://other/session',
  'dsh-resource://cua-session-apps/%E0%A4%A',
])('refuses the malformed address %s', async (address) => {
  const f = stream(async function* () { yield [] }, address)
  expect(await f.frames.next()).toMatchObject({ value: { ok: false, error: { code: 'gateway/bad-request' } } })
  expect(await f.frames.next()).toEqual({ done: true, value: undefined })
  expect(f.sessionApps).not.toHaveBeenCalled()
})
