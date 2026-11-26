/**
 * The bot page's Remote over the real IM host and connector: the `watch` stream without secrets, create / update /
 * secret / remove / check mapped to Remote failures, provisioning streams with notices, refused prompts and
 * cancellation, and the pages a platform may hand the browser.
 */
import { afterAll, afterEach, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { Satori, Status } from '@deepseek-ai/cordis-plugin-im-core'
import { createTextMode, FakeAdapter } from '@deepseek-ai/cordis-plugin-im-core/src/testing.ts'
import { ImService } from '@deepseek-ai/dsh-im'
import { Config as ImConfig } from '@deepseek-ai/dsh-im/src/config.ts'
import {
  ImConnector, type ImConnectorPlatform, type ImProvisioned, type ImProvisionSession,
} from '@deepseek-ai/dsh-im-connector'
import { botCredentialKey } from '@deepseek-ai/dsh-im-connector/src/keys.ts'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import z from '@deepseek-ai/schemastery'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { boot, cleanRoots, COMPOSITION } from '../../im/tests/support/sessions-harness.ts'
import ImConnectorController from '../src/index.ts'
import type { ImBotAccessView, ImBotId, ImConnectorSnapshot, ImProvisionFrame, ImProvisionStart } from '../src/types.ts'

interface FakeOptions { selfId: string }

type Provision = (session: ImProvisionSession<FakeOptions>) => Promise<ImProvisioned>

function fakePlatform(provision?: Provision): ImConnectorPlatform<FakeOptions> {
  return {
    id: 'fake',
    options: z.object({ selfId: z.string().default('bot-user') }),
    adapter: FakeAdapter,
    satoriId: appId => `fake:${appId}`,
    adapterConfig: (bot, options) => ({ id: bot.satoriId, selfId: options.selfId, modes: { text: createTextMode() } }),
    ...provision === undefined ? {} : { provision },
    check: () => Promise.resolve({ kind: 'incomplete', issues: [
      { code: 'scopes', message: 'Missing scopes', items: ['a'] },
      { code: 'publish', message: 'Not published', url: 'https://open.example.test/app' },
      { code: 'events', message: 'No events', url: 'http://open.example.test/events' },
    ] }),
    userAvatar: (bot, userId) => userId === 'owner-1' ? `https://example.test/${bot.appId}/${userId}.png` : undefined,
  }
}

const ACCESS: ImBotAccessView = { chats: [], users: ['user-1'], writable: true }
const DISPATCH = { agentPreset: COMPOSITION.agentPreset, provider: 'mock', model: 'mock', cwd: COMPOSITION.cwd }

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose().catch(() => {}) })
afterAll(cleanRoots)

async function mount(options: { provision?: Provision } = {}) {
  const base = await boot({ withoutStart: true, config: {} })
  const ctx = base.ctx
  contexts.push(ctx)
  await ctx.plugin(Satori)
  await ctx.plugin(MemoryCredentials)
  ctx.provide('attachments', { saveImages: async () => [] } as never)
  await ctx.plugin(ImService, ImConfig({ retryIntervalMs: 60_000 }))
  await ctx.plugin(ImConnector)
  const platform = fakePlatform(options.provision)
  const registration = ctx.plugin({
    name: 'fake-platform', inject: ['imConnector'],
    apply: (child: Context) => { child.effect(() => child.imConnector.registerPlatform(platform)) },
  })
  await registration
  const remote = ctx.plugin(ImConnectorController)
  await remote
  return { ctx, controller: ctx.imConnectorController, registration, remote }
}

const live = (): AbortSignal => new AbortController().signal

/** The snapshot a page that starts watching now receives first. */
async function current(controller: ImConnectorController): Promise<ImConnectorSnapshot> {
  const watching = new AbortController()
  const stream = controller.watch(watching.signal)[Symbol.asyncIterator]()
  const first = await stream.next()
  watching.abort()
  await stream.return?.()
  return first.value as ImConnectorSnapshot
}

async function failure(promise: Promise<unknown>) {
  return remoteErrorOf(await promise.then(() => undefined, (error: unknown) => error))
}

async function collect(stream: AsyncIterable<ImProvisionFrame>): Promise<{ frames: ImProvisionFrame[]; error?: unknown }> {
  const frames: ImProvisionFrame[] = []
  try {
    for await (const frame of stream) frames.push(frame)
    return { frames }
  } catch (error) {
    return { frames, error }
  }
}

