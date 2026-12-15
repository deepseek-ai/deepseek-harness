import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import UserQuestionService, {
  TIMED_WAIT_PARAMETER,
  UserQuestionError,
  type AskUserQuestionAnswer,
  type AskUserQuestionRequestEvent,
  type QuestionTimeoutId,
} from '@deepseek-ai/dsh-user-questions'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { createToolResultMessage, createUserMessage, type ToolCallId, type ToolSchema, type UserMessage } from '@deepseek-ai/dsh-llm'
import { type SessionId, SESSION_FORMAT_VERSION, TOOL_OUTCOME_UNKNOWN } from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface } from '@deepseek-ai/dsh-session'
import { checkpointRowsOf, createDetachedSession, createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'

/** A fresh Memory-backed provider owned by the calling test. */
async function memoryFixtureContext(): Promise<Context> {
  const fixtureCtx = new Context()
  onTestFinished(() => fixtureCtx.fiber.dispose())
  await fixtureCtx.plugin(MemorySessionDataService)
  return fixtureCtx
}

interface QuestionAnswerer {
  ask(request: AskUserQuestionRequestEvent): Promise<AskUserQuestionAnswer>
}

function registerAnswerer(ctx: Context, answerer: QuestionAnswerer): () => void {
  return ctx.on('user-questions/request', request => answerer.ask(request))
}

function provider(answer = 'approved'): QuestionAnswerer & { seen: AskUserQuestionRequestEvent[] } {
  const seen: AskUserQuestionRequestEvent[] = []
  return {
    seen,
    async ask(request) {
      seen.push(request)
      return {
        answers: request.questions.map(question => ({ id: question.id, selected: [answer] })),
      }
    },
  }
}

async function stubAgent(id: string, delegationDepth = 0, origin?: 'subagent'): Promise<Agent> {
  const agentId = brandString<SessionId>(id)
  return {
    id: agentId,
    session: await createUnpublishedSession(await memoryFixtureContext(), {
      id: agentId, header: {
        version: SESSION_FORMAT_VERSION, id: agentId, createdAt: 0, isSeeded: false,
        delegationDepth, ...origin === undefined ? {} : { origin },
      },
    }) as SessionInterface,
  } as Agent
}

describe('UserQuestionService', () => {
  it('delegates ask requests to the registered provider', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const p = provider('yes')
    registerAnswerer(ctx, p)
    const questions = [{ id: 'confirm', question: 'Proceed?', options: [{ label: 'yes' }] }]

    const result = await ctx.userQuestions.ask({ questions })

    expect(result).toEqual({ answers: [{ id: 'confirm', selected: ['yes'] }] })
    expect(p.seen).toEqual([{ questions }])
  })

  it('rejects ask requests when no provider is registered', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)

    await expect(ctx.userQuestions.ask({ questions: [{ id: 'confirm', question: 'Proceed?' }] }))
      .rejects.toMatchObject({ name: 'UserQuestionError', code: 'NO_PROVIDER' })
  })

  it('registers providers with HMR-safe disposal', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const p = provider()
    const dispose = registerAnswerer(ctx, p)

    dispose()
    dispose()

    await expect(ctx.userQuestions.ask({ questions: [{ id: 'confirm', question: 'Proceed?' }] }))
      .rejects.toMatchObject({ code: 'NO_PROVIDER' })
  })

  it('delegates through composed answerers', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const delegated = vi.fn()
    ctx.on('user-questions/request', (_request, next) => {
      delegated()
      return next()
    })
    const p = provider('second')
    registerAnswerer(ctx, p)

    await expect(ctx.userQuestions.ask({
      questions: [{ id: 'confirm', question: 'Proceed?', options: [{ label: 'second' }] }],
    })).resolves.toEqual({ answers: [{ id: 'confirm', selected: ['second'] }] })
    expect(delegated).toHaveBeenCalledOnce()
  })

  it('fails before reaching the provider when the signal is already aborted', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const p = { ask: vi.fn(async () => ({ answers: [{ id: 'confirm', selected: ['too late'] }] })) }
    registerAnswerer(ctx, p)
    const controller = new AbortController()
    controller.abort()

    await expect(ctx.userQuestions.ask({ questions: [{ id: 'confirm', question: 'Proceed?' }], signal: controller.signal }))
      .rejects.toMatchObject({ code: 'ASK_ABORTED' })
    expect(p.ask).not.toHaveBeenCalled()
  })

  it('normalizes an in-flight signal cancellation to ASK_ABORTED', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const pending = Promise.withResolvers<never>()
    registerAnswerer(ctx, { ask: () => pending.promise })
    const controller = new AbortController()
    const abortReason = new DOMException('This operation was aborted', 'AbortError')

    const answer = ctx.userQuestions.ask({
      questions: [{ id: 'confirm', question: 'Proceed?' }],
      signal: controller.signal,
    })
    controller.abort(abortReason)
    pending.reject(abortReason)

    await expect(answer).rejects.toMatchObject({
      name: 'UserQuestionError',
      code: 'ASK_ABORTED',
      cause: abortReason,
    })
  })

  it('preserves a domain rejection when its provider also aborts the signal', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const controller = new AbortController()
    const cancelled = new UserQuestionError('the user cancelled ask_user_question', 'ASK_CANCELLED')
    registerAnswerer(ctx, {
      ask: () => {
        controller.abort()
        return Promise.reject(cancelled)
      },
    })

    await expect(ctx.userQuestions.ask({
      questions: [{ id: 'confirm', question: 'Proceed?' }],
      signal: controller.signal,
    })).rejects.toBe(cancelled)
  })

  it('restores a transported provider rejection to UserQuestionError', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const transported = Object.assign(new Error('the user cancelled ask_user_question'), {
      name: 'UserQuestionError',
      code: 'ASK_CANCELLED',
    })
    registerAnswerer(ctx, { ask: () => Promise.reject(transported) })

    const rejection = await ctx.userQuestions.ask({
      questions: [{ id: 'confirm', question: 'Proceed?' }],
    }).then(
      () => undefined,
      (error: unknown) => error,
    )

    expect(rejection).toBeInstanceOf(UserQuestionError)
    expect(rejection).toMatchObject({
      name: 'UserQuestionError',
      code: 'ASK_CANCELLED',
      cause: transported,
    })
  })

  it.each([
    ['an ordinary Error', new Error('provider failed'), 'provider failed'],
    ['a namesake Error without a string code', Object.assign(new Error('provider failed'), {
      name: 'UserQuestionError',
    }), 'provider failed'],
    ['a non-Error rejection', { name: 'UserQuestionError', code: 'ASK_CANCELLED' }, 'the user-questions answerer failed before the user answered'],
  ])('classifies %s from the provider as PROVIDER_ERROR', async (_label, rejection, message) => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    registerAnswerer(ctx, { ask: vi.fn().mockRejectedValue(rejection) })

    const failure = await ctx.userQuestions.ask({
      questions: [{ id: 'confirm', question: 'Proceed?' }],
    }).then(() => undefined, (error: unknown) => error)
    expect(failure).toBeInstanceOf(UserQuestionError)
    expect(failure).toMatchObject({ name: 'UserQuestionError', code: 'PROVIDER_ERROR', message, cause: rejection })
  })

  it('rejects empty question batches before reaching the provider', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const p = { ask: vi.fn(async () => ({ answers: [] })) }
    registerAnswerer(ctx, p)

    await expect(ctx.userQuestions.ask({ questions: [] }))
      .rejects.toMatchObject({ name: 'UserQuestionError', code: 'EMPTY_QUESTIONS' })
    expect(p.ask).not.toHaveBeenCalled()
  })

  it('rejects a live subagent before reaching the provider', async () => {
    const ctx = new Context()
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(UserQuestionService)
    const p = { ask: vi.fn(async () => ({ answers: [] })) }
    registerAnswerer(ctx, p)
    const root = await stubAgent('root', 0)
    const child = await stubAgent('child', 0, 'subagent')
    ctx.agents.enter(root)
    ctx.agents.enter(child)

    await expect(ctx.userQuestions.ask({
      questions: [{ id: 'confirm', question: 'Proceed?' }],
      agent: child,
    })).rejects.toMatchObject({
      name: 'UserQuestionError',
      code: 'DELEGATED_CALLER',
      message: "human interaction is unavailable while the calling agent is owned by another live agent; include the unresolved question or decision in the child agent's final result",
    })
    expect(p.ask).not.toHaveBeenCalled()
  })

  it('reaches the provider for a lineage-bearing session resumed as a runtime root', async () => {
    const ctx = new Context()
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(UserQuestionService)
    const p = provider('yes')
    registerAnswerer(ctx, p)
    const agent = await stubAgent('resumed-root', 1)
    ctx.agents.enter(agent)

    const result = await ctx.userQuestions.ask({
      questions: [{ id: 'confirm', question: 'Proceed?', options: [{ label: 'yes' }] }],
      agent,
    })

    expect(result).toEqual({ answers: [{ id: 'confirm', selected: ['yes'] }] })
  })

  it('rejects a supplied agent when no live registry can attest it', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const p = { ask: vi.fn(async () => ({ answers: [] })) }
    registerAnswerer(ctx, p)

    await expect(ctx.userQuestions.ask({
      questions: [{ id: 'confirm', question: 'Proceed?' }],
      agent: await stubAgent('unattested'),
    })).rejects.toMatchObject({ name: 'UserQuestionError', code: 'CALLER_NOT_LIVE' })
    expect(p.ask).not.toHaveBeenCalled()
  })

  it('rejects a stale agent object that reuses a live id', async () => {
    const ctx = new Context()
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(UserQuestionService)
    const p = { ask: vi.fn(async () => ({ answers: [] })) }
    registerAnswerer(ctx, p)
    const live = await stubAgent('same-id')
    ctx.agents.enter(live)

    await expect(ctx.userQuestions.ask({
      questions: [{ id: 'confirm', question: 'Proceed?' }],
      agent: await stubAgent('same-id'),
    })).rejects.toMatchObject({ name: 'UserQuestionError', code: 'CALLER_NOT_LIVE' })
    expect(p.ask).not.toHaveBeenCalled()
  })

  it('restores a transported UserQuestionError to the public error class', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const transported = Object.assign(new Error('the user cancelled ask_user_question'), {
      name: 'UserQuestionError',
      code: 'ASK_CANCELLED',
    })
    registerAnswerer(ctx, { ask: () => Promise.reject(transported) })

    const failure = await ctx.userQuestions.ask({
      questions: [{ id: 'confirm', question: 'Proceed?' }],
    }).then(() => undefined, (error: unknown) => error)

    expect(failure).toBeInstanceOf(UserQuestionError)
    expect(failure).toMatchObject({
      name: 'UserQuestionError', code: 'ASK_CANCELLED', cause: transported,
    })
  })

  it('preserves a coded provider rejection outside the UserQuestionError taxonomy', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const failure = new HarnessError('provider failed', 'PROVIDER_OFFLINE')
    registerAnswerer(ctx, { ask: () => Promise.reject(failure) })

    await expect(ctx.userQuestions.ask({
      questions: [{ id: 'confirm', question: 'Proceed?' }],
    })).rejects.toBe(failure)
  })

  it('rejects an intent whose approve label names none of its own options', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const p = { ask: vi.fn(async () => ({ answers: [] })) }
    registerAnswerer(ctx, p)
    const question = { id: 'plan-review', question: 'Approve?', detail: '# Plan' }

    // A wrong label among offered options, and no options offered at all.
    for (const options of [[{ label: 'Approve' }], undefined]) {
      await expect(ctx.userQuestions.ask({
        questions: [{
          ...question,
          ...(options === undefined ? {} : { options }),
          intent: { kind: 'plan-review', approve: 'Ship it' },
        }],
      })).rejects.toMatchObject({ name: 'UserQuestionError', code: 'BAD_INTENT',
        message: 'question plan-review declares intent plan-review whose approve label "Ship it" names none of its options' })
    }
    expect(p.ask).not.toHaveBeenCalled()
  })

  it('rejects a plan-review intent on a question carrying no plan to review', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const p = { ask: vi.fn(async () => ({ answers: [] })) }
    registerAnswerer(ctx, p)

    // Detail IS the plan for this intent, so a UI honouring it would ask the
    // user to approve something they cannot see.
    await expect(ctx.userQuestions.ask({
      questions: [{
        id: 'plan-review', question: 'Approve?',
        options: [{ label: 'Approve' }, { label: 'Keep planning' }],
        intent: { kind: 'plan-review', approve: 'Approve' },
      }],
    })).rejects.toMatchObject({ name: 'UserQuestionError', code: 'BAD_INTENT',
      message: 'question plan-review declares intent plan-review without the detail it reviews' })
    expect(p.ask).not.toHaveBeenCalled()
  })

  it('passes an intent through once its approve label names an offered option', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const p = provider('Approve')
    registerAnswerer(ctx, p)
    const intent = { kind: 'plan-review', approve: 'Approve' } as const

    const result = await ctx.userQuestions.ask({
      questions: [
        { id: 'plain', question: 'Proceed?', options: [{ label: 'Approve' }] },
        {
          id: 'plan-review', question: 'Approve?', detail: '# Plan',
          options: [{ label: 'Approve' }, { label: 'Keep planning' }], intent,
        },
      ],
    })

    expect(result.answers).toEqual([
      { id: 'plain', selected: ['Approve'] },
      { id: 'plan-review', selected: ['Approve'] },
    ])
    expect(p.seen[0]?.questions[1]?.intent).toEqual(intent)
  })
})

