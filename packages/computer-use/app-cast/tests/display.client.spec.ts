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
  const rx = {
    onEvent: vi.fn((listener: (event: FrameRxEvent) => void) => { listeners.push(listener); return unsubscribe }),
    mount: vi.fn((_element: HTMLElement, failure: (error: Error) => void): (() => void) => { failures.push(failure); return unmount }),
    close: vi.fn(async () => {}),
  }
  const connect = vi.fn(() => rx as Partial<FrameRx> as FrameRx)
  const report = vi.fn()
  const failed = vi.fn()
  const discardReason = vi.fn()
  const attach = frameAttacher({ connect, discardReason }, report)
  return {
    rx, connect, report, failed, unmount, unsubscribe, discardReason,
    attach: () => attach(document.createElement('div'), media, failed),
    emit: (event: FrameRxEvent) => { for (const listener of listeners) listener(event) },
    fail: (error: Error) => { for (const failure of failures) failure(error) },
  }
}

it('mounts the channel in the element, routes its failures and closes it on detach', () => {
  const f = fixture()
  const element = document.createElement('div')
  const display = frameAttacher({ connect: f.connect, discardReason: vi.fn() }, f.report)(element, media, f.failed)
  expect(f.connect).toHaveBeenCalledWith(media.rx)
  expect(f.rx.mount.mock.calls[0]?.[0]).toBe(element)
  f.emit({ kind: 'error', connectionId: brandNumber<FrameConnectionId>(1), source: 'producer', error: 'frame dropped' })
  f.emit({ kind: 'content', submittedGeneration: 1 })
  expect(f.report).toHaveBeenCalledWith('frame dropped')
  expect(f.failed).not.toHaveBeenCalled()
  f.emit({ kind: 'failure', error: 'channel lost' })
  f.fail(new Error('GPU lost'))
  expect(f.failed.mock.calls).toEqual([['channel lost'], ['GPU lost']])
  display.detach()
  expect(f.unmount).toHaveBeenCalledOnce()
  expect(f.unsubscribe).toHaveBeenCalledOnce()
  expect(f.rx.close).toHaveBeenCalledOnce()
})

it('reports a mount that throws and still releases the channel', () => {
  const f = fixture()
  f.rx.mount.mockImplementationOnce(() => { throw new Error('busy') })
  f.attach().detach()
  f.rx.mount.mockImplementationOnce(() => { throw 'no element' })
  f.attach().detach()
  expect(f.failed.mock.calls).toEqual([['busy'], ['no element']])
  expect(f.unmount).not.toHaveBeenCalled()
  expect(f.unsubscribe).toHaveBeenCalledTimes(2)
  expect(f.rx.close).toHaveBeenCalledTimes(2)
})

it('reports a channel that fails to close', async () => {
  const f = fixture()
  const error = new Error('close failed')
  f.rx.close.mockRejectedValueOnce(error)
  f.attach().detach()
  await vi.waitFor(() => { expect(f.report).toHaveBeenCalledWith(error) })
})

it('draws transparent cursor frames at the video viewport and detaches the two consumers separately', async () => {
  const f = fixture()
  const display = f.attach()
  const drawImage = vi.fn(), clearRect = vi.fn()
  const canvas = document.createElement('canvas')
  const context = { drawImage, clearRect, globalCompositeOperation: 'source-over' }
  Object.defineProperty(canvas, 'getContext', { value: () => context })
  const stop = vi.fn()
  const consume = vi.fn<FrameRx['consume']>(() => stop)
  const setViewport = vi.fn<FrameRx['setViewport']>(async () => {})
  const close = vi.fn(async () => {})
  const rx = { consume, setViewport, close } as Partial<FrameRx> as FrameRx
  f.connect.mockReturnValue(rx)
  const detach = display.overlay(canvas, media)
  f.emit({ kind: 'content', submittedGeneration: 1 })
  const viewport = { width: 640, height: 480, version: 1, visible: true, deviceScaleFactor: 2 }
  f.emit({ kind: 'viewport', viewport })
  expect(setViewport).toHaveBeenCalledWith(viewport)
  const metadata = { rx: media.rx, connectionId: brandNumber<FrameConnectionId>(1), requestId: 'stream', generation: 1,
    frameId: 1, revision: 1, width: 640, height: 480 }
  const image = { displayWidth: 640, displayHeight: 480 } as VideoFrame
  const [present] = consume.mock.calls[0]!
  const tile = { displayWidth: 64, displayHeight: 48 } as VideoFrame
  await present({ image: tile, metadata: { ...metadata, width: 64, height: 48, crop: [320, 120, 640, 480] } })
  expect([canvas.width, canvas.height]).toEqual([64, 48])
  expect([canvas.style.left, canvas.style.top, canvas.style.width, canvas.style.height]).toEqual(['50%', '25%', '10%', '10%'])
  expect(drawImage).toHaveBeenCalledWith(tile, 0, 0)
  for (let i = 0; i < 2; i++) await present({ image, metadata })
  expect([canvas.style.left, canvas.style.top, canvas.style.width, canvas.style.height]).toEqual(['0%', '0%', '100%', '100%'])
  expect([canvas.width, canvas.height, context.globalCompositeOperation]).toEqual([640, 480, 'copy'])
  expect(drawImage).toHaveBeenCalledWith(image, 0, 0)
  setViewport.mockRejectedValueOnce(new Error('lost'))
  f.emit({ kind: 'viewport', viewport: { ...viewport, version: 2 } })
  await vi.waitFor(() => { expect(clearRect).toHaveBeenCalledOnce() })
  setViewport.mockImplementationOnce(() => { throw new Error('closed') })
  f.emit({ kind: 'viewport', viewport: { ...viewport, version: 3 } })
  f.discardReason.mockReturnValueOnce('cancelled')
  setViewport.mockRejectedValueOnce(new Error('withdrawn'))
  f.emit({ kind: 'viewport', viewport: { ...viewport, version: 4 } })
  await vi.waitFor(() => { expect(f.discardReason).toHaveBeenCalledTimes(2) })
  expect(clearRect).toHaveBeenCalledTimes(2)
  expect(f.failed).not.toHaveBeenCalled()
  detach()
  expect(stop).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
  expect(f.unmount).not.toHaveBeenCalled()
  display.detach()
})

it('a missing cursor canvas or a failed cursor consumer leaves the document mounted', () => {
  const f = fixture()
  const display = f.attach()
  const canvas = document.createElement('canvas')
  const getContext = vi.fn().mockReturnValueOnce(null).mockReturnValue({ clearRect: vi.fn() })
  Object.defineProperty(canvas, 'getContext', { value: getContext })
  display.overlay(canvas, media)()
  display.overlay(canvas, media)()
  f.connect.mockImplementationOnce(() => { throw new Error('closed') })
  display.overlay(canvas, media)()
  expect(f.report).toHaveBeenCalledTimes(3)
  expect(f.failed).not.toHaveBeenCalled()
  display.detach()
})
