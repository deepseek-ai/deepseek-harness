/**
 * The connector over the real IM host: platform registration, bot records and secrets, adapter lifecycle under the
 * registering plugin's context, admission rules, conflicts, failures and restart.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import type { Context, Fiber } from '@deepseek-ai/cordis'
import { Satori, Status, h } from '@deepseek-ai/cordis-plugin-im-core'
import type { InboundMessage } from '@deepseek-ai/cordis-plugin-im-core'
import { createTextMode, FakeAdapter } from '@deepseek-ai/cordis-plugin-im-core/src/testing.ts'
import { ImService } from '@deepseek-ai/dsh-im'
import { ImMessageKey } from '@deepseek-ai/dsh-im/src/api.ts'
import { Config } from '@deepseek-ai/dsh-im/src/config.ts'
import { sourceDispatcherKey } from '@deepseek-ai/dsh-im/src/dispatcher.ts'
import z from '@deepseek-ai/schemastery'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MemoryMediaPool } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { boot, cleanRoots, COMPOSITION, type SessionsHarness } from '../../im/tests/support/sessions-harness.ts'
import {
  ImConnector, ImConnectorError, type ImBotAccess, type ImBotInput, type ImConnectorPlatform,
  type ImProvisioned, type ImProvisionInteraction, type ImProvisionRequest, type ImProvisionSession,
} from '../src/index.ts'
import { botCredentialKey, botSourceId } from '../src/keys.ts'

interface FakeOptions { selfId: string }

/** A platform whose bots run the core's fake adapter; every adapter config it builds is recorded. */
function fakePlatform(configs: unknown[] = []): ImConnectorPlatform<FakeOptions> {
  return {
    id: 'fake',
    options: z.object({ selfId: z.string().default('bot-user') }),
    adapter: FakeAdapter,
    satoriId: appId => `fake:${appId}`,
    adapterConfig(bot, options, secret) {
      const config = { id: bot.satoriId, selfId: options.selfId, modes: { text: createTextMode() }, secret }
      configs.push(config)
      return config
    },
  }
}

const ACCESS: ImBotAccess = { chats: [], users: ['user-1'], writable: true }

function input(patch: Partial<ImBotInput> = {}): ImBotInput {
  return { platform: 'fake', label: 'Team bot', appId: 'app1', secret: 's3cret', access: ACCESS, ...patch }
}

interface Harness {
  base: SessionsHarness
  ctx: Context
  connector: ImConnector
  /** The connector's own plugin fiber. */
  fiber: Fiber
  /** Register a platform from its own plugin; disposing the returned fiber withdraws it. */
  register(platform: ImConnectorPlatform<FakeOptions>): Promise<{ fiber: Fiber }>
}

const booted: Harness[] = []

async function mount(pool?: MemoryMediaPool): Promise<Harness> {
  const base = await boot({ withoutStart: true, ...pool === undefined ? {} : { pool } })
  const ctx = base.ctx
  await ctx.use(Satori)
  await ctx.use(MemoryCredentials)
  ctx.provide('attachments', { saveImages: async () => [] } as never)
  await ctx.use(ImService, Config({ retryIntervalMs: 60_000 }))
  const fiber = ctx.use(ImConnector)
  await fiber
  const harness: Harness = {
    base, ctx, connector: ctx.imConnector, fiber,
    async register(platform) {
      const fiber = ctx.use({
        name: 'fake-platform', inject: ['imConnector'],
        apply: (child: Context) => { child.effect(() => child.imConnector.registerPlatform(platform)) },
      })
      await fiber
      return { fiber }
    },
  }
  booted.push(harness)
  return harness
}

/** Wait until every queued connector operation settled. */
async function settled(harness: Harness): Promise<void> {
  await harness.connector.update(harness.connector.list()[0]!.id, {}).catch(() => {})
}

function fakeBot(harness: Harness, id: string): FakeAdapter | undefined {
  return harness.ctx.bots.find(bot => bot.id === id) as FakeAdapter | undefined
}

