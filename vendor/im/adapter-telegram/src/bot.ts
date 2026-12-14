/**
 * The Telegram adapter shell: one MTProto client per configured account, the two modes, the stream drivers, intake,
 * button callbacks and file downloads.
 *
 * - `modes/text.ts` and `modes/rich.ts` implement {@link TelegramBot.modes}; `prepare.ts` {@link TelegramBot.upload};
 *   `send.ts` {@link TelegramBot.sendPayload}, {@link TelegramBot.editPayload} and {@link TelegramBot.deletePart};
 *   `stream.ts` {@link TelegramBot.streamDriver}; `decode.ts` the inbound sessions.
 * - Bot id is `telegram:<id>` for a bot and `telegram:user:<id>` for a user account, `platform` is `telegram`. Chat
 *   ids are Telegram's marked ids (`123` a user, `-123` a basic group, `-100123` a supergroup or channel).
 * - The session lives in `TelegramStorage` over the required `telegram-store` service (`MemoryStore` keeps it in
 *   memory only).
 *
 * Lifecycle: each `connect` owns one client and one abort controller. `disconnect` aborts a login in progress,
 * destroys the client (which saves the storage) and waits for the intake work it started. A failed login never marks
 * the bot online; a lost connection after login is reconnected by mtcute, and the bot reports `RECONNECT` meanwhile.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-telegram/bot
 */

