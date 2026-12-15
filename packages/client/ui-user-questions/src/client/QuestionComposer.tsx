import {
  useCallback, useEffect, useId, useMemo, useRef, useState,
  type ChangeEvent, type FocusEvent, type KeyboardEvent, type RefObject,
} from 'react'
import clsx from 'clsx'
import {
  Button, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconChevronLeftOutlineRegular,
  IconChevronRightOutlineRegular, IconChevronUpOutlineRegular, IconCloseOutlineRegular,
  IconEditOutlineRegular, MarkdownText, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { planReviewOf, type QuestionAnswer, type QuestionCardSnapshot, type QuestionComposerProps } from './contract/slots.ts'
import type { PendingQuestion } from './contract/slots.ts'
import type { AskUserQuestionAnswerItem } from '@deepseek-ai/dsh-user-questions/types'
import type { QuestionDraftAnswer, QuestionDraftProgress } from './draft-store.ts'
import { PlanReviewPanel } from './PlanReviewPanel.tsx'
import { answerBlockText } from './question-reply.ts'
import css from './QuestionComposer.module.css'

/**
 * Displayed feedback: validation feedback is stored as a dictionary KEY and
 * translated at render, so already-shown feedback follows a locale switch;
 * runtime failure messages (finished strings from the wire) pass through
 * verbatim.
 */
type Feedback = { key: 'error.incomplete' | 'error.unanswered' | 'error.unavailable' | 'error.resubmit' | 'status.sent' } | { text: string }

/** A removed card can remain mounted until the composer seat updates. */
const REMOVED_CARD: QuestionCardSnapshot = {
  state: 'open', waitState: 'counting', countdown: undefined, channel: 'none', closed: true,
}

/** Long copy the user expanded on one question: the question itself or an option description by index. */
interface ExpandedCopy {
  /** Index of the question the expansions belong to. */
  readonly index: number
  /** Expanded copy of that question: `'question'` or an option index. */
  readonly copies: ReadonlySet<'question' | number>
}

const NOTHING_EXPANDED: ExpandedCopy['copies'] = new Set()

/**
 * Split the conventional recommendation suffix from an option label.
 * @param label - Original option label.
 * @returns Label without the suffix, which is also the submitted answer value, plus recommendation state.
 */
export function parseRecommendedLabel(label: string): { label: string; recommended: boolean } {
  const suffix = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i
  return suffix.test(label)
    ? { label: label.replace(suffix, ''), recommended: true }
    : { label, recommended: false }
}

/**
 * Implicit draft selection the user still submits: every marked choice of a
 * multi-select question, or a marked first choice of a single-select question.
 */
function recommendedOptions(question: PendingQuestion['questions'][number]): string[] {
  const labels = (question.options ?? []).map(option => option.label)
  const candidates = question.multiSelect === true ? labels : labels.slice(0, 1)
  return candidates.filter(label => parseRecommendedLabel(label).recommended)
}

/**
 * The selection a draft starts with: a recorded answer's own labels, otherwise
 * the recommended options on a live card and nothing on a settled one.
 * @param question - the question this draft answers.
 * @param answer - the recorded answer for it, when the call settled.
 * @param settled - whether the card shows recorded answers instead of asking.
 * @returns the labels the draft starts selected with.
 */
function initialSelection(
  question: PendingQuestion['questions'][number],
  answer: AskUserQuestionAnswerItem | undefined,
  settled: boolean,
): string[] {
  if (answer !== undefined) return answer.selected.map(value => recordedOptionLabel(question, value))
  return settled ? [] : recommendedOptions(question)
}

/**
 * Answer value of one selected option: its label without the recommendation
 * suffix, unless another option of the question already uses that text.
 */
function submittedLabel(question: PendingQuestion['questions'][number], label: string): string {
  const stripped = parseRecommendedLabel(label).label
  return (question.options ?? []).some(option => option.label === stripped) ? label : stripped
}

/**
 * Option label a recorded answer value names: an exact label, otherwise the
 * label whose value without the recommendation suffix was submitted.
 */
function recordedOptionLabel(question: PendingQuestion['questions'][number], value: string): string {
  const options = question.options ?? []
  const option = options.find(item => item.label === value)
    ?? options.find(item => parseRecommendedLabel(item.label).label === value)
  return option?.label ?? value
}

/** Accept persisted progress only when it still describes this question batch. */
function isQuestionDraftProgress(value: unknown, questionCount: number): value is QuestionDraftProgress {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const progress = value as Record<string, unknown>
  if (typeof progress.index !== 'number' || !Number.isInteger(progress.index)
    || progress.index < 0 || progress.index >= questionCount
    || !Array.isArray(progress.drafts) || progress.drafts.length !== questionCount
    || (progress.wait !== undefined && progress.wait !== 'editing' && progress.wait !== 'waiting')) return false
  return progress.drafts.every((item: unknown) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return false
    const draft = item as Record<string, unknown>
    return Array.isArray(draft.selected) && draft.selected.every((label: unknown) => typeof label === 'string')
      && typeof draft.custom === 'string' && typeof draft.skipped === 'boolean'
  })
}

