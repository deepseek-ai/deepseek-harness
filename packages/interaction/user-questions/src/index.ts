/**
 * Service Definition for the user-questions capability seam (`ctx.userQuestions`): a UI-backed service for
 * pausing an agent tool call until the human answers a question. The model-
 * facing tool lives in `@deepseek-ai/dsh-tool-ask-user`; UI packages compose
 * answerers on the Agent-scoped Cordis waterfall.
 *
 * @module @deepseek-ai/dsh-user-questions
 */

import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { Context, Service } from '@deepseek-ai/cordis'
import { emitAgentEvent, type Agent, type AgentPauseId, type AgentPauseReason } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, HarnessError, type MessageId, type ToolCallId, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { scopeTarget } from '@deepseek-ai/dsh-scope'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import z from '@deepseek-ai/schemastery'
import { userQuestionProjectionDefinition, type UserQuestionProjectionState } from './projection.ts'
import { QuestionDeadline } from './question-deadline.ts'
import { TimedQuestionWait } from './timed-wait.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    userQuestions: UserQuestionService
  }
}

import type {
  AskUserQuestionAnswer, AskUserQuestionItem, AskUserQuestionRequestEvent, PendingUserQuestion, QuestionTimeoutEvent,
  QuestionTimeoutId,
} from './types.ts'

export type {
  AskUserQuestionAnswer, AskUserQuestionAnswerItem, AskUserQuestionIntent, AskUserQuestionItem,
  AskUserQuestionOption, PendingUserQuestion, QuestionTimeoutEvent, QuestionTimeoutId,
  SettledUserQuestion, UserQuestionProjectionView, UserQuestionState,
} from './types.ts'
export { isTimedAskUserQuestionSchema, TIMED_WAIT_PARAMETER } from './projection.ts'

/** Request for a human answer. */
export type AskUserQuestionRequest = Omit<AskUserQuestionRequestEvent, 'wait' | 'timeout'> & ({
  wait?: NonNullable<AskUserQuestionRequestEvent['wait']>
  timeoutMs?: never
} | {
  wait?: never
  /** Positive Host timeout in milliseconds. Without a timeout, the request waits indefinitely. */
  timeoutMs: number
})

/** Timed ask result returned when the foreground answer window closes. */
export type TimedUserQuestionResult = AskUserQuestionAnswer | { pending: true; callId: ToolCallId }

/** Stable error taxonomy for user-questions failures. */
export class UserQuestionError extends HarnessError {
  constructor(message: string, code: string, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'UserQuestionError'
  }
}

function validateTimeout(timeoutMs: number): void {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new UserQuestionError('timeout must fit a positive platform timer', 'BAD_TIMEOUT')
  }
}

