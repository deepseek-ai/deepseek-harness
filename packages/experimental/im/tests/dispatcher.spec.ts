/**
 * The dispatchers: the innermost `im/message` listener that hands every addressed, otherwise unhandled message to the
 * hosted session of its source's dispatcher (`sources[].dispatch`), with a chat header and source-wide `im/resolve-chat`
 * access; and the run-time admission rules of `ctx.im.sources`.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { createThreadChat, Satori, h } from '@deepseek-ai/cordis-plugin-im-core'
import type { InboundMessage } from '@deepseek-ai/cordis-plugin-im-core'
import { createTextMode, FakeAdapter } from '@deepseek-ai/cordis-plugin-im-core/src/testing.ts'
import { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import {
  ImChatKey, ImMessageKey, ImSourceId, type ImMessage, type ImMessageEvent, type ImOutcome, type ImSessionRecord, type ImSourceConfig,
  type ImSourceDispatchInput, type ImSourceInput,
} from '../src/api.ts'
import { Config, DEFAULT_DISPATCHER_PROMPT, SourceConfig } from '../src/config.ts'
import {
  chatHeader, COMPOSITION_RESET_REASON, DISPATCHER_OWNER, ImDispatcher, ImDispatchers, sourceDispatcherKey, type ImDispatcherSessions,
} from '../src/dispatcher.ts'
import { ImError } from '../src/error.ts'
import { ImService } from '../src/index.ts'
import { boot, cleanRoots, COMPOSITION, insertions, type SessionsHarness } from './support/sessions-harness.ts'

const GROUP = ImChatKey('fake:bot', 'chat')
const DIRECT = ImChatKey('fake:bot', 'dm')
const SOURCES: ImSourceInput[] = [
  { id: 'team', bot: 'fake:bot', chats: ['chat'], writable: true },
  { id: 'readers', bot: 'fake:bot', writable: false },
]
const DISPATCHER = {
  agentPreset: COMPOSITION.agentPreset, provider: COMPOSITION.provider, model: COMPOSITION.model, cwd: COMPOSITION.cwd,
}

interface Harness {
  base: SessionsHarness
  service: ImService
  bot: FakeAdapter
}

const booted: Harness[] = []

/** Boot the real IM service over the sessions harness and provide the given sources. */
async function mount(sources: readonly ImSourceInput[] = SOURCES, sourceWaitMs?: number): Promise<Harness> {
  const base = await boot({ withoutStart: true, config: { retryIntervalMs: 60_000 } })
  const ctx = base.ctx
  await ctx.plugin(Satori)
  await ctx.plugin(FakeAdapter, { modes: { text: createTextMode() }, selfId: 'bot-user' })
  ctx.provide('attachments', { saveImages: async () => [] } as never)
  await ctx.plugin(ImService, Config({ retryIntervalMs: 60_000, ...sourceWaitMs === undefined ? {} : { sourceWaitMs } }))
  for (const source of sources) ctx.im.sources.provide(source)
  const bot = ctx.bots.find(candidate => candidate instanceof FakeAdapter) as FakeAdapter
  const harness: Harness = { base, service: ctx.im, bot }
  booted.push(harness)
  return harness
}

function inbound(id: string, patch: Partial<InboundMessage> = {}): InboundMessage {
  return {
    id,
    chat: { id: 'chat', type: 'group' },
    sender: { id: 'user-1', name: 'User' },
    content: h('message', h.text(`hello ${id}`)),
    mentions: { self: true, all: false, users: [] },
    time: 1000,
    referrer: undefined,
    raw: null,
    ...patch,
  }
}

function deliver(bot: FakeAdapter, message: InboundMessage): Promise<void> {
  return bot.receive(bot.session({ type: 'message', id: message.id, timestamp: message.time, message }))
}

/** The outcome the store recorded for one message, once dispatch settled. */
async function outcomeOf(service: ImService, id: string): Promise<ImOutcome | undefined> {
  const key = ImMessageKey('fake:bot', id)
  // Dispatching opens the dispatcher's agent first, which takes longer than the default wait on a loaded machine.
  await vi.waitFor(() => { expect(service.store.state(key)?.dispatch).toBe('done') }, { timeout: 10_000 })
  return service.store.state(key)?.outcome
}

