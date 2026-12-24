/** Shared user-message background, typography, content inset, and optional line fitting. */
import { useCallback, type ComponentPropsWithoutRef } from 'react'
import clsx from 'clsx'
import css from './UserMessageBubble.module.css'

/** Owner-scoped observer that shrinks fitted bubbles to their widest rendered line. */
export interface BubbleLineFitter {
  /**
   * Start fitting one bubble's line block.
   * @param block - The block that wraps the bubble content at its original wrapping width.
   * @returns Stops observing the block.
   */
  observe(block: HTMLElement): () => void
  /** Stop observing every block. */
  dispose(): void
}

/** Native div attributes for user-authored message content. */
export interface UserMessageBubbleProps extends ComponentPropsWithoutRef<'div'> {
  /**
   * Shrink the bubble to its widest rendered line without changing where lines wrap.
   * Omit it for content that sizes itself, such as JSON blocks or single-line previews.
   */
  lineFitter?: BubbleLineFitter | undefined
}

function isAtomicInline(element: Element): boolean {
  if (!(element instanceof HTMLElement)) return true
  const display = getComputedStyle(element).display
  return display.startsWith('inline-') || element instanceof HTMLImageElement
}

function contentRight(node: Node, range: Range): number {
  if (node.nodeType === Node.TEXT_NODE) {
    range.selectNodeContents(node)
    let right = Number.NEGATIVE_INFINITY
    for (const rect of range.getClientRects()) if (rect.width > 0) right = Math.max(right, rect.right)
    return right
  }
  if (!(node instanceof Element)) return Number.NEGATIVE_INFINITY
  if (isAtomicInline(node)) return node.getBoundingClientRect().right
  let right = Number.NEGATIVE_INFINITY
  for (const child of node.childNodes) right = Math.max(right, contentRight(child, range))
  return right
}

function applyGap(block: HTMLElement, gap: number): void {
  const bubble = block.parentElement
  if (bubble === null) return
  bubble.style.clipPath = gap > 0 ? `inset(0 0 0 ${String(gap)}px round var(--user-bubble-radius))` : ''
  block.style.transform = gap > 0 ? `translateX(${String(gap)}px)` : ''
}

/**
 * Create one fitter for one owner's bubbles.
 * Every ResizeObserver delivery measures and applies in the same frame, before paint, so no frame shows
 * a stale fit. The fit clips the bubble surface and translates its lines; both are paint-only, so a fit
 * never invalidates layout and never forces a later geometry read in the frame to lay out again. Text
 * fragments and atomic inline boxes such as chips set the widest line; block boxes do not.
 * @returns A fitter for one owner's bubbles; the owner disposes it with its lifetime.
 */
export function createBubbleLineFitter(): BubbleLineFitter {
  let observer: ResizeObserver | undefined
  let range: Range | undefined
  const gaps = new Map<HTMLElement, number>()
  const fit = (entries: ResizeObserverEntry[]): void => {
    range ??= document.createRange()
    const changed: [HTMLElement, number][] = []
    for (const { target, contentRect } of entries) {
      if (!(target instanceof HTMLElement)) continue
      const right = contentRight(target, range)
      const used = Number.isFinite(right) ? right - target.getBoundingClientRect().left : contentRect.width
      const gap = Math.max(0, Math.floor(contentRect.width - used))
      if (gaps.get(target) !== gap) changed.push([target, gap])
    }
    for (const [block, gap] of changed) {
      gaps.set(block, gap)
      applyGap(block, gap)
    }
  }
  return {
    observe(block) {
      observer ??= new ResizeObserver(fit)
      observer.observe(block)
      return () => {
        observer?.unobserve(block)
        gaps.delete(block)
        applyGap(block, 0)
      }
    },
    dispose() {
      observer?.disconnect()
      observer = undefined
      gaps.clear()
    },
  }
}

/**
 * Render user-style message content without row placement or actions.
 * @param props - Native div attributes, the caller-owned content, and an optional line fitter.
 * @returns A theme-aware message surface that wraps its content.
 */
export function UserMessageBubble({ className, lineFitter, children, ...props }: UserMessageBubbleProps) {
  const bindLines = useCallback((block: HTMLDivElement | null) => {
    if (block !== null && lineFitter !== undefined) return lineFitter.observe(block)
  }, [lineFitter])
  if (lineFitter === undefined) return <div {...props} className={clsx(css.bubble, className)}>{children}</div>
  return (
    <div {...props} className={clsx(css.bubble, css.fitted, className)}>
      <div className={css.lines} ref={bindLines}>{children}</div>
    </div>
  )
}
