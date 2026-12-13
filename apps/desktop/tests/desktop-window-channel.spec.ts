/**
 * Main answers Host desktop-window control over the Host IPC channel, refuses invalid requests, and fails a Host that
 * sends a malformed envelope.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DesktopHostProcess } from '../src/host-process.ts'
import { createDesktopWindowChannel, parseDesktopWindowHostRequest, type DesktopWindowHandlers } from '../src/desktop-window.ts'

const roots: string[] = []
const hosts: DesktopHostProcess[] = []

afterEach(async () => {
  await Promise.all(hosts.splice(0).map(host => host.stop()))
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function hostWith(source: string, handlers: DesktopWindowHandlers, onFailure?: (error: Error) => void) {
  const runtime = mkdtempSync(join(tmpdir(), 'dsh-desktop-window-channel-'))
  roots.push(runtime)
  const packageRoot = join(runtime, 'node_modules', '@deepseek-ai', 'dsh-desktop-host')
  mkdirSync(join(packageRoot, 'lib'), { recursive: true })
  writeFileSync(join(packageRoot, 'package.json'), '{"name":"@deepseek-ai/dsh-desktop-host","type":"module"}\n')
  writeFileSync(join(packageRoot, 'lib', 'index.js'), source)
  const host = new DesktopHostProcess(process.execPath, runtime, runtime, {
    onFailure, channels: [createDesktopWindowChannel(handlers)],
  })
  hosts.push(host)
  return host
}

it('routes valid window control to Main and refuses invalid or teardown requests', async () => {
  let focused = false
  const isFocused = vi.fn(() => focused)
  const focus = vi.fn(() => {
    if (focused) throw new Error('already focused')
    focused = true
  })
  const handlers: DesktopWindowHandlers = { isFocused, focus }
  const host = hostWith(`
    process.send({ type: 'starting', runId: 'c254ab28-97c9-4382-95e6-2db9c66f98c8' })
    process.once('message', authentication => {
      if (authentication.type !== 'desktop-auth') throw new Error('expected authentication')
      process.send({ type: 'desktop-window', requestId: 1, request: { op: 'is-focused' } })
      process.send({ type: 'desktop-window', requestId: 2, request: { op: 'focus' } })
      process.send({ type: 'desktop-window', requestId: 3, request: { op: 'is-focused' } })
      process.send({ type: 'desktop-window', requestId: 4, request: { op: 'focus' } })
      process.send({ type: 'desktop-window', requestId: 5, request: { op: 'unknown' } })
      const replies = new Map()
      process.on('message', message => {
        if (message.type === 'desktop-window') {
          replies.set(message.requestId, message)
          if (replies.size < 5) return
          if (replies.get(1).value !== false || replies.get(2).value !== null || replies.get(3).value !== true) process.exit(9)
          if (replies.get(4).error !== 'already focused' || typeof replies.get(5).error !== 'string') process.exit(8)
          process.send({ type: 'ready', url: 'http://127.0.0.1:3080/' })
        }
        if (message.type === 'shutdown') {
          process.send({ type: 'desktop-window', requestId: 6, request: { op: 'focus' } })
          process.on('message', late => {
            if (late.requestId !== 6 || late.error !== 'Desktop window control is unavailable') process.exit(10)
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

it.each([
  "{ type: 'desktop-window', requestId: -1, request: { op: 'focus' } }",
  "{ type: 'desktop-window', requestId: 1.5, request: { op: 'focus' } }",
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

it('handles non-Error handler failures, disconnected children, and reply send errors', () => {
  const fail = vi.fn()
  const send = vi.fn((_message: unknown, callback?: (error: Error | null) => void) => {
    callback?.(new Error('ipc send failed'))
    return false
  })
  const channel = createDesktopWindowChannel({
    isFocused: () => { throw 'string-failure' },
    focus: () => undefined,
  })
  const receive = channel.attach({ connected: true, send, kill: vi.fn() }, { fail, stopping: () => false })
  expect(receive({ type: 'desktop-window', requestId: 1, request: { op: 'is-focused' } })).toBe(true)
  expect(send).toHaveBeenCalledWith(
    { type: 'desktop-window', requestId: 1, error: 'string-failure' },
    expect.any(Function),
  )
  expect(fail).toHaveBeenCalledWith(new Error('ipc send failed'))

  const disconnectedSend = vi.fn()
  const disconnected = channel.attach({ connected: false, send: disconnectedSend, kill: vi.fn() }, { fail: vi.fn(), stopping: () => false })
  expect(disconnected({ type: 'desktop-window', requestId: 2, request: { op: 'focus' } })).toBe(true)
  expect(disconnectedSend).not.toHaveBeenCalled()
})

describe('request validation', () => {
  it('accepts only is-focused and focus operations', () => {
    expect(parseDesktopWindowHostRequest({ op: 'is-focused' })).toEqual({ op: 'is-focused' })
    expect(parseDesktopWindowHostRequest({ op: 'focus' })).toEqual({ op: 'focus' })
    for (const invalid of [{ op: 'focus', extra: true }, { op: 'is-focused', extra: 1 }, { op: 'other' }, null, 'focus']) {
      expect(() => parseDesktopWindowHostRequest(invalid)).toThrow()
    }
  })
})
