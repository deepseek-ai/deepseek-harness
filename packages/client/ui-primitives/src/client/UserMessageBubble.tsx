/** Shared user-message background, typography, content inset, and optional line fitting. */
import type { ComponentPropsWithoutRef } from 'react'
import clsx from 'clsx'
import css from './UserMessageBubble.module.css'

/** Native div attributes for user-authored message content. */
export interface UserMessageBubbleProps extends ComponentPropsWithoutRef<'div'> {
  /**
   * Shrink the bubble to its widest rendered line without changing where lines wrap.
   * Omit it for content that sizes itself, such as JSON blocks or single-line previews.
   */
  fit?: boolean | undefined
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

/**
 * Keep one bubble fitted to its widest line for as long as its line block is mounted.
 * Each ResizeObserver delivery measures and applies in the same frame, before paint, so no frame shows a
 * stale fit. A content change re-observes the block, which schedules one more delivery after the next
 * layout instead of forcing layout from script. The fit writes only the block's translation, which is
 * paint-only and restyles one element.
 * @param block - The line block that draws the bubble surface at its original wrapping width.
 * @returns Stops observing and removes the fit.
 */
function fitLines(block: HTMLDivElement): () => void {
  const range = document.createRange()
  let gap = 0
  const resize = new ResizeObserver((entries) => {
    for (const { contentRect: { x: inset, width } } of entries) {
      // A zero width is a hidden bubble; it has no lines to fit.
      if (width === 0) continue
      const right = contentRight(block, range)
      const used = right - block.getBoundingClientRect().left - inset
      const next = Number.isFinite(right) ? Math.max(0, Math.floor(width - used)) : 0
      if (next === gap) continue
      gap = next
      block.style.transform = gap > 0 ? `translateX(${String(gap)}px)` : ''
    }
  })
  const mutations = new MutationObserver(() => {
    resize.unobserve(block)
    resize.observe(block)
  })
  resize.observe(block)
  mutations.observe(block, { childList: true, subtree: true, characterData: true })
  return () => {
    resize.disconnect()
    mutations.disconnect()
    block.style.transform = ''
  }
}

/**
 * Render user-style message content without row placement or actions.
 * Text fragments and atomic inline boxes such as chips set the widest line of a fitted bubble; block
 * boxes do not.
 * @param props - Native div attributes, the caller-owned content, and whether to fit the widest line.
 * @returns A theme-aware message surface that wraps its content.
 */
export function UserMessageBubble({ className, fit = false, children, ...props }: UserMessageBubbleProps) {
  if (!fit) return <div {...props} className={clsx(css.bubble, className)}>{children}</div>
  return (
    <div {...props} className={clsx(css.bubble, css.fitted, className)}>
      <div className={css.lines} ref={fitLines}>{children}</div>
    </div>
  )
}
