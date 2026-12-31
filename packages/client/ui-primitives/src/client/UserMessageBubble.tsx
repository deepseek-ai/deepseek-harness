/** Shared user-message background, typography, content inset, and optional line fitting. */
import { createContext, useContext, useState, type ComponentPropsWithoutRef, type PropsWithChildren, type ReactNode } from 'react'
import clsx from 'clsx'
import { UserTextFormat } from './user-text.tsx'
import css from './UserMessageBubble.module.css'

const MAX_SPLIT_TEXT_LENGTH = 12_000

/** Native div attributes for user-authored message content. */
export interface UserMessageBubbleProps extends ComponentPropsWithoutRef<'div'> {
  /**
   * Fit the widest line, preserving indentation. Long text runs include trailing spaces in their width.
   * Omit it for content that sizes itself, such as JSON blocks or single-line previews.
   */
  fit?: boolean | undefined
}

// Pre-line drops spaces at soft wraps. Only whitespace that it would collapse needs its own box.
function fittedText(text: string): ReactNode {
  if (text.length > MAX_SPLIT_TEXT_LENGTH) return <span className={css.unsplit}>{text}</span>
  const parts: ReactNode[] = []
  let start = 0
  for (const match of text.matchAll(/[ \t]{2,}|\t|^ | $/gm)) {
    parts.push(text.slice(start, match.index), <span key={match.index} className={css.spaces}>{match[0]}</span>)
    start = match.index + match[0].length
  }
  if (start === 0) return text
  parts.push(text.slice(start))
  return parts
}

function isAtomicInline(element: Element): boolean {
  return !(element instanceof HTMLElement) || element instanceof HTMLImageElement
    || getComputedStyle(element).display.startsWith('inline-')
}

// A range spanning the whole block would include full-width block boxes and text clipped inside chips.
function contentRight(parent: Element, range: Range): number {
  let right = Number.NEGATIVE_INFINITY
  for (const child of parent.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      range.selectNodeContents(child)
      const rect = range.getBoundingClientRect()
      if (rect.width > 0) right = Math.max(right, rect.right)
    } else if (child instanceof Element) {
      if (child.className === css.spaces) continue
      const edge = isAtomicInline(child) ? child.getBoundingClientRect().right : contentRight(child, range)
      right = Math.max(right, edge)
    }
  }
  return right
}

function measureGap({ target, contentRect: { x, width } }: ResizeObserverEntry, range: Range): number {
  if (width === 0) return 0
  const right = contentRight(target, range)
  if (!Number.isFinite(right)) return 0
  const contentLeft = target.getBoundingClientRect().left + x
  return Math.max(0, contentLeft + width - right)
}

function observeFonts(refit: () => void) {
  const { body } = document
  const fonts = 'fonts' in document ? document.fonts : undefined
  const family = (role: 'text' | 'code') => body.style.getPropertyValue(`--dsh-font-family-${role}`)
  let text = family('text')
  let code = family('code')
  const theme = new MutationObserver(() => {
    const nextText = family('text')
    const nextCode = family('code')
    if (text === nextText && code === nextCode) return
    text = nextText
    code = nextCode
    refit()
  })
  theme.observe(body, { attributeFilter: ['style'] })
  fonts?.addEventListener('loadingdone', refit)
  return () => {
    theme.disconnect()
    fonts?.removeEventListener('loadingdone', refit)
  }
}

function createFitter() {
  const gaps = new Map<Element, number>()
  const range = document.createRange()
  const resize = new ResizeObserver((entries) => {
    // A transform write can force the next geometry read to recalculate styles.
    const changes: [HTMLElement, number][] = []
    for (const entry of entries) {
      const gap = measureGap(entry, range)
      if (gap !== gaps.get(entry.target)) changes.push([entry.target as HTMLElement, gap])
    }
    for (const [block, gap] of changes) {
      gaps.set(block, gap)
      block.style.transform = gap > 0 ? `translateX(${String(gap)}px)` : ''
    }
  })

  // Font and content changes can move a line ending without resizing the block.
  const refit = (block: Element) => {
    resize.unobserve(block)
    resize.observe(block)
  }
  const refitAll = () => {
    for (const block of gaps.keys()) refit(block)
  }
  let stopFonts: () => void

  return (block: HTMLDivElement) => {
    if (gaps.size === 0) stopFonts = observeFonts(refitAll)
    gaps.set(block, 0)
    resize.observe(block)
    const content = new MutationObserver(() => { refit(block) })
    content.observe(block, { childList: true, subtree: true, characterData: true })
    return () => {
      content.disconnect()
      resize.unobserve(block)
      gaps.delete(block)
      block.style.transform = ''
      if (gaps.size === 0) stopFonts()
    }
  }
}

const FitLines = createContext((block: HTMLDivElement) => createFitter()(block))

/**
 * Render user-style message content without row placement or actions.
 * Text fragments and atomic inline boxes such as chips set the widest line of a fitted bubble.
 * @param props - Native div attributes, the caller-owned content, and whether to fit the widest line.
 * @returns A theme-aware message surface that wraps its content.
 */
export function UserMessageBubble({ className, fit = false, children, ...props }: UserMessageBubbleProps) {
  const fitLines = useContext(FitLines)
  if (!fit) return <div {...props} className={clsx(css.bubble, className)}>{children}</div>
  return (
    <div {...props} className={clsx(css.bubble, css.fitted, className)}>
      <div className={css.lines} ref={fitLines}>
        <UserTextFormat value={fittedText}>
          {typeof children === 'string' ? fittedText(children) : children}
        </UserTextFormat>
      </div>
    </div>
  )
}

/**
 * Measure all resized bubbles in a list before applying their translations in the same frame.
 * @param props - Content sharing one observer.
 * @returns The list without an extra DOM element.
 */
UserMessageBubble.Group = function UserMessageBubbleGroup({ children }: PropsWithChildren) {
  const [fitLines] = useState(createFitter)
  return <FitLines value={fitLines}>{children}</FitLines>
}