function inbound(id: string): InboundMessage {
  return {
    id, chat: { id: 'chat', type: 'group' }, sender: { id: 'user-1', name: 'User' },
    content: h('message', h.text(`hello ${id}`)), mentions: { self: true, all: false, users: [] },
    time: 1000, referrer: undefined, raw: null,
  }
}

afterEach(async () => {
  for (const harness of booted.splice(0)) await harness.ctx.fiber.dispose().catch(() => {})
})

afterAll(cleanRoots)

describe('bots', () => {
  it('tells observers about operations, bots that start loading and the Satori logins of its own bots', async () => {
    const harness = await mount()
    const seen: string[] = []
    const stop = harness.connector.observe(() => {
      const bot = harness.connector.list()[0]
      seen.push(bot === undefined ? 'none' : harness.connector.state(bot.id).kind)
    })
    await harness.register(fakePlatform())
    const bot = await harness.connector.create(input())
    expect(seen).toContain('starting')
    expect(seen.at(-1)).toBe('running')
    const before = seen.length
    // A login of a bot the connector does not run is not its change.
    await harness.ctx.use(FakeAdapter, { id: 'other:1', selfId: 'other', modes: { text: createTextMode() } })
    expect(seen).toHaveLength(before)
    fakeBot(harness, bot.satoriId)!.status = Status.RECONNECT
    expect(seen).toHaveLength(before + 1)
    stop()
    await harness.connector.update(bot.id, { label: 'Renamed' })
    expect(seen).toHaveLength(before + 1)
    // A failing observer is logged and does not stop the operation that changed the state.
    const warn = vi.spyOn(harness.ctx.logger, 'warn')
    const failing = harness.connector.observe(() => { throw new Error('observer broke') })
    await harness.connector.update(bot.id, { label: 'Again' })
    expect(warn).toHaveBeenCalledWith('im-connector: an observer failed: %s', 'observer broke')
    failing()
  })

  it('keeps a bot starting while its adapter waits for a service, then reports the adapter activation', async () => {
    const harness = await mount()
    class WaitingAdapter extends FakeAdapter {
      static override inject = [...FakeAdapter.inject, 'imConnectorWaitingService']
    }
    await harness.register({ ...fakePlatform(), adapter: WaitingAdapter })
    const bot = await harness.connector.create(input())
    expect(harness.connector.state(bot.id)).toEqual({ kind: 'starting' })
    const seen: string[] = []
    const stop = harness.connector.observe(() => { seen.push(harness.connector.state(bot.id).kind) })
    harness.ctx.provide('imConnectorWaitingService', {})
    // Observers learn of the activation through the adapter's Satori login, without another connector operation.
    await vi.waitFor(() => { expect(seen).toContain('running') })
    stop()
  })

  it('reports the failure of an adapter that waited for a service', async () => {
    const harness = await mount()
    class FailingAdapter extends FakeAdapter {
      static override inject = [...FakeAdapter.inject, 'imConnectorFailingService']
      constructor(ctx: Context, config: ConstructorParameters<typeof FakeAdapter>[1]) {
        super(ctx, config)
        throw new Error('adapter broke')
      }
    }
    await harness.register({ ...fakePlatform(), adapter: FailingAdapter })
    const bot = await harness.connector.create(input())
    expect(harness.connector.state(bot.id)).toEqual({ kind: 'starting' })
    harness.ctx.provide('imConnectorFailingService', {})
    await vi.waitFor(() => { expect(harness.connector.state(bot.id)).toEqual({ kind: 'failed', error: 'adapter broke' }) })
  })

  it('stores a bot and its secret, runs its adapter and admits its chats through its own dispatcher', async () => {
    const harness = await mount()
    const configs: unknown[] = []
    await harness.register(fakePlatform(configs))
    const dispatch = { ...COMPOSITION, prompt: 'bot guidance' }
    const bot = await harness.connector.create(input({ owner: 'user-1', access: { ...ACCESS, dispatch } }))

    expect(bot).toMatchObject({
      platform: 'fake', label: 'Team bot', appId: 'app1', satoriId: 'fake:app1', owner: 'user-1', enabled: true,
    })
    expect(harness.connector.get(bot.id)).toBe(bot)
    expect(harness.connector.list()).toEqual([bot])
    expect(await harness.ctx.credentials.readRecord(botCredentialKey(bot.id)))
      .toEqual({ kind: 'grant', payload: { secret: 's3cret' } })
    expect(configs).toEqual([expect.objectContaining({ id: 'fake:app1', selfId: 'bot-user', secret: 's3cret' })])
    expect(harness.connector.state(bot.id)).toEqual({ kind: 'running', status: fakeBot(harness, 'fake:app1')!.status })
    fakeBot(harness, 'fake:app1')!.user = { id: 'bot-user', avatar: 'https://example.test/bot.png' }
    expect(harness.connector.state(bot.id)).toMatchObject({ kind: 'running', avatar: 'https://example.test/bot.png' })
    expect(harness.connector.userAvatar(bot.id, 'user-1')).toBeUndefined()
    expect(harness.ctx.im.sources.get(botSourceId(bot.id))).toMatchObject({ bot: 'fake:app1', users: ['user-1'], writable: true })

    const adapter = fakeBot(harness, 'fake:app1')!
    await adapter.receive(adapter.session({ type: 'message', id: 'm1', timestamp: 1000, message: inbound('m1') }))
    // Dispatching opens the dispatcher's agent first, which takes longer than the default wait on a loaded machine.
    await vi.waitFor(() => {
      expect(harness.ctx.im.store.state(ImMessageKey('fake:app1', 'm1'))?.dispatch).toBe('done')
    }, { timeout: 10_000 })
    expect(harness.ctx.im.sessions.get(sourceDispatcherKey(botSourceId(bot.id)))?.owner).toBe('dispatcher')
  })

  it('runs several bots of one platform and refuses a second bot of the same application', async () => {
    const harness = await mount()
    await harness.register(fakePlatform())
    const first = await harness.connector.create(input())
    const second = await harness.connector.create(input({ appId: 'app2', label: 'Other' }))
    expect(first.id).not.toBe(second.id)
    expect(fakeBot(harness, 'fake:app1')).toBeDefined()
    expect(fakeBot(harness, 'fake:app2')).toBeDefined()
    await expect(harness.connector.create(input())).rejects.toMatchObject({ code: 'conflict' })
  })

  it('refuses a bot of an unregistered platform, without a label, application id or secret, or with invalid options', async () => {
    const harness = await mount()
    await expect(harness.connector.create(input())).rejects.toMatchObject({ code: 'unavailable' })
    await harness.register(fakePlatform())
    for (const patch of [{ label: ' ' }, { appId: '' }, { secret: '' }, { options: { selfId: 1 } }]) {
      await expect(harness.connector.create(input(patch))).rejects.toBeInstanceOf(ImConnectorError)
    }
    expect(harness.connector.list()).toEqual([])
    await expect(harness.connector.update(input().appId as never, {})).rejects.toMatchObject({ code: 'not-found' })
  })

  it('refuses access the IM host would not admit before it stores anything', async () => {
    const harness = await mount()
    await harness.register(fakePlatform())
    const relative = { ...ACCESS, dispatch: { ...COMPOSITION, cwd: 'relative/dir' } }
    const refused = harness.connector.create(input({ access: relative }))
    await expect(refused).rejects.toBeInstanceOf(ImConnectorError)
    await expect(refused).rejects.toMatchObject({ code: 'configuration' })
    expect(harness.connector.list()).toEqual([])
    expect(await harness.ctx.credentials.listRecords()).toEqual([])

    const bot = await harness.connector.create(input())
    await expect(harness.connector.update(bot.id, { access: relative })).rejects.toMatchObject({ code: 'configuration' })
    expect(harness.connector.get(bot.id)?.access).toEqual(ACCESS)
    expect(harness.ctx.im.sources.get(botSourceId(bot.id))).toMatchObject({ users: ['user-1'] })
  })

  it('stops a disabled bot and withdraws its rule, and starts it again when enabled', async () => {
    const harness = await mount()
    await harness.register(fakePlatform())
    const bot = await harness.connector.create(input())
    await harness.connector.update(bot.id, { enabled: false })
    expect(harness.connector.state(bot.id)).toEqual({ kind: 'stopped' })
    expect(fakeBot(harness, 'fake:app1')).toBeUndefined()
    expect(harness.ctx.im.sources.get(botSourceId(bot.id))).toBeUndefined()

    await harness.connector.update(bot.id, { enabled: true })
    expect(harness.connector.state(bot.id).kind).toBe('running')
    expect(harness.ctx.im.sources.get(botSourceId(bot.id))).toBeDefined()
  })

  it('restarts the adapter for new options or a new secret, and keeps it for a new label or access', async () => {
    const harness = await mount()
    const configs: unknown[] = []
    await harness.register(fakePlatform(configs))
    const bot = await harness.connector.create(input())
    await harness.connector.update(bot.id, { label: 'Renamed', access: { ...ACCESS, users: [] } })
    expect(configs).toHaveLength(1)
    expect(harness.ctx.im.sources.get(botSourceId(bot.id))?.users).toEqual([])

    await harness.connector.update(bot.id, { options: { selfId: 'other-user' } })
    await harness.connector.setSecret(bot.id, 'rotated')
    expect(configs).toEqual([
      expect.objectContaining({ selfId: 'bot-user', secret: 's3cret' }),
      expect.objectContaining({ selfId: 'other-user', secret: 's3cret' }),
      expect.objectContaining({ selfId: 'other-user', secret: 'rotated' }),
    ])
    expect(fakeBot(harness, 'fake:app1')?.selfId).toBe('other-user')
    await expect(harness.connector.setSecret(bot.id, '')).rejects.toMatchObject({ code: 'configuration' })
    await expect(harness.connector.update(bot.id, { label: '' })).rejects.toMatchObject({ code: 'configuration' })
    await expect(harness.connector.update(bot.id, { options: { selfId: 2 } })).rejects.toMatchObject({ code: 'configuration' })
  })

  it('removes a bot with its rule and its secret', async () => {
    const harness = await mount()
    await harness.register(fakePlatform())
    const bot = await harness.connector.create(input())
    await harness.connector.remove(bot.id)
    expect(harness.connector.list()).toEqual([])
    expect(fakeBot(harness, 'fake:app1')).toBeUndefined()
    expect(harness.ctx.im.sources.get(botSourceId(bot.id))).toBeUndefined()
    expect(await harness.ctx.credentials.readRecord(botCredentialKey(bot.id))).toBeUndefined()
    expect(() => harness.connector.state(bot.id)).toThrow(ImConnectorError)
    await expect(harness.connector.remove(bot.id)).rejects.toMatchObject({ code: 'not-found' })
  })
})