/** Rejection as the Client runtime ships it across the wire: a plain Error carrying the typed name and code. */
function wireRejection(code: string): Error {
  const error = new Error(`client rejected with ${code}`) as Error & { code: string }
  error.name = 'UserQuestionError'
  error.code = code
  return error
}

interface LiveAgent extends Agent {
  steer: ReturnType<typeof vi.fn<(message: UserMessage) => void>>
  inject: ReturnType<typeof vi.fn<(message: UserMessage) => void>>
  queuedTurns: UserMessage[]
  queuedMessages: UserMessage[]
}

/**
 * A stub Agent with a real Session. The Session lives on `ctx` when a test reads the Session's
 * registered state (`checkpointRowsOf`), which the `sessionData` service that created the data serves.
 */
async function liveAgent(id: string, ctx?: Context): Promise<LiveAgent> {
  const queuedTurns: UserMessage[] = []
  const queuedMessages: UserMessage[] = []
  const steer = vi.fn<(message: UserMessage) => void>((message) => { queuedMessages.push(message) })
  const inject = vi.fn<(message: UserMessage) => void>()
  return Object.assign(await stubAgent(id), {
    session: ctx === undefined
      ? await createUnpublishedSession(await memoryFixtureContext(), { id: brandString<SessionId>(id) })
      : await createDetachedSession(ctx, { id: brandString<SessionId>(id) }),
    inbox: { nextTurn: queuedTurns, nextStep: queuedMessages },
    steer,
    inject,
    queuedTurns,
    queuedMessages,
  })
}