import {
  Adapter, type ButtonAnswer, type ChatRef, createThreadChat, type InboundMessage, type MessageHandle, type MessageRef,
  type MessageStream, type Mode, parentChatOf, PlatformError, type PrepareContext, type ResolvedResource,
  type ResourceKind, type ResourceRef, type SendContext, type SentPart, type Session, Status, type StreamDriver,
  type StreamOptions, type Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-http'
import { type CallbackQuery, tl, type User } from '@mtcute/core'
import { BaseTelegramClient, TelegramClient } from '@mtcute/core/client.js'
import { readStringSession } from '@mtcute/core/utils.js'
import { decodeCallback } from './callback.ts'
import { accountId, Config, richEnabled, type TelegramConfig } from './config.ts'
import { buttonSession, decodeMessages, messageSession } from './decode.ts'
import { classify, isAuthRejected } from './errors.ts'
import { createRichMode } from './modes/rich.ts'
import type { TgPayload } from './modes/shared.ts'
import { createTextMode } from './modes/text.ts'
import { uploadResource } from './prepare.ts'
import { createNodePlatform, NodeCrypto, tcpTransport } from './runtime.ts'
import { deletePart, editPayload, parsePeerId, parseTopicId, peerOf, sendPayload } from './send.ts'
import { TelegramStorage } from './storage.ts'
import { createDraftDriver, createMessageEditDriver, disposeDraft, type DraftState } from './stream.ts'

/** Mode ids: a text message with entities, and a rich message of page blocks. */
export type TelegramModeId = 'text' | 'rich'

/** The adapter's modes. */
export interface TelegramModes extends Record<TelegramModeId, Mode<any>> {}

/** Bounds of the persisted peer cache and callback table. */
const STORAGE_LIMITS = { peers: 5000, callbacks: 5000 }

/** Most characters of a callback answer's notification. */
const TOAST_LIMIT = 200

/** Initial and maximum backoff for retryable login failures (network / server errors). */
const LOGIN_BACKOFF_INITIAL_MS = 1000
const LOGIN_BACKOFF_MAX_MS = 60_000

/** One connected run of the client. */
interface Run {
  controller: AbortController
  client: TelegramClient
  /** Settles once login has populated `selfId`/`username` (or ended on failure/abort), gating early updates. */
  loggedIn: Promise<void>
  markLoggedIn: () => void
  /** Intake of this run, in arrival order, starting after `loggedIn`. */
  intake: Promise<void>
  /** Callback answers in flight. */
  work: Set<Promise<unknown>>
  /** The login of this run. */
  ready: Promise<void>
}

/** Sleep for `ms`, rejecting immediately if `signal` aborts. */
function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * The user id a user session belongs to.
 *
 * @param session - an mtcute session string.
 * @returns the user id.
 * @throws Error when the session string carries no user (a session exported before login).
 */
function sessionUserId(session: string): number {
  const self = readStringSession(session).self
  if (!self) throw new Error('telegram: the session string carries no logged-in user; export it after login')
  return self.userId
}

/**
 * A Telegram account: a bot or a user.
 */
export class TelegramBot extends Adapter<TelegramConfig, TelegramModes> {
  /** The Schemastery schema, so the loader validates a YAML row before the adapter mounts. */
  static Config = Config

  /**
   * `telegram-store` is required: falling back to memory when the store starts late would log in again on every
   * restart, which the platform answers with a flood wait.
   */
  static override inject = ['satori', 'http', 'telegram-store']

  /** Session storage of this account. */
  readonly storage: TelegramStorage

  /** Username of the account, without `@`; empty until login. */
  username = ''

  /** Base backoff in milliseconds for retryable login failures (overridable in tests). */
  protected loginBackoffBaseMs = LOGIN_BACKOFF_INITIAL_MS

  private _modes?: TelegramModes
  private _draft?: StreamDriver
  private _edit?: StreamDriver
  private pendingDrafts: DraftState[] | undefined
  private run: Run | undefined

  constructor(ctx: Context, config: TelegramConfig) {
    const id = accountId(config.account, config.account.type === 'user' ? sessionUserId(config.account.session) : undefined)
    super(ctx, config, { id, platform: 'telegram' })
    this.storage = new TelegramStorage(ctx['telegram-store'], id, STORAGE_LIMITS)

    // Decode turns a file of a message into a `satori:` URL; this route downloads it from the data center that holds
    // it, refreshing an expired file reference from the message.
    this.defineInternalRoute('/file/:fileId', async (request) => {
      const fileId = decodeURIComponent(request.params.fileId)
      const chat = request.query.get('chat') ?? undefined
      const message = Number(request.query.get('message') ?? 0) || undefined
      const body = await this.download(fileId, chat, message, request.signal)
      const headers: Record<string, string> = {}
      const mime = request.query.get('mime')
      const name = request.query.get('name')
      if (mime) headers['content-type'] = mime
      if (name) headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(name)}`
      return new Response(body, { headers })
    })
  }

  /** The client of the current run. */
  get client(): TelegramClient {
    const client = this.run?.client
    if (!client) throw new PlatformError('fatal', `${this.id}: not connected`, { published: 'no' })
    return client
  }

  /** The two modes, built on first use. */
  override get modes(): TelegramModes {
    const buttons = this.config.account.type === 'bot'
    return (this._modes ??= { text: createTextMode({ buttons }), rich: createRichMode({ buttons }) })
  }

  /**
   * `text` first, then `rich` when rich messages are enabled: a plain reply goes out as an ordinary message, and
   * content with headings, lists or tables goes out as a rich message, which renders them. A stream opens in `rich`.
   */
  override get modeOrder(): readonly TelegramModeId[] {
    return richEnabled(this.config) ? ['text', 'rich'] : ['text']
  }

  /** A `file_id` belongs to the account, so one upload serves every chat. */
  override resourceScope(_target: Target, _kind: ResourceKind): string {
    return 'account'
  }

  override async upload(ref: ResourceRef, _scope: string, ctx: PrepareContext): Promise<ResolvedResource> {
    return await uploadResource(this, ref, ctx)
  }

  override async sendPayload(payload: unknown, target: Target, ctx: SendContext): Promise<SentPart> {
    return await sendPayload(this, payload as TgPayload, target, ctx)
  }

  override async editPayload(part: SentPart, payload: unknown, handle: MessageHandle): Promise<void> {
    await editPayload(this, part, payload as TgPayload, handle)
  }

  override async deletePart(part: SentPart, handle: MessageHandle): Promise<void> {
    await deletePart(this, part, handle)
  }

  override stream(target: Target, options?: StreamOptions): MessageStream {
    const drafts: DraftState[] = []
    this.pendingDrafts = drafts
    let stream: MessageStream
    try {
      stream = super.stream(target, options)
    } finally {
      this.pendingDrafts = undefined
    }
    // Guarantee every platform draft opened by this stream is disposed on every terminal path
    // (close, abort, send failure, or recall-and-resend).
    void stream.done.finally(() => {
      for (const state of drafts) disposeDraft(state)
    }).catch(() => {})
    return stream
  }

  /**
   * The draft driver for a bot's private chat (including a private-chat topic thread) with `stream.draft`, the edit
   * driver everywhere else.
   *
   * @param _mode - mode id; both modes stream through either driver.
   * @param target - the chat.
   * @returns the driver.
   */
  override streamDriver(_mode: string, target: Target): StreamDriver {
    if (this.config.account.type === 'bot' && this.config.stream.draft && parentChatOf(target.chat).type === 'direct') {
      const tracked = this.pendingDrafts
      if (tracked) return createDraftDriver(this, state => tracked.push(state))
      return (this._draft ??= createDraftDriver(this))
    }
    return (this._edit ??= createMessageEditDriver(this))
  }

  override classify(error: unknown): PlatformError {
    return classify(error)
  }

  /**
   * Derive a forum-topic child thread chat from a Telegram group chat and positive numeric topic id.
   *
   * @param parent - the enclosing group chat.
   * @param rootMessageId - positive decimal integer id of the forum topic's root message.
   * @param name - optional display name for the topic.
   * @returns the derived thread chat, or `undefined` when `parent` is not a valid Telegram group or `rootMessageId` is invalid.
   */
  override threadChat(parent: ChatRef, rootMessageId: string, name?: string): ChatRef | undefined {
    if (parent.type !== 'group' || parsePeerId(parent.id) === undefined) return undefined
    if (parseTopicId(rootMessageId) === undefined) return undefined
    return createThreadChat(parent, rootMessageId, name)
  }

  // -------------------------------------------------------------------------------------------------------------
  // Reads and reactions

  /**
   * Read one message of a chat.
   *
   * @param chat - the chat.
   * @param id - the message id.
   * @returns the decoded message.
   * @throws PlatformError `not-found` when the message does not exist or is not visible to this account.
   */
  override async getMessage(chat: ChatRef, id: string): Promise<InboundMessage> {
    const peer = peerOf({ chat })
    const [message] = await this.client.getMessages(peer, Number(id)).catch((error: unknown) => {
      throw classify(error)
    })
    const decoded = message ? decodeMessages(this, [message]) : undefined
    if (!decoded) throw new PlatformError('not-found', `${this.id}: message ${id} of ${chat.id} is not available`, { published: 'no' })
    return decoded
  }

  /**
   * Set this account's reaction on a message.
   *
   * @param message - the message.
   * @param emoji - a standard reaction emoji.
   */
  override async createReaction(message: MessageRef, emoji: string): Promise<void> {
    await this.client.sendReaction({ chatId: peerOf({ chat: message.chat }), message: Number(message.id), emoji })
  }

  /**
   * Remove this account's reaction from a message (an account has one reaction per message).
   *
   * @param message - the message.
   * @param _emoji - the reaction to remove.
   */
  override async deleteReaction(message: MessageRef, _emoji: string): Promise<void> {
    await this.client.sendReaction({ chatId: peerOf({ chat: message.chat }), message: Number(message.id), emoji: null })
  }

  /**
   * The `satori:` URL of a file of a message.
   *
   * @param fileId - the file's `file_id`.
   * @param query - the message it belongs to (for a file reference refresh) and the name and type to report.
   * @returns the URL.
   */
  fileUrl(fileId: string, query: { chat: string; message: number; name?: string; mime?: string }): string {
    const params: Record<string, string> = { chat: query.chat, message: String(query.message) }
    if (query.name) params.name = query.name
    if (query.mime) params.mime = query.mime
    return this.getInternalUrl(`/file/${encodeURIComponent(fileId)}`, params)
  }

  /**
   * Download a file as a stream. A file reference that expired is refreshed by reading the message again.
   *
   * @param fileId - the file.
   * @param chat - the chat of the message that carries it.
   * @param message - that message.
   * @param signal - cancellation.
   * @returns the file's bytes.
   */
  async download(fileId: string, chat: string | undefined, message: number | undefined, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const client = this.client
    const open = async (id: string) => {
      const iterator = client.downloadAsIterable(id, signal ? { abortSignal: signal } : {})
      const first = await iterator.next()
      return { iterator, first }
    }
    let opened: Awaited<ReturnType<typeof open>>
    try {
      opened = await open(fileId)
    } catch (error) {
      const expired = tl.RpcError.is(error) && /^FILE_REFERENCE_/.test(error.text)
      if (!expired || chat === undefined || message === undefined) throw classify(error)
      const fresh = await this.refreshFileId(chat, message, fileId)
      opened = await open(fresh)
    }
    const { iterator, first } = opened
    return new ReadableStream<Uint8Array>({
      start(controller) {
        if (first.done) controller.close()
        else controller.enqueue(first.value)
      },
      async pull(controller) {
        const next = await iterator.next()
        if (next.done) controller.close()
        else controller.enqueue(next.value)
      },
      async cancel() {
        await iterator.return?.()
      },
    })
  }

  /** The current `file_id` of the file that `stale` was, read from the message again. */
  private async refreshFileId(chat: string, message: number, stale: string): Promise<string> {
    const [fresh] = await this.client.getMessages(Number(chat), message)
    const media = fresh?.media
    const fileId = media && 'fileId' in media ? media.fileId : undefined
    if (!fileId) throw new PlatformError('not-found', `${this.id}: the file ${stale} is no longer attached to message ${message}`, { published: 'no' })
    return fileId
  }

  // -------------------------------------------------------------------------------------------------------------
  // Lifecycle

  /**
   * Start one run: the client is created and subscribed here, and the login proceeds in the background, so a flood
   * wait on login (which can last half an hour) never holds up the plugin's start. The bot stays `CONNECT` until the
   * login succeeds and goes offline, with the error, when it fails.
   */
  override async connect(): Promise<void> {
    const controller = new AbortController()
    const client = this.createClient()
    let markLoggedIn!: () => void
    const loggedIn = new Promise<void>((resolve) => {
      markLoggedIn = resolve
    })
    const run: Run = { controller, client, loggedIn, markLoggedIn, intake: loggedIn, work: new Set(), ready: Promise.resolve() }
    this.run = run
    this.subscribe(run)
    run.ready = this.establish(run).catch((error: unknown) => {
      this.ctx.logger.warn('telegram: unexpected error in login lifecycle of %s', this.id, error)
    })
  }

  /** Load the session, log in and go online; a failure ends the run and marks the bot offline. */
  private async establish(run: Run): Promise<void> {
    let me: User
    try {
      try {
        await this.storage.load()
        me = await this.loginPatiently(run)
      } catch (error) {
        if (run.controller.signal.aborted || this.run !== run) return
        this.run = undefined
        await run.client.destroy().catch((cause: unknown) => this.ctx.logger.debug('telegram: destroying a failed client', cause))
        this.ctx.logger.warn('telegram: login of %s failed: %s', this.id, error instanceof Error ? error.message : String(error))
        this.offline(error)
        return
      }
      if (run.controller.signal.aborted || this.run !== run) return
      this.selfId = String(me.id)
      this.username = me.username ?? ''
      this.user = { id: String(me.id), name: me.displayName, ...me.isBot ? { isBot: true } : {} }
      run.markLoggedIn()
      this.online()
    } finally {
      run.markLoggedIn()
    }
  }

  override async disconnect(): Promise<void> {
    const run = this.run
    if (!run) return
    this.run = undefined
    run.controller.abort(new Error('telegram: disconnected'))
    try {
      await run.ready
      await run.client.destroy()
    } finally {
      await run.intake
      await Promise.allSettled([...run.work])
      await this.storage.flush().catch((error: unknown) => this.ctx.logger.warn('telegram: saving the session failed', error))
    }
  }

  /** A client for one run (tests substitute a fake client here). */
  protected createClient(): TelegramClient {
    const base = new BaseTelegramClient({
      apiId: this.config.apiId,
      apiHash: this.config.apiHash,
      storage: this.storage,
      crypto: new NodeCrypto(),
      transport: tcpTransport,
      platform: createNodePlatform(this.ctx.logger),
      testMode: this.config.testMode,
      updates: { catchUp: true },
    })
    return new TelegramClient({ client: base, updates: { messageGroupingInterval: this.config.messageGroupingMs } })
  }

  /**
   * {@link login}, waiting out every flood wait and backing off on transient retryable errors (network, timeouts, 5xx)
   * until the login succeeds or `disconnect` aborts the wait.
   */
  private async loginPatiently(run: Run): Promise<User> {
    const signal = run.controller.signal
    let retries = 0
    for (;;) {
      try {
        return await this.login(run)
      } catch (error) {
        const classified = classify(error)
        if ((classified.kind !== 'rate-limit' && classified.kind !== 'retryable') || signal.aborted) throw error
        let wait: number
        if (classified.kind === 'rate-limit') {
          retries = 0
          wait = classified.retryAfterMs ?? 1000
          this.ctx.logger.warn('telegram: login of %s is rate limited, retrying in %d s', this.id, Math.ceil(wait / 1000))
        } else {
          wait = Math.min(this.loginBackoffBaseMs * (2 ** retries), LOGIN_BACKOFF_MAX_MS)
          retries += 1
          this.ctx.logger.warn('telegram: login of %s failed transiently (%s), retrying in %d ms', this.id, classified.message, wait)
        }
        await waitAbortable(wait, signal)
      }
    }
  }

  /**
   * Log in with the stored grant, else with the configured credentials. A stored grant the platform explicitly refuses
   * is dropped (with a fresh client so no old connection retains the rejected key) and the configured credentials are
   * used instead.
   */
  private async login(run: Run): Promise<User> {
    const signal = run.controller.signal
    const account = this.config.account
    const credentials = account.type === 'bot' ? { botToken: account.token } : { session: account.session }
    try {
      return await run.client.start({ ...credentials, abortSignal: signal })
    } catch (error) {
      // Only an explicit platform rejection of the stored authorization clears it; network, storage, config,
      // flood-wait, or unexpected errors must keep the stored grant intact.
      if (!this.storage.authorized || signal.aborted || !isAuthRejected(error)) throw error
      this.ctx.logger.warn('telegram: the stored session of %s was refused (%s), logging in again', this.id, error instanceof Error ? error.message : String(error))
      const previous = run.client
      await previous.destroy().catch((cause: unknown) => this.ctx.logger.debug('telegram: destroying client after refused session', cause))
      await this.storage.reset()
      if (signal.aborted) throw signal.reason
      const next = this.createClient()
      run.client = next
      if (next !== previous) this.subscribe(run)
      return await run.client.start({ ...credentials, ...account.type === 'user' ? { sessionForce: true } : {}, abortSignal: signal })
    }
  }

  /** Route the client's updates of one run into intake. */
  private subscribe(run: Run) {
    const { client } = run
    const enqueue = (decode: () => Session | undefined) => {
      run.intake = run.intake.then(async () => {
        if (run.controller.signal.aborted || this.run !== run || !this.selfId) return
        const session = this.safely(decode)
        if (session) await this.receive(session)
      }).catch((error: unknown) => {
        this.ctx.logger.warn('telegram: intake failed', error)
      })
    }
    client.onNewMessage.add(message => enqueue(() => messageSession(this, [message])))
    client.onMessageGroup.add(messages => enqueue(() => messageSession(this, messages)))
    client.onCallbackQuery.add((query) => {
      const work = this.answerCallback(run, query).catch((error: unknown) => this.ctx.logger.warn('telegram: callback query failed', error))
      run.work.add(work)
      void work.finally(() => run.work.delete(work))
    })
    client.onConnectionState.add((state) => {
      if (this.run !== run || !this.selfId) return
      if (state === 'connected') this.online()
      else if (state === 'offline' || state === 'connecting') this.status = Status.RECONNECT
    })
    client.onError.add((error) => {
      this.ctx.logger.warn('telegram: client error', error)
    })
  }

  /** Decode without letting a decoder fault stop the client. */
  private safely<T>(decode: () => T): T | undefined {
    try {
      return decode()
    } catch (error) {
      this.ctx.logger.warn('telegram: could not decode an update', error)
      return undefined
    }
  }

  /**
   * One callback query: decode the button, hand the click to intake with `respond` / `defer` attached, and answer
   * the query exactly once — with the listener's toast, else an empty answer when intake settles or
   * `callbackAnswerMs` elapses, whichever comes first.
   */
  private async answerCallback(run: Run, query: CallbackQuery): Promise<void> {
    await run.loggedIn
    const signal = run.controller.signal
    if (signal.aborted || this.run !== run || !this.selfId) return
    let answered = false
    const onAbort = () => {
      answered = true
      clearTimeout(timer)
    }
    const answer = async (params: { text?: string; alert?: boolean }) => {
      if (answered) return
      answered = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      if (signal.aborted) return
      await run.client.answerCallbackQuery(query.id, params).catch((error: unknown) => {
        this.ctx.logger.warn('telegram: answering callback query failed', error)
      })
    }
    const timer = setTimeout(() => void answer({}), this.config.callbackAnswerMs)
    signal.addEventListener('abort', onAbort, { once: true })
    let deferred = false
    try {
      const decoded = decodeCallback(query.dataStr ?? '')
      const target = decoded.kind === 'plain' ? decoded : this.storage.callback(decoded.key)
      if (!target) {
        this.ctx.logger.warn('telegram: callback data %s names no known button', query.dataStr)
        return
      }
      const session = buttonSession(this, query, target)
      const button = session.button!
      button.respond = async (reply: ButtonAnswer) => answer(toastOf(reply))
      button.defer = () => {
        deferred = true
      }
      await this.receive(session)
    } finally {
      if (!deferred) await answer({})
    }
  }
}

/** The callback answer of a button answer: the toast text, as an alert for warnings and errors. */
function toastOf(reply: ButtonAnswer): { text?: string; alert?: boolean } {
  const toast = reply.toast
  if (!toast) return {}
  return { text: toast.content.slice(0, TOAST_LIMIT), ...toast.type === 'warning' || toast.type === 'error' ? { alert: true } : {} }
}
