/**
 * Presents a Session's popupSelect options. Focus search automatically only on desktop. Keyboard dismissal
 * returns focus to the composer while outside clicks keep their target's focus.
 * @see [Kinds and decorations](../../README.md#kinds-and-decorations)
 */
import { MenuGroup, MenuSurface, observeStickyMenuGroups } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Fragment, useCallback, useEffect, useMemo, useRef } from 'react'
import { useSyncExternalStore } from 'react'
import clsx from 'clsx'
import { IconCheckOutlineRegular, isMobileDevice, RiskConfirmation, useAnchoredMaxHeight } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { filterOptions } from './popup.ts'
import type { SelectOption } from '@deepseek-ai/dsh-client-commands/client'
import { groupOptions } from './option-groups.ts'
import type { PopupSelectController } from './popup.ts'
import css from './PopupSelectView.module.css'

/** Design cap on the card height (same MenuDropdown family as the slash menu). */
const MAX_HEIGHT = 320

/** Injected business face of the popupSelect overlay entry. */
export interface PopupSelectInjected {
  /** The session's shell controller (state store + verbs; the view never touches the open-context type). */
  popup: PopupSelectController
}

/** Full shell props: injected face + the locale seat. */
export type PopupSelectViewProps = PopupSelectInjected & PropsLocale<'command'>

/**
 * Render the popupSelect shell overlay entry.
 * @param props - injected face: the session's shell controller; `t` rides the standard locale seat.
 * @returns the select card while open; null while closed.
 */
