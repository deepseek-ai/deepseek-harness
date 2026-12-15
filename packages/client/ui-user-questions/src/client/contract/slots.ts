/** Question composer props and one pending Remote waterfall response. */
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
// The client module declares the conversation.composer SlotMap entry required by PropsRuntime.
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  AskUserQuestionAnswer, AskUserQuestionAnswerItem, AskUserQuestionItem, UserQuestionState,
} from '@deepseek-ai/dsh-user-questions/types'
import type { createQuestionDraftStore } from '../draft-store.ts'

declare module '@deepseek-ai/dsh-client-ui-session/client' {
  interface SessionPendingInteractionMap {
    /** Pending question or plan-review request. */
    question: PendingQuestion
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /** Actions for the exact plan under review; approval remains with the question composer. */
    'conversation.plan-review.actions': { kind: 'list'; scope: 'session'; owner: { review: PlanReview; requestKey: PendingQuestion['key'] } }
  }
}

/** One structured answer batch covering every question of the request. */
export type QuestionAnswer = AskUserQuestionAnswer

/** One question of the request. */
type QuestionItem = AskUserQuestionItem

/** One option the asker offered on a question. */
type QuestionOption = NonNullable<QuestionItem['options']>[number]

/* jscpd:ignore-start -- Question and Approval intentionally own independent pending-settlement lifecycles. */
function settlePendingComposer(settle: () => void, failureMessage: string): Promise<void> {
  try {
    settle()
    return Promise.resolve()
  } catch (error) {
    return Promise.reject(error instanceof Error
      ? error
      : new Error(failureMessage, { cause: error }))
  }
}
/* jscpd:ignore-end */

/**
 * A request narrowed to the `plan-review` presentation intent: everything the
 * decision card renders and answers with, so the panel never re-reads the
 * request fields. `approve` and `decline` are the asker's own options — an
 * answer must carry one of those labels verbatim — and `plan` is the markdown
 * body under review.
 */
export interface PlanReview {
  /** The reviewed question's id, echoed in the answer. */
  id: string
  /** The question text, kept as the card's accessible name. */
  question: string
  /** The plan markdown under review. */
  plan: string
  /** Logged tool invocation used to reopen this plan. */
  callId?: ToolCallId
  /** The option that approves the plan. */
  approve: QuestionOption
  /** The option that declines it; absent when the asker offered no other option. */
  decline?: QuestionOption
}

/**
 * Narrow a request to a renderable plan review, or return undefined to leave it
 * to the generic question flow.
 *
 * The card offers approval and a return to the composer for change requests.
 * It accepts one question carrying the plan as detail and the named approve
 * option, with at most one alternative and no multi-select. Larger choices
 * remain in the generic question flow.
 *
 * @param questions - the request's whole question batch.
 * @returns The narrowed review, or undefined when the generic flow owns it.
 */
export function planReviewOf(questions: readonly QuestionItem[]): PlanReview | undefined {
  if (questions.length !== 1) return undefined
  // Length-checked above; the index read is the narrowing tax, not a guess.
  const question = questions[0] as QuestionItem
  const intent = question.intent
  if (intent?.kind !== 'plan-review' || question.detail === undefined) return undefined
  if (question.multiSelect === true) return undefined
  const options = question.options ?? []
  if (options.length > 2) return undefined
  const approve = options.find(option => option.label === intent.approve)
  if (approve === undefined) return undefined
  const decline = options.find(option => option.label !== intent.approve)
  return {
    id: question.id,
    question: question.question,
    plan: question.detail,
    ...(intent.callId === undefined ? {} : { callId: intent.callId }),
    approve,
    ...(decline === undefined ? {} : { decline }),
  }
}


/** Reload-unique prefix so an unnamed legacy card cannot reuse a persisted draft. */
const unnamedQuestionPrefix = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)),
  byte => byte.toString(16).padStart(2, '0')).join('')
let nextQuestionKey = 0

/** Rejection codes a Client returns through the waterfall; the wire preserves `name` and `code`. */
export type QuestionRejectionCode = 'ASK_ABORTED' | 'ASK_CANCELLED' | 'ASK_TIMED_OUT'

