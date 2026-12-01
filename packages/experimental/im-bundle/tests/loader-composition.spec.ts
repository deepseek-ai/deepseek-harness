/**
 * The IM bundle as an operator composes it: the rows the patch declares, the configuration each plugin really
 * receives once its own schema applied the defaults, and a real Loader boot in which a `FakeAdapter` stands in for
 * the Feishu application (no network, no credentials).
 *
 * The boot mounts the real `satori` core and a real `FakeAdapter`, and stands the rest of the plane up with
 * service fakes: the point of this suite is the bundle's composition — which rows exist, in which order, with which
 * injects and config — not the behaviour of the single packages, which their own suites own.
 */

import { readFileSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, type Plugin } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import Include, { parseEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { Satori, h } from '@deepseek-ai/cordis-plugin-im-core'
import * as Markdown from '@deepseek-ai/cordis-plugin-im-markdown'
import { FakeAdapter, createTextMode } from '@deepseek-ai/cordis-plugin-im-core/src/testing.ts'
import LarkBot from '@deepseek-ai/cordis-plugin-im-adapter-lark'
import { Config as QQConfig } from '@deepseek-ai/cordis-plugin-im-adapter-qq'
import TelegramBot from '@deepseek-ai/cordis-plugin-im-adapter-telegram'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import LocalCredentialProvider from '@deepseek-ai/dsh-credentials-local'
import ImService, { type ImMessageEvent } from '@deepseek-ai/dsh-im'
import { ImChatKey, ImMessageKey, ImSourceId, type ImChat } from '@deepseek-ai/dsh-im/src/api.ts'
import { Config as ImConfig } from '@deepseek-ai/dsh-im/src/config.ts'
import { sessionIdOf } from '@deepseek-ai/dsh-im/src/hosting.ts'
import { imSessionsDomain } from '@deepseek-ai/dsh-im/src/sessions.ts'
import { ImStore } from '@deepseek-ai/dsh-im/src/store.ts'
import { Config as CommandsConfig } from '@deepseek-ai/dsh-im-session-commands'
import * as SessionCommands from '@deepseek-ai/dsh-im-session-commands'
import * as TelegramStore from '@deepseek-ai/dsh-im-telegram-store'
import LlmRuntime, { LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import Storage from '@deepseek-ai/dsh-storage'
import * as Domains from '@deepseek-ai/dsh-storage-domain'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'

/**
 * Install a stand-in for one service the bundle only needs to see mounted. The typed `provide` overload demands the
 * real service class, so this uses the Context API's untyped name overload, which exists for names outside the typed
 * surface: the composition under test never calls into these stand-ins.
 * @param ctx - context of the plugin that would own the service.
 * @param name - service name the stand-in registers.
 * @param value - the stand-in implementation.
 */
function installStandIn(ctx: Context, name: string, value: unknown): void {
  ctx.provide(name, value)
}

const PATCH = fileURLToPath(new URL('../cordis.patch.yml', import.meta.url))

/** One inserted row of the bundle patch. */
interface Row {
  id?: string
  name?: string
  disabled?: boolean
  inject?: string[]
  isolate?: Record<string, string>
  config?: Record<string, unknown>
}

/** The `!!js` expression a patch scalar carries instead of a literal value. */
interface JsExpr {
  __jsExpr: string
}

interface PatchList {
  id?: string
  disabled?: boolean
  insert?: Row[]
}

/** Every patch of the bundle file, with the `!!js` scalars as expression nodes. */
function patches(): PatchOptions[] {
  return parseEntryYaml(readFileSync(PATCH, 'utf8')) as PatchOptions[]
}

/** The rows the patch inserts, in declaration order. */
function rows(): Row[] {
  return (patches() as PatchList[]).flatMap(patch => patch.insert ?? [])
}

/**
 * Turn the expression nodes of one config into the expression text, so a schema can validate the row and a snapshot
 * can show which environment variable an operator-supplied value comes from.
 * @param value - one patch config value.
 * @returns the same shape with every `!!js` scalar replaced by its source text.
 */
function source(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(source)
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (typeof record['__jsExpr'] === 'string') {
      const expr = (value as JsExpr).__jsExpr
      // Numeric `!!js Number(...)` expressions validate against a numeric schema with a sample natural number.
      return expr.startsWith('Number(') ? 123456 : expr
    }
    return Object.fromEntries(Object.entries(record).map(([key, entry]) => [key, source(entry)]))
  }
  return value
}

/**
 * Rows whose plugin exports a config schema: the rendered-config snapshot covers exactly these. Each schema has its
 * own input type, so the map is keyed by row id and applied to the patch's plain data.
 */
type Schema = (config: never) => unknown

const SCHEMAS: Record<string, Schema> = {
  im: ImConfig,
  'im-session-commands': CommandsConfig,
  'im-feishu': LarkBot.Config,
  // `QQBot` declares no static `Config`; the schema is exported from its config module.
  'im-qq': QQConfig,
  'im-telegram': TelegramBot.Config,
}

describe('IM bundle rows', () => {
  it('declares the IM plane: core, markdown, the adapters, host, commands', () => {
    expect(rows().map(row => [row.id, row.name])).toEqual([
      ['im-http', '@deepseek-ai/cordis-plugin-http'],
      ['im-core', '@deepseek-ai/cordis-plugin-im-core'],
      ['im-markdown', '@deepseek-ai/cordis-plugin-im-markdown'],
      ['im-feishu', '@deepseek-ai/cordis-plugin-im-adapter-lark'],
      ['im-qq', '@deepseek-ai/cordis-plugin-im-adapter-qq'],
      ['im-telegram-store', '@deepseek-ai/dsh-im-telegram-store'],
      ['im-telegram', '@deepseek-ai/cordis-plugin-im-adapter-telegram'],
      ['im', '@deepseek-ai/dsh-im'],
      ['im-session-commands', '@deepseek-ai/dsh-im-session-commands'],
    ])
  })

  it('inserts Host rows only and gates all platform adapters on the IM host', () => {
    expect((patches() as PatchList[]).every(patch => patch.id === undefined && patch.insert !== undefined)).toBe(true)
    expect(rows().filter(row => row.inject !== undefined).map(row => [row.id, row.inject])).toEqual([
      ['im-feishu', ['im']],
      ['im-qq', ['im']],
      ['im-telegram', ['im']],
    ])
  })

  it('ships the Lark application with card streaming and the QQ adapter switched off', () => {
    expect(rows().find(row => row.id === 'im-feishu')?.config).toEqual({
      appId: { __jsExpr: 'process.env.DSH_FEISHU_APP_ID' },
      appSecret: { __jsExpr: 'process.env.DSH_FEISHU_APP_SECRET' },
      cardStreaming: true,
      callbacks: true,
    })
    expect(rows().find(row => row.id === 'im-qq')).toMatchObject({
      disabled: true,
      config: {
        appId: { __jsExpr: 'process.env.DSH_QQ_APP_ID' },
        secret: { __jsExpr: 'process.env.DSH_QQ_APP_SECRET' },
      },
    })
  })

  it('ships the Telegram bot and its session store switched off', () => {
    expect(rows().find(row => row.id === 'im-telegram-store')).toEqual({ id: 'im-telegram-store', name: '@deepseek-ai/dsh-im-telegram-store', disabled: true })
    expect(rows().find(row => row.id === 'im-telegram')).toMatchObject({
      disabled: true,
      inject: ['im'],
      isolate: { http: 'im' },
      config: {
        apiId: { __jsExpr: 'Number(process.env.DSH_TELEGRAM_API_ID)' },
        apiHash: { __jsExpr: 'process.env.DSH_TELEGRAM_API_HASH' },
        account: { type: 'bot', token: { __jsExpr: 'process.env.DSH_TELEGRAM_BOT_TOKEN' } },
      },
    })
  })

  it('admits nothing and dispatches nothing until an operator adds sources and the default dispatch', () => {
    expect(rows().find(row => row.id === 'im')?.config).toEqual({ sources: [] })
  })

  it('gives every platform request a transport deadline and isolates im-http to the IM plane', () => {
    expect(rows().find(row => row.id === 'im-http')?.config).toEqual({ timeout: 120000 })
    const isolated = rows().filter(row => row.isolate !== undefined).map(row => [row.id, row.isolate])
    expect(isolated).toEqual([
      ['im-http', { http: 'im' }],
      ['im-core', { http: 'im' }],
      ['im-feishu', { http: 'im' }],
      ['im-qq', { http: 'im' }],
      ['im-telegram', { http: 'im' }],
      ['im', { http: 'im' }],
    ])
  })

  it('renders every configurable row through its own schema', () => {
    const rendered = rows()
      .filter(row => row.id !== undefined && row.id in SCHEMAS)
      .map((row) => {
        const config = SCHEMAS[row.id!]!(source(row.config ?? {}) as never) as Record<string, unknown>
        return { id: row.id, config }
      })
    expect(rendered.map(row => row.id)).toEqual([
      'im-feishu',
      'im-qq',
      'im-telegram',
      'im',
      'im-session-commands',
    ])
    expect(rendered).toMatchSnapshot()
  })
})

/** One observed boot of the bundle. */
interface Booted {
  ctx: Context
  /** Rows whose fake module ran, in activation order. */
  applied: string[]
}

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/**
 * Boot the bundle patch on a real Loader, with the Feishu module replaced by a `FakeAdapter`.
 * @returns the live context and what the boot observed.
 */
async function boot(): Promise<Booted> {
  root = await mkdtemp(join(tmpdir(), 'dsh-im-bundle-'))
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, '[]\n')
  const applied: string[] = []

  const ctx = new Context()
  context = ctx
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include

  const im = { sessions: {} }
  // Every fixture that consumes the IM host declares it, exactly as the real plugin's `inject` does: a row is
  // activated only once the host exists, independently of the declaration order of the patch.
  const fake = (name: string, injects: string[] = [], apply: (ctx: Context) => void = () => {}): Plugin.Object => ({
    name,
    inject: injects,
    apply: (ctx: Context) => { applied.push(name); apply(ctx) },
  })
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/cordis-plugin-http', {
      name: 'im-http',
      apply: (child: Context, cfg: Record<string, unknown>) => {
        applied.push('im-http')
        child.plugin(Http, cfg)
      },
    }],
    ['@deepseek-ai/cordis-plugin-im-core', Satori],
    ['@deepseek-ai/cordis-plugin-im-markdown', Markdown],
    // The adapter override: the Feishu application module is replaced by the in-memory fake platform.
    ['fixture:fake-adapter', fake('im-feishu', [], (child) => {
      child.plugin(FakeAdapter, { modes: { text: createTextMode() }, selfId: 'cli_fake' })
    })],
    ['@deepseek-ai/cordis-plugin-im-adapter-qq', fake('im-qq')],
    ['@deepseek-ai/dsh-im-telegram-store', fake('im-telegram-store')],
    ['@deepseek-ai/cordis-plugin-im-adapter-telegram', fake('im-telegram')],
    ['@deepseek-ai/dsh-im', fake('im', [], (child) => { child.provide('im', im) })],
    ['@deepseek-ai/dsh-im-session-commands', fake('im-session-commands', ['im'])],
  ])
  // The Loader's module map (`internal`) is Node's own surface; this fixture only needs its `import()`.
  Object.defineProperty(ctx.loader, 'internal', {
    configurable: true,
    value: {
      version: 'v2',
      async import(specifier: string) {
        if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
        return modules.get(specifier)
      },
    },
  })

  const list = patches()
  for (const row of list.flatMap(patch => (patch.insert ?? []) as Row[])) {
    if (row.id !== 'im-feishu') continue
    row.name = 'fixture:fake-adapter'
    delete row.config
  }
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href, patches: list } })
  await ctx.loader.await()

  return { ctx, applied }
}

