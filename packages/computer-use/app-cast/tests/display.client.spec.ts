// @vitest-environment jsdom
/** A panel's frame element attaches the capture's receive channel and reports failures that end the display. */
import { expect, it, vi } from 'vitest'
import { brandNumber, brandString } from '@deepseek-ai/dsh-brand'
import type { FrameConnectionId, FrameRxId } from '@deepseek-ai/dsh-frame-forwarding/types'
import type { FrameRx, FrameRxEvent } from '@deepseek-ai/dsh-frame-forwarding/client'
import { frameAttacher } from '../src/client/display.ts'
import type { AppCastMedia } from '../src/types.ts'

const media: AppCastMedia = { rx: brandString<FrameRxId>('rx-1') }

function fixture() {
  const listeners: Array<(event: FrameRxEvent) => void> = []
  const failures: Array<(error: Error) => void> = []
  const unmount = vi.fn<() => void>()
  const unsubscribe = vi.fn<() => void>()
  const end = Promise.withResolvers<'closed'>()
  const rx = {
    closed: end.promise,
    onEvent: vi.fn((listener: (event: FrameRxEvent) => void) => { listeners.push(listener); return unsubscribe }),
    mount: vi.fn((_element: HTMLElement, failure: (error: Error) => void): (() => void) => { failures.push(failure); return unmount }),
    close: vi.fn(async () => {}),
  }
  const connect = vi.fn(() => rx as Partial<FrameRx> as FrameRx)
  const report = vi.fn()
  const failed = vi.fn()
  const attach = frameAttacher({ connect, discardReason: vi.fn() }, report)
  return {
    rx, connect, report, failed, unmount, unsubscribe,
    end: async () => { end.resolve('closed'); await end.promise },
    attach: () => attach(document.createElement('div'), media, failed),
    emit: (event: FrameRxEvent) => { for (const listener of listeners) listener(event) },
    fail: (error: Error) => { for (const failure of failures) failure(error) },
  }
}

it('routes channel failures and releases the receiver when the Host ends the capture', async () => {
  const f = fixture()
  const element = document.createElement('div')
  const detach = frameAttacher({ connect: f.connect, discardReason: vi.fn() }, f.report)(element, media, f.failed)
  expect(f.connect).toHaveBeenCalledWith(media.rx)
  expect(f.rx.mount.mock.calls[0]?.[0]).toBe(element)
  f.emit({ kind: 'error', connectionId: brandNumber<FrameConnectionId>(1), source: 'producer', error: 'frame dropped' })
  f.emit({ kind: 'content', submittedGeneration: 1 })
  expect(f.report).toHaveBeenCalledWith('frame dropped')
  expect(f.failed).not.toHaveBeenCalled()
  f.emit({ kind: 'failure', error: 'channel lost' })
  f.fail(new Error('GPU lost'))
  expect(f.failed.mock.calls).toEqual([['channel lost'], ['GPU lost']])
  detach()
  expect(f.unmount).toHaveBeenCalledOnce()
  expect(f.unsubscribe).toHaveBeenCalledOnce()
  expect(f.rx.close).not.toHaveBeenCalled()
  await f.end()
  expect(f.rx.close).toHaveBeenCalledOnce()
})

it('remounts a hidden preview on its original receive channel', async () => {
  const f = fixture()
  f.attach()()
  f.attach()()
  expect(f.connect).toHaveBeenCalledOnce()
  expect(f.unmount).toHaveBeenCalledTimes(2)
  await f.end()
  expect(f.rx.close).toHaveBeenCalledOnce()
})

it('reports a mount that throws and still releases the channel', async () => {
  const f = fixture()
  f.rx.mount.mockImplementationOnce(() => { throw new Error('busy') })
  f.attach()()
  f.rx.mount.mockImplementationOnce(() => { throw 'no element' })
  f.attach()()
  expect(f.failed.mock.calls).toEqual([['busy'], ['no element']])
  expect(f.unmount).not.toHaveBeenCalled()
  expect(f.unsubscribe).toHaveBeenCalledTimes(2)
  await f.end()
  expect(f.rx.close).toHaveBeenCalledOnce()
})

it('reports a channel that fails to close', async () => {
  const f = fixture()
  const error = new Error('close failed')
  f.rx.close.mockRejectedValueOnce(error)
  f.attach()()
  await f.end()
  await vi.waitFor(() => { expect(f.report).toHaveBeenCalledWith(error) })
})
