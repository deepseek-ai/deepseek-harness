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

/** Quiet period after the last width change before a resized bubble is measured again. */
const RESIZE_SETTLE_MS = 150

function setGap(block: HTMLElement, gap: number): void {
  const bubble = block.parentElement
  if (bubble === null) return
  const value = gap > 0 ? `${gap}px` : ''
  if (bubble.style.marginLeft === value) return
  bubble.style.marginLeft = value
  block.style.marginRight = gap > 0 ? `-${gap}px` : ''
}

/**
 * Create one fitter for one owner's bubbles.
 * A bubble is measured when it is first laid out. When its wrapping width later changes, as during a
 * column or Sidebar resize, the fitter removes the shrink at once so no line is clipped, and measures
 * again after the width has been stable for {@link RESIZE_SETTLE_MS}. Each measurement reads every
 * pending bubble's layout before writing any margins. Text fragments and atomic inline boxes such as
 * chips set the widest line; block boxes do not.
 * @returns A fitter for one owner's bubbles; the owner disposes it with its lifetime.
 */
export function createBubbleLineFitter(): BubbleLineFitter {
  let observer: ResizeObserver | undefined
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  const widths = new Map<HTMLElement, number>()
  const resized = new Set<HTMLElement>()

  const fit = (blocks: Iterable<HTMLElement>): void => {
    const range = document.createRange()
    const gaps = [...blocks].flatMap((block) => {
      if (!block.isConnected) return []
      const bounds = block.getBoundingClientRect()
      const right = contentRight(block, range)
      const used = Number.isFinite(right) ? right - bounds.left : bounds.width
      widths.set(block, bounds.width)
      return [{ block, gap: Math.max(0, Math.floor(bounds.width - used)) }]
    })
    for (const { block, gap } of gaps) setGap(block, gap)
  }

  const settle = (): void => {
    settleTimer = undefined
    const blocks = [...resized]
    resized.clear()
    fit(blocks)
  }

  return {
    observe(block) {
      observer ??= new ResizeObserver((entries) => {
        const first: HTMLElement[] = []
        for (const { target, contentRect } of entries) {
          if (!(target instanceof HTMLElement)) continue
          const width = widths.get(target)
          if (width === undefined) first.push(target)
          else if (Math.abs(width - contentRect.width) >= 0.5) {
            setGap(target, 0)
            resized.add(target)
          }
        }
        fit(first)
        if (resized.size === 0) return
        if (settleTimer !== undefined) clearTimeout(settleTimer)
        settleTimer = setTimeout(settle, RESIZE_SETTLE_MS)
      })
      observer.observe(block)
      return () => {
        observer?.unobserve(block)
        widths.delete(block)
        resized.delete(block)
        setGap(block, 0)
      }
    },
    dispose() {
      if (settleTimer !== undefined) clearTimeout(settleTimer)
      settleTimer = undefined
      observer?.disconnect()
      observer = undefined
      widths.clear()
      resized.clear()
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
      <div ref={bindLines}>{children}</div>
    </div>
  )
}