/** Return whether a text-field key event belongs to an active IME composition. */
function isComposing(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
  // keyCode 229 is the legacy IME-composition signal engines emit without isComposing.
  return event.nativeEvent.isComposing || Reflect.get(event.nativeEvent, 'keyCode') === 229
}

/** The free-text answer field shared by both question variants. */
interface AnswerFieldProps {
  /** Visual variant: the custom row's inline column or the optionless question's framed block. */
  variant: 'inline' | 'block'
  /** Current draft text. */
  value: string
  /** Empty-field prompt. */
  placeholder: string
  /** Whether a submission in flight has frozen the field. */
  disabled: boolean
  /** Whether this field takes focus on mount. */
  autoFocus?: boolean
  /** Called when the field takes focus. */
  onFocus?: () => void
  /** Called with each edit of the draft. */
  onChange: (event: ChangeEvent<HTMLTextAreaElement>) => void
  /** Called with each key press, before the browser's own handling. */
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void
}

/**
 * The custom answer field of one question, bound to the index its focus marker records.
 * @param props - the question index, the answered-question marker, and the field's own inputs.
 * @returns The mirrored field of that question.
 */
function CustomAnswerField({ index, answered, ...field }: Omit<AnswerFieldProps, 'onFocus'> & {
  readonly index: number
  readonly answered: RefObject<Set<number>>
}) {
  const markAnswered = useCallback((): void => { answered.current.add(index) }, [answered, index])
  return <AnswerField {...field} onFocus={markAnswered} />
}

/**
 * Auto-growing free-text answer: a textarea, so a long answer soft-wraps and
 * Shift+Enter breaks a line, over a hidden mirror that owns the height.
 *
 * The mirror renders the draft plus a trailing newline in normal flow and so
 * sizes the grid row (counting rows by '\n' cannot see soft wraps); the
 * textarea shares that one cell and stretches to it, and `rows={1}` keeps the
 * control's own intrinsic height out of the row sizing so the mirror alone
 * decides. Past the mirror's cap the textarea scrolls itself — it is the only
 * scrollport in the stack, there being no second glyph layer to keep aligned.
 * Mirror and textarea MUST share font, line-height, padding and wrapping rules
 * or the two heights diverge.
 *
 * @param props - visual variant, draft text, and the field's event handlers.
 * @returns The mirrored auto-growing field.
 */
function AnswerField(props: AnswerFieldProps) {
  return (
    <div className={clsx(css.field, props.variant === 'inline' ? css.customInline : css.customBlock)}>
      <div aria-hidden className={css.fieldMirror}>{`${props.value}\n`}</div>
      <textarea
        autoFocus={props.autoFocus}
        className={css.fieldInput}
        value={props.value}
        disabled={props.disabled}
        rows={1}
        placeholder={props.placeholder}
        onFocus={props.onFocus}
        onChange={props.onChange}
        onKeyDown={props.onKeyDown}
      />
    </div>
  )
}

/** The custom answer row of a question with options: its selection marker beside the free-text field. */
function InlineAnswerRow({ custom, selectedCount, multiSelect, locked, onChange, onKeyDown, t }: {
  readonly custom: string
  readonly selectedCount: number
  readonly multiSelect: boolean
  readonly locked: boolean
  readonly onChange: (event: ChangeEvent<HTMLTextAreaElement>) => void
  readonly onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void
  readonly t: QuestionFlowProps['t']
}) {
  return (
    <div
      className={clsx(
        css.customRow,
        custom !== '' && css.customRowActive,
        !multiSelect && selectedCount > 0 && css.customRowYielded,
      )}
    >
      {multiSelect
        ? (
          <span
            className={clsx(css.checkbox, custom !== '' && css.checkboxChecked)}
            aria-hidden="true"
          >
            {custom !== '' && <IconCheckOutlineRegular size={12} />}
          </span>
        )
        : (
          <span className={css.number} aria-hidden="true">
            <IconEditOutlineRegular size={12} />
          </span>
        )}
      <AnswerField
        variant="inline"
        value={custom}
        disabled={locked}
        placeholder={t('custom.placeholder')}
        onChange={onChange}
        onKeyDown={onKeyDown}
      />
    </div>
  )
}