export function PopupSelectView({ popup, t }: PopupSelectViewProps) {
  const state = useSyncExternalStore(
    fn => popup.state.subscribe(fn),
    () => popup.state.getSnapshot(),
  )
  const cardRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const rows = useMemo(() => filterOptions(state.options, state.search),
    [state.options, state.search])
  const groups = useMemo(() => groupOptions(rows), [rows])
  useEffect(() => {
    const viewport = viewportRef.current
    if (viewport === null) return
    return observeStickyMenuGroups(viewport)
  }, [state.open, state.status, state.confirming, groups])
  // The card is bottom-anchored above the composer; clamp the design cap to
  // the space above it, re-measured on every store update.
  const maxHeight = useAnchoredMaxHeight(cardRef, MAX_HEIGHT, state)
  const active = state.open ? state.active : null

  // The search input keeps focus while arrows move a virtual highlight, so
  // the browser never scrolls the active row into view — do it here.
  useEffect(() => {
    if (active === null) return
    cardRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active, rows, state.confirming])

  // Any outside pointer interaction dismisses —
  // capture phase so a click landing anywhere else (textarea included)
  // closes the shell before its own handlers run; that click's target then
  // takes focus naturally, so no focusComposer here.
  useEffect(() => {
    if (!state.open || state.confirming !== null) return
    const onPointerDown = (ev: PointerEvent): void => {
      if (cardRef.current !== null && cardRef.current.contains(ev.target as Node)) return
      popup.dismiss()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => { document.removeEventListener('pointerdown', onPointerDown, true) }
  }, [state.open, state.confirming, popup])

  // Focus the search input after it mounts (separate effect so the ref is populated).
  useEffect(() => {
    if (!state.open || state.confirming !== null) return
    if (isMobileDevice()) return
    searchRef.current?.focus()
  }, [state.open, state.confirming])

  const onKeyDown = useCallback((ev: React.KeyboardEvent<HTMLDivElement>): void => {
    // ArrowLeft/ArrowRight fall through on purpose: the search input keeps
    // its native caret movement.
    switch (ev.key) {
      case 'ArrowDown':
        ev.preventDefault()
        popup.move(1)
        return
      case 'ArrowUp':
        ev.preventDefault()
        popup.move(-1)
        return
      case 'Enter':
        ev.preventDefault()
        void popup.select(state.active)
        return
      // Tab settles like Enter and Shift+Tab dismisses like Escape, so the
      // card's keys mean what they mean in the composer. Both must be consumed:
      // the shell HOLDS focus, and native traversal would leave an open card
      // whose search input lost focus.
      case 'Tab':
        // With nothing to settle — still loading, failed, or filtered empty —
        // the keystroke stays the browser's, which is how the error strip's
        // retry button remains reachable.
        if (!ev.shiftKey && (state.status !== 'ready' || rows.length === 0)) return
        ev.preventDefault()
        if (ev.shiftKey) popup.dismiss({ focusComposer: true })
        else void popup.select(state.active)
        return
      case 'Escape':
        ev.preventDefault()
        popup.dismiss({ focusComposer: true })
        return
      default:
    }
  }, [popup, rows.length, state.active, state.status])
  const acknowledgeRisk = useCallback((value: boolean) => { popup.acknowledge(value) }, [popup])
  const cancelRisk = useCallback(() => { popup.cancelConfirmation() }, [popup])
  const confirmRisk = useCallback(() => { void popup.confirm() }, [popup])

  if (!state.open) return null

  const confirmation = state.confirming?.confirmation
  const emptyLabel = state.searchLabels === null
    ? t('status.empty')
    : state.options.length === 0 ? state.searchLabels.empty : state.searchLabels.noResults

  const renderOption = (option: SelectOption, index: number) => (
    <div
      key={option.id}
      role="option"
      aria-selected={index === state.active}
      aria-label={option.badge === undefined ? undefined : `${option.label} ${option.badge}`}
      className={clsx(css.row, index === state.active && css.rowActive)}
      onClick={() => { void popup.select(index) }}
      onMouseEnter={() => { popup.highlight(index) }}
    >
      <span className={css.label}>
        <span className={css.labelText}>{option.label}</span>
        {option.badge !== undefined && <sup className={css.badge}>{option.badge}</sup>}
      </span>
      {option.detail !== undefined && <span className={css.detail}>{option.detail}</span>}
      {option.active === true && <span className={css.check}><IconCheckOutlineRegular /></span>}
    </div>
  )
  let optionIndex = 0
  return (
    <>
      {state.confirming === null && (
        <MenuSurface
          ref={cardRef}
          className={css.card}
          style={{ maxHeight }}
          aria-label={t('overlay.aria', { command: String(state.command) })}
          onKeyDown={onKeyDown}
        >
          <input
            ref={searchRef}
            className={css.search}
            type="text"
            placeholder={state.searchLabels?.placeholder ?? t('search.placeholder')}
            aria-label={t('search.aria')}
            value={state.search}
            readOnly={state.submitting}
            onChange={(ev) => { popup.setSearch(ev.currentTarget.value) }}
          />
          {state.error !== null && (
            <div className={css.error} role="alert">
              <span className={css.errorText}>{state.error}</span>
              {state.status === 'failed' && (
                <button type="button" className={css.retry} onClick={() => { popup.retry() }}>{t('retry')}</button>
              )}
            </div>
          )}
          {state.status === 'pending' && <div className={css.status}>{t('status.loading')}</div>}
          {state.submitting && <div className={css.status}>{t('status.applying')}</div>}
          {state.status === 'ready' && rows.length === 0 && <div className={css.status}>{emptyLabel}</div>}
          {state.status === 'ready' && (
            <div ref={viewportRef} role="listbox" aria-label={t('listbox.aria', { command: String(state.command) })} className={css.viewport}>
              {groups.map(({ group, rows: groupRows }) => group === undefined
                ? <Fragment key="ungrouped">{groupRows.map(option => renderOption(option, optionIndex++))}</Fragment>
                : <MenuGroup key={`group:${group.name}`} label={group.label}>
                  {groupRows.map(option => renderOption(option, optionIndex++))}
                </MenuGroup>)}
            </div>
          )}
        </MenuSurface>
      )}
      {confirmation !== undefined && (
        <RiskConfirmation
          open
          title={confirmation.title}
          description={confirmation.description}
          detail={confirmation.detail === undefined
            ? undefined
            : {
              label: confirmation.detail.label,
              value: confirmation.detail.value,
              action: { label: confirmation.detail.action.label, onAction: () => { popup.runConfirmationAction() } },
            }}
          note={confirmation.note}
          remember={confirmation.remember === undefined
            ? undefined
            : { label: confirmation.remember.label, checked: state.remembered, onChange: (value) => { popup.remember(value) } }}
          acknowledgeLabel={confirmation.acknowledgeLabel}
          cancelLabel={confirmation.cancelLabel}
          closeLabel={t('close')}
          confirmLabel={confirmation.confirmLabel}
          acknowledged={state.acknowledged}
          onAcknowledgedChange={acknowledgeRisk}
          onCancel={cancelRisk}
          onConfirm={confirmRisk}
        />
      )}
    </>
  )
}