const rejectionMessages: Record<QuestionRejectionCode, string> = {
  ASK_ABORTED: 'ask_user_question was aborted before the user answered',
  ASK_CANCELLED: 'the user cancelled ask_user_question',
  ASK_TIMED_OUT: 'ask_user_question timed out before the user answered',
}

/** Create a wire-preserved user-question rejection. */
function questionError(code: QuestionRejectionCode): Error {
  const error = new Error(rejectionMessages[code]) as Error & { code: string }
  error.name = 'UserQuestionError'
  error.code = code
  return error
}

/** One live Host waterfall attached to a card; it settles once and then detaches. */
export interface QuestionWaterfallChannel {
  /** Client-clock deadline in epoch milliseconds; absent for an untimed or already-held question. */
  readonly deadline: number | undefined
  /** Timeout outcome when a Host timeout backs this channel. */
  readonly onExpire?: 'continue' | 'reject'
  /** Notify the Host to permanently hold the timeout; resolves to whether Host confirmed the hold. */
  readonly hold?: () => Promise<boolean>
  /** Resolve the Host waterfall with the whole answer batch. */
  resolve(answer: QuestionAnswer): void
  /** Reject the Host waterfall with a wire-preserved code. */
  reject(code: Exclude<QuestionRejectionCode, 'ASK_ABORTED'>): void
  /** Hand the request to the next waterfall listener. */
  delegate(): void
}

/** The Remote answer path of a continued question. */
export interface QuestionRpcChannel {
  /** Steer the answer into the agent; false when the question is no longer continued. Rejects when a reply is already queued. */
  answer(answer: QuestionAnswer): Promise<boolean>
}

/** The composer seat a card occupies while it is visible. */
export interface QuestionSeat {
  /** Withdraw the card from the pending-interaction registry without ending the request. */
  hide(): void
}

/** One waterfall request as the Remote Event listener awaits it. */
export interface QuestionWaterfallRequest {
  readonly channel: QuestionWaterfallChannel
  /** Outcome returned to the Host: the answer, or a wire-preserved rejection. */
  readonly result: Promise<QuestionAnswer>
  /**
   * Test whether a rejection asks the listener to call `next()`.
   * @param reason - rejection received from {@link QuestionWaterfallRequest.result}.
   * @returns whether {@link QuestionWaterfallChannel.delegate} produced it.
   */
  isDelegation(reason: unknown): boolean
}

/**
 * Create the deferred one Remote Event listener settles through a card.
 * The request signal ends the channel with `ASK_ABORTED`; the Host ignores that
 * outcome for an event it already finished, so a cancel frame loses nothing.
 * @param deadline - Client-clock deadline in epoch milliseconds derived from the business claim's remaining duration.
 * @param signal - Delivery lifetime of the forwarded request.
 * @param onSettle - Called once with the channel when it settles, and whether the request signal ended it.
 * @param timeout - Optional Host timeout outcome (`onExpire`) and Host-side hold callback (`hold`).
 * @returns The channel to attach and the promise the listener awaits.
 */
export function createWaterfallRequest(
  deadline: number | undefined,
  signal: AbortSignal | undefined,
  onSettle: (channel: QuestionWaterfallChannel, withdrawn: boolean) => void,
  timeout?: { readonly onExpire?: 'continue' | 'reject'; readonly hold?: () => Promise<boolean> },
): QuestionWaterfallRequest {
  const completion = Promise.withResolvers<QuestionAnswer>()
  const delegated = Symbol('pending question delegated')
  let settled = false
  const finish = (settle: () => void, withdrawn = false): void => {
    if (settled) return
    settled = true
    signal?.removeEventListener('abort', onAbort)
    settle()
    onSettle(channel, withdrawn)
  }
  const onAbort = (): void => {
    finish(() => { completion.reject(questionError('ASK_ABORTED')) }, true)
  }
  const channel: QuestionWaterfallChannel = {
    deadline,
    ...(timeout?.onExpire === undefined ? {} : { onExpire: timeout.onExpire }),
    ...(timeout?.hold === undefined ? {} : { hold: timeout.hold }),
    resolve: (answer) => { finish(() => { completion.resolve(answer) }) },
    reject: (code) => { finish(() => { completion.reject(questionError(code)) }) },
    delegate: () => { finish(() => { completion.reject(delegated) }) },
  }
  if (signal !== undefined) {
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
  }
  return { channel, result: completion.promise, isDelegation: reason => reason === delegated }
}