function start(patch: Partial<ImProvisionStart> = {}): ImProvisionStart {
  return { platform: 'fake', label: 'Scanned', access: { chats: [], users: [], writable: true }, admitOwner: true, ...patch }
}

it('creates, lists, updates, rotates and removes bots without returning their secrets', async () => {
  const { ctx, controller } = await mount()
  expect(await current(controller)).toEqual({ platforms: ['fake'], bots: [] })

  const created = await controller.create({
    platform: 'fake', label: 'Team', appId: 'app1', secret: 's3cret', options: { selfId: 'me' },
    access: { ...ACCESS, dispatch: DISPATCH },
  }, live())
  expect(created).toMatchObject({
    platform: 'fake', label: 'Team', appId: 'app1', enabled: true, options: { selfId: 'me' },
    access: { ...ACCESS, dispatch: DISPATCH },
  })
  expect(created.state.kind).toBe('running')
  expect(JSON.stringify((await current(controller)))).not.toContain('s3cret')
  expect(ctx.im.sources.get(`im-connector:${created.id}`)?.dispatch).toMatchObject(DISPATCH)

  // A replaced dispatcher keeps the guidance text the bot already carried.
  await ctx.imConnector.update(created.id, { access: { ...ACCESS, dispatch: { ...DISPATCH, prompt: 'guidance' } } })
  const updated = await controller.update(created.id, {
    label: 'Renamed', enabled: false, options: { selfId: 'other', nested: { ignored: true } } as never,
    access: { chats: ['c1'], users: [], writable: false, dispatch: { ...DISPATCH, model: 'other' } },
  }, live())
  expect(updated).toMatchObject({ label: 'Renamed', enabled: false, state: { kind: 'stopped' }, options: { selfId: 'other' } })
  expect(updated.options).not.toHaveProperty('nested')
  expect(ctx.imConnector.get(created.id)?.access.dispatch).toEqual({ ...DISPATCH, model: 'other', prompt: 'guidance' })

  const noDispatch = await controller.update(created.id, { access: ACCESS }, live())
  expect(noDispatch.access).toEqual(ACCESS)
  expect(await controller.update(created.id, {}, live())).toMatchObject({ label: 'Renamed' })

  await controller.setSecret(created.id, 'n3w', live())
  expect(await ctx.credentials.readRecord(botCredentialKey(created.id))).toEqual({ kind: 'grant', payload: { secret: 'n3w' } })
  // A fix link reaches the page only over HTTPS; the issue itself stays.
  expect(await controller.check(created.id, live())).toEqual({
    kind: 'incomplete', issues: [
      { code: 'scopes', message: 'Missing scopes', items: ['a'] },
      { code: 'publish', message: 'Not published', url: 'https://open.example.test/app' },
      { code: 'events', message: 'No events' },
    ],
  })

  await controller.removeBot(created.id, live())
  expect((await current(controller)).bots).toEqual([])
})

it('reports run states and an unknown adapter status', async () => {
  const { ctx, controller, registration } = await mount()
  const bot = await controller.create({ platform: 'fake', label: 'Team', appId: 'app1', secret: 's', access: ACCESS }, live())
  expect(await controller.create({ platform: 'fake', label: 'Off', appId: 'app2', secret: 's', enabled: false, access: ACCESS }, live()))
    .toMatchObject({ enabled: false, state: { kind: 'stopped' } })
  const adapter = ctx.bots.find(candidate => candidate.id === 'fake:app1')!
  adapter.status = 1
  expect((await current(controller)).bots[0]?.state).toEqual({ kind: 'running', status: 'online' })
  const state = ctx.imConnector.state.bind(ctx.imConnector)
  ctx.imConnector.state = (id: ImBotId) => id === bot.id ? { kind: 'running', status: undefined } : state(id)
  expect((await current(controller)).bots[0]?.state).toEqual({ kind: 'running', status: 'unknown' })
  ctx.imConnector.state = (id: ImBotId) => id === bot.id ? { kind: 'running', status: undefined, avatar: 'https://example.test/a.png' } : state(id)
  expect((await current(controller)).bots[0]?.state).toEqual({ kind: 'running', status: 'unknown', avatar: 'https://example.test/a.png' })
  ctx.imConnector.state = state
  await registration.dispose()
  expect((await current(controller)).bots[0]?.state).toEqual({ kind: 'unavailable' })
})

