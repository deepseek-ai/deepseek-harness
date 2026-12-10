/** Offline mount of the Telegram adapter over a recording fake of the mtcute client. */
import { afterEach } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori, type Target } from '@deepseek-ai/cordis-plugin-im-core'
import * as Markdown from '@deepseek-ai/cordis-plugin-im-markdown'
import TelegramBot, { Config, MemoryTelegramStore, type TelegramConfig, type TelegramStore } from '@deepseek-ai/cordis-plugin-im-adapter-telegram'
import { Long, type tl } from '@mtcute/core'
import { writeStringSession } from '@mtcute/core/utils.js'

/** One recorded client call. */
export interface Call {
  method: string
  args: unknown[]
}

/** A minimal emitter with mtcute's `add` / `remove` / `emit`. */
export class Emitter<T> {
  readonly listeners = new Set<(value: T) => void>()
  add(listener: (value: T) => void) {
    this.listeners.add(listener)
  }

  remove(listener: (value: T) => void) {
    this.listeners.delete(listener)
  }

  emit(value: T) {
    for (const listener of this.listeners) listener(value)
  }
}

/** A sent message as the fake returns it. */
export function sentMessage(id: number) {
  return { id, date: new Date(1_700_000_000_000 + id) }
}

/** Recording fake of the mtcute `TelegramClient` surface the adapter uses. */
export class FakeClient {
  readonly calls: Call[] = []
  readonly onNewMessage = new Emitter<unknown>()
  readonly onMessageGroup = new Emitter<unknown[]>()
  readonly onCallbackQuery = new Emitter<unknown>()
  readonly onConnectionState = new Emitter<string>()
  readonly onError = new Emitter<unknown>()
  /** Next message id the fake hands out. */
  nextId = 100
  /** Failures to throw, by method, consumed in order. */
  readonly failures = new Map<string, unknown[]>()
  /** The login result; a function may throw. */
  login: () => unknown = () => ({ id: 9073250651, username: 'satori_tg_test_bot', displayName: 'Test bot', isBot: true })
  /** What `getMessages` answers. */
  messages: unknown[] = []
  /** What `downloadAsIterable` yields per file id. */
  files = new Map<string, Uint8Array[]>()
  destroyed = false

  private record(method: string, args: unknown[]) {
    this.calls.push({ method, args: structuredClone(args.map(arg => toPlain(arg))) })
    const queue = this.failures.get(method)
    const failure = queue?.shift()
    if (failure !== undefined) throw failure
  }

  /** Calls of one method. */
  of(method: string): Call[] {
    return this.calls.filter(call => call.method === method)
  }

  async start(params: unknown) {
    this.record('start', [params])
    return this.login()
  }

  async destroy() {
    this.destroyed = true
  }

  async sendText(...args: unknown[]) {
    this.record('sendText', args)
    return sentMessage(this.nextId++)
  }

  async sendMedia(...args: unknown[]) {
    this.record('sendMedia', args)
    return sentMessage(this.nextId++)
  }

  async sendMediaGroup(...args: unknown[]) {
    this.record('sendMediaGroup', args)
    const items = args[1] as unknown[]
    return items.map(() => sentMessage(this.nextId++))
  }

  async sendRichMessage(...args: unknown[]) {
    this.record('sendRichMessage', args)
    return sentMessage(this.nextId++)
  }

  async editMessage(...args: unknown[]) {
    this.record('editMessage', args)
    return sentMessage(0)
  }

  async deleteMessagesById(...args: unknown[]) {
    this.record('deleteMessagesById', args)
  }

  async uploadMedia(...args: unknown[]) {
    this.record('uploadMedia', args)
    const media = args[0] as { type: string; fileName?: string }
    return { fileId: `fid:${media.type}:${media.fileName ?? 'unnamed'}` }
  }

  async answerCallbackQuery(...args: unknown[]) {
    this.record('answerCallbackQuery', args)
  }

  async sendReaction(...args: unknown[]) {
    this.record('sendReaction', args)
    return null
  }

  async getMessages(...args: unknown[]) {
    this.record('getMessages', args)
    return this.messages
  }

  /** Drafts opened, with the states sent into each. */
  readonly drafts: { kind: 'text' | 'rich'; randomId: Long; states: unknown[]; disposed: boolean; controller: AbortController }[] = []

  async createStreamingDraft(...args: unknown[]) {
    this.record('createStreamingDraft', args)
    return this.draft('text', args[1] as { canStop?: boolean } | undefined)
  }

  async createRichStreamingDraft(...args: unknown[]) {
    this.record('createRichStreamingDraft', args)
    return this.draft('rich', args[1] as { canStop?: boolean } | undefined)
  }

  private draft(kind: 'text' | 'rich', params?: { canStop?: boolean }) {
    const entry = { kind, randomId: Long.fromNumber(4242 + this.drafts.length), states: [] as unknown[], disposed: false, controller: new AbortController() }
    this.drafts.push(entry)
    return {
      randomId: entry.randomId,
      ...params?.canStop ? { signal: entry.controller.signal } : {},
      send: async (state: unknown) => {
        this.record('draft.send', [kind, state])
        entry.states.push(toPlain(state))
      },
      dispose: () => {
        entry.disposed = true
      },
    }
  }

