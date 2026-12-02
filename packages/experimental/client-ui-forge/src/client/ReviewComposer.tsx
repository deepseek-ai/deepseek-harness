/** Plain-text comment editor for a frozen selection in either review tab. */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import { Button, IconChevronDownOutlineRegular, Menu, MenuItemButton } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { RemovedRecord, ReviewQueue } from './review-queue.ts'
import { INPUT_QUOTE_COPY, reviewRange, settleQuote, type QuoteCopy, type ReviewSelection, type ReviewSource } from './review.ts'
import type { NS } from './locales.ts'
import type { ForgeCommentActionsProps } from './slots.ts'
import css from './ReviewComposer.module.css'

/** Actions supplied by the owning changes tab. */
export interface ReviewActions {
  /** The source currently displayed; selecting a range freezes it. */
  readonly source: ReviewSource
  /** Browser records shared by the changes tab. */
  readonly records?: ReviewQueue
  /** Whether the signed-in user has a pending review on the code host that the next comment joins. */
  readonly reviewStarted?: boolean
  /** Open the confirmed publication URL. */
  readonly openLink?: (url: string) => void
  /** A write is running or its outcome still needs confirmation. */
  readonly publishingBlocked?: boolean
  /** Append an atomic quote without sending the Agent a message; resolves to whether it was accepted. */
  readonly addToInput: (selection: ReviewSelection) => boolean | Promise<boolean>
  /** Copy of the quote button, the quoted tag, and the refusal; the input's copy by default. */
  readonly quoteCopy?: QuoteCopy | undefined
  /** Retain a new comment after its quote was accepted. */
  readonly onQuoted?: (selection: ReviewSelection) => void
  /** Report a reference or publication receipt the reader removed from the view, so the report can offer to put it back. */
  readonly onRemoved?: (removed: RemovedRecord) => void
  /** Publish one comment; an error string preserves the editor. */
  readonly publish?: (selection: ReviewSelection) => Promise<string | undefined>
  /** Add one comment to the pending review on the code host, starting one when needed; an error string preserves the editor. */
  readonly queue?: (selection: ReviewSelection) => Promise<string | undefined>
  /** Draw the buttons plugins add to the form through `forge.diff.comment.actions`. */
  readonly renderActions?: (owner: Omit<ForgeCommentActionsProps, 'target'>) => ReactNode
}

/** One way of sending the edited comment; a failure text preserves the form. */
type ReviewDeliver = (selection: ReviewSelection) => Promise<string | undefined>

/**
 * Render a primary action with an optional second action in its menu.
 * @param props - the main action, the optional menu action, the menu's name, and availability.
 * @returns the split button.
 */
export function SplitAction({ disabled, label, run, menuLabel, menu, other }: {
  readonly disabled: boolean
  readonly label: string
  readonly run: () => void
  /** Accessible name of the menu button. */
  readonly menuLabel: string
  /** Label of the action in the menu, or undefined without one. */
  readonly other: string | undefined
  readonly menu: () => void
}): ReactNode {
  const [open, setOpen] = useState(false)
  const closeMenu = useCallback((): void => { setOpen(false) }, [])
  const toggleMenu = useCallback((): void => { setOpen(value => !value) }, [])
  const chooseMenu = useCallback((): void => {
    setOpen(false)
    menu()
  }, [menu])
  return <div className={css.gitAction}>
    <Button size="sm" variant="primary" className={clsx(other !== undefined && css.gitMain)} disabled={disabled} onClick={run}>{label}</Button>
    {other !== undefined && <Menu open={open && !disabled} portal dense align="end" autoFocus onClose={closeMenu}
      anchor={<Button size="sm" variant="primary" className={clsx(css.gitArrow)} disabled={disabled} aria-haspopup="menu" aria-expanded={open && !disabled}
        aria-label={menuLabel} onClick={toggleMenu}><IconChevronDownOutlineRegular size={14} /></Button>}>
      <MenuItemButton onSelect={chooseMenu}>{other}</MenuItemButton>
    </Menu>}
  </div>
}