afterEach(async () => {
  for (const harness of booted.splice(0)) await harness.base.ctx.fiber.dispose().catch(() => {})
})

afterAll(cleanRoots)

describe('source dispatcher configuration', () => {
  it('is absent by default and fills its defaults when configured', () => {
    expect(SourceConfig(SOURCES[0]).dispatch).toBeUndefined()
    expect(SourceConfig({ ...SOURCES[0]!, dispatch: DISPATCHER }).dispatch).toEqual({
      ...DISPATCHER, output: 'none', delivery: 'steer', prompt: DEFAULT_DISPATCHER_PROMPT,
    })
  })

  it('refuses a dispatcher without a composition field or with a relative cwd', () => {
    expect(() => SourceConfig({ ...SOURCES[0]!, dispatch: { agentPreset: 'im' } })).toThrow()
    const source = SourceConfig({ ...SOURCES[0]!, dispatch: { ...DISPATCHER, cwd: 'relative/dir' } })
    const sessions = { ensure: vi.fn(), get: vi.fn(), of: vi.fn(), deliveredTo: vi.fn(), reset: vi.fn() }
    expect(() => new ImDispatcher(sourceDispatcherKey(source.id), source.dispatch!, sessions)).toThrow(ImError)
  })
})

describe('source dispatchers', () => {
  const teamDispatch = { ...DISPATCHER, output: 'none', delivery: 'steer' as const, prompt: 'team guidance' }
  /** One source admitting both chats of the bot, with its own dispatcher. */
  const ALL = (dispatch: ImSourceDispatchInput = DISPATCHER): ImSourceInput[] => [{ id: 'all', bot: 'fake:bot', writable: true, dispatch }]

  it('ignores an unhandled message when its source has no dispatcher', async () => {
    const { service, bot } = await mount()
    await deliver(bot, inbound('m1'))
    expect(await outcomeOf(service, 'm1')).toEqual({ kind: 'ignored' })
    expect(service.sessions.list()).toEqual([])
  })

  it('hands addressed messages of every chat of a source to one session and resolves any source chat via im/resolve-chat', async () => {
    const { base, service, bot } = await mount(ALL({ ...DISPATCHER, output: 'probe', restrict: { allow: ['im_send'] } }))
    const key = sourceDispatcherKey('all')
    await deliver(bot, inbound('m1'))
    const first = await outcomeOf(service, 'm1')
    const record = service.sessions.get(key)!
    expect(record.owner).toBe(DISPATCHER_OWNER)
    expect(record.output).toBe('probe')
    expect(record.composition).toEqual({ ...COMPOSITION, restrict: { allow: ['im_send'], deny: [] } })
    expect(first).toEqual({ kind: 'handled', by: DISPATCHER_OWNER, sessions: [record.sessionId] })
    expect(record.chat).toBe(GROUP)

    // A direct chat always addresses the bot; the dispatcher keeps its initial default chat.
    await deliver(bot, inbound('m2', { chat: { id: 'dm', type: 'direct' }, mentions: { self: false, all: false, users: [] } }))
    expect(await outcomeOf(service, 'm2')).toEqual({ kind: 'handled', by: DISPATCHER_OWNER, sessions: [record.sessionId] })
    expect(service.sessions.get(key)?.chat).toBe(GROUP)
    expect(service.sessions.list({ owner: DISPATCHER_OWNER })).toHaveLength(1)

    // Via `im/resolve-chat`, the dispatcher can access every chat admitted by its source (including child threads).
    const threadRef = createThreadChat({ id: 'chat', type: 'group' }, 'm1')
    await deliver(bot, inbound('m3', { chat: threadRef }))
    await outcomeOf(service, 'm3')
    const threadKey = ImChatKey('fake:bot', threadRef.id)

    await expect(service.resolveChat({ session: record, kind: 'read', purpose: 'im_history' }))
      .resolves.toMatchObject({ key: GROUP })
    await expect(service.resolveChat({ session: record, kind: 'write', purpose: 'im_send', requested: DIRECT }))
      .resolves.toMatchObject({ key: DIRECT })
    await expect(service.resolveChat({ session: record, kind: 'write', purpose: 'im_send', requested: 'dm' }))
      .resolves.toMatchObject({ key: DIRECT })
    await expect(service.resolveChat({ session: record, kind: 'write', purpose: 'im_send', requested: threadKey }))
      .resolves.toMatchObject({ key: threadKey })
    const dmTrigger = service.history.get(ImMessageKey('fake:bot', 'm2'))!
    await expect(service.resolveChat({ session: record, kind: 'output', purpose: 'output', trigger: dmTrigger }))
      .resolves.toMatchObject({ key: DIRECT })

    // Each delivered message carries the header naming its chat.
    await vi.waitFor(async () => { expect(await insertions(base, record.sessionId)).toHaveLength(3) })
    const texts = (await insertions(base, record.sessionId))
      .map(message => message.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join(''))
    const group = service.chat(GROUP)!
    expect(texts[0]?.startsWith(`${chatHeader(group)}\n<im-message`)).toBe(true)
    expect(texts[1]?.startsWith('<im-chat key="fake:bot|dm" source="all" type="direct" />\n')).toBe(true)
  })

  it('leaves own, unaddressed and already handled messages alone', async () => {
    const sources = ALL()
    const { base, service, bot } = await mount(sources)
    await deliver(bot, inbound('m1', { mentions: { self: false, all: false, users: [] } }))
    expect(await outcomeOf(service, 'm1')).toEqual({ kind: 'ignored' })

    base.ctx.on('im/message', async (event: ImMessageEvent, next): Promise<ImOutcome> =>
      (event.message.text.includes('claimed') ? { kind: 'handled', by: 'spec' } : next()))
    await deliver(bot, inbound('m2', { content: h('message', h.text('claimed')) }))
    expect(await outcomeOf(service, 'm2')).toEqual({ kind: 'handled', by: 'spec' })
    expect(service.sessions.get(sourceDispatcherKey('all'))).toBeUndefined()

    // The intake never stores the bot's own platform echo, so an own message only reaches the listener directly.
    const own = service.store.get(ImMessageKey('fake:bot', 'm1'))!
    const self = {
      message: { ...own, addressed: true, sender: { ...own.sender, self: true } }, source: service.sources.get('all')!,
    } as ImMessageEvent
    expect(await service.dispatchers.handle(self)).toEqual({ kind: 'ignored' })
  })

  it('renders its prompt section for the dispatcher session only', async () => {
    const { base, service, bot } = await mount(ALL({ ...DISPATCHER, prompt: 'dispatcher guidance' }))
    await deliver(bot, inbound('m1'))
    await outcomeOf(service, 'm1')
    const dispatcher = await service.sessions.agent(sourceDispatcherKey('all'))
    const other = await service.sessions.ensure({
      key: `conversation:${GROUP}`, owner: 'conversation', composition: COMPOSITION,
      chat: GROUP,
    })
    const conversation = await service.sessions.agent(other.sessionId)
    const prompt = async (agent: typeof dispatcher) => renderPrompt(await base.ctx.systemPrompt.assemble({ agent }))
    expect(await prompt(dispatcher)).toContain('dispatcher guidance')
    expect(await prompt(conversation)).not.toContain('dispatcher guidance')
    expect(service.dispatchers.guidance(undefined)).toBe('')
  })

  it('keeps a message pending while its session key belongs to another owner', async () => {
    const sources = ALL()
    const { service, bot } = await mount(sources)
    await service.sessions.ensure({ key: sourceDispatcherKey('all'), owner: 'squatter', composition: COMPOSITION })
    await deliver(bot, inbound('m1'))
    await service.intake.idle()
    expect(service.store.state(ImMessageKey('fake:bot', 'm1'))?.dispatch).toBe('pending')

    // A failed ensure does not block the next one: each call reports the conflict again.
    const own = service.store.get(ImMessageKey('fake:bot', 'm1'))!
    const event = { message: own, source: service.sources.get('all')! } as ImMessageEvent
    await expect(service.dispatchers.handle(event)).rejects.toThrow(ImError)
    await expect(service.dispatchers.handle(event)).rejects.toThrow(/belongs to squatter/)
  })

  it('gives each source with a dispatcher its own session, access scope, and guidance', async () => {
    const sources = [
      { ...SOURCES[0]!, dispatch: teamDispatch },
      { ...SOURCES[1]!, dispatch: { ...teamDispatch, prompt: 'readers guidance' } },
    ]
    const { base, service, bot } = await mount(sources)
    await deliver(bot, inbound('m1'))
    await deliver(bot, inbound('m2', { chat: { id: 'dm', type: 'direct' }, mentions: { self: false, all: false, users: [] } }))
    const team = await outcomeOf(service, 'm1')
    const readers = await outcomeOf(service, 'm2')
    const teamRecord = service.sessions.get(sourceDispatcherKey('team'))!
    const readersRecord = service.sessions.get(sourceDispatcherKey('readers'))!
    expect(teamRecord.owner).toBe(DISPATCHER_OWNER)
    expect(teamRecord.chat).toBe(GROUP)
    expect(readersRecord.chat).toBe(DIRECT)
    expect(team).toEqual({ kind: 'handled', by: DISPATCHER_OWNER, sessions: [teamRecord.sessionId] })
    expect(readers).toEqual({ kind: 'handled', by: DISPATCHER_OWNER, sessions: [readersRecord.sessionId] })

    // `team` only admits `chat`, so its dispatcher cannot access `dm`; `readers` is read-only so writes fail.
    await expect(service.resolveChat({ session: teamRecord, kind: 'write', purpose: 'im_send', requested: GROUP }))
      .resolves.toMatchObject({ key: GROUP })
    await expect(service.resolveChat({ session: teamRecord, kind: 'read', purpose: 'im_history', requested: DIRECT }))
      .rejects.toMatchObject({ code: 'access' })
    const dmTrigger = service.history.get(ImMessageKey('fake:bot', 'm2'))!
    await expect(service.resolveChat({ session: teamRecord, kind: 'output', purpose: 'output', trigger: dmTrigger }))
      .rejects.toMatchObject({ code: 'access' })
    await expect(service.resolveChat({ session: readersRecord, kind: 'read', purpose: 'im_history', requested: DIRECT }))
      .resolves.toMatchObject({ key: DIRECT })
    await expect(service.resolveChat({ session: readersRecord, kind: 'write', purpose: 'im_send', requested: DIRECT }))
      .rejects.toMatchObject({ code: 'access' })
    await expect(service.resolveChat({ session: readersRecord, kind: 'output', purpose: 'output' }))
      .rejects.toMatchObject({ code: 'access' })

    // The one dispatcher section renders the guidance of the dispatcher whose session the agent runs.
    const prompt = async (key: string) => renderPrompt(await base.ctx.systemPrompt.assemble({
      agent: await service.sessions.agent(key),
    }))
    expect(await prompt(teamRecord.key)).toContain('team guidance')
    expect(await prompt(teamRecord.key)).not.toContain('readers guidance')
    expect(await prompt(readersRecord.key)).toContain('readers guidance')
  })

  it('admits and dispatches through a provided source until it is withdrawn', async () => {
    const { base, service, bot } = await mount([])
    const stored: string[] = []
    base.ctx.on('im/stored', (message) => { stored.push(message.key) })
    const withdraw = service.sources.provide({ id: 'connector', bot: 'fake:bot', writable: true, dispatch: teamDispatch })
    expect(service.sources.list()).toEqual([{
      id: 'connector', bot: 'fake:bot', chats: [], users: [], writable: true, store: 'all',
      dispatch: teamDispatch,
    }])
    expect(service.status().sources.map(source => source.id)).toEqual(['connector'])

    await deliver(bot, inbound('m1'))
    const outcome = await outcomeOf(service, 'm1')
    const record = service.sessions.get(sourceDispatcherKey('connector'))!
    expect(outcome).toEqual({ kind: 'handled', by: DISPATCHER_OWNER, sessions: [record.sessionId] })

    withdraw()
    withdraw()
    expect(service.sources.list()).toEqual([])
    await deliver(bot, inbound('m2'))
    expect(stored).toEqual([ImMessageKey('fake:bot', 'm1')])
  })

  it('starts a new dispatcher session for the next message once the composition changed', async () => {
    const { base, service, bot } = await mount([])
    const resets: string[] = []
    base.ctx.on('im/session/reset', (_record, reason) => { resets.push(reason) })
    let withdraw = service.sources.provide({ id: 'connector', bot: 'fake:bot', writable: true, dispatch: teamDispatch })
    await deliver(bot, inbound('m1'))
    await outcomeOf(service, 'm1')
    const key = sourceDispatcherKey('connector')
    const first = service.sessions.get(key)!

    // The same composition provided again keeps the session.
    withdraw()
    withdraw = service.sources.provide({ id: 'connector', bot: 'fake:bot', writable: true, dispatch: teamDispatch })
    await deliver(bot, inbound('m2'))
    expect(await outcomeOf(service, 'm2')).toMatchObject({ sessions: [first.sessionId] })
    expect(resets).toEqual([])

    withdraw()
    withdraw = service.sources.provide({ id: 'connector', bot: 'fake:bot', writable: true, dispatch: { ...teamDispatch, model: 'other-model' } })
    await deliver(bot, inbound('m3'))
    const outcome = await outcomeOf(service, 'm3')
    const second = service.sessions.get(key)!
    expect(resets).toEqual([COMPOSITION_RESET_REASON])
    expect(second.generation).toBe(first.generation + 1)
    expect(second.composition.model).toBe('other-model')
    expect(outcome).toMatchObject({ kind: 'handled', sessions: [second.sessionId] })
    withdraw()
  })

  it('keeps a pending message when its rule is withdrawn and provided again in one turn', async () => {
    // Without the start-up wait, a message whose rule is absent is ignored at once.
    const { base, service, bot } = await mount([], 0)
    let failing = true
    base.ctx.on('im/message', (_event, next) => {
      if (failing) throw new Error('dispatch failed')
      return next()
    })
    let withdraw = service.sources.provide({ id: 'connector', bot: 'fake:bot', writable: true, dispatch: teamDispatch })
    await deliver(bot, inbound('m1'))
    const key = ImMessageKey('fake:bot', 'm1')
    // The failed dispatch leaves the message waiting for its retry.
    await vi.waitFor(() => { expect(service.store.state(key)?.dispatch).toBe('pending') })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(service.store.state(key)?.dispatch).toBe('pending')

    failing = false
    withdraw()
    withdraw = service.sources.provide({ id: 'connector', bot: 'fake:bot', writable: true, dispatch: teamDispatch })
    expect(await outcomeOf(service, 'm1')).toMatchObject({ kind: 'handled', by: DISPATCHER_OWNER })
    withdraw()
  })

  it('refuses a provided source with a duplicate id, an empty bot or a relative dispatcher cwd', async () => {
    const { service } = await mount()
    expect(() => service.sources.provide({ id: 'team', bot: 'fake:bot' })).toThrow(ImError)
    expect(() => service.sources.provide({ id: 'other', bot: ' ' })).toThrow(ImError)
    expect(() => service.sources.provide({ id: 'other', bot: 'fake:bot', dispatch: { ...DISPATCHER, cwd: 'relative' } }))
      .toThrow(/must be an absolute path/)
    expect(service.sources.list().map(source => source.id)).toEqual(['team', 'readers'])
  })

  it('does not re-deliver an already admitted message into a newer generation after reset', async () => {
    const { service, bot } = await mount(ALL())
    const key = sourceDispatcherKey('all')
    expect(service.sessions.deliveredTo('unhosted', 'm-none')).toBeUndefined()

    await deliver(bot, inbound('m1'))
    await outcomeOf(service, 'm1')
    const gen0 = service.sessions.get(key)!.sessionId

    await service.sessions.reset(key, 'clear')
    const gen1 = service.sessions.get(key)!.sessionId
    expect(gen1).not.toBe(gen0)

    const stored = service.store.get(ImMessageKey('fake:bot', 'm1'))!
    const deliverSpy = vi.fn().mockResolvedValue(undefined)
    const retry = await service.dispatchers.handle({
      message: stored, source: service.sources.get('all')!, bot, reply: vi.fn(), send: vi.fn(), deliver: deliverSpy,
    })
    expect(retry).toEqual({ kind: 'handled', by: DISPATCHER_OWNER, sessions: [gen0] })
    expect(deliverSpy).not.toHaveBeenCalled()
  })

  it('enforces the dispatcher rule own chat scope and writable flag regardless of sibling rule order', async () => {
    // Order A: writable rule for Alice precedes read-only dispatcher rule for Bob on the same chat.
    const orderA = await mount([
      { id: 'alice-write', bot: 'fake:bot', chats: ['chat'], users: ['alice'], writable: true },
      { id: 'bob-readonly', bot: 'fake:bot', chats: ['chat'], users: ['bob'], writable: false, dispatch: teamDispatch },
      { id: 'other-group', bot: 'fake:bot', chats: ['other'], writable: true },
    ])
    await deliver(orderA.bot, inbound('m-other', { chat: { id: 'other', type: 'group' }, sender: { id: 'alice', name: 'Alice' } }))
    await deliver(orderA.bot, inbound('m-bob', { sender: { id: 'bob', name: 'Bob' } }))
    expect(await outcomeOf(orderA.service, 'm-bob')).toMatchObject({ kind: 'handled', by: DISPATCHER_OWNER })
    const bobSession = orderA.service.sessions.get(sourceDispatcherKey('bob-readonly'))!
    const bobTrigger = orderA.service.history.get(ImMessageKey('fake:bot', 'm-bob'))!
    const otherKey = ImChatKey('fake:bot', 'other')

    // Bob's read-only dispatcher may read `chat`, never write/output (explicit or default) and never access `other`.
    await expect(orderA.service.resolveChat({ session: bobSession, kind: 'read', purpose: 'im_history' }))
      .resolves.toMatchObject({ key: GROUP })
    await expect(orderA.service.resolveChat({ session: bobSession, kind: 'read', purpose: 'im_history', requested: GROUP }))
      .resolves.toMatchObject({ key: GROUP })
    await expect(orderA.service.resolveChat({ session: bobSession, kind: 'read', purpose: 'im_history', requested: otherKey }))
      .rejects.toMatchObject({ code: 'access' })
    await expect(orderA.service.resolveChat({ session: bobSession, kind: 'write', purpose: 'im_send' }))
      .rejects.toMatchObject({ code: 'access' })
    await expect(orderA.service.resolveChat({ session: bobSession, kind: 'write', purpose: 'im_send', requested: GROUP }))
      .rejects.toMatchObject({ code: 'access' })
    await expect(orderA.service.resolveChat({ session: bobSession, kind: 'output', purpose: 'output' }))
      .rejects.toMatchObject({ code: 'access' })
    await expect(orderA.service.resolveChat({ session: bobSession, kind: 'output', purpose: 'output', trigger: bobTrigger }))
      .rejects.toMatchObject({ code: 'access' })

    // Even if an outer `im/resolve-chat` listener redirects Bob's dispatcher to `other` or `chat`, effectiveSource enforces `bob-readonly`.
    const offOuter = orderA.base.ctx.on('im/resolve-chat', async (req, next) => {
      if (req.purpose === 'redirect-other') return orderA.service.chat(otherKey)!
      if (req.purpose === 'redirect-group') return orderA.service.chat(GROUP)!
      return await next()
    })
    await expect(orderA.service.resolveChat({ session: bobSession, kind: 'read', purpose: 'redirect-other' }))
      .rejects.toMatchObject({ code: 'access' })
    await expect(orderA.service.resolveChat({ session: bobSession, kind: 'write', purpose: 'redirect-group' }))
      .rejects.toMatchObject({ code: 'access' })
    offOuter()

    // Order B: read-only rule for Bob precedes writable dispatcher rule for Alice on the same chat.
    const orderB = await mount([])
    orderB.service.sources.provide({ id: 'bob-readonly', bot: 'fake:bot', chats: ['chat'], users: ['bob'], writable: false })
    const withdrawAlice = orderB.service.sources.provide({
      id: 'alice-write', bot: 'fake:bot', chats: ['chat'], users: ['alice'], writable: true, dispatch: teamDispatch,
    })
    await deliver(orderB.bot, inbound('m-alice', { sender: { id: 'alice', name: 'Alice' } }))
    expect(await outcomeOf(orderB.service, 'm-alice')).toMatchObject({ kind: 'handled', by: DISPATCHER_OWNER })
    const aliceSession = orderB.service.sessions.get(sourceDispatcherKey('alice-write'))!
    const aliceTrigger = orderB.service.history.get(ImMessageKey('fake:bot', 'm-alice'))!

    // Alice's writable dispatcher must succeed on default, explicit, and output writes despite earlier read-only rule.
    await expect(orderB.service.resolveChat({ session: aliceSession, kind: 'write', purpose: 'im_send' }))
      .resolves.toMatchObject({ key: GROUP })
    await expect(orderB.service.resolveChat({ session: aliceSession, kind: 'write', purpose: 'im_send', requested: GROUP }))
      .resolves.toMatchObject({ key: GROUP })
    await expect(orderB.service.resolveChat({ session: aliceSession, kind: 'output', purpose: 'output', trigger: aliceTrigger }))
      .resolves.toMatchObject({ key: GROUP })

    // If Alice's rule is narrowed so it no longer admits its old default chat, default reads/writes are rejected.
    withdrawAlice()
    const withdrawNarrow = orderB.service.sources.provide({
      id: 'alice-write', bot: 'fake:bot', chats: ['other'], users: ['alice'], writable: true, dispatch: teamDispatch,
    })
    await expect(orderB.service.resolveChat({ session: aliceSession, kind: 'read', purpose: 'im_history' }))
      .rejects.toMatchObject({ code: 'access' })

    // Once Alice's dispatcher rule is withdrawn completely, it cannot borrow Bob's remaining rule either.
    withdrawNarrow()
    await expect(orderB.service.resolveChat({ session: aliceSession, kind: 'read', purpose: 'im_history' }))
      .rejects.toMatchObject({ code: 'access' })
  })
})

