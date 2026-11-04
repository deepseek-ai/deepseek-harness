/**
 * The bot page's Remote over the real IM host and connector: snapshots without secrets, create / update / secret /
 * remove / check mapped to Remote failures, and provisioning streams with notices, refused prompts and cancellation.
 */
import { afterAll, afterEach, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { Satori } from '@deepseek-ai/cordis-plugin-im-core'
import { createTextMode, FakeAdapter } from '@deepseek-ai/cordis-plugin-im-core/src/testing.ts'
import { Config as ImConfig, ImService } from '@deepseek-ai/dsh-experimental-im'
import {
  botCredentialKey, ImConnector, type ImConnectorPlatform, type ImProvisioned, type ImProvisionSession,
} from '@deepseek-ai/dsh-experimental-im-connector'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import z from '@deepseek-ai/schemastery'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { boot, cleanRoots, COMPOSITION } from '../../im/tests/support/sessions-harness.ts'
import ImConnectorController from '../src/index.ts'
import type { ImBotAccessView, ImBotId, ImProvisionFrame, ImProvisionStart } from '../src/types.ts'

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
    check: () => Promise.resolve({ kind: 'incomplete', issues: [{ code: 'scopes', message: 'Missing scopes', items: ['a'] }] }),
    userAvatar: (bot, userId) => userId === 'owner-1' ? `https://example.test/${bot.appId}/${userId}.png` : undefined,
  }
}

const ACCESS: ImBotAccessView = { chats: [], users: ['user-1'], writable: true }
const DISPATCH = { agentPreset: COMPOSITION.agentPreset, provider: 'mock', model: 'mock', cwd: COMPOSITION.cwd }

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose().catch(() => {}) })
afterAll(cleanRoots)

async function mount(options: { provision?: Provision; defaultDispatch?: boolean } = {}) {
  const base = await boot({ withoutStart: true, config: { sources: [] } })
  const ctx = base.ctx
  contexts.push(ctx)
  await ctx.plugin(Satori)
  await ctx.plugin(MemoryCredentials)
  ctx.provide('attachments', { saveImages: async () => [] } as never)
  await ctx.plugin(ImService, ImConfig({
    sources: [], retryIntervalMs: 60_000,
    ...options.defaultDispatch === true ? { defaultDispatch: { ...COMPOSITION, prompt: { text: 'default' } } } : {},
  }))
  await ctx.plugin(ImConnector)
  const platform = fakePlatform(options.provision)
  const registration = ctx.plugin({
    name: 'fake-platform', inject: ['imConnector'],
    apply: (child: Context) => { child.effect(() => child.imConnector.registerPlatform(platform)) },
  })
  await registration
  await ctx.plugin(ImConnectorController, ImConnectorController.Config({ refreshIntervalMs: 2000 }))
  return { ctx, controller: ctx.imConnectorController, registration }
}

const live = (): AbortSignal => new AbortController().signal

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
  expect(controller.snapshot(live())).toEqual({ platforms: ['fake'], bots: [], defaultDispatch: false, refreshIntervalMs: 2000 })

  const created = await controller.create({
    platform: 'fake', label: 'Team', appId: 'app1', secret: 's3cret', options: { selfId: 'me' },
    access: { ...ACCESS, dispatch: DISPATCH },
  }, live())
  expect(created).toMatchObject({
    platform: 'fake', label: 'Team', appId: 'app1', enabled: true, options: { selfId: 'me' },
    access: { ...ACCESS, dispatch: DISPATCH },
  })
  expect(created.state.kind).toBe('running')
  expect(JSON.stringify(controller.snapshot(live()))).not.toContain('s3cret')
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
  expect(await controller.check(created.id, live())).toEqual({
    kind: 'incomplete', issues: [{ code: 'scopes', message: 'Missing scopes', items: ['a'] }],
  })

  await controller.removeBot(created.id, live())
  expect(controller.snapshot(live()).bots).toEqual([])
})

it('reports run states, the default dispatcher and an unknown adapter status', async () => {
  const { ctx, controller, registration } = await mount({ defaultDispatch: true })
  const bot = await controller.create({ platform: 'fake', label: 'Team', appId: 'app1', secret: 's', access: ACCESS }, live())
  expect(controller.snapshot(live()).defaultDispatch).toBe(true)
  expect(await controller.create({ platform: 'fake', label: 'Off', appId: 'app2', secret: 's', enabled: false, access: ACCESS }, live()))
    .toMatchObject({ enabled: false, state: { kind: 'stopped' } })
  const adapter = ctx.bots.find(candidate => candidate.id === 'fake:app1')!
  adapter.status = 1
  expect(controller.snapshot(live()).bots[0]?.state).toEqual({ kind: 'running', status: 'online' })
  const state = ctx.imConnector.state.bind(ctx.imConnector)
  ctx.imConnector.state = (id: ImBotId) => id === bot.id ? { kind: 'running', status: undefined } : state(id)
  expect(controller.snapshot(live()).bots[0]?.state).toEqual({ kind: 'running', status: 'unknown' })
  ctx.imConnector.state = (id: ImBotId) => id === bot.id ? { kind: 'running', status: undefined, avatar: 'https://example.test/a.png' } : state(id)
  expect(controller.snapshot(live()).bots[0]?.state).toEqual({ kind: 'running', status: 'unknown', avatar: 'https://example.test/a.png' })
  ctx.imConnector.state = state
  await registration.dispose()
  expect(controller.snapshot(live()).bots[0]?.state).toEqual({ kind: 'unavailable' })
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
  const broken = controller.snapshot(live()).bots[0]!.id
  const original = ctx.imConnector.check.bind(ctx.imConnector)
  ctx.imConnector.check = () => Promise.reject(new Error('plain'))
  await expect(controller.check(broken, live())).rejects.toThrow('plain')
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
  expect(controller.snapshot(live()).bots).toEqual([])
})
