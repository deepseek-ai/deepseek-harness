import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import UserQuestionService, {
  TIMED_WAIT_PARAMETER,
  UserQuestionError,
  type AskUserQuestionAnswer,
} from '@deepseek-ai/dsh-user-questions'
import type { AskUserQuestionRequestEvent } from '@deepseek-ai/dsh-user-questions/types'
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
    const first = service.askTimed({ agent, questions: timedQuestions }, timedCallId, 1_000)
    const later = service.askTimed({ agent, questions: timedQuestions }, laterCallId, 2_000)
    const cancelled = expect(later).rejects.toMatchObject({ code: 'ASK_ABORTED' })

    await vi.advanceTimersByTimeAsync(1_000)
    await expect(first).resolves.toEqual({ pending: true, callId: timedCallId })
    const claim = service.attachWait(agent, laterCallId, new AbortController().signal)[Symbol.asyncIterator]()
    expect(await claim.next()).toEqual({ done: false, value: { remainingMs: 1_000 } })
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
    registerAnswerer(ctx, { ask: () => answer.promise })
    let settled = false
    const result = ctx.userQuestions.askTimed({ agent, questions: timedQuestions }, timedCallId, 5_000)
      .finally(() => { settled = true })
    const stream = ctx.userQuestions.attachWait(agent, timedCallId, new AbortController().signal)[Symbol.asyncIterator]()
    expect(await stream.next()).toEqual({ done: false, value: { remainingMs: 5_000 } })
    const end = stream.next()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(settled).toBe(false)
    await expect(ctx.userQuestions.askTimed({ agent, questions: timedQuestions }, timedCallId, 5_000))
      .rejects.toMatchObject({ code: 'DUPLICATE_WAIT' })
    const batch = { answers: [{ id: 'scope', selected: ['Tool only'] }] }
    answer.resolve(batch)
    await expect(result).resolves.toEqual(batch)
    expect(await end).toEqual({ done: true, value: undefined })
    expect(await ctx.userQuestions.attachWait(agent, timedCallId, new AbortController().signal)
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
    expect(seen[0]?.wait?.callId).toBe(timedCallId)
    expect(seen[0]?.wait?.timed).toBe(true)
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
    await ctx.fiber.dispose()
  })

  it('holds an unclaimed request until the deadline and then returns pending', async () => {
    vi.useFakeTimers()
    try {
      const ctx = await timedContext()
      const agent = await liveAgent('timed-unclaimed')
      ctx.agents.enter(agent)
      const events: Array<{ type: 'paused' | 'resumed'; id: string; reason?: string }> = []
      ctx.on('agent/paused', ({ agent: subject, id, reason }) => {
        if (subject === agent) events.push({ type: 'paused', id, reason })
      }, { global: true })
      ctx.on('agent/resumed', ({ agent: subject, id }) => {
        if (subject === agent) events.push({ type: 'resumed', id })
      }, { global: true })
      let settled = false
      const result = ctx.userQuestions.askTimed({ agent, questions: timedQuestions }, timedCallId, 5_000)
        .finally(() => { settled = true })

      await vi.advanceTimersByTimeAsync(4_999)
      expect(settled).toBe(false)
      expect(events).toEqual([{ type: 'paused', id: events[0]!.id, reason: 'question' }])
      await vi.advanceTimersByTimeAsync(1)
      await expect(result).resolves.toEqual({ pending: true, callId: timedCallId })
      expect(events).toEqual([
        { type: 'paused', id: events[0]!.id, reason: 'question' },
        { type: 'resumed', id: events[0]!.id },
      ])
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
      const events: Array<{ type: 'paused' | 'resumed'; id: string; reason?: string }> = []
      ctx.on('agent/paused', ({ agent: subject, id, reason }) => {
        if (subject === agent) events.push({ type: 'paused', id, reason })
      }, { global: true })
      ctx.on('agent/resumed', ({ agent: subject, id }) => {
        if (subject === agent) events.push({ type: 'resumed', id })
      }, { global: true })
      const controller = new AbortController()
      const result = ctx.userQuestions.askTimed(
        { agent, questions: timedQuestions, signal: controller.signal }, timedCallId, 5_000,
      )
      const rejection = expect(result).rejects.toMatchObject({ code: 'ASK_ABORTED' })

      await vi.advanceTimersByTimeAsync(1_000)
      expect(events).toEqual([{ type: 'paused', id: events[0]!.id, reason: 'question' }])
      controller.abort()

      await rejection
      expect(events).toEqual([
        { type: 'paused', id: events[0]!.id, reason: 'question' },
        { type: 'resumed', id: events[0]!.id },
      ])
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
    ['timed', 'approval question access requires a blocking request without wait'],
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
      ...(kind === 'timed' ? { wait: { callId: brandString<ToolCallId>('call') } } : {}),
    })).rejects.toMatchObject({ code: 'BAD_INTENT', message })
    expect(p.seen).toEqual([])
  })
})

