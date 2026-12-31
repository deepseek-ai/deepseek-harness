import { memo, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import clsx from 'clsx'
import { IconChevronDownOutlineRegular, IconChevronUpOutlineRegular } from './icons/index.tsx'
import { TextShimmer } from './TextShimmer.tsx'
import { DisclosureAccessory, DisclosureAccessoryProvider, useHasDisclosureAccessory } from './DisclosureAccessory.tsx'
import css from './DisclosureRow.module.css'

/** Shared 24px process row: tertiary text and icons, secondary on hover. */
export interface DisclosureRowProps {
  icon: ReactNode
  title: string
  open: boolean
  expandable: boolean
  onToggle: () => void
  /** Animate the complete header while its owning operation is running. */
  running?: boolean | undefined
  /**
   * Makes the title row the disclosure target; with an accessory, it shrinks to its content width.
   * Under an enclosing `DisclosureAccessoryProvider` it also ends at its content, and a click on the
   * blank part of the header line is part of the title row's pointer target: it toggles the row and
   * shows the row's hover state, including the hover rules of the row's caller. A row that does not
   * toggle on click shows its hover state only over the title row's content.
   */
  expandOnRowClick?: boolean | undefined
  /** Replaces the collapsed icon with a chevron while the row is hovered. */
  previewChevron?: boolean | undefined
  /** Keeps `collapsedContent` inline while open. */
  keepContentWhenOpen?: boolean | undefined
  collapsedContent?: ReactNode
  /**
   * Independent content beside the title, outside the disclosure target and shimmer. Content from an
   * enclosing `DisclosureAccessoryProvider` sits between the title row and this accessory.
   */
  headerAccessory?: ReactNode
  children?: ReactNode
  className?: string | undefined
  rowClassName?: string | undefined
  /** Sizing class for the header text area, beside the leading icon. */
  contentClassName?: string | undefined
  /** Layout class shared by the header text and its decorative copy. */
  contentLayoutClassName?: string | undefined
  leadingClassName?: string | undefined
  chevronClassName?: string | undefined
  titleClassName?: string | undefined
}

/**
 * Render one disclosure header and its controlled expanded content.
 * An open row that is not expandable keeps its icon in place of the chevron and offers no toggle.
 * Shallow prop comparison requires stable callbacks and React nodes to skip unchanged renders.
 * @param props - Visual content, controlled state, and interaction policy.
 * @returns the disclosure row.
 */
export const DisclosureRow = memo(function DisclosureRow({
  icon,
  title,
  open,
  expandable,
  onToggle,
  running = false,
  expandOnRowClick = false,
  previewChevron = expandable,
  keepContentWhenOpen = false,
  collapsedContent,
  headerAccessory,
  children,
  className,
  rowClassName,
  contentClassName,
  contentLayoutClassName,
  leadingClassName,
  chevronClassName,
  titleClassName,
}: DisclosureRowProps) {
  const hasScopedAccessory = useHasDisclosureAccessory()
  const rowExpands = expandable && expandOnRowClick
  // Scoped accessory content ends the title row at its content. The row's stylesheet extends its
  // pointer target over the blank part of the header line, so the row toggles and shows its hover
  // state from the same places with and without that content.
  const blankExpands = hasScopedAccessory && rowExpands
  const toggleFromLeading = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    onToggle()
  }
  const toggleFromRow = (event: MouseEvent<HTMLDivElement>) => {
    const selection = event.currentTarget.ownerDocument.getSelection()
    if (event.detail > 0 && selection?.isCollapsed === false && event.currentTarget.contains(selection.anchorNode)) return
    onToggle()
  }
  const toggleFromKeyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!rowExpands || (event.key !== 'Enter' && event.key !== ' ')) return
    event.preventDefault()
    onToggle()
  }
  const collapsedLeading = previewChevron
    ? (
      <>
        <span className={css.iconIdle}>{icon}</span>
        <IconChevronDownOutlineRegular className={clsx(chevronClassName, css.chevronHover)} />
      </>
    )
    : icon
  const leading = open && expandable
    ? <IconChevronUpOutlineRegular className={chevronClassName} />
    : collapsedLeading

  return (
    <div className={clsx(css.root, className)} data-open={open || undefined}>
      <div
        className={css.header}
        data-disclosure-header
        data-has-accessory={!!headerAccessory || hasScopedAccessory || undefined}
        data-blank-expands={blankExpands || undefined}
      >
        <div
          className={clsx(css.row, rowClassName)}
          data-disclosure-row
          data-expandable={rowExpands || undefined}
          role={rowExpands ? 'button' : undefined}
          tabIndex={rowExpands ? 0 : undefined}
          aria-expanded={rowExpands ? open : undefined}
          onClick={rowExpands ? toggleFromRow : undefined}
          onKeyDown={rowExpands ? toggleFromKeyboard : undefined}
        >
          {expandable && !rowExpands ? (
            <button
              type="button"
              className={clsx(css.leading, leadingClassName)}
              aria-label={title}
              aria-expanded={open}
              onClick={toggleFromLeading}
            >
              {leading}
            </button>
          ) : (
            <span className={clsx(css.leading, leadingClassName)}>
              {leading}
            </span>
          )}
          <TextShimmer active={running} className={contentClassName} contentClassName={contentLayoutClassName}>
            <TextShimmer className={clsx(css.title, titleClassName)}>{title}</TextShimmer>
            {(keepContentWhenOpen || !open) && collapsedContent}
          </TextShimmer>
        </div>
        <DisclosureAccessory />
        {headerAccessory}
      </div>
      {open && <DisclosureAccessoryProvider accessory={null}>{children}</DisclosureAccessoryProvider>}
    </div>
  )
})
