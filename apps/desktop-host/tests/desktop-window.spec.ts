/**
 * The Desktop Host window control service queries and focuses the primary Desktop window over the child-process IPC
 * channel, honoring cancellation, deadlines, and disconnect cleanup.
 */
import { EventEmitter } from 'node:events'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesktopWindowHostMessage } from '../src/types.ts'
import * as plugin from '../src/desktop-window.ts'

const DESKTOP_WINDOW_MESSAGE = 'desktop-window'
const originalProcess = process
const send = vi.fn((_message: DesktopWindowHostMessage, callback: (error: Error | null) => void) => {
  callback(null)
  return true
})
let channel: { connected: boolean; send: typeof send | undefined }
let ctx: Context

beforeEach(() => {
  vi.clearAllMocks()
  channel = { connected: true, send }
  const events = new EventEmitter()
  vi.stubGlobal('process', new Proxy(originalProcess, {
    get(target, property, receiver) {
      if (property === 'on') return events.on.bind(events)
      if (property === 'off') return events.off.bind(events)
      if (property === 'emit') return events.emit.bind(events)
      if (property === 'send') return channel.send
      if (property === 'connected') return channel.connected
      const value: unknown = Reflect.get(target, property, receiver)
      return value
    },
  }))
  ctx = new Context()
})

afterEach(async () => {
  await ctx.fiber.dispose()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('desktop-window host service', () => {
  it('queries focus state and sends focus requests over the parent IPC channel', async () => {
    await ctx.plugin(plugin)
    const focused = ctx.desktopWindow.isFocused()
    expect(send).toHaveBeenCalledTimes(1)
    const first = send.mock.calls[0]?.[0]
    expect(first).toEqual({ type: DESKTOP_WINDOW_MESSAGE, requestId: 1, request: { op: 'is-focused' } })
    process.emit('message', { type: 'other', requestId: 1, value: true }, undefined)
    process.emit('message', { type: DESKTOP_WINDOW_MESSAGE, requestId: 99, value: true }, undefined)
    process.emit('message', { type: DESKTOP_WINDOW_MESSAGE, requestId: 1, value: false }, undefined)
    await expect(focused).resolves.toBe(false)

    const raised = ctx.desktopWindow.focus()
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1]?.[0]).toEqual({ type: DESKTOP_WINDOW_MESSAGE, requestId: 2, request: { op: 'focus' } })
    process.emit('message', { type: DESKTOP_WINDOW_MESSAGE, requestId: 2, value: null }, undefined)
    await expect(raised).resolves.toBeUndefined()
  })

  it('propagates Main errors and rejects non-boolean focus replies', async () => {
    await ctx.plugin(plugin)
    const badReply = ctx.desktopWindow.isFocused()
    process.emit('message', { type: DESKTOP_WINDOW_MESSAGE, requestId: 1, value: 'yes' }, undefined)
    await expect(badReply).rejects.toThrow('Invalid Desktop window focus reply')

    const failed = ctx.desktopWindow.focus()
    process.emit('message', { type: DESKTOP_WINDOW_MESSAGE, requestId: 2, error: 'Desktop window control is unavailable' }, undefined)
    await expect(failed).rejects.toThrow('Desktop window control is unavailable')
  })

  it('honors pre-aborted and in-flight AbortSignals and IPC send failures', async () => {
    await ctx.plugin(plugin)
    const aborted = new AbortController()
    aborted.abort(new Error('cancelled before send'))
    await expect(ctx.desktopWindow.focus(aborted.signal)).rejects.toThrow('cancelled before send')
    expect(send).not.toHaveBeenCalled()

    const inFlight = new AbortController()
    const pending = ctx.desktopWindow.isFocused(inFlight.signal)
    inFlight.abort('stop')
    await expect(pending).rejects.toThrow('Desktop window request aborted')

    const inFlightError = new AbortController()
    const pendingError = ctx.desktopWindow.focus(inFlightError.signal)
    inFlightError.abort(new Error('explicit abort'))
    await expect(pendingError).rejects.toThrow('explicit abort')

    send.mockImplementationOnce((_message, callback) => {
      callback(new Error('write failed'))
      return false
    })
    await expect(ctx.desktopWindow.focus()).rejects.toThrow('write failed')

    channel.connected = false
    await expect(ctx.desktopWindow.isFocused()).rejects.toThrow('Desktop window control is unavailable')
  })

  it('rejects pending and later requests on malformed replies, disconnect, disposal, or timeout', async () => {
    vi.useFakeTimers()
    await ctx.plugin(plugin)
    const timedOut = ctx.desktopWindow.focus()
    vi.advanceTimersByTime(5_000)
    await expect(timedOut).rejects.toThrow('Desktop window request timed out')

    const malformed = ctx.desktopWindow.isFocused()
    process.emit('message', { type: DESKTOP_WINDOW_MESSAGE, requestId: 1.5 }, undefined)
    await expect(malformed).rejects.toThrow('Desktop window control disconnected')
    await expect(ctx.desktopWindow.focus()).rejects.toThrow('Desktop window control disconnected')
  })

  it('closes on malformed error fields and parent disconnect', async () => {
    await ctx.plugin(plugin)
    const pending = ctx.desktopWindow.focus()
    process.emit('message', { type: DESKTOP_WINDOW_MESSAGE, requestId: 1, error: 123 }, undefined)
    await expect(pending).rejects.toThrow('Desktop window control disconnected')

    const secondCtx = new Context()
    await secondCtx.plugin(plugin)
    const waiting = secondCtx.desktopWindow.isFocused()
    process.emit('disconnect')
    await expect(waiting).rejects.toThrow('Desktop window control disconnected')
    await secondCtx.fiber.dispose()
  })
})
