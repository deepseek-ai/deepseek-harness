/** Live title input remains owned while projection registration is pending. */
import { prepareStoredSession, createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { Context, FiberState } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import LlmRuntime, { createUserMessage, markAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import { buildSessionHeader, type Session, type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionTitleProviderId } from '@deepseek-ai/dsh-session-title/types'
import SessionTitleService, { type SessionTitleProviderRequest } from '@deepseek-ai/dsh-session-title'
import { deepFreeze } from '@deepseek-ai/dsh-util-values'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

const CONFIG = { fallbackMaxWords: 8, fallbackMaxBytes: 64, maxTitleBytes: 256 }

async function setup(key: 'title' | 'titleInput' | 'titleSnapshot') {
  const ctx = new Context()
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  onTestFinished(async () => {
    release.resolve(undefined)
    await ctx.fiber.dispose()
  })
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(LlmRuntime)
  const register = ctx.sessionProjections.register.bind(ctx.sessionProjections)
  const spy = vi.spyOn(ctx.sessionProjections, 'register').mockImplementation(async (definition) => {
    const handle = await register(definition)
    if (definition.key === key) {
      entered.resolve(undefined)
      await release.promise
    }
    return handle
  })
  onTestFinished(() => { spy.mockRestore() })
  return { ctx, entered: entered.promise, release }
}

function message(session: Session, text: string) {
  return session.append('user/message', createUserMessage({
    content: [{ type: 'text', text }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
}

function titleWritten(ctx: Context, session: Session, kind: 'fallback' | 'provider') {
  const written = Promise.withResolvers<undefined>()
  ctx.on('session/event', (target, event) => {
    if (target === session && event.type === 'session/title' && event.data.source.kind === kind) written.resolve(undefined)
  })
  return written.promise
}

describe('SessionTitleService activation', () => {
  it.each(['title', 'titleInput', 'titleSnapshot'] as const)('retains the first message while %s registration is pending', async (key) => {
    const { ctx, entered, release } = await setup(key)
    const fiber = ctx.plugin(SessionTitleService, CONFIG)
    await entered
    expect(ctx.get('sessionTitle')).toBeUndefined()
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('title-activation-pending-registration') })
    const written = titleWritten(ctx, session, 'fallback')
    const first = message(session, 'First message during activation')
    message(session, 'Second message during activation')

    release.resolve(undefined)
    await fiber
    await written

    expect(ctx.sessionTitle.get(session)).toMatchObject({
      title: 'First message during activation', messageSeqs: [first.seq], source: { kind: 'fallback' },
    })
    expect(session.snapshotEvents().filter(event => event.type === 'session/title')).toHaveLength(1)
  })

  it('uses the fallback for input received before a provider registers', async () => {
    const { ctx, entered, release } = await setup('titleInput')
    const requests: SessionTitleProviderRequest[] = []
    const provider = ctx.inject(['sessionTitle'], (owner) => {
      owner.sessionTitle.register({
        id: brandString<SessionTitleProviderId>('activation'), automatic: 'all-prompts',
        async generate(request) {
          requests.push(request)
          return { title: 'Generated after activation', messageSeqs: request.messages.map(item => item.seq) }
        },
      })
    })
    const fiber = ctx.plugin(SessionTitleService, CONFIG)
    await entered
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('title-before-provider-registration') })
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    const fallbackWritten = titleWritten(ctx, session, 'fallback')
    const first = message(session, 'Prompt before provider registration')
    const route = { provider: 'main-provider', model: 'main-model' }
    session.append('request/header', { header: { config: route }, reason: 'initial' })
    void ctx.llm.stream(markAgentLoopRequest(deepFreeze({ ...route, sessionId: session.id, messages: session.deriveMessages() })))

    release.resolve(undefined)
    await fiber
    await provider
    await fallbackWritten

    expect(requests).toEqual([])
    expect(ctx.sessionTitle.get(session)).toMatchObject({ messageSeqs: [first.seq], source: { kind: 'fallback' } })

    const providerWritten = titleWritten(ctx, session, 'provider')
    const later = message(session, 'Prompt after provider registration')
    void ctx.llm.stream(markAgentLoopRequest(deepFreeze({ ...route, sessionId: session.id, messages: session.deriveMessages() })))
    await providerWritten

    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ route, messages: [
      { seq: first.seq, text: 'Prompt before provider registration' },
      { seq: later.seq, text: 'Prompt after provider registration' },
    ] })
  })

  it('does not title a Session disposed before activation', async () => {
    const { ctx, entered, release } = await setup('title')
    const fiber = ctx.plugin(SessionTitleService, CONFIG)
    await entered
    const data = await ctx.sessionData.create(buildSessionHeader(brandString<SessionId>('session-1')))
    let removed: Session
    try {
      removed = prepareStoredSession(ctx, data, { mode: 'create' })
      await data.flush()
    } catch (error: unknown) {
      await data.close().catch((_closeError: unknown) => {
        // The preparation or flush failure stays primary when releasing the unreleased data also fails.
      })
      throw error
    }
    const detach = ctx.sessions.enter(removed)
    ctx.sessions.announce(removed)
    message(removed, 'Removed during activation')
    detach()
    const live = await createLiveSession(ctx, { id: brandString<SessionId>('title-live-after-disposal') })
    const written = titleWritten(ctx, live, 'fallback')
    message(live, 'Still live')

    release.resolve(undefined)
    await fiber
    await written

    expect(ctx.sessionTitle.get(removed)).toBeUndefined()
    expect(ctx.sessionTitle.get(live)?.title).toBe('Still live')
  })

  it.each(['dispose', 'reject'] as const)('does not write a title after activation %s', async (ending) => {
    const { ctx, entered, release } = await setup('titleInput')
    const fiber = ctx.plugin(SessionTitleService, CONFIG)
    await entered
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('title-input-never-commit') })
    message(session, 'Never commit this title')
    if (ending === 'dispose') {
      const disposal = fiber.dispose()
      release.resolve(undefined)
      await disposal
    } else {
      const failed = expect(Promise.resolve(fiber)).rejects.toThrow('registration failed')
      release.reject(new Error('registration failed'))
      await failed
    }

    expect(session.snapshotEvents().filter(event => event.type === 'session/title')).toEqual([])
    expect(ctx.get('sessionTitle')).toBeUndefined()
  })

  it('ignores a message that arrives while the service unloads', async () => {
    const { ctx, release } = await setup('title')
    release.resolve(undefined)
    const fiber = await ctx.plugin(SessionTitleService, CONFIG)
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('title-message-during-unload') })
    const held = Promise.withResolvers<undefined>()
    void fiber.task(() => held.promise)
    const { signal } = fiber
    const disposal = fiber.dispose()
    // The pending task keeps the listener mounted after unloading starts.
    if (!signal.aborted) await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    expect(fiber.isLive).toBe(false)
    message(session, 'Arrives during unload')
    held.resolve(undefined)
    await disposal

    expect(session.snapshotEvents().filter(event => event.type === 'session/title')).toEqual([])
  })

  it('reports one deferred fallback failure and still titles another Session', async () => {
    const { ctx, entered, release } = await setup('titleInput')
    const warn = vi.spyOn(ctx.logger, 'warn')
    onTestFinished(() => { warn.mockRestore() })
    ctx.on('internal/status', (fiber) => {
      if (fiber.runtime?.callback !== SessionTitleService || fiber.state !== FiberState.ACTIVE) return
      const get = vi.spyOn(ctx.sessionTitle, 'get').mockImplementationOnce(() => { throw new Error('title read failed') })
      onTestFinished(() => { get.mockRestore() })
    })
    const fiber = ctx.plugin(SessionTitleService, CONFIG)
    await entered
    message(await createLiveSession(ctx, { id: brandString<SessionId>('title-deferred-failure-subject') }), 'Failed title read')
    const live = await createLiveSession(ctx, { id: brandString<SessionId>('title-deferred-failure-unaffected') })
    const written = titleWritten(ctx, live, 'fallback')
    message(live, 'Unaffected title')
    release.resolve(undefined)
    await fiber
    await written

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('session/event listener rejected: Error: title read failed'))
    expect(ctx.sessionTitle.get(live)?.title).toBe('Unaffected title')
  })
})