/** Ids of the rows the Loader left unactivated (disabled rows are expected to be here). */
function inactive(ctx: Context): string[] {
  return [...ctx.loader.entries()]
    .filter(entry => entry.fiber === undefined)
    .map(entry => entry.options.id ?? '')
}

describe('IM bundle Loader composition', () => {
  it('boots every enabled row with a FakeAdapter in place of the Feishu application', async () => {
    const booted = await boot()

    expect([...booted.applied].sort()).toEqual([
      'im',
      'im-feishu',
      'im-http',
      'im-session-commands',
    ])
    // The disabled rows are the QQ adapter and the Telegram bot with its store.
    expect(inactive(booted.ctx).sort()).toEqual(['im-qq', 'im-telegram', 'im-telegram-store'])
    // `im-http` stays inside the isolated `im` realm so the root context has no `http` service and another plugin can
    // mount its own `http` without colliding.
    expect(booted.ctx.get('http')).toBeUndefined()
    await expect(booted.ctx.plugin(Http)).resolves.toBeDefined()
    const bot = booted.ctx.satori.bots[0]
    expect(bot).toBeInstanceOf(FakeAdapter)
    expect(bot?.id).toBe('fake:bot')
    // `im-feishu` declares `inject: [im]` in `cordis.patch.yml`, so the adapter activates only after `im` provides `ctx.im`.
    expect(booted.applied.indexOf('im')).toBeLessThan(booted.applied.indexOf('im-feishu'))
  })

  it('holds pending commands and persisted deliveries until the real bundle rows and IM tools have settled', async () => {
    class BundleModel extends LlmAdapter {
      readonly requests: GenerateOptions[] = []
      override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        this.requests.push(options)
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: 'ack' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ack' } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }

    root = await mkdtemp(join(tmpdir(), 'dsh-im-bundle-real-'))
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, '[]\n')
    const pool = new MemoryMediaPool()
    const ctx = new Context()
    context = ctx
    ctx.baseUrl = pathToFileURL(root).href + '/'
    await ctx.plugin(Loader)
    ctx.loader.builtins.include = Include
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(JsonlSessionPersistence, { root: join(root, 'sessions'), compression: 'none' })
    await ctx.plugin(AgentLoop, { agents: [] })
    await ctx.plugin(CommandRuntime)
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
    const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
    ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    ctx.provide('agentPresets', { mount: () => Promise.resolve() } as never)
    ctx.provide('attachments', { saveImages: async () => [] } as never)
    ctx.provide('fs', { resolve: async () => ({}), processPath: () => '', writeBytes: async () => ({}) } as never)
    ctx.provide('workingDirectory', { ensure: async () => root } as never)
    const model = new BundleModel()
    ctx.llm.registerAdapter(['mock'], model)

    const sources = [{ id: 'team', bot: 'fake:bot', writable: true, store: 'all' as const }]
    const composition = { agentPreset: 'im', cwd: root, provider: 'mock', model: 'mock' }
    const cmdChatKey = ImChatKey('fake:bot', 'chat-cmd')
    const turnChatKey = ImChatKey('fake:bot', 'chat-turn')
    const cmdChat: ImChat = {
      key: cmdChatKey, bot: 'fake:bot', ref: { id: 'chat-cmd', type: 'group' }, source: ImSourceId('team'),
    }

    // Seed a pending `/clear` message and a persisted delivery intent before the Loader composes the IM rows.
    const seededStore = new ImStore(ctx, ImConfig({ sources }))
    await seededStore.start()
    await seededStore.touchChat(cmdChat)
    await seededStore.put({
      key: ImMessageKey('fake:bot', 'm-clear'),
      chat: cmdChat,
      sender: { id: 'user-1', name: 'User', self: false },
      content: h('message', h.text('/clear')),
      text: '/clear',
      mentions: { self: true, all: false, users: [] },
      addressed: true,
      command: { name: 'clear', rawInput: '' },
      time: 1000,
      via: 'platform',
    }, 'pending')
    await seededStore.dispose()

    const dispatcherGen0 = sessionIdOf('im:dispatcher', 0)
    const turnKey = `conv:${turnChatKey}`
    const turnSessionId = sessionIdOf(turnKey, 0)
    const sessionsDomain = await ctx.storageDomain.open(imSessionsDomain)
    await sessionsDomain.table('sessions').put('im:dispatcher', {
      key: 'im:dispatcher',
      owner: 'dispatcher',
      sessionId: dispatcherGen0,
      generation: 0,
      composition,
      bindings: [{ chat: cmdChatKey, writable: true, home: true }],
      createdAt: 1000,
      lastActiveAt: 1000,
    })
    await sessionsDomain.table('sessions').put(turnKey, {
      key: turnKey,
      owner: 'conversation',
      sessionId: turnSessionId,
      generation: 0,
      composition,
      bindings: [{ chat: turnChatKey, writable: true, home: true }],
      createdAt: 1000,
      lastActiveAt: 1000,
    })
    await sessionsDomain.table('deliveries').put(`${turnSessionId}|evt-recover`, {
      session: turnSessionId,
      delivery: { id: 'evt-recover', mode: 'followup', content: [{ type: 'text', text: 'after loader settles' }] },
      createdAt: 1000,
      admitted: false,
    })
    await sessionsDomain.close()

    const realOpen = facility.open.bind(facility)
    vi.spyOn(facility, 'open').mockImplementation(async (spec) => {
      if (spec.name === 'im_messages') await new Promise(resolve => setTimeout(resolve, 15))
      return realOpen(spec)
    })
    let imReadyAtAdapterConnect = false

    const modules = new Map<string, unknown>([
      ['@deepseek-ai/cordis-plugin-http', Http],
      ['@deepseek-ai/cordis-plugin-im-core', Satori],
      ['@deepseek-ai/cordis-plugin-im-markdown', Markdown],
      ['fixture:fake-adapter', {
        name: 'im-feishu',
        inject: ['satori'],
        apply: async (child: Context) => {
          imReadyAtAdapterConnect = child.get('im') !== undefined
          await child.plugin(FakeAdapter, { modes: { text: createTextMode() }, selfId: 'cli_fake' })
          const connectedBot = child.bots.find(candidate => candidate instanceof FakeAdapter) as FakeAdapter
          await connectedBot.receive(connectedBot.session({
            type: 'message',
            id: 'evt-connect',
            timestamp: 1001,
            message: {
              id: 'm-on-connect',
              chat: { id: 'chat-cmd', type: 'group' },
              sender: { id: 'user-1', name: 'User' },
              content: h('message', h.text('/status')),
              mentions: { self: true, all: false, users: [] },
              time: 1001,
              referrer: undefined,
              raw: null,
            },
          }))
        },
      }],
      ['@deepseek-ai/cordis-plugin-im-adapter-qq', { name: 'im-qq', apply: () => {} }],
      ['@deepseek-ai/dsh-im', ImService],
      ['@deepseek-ai/dsh-im-session-commands', SessionCommands],
    ])
    Object.defineProperty(ctx.loader, 'internal', {
      configurable: true,
      value: {
        version: 'v2',
        async import(specifier: string) {
          if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
          return modules.get(specifier)
        },
      },
    })

    const list = patches()
    for (const row of list.flatMap(patch => (patch.insert ?? []) as Row[])) {
      if (row.id === 'im-feishu') {
        row.name = 'fixture:fake-adapter'
        delete row.config
      }
      if (row.id === 'im') {
        row.config = { sources, defaultDispatch: composition }
      }
    }
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href, patches: list } })
    await ctx.loader.await()

    // `/clear` reached `session-commands` (advancing `im:dispatcher` to generation 1 without invoking the model), and
    // the persisted turn recovered only after the IM tools (`im_send`, `im_read_file`) were registered.
    await vi.waitFor(() => {
      expect(ctx.im.sessions.get('im:dispatcher')?.generation).toBe(1)
      expect(model.requests).toHaveLength(1)
    })
    const agent = await ctx.im.sessions.agent(turnSessionId)
    await agent.whenIdle()
    expect(ctx.im.store.state(ImMessageKey('fake:bot', 'm-clear'))?.outcome).toEqual({
      kind: 'handled',
      by: 'session-commands',
      sessions: [dispatcherGen0],
    })
    expect(imReadyAtAdapterConnect).toBe(true)
    await vi.waitFor(() => {
      expect(ctx.im.store.state(ImMessageKey('fake:bot', 'm-on-connect'))?.outcome?.kind).toBe('handled')
    })
    expect(model.requests).toHaveLength(1)
    const toolNames = (model.requests[0]?.tools ?? []).map(tool => tool.name)
    expect(toolNames).toContain('im_send')
    expect(toolNames).toContain('im_read_file')
  })

  it('boots the real Telegram store and adapter rows through Loader, evaluates !!js credentials, and persists grant and cursors across teardown', async () => {
    const prevApiId = process.env.DSH_TELEGRAM_API_ID
    const prevApiHash = process.env.DSH_TELEGRAM_API_HASH
    const prevBotToken = process.env.DSH_TELEGRAM_BOT_TOKEN
    process.env.DSH_TELEGRAM_API_ID = '123456'
    process.env.DSH_TELEGRAM_API_HASH = 'loader-api-hash'
    process.env.DSH_TELEGRAM_BOT_TOKEN = '9073250651:loader-secret'

    try {
      root = await mkdtemp(join(tmpdir(), 'dsh-im-bundle-tg-'))
      const configPath = join(root, 'cordis.yml')
      await writeFile(configPath, '[]\n')

      const ctx = new Context()
      context = ctx
      ctx.baseUrl = pathToFileURL(root).href + '/'
      ctx.provide('profileContext', { dir: root })
      await ctx.plugin(Loader)
      ctx.loader.builtins.include = Include
      await ctx.plugin(Storage)
      await ctx.plugin(JsonStorage, { root: join(root, 'storages') })
      await ctx.plugin(Domains, { backend: 'json' })
      await ctx.plugin(LocalCredentialProvider, { path: join(root, '.credentials.yaml'), watch: false })

      const events: string[] = []
      const stubEmitter = () => ({ add() {}, remove() {} })
      class LoaderTelegramBot extends TelegramBot {
        override async connect(): Promise<void> {
          events.push('im-telegram:connect')
          return super.connect()
        }

        protected override createClient(): never {
          const storage = this.storage
          return {
            onNewMessage: stubEmitter(),
            onMessageGroup: stubEmitter(),
            onCallbackQuery: stubEmitter(),
            onConnectionState: stubEmitter(),
            onError: stubEmitter(),
            start: async () => {
              storage.authKeys.set(2, new Uint8Array([1, 2, 3]))
              const pts = new Uint8Array(4)
              new DataView(pts.buffer).setInt32(0, 42, true)
              storage.kv.set('updates_pts', pts)
              await storage.flush()
              return { id: 9073250651, username: 'loader_tg_bot', displayName: 'Loader Bot', isBot: true }
            },
            destroy: async () => {
              // Simulate a final cursor update during teardown right before `storage.flush()` runs.
              await new Promise(resolve => setTimeout(resolve, 15))
              const pts = new Uint8Array(4)
              new DataView(pts.buffer).setInt32(0, 99, true)
              storage.kv.set('updates_pts', pts)
            },
          } as never
        }
      }

      const modules = new Map<string, unknown>([
        ['@deepseek-ai/cordis-plugin-http', Http],
        ['@deepseek-ai/cordis-plugin-im-core', Satori],
        ['@deepseek-ai/cordis-plugin-im-markdown', Markdown],
        ['@deepseek-ai/cordis-plugin-im-adapter-lark', { name: 'im-feishu', apply: () => {} }],
        ['@deepseek-ai/cordis-plugin-im-adapter-qq', { name: 'im-qq', apply: () => {} }],
        ['@deepseek-ai/dsh-im-telegram-store', TelegramStore],
        ['@deepseek-ai/cordis-plugin-im-adapter-telegram', LoaderTelegramBot],
        ['@deepseek-ai/dsh-im', {
          name: 'im',
          apply: (child: Context) => {
            events.push('im:provide')
            child.provide('im', { sessions: {} })
          },
        }],
        ['@deepseek-ai/dsh-im-session-commands', { name: 'im-session-commands', inject: ['im'], apply: () => {} }],
      ])
      Object.defineProperty(ctx.loader, 'internal', {
        configurable: true,
        value: {
          version: 'v2',
          async import(specifier: string) {
            if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
            return modules.get(specifier)
          },
        },
      })

      const enableTelegram: PatchOptions[] = [
        ...patches(),
        { id: 'im-feishu', disabled: true },
        { id: 'im-telegram-store', disabled: false },
        { id: 'im-telegram', disabled: false },
      ]
      await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href, patches: enableTelegram } })
      await ctx.loader.await()

      expect(ctx.get('telegram-store')).toBeDefined()
      expect(ctx.get('http')).toBeUndefined()
      const bot = ctx.satori.bots.find(candidate => candidate instanceof TelegramBot)
      expect(bot).toBeDefined()
      expect(bot!.config.apiId).toBe(123456)
      expect(bot!.config.apiHash).toBe('loader-api-hash')
      expect(bot!.config.account).toEqual({ type: 'bot', token: '9073250651:loader-secret' })
      expect(events.indexOf('im:provide')).toBeLessThan(events.indexOf('im-telegram:connect'))

      await vi.waitFor(() => {
        expect(bot!.status).toBe(1)
      })

      // Dispose the whole context: Telegram disconnect flushes `updates_pts = 99` before `im_telegram` closes.
      await ctx.fiber.dispose()
      context = undefined

      const credentials = await readFile(join(root, '.credentials.yaml'), 'utf8')
      expect(credentials).toContain('im-telegram-store/bot-9073250651')
      expect(credentials).toContain('AQID')

      const storageFiles: string[] = []
      for (const entry of await readdir(join(root, 'storages'), { withFileTypes: true, recursive: true })) {
        if (entry.isFile() && entry.name.endsWith('.json')) {
          storageFiles.push(await readFile(join(entry.parentPath, entry.name), 'utf8'))
        }
      }
      const joined = storageFiles.join('\n')
      expect(joined).toContain('"updates_pts": 99')
      expect(joined).not.toContain('AQID')
    } finally {
      if (prevApiId === undefined) delete process.env.DSH_TELEGRAM_API_ID
      else process.env.DSH_TELEGRAM_API_ID = prevApiId
      if (prevApiHash === undefined) delete process.env.DSH_TELEGRAM_API_HASH
      else process.env.DSH_TELEGRAM_API_HASH = prevApiHash
      if (prevBotToken === undefined) delete process.env.DSH_TELEGRAM_BOT_TOKEN
      else process.env.DSH_TELEGRAM_BOT_TOKEN = prevBotToken
    }
  })
})