  downloadAsIterable(fileId: string): AsyncIterableIterator<Uint8Array> {
    this.calls.push({ method: 'downloadAsIterable', args: [fileId] })
    const queue = this.failures.get('downloadAsIterable')
    const failure = queue?.shift()
    const chunks = this.files.get(fileId) ?? []
    let index = 0
    return {
      next: async () => {
        if (failure !== undefined) throw failure
        return index < chunks.length ? { done: false as const, value: chunks[index++]! } : { done: true as const, value: undefined }
      },
      return: async () => ({ done: true as const, value: undefined }),
      [Symbol.asyncIterator]() {
        return this
      },
    }
  }
}

/** A JSON-safe view of a value: `Long` as its decimal string, byte arrays as text. */
export function toPlain(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value
  if (Long.isLong(value)) return `long:${value.toString()}`
  if (value instanceof Uint8Array) return `bytes:${new TextDecoder().decode(value)}`
  if (value instanceof Date) return value.toISOString()
  if (value instanceof AbortSignal) return '[signal]'
  if (Array.isArray(value)) return value.map(toPlain)
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item === 'function') continue
    out[key] = toPlain(item)
  }
  return out
}

/** The adapter with its client replaced by a {@link FakeClient}. */
export class OfflineBot extends TelegramBot {
  fake = new FakeClient()
  protected override loginBackoffBaseMs = 5

  protected override createClient(): never {
    return this.fake as never
  }
}

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

export const TOKEN = '9073250651:fake-secret-for-offline-tests'
export const TEST_API_ID = 123456
export const TEST_API_HASH = 'test-api-hash'

/** A duck-typed mtcute `Message`. */
export function message(fields: {
  id?: number
  text?: string
  entities?: tl.TypeMessageEntity[]
  chat?: { type: 'user' | 'chat'; id: number; displayName: string }
  sender?: { type: 'user'; id: number; displayName: string; isBot?: boolean }
  media?: unknown
  isMention?: boolean
  isOutgoing?: boolean
  isService?: boolean
  reply?: { id: number; sender?: unknown; threadId?: number }
  topic?: boolean
}) {
  return {
    id: fields.id ?? 1,
    text: fields.text ?? '',
    textWithEntities: { text: fields.text ?? '', entities: fields.entities ?? [] },
    chat: fields.chat ?? { type: 'user', id: 5192080494, displayName: 'Ann' },
    sender: fields.sender ?? { type: 'user', id: 5192080494, displayName: 'Ann' },
    media: fields.media ?? null,
    isMention: fields.isMention ?? false,
    isOutgoing: fields.isOutgoing ?? false,
    isService: fields.isService ?? false,
    isTopicMessage: fields.topic ?? false,
    replyToMessage: fields.reply ? { id: fields.reply.id, sender: fields.reply.sender ?? null, threadId: fields.reply.threadId ?? null } : null,
    date: new Date(1_700_000_000_000),
  }
}

/**
 * Mount the adapter offline and wait for its fake login.
 *
 * @param input - configuration overrides.
 * @param options - the store to use, and whether to wait for the login.
 * @returns the bot and its context.
 */
export async function mountTelegram(input: Partial<TelegramConfig> = {}, options: { store?: TelegramStore; online?: boolean; prepare?: (bot: OfflineBot) => void } = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  await ctx.plugin(Markdown)
  ctx.on('http/fetch', (url, _init, _config, next) => {
    if (url.protocol === 'satori:') return next()
    throw new Error(`unexpected network request: ${url.href}`)
  })
  ctx.provide('telegram-store', options.store ?? new MemoryTelegramStore())
  const config = Config({ apiId: TEST_API_ID, apiHash: TEST_API_HASH, account: { type: 'bot', token: TOKEN }, ...input } as TelegramConfig)
  const Bot = class extends OfflineBot {}
  if (options.prepare) {
    const prepare = options.prepare
    const original = Bot.prototype.connect
    Bot.prototype.connect = async function (this: OfflineBot) {
      prepare(this)
      return original.call(this)
    }
  }
  await ctx.plugin(Bot, config)
  const bot = ctx.bots[0] as OfflineBot
  if (options.online !== false) await until(() => bot.status === 1 || bot.error !== undefined)
  return { ctx, bot }
}

/** Resolve once `predicate` holds (polling every tick, up to 2 s). */
export async function until(predicate: () => boolean, ms = 2000) {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > ms) throw new Error('condition not reached')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

export const direct: Target = { chat: { id: '5192080494', type: 'direct' } }
export const group: Target = { chat: { id: '-5308013400', type: 'group' } }

/** A small valid `data:` image source (the fake upload never decodes it). */
export const image = 'data:image/png;base64,iVBORw0KGgo='

/** A session string of a logged-in user account (user id 777). */
export function userSession(): string {
  return writeStringSession({
    version: 3,
    primaryDcs: { main: { id: 2, ipAddress: '149.154.167.51', port: 443 }, media: { id: 2, ipAddress: '149.154.167.51', port: 443 } },
    self: { userId: 777, isBot: false, isPremium: false, usernames: [] },
    authKey: new Uint8Array(256),
  })
}
