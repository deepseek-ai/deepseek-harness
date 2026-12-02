/** Portaled child menu presentation; interaction state belongs to useMenuSubmenu. */
import { useCallback } from 'react'
import type { CSSProperties, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import { menuHoverAllowed, type useMenuSubmenu } from './useMenuSubmenu.ts'
import { menuIconColumns, MenuRow, renderMenuDecoration } from './MenuRow.tsx'
import { IconChevronLeftOutlineRegular } from './icons/index.tsx'
import type { MenuItem } from './Menu.tsx'
import { MenuSurface } from './MenuSurface.tsx'
import css from './Menu.module.css'

/** Name the parent card anchor, and hide the child card until its layout is known. */
function anchors(submenu: ReturnType<typeof useMenuSubmenu>, hidden: boolean): CSSProperties & Record<`--dsh-submenu-${string}`, string> {
  return { '--dsh-submenu-parent': submenu.parentAnchor, ...hidden ? { visibility: 'hidden' } : {} }
}

/** One child entry row, with its own click handler bound to that entry's id. */
function SubmenuEntryRow({ item, reserveIcon, onSelect }: {
  readonly item: MenuItem
  readonly reserveIcon: boolean
  readonly onSelect: ((id: string) => void) | undefined
}) {
  const select = useCallback((): void => { onSelect?.(item.id) }, [item.id, onSelect])
  return (
    <MenuRow icon={item.icon} reserveIcon={reserveIcon} disabled={item.disabled}
      danger={item.danger} shortcut={item.shortcut} onClick={select}>{item.label}</MenuRow>
  )
}

/** Render one child list with a non-selecting back row in single-page placement.
 * @param props - active entry, submenu operations, and shared row presentation options.
 * @returns a body portal that preserves child DOM identity across placement changes.
 */
export function SubmenuPanel({ entry, submenu, compact, dense, contextual, backLabel, onSelect, onClose, afterSelection }: {
  entry: NonNullable<ReturnType<typeof useMenuSubmenu>['entry']>
  submenu: ReturnType<typeof useMenuSubmenu>
  compact: boolean
  dense: boolean
  contextual: boolean
  backLabel: ReactNode
  onSelect: ((id: string) => void) | undefined
  onClose: () => void
  afterSelection: () => void
}) {
  const columns = menuIconColumns(entry.submenu, contextual)
  const onPanelPointerLeave = useCallback((event: ReactPointerEvent<HTMLDivElement>): void => {
    if (menuHoverAllowed(event)) submenu.leave()
  }, [submenu])
  const onPanelContextMenu = useCallback((event: ReactMouseEvent<HTMLDivElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    onClose()
  }, [onClose])
  const onPanelClick = useCallback((event: ReactMouseEvent<HTMLDivElement>): void => {
    event.stopPropagation()
    afterSelection()
  }, [afterSelection])
  return createPortal(<MenuSurface ref={submenu.panelRef} compact={compact}
    className={clsx(css.submenu, css.scrollable, dense && css.denseList, compact && css.compactList)}
    style={anchors(submenu, submenu.hidden)}
    data-submenu-layout={submenu.measured ? submenu.page ? 'page' : 'side' : undefined}
    data-contextual={contextual ? '' : undefined} role="menu" onPointerEnter={submenu.cancelClose}
    onPointerLeave={onPanelPointerLeave}
    onContextMenu={contextual ? onPanelContextMenu : undefined}
    onClick={onPanelClick}>
    {submenu.page && <>
      <MenuRow data-menu-back="" icon={<IconChevronLeftOutlineRegular className={css.check} />}
        onClick={submenu.returnToParent}>{backLabel}</MenuRow>
      <div className={css.separator} role="separator" />
    </>}
    <div className={css.viewport} role="presentation">
      {entry.submenu.map(sub => 'type' in sub ? renderMenuDecoration(sub)
        : <SubmenuEntryRow key={sub.id} item={sub} reserveIcon={columns.has(sub)} onSelect={onSelect} />)}
    </div>
  </MenuSurface>, document.body)
}
