/** The size the review page's tab panel measures in jsdom, which lays nothing out, for the browser-side review page tests. */

import { act } from '@testing-library/react'
import { vi } from 'vitest'
import css from '../src/client/review-page/ReviewPage.module.css'

/** The measured tab panel, as a test sets and changes it. */
export interface PanelRoom {
  /**
   * Give the tab panel a new size and report it to the observers that watch the panel.
   * @param width - the panel's width in pixels.
   * @param height - the panel's height in pixels; 600 by default.
   */
  readonly resize: (width: number, height?: number) => void
  /** The observers that watch a tab panel now. */
  readonly watching: () => number
}

/**
 * Make every tab panel of the review page measure a given size, and collect the resize observers that watch one. Call
 * it before rendering; `vi.restoreAllMocks()` and `vi.unstubAllGlobals()` undo it.
 * @param width - the panel's first width in pixels; 1000, wide enough to dock the status column, by default.
 * @returns the handle that resizes the panel.
 */
export function stubPanelRoom(width = 1000): PanelRoom {
  let size = { width, height: 600 }
  const watchers = new Map<ResizeObserver, ResizeObserverCallback>()
  const isPanel = (element: Element): boolean => element.matches(`.${css.panel}`)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return isPanel(this) ? new DOMRect(0, 0, size.width, size.height) : new DOMRect()
  })
  const NativeObserver = ResizeObserver
  vi.stubGlobal('ResizeObserver', class extends NativeObserver {
    private readonly callback: ResizeObserverCallback

    constructor(callback: ResizeObserverCallback) {
      super(callback)
      this.callback = callback
    }

    override observe(target: Element, options?: ResizeObserverOptions): void {
      if (isPanel(target)) watchers.set(this, this.callback)
      else super.observe(target, options)
    }

    override disconnect(): void {
      watchers.delete(this)
      super.disconnect()
    }
  })
  return {
    resize: (next, height = 600) => {
      size = { width: next, height }
      act(() => { for (const [observer, callback] of watchers) callback([], observer) })
    },
    watching: () => watchers.size,
  }
}