async function timedContext(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(UserQuestionService)
  return ctx
}

const timedQuestions = [{ id: 'scope', question: 'Which scope?', options: [{ label: 'Tool only' }] }]
const timedCallId = brandString<ToolCallId>('ask-timed')

function replyText(message: UserMessage): unknown {
  const block = message.content[0]
  if (block === undefined || block.type !== 'text') throw new Error('expected a text reply')
  return JSON.parse(block.text)
}

describe('askTimed', () => {
  it('keeps sibling waits independent and cancels the remaining wait when the service unloads', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const ctx = await timedContext()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const agent = await liveAgent('timed-sibling-waits')
    ctx.agents.enter(agent)
    const service = ctx.userQuestions
    const laterCallId = brandString<ToolCallId>('ask-later')
    const timeoutIds = new Map<ToolCallId, QuestionTimeoutId>()
    ctx.on('user-questions/request', (request, next) => {
      if (request.callId !== undefined && request.timeout !== undefined) timeoutIds.set(request.callId, request.timeout.id)
      return next()
    })
    const first = service.askTimed({ agent, questions: timedQuestions }, timedCallId, 1_000)
    const later = service.askTimed({ agent, questions: timedQuestions }, laterCallId, 2_000)
    const cancelled = expect(later).rejects.toMatchObject({ code: 'ASK_ABORTED' })

    await vi.advanceTimersByTimeAsync(1_000)
    await expect(first).resolves.toEqual({ pending: true, callId: timedCallId })
    const laterTimeoutId = timeoutIds.get(laterCallId)!
    const claim = service.attachTimeout(agent, laterTimeoutId, new AbortController().signal)[Symbol.asyncIterator]()
    expect(await claim.next()).toEqual({ done: false, value: { held: false, remainingMs: 1_000 } })
    const end = claim.next()

    await ctx.fiber.dispose()

    await cancelled
    expect(await end).toEqual({ done: true, value: undefined })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('expires a forwarded request even when no Client ever responds or delegates', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const ctx = await timedContext()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const agent = await liveAgent('timed-no-client')
    ctx.agents.enter(agent)
    const turn = new AbortController()
    let forwardedSignal: AbortSignal | undefined
    registerAnswerer(ctx, {
      ask: request => new Promise((_resolve, reject) => {
        forwardedSignal = request.signal
        request.signal?.addEventListener('abort', () => {
          reject(new Error('forwarded request aborted', { cause: request.signal?.reason }))
        }, { once: true })
      }),
    })
    const result = ctx.userQuestions.askTimed(
      { agent, questions: timedQuestions, signal: turn.signal }, timedCallId, 5_000,
    )
    expect(forwardedSignal).not.toBe(turn.signal)
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(result).resolves.toEqual({ pending: true, callId: timedCallId })
    expect(forwardedSignal?.aborted).toBe(true)
    expect(turn.signal.aborted).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps a Client-claimed wait open and closes its stream when the answer settles', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const ctx = await timedContext()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const agent = await liveAgent('timed-claimed')
    ctx.agents.enter(agent)
    const answer = Promise.withResolvers<AskUserQuestionAnswer>()
    let timeoutId: QuestionTimeoutId | undefined
    registerAnswerer(ctx, {
      ask: (request) => {
        timeoutId = request.timeout?.id
        return answer.promise
      },
    })
    let settled = false
    const result = ctx.userQuestions.askTimed({ agent, questions: timedQuestions }, timedCallId, 5_000)
      .finally(() => { settled = true })
    expect(timeoutId).toBeDefined()
    const stream = ctx.userQuestions.attachTimeout(agent, timeoutId!, new AbortController().signal)[Symbol.asyncIterator]()
    expect(await stream.next()).toEqual({ done: false, value: { held: false, remainingMs: 5_000 } })
    const end = stream.next()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(settled).toBe(false)
    await expect(ctx.userQuestions.askTimed({ agent, questions: timedQuestions }, timedCallId, 5_000))
      .rejects.toMatchObject({ code: 'DUPLICATE_WAIT' })
    const batch = { answers: [{ id: 'scope', selected: ['Tool only'] }] }
    answer.resolve(batch)
    await expect(result).resolves.toEqual(batch)
    expect(await end).toEqual({ done: true, value: undefined })
    expect(await ctx.userQuestions.attachTimeout(agent, timeoutId!, new AbortController().signal)
      [Symbol.asyncIterator]().next()).toMatchObject({ done: true })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('returns the answer when a Client settles the request inside the window', async () => {
    const ctx = await timedContext()
    const agent = await liveAgent('timed-answered')
    ctx.agents.enter(agent)
    const seen: AskUserQuestionRequestEvent[] = []
    registerAnswerer(ctx, {
      ask: async (request) => { seen.push(request); return { answers: [{ id: 'scope', selected: ['Tool only'] }] } },
    })
    const result = await ctx.userQuestions.askTimed({ agent, questions: timedQuestions }, timedCallId, 120_000)

    expect(result).toEqual({ answers: [{ id: 'scope', selected: ['Tool only'] }] })
    expect(seen[0]?.callId).toBe(timedCallId)
    expect(seen[0]?.timeout).toEqual({ id: expect.any(String) as string, onExpire: 'continue' })
    await ctx.fiber.dispose()
  })

  it('maps the Client deadline rejection to the pending result and rethrows any other code', async () => {
    const ctx = await timedContext()
    const agent = await liveAgent('timed-expired')
    ctx.agents.enter(agent)
    let code = 'ASK_TIMED_OUT'
    registerAnswerer(ctx, { ask: () => Promise.reject(wireRejection(code)) })

    await expect(ctx.userQuestions.askTimed({ agent, questions: timedQuestions }, timedCallId, 120_000))
      .resolves.toEqual({ pending: true, callId: timedCallId })
    code = 'ASK_CANCELLED'
    await expect(ctx.userQuestions.askTimed({ agent, questions: timedQuestions }, timedCallId, 120_000))
      .rejects.toMatchObject({ name: 'UserQuestionError', code: 'ASK_CANCELLED' })
    const alreadyAborted = new AbortController()
    alreadyAborted.abort()
    await expect(ctx.userQuestions.askTimed(
      { agent, questions: timedQuestions, signal: alreadyAborted.signal }, timedCallId, 120_000,
    )).rejects.toMatchObject({ name: 'UserQuestionError', code: 'ASK_ABORTED' })
    await ctx.fiber.dispose()
  })

  it('holds an unclaimed request until the deadline and then returns pending', async () => {
    vi.useFakeTimers()
    try {
      const ctx = await timedContext()
      const agent = await liveAgent('timed-unclaimed')
      ctx.agents.enter(agent)
      let settled = false
      const result = ctx.userQuestions.askTimed({ agent, questions: timedQuestions }, timedCallId, 5_000)
        .finally(() => { settled = true })

      await vi.advanceTimersByTimeAsync(4_999)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      await expect(result).resolves.toEqual({ pending: true, callId: timedCallId })
      await ctx.fiber.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('aborts the hold with the turn signal', async () => {
    vi.useFakeTimers()
    try {
      const ctx = await timedContext()
      const agent = await liveAgent('timed-aborted-hold')
      ctx.agents.enter(agent)
      const controller = new AbortController()
      const result = ctx.userQuestions.askTimed(
        { agent, questions: timedQuestions, signal: controller.signal }, timedCallId, 5_000,
      )
      const rejection = expect(result).rejects.toMatchObject({ code: 'ASK_ABORTED' })

      await vi.advanceTimersByTimeAsync(1_000)
      controller.abort()

      await rejection
      await ctx.fiber.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('classifies a provider failure that is not a question error as PROVIDER_ERROR', async () => {
    const ctx = await timedContext()
    const agent = await liveAgent('timed-provider-crash')
    ctx.agents.enter(agent)
    const crash = new TypeError('provider crashed')
    registerAnswerer(ctx, { ask: () => Promise.reject(crash) })

    await expect(ctx.userQuestions.askTimed({ agent, questions: timedQuestions }, timedCallId, 120_000))
      .rejects.toMatchObject({ name: 'UserQuestionError', code: 'PROVIDER_ERROR', message: 'provider crashed', cause: crash })
    await ctx.fiber.dispose()
  })

  it('does not start the unclaimed hold when the turn ended while the request went unclaimed', async () => {
    const ctx = await timedContext()
    const agent = await liveAgent('timed-preaborted-hold')
    ctx.agents.enter(agent)
    const controller = new AbortController()
    registerAnswerer(ctx, {
      ask: () => {
        controller.abort(new Error('turn ended'))
        return Promise.reject(wireRejection('NO_PROVIDER'))
      },
    })

    await expect(ctx.userQuestions.askTimed(
      { agent, questions: timedQuestions, signal: controller.signal }, timedCallId, 5_000,
    )).rejects.toMatchObject({ name: 'UserQuestionError', code: 'ASK_ABORTED' })
    await ctx.fiber.dispose()
  })

  it('rejects non-positive waits before dispatching', async () => {
    const ctx = await timedContext()
    const agent = await liveAgent('timed-invalid')
    ctx.agents.enter(agent)
    const ask = vi.fn(async () => ({ answers: [] }))
    registerAnswerer(ctx, { ask })

    await expect(ctx.userQuestions.askTimed({ agent, questions: timedQuestions }, timedCallId, 0))
      .rejects.toMatchObject({ code: 'BAD_TIMEOUT' })
    expect(ask).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })
})

describe('late replies', () => {
  /** The timed tool's schema as the request header records it: the wait parameter is what marks the calls that follow as timed. */
  const timedToolSchema: ToolSchema = {
    name: 'ask_user_question',
    description: 'Ask brief questions.',
    parameters: { type: 'object', properties: { questions: { type: 'array' }, [TIMED_WAIT_PARAMETER]: { type: 'integer' } } },
  }

  function askInLog(agent: Agent, callId: ToolCallId, tools: ToolSchema[] = [timedToolSchema]): void {
    agent.session.append('turn/start', { turn: 1 })
    agent.session.append('step/start', { turn: 1, step: 1 })
    agent.session.append('request/header', {
      header: { config: { provider: 'deepseek-official', model: 'deepseek-v4-flash' }, tools },
      reason: 'initial',
    })
    agent.session.append('tool/call', {
      turn: 1, step: 1, callId, name: 'ask_user_question',
      arguments: JSON.stringify({ questions: timedQuestions }),
    })
  }

  function continueInLog(agent: Agent, callId: ToolCallId): void {
    agent.session.append('tool/result', {
      turn: 1, step: 1,
      message: createToolResultMessage({
        callId, content: [{ type: 'text', text: JSON.stringify({ pending: true, callId }) }], isError: false,
      }),
    }, { surfaceOp: 'append' })
  }

  it('steers an answer into a continued question and closes it once the reply is admitted', async () => {
    const ctx = await timedContext()
    const agent = await liveAgent('late-answer')
    ctx.agents.enter(agent)
    askInLog(agent, timedCallId)
    continueInLog(agent, timedCallId)
    const batch = { answers: [{ id: 'scope', selected: ['Tool only'] }] }

    expect(ctx.userQuestions.answer(agent, timedCallId, batch)).toBe(true)

    expect(agent.steer).toHaveBeenCalledOnce()
    const steered = agent.steer.mock.calls[0]![0]
    expect(steered.source).toEqual({ kind: 'user-question-reply', callId: timedCallId, outcome: 'answered' })
    expect(replyText(steered)).toEqual({
      kind: 'answer_to_pending_question', tool: 'ask_user_question', callId: timedCallId,
      questions: timedQuestions, answers: batch.answers,
    })
    agent.session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [steered] })
    agent.session.append('user/message', steered, { surfaceOp: 'append' })
    expect(ctx.userQuestions.answer(agent, timedCallId, batch)).toBe(false)
    await ctx.fiber.dispose()
  })

  it('accepts steers for different continued batches while both await the next step', async () => {
    const ctx = await timedContext()
    const agent = await liveAgent('late-out-of-order')
    const secondCallId = brandString<ToolCallId>('another-timed-batch')
    ctx.agents.enter(agent)
    askInLog(agent, timedCallId)
    continueInLog(agent, timedCallId)
    agent.session.append('tool/call', {
      turn: 1, step: 1, callId: secondCallId, name: 'ask_user_question',
      arguments: JSON.stringify({ questions: timedQuestions }),
    })
    continueInLog(agent, secondCallId)
    const batch = { answers: [{ id: 'scope', selected: ['Tool only'] }] }

    expect(ctx.userQuestions.answer(agent, secondCallId, batch)).toBe(true)
    expect(ctx.userQuestions.answer(agent, timedCallId, batch)).toBe(true)
    expect(agent.queuedMessages.map(message => message.source)).toEqual([
      { kind: 'user-question-reply', callId: secondCallId, outcome: 'answered' },
      { kind: 'user-question-reply', callId: timedCallId, outcome: 'answered' },
    ])
    expect(agent.queuedTurns).toEqual([])
    await ctx.fiber.dispose()
  })

  it('accepts one queued reply and permits retry when it is discarded', async () => {
    const ctx = await timedContext()
    const agent = await liveAgent('late-duplicate')
    ctx.agents.enter(agent)
    askInLog(agent, timedCallId)
    continueInLog(agent, timedCallId)
    const batch = { answers: [{ id: 'scope', selected: ['Tool only'] }] }

    expect(ctx.userQuestions.answer(agent, timedCallId, batch)).toBe(true)
    expect(() => ctx.userQuestions.answer(agent, timedCallId, batch))
      .toThrow(expect.objectContaining({ code: 'REPLY_QUEUED' }))
    expect(agent.steer).toHaveBeenCalledTimes(1)

    const first = agent.steer.mock.calls[0]![0]
    agent.queuedMessages.shift()
    agentEvents(ctx, agent).emit('agent/inbox/discarded', { message: first })
    expect(ctx.userQuestions.answer(agent, timedCallId, batch)).toBe(true)
    expect(agent.steer).toHaveBeenCalledTimes(2)
    await ctx.fiber.dispose()
  })

  it('refuses a reply already present in the durable inbox', async () => {
    const ctx = await timedContext()
    const agent = await liveAgent('late-inbox')
    ctx.agents.enter(agent)
    askInLog(agent, timedCallId)
    continueInLog(agent, timedCallId)
    const batch = { answers: [{ id: 'scope', selected: ['Tool only'] }] }
    const reply = createUserMessage({
      source: { kind: 'user-question-reply', callId: timedCallId, outcome: 'answered' },
      content: [{ type: 'text', text: 'queued reply' }],
    })
    agent.queuedMessages.push(reply)

    expect(() => ctx.userQuestions.answer(agent, timedCallId, batch))
      .toThrow(expect.objectContaining({ code: 'REPLY_QUEUED' }))
    agent.queuedMessages.shift()
    agent.queuedTurns.push(reply)
    expect(() => ctx.userQuestions.answer(agent, timedCallId, batch))
      .toThrow(expect.objectContaining({ code: 'REPLY_QUEUED' }))
    expect(agent.steer).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('reserves a restored inbox reply while it is claimed for admission', async () => {
    const ctx = await timedContext()
    const agent = await liveAgent('late-restored-claim')
    ctx.agents.enter(agent)
    askInLog(agent, timedCallId)
    continueInLog(agent, timedCallId)
    const batch = { answers: [{ id: 'scope', selected: ['Tool only'] }] }
    const reply = createUserMessage({
      source: { kind: 'user-question-reply', callId: timedCallId, outcome: 'answered' },
      content: [{ type: 'text', text: 'restored reply' }],
    })
    agent.queuedMessages.push(reply)
    expect(() => ctx.userQuestions.answer(agent, timedCallId, batch))
      .toThrow(expect.objectContaining({ code: 'REPLY_QUEUED' }))

    agent.queuedMessages.shift()
    agentEvents(ctx, agent).emit('agent/inbox/claimed', { message: reply, turn: 1 })
    expect(() => ctx.userQuestions.answer(agent, timedCallId, batch))
      .toThrow(expect.objectContaining({ code: 'REPLY_QUEUED' }))

    // An unexpected second claim for the same call must not replace the first reservation.
    const otherReply = createUserMessage({
      source: { kind: 'user-question-reply', callId: timedCallId, outcome: 'answered' },
      content: [{ type: 'text', text: 'another restored reply' }],
    })
    agentEvents(ctx, agent).emit('agent/inbox/claimed', { message: otherReply, turn: 2 })

    const ended = agent.session.append('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } })
    ctx.emit('session/event', agent.session, ended)
    expect(ctx.userQuestions.answer(agent, timedCallId, batch)).toBe(true)
    await ctx.fiber.dispose()
  })

  it('keeps the reservation through unrelated inbox and Session events', async () => {
    const ctx = await timedContext()
    const agent = await liveAgent('late-unrelated')
    ctx.agents.enter(agent)
    askInLog(agent, timedCallId)
    continueInLog(agent, timedCallId)
    const batch = { answers: [{ id: 'scope', selected: ['Tool only'] }] }
    const other = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'other' }] })
    const otherReply = createUserMessage({
      source: { kind: 'user-question-reply', callId: brandString<ToolCallId>('other-call'), outcome: 'answered' },
      content: [{ type: 'text', text: 'other reply' }],
    })
    const events = agentEvents(ctx, agent)
    const otherSession = await createUnpublishedSession(await memoryFixtureContext(), { id: brandString<SessionId>('other-session') })
    const otherEnd = otherSession.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    ctx.emit('session/event', otherSession, otherEnd)
    events.emit('agent/inbox/claimed', { message: otherReply, turn: 1 })

    expect(ctx.userQuestions.answer(agent, timedCallId, batch)).toBe(true)
    events.emit('agent/inbox/claimed', { message: other, turn: 1 })
    events.emit('agent/inbox/claimed', { message: otherReply, turn: 1 })
    events.emit('agent/inbox/discarded', { message: other })
    events.emit('agent/inbox/discarded', { message: otherReply })
    for (const message of [other, otherReply]) {
      const event = agent.session.append('user/message', message, { surfaceOp: 'append' })
      ctx.emit('session/event', agent.session, event)
    }
    const stepEnd = agent.session.append('step/end', { turn: 1, step: 1 })
    ctx.emit('session/event', agent.session, stepEnd)
    const turnEnd = agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    ctx.emit('session/event', agent.session, turnEnd)

    expect(() => ctx.userQuestions.answer(agent, timedCallId, batch))
      .toThrow(expect.objectContaining({ code: 'REPLY_QUEUED' }))
    expect(agent.steer).toHaveBeenCalledOnce()
    await ctx.fiber.dispose()
  })

  it('permits retry when a claimed reply ends without admission', async () => {
    const ctx = await timedContext()
    const agent = await liveAgent('late-claimed')
    ctx.agents.enter(agent)
    askInLog(agent, timedCallId)
    continueInLog(agent, timedCallId)
    const batch = { answers: [{ id: 'scope', selected: ['Tool only'] }] }

    expect(ctx.userQuestions.answer(agent, timedCallId, batch)).toBe(true)
    const first = agent.steer.mock.calls[0]![0]
    agent.queuedMessages.shift()
    agentEvents(ctx, agent).emit('agent/inbox/claimed', { message: first, turn: 1 })
    expect(() => ctx.userQuestions.answer(agent, timedCallId, batch))
      .toThrow(expect.objectContaining({ code: 'REPLY_QUEUED' }))

    const ended = agent.session.append('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } })
    ctx.emit('session/event', agent.session, ended)
    expect(ctx.userQuestions.answer(agent, timedCallId, batch)).toBe(true)
    expect(agent.steer).toHaveBeenCalledTimes(2)
    await ctx.fiber.dispose()
  })

  it('permits retry when steering a reply throws before it is queued', async () => {
    const ctx = await timedContext()
    const agent = await liveAgent('late-steer-error')
    ctx.agents.enter(agent)
    askInLog(agent, timedCallId)
    continueInLog(agent, timedCallId)
    const batch = { answers: [{ id: 'scope', selected: ['Tool only'] }] }
    agent.steer.mockImplementationOnce(() => { throw new Error('steer failed') })

    expect(() => ctx.userQuestions.answer(agent, timedCallId, batch)).toThrow('steer failed')
    expect(ctx.userQuestions.answer(agent, timedCallId, batch)).toBe(true)
    expect(agent.steer).toHaveBeenCalledTimes(2)
    await ctx.fiber.dispose()
  })

  it('answers nothing when the composition carries no Session projections', async () => {
    const ctx = new Context()
    const agent = await liveAgent('late-no-projections')
    ctx.provide('agents', {
      get: (id: SessionId) => id === agent.id ? agent : undefined,
    } as never)
    await ctx.plugin(UserQuestionService)
    askInLog(agent, timedCallId)
    continueInLog(agent, timedCallId)

    expect(ctx.userQuestions.answer(agent, timedCallId, { answers: [] })).toBe(false)
    expect(agent.steer).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('refuses an open question and an unknown call', async () => {
    const ctx = await timedContext()
    const agent = await liveAgent('late-open')
    ctx.agents.enter(agent)
    askInLog(agent, timedCallId)

    expect(ctx.userQuestions.answer(agent, timedCallId, { answers: [] })).toBe(false)
    expect(ctx.userQuestions.answer(agent, brandString<ToolCallId>('never-asked'), { answers: [] })).toBe(false)
    expect(agent.steer).not.toHaveBeenCalled()
    expect(agent.inject).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('refuses a batch that does not name each question of the call exactly once', async () => {
    const ctx = await timedContext()
    const agent = await liveAgent('late-malformed')
    ctx.agents.enter(agent)
    askInLog(agent, timedCallId)
    continueInLog(agent, timedCallId)

    for (const answers of [
      [],
      [{ id: 'other', selected: ['Tool only'] }],
      [{ id: 'scope', selected: ['Tool only'] }, { id: 'scope', selected: [] }],
      [{ id: 'scope', selected: ['Tool only'] }, { id: 'other', selected: [] }],
    ]) {
      expect(() => ctx.userQuestions.answer(agent, timedCallId, { answers }))
        .toThrow(expect.objectContaining({ name: 'UserQuestionError', code: 'BAD_ANSWER' }))
    }
    expect(agent.steer).not.toHaveBeenCalled()
    // The question stays continued and takes a well-formed batch afterwards.
    expect(ctx.userQuestions.answer(agent, timedCallId, { answers: [{ id: 'scope', selected: [] }] })).toBe(true)
    await ctx.fiber.dispose()
  })

  it('leaves a blocking approval ask unanswerable, however that ask settles', async () => {
    const ctx = await timedContext()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const agent = await liveAgent('approval-blocking', ctx)
    ctx.agents.enter(agent)
    const answers = [{ id: 'scope', selected: ['Tool only'] }]
    // The plan-review and CUA approvals reach `ctx.userQuestions.ask` with no wait
    // and no timeout; the timed schema in this header must not pull them in.
    askInLog(agent, timedCallId)
    const answerer = registerAnswerer(ctx, provider('Tool only'))
    expect(await ctx.userQuestions.ask({ agent, questions: timedQuestions }))
      .toEqual({ answers })
    // The call is recorded, but a blocking ask writes no tool result of its own, so
    // the projection keeps it `open` and never makes it a continued, answerable one.
    expect(checkpointRowsOf(ctx, agent.session).userQuestions?.val)
      .toMatchObject({ questions: { active: [{ callId: timedCallId, state: 'open' }], settled: [] } })
    expect(ctx.userQuestions.answer(agent, timedCallId, { answers })).toBe(false)
    expect(agent.steer).not.toHaveBeenCalled()

    // A cancelled blocking ask is a settled abort, never the pending result a timed wait returns.
    answerer()
    const callId = brandString<ToolCallId>('approval-cancelled')
    askInLog(agent, callId)
    const controller = new AbortController()
    registerAnswerer(ctx, {
      ask: () => {
        controller.abort(new Error('turn ended'))
        return Promise.reject(new Error('the answer UI closed'))
      },
    })
    await expect(ctx.userQuestions.ask({ agent, questions: timedQuestions, signal: controller.signal }))
      .rejects.toMatchObject({ code: 'ASK_ABORTED' })
    // The cancelled approval's own result, when the turn records one, is an error result
    // or an abort before dispatch, neither of which the fold reads as continued.
    expect(checkpointRowsOf(ctx, agent.session).userQuestions?.val).toMatchObject({
      questions: { active: [{}, { callId, state: 'open' }], settled: [] },
    })
    expect(ctx.userQuestions.answer(agent, callId, { answers })).toBe(false)
    expect(agent.steer).not.toHaveBeenCalled()
  })

  it('never lists a call the blocking legacy tool made, even one the process never finished', async () => {
    const ctx = await timedContext()
    const agent = await liveAgent('legacy-interrupted', ctx)
    ctx.agents.enter(agent)
    const legacySchema: ToolSchema = { ...timedToolSchema, parameters: { type: 'object', properties: { questions: { type: 'array' } } } }
    askInLog(agent, timedCallId, [legacySchema])
    agent.session.append('tool/result', {
      turn: 1, step: 1,
      message: createToolResultMessage({
        callId: timedCallId, content: [{ type: 'text', text: 'The tool call was interrupted after it was recorded.' }], isError: true,
      }),
      error: { name: 'SessionFormatError', code: TOOL_OUTCOME_UNKNOWN },
    }, { surfaceOp: 'append' })

    expect(checkpointRowsOf(ctx, agent.session).userQuestions?.val).toMatchObject({ questions: { active: [], settled: [] } })
    expect(ctx.userQuestions.answer(agent, timedCallId, { answers: [{ id: 'scope', selected: [] }] })).toBe(false)
    expect(agent.steer).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })
})

describe('fixed approval presentation', () => {
  const question = { id: 'access', question: 'Allow access?', detail: 'Scope of access',
    options: [{ label: 'Task' }, { label: 'Deny' }, { label: 'Always allow' }, { label: 'Always deny' }],
    intent: { kind: 'approval' as const, approve: 'Task', reject: 'Deny',
      remember: { approve: 'Always allow', reject: 'Always deny' } } }
  it.each([true, false])('preserves fixed choices with persistent actions offered=%s', async (persistent) => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(UserQuestionService)
    const selected = persistent ? 'Always deny' : 'Task'
    const p = provider(selected)
    registerAnswerer(ctx, p)
    const item = persistent ? question : { ...question, options: question.options.slice(0, 2),
      intent: { kind: 'approval' as const, approve: 'Task', reject: 'Deny' } }
    expect(await ctx.userQuestions.ask({ questions: [item] })).toEqual({ answers: [{ id: 'access', selected: [selected] }] })
    expect(p.seen[0]?.questions[0]?.intent).toEqual(item.intent)
  })
  it.each([
    ['unoffered', 'question access declares intent approval whose action label "Unknown" names none of its options'],
    ['duplicate', 'approval question access requires distinct action labels; received ["Task","Deny","Task","Always deny"]'],
    ['extra', 'approval question access requires 4 options matching its actions; received 5'],
    ['multiple', 'approval presentation requires one question; received 2'],
    ['multiselect', 'approval question access does not support multiSelect'],
    ['timed', 'approval question access requires a blocking request without callId'],
    ['detail', 'question access declares intent approval without the scope detail it requires'],
  ])('rejects %s approval actions before display', async (kind, message) => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(UserQuestionService)
    const p = provider()
    registerAnswerer(ctx, p)
    const item = structuredClone(question)
    if (kind === 'unoffered') item.intent.approve = 'Unknown'
    if (kind === 'duplicate') item.intent.remember.approve = 'Task'
    if (kind === 'extra') item.options.push({ label: 'Something else' })
    const { detail: _detail, ...withoutDetail } = item
    const questions = kind === 'multiple' ? [item, { ...item, id: 'other' }]
      : kind === 'detail' ? [withoutDetail] : [{ ...item, multiSelect: kind === 'multiselect' }]
    await expect(ctx.userQuestions.ask({ questions,
      ...(kind === 'timed' ? { callId: brandString<ToolCallId>('call') } : {}),
    })).rejects.toMatchObject({ code: 'BAD_INTENT', message })
    expect(p.seen).toEqual([])
  })
})

describe('blocking request timeout', () => {
  const approvalQuestion = [{
    id: 'cua-app-access',
    question: 'Allow access?',
    detail: 'Scope of access',
    options: [{ label: 'Allow' }, { label: 'Deny' }],
    intent: { kind: 'approval' as const, approve: 'Allow', reject: 'Deny' },
  }]

  it('rejects invalid timeoutMs values', async () => {
    const ctx = await timedContext()
    onTestFinished(() => ctx.fiber.dispose())
    const agent = await liveAgent('blocking-bad-timeout')
    ctx.agents.enter(agent)
    const p = provider('Allow')
    registerAnswerer(ctx, p)
    for (const timeoutMs of [0, -1, 1.5, Number.NaN, 2_147_483_648]) {
      await expect(ctx.userQuestions.ask({ agent, questions: approvalQuestion, timeoutMs }))
        .rejects.toMatchObject({ name: 'UserQuestionError', code: 'BAD_TIMEOUT' })
    }
    expect(p.seen).toEqual([])
  })

  it('fails immediately with NO_PROVIDER instead of waiting for timeoutMs', async () => {
    vi.useFakeTimers()
    try {
      const ctx = await timedContext()
      onTestFinished(() => ctx.fiber.dispose())
      const agent = await liveAgent('blocking-no-provider')
      ctx.agents.enter(agent)
      await expect(ctx.userQuestions.ask({ agent, questions: approvalQuestion, timeoutMs: 30_000 }))
        .rejects.toMatchObject({ name: 'UserQuestionError', code: 'NO_PROVIDER' })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('aborts the waterfall and rejects with ASK_TIMED_OUT when unattended or uncleared', async () => {
    vi.useFakeTimers()
    try {
      const ctx = await timedContext()
      onTestFinished(() => ctx.fiber.dispose())
      const agent = await liveAgent('blocking-expires')
      ctx.agents.enter(agent)
      let forwardedSignal: AbortSignal | undefined
      let timeoutId: QuestionTimeoutId | undefined
      ctx.on('user-questions/request', (request) => {
        forwardedSignal = request.signal
        timeoutId = request.timeout?.id
        expect(request.timeout).toEqual({ id: expect.any(String) as string, onExpire: 'reject' })
        return new Promise((_resolve, reject) => {
          request.signal?.addEventListener('abort', () => { reject(new Error('gateway cancelled')) }, { once: true })
        })
      })

      let settled = false
      const asked = ctx.userQuestions.ask({ agent, questions: approvalQuestion, timeoutMs: 30_000 })
        .finally(() => { settled = true })
      const rejection = expect(asked).rejects.toMatchObject({ name: 'UserQuestionError', code: 'ASK_TIMED_OUT' })

      await vi.advanceTimersByTimeAsync(29_999)
      expect(settled).toBe(false)
      expect(forwardedSignal?.aborted).toBe(false)

      await vi.advanceTimersByTimeAsync(1)
      await rejection
      expect(forwardedSignal?.aborted).toBe(true)
      expect(timeoutId).toBeDefined()
      expect(ctx.userQuestions.holdTimeout(agent, timeoutId!)).toBe(false)
      expect(await ctx.userQuestions.attachTimeout(agent, timeoutId!, new AbortController().signal)
        [Symbol.asyncIterator]().next()).toEqual({ done: true, value: undefined })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('streams remaining duration, stops expiring permanently once held, and notifies observers', async () => {
    vi.useFakeTimers()
    try {
      const ctx = await timedContext()
      onTestFinished(() => ctx.fiber.dispose())
      const agent = await liveAgent('blocking-clear')
      ctx.agents.enter(agent)
      const answer = Promise.withResolvers<{ answers: Array<{ id: string; selected: string[] }> }>()
      let timeoutId: QuestionTimeoutId | undefined
      ctx.on('user-questions/request', (request) => {
        timeoutId = request.timeout?.id
        return answer.promise
      })

      let settled = false
      const asked = ctx.userQuestions.ask({ agent, questions: approvalQuestion, timeoutMs: 30_000 })
        .finally(() => { settled = true })
      await Promise.resolve()
      expect(timeoutId).toBeDefined()

      await vi.advanceTimersByTimeAsync(5_000)
      const observer = ctx.userQuestions.attachTimeout(agent, timeoutId!, new AbortController().signal)[Symbol.asyncIterator]()
      expect(await observer.next()).toEqual({ done: false, value: { held: false, remainingMs: 25_000 } })

      const heldEvent = observer.next()
      expect(ctx.userQuestions.holdTimeout(agent, timeoutId!)).toBe(true)
      expect(await heldEvent).toEqual({ done: false, value: { held: true } })

      // A reconnecting Client after hold immediately sees held=true and never starts a countdown.
      const reconnected = ctx.userQuestions.attachTimeout(agent, timeoutId!, new AbortController().signal)[Symbol.asyncIterator]()
      expect(await reconnected.next()).toEqual({ done: false, value: { held: true } })
      const reconnectedEnd = reconnected.next()

      // Advancing well past the original 30s deadline keeps the request open until answered.
      await vi.advanceTimersByTimeAsync(60_000)
      expect(settled).toBe(false)

      const batch = { answers: [{ id: 'cua-app-access', selected: ['Allow'] }] }
      answer.resolve(batch)
      await expect(asked).resolves.toEqual(batch)
      expect(await observer.next()).toEqual({ done: true, value: undefined })
      expect(await reconnectedEnd).toEqual({ done: true, value: undefined })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('preserves caller ASK_ABORTED when the turn signal aborts before blocking timeout expiry', async () => {
    vi.useFakeTimers()
    try {
      const ctx = await timedContext()
      onTestFinished(() => ctx.fiber.dispose())
      const agent = await liveAgent('blocking-caller-abort')
      ctx.agents.enter(agent)
      const controller = new AbortController()
      ctx.on('user-questions/request', request => new Promise((_resolve, reject) => {
        request.signal?.addEventListener('abort', () => { reject(new Error('cancelled')) }, { once: true })
      }))

      const asked = ctx.userQuestions.ask({ agent, signal: controller.signal, questions: approvalQuestion, timeoutMs: 30_000 })
      const rejection = expect(asked).rejects.toMatchObject({ name: 'UserQuestionError', code: 'ASK_ABORTED' })
      await vi.advanceTimersByTimeAsync(2_000)
      controller.abort()
      await rejection
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('supports agentless blocking timeouts, concurrent agent timeouts, and service disposal cleanup', async () => {
    vi.useFakeTimers()
    try {
      const ctx = await timedContext()
      const agent = await liveAgent('blocking-lifecycle')
      ctx.agents.enter(agent)
      const resolvers: Array<PromiseWithResolvers<{ answers: Array<{ id: string; selected: string[] }> }>> = []
      ctx.on('user-questions/request', (request) => {
        const deferred = Promise.withResolvers<{ answers: Array<{ id: string; selected: string[] }> }>()
        request.signal?.addEventListener('abort', () => { deferred.reject(new Error('cancelled')) }, { once: true })
        resolvers.push(deferred)
        return deferred.promise
      })

      // Agentless blocking timeout still expires at its deadline.
      const agentless = ctx.userQuestions.ask({ questions: approvalQuestion, timeoutMs: 2_000 })
      const agentlessRejected = expect(agentless).rejects.toMatchObject({ name: 'UserQuestionError', code: 'ASK_TIMED_OUT' })
      await vi.advanceTimersByTimeAsync(2_000)
      await agentlessRejected

      // Two concurrent agent blocking timeouts keep the second tracked after the first resolves.
      const first = ctx.userQuestions.ask({ agent, questions: approvalQuestion, timeoutMs: 10_000 })
      const second = ctx.userQuestions.ask({ agent, questions: approvalQuestion, timeoutMs: 10_000 })
      const batch = { answers: [{ id: 'cua-app-access', selected: ['Allow'] }] }
      resolvers[1]!.resolve(batch)
      await expect(first).resolves.toEqual(batch)

      // Disposing the service closes any remaining blocking timeouts cleanly.
      const secondRejected = expect(second).rejects.toMatchObject({ name: 'UserQuestionError', code: 'PROVIDER_ERROR' })
      await ctx.fiber.dispose()
      await secondRejected
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('settles on expiry and discards late responses when a provider ignores request.signal', async () => {
    vi.useFakeTimers()
    try {
      const ctx = await timedContext()
      onTestFinished(() => ctx.fiber.dispose())
      const agent = await liveAgent('blocking-silent-provider')
      ctx.agents.enter(agent)

      const lateResolvers: Array<PromiseWithResolvers<{ answers: Array<{ id: string; selected: string[] }> }>> = []
      const timeoutIds: Array<QuestionTimeoutId | undefined> = []
      ctx.on('user-questions/request', (request) => {
        // Deliberately ignore request.signal to exercise Host-owned expiry enforcement.
        timeoutIds.push(request.timeout?.id)
        const deferred = Promise.withResolvers<{ answers: Array<{ id: string; selected: string[] }> }>()
        lateResolvers.push(deferred)
        return deferred.promise
      })

      const first = ctx.userQuestions.ask({ agent, questions: approvalQuestion, timeoutMs: 1_000 })
      const firstRejected = expect(first).rejects.toMatchObject({ name: 'UserQuestionError', code: 'ASK_TIMED_OUT' })
      await vi.advanceTimersByTimeAsync(1_000)
      await firstRejected
      expect(ctx.userQuestions.holdTimeout(agent, timeoutIds[0]!)).toBe(false)
      // Late approval after expiry is ignored and cannot grant permission.
      lateResolvers[0]!.resolve({ answers: [{ id: 'cua-app-access', selected: ['Allow'] }] })

      const second = ctx.userQuestions.ask({ agent, questions: approvalQuestion, timeoutMs: 1_000 })
      const secondRejected = expect(second).rejects.toMatchObject({ name: 'UserQuestionError', code: 'ASK_TIMED_OUT' })
      await vi.advanceTimersByTimeAsync(1_000)
      await secondRejected
      // Late rejection after expiry is absorbed cleanly without an unhandled rejection.
      lateResolvers[1]!.reject(new Error('late provider failure'))
      await Promise.resolve()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('rejects with ASK_TIMED_OUT even if a provider resolves inside its abort callback, and wraps synchronous throws', async () => {
    vi.useFakeTimers()
    try {
      const ctx = await timedContext()
      onTestFinished(() => ctx.fiber.dispose())
      const agent = await liveAgent('blocking-abort-resolve')
      ctx.agents.enter(agent)

      const unregisterResolveOnAbort = ctx.on('user-questions/request', (request) => {
        const deferred = Promise.withResolvers<{ answers: Array<{ id: string; selected: string[] }> }>()
        request.signal?.addEventListener('abort', () => {
          deferred.resolve({ answers: [{ id: 'cua-app-access', selected: ['Allow'] }] })
        }, { once: true })
        return deferred.promise
      })

      const asked = ctx.userQuestions.ask({ agent, questions: approvalQuestion, timeoutMs: 1_000 })
      const rejected = expect(asked).rejects.toMatchObject({ name: 'UserQuestionError', code: 'ASK_TIMED_OUT' })
      await vi.advanceTimersByTimeAsync(1_000)
      await rejected
      unregisterResolveOnAbort()

      ctx.on('user-questions/request', () => {
        throw new Error('sync listener crash')
      })
      await expect(ctx.userQuestions.ask({ agent, questions: approvalQuestion }))
        .rejects.toMatchObject({ name: 'UserQuestionError', code: 'PROVIDER_ERROR', message: 'sync listener crash' })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