/** Reactive card state read by every mounted presentation of one question. */
export interface QuestionCardSnapshot {
  /** Mirrors the projection row; `open` until the projection says otherwise. */
  readonly state: UserQuestionState
  /** User-visible foreground wait presentation. */
  readonly waitState: 'counting' | 'focused' | 'editing' | 'waiting' | 'continued'
  /**
   * Foreground countdown presentation, absent for a request that carried no
   * deadline. The card owns the ticking, so a hidden panel keeps counting and
   * still times out; `running` is false while a hold or an edit froze it.
   */
  readonly countdown: { readonly remainingMs: number; readonly running: boolean } | undefined
  /** Channel a submission would use right now. */
  readonly channel: 'waterfall' | 'rpc' | 'none'
  /**
   * Set once the card left the registry. The mounted composer then clears its
   * draft, except for a {@link PendingQuestion.withdrawn} request whose call is
   * not continued: it moves that draft's answers to the Session composer when it
   * unmounts.
   */
  readonly closed: boolean
}

/**
 * One answerable Client card. A card keyed by tool call is created by whichever
 * source arrives first, the forwarded waterfall or the Session projection, and
 * removed only when the projection no longer lists the call.
 */
export class PendingQuestion {
  /** Presentation discriminator used by Session pending-interaction consumers. */
  readonly kind: 'question' | 'plan-review'
  /** Render identity and request key for the Session-scoped draft store. */
  readonly key: string
  /** Agent/Session identity owning the request. */
  readonly sessionId: SessionId
  /** The request's question list. */
  readonly questions: readonly AskUserQuestionItem[]
  /** Tool call identity; absent for a blocking request that carried no `wait`. */
  readonly callId: ToolCallId | undefined
  /**
   * Recorded answers of a call that already settled. Present only on a
   * read-only review card, which the tool call row builds from its own
   * transcript so a finished question can be read back in the panel that
   * asked it. Such a card has no answer channel and no countdown.
   */
  readonly review: readonly AskUserQuestionAnswerItem[] | undefined
  /**
   * What closing the panel does. A card keyed by tool call stays reachable
   * from its tool call row, so closing only withdraws the panel (`hide`) and
   * persists nothing. A card the Host never named has no way back, so closing
   * it ends the request (`cancel`).
   */
  readonly dismissal: 'hide' | 'cancel'

  #state: UserQuestionState = 'open'
  #waterfall: QuestionWaterfallChannel | undefined
  #rpc: QuestionRpcChannel | undefined
  #seat: QuestionSeat | undefined
  #timedWait = false
  #timer: ReturnType<typeof setInterval> | undefined
  #deadline: number | undefined
  #remainingMs: number | undefined
  #focused = false
  #engaged = false
  #held = false
  #holding = false
  #closed = false
  #withdrawn = false
  #answersMoved = false
  readonly #siblings: (() => readonly string[]) | undefined
  readonly #listeners = new Set<() => void>()
  #snapshot: QuestionCardSnapshot

  /**
   * @param sessionId - Agent/Session identity owning the request.
   * @param questions - complete question batch.
   * @param callId - tool call identity when the Host named one.
   * @param siblings - keys of every card currently registered for the Session, for draft pruning.
   * @param review - recorded answers of a settled call, making this a read-only card.
   */
  constructor(
    sessionId: SessionId,
    questions: readonly AskUserQuestionItem[],
    callId?: ToolCallId,
    siblings?: () => readonly string[],
    review?: readonly AskUserQuestionAnswerItem[],
  ) {
    this.sessionId = sessionId
    this.questions = questions
    this.kind = planReviewOf(questions) === undefined ? 'question' : 'plan-review'
    this.callId = callId
    this.review = review
    this.dismissal = callId === undefined ? 'cancel' : 'hide'
    this.#siblings = siblings
    if (callId === undefined) nextQuestionKey += 1
    this.key = callId === undefined
      ? `question:${unnamedQuestionPrefix}:${String(nextQuestionKey)}`
      : PendingQuestion.keyOf(sessionId, callId)
    this.#snapshot = this.createSnapshot()
  }