describe('dispatcher replacement', () => {
  it('keeps serializing session ensures when a rule is provided again with the same id', async () => {
    const records = new Map<string, ImSessionRecord>()
    const gate = Promise.withResolvers<null>()
    let first = true
    const order: string[] = []
    const sessions: ImDispatcherSessions = {
      get: key => records.get(key),
      of: () => undefined,
      deliveredTo: () => undefined,
      reset: () => Promise.resolve(undefined),
      ensure: async (spec) => {
        // The first ensure waits while a replacement dispatcher takes a message from another chat.
        if (first) { first = false; await gate.promise }
        order.push(spec.chat ?? '')
        const record = { ...spec, sessionId: 'im-1', generation: 0, createdAt: 0, lastActiveAt: 0 } as ImSessionRecord
        records.set(spec.key, record)
        return record
      },
    }
    const emptyChats = { chat: () => undefined, allChats: () => [] }
    const dispatchers = new ImDispatchers(sessions, emptyChats)
    const source: ImSourceConfig = SourceConfig({ id: 'team', bot: 'fake:bot', writable: true, dispatch: DISPATCHER })
    const event = (chat: string): ImMessageEvent => {
      const message: ImMessage = {
        key: ImMessageKey('fake:bot', chat), seq: 1, time: 1000, via: 'platform', addressed: true, text: 'hello',
        chat: { key: ImChatKey('fake:bot', chat), bot: 'fake:bot', ref: { id: chat, type: 'group' }, source: ImSourceId('team') },
        sender: { id: 'user-1', self: false }, content: h('message', h.text('hello')),
        mentions: { self: true, all: false, users: [] },
      }
      return { message, source, deliver: () => Promise.resolve() } as Partial<ImMessageEvent> as ImMessageEvent
    }
    dispatchers.update(source, true)
    const before = dispatchers.handle(event('a'))
    dispatchers.update(source, false)
    dispatchers.update(source, true)
    const after = dispatchers.handle(event('b'))
    gate.resolve(null)
    await Promise.all([before, after])
    // The second ensure ran after the first committed and preserved the initial default chat `a`.
    expect(order).toEqual([ImChatKey('fake:bot', 'a'), ImChatKey('fake:bot', 'a')])
    expect(records.get(sourceDispatcherKey('team'))?.chat).toBe(ImChatKey('fake:bot', 'a'))
  })

  it('falls through or resolves fallback branches in ImDispatchers.resolveChat cleanly', async () => {
    const sessions: ImDispatcherSessions = {
      get: () => undefined, of: () => undefined, deliveredTo: () => undefined,
      reset: () => Promise.resolve(undefined), ensure: vi.fn(),
    }
    const fallbackChat = {
      key: GROUP, bot: 'fake:bot', ref: { id: 'chat', type: 'group' as const }, source: ImSourceId('team'),
    }
    const baseRecord: ImSessionRecord = {
      key: sourceDispatcherKey('team'), owner: DISPATCHER_OWNER, composition: COMPOSITION,
      sessionId: 'im-d1' as ImSessionRecord['sessionId'], generation: 0, createdAt: 0, lastActiveAt: 0,
    }
    const next = vi.fn().mockResolvedValue(fallbackChat)
    const emptyChats = { chat: () => undefined, allChats: () => [] }
    const bareDispatchers = new ImDispatchers(sessions, emptyChats)
    const source = SourceConfig({ id: 'team', bot: '*', writable: true, dispatch: DISPATCHER })
    bareDispatchers.update(source, true)

    // Non-dispatcher key prefix (`im:dispatcher` without `:<id>`), unknown source id, and unknown chat fall through.
    await expect(bareDispatchers.resolveChat(
      { session: { ...baseRecord, key: 'im:dispatcher:' }, kind: 'read', purpose: 'im_read', requested: 'chat' }, next,
    )).resolves.toBe(fallbackChat)
    await expect(bareDispatchers.resolveChat(
      { session: { ...baseRecord, key: sourceDispatcherKey('missing') }, kind: 'read', purpose: 'im_read', requested: 'chat' }, next,
    )).resolves.toBe(fallbackChat)
    await expect(bareDispatchers.resolveChat(
      { session: baseRecord, kind: 'read', purpose: 'im_read', requested: 'chat' }, next,
    )).resolves.toBe(fallbackChat)
    // Output with trigger when the chat is absent from `chats` returns `trigger.chat` directly.
    const triggerMsg: ImMessage = {
      key: ImMessageKey('fake:bot', 'm1'), seq: 1, chat: fallbackChat, sender: { id: 'u1', self: false },
      content: h('message', h.text('hi')), text: 'hi', mentions: { self: true, all: false, users: [] },
      addressed: true, time: 1000, via: 'platform',
    }
    await expect(bareDispatchers.resolveChat(
      { session: baseRecord, kind: 'output', purpose: 'output', trigger: triggerMsg }, next,
    )).resolves.toBe(fallbackChat)

    // With a `chats` store and wildcard vs explicit bot source on a session with `chat === undefined`:
    const known = new Map([[fallbackChat.key, fallbackChat]])
    const chats = { chat: (k: ImChatKey) => known.get(k), allChats: () => [...known.values()] }
    const withChats = new ImDispatchers(sessions, chats)
    withChats.update(source, true)
    await expect(withChats.resolveChat(
      { session: baseRecord, kind: 'read', purpose: 'im_read', requested: 'chat' }, next,
    )).resolves.toBe(fallbackChat)
    withChats.update(SourceConfig({ id: 'specific', bot: 'fake:bot', writable: true, dispatch: DISPATCHER }), true)
    await expect(withChats.resolveChat(
      { session: { ...baseRecord, key: sourceDispatcherKey('specific') }, kind: 'read', purpose: 'im_read', requested: 'chat' }, next,
    )).resolves.toBe(fallbackChat)
  })
})

describe('chatHeader', () => {
  it('escapes the attributes it names', () => {
    const chat = { key: ImChatKey('fake:bot', 'a"b'), bot: 'fake:bot', ref: { id: 'a"b', type: 'group' as const }, source: ImSourceId('<s>') }
    expect(chatHeader(chat)).toBe('<im-chat key="fake:bot|a&quot;b" source="&lt;s&gt;" type="group" />')
  })
})
