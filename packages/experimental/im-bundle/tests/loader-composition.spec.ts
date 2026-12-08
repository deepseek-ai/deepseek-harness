/**
 * The IM bundle as an operator composes it: the rows the patch declares, the configuration each plugin really
 * receives once its own schema applied the defaults, and a real Loader boot of the plane.
 *
 * The boot mounts the real `satori` core and stands the rest of the plane up with service fakes: the point of this
 * suite is the bundle's composition — which rows exist, in which order, with which injects and config — not the
 * behaviour of the single packages, which their own suites own.
 */

import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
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
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import ImService, { type ImMessageEvent } from '@deepseek-ai/dsh-im'
import { ImChatKey, ImMessageKey, ImSourceId, type ImChat } from '@deepseek-ai/dsh-im/src/api.ts'
import { Config as ImConfig } from '@deepseek-ai/dsh-im/src/config.ts'
import { sourceDispatcherKey } from '@deepseek-ai/dsh-im/src/dispatcher.ts'
import { sessionIdOf } from '@deepseek-ai/dsh-im/src/hosting.ts'
import { imSessionsDomain } from '@deepseek-ai/dsh-im/src/sessions.ts'
import { ImStore } from '@deepseek-ai/dsh-im/src/store.ts'
import { Config as CommandsConfig } from '@deepseek-ai/dsh-im-session-commands'
import * as SessionCommands from '@deepseek-ai/dsh-im-session-commands'
import LlmRuntime, { LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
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
    if (typeof record['__jsExpr'] === 'string') return (value as JsExpr).__jsExpr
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
}