describe('blocking question timeout', () => {
  const questions = [{ id: 'access', question: 'Allow?', detail: 'Access an app',
    options: [{ label: 'Allow' }, { label: 'Deny' }],
    intent: { kind: 'approval' as const, approve: 'Allow', reject: 'Deny' } }]
  const approved = { answers: [{ id: 'access', selected: ['Allow'] }] }

  async function setup() {
    const ctx = await timedContext()
    onTestFinished(() => ctx.fiber.dispose())
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    return ctx
  }

  it('validates the timeout and reports missing or failing providers immediately', async () => {
    const ctx = await setup()
    for (const timeoutMs of [0, -1, 1.5, Number.NaN, 2_147_483_648]) {
      await expect(ctx.userQuestions.ask({ questions, timeoutMs })).rejects.toMatchObject({ code: 'BAD_TIMEOUT' })
    }
    const ask = () => ctx.userQuestions.ask({ questions, timeoutMs: 30_000 })
    await expect(ask()).rejects.toMatchObject({ code: 'NO_PROVIDER' })
    ctx.on('user-questions/request', () => { throw new Error('offline') })
    await expect(ask()).rejects.toMatchObject({ code: 'PROVIDER_ERROR', message: 'offline' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('settles without waiting for an unresponsive provider and ignores its late answer', async () => {
    const ctx = await setup()
    const answer = Promise.withResolvers<AskUserQuestionAnswer>()
    let signal: AbortSignal | undefined
    ctx.on('user-questions/request', (request) => {
      signal = request.signal
      return answer.promise
    })
    const asked = ctx.userQuestions.ask({ questions, timeoutMs: 30_000 })
    const rejection = expect(asked).rejects.toMatchObject({ code: 'ASK_TIMED_OUT' })
    vi.advanceTimersByTime(29_999)
    expect(signal?.aborted).toBe(false)
    vi.advanceTimersByTime(1)
    await rejection
    expect(signal?.aborted).toBe(true)
    answer.resolve(approved)
    await expect(asked).rejects.toMatchObject({ code: 'ASK_TIMED_OUT' })
  })

  it.each(['abort', 'timeout', 'dispose', 'delayed timer'])('discards a provider approval during %s', async (reason) => {
    const ctx = await setup()
    const caller = new AbortController()
    const answer = Promise.withResolvers<AskUserQuestionAnswer>()
    let signal: AbortSignal | undefined
    ctx.on('user-questions/request', (request) => {
      signal = request.signal
      signal?.addEventListener('abort', () => { answer.resolve(approved) }, { once: true })
      return answer.promise
    })
    const asked = ctx.userQuestions.ask({ questions, signal: caller.signal, timeoutMs: 1000 })
    const code = reason === 'abort' || reason === 'dispose' ? 'ASK_ABORTED' : 'ASK_TIMED_OUT'
    const rejection = expect(asked).rejects.toMatchObject({ code })
    if (reason === 'abort') caller.abort()
    else if (reason === 'dispose') await ctx.fiber.dispose()
    else if (reason === 'timeout') vi.advanceTimersByTime(1000)
    else {
      vi.setSystemTime(Date.now() + 1001)
      answer.resolve(approved)
    }
    await rejection
    expect(signal?.aborted).toBe(true)
    expect(caller.signal.aborted).toBe(reason === 'abort')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('shares a hold across observers of one live question and rejects unrelated handles', async () => {
    const ctx = await setup()
    const agent = await liveAgent('deadline-owner')
    const other = await liveAgent('other-session')
    ctx.agents.enter(agent)
    ctx.agents.enter(other)
    const answer = Promise.withResolvers<AskUserQuestionAnswer>()
    const requests: AskUserQuestionRequestEvent[] = []
    ctx.on('user-questions/request', (request) => {
      requests.push(request)
      return answer.promise
    })
    const ask = () => ctx.userQuestions.ask({ agent, questions, timeoutMs: 1000 })
    const first = ask()
    const second = expect(ask()).rejects.toMatchObject({ code: 'ASK_TIMED_OUT' })
    const id = requests[0]?.timeout?.id
    if (id === undefined) throw new Error('missing timeout handle')
    expect(requests[0]).not.toHaveProperty('timeoutMs')
    expect(requests[0]).not.toHaveProperty('wait')
    const watch = (owner: Agent) => ctx.userQuestions.watchTimeout(owner, id, new AbortController().signal)[Symbol.asyncIterator]()
    expect((await watch(other).next()).done).toBe(true)
    expect(ctx.userQuestions.holdTimeout(other, id)).toBe(false)
    vi.advanceTimersByTime(500)
    const observers = [watch(agent), watch(agent)]
    for (const observer of observers) expect((await observer.next()).value).toEqual({ remainingMs: 500 })
    const held = observers.map(observer => observer.next())
    expect(ctx.userQuestions.holdTimeout(agent, id)).toBe(true)
    for (const frame of held) expect((await frame).value).toEqual({ held: true })
    vi.advanceTimersByTime(1000)
    await second
    expect((await watch(agent).next()).value).toEqual({ held: true })
    answer.resolve(approved)
    await expect(first).resolves.toEqual(approved)
    expect(ctx.userQuestions.holdTimeout(agent, id)).toBe(false)
    expect((await watch(agent).next()).done).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('emits agent/paused and agent/resumed classified by question intent and pairs on timeout', async () => {
    const ctx = await setup()
    const agent = await liveAgent('pause-events')
    ctx.agents.enter(agent)
    const events: Array<{ type: 'paused' | 'resumed'; id: string; reason?: string }> = []
    ctx.on('agent/paused', ({ agent: subject, id, reason }) => {
      if (subject === agent) events.push({ type: 'paused', id, reason })
    }, { global: true })
    ctx.on('agent/resumed', ({ agent: subject, id }) => {
      if (subject === agent) events.push({ type: 'resumed', id })
    }, { global: true })

    // Generic question -> reason: 'question'.
    const plain = Promise.withResolvers<AskUserQuestionAnswer>()
    const disposePlain = ctx.on('user-questions/request', () => plain.promise)
    const plainAsk = ctx.userQuestions.ask({ agent, questions: timedQuestions })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ type: 'paused', reason: 'question' })
    plain.resolve({ answers: [{ id: 'scope', selected: ['Tool only'] }] })
    await expect(plainAsk).resolves.toEqual({ answers: [{ id: 'scope', selected: ['Tool only'] }] })
    expect(events[1]).toEqual({ type: 'resumed', id: events[0]!.id })
    disposePlain()

    // Plan review intent -> reason: 'plan-review'.
    events.length = 0
    const disposeReview = registerAnswerer(ctx, provider('Approve'))
    await ctx.userQuestions.ask({
      agent,
      questions: [{
        id: 'plan', question: 'Approve plan?', detail: '# Plan',
        options: [{ label: 'Approve' }, { label: 'Revise' }],
        intent: { kind: 'plan-review', approve: 'Approve' },
      }],
    })
    expect(events).toEqual([
      { type: 'paused', id: events[0]!.id, reason: 'plan-review' },
      { type: 'resumed', id: events[0]!.id },
    ])
    disposeReview()

    // Approval intent with blocking timeout -> reason: 'approval', resumed on expiry.
    events.length = 0
    const hung = Promise.withResolvers<AskUserQuestionAnswer>()
    ctx.on('user-questions/request', () => hung.promise)
    const timed = ctx.userQuestions.ask({ agent, questions, timeoutMs: 1_000 })
    const rejection = expect(timed).rejects.toMatchObject({ code: 'ASK_TIMED_OUT' })
    expect(events).toEqual([{ type: 'paused', id: events[0]!.id, reason: 'approval' }])
    vi.advanceTimersByTime(1_000)
    await rejection
    expect(events).toEqual([
      { type: 'paused', id: events[0]!.id, reason: 'approval' },
      { type: 'resumed', id: events[0]!.id },
    ])

    // A listener that aborts synchronously during agent/paused aborts immediately and still emits resumed.
    events.length = 0
    const syncAbort = new AbortController()
    const disposeSyncAbort = ctx.on('agent/paused', ({ agent: subject }) => {
      if (subject === agent) syncAbort.abort()
    }, { global: true })
    await expect(ctx.userQuestions.ask({ agent, questions, signal: syncAbort.signal })).rejects.toMatchObject({ code: 'ASK_ABORTED' })
    disposeSyncAbort()
    expect(events).toEqual([
      { type: 'paused', id: events[0]!.id, reason: 'approval' },
      { type: 'resumed', id: events[0]!.id },
    ])

    // Validation failures (BAD_TIMEOUT) do not emit pause events.
    events.length = 0
    await expect(ctx.userQuestions.ask({ agent, questions, timeoutMs: 0 })).rejects.toMatchObject({ code: 'BAD_TIMEOUT' })
    expect(events).toEqual([])
  })
})