it('maps connector failures and refuses invalid access before storing anything', async () => {
  const { ctx, controller } = await mount()
  const id = 'bot-missing' as ImBotId
  const input = { platform: 'fake', label: 'Team', appId: 'app1', secret: 's', access: ACCESS }
  expect(await failure(controller.create({ ...input, platform: 'none' }, live()))).toMatchObject({ code: 'imConnector/unavailable' })
  expect(await failure(controller.create({ ...input, label: ' ' }, live()))).toMatchObject({ code: 'imConnector/configuration' })
  expect(await failure(controller.create({ ...input, access: { ...ACCESS, users: [' '] } }, live())))
    .toMatchObject({ code: 'imConnector/configuration' })
  expect(await failure(controller.create({ ...input, access: { ...ACCESS, dispatch: { ...DISPATCH, cwd: 'relative' } } }, live())))
    .toMatchObject({ code: 'imConnector/configuration' })
  expect(await failure(controller.create({ ...input, access: { ...ACCESS, dispatch: { ...DISPATCH, model: '' } } }, live())))
    .toMatchObject({ code: 'imConnector/configuration' })
  await controller.create(input, live())
  expect(await failure(controller.create(input, live()))).toMatchObject({ code: 'imConnector/conflict' })
  expect(await failure(controller.update(id, {}, live()))).toMatchObject({ code: 'imConnector/not-found' })
  expect(await failure(controller.setSecret(id, 's', live()))).toMatchObject({ code: 'imConnector/not-found' })
  expect(await failure(controller.removeBot(id, live()))).toMatchObject({ code: 'imConnector/not-found' })
  expect(await failure(controller.check(id, live()))).toMatchObject({ code: 'imConnector/not-found' })
  await expect(controller.create(input, AbortSignal.abort(new Error('gone')))).rejects.toThrow('gone')
  const broken = (await current(controller)).bots[0]!.id
  const original = ctx.imConnector.check.bind(ctx.imConnector)
  ctx.imConnector.check = () => Promise.reject(new Error('plain'))
  await expect(controller.check(broken, live())).rejects.toThrow('plain')
  ctx.imConnector.check = () => Promise.resolve({ kind: 'ready' })
  expect(await controller.check(broken, live())).toEqual({ kind: 'ready' })
  ctx.imConnector.check = original
})

it('streams provisioning notices, then the stored bot with its owner admitted', async () => {
  const { controller } = await mount({
    provision: async (session) => {
      session.notify({ message: 'Scan', url: 'https://example.test/1', code: 'ABCD' })
      await Promise.resolve()
      session.notify({ message: 'Scan again' })
      return { appId: 'scanned', secret: 'hidden', owner: 'owner-1' }
    },
  })
  const { frames, error } = await collect(controller.provision(start({ options: { selfId: 'scanner' }, enabled: false }), live()))
  expect(error).toBeUndefined()
  expect(frames.slice(0, 2)).toEqual([
    { kind: 'notice', message: 'Scan', url: 'https://example.test/1', code: 'ABCD' },
    { kind: 'notice', message: 'Scan again' },
  ])
  expect(frames[2]).toMatchObject({
    kind: 'created',
    bot: { appId: 'scanned', owner: 'owner-1', ownerAvatar: 'https://example.test/scanned/owner-1.png', enabled: false, options: { selfId: 'scanner' }, access: { users: ['owner-1'] } },
  })
  expect(JSON.stringify(frames)).not.toContain('hidden')
})