describe('IM bundle command routing', () => {
  it('keeps session-commands ahead of the other listeners in the waterfall', async () => {
    const ctx = new Context()
    context = ctx
    const replies: unknown[] = []
    const reached: string[] = []
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
    const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
    ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    installStandIn(ctx, 'im', { sessions: { forChat: () => [], stop: async () => true } })
    installStandIn(ctx, 'commands', { list: () => [] })
    ctx.provide('agents', {} as Context['agents'])
    // A strategy listener registered BEFORE the plugin still sees nothing: the bundle mounts session-commands,
    // and that plugin prepends itself, so a command never reaches a strategy as model input.
    ctx.on('im/message', async (_event, next) => {
      reached.push('strategy')
      return next()
    })
    await ctx.plugin(SessionCommands, CommandsConfig({ allow: 'all', admins: [], passthrough: ['compact'], resettable: ['dispatcher'], locale: 'zh' }))
    const event = {
      message: {
        key: ImMessageKey('fake:bot', 'm-help'),
        command: { name: 'help', rawInput: '' },
        addressed: true,
        chat: { key: 'fake:bot|chat' },
      },
      reply: async (content: unknown) => {
        replies.push(content)
        return { status: 'confirmed' }
      },
    } as ImMessageEvent
    const outcome = await ctx.waterfall('im/message', event, async () => ({ kind: 'ignored' }))
    expect(outcome).toMatchObject({ kind: 'handled', by: 'session-commands' })
    expect(reached).toEqual([])
    expect(replies).toHaveLength(1)
  })
})