describe('IM bundle rows', () => {
  it('declares the IM plane: core, markdown, host, commands, the connector and its platforms', () => {
    expect(rows().map(row => [row.id, row.name])).toEqual([
      ['im-http', '@deepseek-ai/cordis-plugin-http'],
      ['im-core', '@deepseek-ai/cordis-plugin-im-core'],
      ['im-markdown', '@deepseek-ai/cordis-plugin-im-markdown'],
      ['im', '@deepseek-ai/dsh-im'],
      ['im-session-commands', '@deepseek-ai/dsh-im-session-commands'],
      ['im-connector', '@deepseek-ai/dsh-im-connector'],
      ['im-connector-ui', '@deepseek-ai/dsh-client-ui-im-connector'],
      ['im-connector-lark', '@deepseek-ai/dsh-im-connector-lark'],
      ['im-connector-qq', '@deepseek-ai/dsh-im-connector-qq'],
    ])
  })

  it('inserts Host rows only, none of them gated by an inject of its own', () => {
    expect((patches() as PatchList[]).every(patch => patch.id === undefined && patch.insert !== undefined)).toBe(true)
    expect(rows().filter(row => row.inject !== undefined)).toEqual([])
  })

  it('reads no credentials or environment variables: bots are created at run time', () => {
    expect(rows().every(row => row.disabled === undefined)).toBe(true)
    expect(JSON.stringify(source(rows()))).not.toContain('process.env')
    for (const id of ['im-connector', 'im-connector-ui', 'im-connector-lark', 'im-connector-qq']) {
      expect(rows().find(row => row.id === id)?.config).toBeUndefined()
    }
  })

  it('leaves admission to the connector bots: the `im` row configures no rules', () => {
    expect(rows().find(row => row.id === 'im')?.config).toBeUndefined()
  })

  it('gives every platform request a transport deadline and isolates im-http to the IM plane', () => {
    expect(rows().find(row => row.id === 'im-http')?.config).toEqual({ timeout: 120000 })
    const isolated = rows().filter(row => row.isolate !== undefined).map(row => [row.id, row.isolate])
    expect(isolated).toEqual([
      ['im-http', { http: 'im' }],
      ['im-core', { http: 'im' }],
      ['im', { http: 'im' }],
      ['im-connector', { http: 'im' }],
      ['im-connector-lark', { http: 'im' }],
      ['im-connector-qq', { http: 'im' }],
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
  /** Platform ids registered with the connector. */
  platforms: string[]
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
 * Boot the bundle patch on a real Loader.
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
  const platforms: string[] = []
  const connector = { registerPlatform: (platform: { id: string }) => { platforms.push(platform.id); return () => {} } }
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
    ['@deepseek-ai/dsh-im', fake('im', [], (child) => { child.provide('im', im) })],
    ['@deepseek-ai/dsh-im-session-commands', fake('im-session-commands', ['im'])],
    ['@deepseek-ai/dsh-im-connector', fake('im-connector', ['im', 'satori'], (child) => {
      child.provide('imConnector', connector)
    })],
    ['@deepseek-ai/dsh-client-ui-im-connector', fake('im-connector-ui', ['imConnector', 'im'])],
    ...['lark', 'qq'].map(id => [`@deepseek-ai/dsh-im-connector-${id}`, fake(`im-connector-${id}`, ['imConnector'], (child) => {
      child.effect(() => connector.registerPlatform({ id }))
    })] as const),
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

  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href, patches: patches() } })
  await ctx.loader.await()

  return { ctx, applied, platforms }
}

/** Ids of the rows the Loader left unactivated (disabled rows are expected to be here). */
function inactive(ctx: Context): string[] {
  return [...ctx.loader.entries()]
    .filter(entry => entry.fiber === undefined)
    .map(entry => entry.options.id ?? '')
}

const RECOVERY_SETTLE_MS = 4_000

describe('IM bundle Loader composition', () => {
  it('boots every row and registers both platforms with the connector, running no bot', async () => {
    const booted = await boot()

    expect([...booted.applied].sort()).toEqual([
      'im',
      'im-connector',
      'im-connector-lark',
      'im-connector-qq',
      'im-connector-ui',
      'im-http',
      'im-session-commands',
    ])
    expect(inactive(booted.ctx)).toEqual([])
    expect(booted.platforms.sort()).toEqual(['lark', 'qq'])
    expect(booted.ctx.satori.bots).toEqual([])
    // `im-http` stays inside the isolated `im` realm so the root context has no `http` service and another plugin can
    // mount its own `http` without colliding.
    expect(booted.ctx.get('http')).toBeUndefined()
    await expect(booted.ctx.plugin(Http)).resolves.toBeDefined()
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

    const composition = { agentPreset: 'im', cwd: root, provider: 'mock', model: 'mock' }
    const cmdChatKey = ImChatKey('fake:bot', 'chat-cmd')
    const turnChatKey = ImChatKey('fake:bot', 'chat-turn')
    const cmdChat: ImChat = {
      key: cmdChatKey, bot: 'fake:bot', ref: { id: 'chat-cmd', type: 'group' }, source: ImSourceId('team'),
    }

    // Seed a pending `/clear` message and a persisted delivery intent before the Loader composes the IM rows.
    const seededStore = new ImStore(ctx, ImConfig({}))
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

    const dispatcherKey = sourceDispatcherKey('team')
    const dispatcherGen0 = sessionIdOf(dispatcherKey, 0)
    const turnKey = `conv:${turnChatKey}`
    const turnSessionId = sessionIdOf(turnKey, 0)
    const sessionsDomain = await ctx.storageDomain.open(imSessionsDomain)
    await sessionsDomain.table('sessions').put(dispatcherKey, {
      key: dispatcherKey,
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

    const connectorRows: string[] = []
    const modules = new Map<string, unknown>([
      ['@deepseek-ai/cordis-plugin-http', Http],
      ['@deepseek-ai/cordis-plugin-im-core', Satori],
      ['@deepseek-ai/cordis-plugin-im-markdown', Markdown],
      ['fixture:fake-adapter', {
        name: 'im-feishu',
        inject: ['satori'],
        apply: async (child: Context) => {
          imReadyAtAdapterConnect = child.get('im') !== undefined
          // Like a connector bot, the fixture provides its admission rule with its dispatcher before it connects.
          child.effect(() => child.im.sources.provide({ id: 'team', bot: 'fake:bot', writable: true, dispatch: composition }))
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
      ['@deepseek-ai/dsh-im', ImService],
      ['@deepseek-ai/dsh-im-session-commands', SessionCommands],
      // The connector rows run no bot here; the fixture row below stands in for a bot the connector would start.
      ...['im-connector', 'client-ui-im-connector', 'im-connector-lark', 'im-connector-qq'].map(id => [
        `@deepseek-ai/dsh-${id}`, { name: id, apply: () => { connectorRows.push(id) } },
      ] as const),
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
    // A platform adapter in the IM plane, gated on the IM host like a bot the connector starts.
    list[0]!.insert = [...list[0]!.insert ?? [], { id: 'im-feishu', name: 'fixture:fake-adapter', inject: ['im'], isolate: { http: 'im' } }]
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href, patches: list } })
    await ctx.loader.await()

    // `/clear` reached `session-commands` (advancing the bot's dispatcher session to generation 1 without invoking the model), and
    // the persisted turn recovered only after the IM tools (`im_send`, `im_read_file`) were registered.
    await vi.waitFor(() => {
      expect(ctx.im.sessions.get(dispatcherKey)?.generation).toBe(1)
      expect(model.requests).toHaveLength(1)
    }, { timeout: RECOVERY_SETTLE_MS })
    const agent = await ctx.im.sessions.agent(turnSessionId)
    await agent.whenIdle()
    expect(ctx.im.store.state(ImMessageKey('fake:bot', 'm-clear'))?.outcome).toEqual({
      kind: 'handled',
      by: 'session-commands',
      sessions: [dispatcherGen0],
    })
    expect(imReadyAtAdapterConnect).toBe(true)
    // The Loader reports a row it cannot import only in its log, so the bundle's connector rows are checked here.
    expect(connectorRows.sort()).toEqual(['client-ui-im-connector', 'im-connector', 'im-connector-lark', 'im-connector-qq'])
    await vi.waitFor(() => {
      expect(ctx.im.store.state(ImMessageKey('fake:bot', 'm-on-connect'))?.outcome?.kind).toBe('handled')
    }, { timeout: RECOVERY_SETTLE_MS })
    expect(model.requests).toHaveLength(1)
    const toolNames = (model.requests[0]?.tools ?? []).map(tool => tool.name)
    expect(toolNames).toContain('im_send')
    expect(toolNames).toContain('im_read_file')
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