describe('platforms', () => {
  it('stops the bots of a withdrawn platform and starts them when it registers again', async () => {
    const harness = await mount()
    const platform = fakePlatform()
    const { fiber } = await harness.register(platform)
    const bot = await harness.connector.create(input())
    expect(harness.connector.platforms()).toEqual(['fake'])

    await fiber.dispose()
    await settled(harness)
    expect(harness.connector.platforms()).toEqual([])
    expect(harness.connector.state(bot.id)).toEqual({ kind: 'unavailable' })
    expect(harness.connector.userAvatar(bot.id, 'user-1')).toBeUndefined()
    expect(fakeBot(harness, 'fake:app1')).toBeUndefined()
    // The rule stays, so messages the bot admitted before keep their source.
    expect(harness.ctx.im.sources.get(botSourceId(bot.id))).toBeDefined()

    await harness.register(platform)
    await settled(harness)
    expect(harness.connector.state(bot.id).kind).toBe('running')
  })

  it('refuses a second registration of the same platform id', async () => {
    const harness = await mount()
    await harness.register(fakePlatform())
    expect(() => harness.connector.registerPlatform(fakePlatform())).toThrow(ImConnectorError)
  })
})

describe('states', () => {
  it('reports a conflict when another plugin already mounts the same Satori id', async () => {
    const harness = await mount()
    await harness.ctx.use(FakeAdapter, { id: 'fake:app1', modes: { text: createTextMode() } })
    await harness.register(fakePlatform())
    const bot = await harness.connector.create(input())
    expect(harness.connector.state(bot.id)).toEqual({ kind: 'conflict' })
  })

  it('reports a failure when the secret is missing or the adapter cannot start', async () => {
    const harness = await mount()
    await harness.register(fakePlatform())
    const bot = await harness.connector.create(input())
    await harness.ctx.credentials.deleteRecord(botCredentialKey(bot.id))
    await harness.connector.update(bot.id, { options: {} })
    expect(harness.connector.state(bot.id)).toEqual({ kind: 'failed', error: `The secret of IM connector bot ${bot.id} is missing.` })

    await harness.connector.setSecret(bot.id, 'back')
    expect(harness.connector.state(bot.id).kind).toBe('running')

    await harness.register({
      ...fakePlatform(), id: 'broken', satoriId: appId => `broken:${appId}`,
      adapter: { name: 'broken-adapter', apply: () => { throw new Error('adapter refused to start') } },
    })
    const broken = await harness.connector.create(input({ platform: 'broken' }))
    expect(harness.connector.state(broken.id)).toEqual({ kind: 'failed', error: 'adapter refused to start' })

    await harness.register({
      ...fakePlatform(), id: 'odd', satoriId: appId => `odd:${appId}`,
      adapterConfig: () => { throw 'no adapter config' },
    })
    const odd = await harness.connector.create(input({ platform: 'odd' }))
    expect(harness.connector.state(odd.id)).toEqual({ kind: 'failed', error: 'no adapter config' })
  })

  it('removes the secret again when the bot record cannot be written', async () => {
    const pool = new MemoryMediaPool()
    const harness = await mount(pool)
    await harness.register(fakePlatform())
    pool.failNextWrites = 1
    await expect(harness.connector.create(input())).rejects.toThrow('injected write failure')
    expect(harness.connector.list()).toEqual([])
    expect(await harness.ctx.credentials.listRecords()).toEqual([])
  })
})