/**
 * Composer takeover router. Generic-question drafts live in this entry's
 * Session-scoped Slot store, keyed by the pending carrier, so a strict Session
 * entry remount restores the same request without exposing it to another one.
 *
 * One takeover, two presentations: a request that declares a presentation intent this
 * package renders uses that presentation (a plan review is one decision over one
 * plan, not a question set), and every other request takes the generic flow.
 * The routing lives here, at the one entry that owns the composer seat, so
 * neither presentation can claim a request the other is already rendering.
 *
 * @param props - the selector-matched pending question carrier plus the framework standard kit.
 * @returns The question flow, or the intent's own surface, for this request.
 */
export function QuestionComposer(props: QuestionComposerProps) {
  const question = props.matched
  const review = useMemo(() => planReviewOf(question.questions), [question])
  return review === undefined
    ? (
      <QuestionFlow
        key={question.key}
        pending={question}
        t={props.t}
        useStore={props.useStore}
        useQuestionCard={props.useQuestionCard}
        actions={props.actions}
        appendToDraft={props.appendToDraft}
      />
    )
    : <PlanReviewPanel key={question.key} pending={question} review={review} t={props.t} renderSlot={props.renderSlot} />
}

type QuestionFlowProps =
  { pending: PendingQuestion }
  & Pick<QuestionComposerProps, 't' | 'useStore' | 'useQuestionCard' | 'actions' | 'appendToDraft'>

/**
 * Whether a selection still names the options a draft started with, in the same order.
 * @param selected - the current selection.
 * @param initial - the starting selection.
 * @returns true when the selection is unchanged.
 */
function sameSelection(selected: readonly string[], initial: readonly string[] | undefined): boolean {
  return selected.length === initial?.length && selected.every((label, index) => label === initial[index])
}

/**
 * The answer item a submission sends for one question: a multi-select custom
 * answer keeps the selection, a single-select one replaces it.
 * @param question - the asked question.
 * @param draft - its draft.
 * @returns the item; a skipped question selects nothing.
 */
function submittedAnswer(question: PendingQuestion['questions'][number], draft: QuestionDraftAnswer): AskUserQuestionAnswerItem {
  if (draft.skipped) return { id: question.id, selected: [] }
  const custom = draft.custom.trim()
  return {
    id: question.id,
    selected: custom === '' || question.multiSelect === true
      ? draft.selected.map(label => submittedLabel(question, label))
      : [],
    ...(custom === '' ? {} : { custom }),
  }
}

/**
 * Answers to keep from a request that ended before it was submitted: each question
 * before the current one and each question whose draft the user changed, with the
 * answer a submission would send, written as the copy action of an answered question
 * writes it. Questions without an answer, skipped ones included, and unchanged
 * questions at or after the current index are left out.
 * @param questions - the request's questions.
 * @param progress - the current question index and one draft per question.
 * @param initial - the drafts the card started with.
 * @param t - question-namespace translator owning the answer labels.
 * @returns the kept answers separated by blank lines; empty when there are none.
 */
function keptAnswersText(
  questions: PendingQuestion['questions'],
  progress: Pick<QuestionDraftProgress, 'index' | 'drafts'>,
  initial: readonly QuestionDraftAnswer[],
  t: QuestionFlowProps['t'],
): string {
  return questions.flatMap((question, questionIndex) => {
    // Drafts mirror questions 1:1.
    const draft = progress.drafts[questionIndex] as QuestionDraftAnswer
    const changed = draft.custom.trim() !== '' || !sameSelection(draft.selected, initial[questionIndex]?.selected)
    if (questionIndex >= progress.index && !changed) return []
    const answer = submittedAnswer(question, draft)
    const values = answer.custom === undefined ? answer.selected : [...answer.selected, answer.custom]
    return values.length === 0 ? [] : [answerBlockText(question, values, t)]
  }).join('\n\n')
}

/**
 * Whether a closed card's answers move to the Session composer: its last request
 * ended before this Client settled it, and its call is not left answerable.
 * @param pending - the card's carrier.
 * @returns true when the draft moves instead of being cleared.
 */
