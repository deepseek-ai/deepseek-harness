/** Attach a capture's receive channel to the element a preview panel draws it in. */
import type { FrameForwardingClient, FrameRx } from '@deepseek-ai/dsh-frame-forwarding/client'
import type { AppCastMedia } from '../types.ts'

/** The document mount owns its viewport. A cursor channel can leave without detaching the video. */
export interface Display {
  /** Subscribe a transparent canvas to the pointer stream and return its disposer. */
  cursor(canvas: HTMLCanvasElement, media: AppCastMedia): () => void
  /** Release the document mount and its channel. */
  detach(): void
}

/**
 * Connect a capture's receive channel and mount its frames in an element.
 * @param element Element the frames fill.
 * @param media Transport the capture's Host issued.
 * @param failed Receives the message of a failure that ends the display.
 * @returns Handle for the document video and any pointer stream it displays.
 */
export type AttachDisplay = (element: HTMLElement, media: AppCastMedia, failed: (message: string) => void) => Display

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Create the attach operation over the Desktop frame service. Frame errors that leave the display running go to
 * `report`; a failure that ends it goes to the caller's `failed`.
 * @param frames Renderer-side frame forwarding.
 * @param report Diagnostics sink for nonterminal frame errors and close failures.
 * @returns The attach operation.
 */
export function frameAttacher(frames: FrameForwardingClient, report: (error: unknown) => void): AttachDisplay {
  return (element, media, failed) => {
    const rx = frames.connect(media.rx)
    const unsubscribe = rx.onEvent((event) => {
      if (event.kind === 'failure') failed(event.error)
      else if (event.kind === 'error') report(event.error)
    })
    let unmount: (() => void) | undefined
    try {
      unmount = rx.mount(element, (error) => { failed(error.message) })
    } catch (error) { failed(messageOf(error)) }
    return {
      cursor: (canvas, pointer) => attachCursor(frames, rx, canvas, pointer, report),
      detach() {
        unmount?.()
        unsubscribe()
        void rx.close().catch(report)
      },
    }
  }
}

/** A Chromium video track flattens transparent pixels to black. Drawing the borrowed frame directly keeps alpha. */
function attachCursor(frames: FrameForwardingClient, document: FrameRx, canvas: HTMLCanvasElement,
  media: AppCastMedia, report: (error: unknown) => void): () => void {
  const context = canvas.getContext('2d', { alpha: true })
  if (!context) {
    report('Application cast could not create a transparent cursor canvas.')
    return () => {}
  }
  let cursor: FrameRx | undefined
  const failed = (error: unknown): void => {
    context.clearRect(0, 0, canvas.width, canvas.height)
    report(error)
  }
  let stop: (() => void) | undefined
  let unsubscribe: (() => void) | undefined
  try {
    const channel = cursor = frames.connect(media.rx)
    stop = channel.consume(({ image }) => {
      if (canvas.width !== image.displayWidth) canvas.width = image.displayWidth
      if (canvas.height !== image.displayHeight) canvas.height = image.displayHeight
      context.globalCompositeOperation = 'copy'
      context.drawImage(image, 0, 0)
    }, failed)
    unsubscribe = document.onEvent((event) => {
      if (event.kind !== 'viewport') return
      try {
        void channel.setViewport(event.viewport).catch((error: unknown) => {
          if (!frames.discardReason(error)) failed(error)
        })
      } catch (error) { failed(error) }
    })
  } catch (error) { failed(error) }
  return () => {
    unsubscribe?.()
    stop?.()
    void cursor?.close().catch(report)
  }
}