it('ends a provisioning stream with the platform reason, a refused prompt or a connector failure', async () => {
  let mode: 'expired' | 'plain' | 'prompt' | 'string' = 'expired'
  const { controller } = await mount({
    provision: async (session) => {
      if (mode === 'prompt') await session.prompt({ kind: 'text', message: 'Name?' } as never)
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- a platform may reject with a non-Error value
      if (mode === 'string') return await Promise.reject('odd')
      throw Object.assign(new Error(mode === 'expired' ? 'Code expired' : 'Plain'), mode === 'expired' ? { code: 'expired' } : {})
    },
  })
  const expired = await collect(controller.provision(start(), live()))
  expect(remoteErrorOf(expired.error)).toMatchObject({ code: 'imConnector/provision-failed', details: { reason: 'expired' } })
  mode = 'plain'
  expect(remoteErrorOf((await collect(controller.provision(start(), live()))).error))
    .toMatchObject({ code: 'imConnector/provision-failed', message: 'Plain', details: {} })
  mode = 'prompt'
  expect(remoteErrorOf((await collect(controller.provision(start(), live()))).error))
    .toMatchObject({ code: 'imConnector/provision-failed', details: { reason: 'prompt' } })
  mode = 'string'
  expect(remoteErrorOf((await collect(controller.provision(start(), live()))).error))
    .toMatchObject({ code: 'imConnector/provision-failed', message: 'odd' })
  expect(remoteErrorOf((await collect(controller.provision(start({ platform: 'none' }), live()))).error))
    .toMatchObject({ code: 'imConnector/unavailable' })
  expect(remoteErrorOf((await collect(controller.provision(start({ access: { ...ACCESS, chats: [''] } }), live()))).error))
    .toMatchObject({ code: 'imConnector/configuration' })
  expect((await collect(controller.provision(start(), AbortSignal.abort(new Error('early'))))).error).toMatchObject({ message: 'early' })
})

it('aborts the run when the stream is cancelled or left early', async () => {
  const signals: AbortSignal[] = []
  const { controller } = await mount({
    provision: (session) => {
      signals.push(session.signal)
      session.notify({ message: 'Scan', url: 'https://example.test/1' })
      return new Promise((_resolve, reject) => {
        session.signal.addEventListener('abort', () => { reject(new Error('aborted', { cause: session.signal.reason })) }, { once: true })
      })
    },
  })
  const cancelled = new AbortController()
  const stream = controller.provision(start(), cancelled.signal)[Symbol.asyncIterator]()
  expect((await stream.next()).value).toMatchObject({ kind: 'notice' })
  const next = stream.next()
  cancelled.abort(new Error('closed'))
  await expect(next).rejects.toThrow('closed')
  expect(signals[0]?.aborted).toBe(true)

  const left = controller.provision(start(), live())[Symbol.asyncIterator]()
  await left.next()
  await left.return?.()
  expect(signals[1]?.aborted).toBe(true)
  expect((await current(controller)).bots).toEqual([])
})

it('streams the bots at once and after each change, and ends with the page or the Remote', async () => {
  const { ctx, controller, remote } = await mount()
  const watching = new AbortController()
  const stream = controller.watch(watching.signal)[Symbol.asyncIterator]()
  expect((await stream.next()).value).toEqual({ platforms: ['fake'], bots: [] })
  const created = await controller.create({ platform: 'fake', label: 'Team', appId: 'app1', secret: 's', access: ACCESS }, live())
  // The changes of one creation arrive coalesced into the next read.
  expect((await stream.next()).value).toMatchObject({ bots: [{ id: created.id, state: { kind: 'running' } }] })
  // The adapter's Satori login reports its connection status without any connector operation.
  const next = stream.next()
  ctx.bots.find(candidate => candidate.id === 'fake:app1')!.status = Status.RECONNECT
  expect((await next).value).toMatchObject({ bots: [{ state: { kind: 'running', status: 'reconnect' } }] })
  watching.abort()
  expect(await stream.next()).toEqual({ done: true, value: undefined })

  const other = controller.watch(live())[Symbol.asyncIterator]()
  await other.next()
  const ended = other.next()
  await remote.dispose()
  expect(await ended).toEqual({ done: true, value: undefined })
})

it('ends a provisioning run whose platform names a page that is not served over HTTPS', async () => {
  const signals: AbortSignal[] = []
  const { controller } = await mount({
    provision: (session) => {
      signals.push(session.signal)
      session.notify({ message: 'Scan', url: 'http://example.test/scan' })
      // The refused page aborts the run while the platform is still reporting it.
      return Promise.reject(new Error('aborted', { cause: session.signal.reason }))
    },
  })
  const { frames, error } = await collect(controller.provision(start(), live()))
  expect(frames).toEqual([])
  expect(remoteErrorOf(error)).toMatchObject({ code: 'imConnector/provision-failed', details: { reason: 'page' } })
  expect(signals[0]?.aborted).toBe(true)
  expect((await current(controller)).bots).toEqual([])
})
