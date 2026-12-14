/** Companion launches over scripted control connections. */
import { PassThrough, Writable } from 'node:stream'
import type { NativeChannel, NativeChannelFactory } from '@deepseek-ai/dsh-cua/native-client'
import { expect, it, vi } from 'vitest'
import { createCompanionLauncher } from '../src/companions.ts'

const config = {
  helperPath: '/fixture/helper', cwd: '/fixture', axTimeoutMs: 321, timeoutMs: 1000, connectTimeoutMs: 1000, screenshotTimeoutMs: 1000,
  maxRequestBytes: 4096, maxResponseBytes: 4096, graceMs: 50, textEventIntervalMs: 0.5, maxClickHoldMs: 5000,
}
const socket = '/tmp/companion.sock'

/** Control connections whose helper replies to each request through `reply`; `closeFailure` fails every connection close. */
function fixture(reply: (frame: { id: string; method: string; params: unknown }) => unknown,
  closeFailure?: Error, draining?: Promise<undefined>) {
  const frames: { id: string; method: string; params: unknown }[] = []
  const channels: { closed: boolean }[] = []
  const createChannel: NativeChannelFactory = () => {
    const stdout = new PassThrough()
    const state = { closed: false }
    const closed = Promise.withResolvers<undefined>()
    const stdin = new Writable({ write(chunk, _encoding, callback) {
      const frame = JSON.parse(String(chunk)) as { id: string; method: string; params: unknown }
      frames.push(frame)
      const result = reply(frame)
      if (result instanceof Error) stdout.write(JSON.stringify({ id: frame.id, error: { code: 'COMPANION_REJECTED', message: result.message } }) + '\n')
      else stdout.write(JSON.stringify({ id: frame.id, result }) + '\n')
      callback()
    } })
    const channel: NativeChannel = { stdin, stdout, done: closed.promise, close: () => { state.closed = true; closed.resolve(undefined) },
      waitForClose: () => closeFailure ? Promise.reject(closeFailure) : draining ?? closed.promise }
    channels.push(state)
    return channel
  }
  const report = vi.fn()
  const launcher = createCompanionLauncher({ subprocess: { spawn: vi.fn() } }, config, createChannel, { warn: report })
  return { launcher, frames, channels, report }
}

it('starts a companion over a connection of its own and holds it until the signal aborts', async () => {
  const f = fixture(() => ({ ready: true }))
  const hold = new AbortController()
  await expect(f.launcher.startCompanion('app-cast', socket, hold.signal)).resolves.toBeUndefined()
  expect(f.frames.map(({ method, params }) => ({ method, params }))).toEqual([{ method: 'startCompanion', params: { kind: 'app-cast', socket } }])
  expect(f.channels).toEqual([{ closed: false }])
  hold.abort()
  await vi.waitFor(() => { expect(f.channels).toEqual([{ closed: true }]) })
  expect(f.report).not.toHaveBeenCalled()
})

it('rejects a refused start with the helper failure and closes its connection', async () => {
  const f = fixture(() => new Error('Companion executable is not signed by this application\'s team'))
  const failure = await f.launcher.startCompanion('app-cast', socket, new AbortController().signal).then(() => undefined, (error: unknown) => error)
  expect(failure).toMatchObject({ code: 'COMPANION_REJECTED' })
  expect(failure).toBeInstanceOf(Error)
  expect((failure as Error).message).toContain('Companion executable is not signed by this application\'s team')
  expect(f.channels).toEqual([{ closed: true }])
})

it('rejects an invalid helper reply and an aborted start before any connection opens', async () => {
  const f = fixture(() => ({ pid: 4242 }))
  await expect(f.launcher.startCompanion('app-cast', socket, new AbortController().signal)).rejects.toThrow()
  expect(f.channels).toEqual([{ closed: true }])
  const aborted = AbortSignal.abort(new Error('viewer left'))
  await expect(f.launcher.startCompanion('app-cast', socket, aborted)).rejects.toThrow('viewer left')
  expect(f.channels).toHaveLength(1)
})

it('disposal closes the connections of companions still running', async () => {
  const f = fixture(() => ({ ready: true }))
  const holds = [new AbortController(), new AbortController()]
  await Promise.all(holds.map(hold => f.launcher.startCompanion('app-cast', socket, hold.signal)))
  expect(f.channels).toEqual([{ closed: false }, { closed: false }])
  await f.launcher.dispose()
  expect(f.channels).toEqual([{ closed: true }, { closed: true }])
  // A later abort finds nothing left to release.
  holds[0]!.abort()
  expect(f.report).not.toHaveBeenCalled()
})

it('reports a connection that fails to close instead of failing the companion', async () => {
  const closeFailure = new Error('Native connection did not finish cleanup')
  const f = fixture(() => ({ ready: true }), closeFailure)
  const hold = new AbortController()
  await expect(f.launcher.startCompanion('app-cast', socket, hold.signal)).resolves.toBeUndefined()
  hold.abort()
  await vi.waitFor(() => { expect(f.report).toHaveBeenCalledWith(closeFailure) })
})

it('unloading waits for a control connection already closing after an abort', async () => {
  const drain = Promise.withResolvers<undefined>()
  const f = fixture(() => ({ ready: true }), undefined, drain.promise)
  const hold = new AbortController()
  await f.launcher.startCompanion('app-cast', socket, hold.signal)
  hold.abort()
  let disposed = false
  const done = f.launcher.dispose().then(() => { disposed = true })
  await vi.waitFor(() => { expect(f.channels[0]?.closed).toBe(true) })
  expect(disposed).toBe(false)
  drain.resolve(undefined)
  await done
})

it('rejects late starts while the provider drains and after it unloads', async () => {
  const drain = Promise.withResolvers<undefined>()
  const f = fixture(() => ({ ready: true }), undefined, drain.promise)
  const signal = new AbortController().signal
  await f.launcher.startCompanion('app-cast', socket, signal)
  const disposed = f.launcher.dispose()
  try {
    await expect(f.launcher.startCompanion('app-cast', socket, signal)).rejects.toMatchObject({ code: 'NATIVE_CLOSED' })
  } finally {
    drain.resolve(undefined)
    await disposed
  }
  await expect(f.launcher.startCompanion('app-cast', socket, signal)).rejects.toMatchObject({ code: 'NATIVE_CLOSED' })
  expect(f.channels).toEqual([{ closed: true }])
  expect(f.frames).toHaveLength(1)
})