function abortedQuestion(cause?: unknown): UserQuestionError {
  return new UserQuestionError(
    'ask_user_question was aborted before the user answered',
    'ASK_ABORTED',
    cause === undefined ? undefined : { cause },
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function restoreUserQuestionError(reason: unknown): unknown {
  if (reason instanceof UserQuestionError) return reason
  if (isRecord(reason)
    && reason.name === 'UserQuestionError'
    && typeof reason.message === 'string'
    && typeof reason.code === 'string') {
    return new UserQuestionError(reason.message, reason.code, { cause: reason })
  }
  return reason
}

function pauseReasonFor(questions: readonly AskUserQuestionItem[]): AgentPauseReason {
  let reason: AgentPauseReason = 'question'
  for (const question of questions) {
    const intent = question.intent
    if (intent === undefined) continue
    if (intent.kind === 'approval') return 'approval'
    reason = 'plan-review'
  }
  return reason
}

type QueuedReply = { messageId: MessageId; claimedTurn?: number }

/** `ctx.userQuestions`: validation plus the scoped answerer waterfall. */
export class UserQuestionService extends TypertRemoteService {
  static Config = z.object({})
  private userQuestionProjectionHandle: ProjectionHandle<UserQuestionProjectionState> | undefined
  private readonly deadlines = new Map<QuestionTimeoutId, { agent: Agent | undefined; deadline: QuestionDeadline }>()
  private readonly waits = new Map<Agent, Map<ToolCallId, TimedQuestionWait>>()
  private readonly queuedReplies = new WeakMap<Session, Map<ToolCallId, QueuedReply>>()

  constructor(ctx: Context) {
    super(ctx, 'userQuestions')
    ctx.effect(() => () => {
      for (const calls of this.waits.values()) {
        for (const wait of calls.values()) wait.close(abortedQuestion())
      }
      this.waits.clear()
      for (const { deadline } of this.deadlines.values()) deadline.close(abortedQuestion())
      this.deadlines.clear()
    }, 'userQuestions: foreground waits')
    ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
      const source = message.source
      if (source.kind !== 'user-question-reply') return
      const calls = this.queuedReplies.get(agent.session) ?? new Map<ToolCallId, QueuedReply>()
      const reply = calls.get(source.callId)
      if (reply === undefined) {
        calls.set(source.callId, { messageId: message.id, claimedTurn: turn })
        this.queuedReplies.set(agent.session, calls)
      } else if (reply.messageId === message.id) {
        reply.claimedTurn = turn
      }
    }, { global: true })
    ctx.on('agent/inbox/discarded', ({ agent, message }) => {
      const source = message.source
      if (source.kind === 'user-question-reply') this.releaseReply(agent.session, source.callId, message.id)
    }, { global: true })
    ctx.on('session/event', (session, event) => {
      if (event.type === 'user/message') {
        const source = event.data.source
        if (source.kind === 'user-question-reply') this.releaseReply(session, source.callId, event.data.id)
      } else if (event.type === 'turn/end') {
        const calls = this.queuedReplies.get(session)
        if (calls === undefined) return
        for (const [callId, reply] of calls) {
          if (reply.claimedTurn === event.data.turn) calls.delete(callId)
        }
      }
    }, { global: true })
  }

  private releaseReply(session: Session, callId: ToolCallId, messageId: MessageId): void {
    const calls = this.queuedReplies.get(session)
    if (calls?.get(callId)?.messageId !== messageId) return
    calls.delete(callId)
  }

  protected async [Service.init](): Promise<void> {
    const binding = this.ctx.inject(['sessionProjections'], async (ctx) => {
      this.userQuestionProjectionHandle = await ctx.sessionProjections.register(userQuestionProjectionDefinition)
      return () => { this.userQuestionProjectionHandle = undefined }
    })
    if (this.ctx.get('sessionProjections') !== undefined) await binding
  }

  private assertLiveRoot(agent: Agent): void {
    const agents = this.ctx.get('agents')
    if (agents === undefined || agents.get(agent.id) !== agent) {
      throw new UserQuestionError(
        'human interaction requires the exact live calling agent when an agent is supplied',
        'CALLER_NOT_LIVE')
    }
    if (agent.session.header.origin === 'subagent') {
      throw new UserQuestionError(
        'human interaction is unavailable while the calling agent is owned by another live agent; '
        + "include the unresolved question or decision in the child agent's final result",
        'DELEGATED_CALLER')
    }
  }

  private continued(agent: Agent): readonly PendingUserQuestion[] {
    return this.userQuestionProjectionHandle?.stateOf(agent.session).questions.active.filter(question => question.state === 'continued') ?? []
  }

  /**
   * Answer a continued question. The reply is steered into the agent as a
   * user message whose source names the call; that message is also the
   * record that closes the question in the projection.
   *
   * The only call this method can answer is one the projection lists as
   * `continued` on this Session, and it steers a user message into the running
   * turn, so it speaks for the person the Session runs for. A LiveShare reader
   * reaches it through the Session read role, which is safe only while an
   * approval question cannot become `continued`: the projection tracks only
   * calls made under the timed `ask_user_question` schema, and a call becomes
   * `continued` only by returning the pending result a timed wait produces (or,
   * for PTC, a pending dispatch) or by resume repair recording
   * `TOOL_OUTCOME_UNKNOWN` for a call the process never finished. Plan review
   * (`plan-review`) and the CUA approvals (`approval`) reach `ctx.userQuestions.ask`
   * without a `wait` and without a `timeout`, so their result is a settled
   * answer, an abort, or a failure, never a pending result, and they stay out
   * of the projection. A future approval surface must keep asking without
   * `wait`/`timeout`, or it must gain its own owner-only gate; giving it a timed
   * form makes an approval answerable by a share viewer.
   * @param agent - Live root agent for the owning Session.
   * @param callId - Continued question identity.
   * @param answer - Complete structured answer batch, one item per question of the call.
   * @returns Whether the question is still continued (`false` when this Session
   *   lists no such continued call, or its composition carries no Session
   *   projections); an accepted reply stays queued until the agent admits its
   *   user message.
   * @throws {UserQuestionError} `BAD_ANSWER` when the batch does not name each
   *   question of the call exactly once, or `REPLY_QUEUED` when a reply is
   *   already waiting for admission.
   */
  @Remote
  answer(agent: Agent, callId: ToolCallId, answer: AskUserQuestionAnswer): boolean {
    this.assertLiveRoot(agent)
    // The projection is the authorization: its `continued` entries are exactly the
    // timed asks still answerable, and an approval ask never enters it. Reading the
    // fold directly also keeps this method off any answerer a viewer could install.
    const question = this.continued(agent).find(item => item.callId === callId)
    if (question === undefined) return false
    const queued = this.queuedReplies.get(agent.session)
    const matches = (message: UserMessage): boolean =>
      message.source.kind === 'user-question-reply' && message.source.callId === callId
    if (queued?.has(callId) || agent.inbox.nextTurn.some(matches) || agent.inbox.nextStep.some(matches)) {
      throw new UserQuestionError('a reply is already queued for this question', 'REPLY_QUEUED')
    }
    // The gateway validated the batch's shape from the type; the model-facing
    // contract also promises one item per question, which only this owner of
    // the asked questions can check before the batch reaches the model.
    const answered = new Set(answer.answers.map(item => item.id))
    if (answered.size !== answer.answers.length
      || question.questions.length !== answer.answers.length
      || !question.questions.every(item => answered.has(item.id))) {
      throw new UserQuestionError(
        `the answer batch for ${callId} must name each of its ${String(question.questions.length)} questions exactly once`,
        'BAD_ANSWER')
    }
    const message = createUserMessage({
      source: { kind: 'user-question-reply', callId, outcome: 'answered' },
      content: [{
        type: 'text',
        text: JSON.stringify({
          kind: 'answer_to_pending_question', tool: 'ask_user_question', callId,
          questions: question.questions, answers: answer.answers,
        }),
      }],
    })
    const calls = queued ?? new Map<ToolCallId, QueuedReply>()
    calls.set(callId, { messageId: message.id })
    this.queuedReplies.set(agent.session, calls)
    try {
      agent.steer(message)
    } catch (error: unknown) {
      this.releaseReply(agent.session, callId, message.id)
      throw error
    }
    return true
  }

  /**
   * Let one answer UI hold a live timed wait. Closing the stream releases its claim.
   * @param agent - Live root agent owning the question.
   * @param callId - Foreground tool call to attach to.
   * @param signal - Remote stream cancellation, including Client disconnect.
   * @returns One Host-computed remaining duration, or no frames once the wait ended.
   */
  @Remote({ mode: 'stream' })
  async *attachWait(agent: Agent, callId: ToolCallId, signal: AbortSignal): AsyncIterable<{ remainingMs: number }> {
    this.assertLiveRoot(agent)
    const wait = this.waits.get(agent)?.get(callId)
    if (wait !== undefined) yield* wait.attach(signal)
  }

  /**
   * Observe a blocking timeout without suspending it.
   * @param agent - Live root agent owning the request.
   * @param id - Timeout handle from the forwarded question.
   * @param signal - Client stream cancellation.
   * @returns Remaining duration and any subsequent hold, or no frames for an inactive request.
   */
  @Remote({ mode: 'stream' })
  async *watchTimeout(agent: Agent, id: QuestionTimeoutId, signal: AbortSignal): AsyncIterable<QuestionTimeoutEvent> {
    this.assertLiveRoot(agent)
    const entry = this.deadlines.get(id)
    if (entry?.agent === agent) yield* entry.deadline.watch(signal)
  }

  /**
   * Permanently disable a blocking timeout while keeping the question answerable.
   * @param agent - Live root agent owning the request.
   * @param id - Timeout handle from the forwarded question.
   * @returns Whether the deadline belongs to this agent and the question is still open.
   */
  @Remote
  holdTimeout(agent: Agent, id: QuestionTimeoutId): boolean {
    this.assertLiveRoot(agent)
    const entry = this.deadlines.get(id)
    return entry?.agent === agent && entry.deadline.hold()
  }

  /**
   * Foreground wait whose first settlement the Client decides: the Client
   * rejects with `ASK_TIMED_OUT` when its countdown ends, and this method maps
   * that code to the pending result.
   * @param request - Questions, live owner agent, and abort signal.
   * @param callId - Tool call identity the Client card is keyed by.
   * @param timeoutMs - Positive foreground wait in milliseconds.
   * @returns The answer when it arrives inside the window, otherwise a pending
   *   result, also when no connected Client claimed the request by the deadline.
   * @throws {UserQuestionError} `BAD_TIMEOUT` for a non-integer, non-positive,
   *   or oversized wait.
   */
  async askTimed(
    request: Omit<AskUserQuestionRequest, 'wait' | 'timeoutMs'> & { agent: Agent; timeoutMs?: never },
    callId: ToolCallId,
    timeoutMs: number,
  ): Promise<TimedUserQuestionResult> {
    validateTimeout(timeoutMs)
    this.assertLiveRoot(request.agent)
    const calls = this.waits.get(request.agent) ?? new Map<ToolCallId, TimedQuestionWait>()
    if (calls.has(callId)) throw new UserQuestionError('the question call already has a foreground wait', 'DUPLICATE_WAIT')
    const wait = new TimedQuestionWait(Date.now() + timeoutMs, request.signal,
      new UserQuestionError('ask_user_question timed out before the user answered', 'ASK_TIMED_OUT'))
    calls.set(callId, wait)
    this.waits.set(request.agent, calls)
    try {
      const inner: AskUserQuestionRequest = { ...request, signal: wait.signal, wait: { callId, timed: true } }
      this.validateAsk(inner)
      return await this.withPause(request.agent, request.questions, async () => {
        try {
          return await this.executeAsk(inner)
        } catch (error) {
          if (wait.signal.aborted) throw wait.signal.reason
          if (error instanceof UserQuestionError && error.code === 'NO_PROVIDER') {
            await wait.done
            throw wait.signal.reason
          }
          throw error
        }
      })
    } catch (error) {
      if (error instanceof UserQuestionError && error.code === 'ASK_TIMED_OUT') return { pending: true, callId }
      if (wait.signal.aborted) throw abortedQuestion(error)
      throw error
    } finally {
      wait.close(abortedQuestion())
      calls.delete(callId)
      if (calls.size === 0) this.waits.delete(request.agent)
    }
  }

  /**
   * Ask the scoped answerer waterfall and wait for the user's answer.
   *
   * When a caller supplies an agent, human interaction is valid only for the
   * exact live instance of an ordinary Session. Explicit subagent origin
   * rejects delegated callers; historical ordinary forks may retain parent
   * metadata and still ask normally.
   *
   * @param request Questions, owner agent, abort signal, and optional blocking timeout in milliseconds.
   * @returns The answer chosen or typed by the human.
   * @throws {UserQuestionError} code `ASK_ABORTED` when the supplied signal
   *   is already or becomes aborted, `ASK_TIMED_OUT` when an unheld deadline expires,
   *   `BAD_TIMEOUT` for an invalid platform timer duration, `CALLER_NOT_LIVE` when a supplied agent
   *   is not the registry's exact live instance, `DELEGATED_CALLER` when
   *   that live agent has subagent origin, or `PROVIDER_ERROR`, keeping the
   *   original message, when an answerer fails with a value that is not a
   *   `HarnessError`; a coded `HarnessError` from an answerer keeps its `name`
   *   and `code`.
   */
  async ask(request: AskUserQuestionRequest): Promise<AskUserQuestionAnswer> {
    this.validateAsk(request)
    if (request.agent === undefined) return this.executeAsk(request)
    return this.withPause(request.agent, request.questions, () => this.executeAsk(request))
  }

  private async withPause<T>(
    agent: Agent,
    questions: readonly AskUserQuestionItem[],
    run: () => Promise<T>,
  ): Promise<T> {
    const pauseId = brandString<AgentPauseId>(randomUUID())
    try {
      emitAgentEvent(this.ctx, agent, 'agent/paused', { id: pauseId, reason: pauseReasonFor(questions) })
      return await run()
    } finally {
      emitAgentEvent(this.ctx, agent, 'agent/resumed', { id: pauseId })
    }
  }

  private validateAsk(request: AskUserQuestionRequest): void {
    if (request.signal?.aborted) {
      throw abortedQuestion()
    }
    if (request.questions.length === 0) {
      throw new UserQuestionError('ask_user_question requires at least one question', 'EMPTY_QUESTIONS')
    }
    const agent = request.agent
    if (agent !== undefined) this.assertLiveRoot(agent)
    for (const question of request.questions) {
      const intent = question.intent
      if (intent === undefined) continue
      let labels: string[]
      if (intent.kind === 'approval') {
        labels = [intent.approve, intent.reject]
        if (intent.remember !== undefined) labels.push(intent.remember.approve, intent.remember.reject)
      } else {
        labels = [intent.approve]
      }
      const options = question.options ?? []
      const unoffered = labels.find(label => !options.some(option => option.label === label))
      if (unoffered !== undefined) {
        if (intent.kind === 'plan-review') {
          throw new UserQuestionError(
            `question ${question.id} declares intent ${intent.kind} whose approve label `
            + `${JSON.stringify(intent.approve)} names none of its options`,
            'BAD_INTENT')
        }
        throw new UserQuestionError(`question ${question.id} declares intent ${intent.kind} whose action label `
          + `${JSON.stringify(unoffered)} names none of its options`, 'BAD_INTENT')
      }
      if (question.detail === undefined) {
        const detail = intent.kind === 'approval' ? 'scope detail it requires' : 'detail it reviews'
        throw new UserQuestionError(`question ${question.id} declares intent ${intent.kind} without the ${detail}`, 'BAD_INTENT')
      }
      if (intent.kind === 'approval') {
        if (request.questions.length !== 1) {
          throw new UserQuestionError(`approval presentation requires one question; received ${request.questions.length}`, 'BAD_INTENT')
        }
        if (question.multiSelect === true) {
          throw new UserQuestionError(`approval question ${question.id} does not support multiSelect`, 'BAD_INTENT')
        }
        if (request.wait !== undefined) {
          throw new UserQuestionError(`approval question ${question.id} requires a blocking request without wait`, 'BAD_INTENT')
        }
        if (new Set(labels).size !== labels.length) {
          throw new UserQuestionError(`approval question ${question.id} requires distinct action labels; received ${JSON.stringify(labels)}`, 'BAD_INTENT')
        }
        if (options.length !== labels.length) {
          throw new UserQuestionError(`approval question ${question.id} requires ${labels.length} options matching its actions; received ${options.length}`, 'BAD_INTENT')
        }
      }
    }
    if (request.timeoutMs !== undefined) validateTimeout(request.timeoutMs)
  }

  private async executeAsk(request: AskUserQuestionRequest): Promise<AskUserQuestionAnswer> {
    const agent = request.agent
    if (request.signal?.aborted) throw abortedQuestion()
    if (request.timeoutMs === undefined) return await this.dispatch(request)

    const { timeoutMs, ...question } = request
    const id = brandString<QuestionTimeoutId>(randomUUID())
    const expired = new UserQuestionError('user question timed out before the user answered', 'ASK_TIMED_OUT')
    const deadline = new QuestionDeadline(timeoutMs, expired)
    const signal = question.signal === undefined ? deadline.signal : AbortSignal.any([question.signal, deadline.signal])
    this.deadlines.set(id, { agent, deadline })
    try {
      // A provider may ignore cancellation or resolve from its abort listener.
      const cancelled = once(signal, 'abort').then(() => { throw signal.reason })
      const answer = await Promise.race([cancelled, this.dispatch({ ...question, signal, timeout: { id } })])
      deadline.checkExpiry()
      signal.throwIfAborted()
      return answer
    } catch (error) {
      if (signal.reason === expired) throw expired
      if (signal.aborted) throw abortedQuestion(error)
      throw error
    } finally {
      this.deadlines.delete(id)
      deadline.close(abortedQuestion())
    }
  }

  private async dispatch(request: AskUserQuestionRequestEvent): Promise<AskUserQuestionAnswer> {
    const agent = request.agent
    const noAnswerer = () => Promise.reject(new UserQuestionError(
      'no user-questions answerer accepted the request',
      'NO_PROVIDER',
    ))
    try {
      return await (agent === undefined
        ? this.ctx.waterfall('user-questions/request', request, noAnswerer)
        : this.ctx.waterfall(
          scopeTarget(agent, agent),
          'user-questions/request',
          { ...request, agent },
          noAnswerer,
        ))
    } catch (error) {
      const restored = restoreUserQuestionError(error)
      if (restored instanceof UserQuestionError) throw restored
      if (request.signal?.aborted) {
        throw abortedQuestion(error)
      }
      if (restored instanceof HarnessError) throw restored
      const message = error instanceof Error ? error.message : 'the user-questions answerer failed before the user answered'
      throw new UserQuestionError(message, 'PROVIDER_ERROR', { cause: error })
    }
  }
}

export default UserQuestionService