function movesAnswers(pending: PendingQuestion): boolean {
  return pending.withdrawn() && pending.snapshot().state !== 'continued'
}

function QuestionFlow({ pending, t, useStore, useQuestionCard, actions, appendToDraft }: QuestionFlowProps) {
  const descriptionIdPrefix = useId()
  const questions = pending.questions
  // A read-only card built from a settled call's transcript: the same panel
  // over the recorded answers, with nothing left to submit.
  const review = pending.review
  const markdownLabels = useMemo(() => ({
    code: { copyLabel: t('copy'), copiedLabel: t('copied'), toolbarLabels: { codeLabel: t('codeBlock.title'), wrapLabel: t('codeBlock.wrap'), unwrapLabel: t('codeBlock.unwrap') } },
    footnotes: t('markdown.footnotes'),
  }), [t])
  const initialDrafts = useMemo<QuestionDraftAnswer[]>(() => {
    // Recorded answers echo the question ids rather than their order.
    const recorded = new Map((review ?? []).map(answer => [answer.id, answer]))
    return questions.map((item) => {
      const answer = recorded.get(item.id)
      const custom = answer?.custom ?? ''
      return {
        selected: initialSelection(item, answer, review !== undefined),
        custom,
        // A recorded answer with no selection and no custom text was skipped.
        skipped: answer !== undefined && answer.selected.length === 0 && custom === '',
      }
    })
  }, [questions, review])
  const stored = useStore(state => state.progressByRequest[pending.key])
  const validStored = isQuestionDraftProgress(stored, questions.length) ? stored : undefined
  // A review card renders the record itself, so a draft its live card left
  // behind can never surface as an answer; only the page position is restored.
  const storedProgress = review === undefined ? validStored : undefined
  const index = validStored?.index ?? 0
  const drafts = storedProgress?.drafts ?? initialDrafts
  const restoredWait = storedProgress?.wait
    ?? (storedProgress?.drafts.some((item, itemIndex) =>
      !sameSelection(item.selected, initialDrafts[itemIndex]?.selected) || item.custom !== '' || item.skipped) === true
      ? 'editing' : undefined)
  const [busy, setBusy] = useState<'answer' | 'cancel' | null>(null)
  const [error, setError] = useState<Feedback | null>(null)
  const card = useQuestionCard(pending.key, snapshot => snapshot ?? REMOVED_CARD)
  const canSubmit = card.channel !== 'none'
  // The answer surface freezes while a submission is in flight, and for good on
  // a review card: its call has already settled.
  const locked = busy !== null || review !== undefined
  // A waterfall submission is only "sent": the gateway drops an outcome that
  // arrives after another Client settled the event, without telling anyone.
  // The draft therefore survives until the projection closes the card, and a
  // card that flips to continued while a submission is in flight re-arms the
  // controls so the same draft can go through the Remote path.
  const sentVia = useRef<'waterfall' | null>(null)
  useEffect(() => {
    if (sentVia.current !== 'waterfall' || card.state !== 'continued') return
    sentVia.current = null
    setBusy(null)
    setError({ key: 'error.resubmit' })
  }, [card.state])
  useEffect(() => {
    if (card.closed && !movesAnswers(pending)) actions.clear(pending.key)
  }, [actions, card.closed, pending])
  // A request can end before this Client answers it, as a `run_code` deadline or
  // a stopped turn does. The draft then outlives the closed card until it
  // unmounts, and its answers move to the Session composer once, also when the
  // card is shown in more than one place.
  const progressRef = useRef({ index, drafts })
  useEffect(() => { progressRef.current = { index, drafts } }, [index, drafts])
  useEffect(() => () => {
    if (!pending.snapshot().closed || !movesAnswers(pending) || !pending.markAnswersMoved()) return
    const text = keptAnswersText(questions, progressRef.current, initialDrafts, t)
    if (text !== '') appendToDraft(text)
    actions.clear(pending.key)
  }, [actions, appendToDraft, initialDrafts, pending, questions, t])
  useEffect(() => {
    actions.prune(pending.liveKeys())
  }, [actions, pending])
  const waitDisposition = useRef<'editing' | 'waiting' | undefined>(restoredWait)
  useEffect(() => {
    if (waitDisposition.current === 'waiting') pending.takeTime()
    if (waitDisposition.current === 'editing') pending.engage()
  }, [pending])
  // The countdown belongs to the carrier, not to this component: the user can
  // close the panel and reopen it from the tool call row, and a timer that died
  // with the mount would leave the tool call waiting past its deadline.
  const countdown = card.countdown
  // Collapsed to the header strip so the conversation above stays readable
  // while the user decides; answer drafts live in the Session store above.
  const [minimized, setMinimized] = useState(false)
  // The free-form textarea autofocuses on first presentation; re-expanding a
  // collapsed question must not steal focus from the expand toggle back into
  // the input, so focus is granted once per question index.
  const focusedQuestions = useRef(new Set<number>())
  const answerSurface = useRef<HTMLDivElement>(null)
  // Every navigation write stays in bounds and drafts mirrors questions 1:1.
  // oxlint-disable-next-line typescript/no-non-null-assertion
  const question = questions[index]!
  // oxlint-disable-next-line typescript/no-non-null-assertion
  const draft = drafts[index]!
  const hasOptions = (question.options?.length ?? 0) > 0
  // CSS decides which copy is clipped; only the user's expansions are state,
  // and they apply only while their question is the one shown.
  const [expandedCopy, setExpandedCopy] = useState<ExpandedCopy>({ index, copies: NOTHING_EXPANDED })
  const expanded = expandedCopy.index === index ? expandedCopy.copies : NOTHING_EXPANDED

  const questionToggleLabel = t(expanded.has('question') ? 'text.collapse' : 'text.expand')

  const toggleCopy = (copy: 'question' | number): void => {
    const copies = new Set(expanded)
    if (!copies.delete(copy)) copies.add(copy)
    setExpandedCopy({ index, copies })
  }

  const replaceProgress = useCallback((nextIndex: number, nextDrafts: QuestionDraftAnswer[]): void => {
    if (nextIndex !== index) {
      // Another question starts at its top with its long copy collapsed.
      if (answerSurface.current !== null) answerSurface.current.scrollTop = 0
      setExpandedCopy({ index: nextIndex, copies: NOTHING_EXPANDED })
    }
    actions.replace(pending.key, {
      index: nextIndex,
      drafts: nextDrafts,
      ...(waitDisposition.current === undefined ? {} : { wait: waitDisposition.current }),
    })
  }, [actions, index, pending.key])

  const takeTime = useCallback((): void => {
    waitDisposition.current = 'waiting'
    pending.takeTime()
    replaceProgress(index, drafts)
  }, [drafts, index, pending, replaceProgress])

  const engage = useCallback((): void => {
    if (waitDisposition.current !== undefined) return
    waitDisposition.current = 'editing'
    pending.engage()
  }, [pending])

  const focusAnswerSurface = (event: FocusEvent<HTMLDivElement>): void => {
    if (!event.currentTarget.contains(event.relatedTarget)) pending.holdFocus()
  }

  const blurAnswerSurface = (event: FocusEvent<HTMLDivElement>): void => {
    if (!event.currentTarget.contains(event.relatedTarget)) pending.releaseFocus()
  }

  useEffect(() => {
    const release = (): void => { pending.releaseFocus() }
    const refocus = (): void => {
      if (waitDisposition.current === 'editing') {
        pending.engage()
        return
      }
      if (answerSurface.current?.contains(document.activeElement) === true) pending.holdFocus()
    }
    const visibilityChanged = (): void => { if (document.hidden) release(); else refocus() }
    window.addEventListener('blur', release)
    window.addEventListener('focus', refocus)
    document.addEventListener('visibilitychange', visibilityChanged)
    return () => {
      release()
      window.removeEventListener('blur', release)
      window.removeEventListener('focus', refocus)
      document.removeEventListener('visibilitychange', visibilityChanged)
    }
  }, [pending])

  const dismissFlow = (): void => {
    // A tool-call-keyed panel only leaves the seat; nothing is sent and nothing
    // is persisted, and the tool call row brings it back.
    if (pending.dismissal === 'hide') {
      void pending.dismiss()
      return
    }
    if (!canSubmit) {
      setError({ key: 'error.unavailable' })
      return
    }
    setBusy('cancel')
    setError(null)
    sentVia.current = 'waterfall'
    void pending.dismiss()
      .catch((cause: unknown) => {
        sentVia.current = null
        setBusy(null)
        setError({ text: cause instanceof Error ? cause.message : String(cause) })
      })
  }

  const updateDraft = useCallback((
    update: (current: QuestionDraftAnswer) => QuestionDraftAnswer,
    nextIndex = index,
  ): void => {
    engage()
    const nextDrafts = drafts.map((item, itemIndex) => itemIndex === index ? update(item) : item)
    replaceProgress(nextIndex, nextDrafts)
    setError(null)
  }, [drafts, engage, index, replaceProgress])

  const choose = (label: string): void => {
    updateDraft((current) => {
      if (question.multiSelect === true) {
        const selected = current.selected.includes(label)
          ? current.selected.filter(item => item !== label)
          : [...current.selected, label]
        return { ...current, selected, skipped: false }
      }
      return { selected: [label], custom: '', skipped: false }
    }, question.multiSelect !== true && index < questions.length - 1 ? index + 1 : index)
  }

  const answered = useCallback(
    (item: QuestionDraftAnswer): boolean => item.selected.length > 0 || item.custom.trim() !== '',
    [],
  )

  const completed = useCallback((item: QuestionDraftAnswer): boolean => answered(item) || item.skipped, [answered])

  const submitDrafts = useCallback((values: QuestionDraftAnswer[]): void => {
    const missing = values.findIndex(item => !completed(item))
    if (missing >= 0) {
      replaceProgress(missing, values)
      setError({ key: 'error.incomplete' })
      return
    }
    if (!canSubmit) {
      setError({ key: 'error.unavailable' })
      return
    }
    const answer: QuestionAnswer = {
      answers: questions.map((item, itemIndex) => submittedAnswer(item, values[itemIndex] as QuestionDraftAnswer)),
    }
    setBusy('answer')
    setError(null)
    // The external-store render can lag the carrier as a timed call continues.
    // Read the channel used by answer() in this same event turn.
    const channel = pending.snapshot().channel
    sentVia.current = channel === 'waterfall' ? 'waterfall' : null
    void pending.answer(answer)
      .then(() => {
        if (channel !== 'rpc') return
        sentVia.current = null
        setBusy(null)
        setError(null)
        void pending.dismiss().catch(() => { setError({ key: 'status.sent' }) })
      })
      .catch((cause: unknown) => {
        sentVia.current = null
        setBusy(null)
        setError({ text: cause instanceof Error ? cause.message : String(cause) })
      })
  }, [canSubmit, completed, pending, questions, replaceProgress])

  const continueFlow = useCallback((): void => {
    if (!answered(draft)) {
      setError({ key: 'error.unanswered' })
      return
    }
    if (index < questions.length - 1) {
      replaceProgress(index + 1, drafts)
      setError(null)
      return
    }
    submitDrafts(drafts)
  }, [answered, draft, drafts, index, questions.length, replaceProgress, submitDrafts])

  // Shared by the inline custom field and the optionless one: a multi-select
  // draft retains checked labels, while a single-select custom answer replaces
  // its selection. Enter continues the flow, Shift+Enter breaks a line.
  const draftCustom = useCallback((event: ChangeEvent<HTMLTextAreaElement>): void => {
    const value = event.target.value
    updateDraft(current => ({
      ...current,
      selected: question.multiSelect === true ? current.selected : [],
      custom: value,
      skipped: false,
    }))
  }, [question.multiSelect, updateDraft])

  const continueFromCustom = useCallback((event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== 'Enter' || event.shiftKey || isComposing(event)) return
    event.preventDefault()
    continueFlow()
  }, [continueFlow])

  const skipQuestion = useCallback((): void => {
    engage()
    const nextDrafts = drafts.map((item, itemIndex) => itemIndex === index
      ? { selected: [], custom: '', skipped: true }
      : item)
    replaceProgress(index < questions.length - 1 ? index + 1 : index, nextDrafts)
    setError(null)
    if (index < questions.length - 1) {
      return
    }
    submitDrafts(nextDrafts)
  }, [drafts, engage, index, questions.length, replaceProgress, submitDrafts])

  return (
    <div className={css.frame} data-question-key={pending.key}>
      <section
        className={clsx(css.card, minimized && css.cardMinimized)}
        aria-labelledby={`question-${pending.key}-${String(index)}`}
        onMouseMove={card.autoReject?.hold}
        onFocusCapture={card.autoReject?.hold}
        onKeyDownCapture={card.autoReject?.hold}
      >
        <header className={css.header}>
          {(question.header !== undefined || minimized) && (
            <div className={css.headingBlock}>
              {question.header !== undefined && <div className={css.eyebrow}>{question.header}</div>}
              {minimized && (
                <h2 className={css.title} id={`question-${pending.key}-${String(index)}`}>
                  {question.question}
                </h2>
              )}
            </div>
          )}
          <div className={css.headerActions}>
            {card.autoReject !== undefined && (
              <span className={css.waitStatus}>
                {t('wait.rejectCountdown', { seconds: Math.ceil(card.autoReject.remainingMs / 1000) })}
              </span>
            )}
            {countdown !== undefined && card.waitState !== 'waiting' && card.waitState !== 'editing' && card.waitState !== 'continued' && (
              <span className={css.waitStatus}>
                {t(countdown.running ? 'wait.countdown' : 'wait.paused', {
                  seconds: Math.ceil(countdown.remainingMs / 1000),
                })}
              </span>
            )}
            {countdown !== undefined && card.waitState !== 'waiting' && card.waitState !== 'editing' && card.waitState !== 'continued' && (
              <Button variant="outline" className={css.waitButton} onClick={takeTime}>
                {t('wait.takeTime')}
              </Button>
            )}
            {card.state === 'continued' && <span className={css.waitStatus}>{t('wait.continued')}</span>}
            {/* A held or frozen countdown says so; a request that never carried
                one waits silently, as the blocking question always has. */}
            {countdown !== undefined && (card.waitState === 'waiting' || card.waitState === 'editing') && (
              <span className={css.waitStatus}>{t('wait.held')}</span>
            )}
            {review !== undefined && <span className={css.waitStatus}>{t('review.status')}</span>}
            <button
              type="button" className={css.iconButton}
              aria-label={t(minimized ? 'nav.maximize' : 'nav.minimize')}
              title={t(minimized ? 'nav.maximize' : 'nav.minimize')}
              aria-expanded={!minimized}
              disabled={busy !== null}
              onClick={() => { setMinimized(current => !current) }}
            >
              {minimized ? <IconChevronUpOutlineRegular size={18} /> : <IconChevronDownOutlineRegular size={18} />}
            </button>
            <button
              type="button" className={css.iconButton}
              aria-label={t(pending.dismissal === 'hide' ? 'nav.close' : 'nav.cancel')}
              title={t(pending.dismissal === 'hide' ? 'nav.close' : 'nav.cancel')}
              disabled={busy !== null} onClick={dismissFlow}
            >
              <IconCloseOutlineRegular size={15} />
            </button>
          </div>
        </header>

        {!minimized && (
          <>
            <div
              ref={answerSurface}
              className={css.body}
              data-question-scroll
              onFocusCapture={focusAnswerSurface}
              onBlurCapture={blurAnswerSurface}
            >
              <div className={css.questionTitle} data-expanded={expanded.has('question') || undefined}>
                <h2
                  className={clsx(css.title, css.titlePreview)}
                  id={`question-${pending.key}-${String(index)}`}
                >
                  {question.question}
                </h2>
                <Tooltip label={questionToggleLabel} side="top" portal>
                  <button
                    type="button"
                    className={clsx(css.iconButton, css.copyToggle, css.questionToggle)}
                    aria-label={questionToggleLabel}
                    aria-expanded={expanded.has('question')}
                    aria-controls={`question-${pending.key}-${String(index)}`}
                    aria-describedby={`question-${pending.key}-${String(index)}`}
                    onClick={() => { toggleCopy('question') }}
                  >
                    {expanded.has('question') ? <IconChevronUpOutlineRegular /> : <IconChevronDownOutlineRegular />}
                  </button>
                </Tooltip>
              </div>
              {question.detail !== undefined && (
                <div className={css.detail}><MarkdownText text={question.detail} labels={markdownLabels} /></div>
              )}
              <div className={css.options} role={question.multiSelect === true ? 'group' : 'radiogroup'}>
                {(question.options ?? []).map((option, optionIndex) => {
                  const selected = draft.selected.includes(option.label)
                  const display = parseRecommendedLabel(option.label)
                  const hasDescription = option.description !== undefined && option.description.trim() !== ''
                  const descriptionExpanded = expanded.has(optionIndex)
                  const descriptionToggleLabel = t(descriptionExpanded ? 'text.collapse' : 'text.expand')
                  const descriptionId = `${descriptionIdPrefix}-question-${String(index)}-option-${String(optionIndex)}-description`
                  return (
                    <div
                      key={`${option.label}-${String(optionIndex)}`}
                      className={clsx(
                        css.optionRow,
                        !locked && css.optionRowInteractive,
                        selected && question.multiSelect !== true && css.optionSelected,
                      )}
                      data-option-row
                      data-expanded={descriptionExpanded || undefined}
                    >
                      <button
                        type="button"
                        className={css.option}
                        role={question.multiSelect === true ? 'checkbox' : 'radio'}
                        aria-checked={selected}
                        aria-label={display.label}
                        aria-describedby={hasDescription ? descriptionId : undefined}
                        disabled={locked}
                        onClick={() => { choose(option.label) }}
                        onKeyDown={(event) => {
                          if (event.key !== 'Enter') return
                          event.preventDefault()
                          submitDrafts(drafts)
                        }}
                      >
                        {question.multiSelect === true
                          ? (
                            <span className={clsx(css.checkbox, selected && css.checkboxChecked)} aria-hidden="true">
                              {selected && <IconCheckOutlineRegular size={12} />}
                            </span>
                          )
                          : <span className={css.number}>{optionIndex + 1}</span>}
                        <span className={css.optionCopy}>
                          <span className={css.optionLine} data-option-line>
                            <span className={css.optionLabel}>{display.label}</span>
                            {display.recommended && (
                              <span className={css.badge}>{t('option.recommended')}</span>
                            )}
                          </span>
                          {hasDescription && (
                            <span id={descriptionId} className={css.description} data-option-description>
                              {option.description}
                            </span>
                          )}
                        </span>
                      </button>
                      {hasDescription && (
                        <Tooltip label={descriptionToggleLabel} side="top" portal>
                          <button
                            type="button"
                            className={clsx(css.iconButton, css.copyToggle, css.descriptionToggle)}
                            aria-label={descriptionToggleLabel}
                            aria-expanded={descriptionExpanded}
                            aria-controls={descriptionId}
                            aria-describedby={descriptionId}
                            onClick={() => { toggleCopy(optionIndex) }}
                          >
                            {descriptionExpanded ? <IconChevronUpOutlineRegular /> : <IconChevronDownOutlineRegular />}
                          </button>
                        </Tooltip>
                      )}
                    </div>
                  )
                })}

                {review !== undefined && draft.skipped && (
                  <p className={css.reviewNote}>{t('review.skipped')}</p>
                )}

                {/* A review card keeps the free-text field only when the
                    recorded answer used it; an empty disabled box with a
                    placeholder would read as somewhere to type. */}
                {(review === undefined || draft.custom !== '') && (hasOptions
                  ? <InlineAnswerRow custom={draft.custom} selectedCount={draft.selected.length}
                    multiSelect={question.multiSelect === true} locked={locked} onChange={draftCustom}
                    onKeyDown={continueFromCustom} t={t} />
                  : (
                    <CustomAnswerField
                      // A missing countdown does not imply an indefinite request:
                      // a timed request can still be awaiting its claim's first frame.
                      autoFocus={canSubmit && countdown === undefined && card.autoReject === undefined
                        && !locked && !focusedQuestions.current.has(index)}
                      index={index}
                      answered={focusedQuestions}
                      variant="block"
                      value={draft.custom}
                      disabled={locked}
                      placeholder={t('custom.placeholder')}
                      onChange={draftCustom}
                      onKeyDown={continueFromCustom}
                    />
                  ))}
              </div>
            </div>

            <footer className={css.footer}>
              <div className={css.pager}>
                <button
                  type="button" className={css.iconButton} aria-label={t('nav.prev')}
                  disabled={index === 0 || busy !== null}
                  onClick={() => { replaceProgress(index - 1, drafts); setError(null) }}
                >
                  <IconChevronLeftOutlineRegular />
                </button>
                <span className={css.progress}>{index + 1} / {questions.length}</span>
                <button
                  type="button" className={css.iconButton} aria-label={t('nav.next')}
                  disabled={index === questions.length - 1 || busy !== null}
                  onClick={() => { replaceProgress(index + 1, drafts); setError(null) }}
                >
                  <IconChevronRightOutlineRegular />
                </button>
              </div>
              <div className={css.feedback} role="status">
                {error === null ? null : 'key' in error ? t(error.key) : error.text}
              </div>
              {/* A review card has nothing to send: the pager alone walks the record. */}
              {review === undefined && (
                <div className={css.footerActions}>
                  <Button variant="outline" disabled={busy !== null} onClick={skipQuestion}>
                    {t('action.skip')}
                  </Button>
                  <Button
                    variant="primary"
                    disabled={busy !== null || !answered(draft) || (index === questions.length - 1 && !canSubmit)}
                    onClick={continueFlow}
                  >
                    {busy === 'answer'
                      ? t('submitting')
                      : index === questions.length - 1 ? t('submit') : t('action.next')}
                  </Button>
                </div>
              )}
            </footer>
          </>
        )}
      </section>
    </div>
  )
}
