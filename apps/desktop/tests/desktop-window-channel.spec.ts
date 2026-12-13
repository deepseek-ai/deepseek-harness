/**
 * Main answers Host desktop-window control over the Host IPC channel, suppresses expired or cancelled focus requests,
 * refuses invalid requests, and fails a Host that sends a malformed envelope.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DesktopHostProcess } from '../src/host-process.ts'
import {
  createDesktopWindowChannel,
  parseDesktopWindowHostRequest,
  type DesktopWindowChannelOptions,
  type DesktopWindowHandlers,
} from '../src/desktop-window.ts'

const roots: string[] = []
const hosts: DesktopHostProcess[] = []

afterEach(async () => {
  await Promise.all(hosts.splice(0).map(host => host.stop()))
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function hostWith(
  source: string,
  handlers: DesktopWindowHandlers,
  onFailure?: (error: Error) => void,
  options?: DesktopWindowChannelOptions,
) {
  const runtime = mkdtempSync(join(tmpdir(), 'dsh-desktop-window-channel-'))
  roots.push(runtime)
  const packageRoot = join(runtime, 'node_modules', '@deepseek-ai', 'dsh-desktop-host')
  mkdirSync(join(packageRoot, 'lib'), { recursive: true })
  writeFileSync(join(packageRoot, 'package.json'), '{"name":"@deepseek-ai/dsh-desktop-host","type":"module"}\n')
  writeFileSync(join(packageRoot, 'lib', 'index.js'), source)
  const host = new DesktopHostProcess(process.execPath, runtime, runtime, {
    onFailure, channels: [createDesktopWindowChannel(handlers, options)],
  })
  hosts.push(host)
  return host
}

it('routes valid window control to Main and refuses expired, invalid, or teardown requests', async () => {
  let focused = false
  const isFocused = vi.fn(() => focused)
  const focus = vi.fn(() => {
    if (focused) throw new Error('already focused')
    focused = true
  })
  const handlers: DesktopWindowHandlers = { isFocused, focus }
  const host = hostWith(`
    const future = Date.now() + 60_000
    process.send({ type: 'starting', runId: 'c254ab28-97c9-4382-95e6-2db9c66f98c8' })
    process.once('message', authentication => {
      if (authentication.type !== 'desktop-auth') throw new Error('expected authentication')
      process.send({ type: 'desktop-window', requestId: 1, request: { op: 'is-focused' } })
      process.send({ type: 'desktop-window', requestId: 2, request: { op: 'focus', expiresAt: future } })
      process.send({ type: 'desktop-window', requestId: 3, request: { op: 'focus', expiresAt: 1 } })
      process.send({ type: 'desktop-window', requestId: 4, request: { op: 'unknown' } })
      const replies = new Map()
      process.on('message', message => {
        if (message.type === 'desktop-window') {
          replies.set(message.requestId, message)
          if (replies.size === 4) {
            if (replies.get(1).value !== false || replies.get(2).value !== null) process.exit(9)
            if (replies.get(3).error !== 'Desktop window focus request expired' || typeof replies.get(4).error !== 'string') process.exit(8)
            process.send({ type: 'desktop-window', requestId: 5, request: { op: 'is-focused' } })
            process.send({ type: 'desktop-window', requestId: 6, request: { op: 'focus', expiresAt: future } })
            return
          }
          if (replies.size === 6) {
            if (replies.get(5).value !== true || replies.get(6).error !== 'already focused') process.exit(7)
            process.send({ type: 'ready', url: 'http://127.0.0.1:3080/' })
          }
        }
        if (message.type === 'shutdown') {
          process.send({ type: 'desktop-window', requestId: 7, request: { op: 'focus', expiresAt: future } })
          process.on('message', late => {
            if (late.requestId !== 7 || late.error !== 'Desktop window control is unavailable') process.exit(10)
            process.send({ type: 'shutdown-complete' }, () => process.disconnect())
          })
        }
      })
    })
  `, handlers)
  await host.start()
  expect(isFocused).toHaveBeenCalledTimes(2)
  expect(focus).toHaveBeenCalledTimes(2)
  await host.stop(true)
  expect(focus).toHaveBeenCalledTimes(2)
})

it('suppresses delayed focus delivery after expiry, cancellation, or teardown', () => {
  let clock = 10_000
  const scheduled: Array<{ run: () => void; cancelled: boolean }> = []
  const schedule = (run: () => void) => {
    const task = { run, cancelled: false }
    scheduled.push(task)
    return () => { task.cancelled = true }
  }
  const focus = vi.fn()
  const send = vi.fn((_message: unknown, callback?: (error: Error | null) => void) => {
    callback?.(null)
    return true
  })
  let stopping = false
  let connected = true
  const channel = createDesktopWindowChannel(
    { isFocused: () => false, focus },
    { now: () => clock, schedule },
  )
  const receive = channel.attach(
    { get connected() { return connected }, send, kill: vi.fn() },
    { fail: vi.fn(), stopping: () => stopping },
  )

  // Delayed delivery: valid when received, expired when the deferred handler finally runs.
  expect(receive({ type: 'desktop-window', requestId: 1, request: { op: 'focus', expiresAt: 12_000 } })).toBe(true)
  expect(scheduled).toHaveLength(1)
  clock = 12_001
  scheduled[0]!.run()
  expect(focus).not.toHaveBeenCalled()
  expect(send).toHaveBeenLastCalledWith(
    { type: 'desktop-window', requestId: 1, error: 'Desktop window focus request expired' },
    expect.any(Function),
  )

  // Cancellation arriving before the scheduled focus runs suppresses activation.
  clock = 10_000
  expect(receive({ type: 'desktop-window', requestId: 2, request: { op: 'focus', expiresAt: 12_000 } })).toBe(true)
  expect(receive({ type: 'desktop-window', requestId: 3, request: { op: 'cancel', targetRequestId: 2 } })).toBe(true)
  expect(scheduled[1]!.cancelled).toBe(true)
  expect(focus).not.toHaveBeenCalled()
  expect(send).toHaveBeenCalledWith(
    { type: 'desktop-window', requestId: 2, error: 'Desktop window focus request cancelled' },
    expect.any(Function),
  )
  expect(send).toHaveBeenLastCalledWith(
    { type: 'desktop-window', requestId: 3, value: null },
    expect.any(Function),
  )

  // Cancelling an already-settled request id is a clean no-op.
  expect(receive({ type: 'desktop-window', requestId: 4, request: { op: 'cancel', targetRequestId: 999 } })).toBe(true)
  expect(send).toHaveBeenLastCalledWith(
    { type: 'desktop-window', requestId: 4, value: null },
    expect.any(Function),
  )

  // Teardown beginning after scheduling suppresses activation when the deferred task runs.
  expect(receive({ type: 'desktop-window', requestId: 5, request: { op: 'focus', expiresAt: 12_000 } })).toBe(true)
  stopping = true
  scheduled[2]!.run()
  expect(focus).not.toHaveBeenCalled()
  expect(send).toHaveBeenLastCalledWith(
    { type: 'desktop-window', requestId: 5, error: 'Desktop window control is unavailable' },
    expect.any(Function),
  )

  // Host disconnect after scheduling also suppresses activation without sending a reply.
  stopping = false
  expect(receive({ type: 'desktop-window', requestId: 6, request: { op: 'focus', expiresAt: 12_000 } })).toBe(true)
  connected = false
  const callsBeforeDisconnect = send.mock.calls.length
  scheduled[3]!.run()
  expect(focus).not.toHaveBeenCalled()
  expect(send).toHaveBeenCalledTimes(callsBeforeDisconnect)
})

it.each([
  "{ type: 'desktop-window', requestId: -1, request: { op: 'focus', expiresAt: 1000 } }",
  "{ type: 'desktop-window', requestId: 1.5, request: { op: 'focus', expiresAt: 1000 } }",
  "{ type: 'desktop-window', requestId: 1 }",
])('fails and terminates a Host that sends the malformed envelope %s', async (envelope) => {
  const failure = vi.fn()
  const isFocused = vi.fn(() => false)
  const focus = vi.fn()
  const host = hostWith(`process.send(${envelope}); setInterval(() => {}, 1000)`, { isFocused, focus }, failure)
  await expect(host.start()).rejects.toThrow('dsh desktop host sent invalid desktop-window control')
  expect(failure).toHaveBeenCalledWith(new Error('dsh desktop host sent invalid desktop-window control'))
  expect(isFocused).not.toHaveBeenCalled()
  expect(focus).not.toHaveBeenCalled()
})

it('handles non-Error handler failures, disconnected children, default scheduler cancellation, and reply send errors', () => {
  const fail = vi.fn()
  const send = vi.fn((_message: unknown, callback?: (error: Error | null) => void) => {
    callback?.(new Error('ipc send failed'))
    return false
  })
  const channel = createDesktopWindowChannel({
    isFocused: () => { throw 'string-failure' },
    focus: () => { throw 'focus-string-failure' },
  })
  const receive = channel.attach({ connected: true, send, kill: vi.fn() }, { fail, stopping: () => false })
  expect(receive({ type: 'desktop-window', requestId: 1, request: { op: 'is-focused' } })).toBe(true)
  expect(send).toHaveBeenCalledWith(
    { type: 'desktop-window', requestId: 1, error: 'string-failure' },
    expect.any(Function),
  )
  expect(fail).toHaveBeenCalledWith(new Error('ipc send failed'))

  // Exercise the default setImmediate scheduler's cancellation handle directly.
  const quietSend = vi.fn()
  const cancellable = channel.attach({ connected: true, send: quietSend, kill: vi.fn() }, { fail: vi.fn(), stopping: () => false })
  expect(cancellable({ type: 'desktop-window', requestId: 2, request: { op: 'focus', expiresAt: Date.now() + 60_000 } })).toBe(true)
  expect(cancellable({ type: 'desktop-window', requestId: 3, request: { op: 'cancel', targetRequestId: 2 } })).toBe(true)

  const syncChannel = createDesktopWindowChannel(
    { isFocused: () => false, focus: () => { throw 'focus-string-failure' } },
    { schedule: (run) => { run(); return () => {} } },
  )
  const syncSend = vi.fn()
  const syncReceive = syncChannel.attach({ connected: true, send: syncSend, kill: vi.fn() }, { fail: vi.fn(), stopping: () => false })
  expect(syncReceive({ type: 'desktop-window', requestId: 4, request: { op: 'focus', expiresAt: Date.now() + 60_000 } })).toBe(true)
  expect(syncSend).toHaveBeenCalledWith(
    { type: 'desktop-window', requestId: 4, error: 'focus-string-failure' },
    expect.any(Function),
  )

  const disconnectedSend = vi.fn()
  const disconnected = channel.attach({ connected: false, send: disconnectedSend, kill: vi.fn() }, { fail: vi.fn(), stopping: () => false })
  expect(disconnected({ type: 'desktop-window', requestId: 5, request: { op: 'is-focused' } })).toBe(true)
  expect(disconnectedSend).not.toHaveBeenCalled()
})

describe('request validation', () => {
  it('accepts only is-focused, expiring focus, and cancel operations', () => {
    expect(parseDesktopWindowHostRequest({ op: 'is-focused' })).toEqual({ op: 'is-focused' })
    expect(parseDesktopWindowHostRequest({ op: 'focus', expiresAt: 1000 })).toEqual({ op: 'focus', expiresAt: 1000 })
    expect(parseDesktopWindowHostRequest({ op: 'cancel', targetRequestId: 7 })).toEqual({ op: 'cancel', targetRequestId: 7 })
    for (const invalid of [
      { op: 'focus' },
      { op: 'focus', expiresAt: 0 },
      { op: 'focus', expiresAt: 1.5 },
      { op: 'focus', expiresAt: 1000, extra: true },
      { op: 'cancel' },
      { op: 'cancel', targetRequestId: 0 },
      { op: 'cancel', targetRequestId: 1.5 },
      { op: 'is-focused', extra: 1 },
      { op: 'other' },
      null,
      'focus',
    ]) {
      expect(() => parseDesktopWindowHostRequest(invalid)).toThrow()
    }
  })
})