/**
 * Render the line range, plain-text editor, and explicitly named destinations.
 * @param props - frozen selection, actions, cancellation, and localized copy.
 * @returns the inline comment form.
 */
export function ReviewComposer({ selection, actions, close, visible = true, t }: PropsLocale<typeof NS> & {
  readonly visible?: boolean
  readonly selection: ReviewSelection
  readonly actions: ReviewActions
  readonly close: () => void
}): ReactNode {
  // The native field owns draft text; only action availability invalidates the surrounding diff's React tree.
  const body = useRef(selection.comment.body)
  const [empty, setEmpty] = useState(body.current.trim() === '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const copy = actions.quoteCopy ?? INPUT_QUOTE_COPY
  const running = useRef(false)
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { input.current?.focus() }, [])
  const comment = useCallback((): ReviewSelection => ({ ...selection, comment: { ...selection.comment, body: body.current } }), [selection])
  const range = reviewRange(selection.comment)
  /** Send the comment to the code host, closing the form once it is taken and keeping its text otherwise. */
  const send = useCallback(async (destination: ReviewDeliver | undefined): Promise<void> => {
    if (running.current || destination === undefined) return
    running.current = true
    setBusy(true)
    setError(null)
    try {
      const failure = await destination(comment())
      if (failure === undefined) close()
      else setError(failure)
    } catch (_error) {
      setError(t('review.unknown'))
    } finally {
      running.current = false
      setBusy(false)
    }
  }, [close, comment, t])
  const addToInput = useCallback((): void => {
    const selected = comment()
    settleQuote(actions.addToInput(selected), (accepted) => {
      if (accepted) { actions.onQuoted?.(selected); close() }
      else setError(t(copy.failed))
    })
  }, [actions, close, comment, copy.failed, t])
  const runQueue = useCallback((): void => { void send(actions.queue) }, [actions.queue, send])
  const runPublish = useCallback((): void => { void send(actions.publish) }, [actions.publish, send])
  return (
    <section className={css.root} aria-label={t('review.range', { range })}
      data-forge-comment={`${selection.comment.side}${selection.comment.startLine}-${selection.comment.endLine}`}>
      <div className={css.title}>{t('review.range', { range })}</div>
      <textarea ref={input} className={css.input} rows={3} defaultValue={selection.comment.body} disabled={busy}
        aria-label={t('review.comment')} placeholder={t('review.comment')}
        onChange={(event) => {
          body.current = event.target.value
          const nextEmpty = body.current.trim() === ''
          if (nextEmpty !== empty) setEmpty(nextEmpty)
          if (error !== null) setError(null)
        }} />
      {error !== null && <div className={css.error} role="alert">{error}</div>}
      <div className={css.actions}>
        <Button size="sm" className={clsx(css.cancel)} disabled={busy} onClick={close}>{t('review.cancel')}</Button>
        <Button size="sm" variant={actions.queue === undefined ? 'primary' : 'outline'} disabled={busy || empty} onClick={addToInput}>{t(copy.add)}</Button>
        {actions.renderActions?.({
          selection: {
            path: selection.comment.path, side: selection.comment.side,
            startLine: selection.comment.startLine, endLine: selection.comment.endLine,
          },
          empty,
          busy,
          send: (deliver) => { void send(async () => await deliver(body.current)) },
        })}
        {visible && actions.queue !== undefined && <SplitAction disabled={busy || actions.publishingBlocked === true || empty}
          label={t(busy ? 'review.publishing' : actions.reviewStarted === true ? 'review.queue' : 'review.startReview')}
          run={runQueue} menuLabel={t('review.hostActions')}
          other={actions.publish === undefined ? undefined : t('review.publish')} menu={runPublish} />}
        {actions.queue === undefined && actions.publish !== undefined && <Button size="sm" variant="primary"
          disabled={busy || actions.publishingBlocked === true || empty} onClick={runPublish}>{t('review.publish')}</Button>}

      </div>
    </section>
  )
}
