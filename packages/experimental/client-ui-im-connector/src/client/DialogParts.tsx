/** Shared parts of the bot dialogs: the headless card chrome, footer buttons, fields, choice menus and cards. */
import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import {
  Button, IconChevronDownOutlineRegular, IconCloseOutlineRegular, IconLoadingOutlineRegular, Menu, Modal,
  type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { failureText, type Translate } from './copy.ts'
import css from './Dialog.module.css'

/**
 * Render a bot dialog: the sign-in dialog's header with its title and close button, an optional description, the
 * scrolling body and the footer actions. The body reserves its scrollbar's gutter and gives that width back from its
 * right padding, so its content ends at the close button and the footer whether or not it scrolls.
 * @param props.title - the dialog's heading and accessible name.
 * @param props.description - the sentence under the title.
 * @param props.closeLabel - accessible name of the close button.
 * @param props.onClose - close button, Escape and mask click.
 * @param props.footer - the footer buttons.
 * @param props.children - the body.
 * @returns the open dialog.
 */
export function DialogFrame({ title, description, closeLabel, onClose, footer, children }: {
  readonly title: string
  readonly description?: string | undefined
  readonly closeLabel: string
  readonly onClose: () => void
  readonly footer: ReactNode
  readonly children?: ReactNode
}) {
  const body = useRef<HTMLDivElement>(null)
  const hasBody = children !== undefined
  useLayoutEffect(() => {
    const scroll = body.current
    if (scroll === null) return
    const measure = (): void => { scroll.style.setProperty('--dialog-scrollbar-space', `${scroll.offsetWidth - scroll.clientWidth}px`) }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(scroll)
    return () => { observer.disconnect() }
  }, [hasBody])
  return (
    <Modal open headless title={title} onClose={onClose} className={css.dialog as string}>
      <div className={css.content}>
        <div className={css.header}>
          <h2 className={css.title}>{title}</h2>
          <button type="button" className={css.close} aria-label={closeLabel} onClick={onClose}>
            <IconCloseOutlineRegular size={14} />
          </button>
        </div>
        {description === undefined ? null : <p className={css.description}>{description}</p>}
      </div>
      {hasBody ? <div ref={body} className={css.body}>{children}</div> : null}
      <div className={css.actions}>{footer}</div>
    </Modal>
  )
}

/**
 * The footer's secondary action, outlined.
 * @param props.onClick - the action.
 * @param props.disabled - whether the action is unavailable.
 * @param props.children - the label.
 * @returns the button.
 */
export function SecondaryButton({ onClick, disabled = false, children }: {
  readonly onClick: () => void
  readonly disabled?: boolean
  readonly children: ReactNode
}) {
  return <Button variant="outline" className={css.secondaryButton} disabled={disabled} onClick={onClick}>{children}</Button>
}

/**
 * The footer's primary action; while `busy` it shows the spinner in place of its label, as the sign-in dialog does.
 * @param props.onClick - the action.
 * @param props.disabled - whether the action is unavailable.
 * @param props.busy - whether the action is running; the spinner then carries `busyLabel` as its name.
 * @param props.busyLabel - accessible name while busy.
 * @param props.danger - draw the destructive outline instead of the primary fill.
 * @param props.children - the label.
 * @returns the button.
 */
export function PrimaryButton({ onClick, disabled = false, busy = false, busyLabel, danger = false, children }: {
  readonly onClick: () => void
  readonly disabled?: boolean
  readonly busy?: boolean
  readonly busyLabel?: string | undefined
  readonly danger?: boolean
  readonly children: ReactNode
}) {
  return (
    <Button variant={danger ? 'outline' : 'primary'} className={clsx(danger ? [css.secondaryButton, css.danger] : css.primaryButton)}
      disabled={disabled || busy} aria-label={busy ? busyLabel : undefined} onClick={onClick}>
      {busy ? <IconLoadingOutlineRegular className={css.spinner} /> : children}
    </Button>
  )
}

/**
 * A failure inside a dialog.
 * @param props.error - what the action threw.
 * @param props.t - the page's translator.
 * @returns the localized summary, with the Host's description of an unrecognized failure.
 */
export function Failure({ error, t }: { readonly error: unknown; readonly t: Translate }) {
  const { summary, detail } = failureText(error, t)
  return (
    <p className={css.failure} role="alert">
      <span>{summary}</span>
      {detail === undefined ? null : <small>{detail}</small>}
    </p>
  )
}

/**
 * One labeled text field.
 * @param props.label - the label.
 * @param props.value - the text.
 * @param props.onChange - receives the new text.
 * @param props.problem - a validation problem, shown under the field.
 * @param props.secret - a password field that requests no autofill.
 * @param props.placeholder - the placeholder.
 * @param props.disabled - whether the field is locked.
 * @param props.autofocus - mark the field as the dialog's initial focus.
 * @param props.end - a control after the field on the same row.
 * @returns the field.
 */
export function TextField({
  label, value, onChange, problem, secret = false, placeholder, disabled = false, autofocus = false, end,
}: {
  readonly label: string
  readonly value: string
  readonly onChange: (value: string) => void
  readonly problem?: string | undefined
  readonly secret?: boolean
  readonly placeholder?: string | undefined
  readonly disabled?: boolean
  readonly autofocus?: boolean
  readonly end?: ReactNode
}) {
  const id = useId()
  const noteId = `${id}-note`
  const shared = {
    id, value, disabled, placeholder,
    'aria-invalid': problem === undefined ? undefined : true,
    'aria-describedby': problem === undefined ? undefined : noteId,
    ...autofocus ? { 'data-modal-autofocus': '' } : {},
  }
  const control = (
    <input {...shared} className={css.input} type={secret ? 'password' : 'text'} autoComplete={secret ? 'new-password' : 'off'}
      spellCheck={false} onChange={(event) => { onChange(event.target.value) }} />
  )
  return (
    <div className={css.field}>
      <label className={css.label} htmlFor={id}>{label}</label>
      {end === undefined ? control : <div className={css.pathRow}>{control}{end}</div>}
      {problem === undefined ? null : <p id={noteId} className={css.problem}>{problem}</p>}
    </div>
  )
}

/** One option of a {@link ChoiceField}. */
export interface ChoiceOption {
  readonly id: string
  readonly label: string
}

/** A heading and its options in a {@link ChoiceField}. */
export interface ChoiceGroup {
  readonly id: string
  readonly label: string
  readonly options: readonly ChoiceOption[]
}

/**
 * A labeled choice drawn as a text-field box that opens a Menu of options, optionally grouped under headings.
 * @param props.label - the label.
 * @param props.value - the chosen option id; an id no option carries is shown verbatim.
 * @param props.groups - the options.
 * @param props.placeholder - the text before anything is chosen.
 * @param props.onChange - receives the chosen option id.
 * @param props.disabled - whether the field is locked.
 * @returns the field.
 */
export function ChoiceField({ label, value, groups, placeholder, onChange, disabled = false }: {
  readonly label: string
  readonly value: string
  readonly groups: readonly ChoiceGroup[]
  readonly placeholder: string
  readonly onChange: (value: string) => void
  readonly disabled?: boolean
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const chosen = groups.flatMap(group => group.options).find(option => option.id === value)
  const labeled = groups.length > 1 || groups.some(group => group.label !== '')
  const items: MenuEntry[] = groups.flatMap(group => [
    ...labeled ? [{ type: 'label' as const, id: `label:${group.id}`, text: group.label }] : [],
    ...group.options.map(option => ({ id: option.id, label: option.label })),
  ])
  const close = useCallback((): void => { setOpen(false) }, [])
  const select = useCallback((next: string): void => { setOpen(false); onChange(next) }, [onChange])
  return (
    <div className={css.field}>
      <span className={css.label} id={`${id}-label`}>{label}</span>
      <Menu open={open} onClose={close} portal autoFocus minWidthFromAnchor listClassName={css.selectMenu}
        items={items} selectedId={value} onSelect={select}
        anchor={(
          <button type="button" className={css.select} disabled={disabled} aria-haspopup="menu" aria-expanded={open}
            aria-labelledby={`${id}-label ${id}-value`} onClick={() => { setOpen(current => !current) }}>
            <span id={`${id}-value`} className={clsx(css.selectValue, value === '' && css.selectPlaceholder)}>
              {value === '' ? placeholder : chosen?.label ?? value}
            </span>
            <IconChevronDownOutlineRegular size={14} className={css.selectChevron} aria-hidden="true" />
          </button>
        )} />
    </div>
  )
}

/** One card of a {@link ChoiceCards} group. */
export interface ChoiceCard<Value extends string> {
  readonly value: Value
  readonly title: string
  /** The line under the title; absent, the card shows its title alone. */
  readonly description?: string | undefined
  /** A mark drawn before the title. */
  readonly icon?: ReactNode
}

/**
 * Mutually exclusive choices drawn as stacked cards, each an optional mark before a title over an optional line.
 * @param props.label - accessible name of the group.
 * @param props.value - the chosen card.
 * @param props.cards - the cards in display order.
 * @param props.onChange - receives the chosen value.
 * @param props.autofocus - mark the chosen card as the dialog's initial focus.
 * @returns the radio group.
 */
export function ChoiceCards<Value extends string>({ label, value, cards, onChange, autofocus = false }: {
  readonly label: string
  readonly value: Value
  readonly cards: readonly ChoiceCard<Value>[]
  readonly onChange: (value: Value) => void
  readonly autofocus?: boolean
}) {
  return (
    <div className={css.choices} role="radiogroup" aria-label={label}>
      {cards.map(card => (
        <button key={card.value} type="button" role="radio" className={css.choice} aria-checked={card.value === value}
          {...autofocus && card.value === value ? { 'data-modal-autofocus': '' } : {}}
          onClick={() => { onChange(card.value) }}>
          {card.icon === undefined ? null : <span className={css.choiceIcon} aria-hidden="true">{card.icon}</span>}
          <span className={css.choiceText}>
            <span className={css.choiceTitle}>{card.title}</span>
            {card.description === undefined ? null : <span className={css.choiceDescription}>{card.description}</span>}
          </span>
        </button>
      ))}
    </div>
  )
}