/** An interaction that records notices and answers every prompt with `answer`. */
function interaction(notices: unknown[] = [], answer = 'yes'): ImProvisionInteraction {
  return { notify: (notice) => { notices.push(notice) }, prompt: () => Promise.resolve(answer) }
}

function provisionRequest(patch: Partial<ImProvisionRequest> = {}): ImProvisionRequest {
  return { platform: 'fake', label: 'Scanned bot', access: ACCESS, interaction: interaction(), ...patch }
}

/** A fake platform that provisions through `provision` and inspects through `check`. */
function provisioningPlatform(
  provision: (session: ImProvisionSession<FakeOptions>) => Promise<ImProvisioned>,
): ImConnectorPlatform<FakeOptions> {
  return {
    ...fakePlatform(), provision,
    userAvatar: (bot, userId) => `https://example.test/${bot.appId}/${userId}`,
    check: (bot, options, secret) => Promise.resolve(secret === 'scanned'
      ? { kind: 'ready' }
      : { kind: 'incomplete', issues: [{ code: 'secret', message: `${bot.appId} ${options.selfId}` }] }),
  }
}

describe('provisioning', () => {
  it('stores the application a platform provisions, with the options and owner it learnt', async () => {
    const harness = await mount()
    const notices: unknown[] = []
    let seen: ImProvisionSession<FakeOptions> | undefined
    await harness.register(provisioningPlatform(async (session) => {
      seen = session
      session.notify({ message: 'scan', url: 'https://example.test/qr' })
      expect(await session.prompt({ kind: 'text', message: 'name?' })).toBe('answer')
      return { appId: 'scanned-app', secret: 'scanned', owner: 'user-9', options: { selfId: 'learnt' } }
    }))
    const bot = await harness.connector.provision(provisionRequest({
      options: { selfId: 'asked' }, interaction: interaction(notices, 'answer'),
    }))

    expect(seen).toMatchObject({ label: 'Scanned bot', options: { selfId: 'asked' } })
    expect(notices).toEqual([{ message: 'scan', url: 'https://example.test/qr' }])
    expect(bot).toMatchObject({ appId: 'scanned-app', satoriId: 'fake:scanned-app', owner: 'user-9', options: { selfId: 'learnt' } })
    expect(fakeBot(harness, 'fake:scanned-app')?.selfId).toBe('learnt')
    expect(await harness.connector.check(bot.id)).toEqual({ kind: 'ready' })
    expect(harness.connector.userAvatar(bot.id, 'user-9')).toBe('https://example.test/scanned-app/user-9')
    await harness.connector.setSecret(bot.id, 'other')
    expect(await harness.connector.check(bot.id)).toEqual({
      kind: 'incomplete', issues: [{ code: 'secret', message: 'scanned-app learnt' }],
    })
  })

  it('admits the owner the platform reports when asked, once', async () => {
    const harness = await mount()
    const owners = ['user-9', 'user-1']
    await harness.register(provisioningPlatform(() => Promise.resolve({
      appId: `app-${owners.length}`, secret: 'scanned', owner: owners[0],
    }).finally(() => { owners.shift() })))
    const admitted = []
    for (let i = 0; i < 2; i++) {
      const bot = await harness.connector.provision(provisionRequest({ admitOwner: true, enabled: false }))
      admitted.push(bot.access.users)
    }
    expect(admitted).toEqual([['user-1', 'user-9'], ['user-1']])
  })

  it('keeps running when the surface cannot render a notice', async () => {
    const harness = await mount()
    await harness.register(provisioningPlatform((session) => {
      session.notify({ message: 'scan' })
      return Promise.resolve({ appId: 'app1', secret: 'scanned' })
    }))
    const broken: ImProvisionInteraction = { notify: () => { throw new Error('closed') }, prompt: () => Promise.reject(new Error('closed')) }
    const bot = await harness.connector.provision(provisionRequest({ interaction: broken, enabled: false }))
    expect(harness.connector.state(bot.id)).toEqual({ kind: 'stopped' })
  })

  it('refuses a platform without provisioning, an empty label, invalid options or an aborted request', async () => {
    const harness = await mount()
    await expect(harness.connector.provision(provisionRequest())).rejects.toMatchObject({ code: 'unavailable' })
    await harness.register(fakePlatform())
    await expect(harness.connector.provision(provisionRequest())).rejects.toMatchObject({ code: 'unavailable' })
    const bot = await harness.connector.create(input())
    expect(await harness.connector.check(bot.id)).toEqual({
      kind: 'unknown', error: 'IM connector platform fake does not inspect applications.',
    })

    await harness.register({ ...provisioningPlatform(() => Promise.reject(new Error('unused'))), id: 'scan' })
    await expect(harness.connector.provision(provisionRequest({ platform: 'scan', label: ' ' }))).rejects.toMatchObject({ code: 'configuration' })
    await expect(harness.connector.provision(provisionRequest({ platform: 'scan', options: { selfId: 3 } }))).rejects.toMatchObject({ code: 'configuration' })
    const controller = new AbortController()
    controller.abort(new Error('gave up'))
    await expect(harness.connector.provision(provisionRequest({ platform: 'scan', signal: controller.signal }))).rejects.toThrow('gave up')
    await expect(harness.connector.provision(provisionRequest({ platform: 'scan' }))).rejects.toThrow('unused')
  })

  it('aborts a run and stores nothing when the caller or the platform registration withdraws', async () => {
    const harness = await mount()
    const started = Promise.withResolvers<boolean>()
    let release: (() => void) | undefined
    const { fiber } = await harness.register(provisioningPlatform(session => new Promise((resolve, reject) => {
      session.signal.addEventListener('abort', () => { reject(session.signal.reason as Error) }, { once: true })
      release = () => { resolve({ appId: 'late', secret: 'scanned' }) }
      started.resolve(true)
    })))

    const controller = new AbortController()
    const withdrawn = harness.connector.provision(provisionRequest({ signal: controller.signal }))
    await started.promise
    controller.abort(new Error('closed the page'))
    await expect(withdrawn).rejects.toThrow('closed the page')

    const orphaned = harness.connector.provision(provisionRequest())
    await fiber.dispose()
    await expect(orphaned).rejects.toMatchObject({ code: 'unavailable' })
    expect(harness.connector.list()).toEqual([])
    expect(release).toBeDefined()
  })

  it('stores nothing when the caller withdraws while the finished run waits behind another operation', async () => {
    const harness = await mount()
    await harness.register(provisioningPlatform(() => Promise.resolve({ appId: 'scanned', secret: 'scanned' })))
    const blocked = Promise.withResolvers<null>()
    const write = harness.ctx.credentials.modifyRecord.bind(harness.ctx.credentials)
    const spy = vi.spyOn(harness.ctx.credentials, 'modifyRecord').mockImplementationOnce(async (...args) => {
      await blocked.promise
      return await write(...args)
    })
    const earlier = harness.connector.create(input())
    await vi.waitFor(() => { expect(spy).toHaveBeenCalledOnce() })
    const controller = new AbortController()
    const run = harness.connector.provision(provisionRequest({ signal: controller.signal }))
    // Let the run finish and queue its bot behind the blocked creation.
    await new Promise(resolve => setTimeout(resolve, 10))
    controller.abort(new Error('closed the dialog'))
    blocked.resolve(null)
    await expect(run).rejects.toThrow('closed the dialog')
    expect((await earlier).appId).toBe('app1')
    expect(harness.connector.list().map(bot => bot.appId)).toEqual(['app1'])
  })

  it('stores nothing when the caller withdraws while the secret is being written', async () => {
    const harness = await mount()
    await harness.register(provisioningPlatform(() => Promise.resolve({ appId: 'scanned', secret: 'scanned' })))
    const controller = new AbortController()
    const write = harness.ctx.credentials.modifyRecord.bind(harness.ctx.credentials)
    vi.spyOn(harness.ctx.credentials, 'modifyRecord').mockImplementationOnce(async (...args) => {
      const written = await write(...args)
      controller.abort(new Error('closed during the write'))
      return written
    })
    await expect(harness.connector.provision(provisionRequest({ signal: controller.signal }))).rejects.toThrow('closed during the write')
    expect(harness.connector.list()).toEqual([])
    expect(await harness.ctx.credentials.listRecords()).toEqual([])
  })

  it('stores nothing when the owner to admit is not reported', async () => {
    const harness = await mount()
    await harness.register(provisioningPlatform(() => Promise.resolve({ appId: 'scanned', secret: 'scanned' })))
    const open = { chats: [], users: [], writable: true }
    await expect(harness.connector.provision(provisionRequest({ access: open, admitOwner: true })))
      .rejects.toMatchObject({ code: 'configuration' })
    expect(harness.connector.list()).toEqual([])
    expect(await harness.ctx.credentials.listRecords()).toEqual([])
    // Without the request to admit the owner, the access is stored as given.
    expect((await harness.connector.provision(provisionRequest({ access: open }))).access).toEqual(open)
  })

  it('stores nothing when the run finishes after its signal was aborted', async () => {
    const harness = await mount()
    const controller = new AbortController()
    await harness.register(provisioningPlatform(() => {
      controller.abort(new Error('too late'))
      return Promise.resolve({ appId: 'app1', secret: 'scanned' })
    }))
    await expect(harness.connector.provision(provisionRequest({ signal: controller.signal }))).rejects.toThrow('too late')
    expect(harness.connector.list()).toEqual([])
  })

  it('refuses to check a bot whose platform is not registered', async () => {
    const harness = await mount()
    const { fiber } = await harness.register(provisioningPlatform(() => Promise.reject(new Error('unused'))))
    const bot = await harness.connector.create(input())
    const controller = new AbortController()
    expect(await harness.connector.check(bot.id, controller.signal)).toMatchObject({ kind: 'incomplete' })
    await fiber.dispose()
    await expect(harness.connector.check(bot.id)).rejects.toMatchObject({ code: 'unavailable' })
  })
})

