import AgentRegistry from '@deepseek-ai/dsh-agent'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import LlmRuntime, { createUserMessage, markAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import { deepFreeze } from '@deepseek-ai/dsh-util-values'
import { buildForkSeed, type Session, type SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { SessionTitleProviderId } from '@deepseek-ai/dsh-session-title/types'
import SessionTitleService, {
  type SessionTitleProvider,
  type SessionTitleProviderRequest,
  type SessionTitleProviderResult,
  type SessionTitleSnapshot,
} from '@deepseek-ai/dsh-session-title'

const CONFIG = {
  fallbackMaxWords: 5,
  fallbackMaxBytes: 24,
  maxTitleBytes: 24,
} as const

function deferred<T>(): {
  promise: Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
} {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept
    reject = decline
  })
  return { promise, resolve, reject }
}

async function settle(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0))
}

function appendHumanPrompt(session: Session, text: string) {
  return session.append('user/message', createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }), { surfaceOp: 'append' })
}

function appendRoute(session: Session, reason: 'initial' | 'change' = 'initial'): void {
  session.append('request/header', {
    header: { config: { provider: 'main-route', model: 'chat-model' } },
    reason,
  })
}

describe('SessionTitleService Provider lifecycle', () => {
  it.each(['fork', 'subagent'] as const)('does not schedule first-prompt generation for an empty %s', async (kind) => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SessionTitleService, CONFIG)
    const generate = vi.fn(async () => ({ title: 'Unexpected', messageSeqs: [] }))
    ctx.sessionTitle.register({ id: brandString<SessionTitleProviderId>('first'), automatic: 'first-prompt', generate })
    const source = await createLiveSession(ctx, { id: brandString<SessionId>('empty-source') })
    const sourceEvents = source.snapshotEvents()
    const sourceCut = sourceEvents.at(-1)?.seq
    let child: Session
    if (kind === 'fork') {
      const seed = sourceCut === undefined ? [] : buildForkSeed(sourceEvents, sourceCut)
      const inheritedEventCount = SessionLogOffset(sourceCut === undefined ? 0 : sourceCut + 1)
      child = await createLiveSession(ctx, {
        id: brandString<SessionId>('title-provider-seeded-child'),
        seed,
        inheritedEventCount,
        meta: { isSeeded: true },
      })
    } else {
      child = await createLiveSession(ctx, {
        id: brandString<SessionId>('child'),
        meta: { origin: 'subagent', parentSession: source.id },
      })
    }
    expect(child.header.parentSession).toBe(kind === 'fork' ? undefined : source.id)
    appendHumanPrompt(child, 'First own prompt')
    appendRoute(child)
    await settle()
    expect(generate).not.toHaveBeenCalled()
  })

  it('inherits title events across forks, skips first-prompt retitling, and lets all-messages update later', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SessionTitleService, CONFIG)
    const parent = await createLiveSession(ctx, { id: brandString<SessionId>('title-parent') })
    parent.append('turn/start', {
      turn: 1,
    })
    const inheritedMessage = appendHumanPrompt(parent, 'Inherited title prompt')
    await settle()
    parent.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    const parentEvents = parent.snapshotEvents()
    const parentCut = parentEvents.at(-1)!.seq
    const child = await createLiveSession(ctx, {
      id: brandString<SessionId>('title-child'),
      seed: buildForkSeed(parentEvents, parentCut),
      inheritedEventCount: SessionLogOffset(parentCut + 1),
      meta: { isSeeded: true },
    })
    expect(ctx.sessionTitle.get(child)).toEqual(ctx.sessionTitle.get(parent))
    expect(child.snapshotEvents().find(event => event.type === 'session/title'))
      .toEqual(parent.snapshotEvents().find(event => event.type === 'session/title'))

    const firstGenerate = vi.fn(async (request: SessionTitleProviderRequest) => ({
      title: 'Should not run',
      messageSeqs: [request.messages[0]!.seq],
    }))
    const disposeFirst = ctx.sessionTitle.register({
      id: brandString<SessionTitleProviderId>('fork-first'),
      automatic: 'first-prompt',
      generate: firstGenerate,
    })
    child.append('turn/start', {
      turn: 2,
    })
    const childMessage = appendHumanPrompt(child, 'Child follow-up prompt')
    await settle()
    appendRoute(child)
    await settle()
    child.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    expect(firstGenerate).not.toHaveBeenCalled()
    await disposeFirst()

    const allGenerate = vi.fn(async (request: SessionTitleProviderRequest) => ({
      title: 'Fork all prompts',
      messageSeqs: request.messages.map(message => message.seq),
    }))
    ctx.sessionTitle.register({
      id: brandString<SessionTitleProviderId>('fork-all'),
      automatic: 'all-prompts',
      generate: allGenerate,
    })
    child.append('turn/start', {
      turn: 3,
    })
    const latestMessage = appendHumanPrompt(child, 'Retitle the fork now')
    await settle()
    appendRoute(child, 'change')
    await settle()
    child.append('turn/end', { turn: 3, reason: { kind: 'completed' } })

    expect(allGenerate).toHaveBeenCalledOnce()
    expect(ctx.sessionTitle.get(child)).toMatchObject({
      title: 'Fork all prompts',
      messageSeqs: [inheritedMessage.seq, childMessage.seq, latestMessage.seq],
      source: { kind: 'provider', provider: brandString<SessionTitleProviderId>('fork-all') },
    })
    expect(ctx.sessionTitle.get(parent)?.title).toBe('Inherited title prompt')
  })

  it('runs a first-prompt provider once after the routed request and retries only through refresh', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SessionTitleService, CONFIG)
    const requests: SessionTitleProviderRequest[] = []
    const provider: SessionTitleProvider = {
      id: brandString<SessionTitleProviderId>('first-model'),
      automatic: 'first-prompt',
      async generate(request) {
        requests.push(request)
        return {
          title: '\u001B[31m  A   model-generated title that is too long  ',
          messageSeqs: [request.messages[0]!.seq],
          model: { provider: 'aux-route', model: 'title-model' },
        }
      },
    }
    ctx.sessionTitle.register(provider)
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('first-provider') })
    session.append('turn/start', {
      turn: 1,
    })
    const first = appendHumanPrompt(session, 'Explain asynchronous title generation')
    await settle()
    expect(ctx.sessionTitle.get(session)?.source.kind).toBe('fallback')

    appendRoute(session)
    await settle()

    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      session,
      messages: [{ seq: first.seq, text: 'Explain asynchronous title generation' }],
      route: { provider: 'main-route', model: 'chat-model' },
    })
    // The service captures the fallback it ensured immediately before the
    // provider call, and that fallback event can follow the source message.
    expect(requests[0]?.currentTitle).toMatchObject({
      source: { kind: 'fallback' },
      messageSeqs: [first.seq],
    })
    expect(requests[0]?.currentTitle?.eventSeq).toBeGreaterThan(first.seq)
    expect(ctx.sessionTitle.get(session)).toMatchObject({
      title: 'A model-generated title',
      messageSeqs: [first.seq],
      source: {
        kind: 'provider',
        provider: brandString<SessionTitleProviderId>('first-model'),
        model: { provider: 'aux-route', model: 'title-model' },
      },
    })

    const second = appendHumanPrompt(session, 'A later prompt')
    appendRoute(session, 'change')
    await settle()
    expect(requests).toHaveLength(1)

    await ctx.sessionTitle.refresh(session)
    expect(requests).toHaveLength(2)
    expect(requests[1]?.messages.map(message => message.seq)).toEqual([first.seq, second.seq])
  })

  it('omits currentTitle when a one-byte cap makes the fallback underivable from a multibyte message', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SessionTitleService, { fallbackMaxWords: 5, fallbackMaxBytes: 1, maxTitleBytes: 24 })
    const currentTitles: (SessionTitleSnapshot | undefined)[] = []
    ctx.sessionTitle.register({
      id: brandString<SessionTitleProviderId>('absent-current'),
      automatic: 'all-prompts',
      async generate(request) {
        currentTitles.push(request.currentTitle)
        return { title: 'Provided title', messageSeqs: request.messages.map(message => message.seq) }
      },
    })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('underivable-fallback') })
    session.append('turn/start', { turn: 1 })
    appendHumanPrompt(session, '番')
    await settle()
    appendRoute(session)
    await settle()

    expect(currentTitles).toEqual([undefined])
    expect(ctx.sessionTitle.get(session)).toMatchObject({
      title: 'Provided title',
      source: { kind: 'provider', provider: brandString<SessionTitleProviderId>('absent-current') },
    })
  })

  it('passes the latest accepted title snapshot to each provider revision', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SessionTitleService, CONFIG)
    const currentTitles: (SessionTitleSnapshot | undefined)[] = []
    ctx.sessionTitle.register({
      id: brandString<SessionTitleProviderId>('current-title'),
      automatic: 'all-prompts',
      async generate(request) {
        currentTitles.push(request.currentTitle)
        return {
          title: `Revision ${String(currentTitles.length)}`,
          messageSeqs: request.messages.map(message => message.seq),
        }
      },
    })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('current-title-snapshot') })
    session.append('turn/start', { turn: 1 })
    const first = appendHumanPrompt(session, 'First prompt')
    await settle()
    appendRoute(session)
    await settle()

    expect(currentTitles[0]).toMatchObject({
      source: { kind: 'fallback' },
      messageSeqs: [first.seq],
    })

    appendHumanPrompt(session, 'Second prompt')
    appendRoute(session, 'change')
    await settle()

    expect(currentTitles[1]).toMatchObject({
      title: 'Revision 1',
      messageSeqs: [first.seq],
      source: { kind: 'provider', provider: brandString<SessionTitleProviderId>('current-title') },
    })
    expect(Object.isFrozen(currentTitles[1])).toBe(true)
  })

  it('preserves provider input order across bounded title-input chunks', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SessionTitleService, CONFIG)
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('chunked-provider-input') })
    session.append('turn/start', { turn: 1 })
    const messages = Array.from({ length: 70 }, (_, index) =>
      appendHumanPrompt(session, `Prompt ${String(index)}`))
    await settle()
    const generate = vi.fn(async (request: SessionTitleProviderRequest): Promise<SessionTitleProviderResult> => ({
      title: 'Chunked history',
      messageSeqs: request.messages.map(message => message.seq),
    }))
    ctx.sessionTitle.register({
      id: brandString<SessionTitleProviderId>('chunked-provider'),
      automatic: 'all-prompts',
      generate,
    })

    await ctx.sessionTitle.refresh(session)

    expect(generate).toHaveBeenCalledOnce()
    expect(generate.mock.calls[0]?.[0].messages).toEqual(messages.map((message, index) => ({
      seq: message.seq,
      text: `Prompt ${String(index)}`,
    })))
  })

  it('cuts a first-message provider request at its scheduled watermark when a newer prompt lands first', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SessionTitleService, CONFIG)
    const requests: SessionTitleProviderRequest[] = []
    ctx.sessionTitle.register({
      id: brandString<SessionTitleProviderId>('watermark-cut'),
      automatic: 'first-prompt',
      async generate(request) {
        requests.push(request)
        return {
          title: 'Watermarked title',
          messageSeqs: request.messages.map(message => message.seq),
        }
      },
    })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('watermark-cut') })
    session.append('turn/start', {
      turn: 1,
    })
    const first = appendHumanPrompt(session, 'First prompt')
    await settle()
    appendHumanPrompt(session, 'A newer prompt before the route')
    appendRoute(session)
    await settle()

    expect(requests).toHaveLength(1)
    expect(requests[0]?.messages).toEqual([{ seq: first.seq, text: 'First prompt' }])
    expect(ctx.sessionTitle.get(session)).toMatchObject({
      title: 'Watermarked title',
      messageSeqs: [first.seq],
      source: { kind: 'provider', provider: brandString<SessionTitleProviderId>('watermark-cut') },
    })
  })

  it('rejects a second provider and drains stale work when the winner is disposed', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SessionTitleService, CONFIG)
    const pending = deferred<SessionTitleProviderResult>()
    let observedSignal: AbortSignal | undefined
    const first: SessionTitleProvider = {
      id: brandString<SessionTitleProviderId>('winner'),
      automatic: 'all-prompts',
      generate(request) {
        observedSignal = request.signal
        return pending.promise
      },
    }
    const dispose = ctx.sessionTitle.register(first)
    expect(() => ctx.sessionTitle.register({
      id: brandString<SessionTitleProviderId>('duplicate'),
      automatic: 'first-prompt',
      generate: async () => ({ title: 'duplicate', messageSeqs: [SessionSeq(0)] }),
    })).toThrow(/already registered/)

    const session = await createLiveSession(ctx, { id: brandString<SessionId>('dispose-provider') })
    session.append('turn/start', {
      turn: 1,
    })
    const message = appendHumanPrompt(session, 'Generate this title')
    await settle()
    appendRoute(session)
    await settle()
    expect(observedSignal?.aborted).toBe(false)

    const disposal = dispose()
    expect(observedSignal?.aborted).toBe(true)
    let disposed = false
    void disposal.then(() => { disposed = true })
    await settle()
    expect(disposed).toBe(false)
    pending.resolve({ title: 'stale provider result', messageSeqs: [message.seq] })
    await disposal
    expect(disposed).toBe(true)
    expect(ctx.sessionTitle.get(session)?.source.kind).toBe('fallback')

    const replacement: SessionTitleProvider = {
      id: brandString<SessionTitleProviderId>('replacement'),
      automatic: 'first-prompt',
      generate: async () => ({ title: 'replacement', messageSeqs: [message.seq] }),
    }
    const disposeReplacement = ctx.sessionTitle.register(replacement)
    await disposeReplacement()
  })

  it('accepts a replacement while the previous provider drains and discards its late result', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SessionTitleService, CONFIG)
    const pending = deferred<SessionTitleProviderResult>()
    const dispose = ctx.sessionTitle.register({
      id: brandString<SessionTitleProviderId>('retiring'),
      automatic: 'all-prompts',
      generate: () => pending.promise,
    })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('replace-while-draining') })
    session.append('turn/start', { turn: 1 })
    const message = appendHumanPrompt(session, 'Generate this title')
    await settle()
    appendRoute(session)
    await settle()

    const disposal = dispose()
    const disposeReplacement = ctx.sessionTitle.register({
      id: brandString<SessionTitleProviderId>('replacement'),
      automatic: 'all-prompts',
      generate: async () => ({ title: 'replacement', messageSeqs: [message.seq] }),
    })
    expect(() => ctx.sessionTitle.register({
      id: brandString<SessionTitleProviderId>('duplicate'),
      automatic: 'first-prompt',
      generate: async () => ({ title: 'duplicate', messageSeqs: [message.seq] }),
    })).toThrow(/"replacement" is already registered/)
    pending.resolve({ title: 'stale provider result', messageSeqs: [message.seq] })
    await disposal
    expect(ctx.sessionTitle.get(session)?.title).not.toBe('stale provider result')
    await disposeReplacement()
  })

  it('supersedes an older all-messages revision and cannot commit an ignored abort', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SessionTitleService, CONFIG)
    const firstResult = deferred<SessionTitleProviderResult>()
    const requests: SessionTitleProviderRequest[] = []
    const provider: SessionTitleProvider = {
      id: brandString<SessionTitleProviderId>('all-model'),
      automatic: 'all-prompts',
      generate(request) {
        requests.push(request)
        if (requests.length === 1) return firstResult.promise
        return Promise.resolve({
          title: 'Newest complete title',
          messageSeqs: request.messages.map(message => message.seq),
        })
      },
    }
    ctx.sessionTitle.register(provider)
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('supersede') })
    session.append('turn/start', {
      turn: 1,
    })
    const first = appendHumanPrompt(session, 'First prompt')
    await settle()
    appendRoute(session)
    await settle()

    const second = appendHumanPrompt(session, 'Second prompt')
    expect(requests[0]?.signal.aborted).toBe(true)
    appendRoute(session, 'change')
    await settle()
    expect(ctx.sessionTitle.get(session)).toMatchObject({
      title: 'Newest complete title',
      messageSeqs: [first.seq, second.seq],
    })

    firstResult.resolve({ title: 'Old ignored result', messageSeqs: [first.seq] })
    await settle()
    expect(ctx.sessionTitle.get(session)?.title).toBe('Newest complete title')
  })

  it('runs an all-messages revision when the next main request reuses its logged header', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SessionTitleService, CONFIG)
    const requests: SessionTitleProviderRequest[] = []
    ctx.sessionTitle.register({
      id: brandString<SessionTitleProviderId>('unchanged-route'),
      automatic: 'all-prompts',
      async generate(request) {
        requests.push(request)
        return {
          title: `Revision ${requests.length}`,
          messageSeqs: request.messages.map(message => message.seq),
        }
      },
    })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('unchanged-route') })
    session.append('turn/start', {
      turn: 1,
    })
    session.append('step/start', { turn: 1, step: 1 })
    const first = appendHumanPrompt(session, 'First routed prompt')
    await settle()
    appendRoute(session)
    await settle()
    session.append('step/end', { turn: 1, step: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    session.append('turn/start', {
      turn: 2,
    })
    session.append('step/start', { turn: 2, step: 1 })
    const second = appendHumanPrompt(session, 'Second prompt on the same route')
    await settle()
    void ctx.llm.stream(markAgentLoopRequest(deepFreeze({
      provider: 'main-route',
      model: 'chat-model',
      messages: session.deriveMessages(),
      sessionId: session.id,
    })))
    await settle()

    expect(session.snapshotEvents().filter(event => event.type === 'request/header')).toHaveLength(1)
    expect(requests).toHaveLength(2)
    expect(requests[1]).toMatchObject({
      messages: [
        { seq: first.seq, text: 'First routed prompt' },
        { seq: second.seq, text: 'Second prompt on the same route' },
      ],
      route: { provider: 'main-route', model: 'chat-model' },
    })
  })

  it('ignores model streams that are not a matching loop request', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SessionTitleService, CONFIG)
    const generate = vi.fn(async (request: SessionTitleProviderRequest): Promise<SessionTitleProviderResult> => ({
      title: 'Unexpected title',
      messageSeqs: request.messages.map(message => message.seq),
    }))
    ctx.sessionTitle.register({
      id: brandString<SessionTitleProviderId>('request-filter'),
      automatic: 'all-prompts',
      generate,
    })
    const options = { provider: 'main-route', model: 'chat-model', messages: [] }

    void ctx.llm.stream(deepFreeze(options))
    void ctx.llm.stream(markAgentLoopRequest(deepFreeze({ ...options, sessionId: brandString<SessionId>('missing') })))
    const quiet = await createLiveSession(ctx, { id: brandString<SessionId>('quiet') })
    void ctx.llm.stream(markAgentLoopRequest(deepFreeze({ ...options, sessionId: quiet.id })))
    const pending = await createLiveSession(ctx, { id: brandString<SessionId>('unmatched-boundary') })
    pending.append('turn/start', {
      turn: 1,
    })
    appendHumanPrompt(pending, 'Wait for a matching request boundary')
    await settle()
    void ctx.llm.stream(markAgentLoopRequest(deepFreeze({ ...options, sessionId: pending.id })))
    await settle()

    expect(generate).not.toHaveBeenCalled()
  })

  it('contains automatic failures but lets explicit refresh reject', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SessionTitleService, CONFIG)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    const provider: SessionTitleProvider = {
      id: brandString<SessionTitleProviderId>('failing'),
      automatic: 'all-prompts',
      generate: async () => { throw new Error('title backend failed') },
    }
    ctx.sessionTitle.register(provider)
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('failure') })
    session.append('turn/start', {
      turn: 1,
    })
    appendHumanPrompt(session, 'Keep a fallback')
    await settle()
    appendRoute(session)
    await settle()

    expect(ctx.sessionTitle.get(session)?.source.kind).toBe('fallback')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('automatic title generation failed'))
    await expect(ctx.sessionTitle.refresh(session)).rejects.toThrow('title backend failed')
    warn.mockRestore()
  })
})
