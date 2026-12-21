/** In-composer first-use notice shown once before the initial Computer Use application selection. */
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ComposerChainProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { QuestionComposerProps } from '@deepseek-ai/dsh-client-ui-user-questions/client'
import { CUA_FIRST_USE_ACK, CUA_FIRST_USE_MACOS_DETAIL, CUA_FIRST_USE_QUESTION_ID, isCuaFirstUseQuestion } from '../first-use.ts'
// A copy of the package's icon.svg: the client bundle serves only files under ./assets.
import pluginIcon from './assets/icon.svg'
import css from './FirstUseNotice.module.css'

export { CUA_FIRST_USE_QUESTION_ID }

const NOTICE_POINTS = [
  { label: 'firstUse.approvalLabel', body: 'firstUse.approvalBody' },
  { label: 'firstUse.backgroundLabel', body: 'firstUse.backgroundBody' },
  { label: 'firstUse.stopLabel', body: 'firstUse.stopBody' },
] as const

/**
 * Select the one-time Computer Use introduction question; other interactions keep their renderer.
 * @param pending The session's currently elected interaction.
 * @returns The matched question, acknowledgement label, and whether a macOS Host sent it, or null for another interaction.
 */
export function selectFirstUseNotice(pending: ComposerChainProps['pendingInteraction']) {
  if (pending?.kind !== 'question' || pending.callId !== undefined || pending.questions.length !== 1) return null
  const item = pending.questions[0] as (typeof pending.questions)[number]
  if (!isCuaFirstUseQuestion(item)) return null
  return { pending, item, acknowledge: CUA_FIRST_USE_ACK, macos: item.detail === CUA_FIRST_USE_MACOS_DETAIL }
}

/** Composer bindings for the first-use Computer Use card. */
export type FirstUseNoticeProps = PropsRuntime<'conversation.composer'> & PropsLocale<'cuaPermissions'>
  & Pick<QuestionComposerProps, 'useQuestionCard'> & {
    matched: NonNullable<ReturnType<typeof selectFirstUseNotice>>
    openDetails?: () => void
  }

/**
 * Render the one-time Computer Use notice inside the Session composer seat.
 * @param props Pending question carrier, optional settings navigation, and localized copy.
 * @returns The in-composer notice card, reset per pending request. While the Host deadline runs, the acknowledge
 * button counts down; pointer motion, focus, or a key press inside the card stops the deadline.
 */
export function FirstUseNotice(props: FirstUseNoticeProps) {
  return <FirstUseNoticeCard key={props.matched.pending.key} {...props} />
}

function FirstUseNoticeCard({ matched: { pending, item, acknowledge, macos }, useQuestionCard, openDetails, t }: FirstUseNoticeProps) {
  const titleId = useId()
  const countdown = useQuestionCard(pending.key, snapshot => snapshot?.autoReject)
  const [answered, setAnswered] = useState(false)
  const waiting = useRef(false)
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const canAnswer = useCallback(
    () => pending.snapshot().channel !== 'none' && !pending.snapshot().closed,
    [pending],
  )
  const submit = useCallback(() => {
    if (waiting.current || !canAnswer()) return
    waiting.current = true
    setAnswered(true)
    void pending.answer({ answers: [{ id: item.id, selected: [acknowledge] }] }).catch(() => {
      if (!active.current || !canAnswer()) return
      waiting.current = false
      setAnswered(false)
    })
  }, [acknowledge, canAnswer, item.id, pending])
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const target = event.target as Element
    if (event.defaultPrevented || !event.currentTarget.contains(document.activeElement)
      || target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]') !== null) return
    if (event.key !== 'Enter') return
    if (target.closest('button, a[href], [role="button"]') !== null) return
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat || event.nativeEvent.isComposing) return
    submit()
  }
  const hold = answered ? undefined : countdown?.hold
  let acknowledgeLabel = t('firstUse.acknowledge')
  if (countdown !== undefined) {
    const seconds = Math.max(0, Math.ceil(countdown.remainingMs / 1000))
    acknowledgeLabel = t('firstUse.acknowledgeCountdown', { seconds })
  }
  // On macOS the permissions come first, so the settings button takes the emphasis and the trailing position.
  const settingsFirst = macos && openDetails !== undefined
  const settingsButton = openDetails !== undefined && (
    <Button variant={settingsFirst ? 'primary' : 'outline'} disabled={answered} onClick={openDetails}>
      {t('firstUse.openSettings')}
    </Button>
  )
  const acknowledgeButton = (
    <Button variant={settingsFirst ? 'outline' : 'primary'} className={css.acknowledge} disabled={answered} onClick={submit}>
      {acknowledgeLabel}
    </Button>
  )
  return (
    <div className={css.root} data-cua-first-use={pending.key} aria-busy={answered} onKeyDown={handleKeyDown}>
      <section
        className={css.card}
        role="region"
        aria-labelledby={titleId}
        onMouseMove={hold}
        onFocusCapture={hold}
        onKeyDownCapture={hold}
      >
        <div className={css.header}>
          <img className={css.headerIcon} src={pluginIcon} alt="" width={28} height={28} />
          <h3 id={titleId} className={css.title}>{t('firstUse.title')}</h3>
        </div>
        <div className={css.body} tabIndex={0}>
          <p className={css.lead}>{t('firstUse.lead')}</p>
          {macos && <p className={css.lead}>{t('firstUse.macosPermissions')}</p>}
          <ul className={css.list}>
            {NOTICE_POINTS.map(point => (
              <li key={point.label} className={css.item}>
                <div className={css.itemContent}>
                  <span className={css.itemLabel}>{t(point.label)}</span>
                  <span className={css.itemBody}>{t(point.body)}</span>
                </div>
              </li>
            ))}
          </ul>
          <p className={css.hint}>{t('firstUse.settingsHint')}</p>
        </div>
        <div className={css.actionRow}>
          {settingsFirst ? <>{acknowledgeButton}{settingsButton}</> : <>{settingsButton}{acknowledgeButton}</>}
        </div>
      </section>
    </div>
  )
}
