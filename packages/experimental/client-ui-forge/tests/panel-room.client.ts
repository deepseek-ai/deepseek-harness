/** The width the review page's tab panel measures in jsdom, which lays nothing out, for the browser-side review page tests. */

import { act } from '@testing-library/react'
import { vi } from 'vitest'
import css from '../src/client/review-page/ReviewPage.module.css'

/** The measured tab panel, as a test sets and changes it. */
export interface PanelRoom {
  /**
   * Give the tab panel a new width and report it to the observers that watch the panel.
   * @param width - the panel's width in pixels.
   */
  readonly resize: (width: number) => void
  /** The observers that watch a tab panel now. */
  readonly watching: () => number
}

/** The panel's height in pixels, which no test varies. */
const HEIGHT = 600

/**
 * Make every tab panel of the review page measure a given width, and collect the resize observers that watch one. Call
 * it before rendering; `vi.restoreAllMocks()` and `vi.unstubAllGlobals()` undo it.
 * @param width - the panel's first width in pixels; 1000, wide enough to dock the status column, by default.
 * @returns the handle that resizes the panel.
 */
export function stubPanelRoom(width = 1000): PanelRoom {
  let current = width
  const watchers = new Map<ResizeObserver, { readonly callback: ResizeObserverCallback; readonly target: Element }>()
  const isPanel = (element: Element): boolean => element.matches(`.${css.panel}`)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return isPanel(this) ? new DOMRect(0, 0, current, HEIGHT) : new DOMRect()
  })
  const NativeObserver = ResizeObserver
  vi.stubGlobal('ResizeObserver', class extends NativeObserver {
    private readonly callback: ResizeObserverCallback

    constructor(callback: ResizeObserverCallback) {
      super(callback)
      this.callback = callback
    }

    override observe(target: Element, options?: ResizeObserverOptions): void {
      if (isPanel(target)) watchers.set(this, { callback: this.callback, target })
      else super.observe(target, options)
    }

    override disconnect(): void {
      watchers.delete(this)
      super.disconnect()
    }
  })
  return {
    resize: (next) => {
      current = next
      const box = [{ inlineSize: next, blockSize: HEIGHT }]
      act(() => {
        for (const [observer, { callback, target }] of watchers) {
          const contentRect = new DOMRectReadOnly(0, 0, next, HEIGHT)
          const sizes = { borderBoxSize: box, contentBoxSize: box, devicePixelContentBoxSize: box }
          const entry: ResizeObserverEntry = { target, contentRect, ...sizes }
          callback([entry], observer)
        }
      })
    },
    watching: () => watchers.size,
  }
}