describe('lifecycle', () => {
  it('reloads bots and their rules after a restart, before their platform registers', async () => {
    const pool = new MemoryMediaPool()
    const first = await mount(pool)
    await first.register(fakePlatform())
    const bot = await first.connector.create(input())
    const idle = await first.connector.create(input({ appId: 'app2', enabled: false }))
    await first.ctx.fiber.dispose()
    booted.splice(booted.indexOf(first), 1)

    const second = await mount(pool)
    expect(second.connector.list()).toEqual([bot, idle])
    expect(second.connector.state(idle.id)).toEqual({ kind: 'stopped' })
    expect(second.ctx.im.sources.get(botSourceId(bot.id))).toBeDefined()
    expect(second.connector.state(bot.id)).toEqual({ kind: 'unavailable' })
    // Each boot of this harness opens an empty credential store; a durable store keeps the secret across restarts.
    await second.connector.setSecret(bot.id, 's3cret')
    await second.register(fakePlatform())
    await settled(second)
    expect(second.connector.state(bot.id).kind).toBe('running')
  })

  it('starts the other bots when the IM host refuses the rule of a stored bot', async () => {
    const harness = await mount()
    await harness.register(fakePlatform())
    const refused = await harness.connector.create(input())
    const kept = await harness.connector.create(input({ appId: 'app2' }))
    await harness.fiber.dispose()
    // Another plugin took the rule id of the first bot while the connector was stopped.
    harness.ctx.im.sources.provide({ id: botSourceId(refused.id), bot: 'other:bot' })
    const error = vi.spyOn(harness.ctx.logger, 'error')
    await harness.ctx.use(ImConnector)
    expect(error).toHaveBeenCalledWith('im-connector: the admission rule of bot %s was refused: %s', refused.id, expect.any(String))
    expect(harness.ctx.im.sources.get(botSourceId(kept.id))).toBeDefined()
    expect(harness.ctx.imConnector.list().map(bot => bot.id)).toEqual([refused.id, kept.id])
  })

  it('stops its adapters and withdraws its rules when the connector is disposed', async () => {
    const harness = await mount()
    // Registered from the root context, the platform does not depend on the connector and outlives it.
    const withdraw = harness.connector.registerPlatform(fakePlatform())
    const bot = await harness.connector.create(input())
    expect(fakeBot(harness, 'fake:app1')).toBeDefined()
    const connector = harness.connector
    await harness.fiber.dispose()
    expect(fakeBot(harness, 'fake:app1')).toBeUndefined()
    expect(harness.ctx.im.sources.get(botSourceId(bot.id))).toBeUndefined()
    await expect(connector.create(input({ appId: 'app2' }))).rejects.toMatchObject({ code: 'unavailable' })
    expect(withdraw()).toBe(withdraw())
    await withdraw()
    expect(connector.platforms()).toEqual([])
  })
})