  /**
   * Card key of a tool call, shared by every source that names one. The Host
   * request and the Session projection carry the branded `ToolCallId`; a
   * transcript row carries the same wire value as a plain string.
   * @param sessionId - owning Session.
   * @param callId - tool call identity, branded or as a transcript spells it.
   * @returns the render identity and draft key.
   */
  static keyOf(sessionId: SessionId, callId: string): string {
    return `question:${String(sessionId)}:${callId}`
  }

  /**
   * Draft keys that are still live in this Session, this card included.
   * @returns keys the draft store must keep; everything else is stale.
   */
  liveKeys(): readonly string[] {
    return this.#siblings?.() ?? [this.key]
  }

  /** Subscribe to card state changes. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  /** Read the stable current card state. */
  readonly snapshot = (): QuestionCardSnapshot => this.#snapshot

  /** Observable snapshot read by the renderer's keyed Hook. */
  readonly getSnapshot = this.snapshot

  private createSnapshot(): QuestionCardSnapshot {
    const channel = this.#waterfall !== undefined
      ? 'waterfall'
      : this.#state === 'continued' && this.#rpc !== undefined ? 'rpc' : 'none'
    const waitState = this.#state === 'continued'
      ? 'continued'
      : this.#held ? 'waiting'
        : this.#engaged ? 'editing'
          : this.#focused ? 'focused' : 'counting'
    return {
      state: this.#state,
      waitState,
      countdown: this.#timedWait
        ? {
          remainingMs: this.#deadline === undefined
            ? this.#remainingMs ?? 0
            : Math.max(0, this.#deadline - Date.now()),
          running: this.#deadline !== undefined,
        }
        : undefined,
      channel,
      closed: this.#closed,
    }
  }

  private publish(): void {
    this.#snapshot = this.createSnapshot()
    this.#reschedule()
    for (const listener of this.#listeners) listener()
  }

  /**
   * Own the countdown here rather than in a mounted component: the panel can be
   * hidden and remounted while the request stands, and a timer that died with
   * the component would leave the tool call waiting past its deadline.
   */
  #reschedule(): void {
    const counting = this.#deadline !== undefined
      && (this.#waterfall?.onExpire !== 'reject' || Date.now() < this.#deadline)
    const wanted = counting && !this.#closed
    if (wanted === (this.#timer !== undefined)) return
    if (!wanted) {
      clearInterval(this.#timer)
      this.#timer = undefined
      return
    }
    this.#timer = setInterval(() => { this.#tick() }, 1000)
  }

  #tick(): void {
    const deadline = this.#deadline
    /* v8 ignore next -- #reschedule clears the interval in the same publish that drops the deadline. */
    if (deadline === undefined) return
    if (Date.now() >= deadline) {
      if (this.#waterfall?.onExpire === 'reject') {
        this.publish()
        return
      }
      this.timeout()
      return
    }
    this.publish()
  }

  /**
   * Attach the live waterfall of a forwarded request.
   * @param channel - request channel created by {@link createWaterfallRequest}.
   */
  attachWaterfall(channel: QuestionWaterfallChannel): void {
    this.#waterfall = channel
    this.#withdrawn = false
    this.#holding = false
    this.#timedWait = channel.deadline !== undefined || channel.onExpire !== undefined
    if (channel.onExpire !== undefined && channel.deadline === undefined) {
      this.#held = true
    }
    let requestHostHold = false
    if (channel.onExpire === 'reject') {
      if (!this.#held) {
        this.#deadline = channel.deadline
        if (this.#focused || this.#engaged) {
          this.#focused = false
          this.#engaged = false
          requestHostHold = true
        }
      }
    } else if (!this.#held && !this.#engaged) {
      this.#deadline = channel.deadline
      if (this.#focused && channel.deadline !== undefined) {
        this.#remainingMs = Math.max(0, channel.deadline - Date.now())
        this.#deadline = undefined
      }
    }
    this.publish()
    if (requestHostHold) this.takeTime()
  }

  /**
   * Drop a waterfall channel that settled or was cancelled; the card stays.
   * @param channel - the channel that ended.
   * @param withdrawn - whether the request ended before this Client settled it.
   */
  detachWaterfall(channel: QuestionWaterfallChannel, withdrawn = false): void {
    if (this.#waterfall !== channel) return
    this.#waterfall = undefined
    this.#withdrawn = withdrawn
    this.#holding = false
    this.#timedWait = false
    this.#deadline = undefined
    this.publish()
  }

  /**
   * Whether the attached waterfall's Host timeout rejects on expiry (`onExpire: 'reject'`).
   * @returns true while a reject-on-expire waterfall is attached.
   */
  rejectOnExpire(): boolean {
    return this.#waterfall?.onExpire === 'reject'
  }

  /**
   * Whether a live waterfall is attached.
   * @returns whether the pending Host request still accepts settlement.
   */
  hasWaterfall(): boolean {
    return this.#waterfall !== undefined
  }

  /**
   * Whether the last live request ended before this Client settled it: the Host
   * withdrew it, as a `run_code` deadline or a stopped turn does, another Client
   * answered it, or its delivery was lost.
   * @returns the outcome of the last detached request; false while one is attached.
   */
  withdrawn(): boolean {
    return this.#withdrawn
  }

  /**
   * Mark this card's answers as moved to the Session composer. Every mounted
   * presentation of a closed, withdrawn card asks as it leaves; only the first moves them.
   * @returns false when another presentation already moved them.
   */
  markAnswersMoved(): boolean {
    if (this.#answersMoved) return false
    this.#answersMoved = true
    return true
  }

  /**
   * Attach the Remote answer path used once the question is continued.
   * @param channel - Remote calls bound to this Session and call.
   */
  attachRpc(channel: QuestionRpcChannel): void {
    this.#rpc = channel
    this.publish()
  }

  /**
   * Attach the composer seat this card is published into.
   * @param seat - withdrawal of the published panel, owned by the card registry.
   */
  attachSeat(seat: QuestionSeat): void {
    this.#seat = seat
  }

  /**
   * Copy the projection row state.
   * @param state - `open` or `continued`.
   */
  setState(state: UserQuestionState): void {
    if (this.#state === state) return
    this.#state = state
    this.publish()
  }

  /**
   * Stop this Client's countdown indefinitely. When a Host-backed `hold` callback is attached,
   * keeps the live countdown visible until Host confirms and allows retry if delivery fails.
   */
  readonly takeTime = (): void => {
    if (this.#held) return
    const hold = this.#waterfall?.hold
    if (hold === undefined) {
      this.#held = true
      this.#focused = false
      this.#remainingMs = undefined
      this.#deadline = undefined
      this.publish()
      return
    }
    if (this.#holding) return
    this.#holding = true
    const channel = this.#waterfall
    void hold().then(
      (confirmed) => {
        if (this.#waterfall !== channel) return
        this.#holding = false
        if (confirmed) this.markHeld()
      },
      () => {
        if (this.#waterfall !== channel) return
        this.#holding = false
      },
    )
  }

  /** Stop this Client's countdown after the Host confirms or broadcasts that the timeout is held. */
  markHeld(): void {
    this.#holding = false
    if (this.#held) return
    this.#held = true
    this.#focused = false
    this.#remainingMs = undefined
    this.#deadline = undefined
    this.publish()
  }

  /**
   * Record focus even before the request arrives, freezing a pristine countdown once attached.
   * For a Host-enforced reject timeout, requests a Host hold instead of pausing locally.
   * @param now - current Client epoch time.
   */
  holdFocus(now = Date.now()): void {
    if (this.rejectOnExpire()) {
      this.takeTime()
      return
    }
    if (this.#held || this.#engaged || this.#focused) return
    this.#remainingMs = this.#deadline === undefined ? undefined : Math.max(0, this.#deadline - now)
    this.#deadline = undefined
    this.#focused = true
    this.publish()
  }

  /**
   * Resume a pristine countdown after the answer surface loses focus.
   * @param now - current Client epoch time.
   */
  releaseFocus(now = Date.now()): void {
    if (!this.#focused) return
    this.#focused = false
    this.#deadline = this.#timedWait && this.#remainingMs !== undefined ? now + this.#remainingMs : undefined
    this.#remainingMs = undefined
    this.publish()
  }

  /**
   * Keep the first edited draft answerable without a foreground deadline.
   * For a Host-enforced reject timeout, requests a Host hold instead of clearing locally.
   * @param now - current Client epoch time used to preserve the remaining duration.
   */
  engage(now = Date.now()): void {
    if (this.rejectOnExpire()) {
      this.takeTime()
      return
    }
    if (this.#held || this.#engaged) return
    if (this.#remainingMs === undefined && this.#deadline !== undefined) {
      this.#remainingMs = Math.max(0, this.#deadline - now)
    }
    this.#engaged = true
    this.#focused = false
    this.#deadline = undefined
    this.publish()
  }

  /** Local countdown reached zero: settle the waterfall with `ASK_TIMED_OUT`, keep the card. */
  timeout(): void {
    if (this.#held || this.#engaged || this.#focused) return
    const channel = this.#waterfall
    if (channel === undefined) return
    this.#waterfall = undefined
    this.#timedWait = false
    this.#deadline = undefined
    channel.reject('ASK_TIMED_OUT')
    this.publish()
  }

  /** Hand a live waterfall to the next listener when this presentation domain unloads. */
  delegate(): void {
    this.#waterfall?.delegate()
  }

  /** Mark the card removed from the registry; the mounted composer clears or moves its draft. */
  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.publish()
  }

  /**
   * Submit the whole answer batch through the live waterfall, or through the
   * Remote path once the question is continued.
   * @param answer - complete structured answer batch.
   */
  answer(answer: QuestionAnswer): Promise<void> {
    const waterfall = this.#waterfall
    if (waterfall !== undefined) {
      return settlePendingComposer(() => { waterfall.resolve(answer) }, 'pending question settlement failed')
    }
    const rpc = this.#rpc
    if (this.#state === 'continued' && rpc !== undefined) {
      return rpc.answer(answer).then((accepted) => {
        if (!accepted) throw new Error('this question is no longer answerable')
      })
    }
    return Promise.reject(new Error('no channel accepts an answer yet'))
  }

  /**
   * Close the panel. A tool-call-keyed card only leaves the composer seat: the
   * request stands, the countdown keeps running here, and the tool call row
   * reopens it. A card the Host never named ends its request instead, because
   * nothing could bring it back.
   */
  dismiss(): Promise<void> {
    if (this.dismissal === 'hide') {
      return settlePendingComposer(() => { this.#seat?.hide() }, 'pending question hide failed')
    }
    const waterfall = this.#waterfall
    if (waterfall === undefined) return Promise.reject(new Error('no channel accepts a cancellation yet'))
    return settlePendingComposer(() => { waterfall.reject('ASK_CANCELLED') }, 'pending question cancellation failed')
  }
}

/** Pending value returned by the composer-chain selector. */
export type QuestionWait = PendingQuestion

/**
 * Full component props: the framework runtime share (chain currency +
 * session/global standard kit) plus the chain `matched` share — the entry's
 * selector result, already narrowed to the question carrier — plus the
 * standard locale seat; the carrier plus the domain face above carry the
 * whole behavior surface.
 */
export type QuestionComposerProps =
  PropsRuntime<'conversation.composer'>
  & PropsStore<ReturnType<typeof createQuestionDraftStore>>
  & PropsRenderSlots<'conversation.plan-review.actions'>
  & InjectFace<{
    keyedHooks: { questionCard: (key: string) => PendingQuestion | undefined }
    /** Add text as new paragraphs after the Session composer's draft; a composer that is sending, or a released Session, drops it. */
    appendToDraft: (text: string) => void
  }>
  & { matched: QuestionWait }
  & PropsLocale<'question'>
