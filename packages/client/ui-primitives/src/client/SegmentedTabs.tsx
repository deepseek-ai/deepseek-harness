import { useCallback } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import clsx from 'clsx'
import { Pill } from './Pill.tsx'
import css from './SegmentedTabs.module.css'

/** A tab links its localized label to a caller-owned panel. */
export interface SegmentedTab<Value extends string = string> {
  value: Value
  label: ReactNode
  id: string
  panelId: string
}

/** One tab button; its own component keeps the click and key handlers stable. */
function SegmentedTabButton<Value extends string>({ item, index, value, onSelect, onKeyDown }: {
  readonly item: SegmentedTab<Value>
  readonly index: number
  readonly value: Value
  readonly onSelect: (value: Value) => void
  readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>, index: number) => void
}) {
  const select = useCallback((): void => { onSelect(item.value) }, [item.value, onSelect])
  const keydown = useCallback((event: KeyboardEvent<HTMLButtonElement>): void => { onKeyDown(event, index) }, [index, onKeyDown])
  return (
    <Pill
      id={item.id}
      role="tab"
      className={css.tab}
      aria-selected={value === item.value}
      aria-controls={item.panelId}
      tabIndex={value === item.value ? 0 : -1}
      onClick={select}
      onKeyDown={keydown}
    >
      {item.label}
    </Pill>
  )
}

/**
 * Render equal-width, controlled tabs with a sliding selection indicator.
 * @param props.items - non-empty ordered tabs with unique values and DOM ids.
 * @param props.value - selected value, which must belong to items.
 * @param props.onChange - selection requested by click, Left/Right, or Home/End.
 * Keyboard selection also moves focus; only the selected tab is a tab stop.
 * @param props.label - localized accessible name for the tab list.
 * @param props.className - layout placement; panels remain caller-owned.
 * @param props.size - `sm` draws 30px tabs with a 2px inset (34px tall); the default `md` draws 34px tabs with a 4px inset (42px tall).
 * @returns the tab list, without its panels.
 */
export function SegmentedTabs<Value extends string>({ items, value, onChange, label, className, size = 'md' }: {
  items: readonly [SegmentedTab<Value>, ...SegmentedTab<Value>[]]
  value: Value
  onChange: (value: Value) => void
  label: string
  className?: string | undefined
  size?: 'sm' | 'md' | undefined
}): ReactNode {
  const selectedIndex = items.findIndex(item => item.value === value)

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    let next: number
    switch (event.key) {
      case 'ArrowLeft': next = (index + items.length - 1) % items.length; break
      case 'ArrowRight': next = (index + 1) % items.length; break
      case 'Home': next = 0; break
      case 'End': next = items.length - 1; break
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
    const tablist = event.currentTarget.parentElement
    const nextItem = items[next]
    /* v8 ignore next -- the event comes from a mounted direct child and next is bounded by non-empty items. */
    if (tablist === null || nextItem === undefined) return
    tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]').item(next).focus()
    onChange(nextItem.value)
  }, [items, onChange])

  return (
    <div
      role="tablist"
      data-size={size}
      aria-label={label}
      className={clsx(css.tabs, className)}
      style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
    >
      <span
        className={css.indicator}
        aria-hidden="true"
        style={{ width: `calc((100% - 2 * var(--segmented-tabs-inset)) / ${items.length})`, transform: `translateX(${selectedIndex * 100}%)` }}
      />
      {items.map((item, index) => (
        <SegmentedTabButton key={item.value} item={item} index={index} value={value} onSelect={onChange} onKeyDown={onKeyDown} />
      ))}
    </div>
  )
}
