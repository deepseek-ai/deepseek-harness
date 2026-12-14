/**
 * Outbound publication (`ctx.im.send` / `ctx.im.sendMarkdown` / `ctx.im.stream`): active source admission
 * verification, durable receipts keyed by `operationId`, two-stage outbound waterfalls (`im/send-markdown` and
 * `im/publish`), real platform-limit overflow fitting (`fitLimit`), and own-message attribution.
 *
 * Contract:
 * - **Attribution.** `options.session` is pure message attribution (stored on the receipt, reported by `sessionOf`,
 *   and used for interaction routing). Access control for session tools and output renderers lives in
 *   `ctx.im.resolveChat` (`im/resolve-chat`); the low-level sender never rejects based on session bindings.
 * - **Target.** `target()` resolves the chat ref of an admitted chat, re-verifies that an active source currently
 *   admits `(bot, ref)` (else `ImError('access')`), and attaches the quoted message's adapter referrer (if any).
 *   `quote` becomes the content's `<quote id>` envelope element, allowing either a message stored in the target chat
 *   or, for a thread chat, the parent chat's root message. An explicit `options.referrer` replaces the one a quote
 *   would supply; it carries no grant of its own and is not part of a receipt's digest.
 * - **Receipts.** A publication with `options.operationId` checks replay/conflict and records `pending` *before*
 *   running `im/send-markdown` or `im/publish`, then records the observed outcome after dispatch: `confirmed`, `failed`
 *   (including listener drops when nothing remains published or recall succeeded, platform refusals with
 *   `published === 'no'`, `StrictRenderError`, or recalled streams), `partial` (`PartialSendError` or a stream whose
 *   handle still sits in the chat after a later failure or an unrecalled listener drop, with `dropped: true`) or
 *   `uncertain`. Replaying one operation id returns the recorded outcome without re-running either waterfall.
 * - **Stage 1 (`im/send-markdown`).** `sendMarkdown()` runs the pre-parse around-waterfall over raw GFM text;
 *   listeners may rewrite `context.text`, intercept/drop without calling `next()`, or observe the real `ImSendResult`
 *   after `await next()`. Innermost `next()` parses markdown via `parseMarkdown` and enters Stage 2.
 * - **Stage 2 (`im/publish`).** `send()`, `sendMarkdown()`, and `stream()` (`update` + `close`) all flow through
 *   `expandMarkdown()` (guaranteeing zero `<markdown>` nodes in the element tree) and the `im/publish` around-waterfall.
 *   Listeners may transform `context.content`, toggle `context.directives`, drop frames, schedule `stream.refresh()`,
 *   register `stream.onAbort()` cleanups, or observe real `ImSendResult` (with `handle`) after `await next()`.
 * - **Overflow fitting (`fitLimit`).** Only when `options.fitLimit === true` and `vendor/im` rejects with an
 *   unpublished limit error (`PlatformError('limit', published: 'no')` or `StreamLimitError`), `fitElementTree()` trims
 *   the tree verified offline via `bot.render()` and retries once, returning the real handle to `im/publish` post-hooks.
 */
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import {
  h, isElement, PartialSendError, PlatformError, splitDirectives, StreamAbortError, StreamLimitError,
  StrictRenderError, type Bot, type ChatRef, type ContentDirectives, type Element, type Fragment, type MessageHandle,
  type MessageStream, type SendOptions, type SendResult, type StreamOptions, type Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'
import {
  ImChatKey, ImMessageKey, splitKey, type ImChat, type ImConfig, type ImExpandedContent, type ImMessage,
  type ImMessageStream, type ImPublishContext, type ImPublishResult, type ImSendMarkdownContext, type ImSendOptions,
  type ImSendResult, type ImSourceConfig, type ImStreamFrameOptions,
} from './api.ts'
import { ImError } from './error.ts'
import { applyDirectives, fitElementTree, isUnpublishedLimitError } from './fit.ts'
import { isQuotedInChat } from './intake.ts'
import { expandMarkdown, parseMarkdown } from './markdown.ts'
import { runKeyed, WriteQueue } from './serial.ts'
import { storedChatKey, storedMessageKey, storedSessionId } from './state.ts'
import type { ImStore } from './store.ts'

/** What the sender writes through and re-checks admission against: the message store and active admission rules. */
export interface ImSenderDeps {
  store: ImStore
  /** First currently provided source admitting `(bot, ref)`, or undefined when no active rule admits the chat. */
  admittingSource: (bot: string, ref: ChatRef) => ImSourceConfig | undefined
  /**
   * The own message one publication is being stored as. The core announces a publication on its `send` event and does
   * not await the listener that stores it, so without this the receipt raced the store and lost `message` and `seq`.
   */
  announced?: (key: ImMessageKey) => Promise<ImMessage | undefined>
  /** Fallback announcement hook used during teardown once Cordis has unregistered the plugin-scoped `send` listener. */
  onResult?: (bot: Bot, result: SendResult) => void
}

/** One durable receipt, keyed by the operation id of one publication. */
export interface StoredReceipt {
  /** Chat the publication went to. */
  chat: ImChatKey
  /** Session that asked for it (button attribution); absent when core code sent without a session. */
  session?: SessionId
  /** `sha256` of the request: one operation id may never describe two different publications. */
  digest: string
  status: 'pending' | 'confirmed' | 'failed' | 'uncertain' | 'partial'
  /** First platform message of the publication, once the platform answered (partial sends included). */
  message?: ImMessageKey
  /** Why the publication failed, is partial, or is uncertain. */
  error?: string
  createdAt: number
}

const receiptSchema = z.looseObject({
  chat: storedChatKey,
  session: z.exactOptional(storedSessionId),
  digest: z.string(),
  status: z.enum(['pending', 'confirmed', 'failed', 'uncertain', 'partial']),
  message: z.exactOptional(storedMessageKey),
  error: z.exactOptional(z.string()),
  createdAt: z.number(),
})

/** The `im_receipts` storage domain: one record per operation id. */
export const imReceiptsDomain = defineDomain({
  name: 'im_receipts',
  version: 1,
  tables: {
    receipts: domainTable<string, StoredReceipt>(receiptSchema),
  },
})

/** The `im_receipts` domain type: one stored receipt per operation id, reopened by `start` to replay outcomes. */
export type ImReceiptsDomain = Domain<typeof imReceiptsDomain>

/** Stand-in outcome of a dispatch that never recorded one (crash, or a write that failed). */
const UNKNOWN_OUTCOME = 'A previous dispatch of this operation has no durable receipt; inspect the chat and send '
  + 'again intentionally if it did not arrive.'

/** Outcome of a publication whose caller cancelled it before anything reached the platform. */
const CANCELLED = 'The publication was cancelled before dispatch; no message was sent.'

/** Why the platform says nothing was published. */
const REFUSED = 'The chat platform refused the publication: '

/** Deadline passed (or cancellation after dispatch): the message may or may not have reached the chat. */
const TIMEOUT = 'The IM publication did not finish in time; the message may or may not have reached the chat.'

/** Resolved admission target carried through Stage 1 and Stage 2 publication pipelines. */
interface ResolvedTarget {
  readonly bot: Bot
  readonly chat: ImChatKey
  readonly chatInfo: ImChat
  readonly target: Target
  readonly quoteId: string | undefined
}

/**
 * Outbound sender of one IM host.
 *
 * Every write goes through one chain, so a receipt's pending record always precedes its dispatch and its outcome
 * record follows it without interleaving with another operation's writes. Dispatches of *one* operation id are
 * serialized on a per-operation chain; different operations run concurrently.
 */
export class ImSender {
  /** Open domain; set by {@link start}. */
  private domain: ImReceiptsDomain | undefined
  private readonly receipts = new Map<string, StoredReceipt>()
  /** Own message → session and admitted chat whose send or stream produced it (button attribution). */
  private readonly attribution = new Map<ImMessageKey, { session: SessionId; chat: ImChatKey }>()
  /** Per-operation dispatch chain (see {@link serial}). */
  private readonly chains = new Map<string, Promise<unknown>>()
  /** In-flight un-receipted sends awaited by {@link dispose}. */
  private readonly inflight = new Set<Promise<unknown>>()
  /** In-flight stream receipt settlement tasks awaited by {@link dispose}. */
  private readonly settlements = new Set<Promise<void>>()
  /** Open streams; aborted on {@link dispose} so settlements cannot hang forever. */
  private readonly openStreams = new Set<ImMessageStream>()
  /** The receipt write chain. */
  private readonly writes = new WriteQueue()

  constructor(readonly ctx: Context, readonly config: ImConfig, readonly deps: ImSenderDeps) {}

  /** Open the receipts domain and load what earlier processes recorded. */
  async start(): Promise<void> {
    const domain = await this.ctx.storageDomain.open(imReceiptsDomain)
    this.domain = domain
    for (const [id, receipt] of domain.table('receipts').entries()) this.index(id, receipt)
  }

  /** Finish the dispatches in flight and close the domain. */
  async dispose(): Promise<void> {
    await Promise.allSettled([...this.chains.values(), ...this.inflight])
    await Promise.allSettled([...this.openStreams].map(stream => stream.abort({ reason: 'IM sender disposed' })))
    await Promise.allSettled([...this.settlements])
    await this.writes.drain()
    const domain = this.domain
    this.domain = undefined
    this.receipts.clear()
    this.attribution.clear()
    await domain?.close()
  }

  /**
   * Publish one element-tree message through `expandMarkdown` and the `im/publish` around-waterfall.
   * @param chat - admitted chat key.
   * @param content - content fragment; expanded to zero `<markdown>` nodes before `im/publish`.
   * @param options - send options; `operationId` makes the publication durable and idempotent.
   * @returns the durable outcome; `uncertain` and `partial` must be checked in the chat before sending again.
   */
  send(chat: ImChatKey, content: Fragment, options: ImSendOptions = {}): Promise<ImSendResult> {
    return this.sendNow(chat, content, options)
  }

  /**
   * Publish GFM markdown through the `im/send-markdown` pre-parse around-waterfall, then `parseMarkdown` and
   * `im/publish`.
   * @param chat - admitted chat key.
   * @param text - raw GFM markdown text.
   * @param options - send options; `operationId` digests the original raw `text` + `quote` before `im/send-markdown`.
   * @returns the durable outcome; `uncertain` and `partial` must be checked in the chat before sending again.
   */
  sendMarkdown(chat: ImChatKey, text: string, options: ImSendOptions = {}): Promise<ImSendResult> {
    return this.sendMarkdownNow(chat, text, options)
  }

  /** The body of {@link send}, async so every refusal is a rejection rather than a synchronous throw. */
  private async sendNow(chat: ImChatKey, content: Fragment, options: ImSendOptions): Promise<ImSendResult> {
    const { target, chatInfo } = this.resolveAdmitted(chat, options)
    const quoteId = this.quoteId(chat, options.quote)
    const digest = options.operationId === undefined ? '' : fingerprint(withQuote(content, quoteId), options)
    return await this.publishWithReceipt(chat, options, digest, bot =>
      this.publishSingle({ bot, chat, chatInfo, target, quoteId }, content, options))
  }

  /** The body of {@link sendMarkdown}, async so every refusal is a rejection rather than a synchronous throw. */
  private async sendMarkdownNow(chat: ImChatKey, text: string, options: ImSendOptions): Promise<ImSendResult> {
    const { target, chatInfo } = this.resolveAdmitted(chat, options)
    const quoteId = this.quoteId(chat, options.quote)
    const digest = options.operationId === undefined ? '' : fingerprint(withQuote(h.markdown(text), quoteId), options)
    return await this.publishWithReceipt(chat, options, digest, bot =>
      this.runSendMarkdown({ bot, chat, chatInfo, target, quoteId }, text, options))
  }

  /**
   * Open a streamed message whose intermediate `update` frames and final `close` flow through `expandMarkdown` and
   * the `im/publish` around-waterfall.
   *
   * A stream cannot be replayed: an `operationId` that already opened one is a `conflict`, whatever its content.
   * @param chat - admitted chat key.
   * @param options - send and stream options; `operationId` records a durable receipt for the publication.
   * @returns the stream wrapper, already gated on admission and receipt reservation.
   */
  async stream(chat: ImChatKey, options: ImSendOptions & StreamOptions = {}): Promise<ImMessageStream> {
    const { target, chatInfo } = this.resolveAdmitted(chat, options)
    const bot = this.botOf(chat)
    const quoteId = this.quoteId(chat, options.quote)
    const resolved: ResolvedTarget = { bot, chat, chatInfo, target, quoteId }
    const id = options.operationId
    if (id === undefined) {
      const { underlying, attributedKeys } = this.openStream(bot, target, chat, options)
      const stream = this.createStream(resolved, underlying, options, attributedKeys, (_outcome, error) => {
        this.openStreams.delete(stream)
        if (error !== undefined) {
          this.ctx.logger.warn('IM stream to %s failed: %s', chat, messageOf(error))
        }
      })
      this.openStreams.add(stream)
      return stream
    }
    return await this.serial(id, async () => {
      const previous = this.receipts.get(id)
      if (previous !== undefined) {
        throw new ImError('conflict', `IM operation ${id} already opened a stream (${previous.status}).`)
      }
      const pending: StoredReceipt = {
        chat,
        ...options.session === undefined ? {} : { session: options.session },
        digest: fingerprint(undefined, options),
        status: 'pending',
        createdAt: Date.now(),
      }
      await this.reservePending(id, pending)
      // The platform stream is opened only once its pending receipt holds a reserved slot: a refusal (a conflict, a
      // full store) never opens a platform stream, and a synchronous open failure settles that receipt.
      let underlying: MessageStream
      let attributedKeys: Set<ImMessageKey>
      try {
        ({ underlying, attributedKeys } = this.openStream(
          bot, target, chat, { ...options, idempotencyKey: options.idempotencyKey ?? id },
        ))
      } catch (error) {
        await this.settle(id, pending, { status: 'failed', error: messageOf(error) })
        throw error
      }
      const stream = this.createStream(resolved, underlying, options, attributedKeys, (outcome, error) => {
        if (error !== undefined) {
          this.ctx.logger.warn('IM stream to %s failed: %s', chat, messageOf(error))
        }
        const settlement = this.settle(id, pending, outcome)
          .catch((saveError: unknown) => {
            this.ctx.logger.error('IM stream receipt %s could not be saved; inspect the chat: %s', id, saveError)
          })
          .finally(() => {
            this.openStreams.delete(stream)
            this.settlements.delete(settlement)
          })
        this.settlements.add(settlement)
      })
      this.openStreams.add(stream)
      return stream
    })
  }

  /** Open a platform stream, attributing a resumed or newly opened handle to `options.session` right away. */
  private openStream(
    bot: Bot, target: Target, chat: ImChatKey, options: ImSendOptions & StreamOptions,
  ): { underlying: MessageStream; attributedKeys: Set<ImMessageKey> } {
    const attributedKeys = new Set<ImMessageKey>()
    const record = (handle: MessageHandle): void => {
      const key = this.attribute(handle, chat, options.session)
      if (key !== undefined) attributedKeys.add(key)
    }
    const streamOptions: ImSendOptions & StreamOptions = options.session === undefined
      ? options
      : {
        ...options,
        onOpen: (handle) => {
          record(handle)
          return options.onOpen?.(handle)
        },
      }
    const underlying = bot.stream(target, streamOptions)
    if (underlying.handle !== undefined) record(underlying.handle)
    return { underlying, attributedKeys }
  }
  /** Track an un-receipted dispatch so {@link dispose} drains it before tearing down. */
  private track<T>(work: Promise<T>): Promise<T> {
    const tracked = work.finally(() => { this.inflight.delete(tracked) })
    this.inflight.add(tracked)
    return tracked
  }

  /**
   * Core target of one publication: the chat ref of an admitted chat (re-verifying that an active rule admits
   * `(bot, ref)`) and — when the publication answers a stored message of this chat (or the parent root message of a
   * thread chat) — that message's adapter referrer (see {@link referrerOf}).
   * @param chat - chat key.
   * @param options - `quote` and `referrer`; a `quote` is applied to the content (see {@link send}), an explicit
   *   `referrer` replaces the quote's.
   * @returns the target handed to `bot.send` / `bot.stream`.
   * @throws ImError `access` when `chat` was never admitted, or no active rule admits `(bot, ref)`.
   */
  target(chat: ImChatKey, options: Pick<ImSendOptions, 'quote' | 'referrer'> = {}): Target {
    return this.resolveAdmitted(chat, options).target
  }

  /** Resolve both the platform {@link Target} and the stored {@link ImChat} while enforcing active admission. */
  private resolveAdmitted(
    chat: ImChatKey,
    options: Pick<ImSendOptions, 'quote' | 'referrer'>,
  ): { target: Target; chatInfo: ImChat } {
    const known = this.deps.store.chat(chat)
    if (known === undefined) throw new ImError('access', `Chat ${chat} is not admitted to IM.`)
    if (this.deps.admittingSource(known.bot, known.ref) === undefined) {
      throw new ImError('access', `Chat ${chat} is no longer admitted to IM.`)
    }
    // An explicit referrer names the event being answered; it wins over the one a quote would supply.
    const referrer = options.referrer !== undefined ? options.referrer : this.referrerOf(chat, options.quote)
    return {
      chatInfo: known,
      target: {
        chat: known.ref,
        ...referrer === undefined ? {} : { referrer },
      },
    }
  }

  /**
   * Adapter-private reply context of the message a publication answers (`Target.referrer`): the stored `referrer` of
   * the quoted message, so a QQ group bot can reply passively without an extra lookup.
   * @param chat - chat the publication goes to.
   * @param quote - the message being answered, if any.
   * @returns the referrer, when the quote names a stored message quotable in `chat`.
   */
  referrerOf(chat: ImChatKey, quote: ImMessageKey | undefined): unknown {
    if (quote === undefined) return undefined
    const targetChat = this.deps.store.chat(chat)
    if (targetChat === undefined) return undefined
    const quoted = this.deps.store.get(quote)
    // A quote outside the chat (and not its thread root) cannot be that chat's passive context.
    if (quoted === undefined || !isQuotedInChat(targetChat, quoted)) return undefined
    return quoted.referrer
  }

  /**
   * Session and admitted chat whose send or stream produced a message (button attribution).
   * @param message - platform message key.
   * @returns the sending session and chat key, when this process (or a receipt it loaded) knows it.
   */
  attributionOf(message: ImMessageKey): { session: SessionId; chat: ImChatKey } | undefined {
    return this.attribution.get(message)
  }

  /**
   * Session whose send or stream produced a message (button attribution).
   * @param message - platform message key.
   * @param chat - when provided, require that the message was attributed in this chat (guards unstored live streams).
   * @returns the sending session, when this process (or a receipt it loaded) knows it.
   */
  sessionOf(message: ImMessageKey, chat?: ImChatKey): SessionId | undefined {
    const entry = this.attribution.get(message)
    if (entry === undefined) return undefined
    if (chat !== undefined && entry.chat !== chat) return undefined
    return entry.session
  }

  // -------------------------------------------------------------------------------------------------------------

  /** Shared receipt protocol for single sends (`send` and `sendMarkdown`): replay/conflict check before waterfalls. */
  private async publishWithReceipt(
    chat: ImChatKey,
    options: ImSendOptions,
    digest: string,
    run: (bot: Bot) => Promise<ImSendResult>,
  ): Promise<ImSendResult> {
    const id = options.operationId
    if (id === undefined) {
      const result = await this.track(run(this.botOf(chat)))
      if (result.status !== 'confirmed' && result.dropped !== true) {
        this.ctx.logger.warn('IM publication to %s of session %s was not confirmed (%s): %s',
          chat, options.session ?? '-', result.status, result.error)
      }
      return result
    }
    return await this.serial(id, async () => {
      const previous = this.receipts.get(id)
      if (previous !== undefined) {
        if (previous.digest !== digest || previous.chat !== chat) {
          throw new ImError('conflict', `IM operation ${id} was already used for a different publication.`)
        }
        return this.receiptResult(previous)
      }
      const bot = this.botOf(chat)
      const pending: StoredReceipt = {
        chat,
        ...options.session === undefined ? {} : { session: options.session },
        digest,
        status: 'pending',
        createdAt: Date.now(),
      }
      await this.reservePending(id, pending)
      const result = await run(bot)
      try {
        await this.settle(id, pending, result)
      } catch (error) {
        this.ctx.logger.error('IM publication %s could not save its outcome; inspect the chat before sending again: %s',
          id, error)
        return { status: 'uncertain', error: UNKNOWN_OUTCOME }
      }
      return result
    })
  }

  /** Stage 1 pre-parse around-waterfall: `im/send-markdown` → `parseMarkdown` → Stage 2 (`publishSingle`). */
  private async runSendMarkdown(
    resolved: ResolvedTarget,
    text: string,
    options: ImSendOptions,
  ): Promise<ImSendResult> {
    const mdCtx: ImSendMarkdownContext = {
      chat: resolved.chat,
      chatInfo: resolved.chatInfo,
      original: text,
      text,
      options,
    }
    let innerResult: ImSendResult | undefined
    try {
      return await this.ctx.waterfall('im/send-markdown', mdCtx, async () => {
        const parsed = parseMarkdown(mdCtx.text)
        innerResult = await this.publishSingle(resolved, parsed.elements, options)
        return innerResult
      })
    } catch (error) {
      if (innerResult !== undefined) {
        this.ctx.logger.warn('IM send-markdown listener failed after dispatch for %s: %s',
          resolved.chat, messageOf(error))
        return innerResult
      }
      this.ctx.logger.warn('IM send-markdown listener failed for %s; sending original markdown: %s',
        resolved.chat, messageOf(error))
      const parsed = parseMarkdown(text)
      return await this.publishSingle(resolved, parsed.elements, options)
    }
  }

  /** Stage 2 element-tree around-waterfall for single sends: `expandMarkdown` → `im/publish` → `dispatchPublished`. */
  private async publishSingle(
    resolved: ResolvedTarget,
    content: Fragment,
    options: ImSendOptions,
  ): Promise<ImSendResult> {
    let expanded: ImExpandedContent
    try {
      expanded = expandMarkdown(content)
    } catch (error) {
      return { status: 'failed', error: `${REFUSED}${messageOf(error)}` }
    }
    const initialContent = expanded.content
    const initialDirectives: ContentDirectives = { ...expanded.directives }
    const publishCtx: ImPublishContext = {
      chat: resolved.chat,
      chatInfo: resolved.chatInfo,
      options,
      content: initialContent,
      directives: expanded.directives,
      final: true,
    }
    let innerResult: ImSendResult | undefined
    try {
      const result = await this.ctx.waterfall('im/publish', publishCtx, async () => {
        innerResult = await this.dispatchPublished(
          resolved.bot, resolved.target, publishCtx.content, publishCtx.directives, resolved.quoteId, options,
        )
        return innerResult
      })
      return result as ImSendResult
    } catch (error) {
      if (innerResult !== undefined) {
        this.ctx.logger.warn('IM publish listener failed after dispatch for %s: %s',
          resolved.chat, messageOf(error))
        return innerResult
      }
      this.ctx.logger.warn('IM publish listener failed for %s; sending original content: %s',
        resolved.chat, messageOf(error))
      return await this.dispatchPublished(
        resolved.bot, resolved.target, initialContent, initialDirectives, resolved.quoteId, options,
      )
    }
  }

  /**
   * One platform publication; re-applies directives and quote, runs `fitElementTree` on unpublished limit errors when
   * `options.fitLimit` is true, awaits announcement, and turns failures into the receipt status they justify.
   */
  private async dispatchPublished(
    bot: Bot,
    target: Target,
    content: Element<'message'>,
    directives: ContentDirectives,
    quoteId: string | undefined,
    options: ImSendOptions,
  ): Promise<ImSendResult> {
    const deadline = this.deadline(options.signal)
    try {
      if (deadline.signal.aborted) return { status: 'failed', error: CANCELLED }
      const assembled = assembleContent(content, directives, quoteId)
      const key = options.idempotencyKey ?? options.operationId
      const sendOpts: SendOptions = {
        ...options,
        ...key === undefined ? {} : { idempotencyKey: key },
        signal: deadline.signal,
      }
      let result: SendResult
      try {
        result = await bot.send(target, assembled, sendOpts)
      } catch (error) {
        if (options.fitLimit === true && isUnpublishedLimitError(error)) {
          const effective = extractEffective(content, directives, quoteId)
          const fitted = await fitElementTree(bot, target, effective.content, effective.directives, {
            ...options, signal: deadline.signal,
          })
          result = await bot.send(target, applyDirectives(fitted, effective.directives), sendOpts)
        } else {
          throw error
        }
      }
      const chat = ImChatKey(bot.id, target.chat.id)
      this.deps.onResult?.(bot, result)
      this.attribute(result.handle, chat, options.session)
      return await this.confirmed(result)
    } catch (error) {
      const result = this.failure(error)
      if (result.handle !== undefined) this.attribute(result.handle, ImChatKey(bot.id, target.chat.id), options.session)
      return result
    } finally {
      deadline.clear()
    }
  }

  /**
   * Wrap an underlying platform {@link MessageStream} in an {@link ImMessageStream} whose serialized latest-wins
   * `update` pump and `close` barrier expand markdown and pass every frame through `im/publish`.
   */
  private createStream(
    resolved: ResolvedTarget,
    underlying: MessageStream,
    options: ImSendOptions & StreamOptions,
    attributedKeys: ReadonlySet<ImMessageKey>,
    onSettled: (outcome: ImSendResult, error?: unknown) => void,
  ): ImMessageStream {
    const { bot, chat, chatInfo, target, quoteId } = resolved
    const streamId = randomUUID()
    const strategy = underlying.strategy
    const abortCleanups = new Set<() => void>()
    const state: {
      latest?: { content: Fragment; frame?: ImStreamFrameOptions } | undefined
      pending?: { content: Fragment; frame?: ImStreamFrameOptions } | undefined
      pumpPromise?: Promise<void> | undefined
      frameSeq: number
      closing: boolean
      aborted: boolean
      settled: boolean
      fallbackResult?: SendResult | undefined
      droppedError?: Error | undefined
    } = {
      frameSeq: 0,
      closing: false,
      aborted: false,
      settled: false,
    }

    let resolveDone!: (result: SendResult) => void
    let rejectDone!: (error: unknown) => void
    const done = new Promise<SendResult>((resolve, reject) => {
      resolveDone = resolve
      rejectDone = reject
    })
    done.catch(() => {})

    const runAbortCleanups = (): void => {
      const callbacks = [...abortCleanups]
      abortCleanups.clear()
      for (const cleanup of callbacks) {
        try {
          cleanup()
        } catch (error) {
          this.ctx.logger.warn('IM stream onAbort cleanup failed for %s: %s', chat, messageOf(error))
        }
      }
    }

    const onAbort = (cleanup: () => void): (() => void) => {
      abortCleanups.add(cleanup)
      return () => { abortCleanups.delete(cleanup) }
    }

    const settle = (
      settlement: { ok: true; result: SendResult; outcome: ImSendResult }
        | { ok: false; error: unknown; outcome: ImSendResult },
    ): void => {
      if (state.settled) return
      state.settled = true
      if (settlement.ok) {
        abortCleanups.clear()
        resolveDone(settlement.result)
        onSettled(settlement.outcome)
      } else {
        if (settlement.outcome.handle === undefined) {
          for (const key of attributedKeys) this.attribution.delete(key)
        }
        rejectDone(settlement.error)
        onSettled(settlement.outcome, settlement.error)
      }
    }

    const settleConfirmed = (result: SendResult, outcome: ImSendResult): void => {
      settle({ ok: true, result, outcome })
    }

    const settleFailed = (error: unknown, outcome: ImSendResult): void => {
      settle({ ok: false, error, outcome })
    }

    // Mirror an external underlying failure (e.g. open tick failure or signal abort before close() was called).
    void underlying.done.catch((error: unknown) => {
      if (state.closing || state.aborted || state.settled) return
      runAbortCleanups()
      const outcome = this.failure(error, underlying.handle)
      if (outcome.handle !== undefined) this.attribute(outcome.handle, chat, options.session)
      settleFailed(error, outcome)
    })

    const refresh = (): void => {
      if (state.closing || state.aborted || state.settled || state.latest === undefined) return
      state.pending = state.latest
      ensurePump()
    }

    const runUpdateFrame = async (content: Fragment, frame?: ImStreamFrameOptions): Promise<void> => {
      let expanded: ImExpandedContent
      try {
        expanded = expandMarkdown(content, { strategy, final: false }, frame?.unclosedFences)
      } catch (error) {
        this.ctx.logger.warn('IM stream update could not be normalized for %s: %s', chat, messageOf(error))
        return
      }
      const initialContent = expanded.content
      const initialDirectives: ContentDirectives = { ...expanded.directives }
      const publishCtx: ImPublishContext = {
        chat,
        chatInfo,
        options,
        content: initialContent,
        directives: expanded.directives,
        final: false,
        stream: {
          id: streamId,
          strategy,
          final: false,
          frame: ++state.frameSeq,
          unclosedFences: expanded.unclosedFences,
          refresh,
          onAbort,
        },
      }
      const frameState = { dispatched: false }
      try {
        await this.ctx.waterfall('im/publish', publishCtx, () => {
          if (state.closing || state.aborted || state.settled) {
            return Promise.resolve({
              status: 'queued' as const,
              ...underlying.handle === undefined ? {} : { handle: underlying.handle },
            })
          }
          frameState.dispatched = true
          underlying.update(assembleContent(publishCtx.content, publishCtx.directives, quoteId))
          return Promise.resolve({
            status: 'queued' as const,
            ...underlying.handle === undefined ? {} : { handle: underlying.handle },
          })
        })
      } catch (error) {
        if (frameState.dispatched) {
          this.ctx.logger.warn('IM publish listener failed after stream update for %s: %s', chat, messageOf(error))
        } else if (!state.closing && !state.aborted && !state.settled) {
          this.ctx.logger.warn('IM publish listener failed on stream update for %s; sending original frame: %s',
            chat, messageOf(error))
          underlying.update(assembleContent(initialContent, initialDirectives, quoteId))
        }
      }
    }

    const ensurePump = (): void => {
      if (state.pumpPromise !== undefined) return
      state.pumpPromise = (async () => {
        try {
          while (state.pending !== undefined && !state.closing && !state.aborted && !state.settled) {
            const snapshot = state.pending
            state.pending = undefined
            await runUpdateFrame(snapshot.content, snapshot.frame)
          }
        } finally {
          state.pumpPromise = undefined
        }
      })()
    }

    const isEnded = (): boolean => state.aborted || state.settled

    const finishClose = async (finalContent?: Fragment, frame?: ImStreamFrameOptions): Promise<void> => {
      await state.pumpPromise
      if (isEnded()) return

      const hasFinal = finalContent !== undefined
      const rawContent = hasFinal ? finalContent : state.latest?.content
      const rawFrame = hasFinal ? frame : (frame ?? state.latest?.frame)
      if (rawContent === undefined) {
        await underlying.close().catch((error: unknown) => {
          if (isEnded()) return
          runAbortCleanups()
          const outcome = this.failure(error, underlying.handle)
          if (outcome.handle !== undefined) this.attribute(outcome.handle, chat, options.session)
          settleFailed(error, outcome)
        })
        return
      }

      let expanded: ImExpandedContent
      try {
        expanded = expandMarkdown(rawContent, { strategy, final: true }, rawFrame?.unclosedFences)
      } catch (error) {
        runAbortCleanups()
        await underlying.abort({ recall: true, reason: messageOf(error) })
        if (isEnded()) return
        settleFailed(error, { status: 'failed', error: `${REFUSED}${messageOf(error)}` })
        return
      }

      const initialContent = expanded.content
      const initialDirectives: ContentDirectives = { ...expanded.directives }
      const publishCtx: ImPublishContext = {
        chat,
        chatInfo,
        options,
        content: initialContent,
        directives: expanded.directives,
        final: true,
        stream: {
          id: streamId,
          strategy,
          final: true,
          frame: ++state.frameSeq,
          unclosedFences: expanded.unclosedFences,
          refresh,
          onAbort,
        },
      }

      const closeState: {
        dispatched?: { outcome: ImSendResult; result?: SendResult; error?: unknown }
      } = {}

      const dispatchClose = async (
        contentToClose: Element<'message'>,
        directivesToClose: ContentDirectives,
      ): Promise<ImSendResult> => {
        if (isEnded()) return { status: 'failed', error: 'Stream aborted' }
        const assembled = assembleContent(contentToClose, directivesToClose, quoteId)
        try {
          let sendResult: SendResult
          try {
            sendResult = await underlying.close(assembled)
          } catch (error) {
            if (options.fitLimit === true && isUnpublishedLimitError(error)) {
              const effective = extractEffective(contentToClose, directivesToClose, quoteId)
              const fitted = await fitElementTree(bot, target, effective.content, effective.directives, options)
              if (isEnded()) return { status: 'failed', error: 'Stream aborted' }
              const baseKey = options.idempotencyKey ?? options.operationId
              const fallbackOpts: SendOptions = {
                ...options,
                ...baseKey === undefined ? {} : { idempotencyKey: `${baseKey}:fit` },
              }
              sendResult = await bot.send(target, applyDirectives(fitted, effective.directives), fallbackOpts)
              state.fallbackResult = sendResult
            } else {
              throw error
            }
          }
          this.deps.onResult?.(bot, sendResult)
          this.attribute(sendResult.handle, chat, options.session)
          const outcome = await this.confirmed(sendResult)
          closeState.dispatched = { outcome, result: sendResult }
          return outcome
        } catch (error) {
          const outcome = this.failure(error, underlying.handle)
          if (outcome.handle !== undefined) this.attribute(outcome.handle, chat, options.session)
          closeState.dispatched = { outcome, error }
          return outcome
        }
      }

      let publishResult: ImPublishResult
      try {
        publishResult = await this.ctx.waterfall('im/publish', publishCtx, () =>
          dispatchClose(publishCtx.content, publishCtx.directives))
      } catch (error) {
        if (closeState.dispatched !== undefined) {
          this.ctx.logger.warn('IM publish listener failed after stream close for %s: %s', chat, messageOf(error))
          publishResult = closeState.dispatched.outcome
        } else {
          this.ctx.logger.warn('IM publish listener failed on stream close for %s; closing with original content: %s',
            chat, messageOf(error))
          publishResult = await dispatchClose(initialContent, initialDirectives)
        }
      }

      if (isEnded()) return

      const dispatched = closeState.dispatched
      if (dispatched === undefined) {
        const reason = 'error' in publishResult ? publishResult.error : undefined
        const message = reason ?? 'Message dropped'
        const recalled = await underlying.abort({ recall: true, reason: message })
        if (isEnded()) return
        runAbortCleanups()
        const dropErr = new ImError('access', message)
        let dropOutcome: ImSendResult
        if (!recalled && underlying.handle !== undefined) {
          this.attribute(underlying.handle, chat, options.session)
          dropOutcome = { ...this.failure(dropErr, underlying.handle), dropped: true }
        } else {
          dropOutcome = {
            status: 'failed',
            dropped: true,
            ...reason === undefined ? {} : { error: reason },
          }
        }
        state.droppedError = dropErr
        settleFailed(dropErr, dropOutcome)
        return
      }

      if (dispatched.result !== undefined) {
        settleConfirmed(dispatched.result, dispatched.outcome)
        return
      }

      runAbortCleanups()
      settleFailed(dispatched.error, dispatched.outcome)
    }

    const wrapper: ImMessageStream = {
      update: (content: Fragment, frame?: ImStreamFrameOptions): void => {
        if (state.closing || state.aborted || state.settled) return
        const entry = { content, ...frame === undefined ? {} : { frame } }
        state.latest = entry
        state.pending = entry
        ensurePump()
      },
      close: (final?: Fragment, frame?: ImStreamFrameOptions): Promise<SendResult> => {
        if (state.closing || state.aborted || state.settled) return done
        state.closing = true
        state.pending = undefined
        void finishClose(final, frame)
        return done
      },
      abort: async (abortOptions?: { recall?: boolean; reason?: string }): Promise<boolean> => {
        if (state.aborted || state.settled) return false
        state.aborted = true
        state.pending = undefined
        runAbortCleanups()
        const recalled = await underlying.abort(abortOptions)
        const error = new StreamAbortError(abortOptions?.reason, recalled)
        const outcome = this.failure(error, recalled ? undefined : underlying.handle)
        if (outcome.handle !== undefined) this.attribute(outcome.handle, chat, options.session)
        settleFailed(error, outcome)
        return recalled
      },
      get state() {
        if (state.fallbackResult !== undefined) return 'closed'
        if (state.droppedError !== undefined) return 'failed'
        if (state.closing && !state.settled) return 'closing'
        return underlying.state
      },
      get handle() {
        return state.fallbackResult?.handle ?? underlying.handle
      },
      get strategy() {
        return strategy
      },
      get done() {
        return done
      },
    }
    return wrapper
  }

  /** The core's send result as an `ImSendResult` (a stream's final state settles through it too). */
  private async confirmed(result: SendResult): Promise<ImSendResult> {
    const part = result.handle.parts[0]
    const key = part === undefined ? undefined : ImMessageKey(result.handle.bot, part.id)
    let message = key === undefined ? undefined : this.deps.store.get(key)
    // The own message is stored by the `send` listener, which the core does not await: without waiting for that write
    // the receipt raced it and carried no `message` and no `seq`.
    if (message === undefined && key !== undefined) {
      try {
        message = await this.deps.announced?.(key)
      } catch (error) {
        // The platform published and answered; only this host's own copy is missing. A local write failure cannot turn
        // a confirmed publication into an uncertain one, and the handle stays known.
        this.ctx.logger.warn('IM own message %s was not stored: %s', key, messageOf(error))
      }
    }
    return {
      status: 'confirmed', handle: result.handle, report: result.report,
      ...message === undefined ? {} : { message },
    }
  }

  /**
   * The receipt status one thrown publication justifies (`PlatformError.published`), or `partial` when a stream
   * already published its initial handle before failing.
   * @param error - whatever the core raised.
   * @param streamHandle - the handle already published by a stream, if any.
   * @returns `partial`, `failed` or `uncertain` — never `confirmed`.
   */
  private failure(error: unknown, streamHandle?: MessageHandle): ImSendResult {
    if (error instanceof PartialSendError) {
      return {
        status: 'partial', handle: error.handle, ...error.report === undefined ? {} : { report: error.report },
        error: messageOf(error.cause),
      }
    }
    if (streamHandle !== undefined) {
      return { status: 'partial', handle: streamHandle, error: messageOf(error) }
    }
    if (error instanceof StrictRenderError) {
      return { status: 'failed', report: error.report, error: error.message }
    }
    if (error instanceof StreamLimitError || (error instanceof StreamAbortError && error.recalled)) {
      return { status: 'failed', error: error.message }
    }
    if (error instanceof PlatformError && error.published === 'no') {
      return { status: 'failed', error: `${REFUSED}${error.message}` }
    }
    return { status: 'uncertain', error: messageOf(error) }
  }

  /** The stored receipt as a send result: a recorded `pending` dispatch reads as `uncertain`. */
  private receiptResult(receipt: StoredReceipt): ImSendResult {
    const message = receipt.message === undefined ? undefined : this.deps.store.get(receipt.message)
    if (receipt.status === 'pending') {
      return { status: 'uncertain', error: UNKNOWN_OUTCOME, ...message === undefined ? {} : { message } }
    }
    return {
      status: receipt.status,
      ...receipt.error === undefined ? {} : { error: receipt.error },
      ...message === undefined ? {} : { message },
    }
  }

  /** Record the observed outcome of one operation (also the stream's settle path). */
  private settle(id: string, pending: StoredReceipt, result: ImSendResult): Promise<void> {
    const handle = result.handle
    const part = handle?.parts[0]
    return this.put(id, {
      ...pending,
      status: result.status,
      ...handle === undefined || part === undefined ? {} : { message: ImMessageKey(handle.bot, part.id) },
      ...result.error === undefined ? {} : { error: result.error },
    })
  }

  /** Remember the first platform message of one publication or stream (button attribution). */
  private attribute(handle: MessageHandle, chat: ImChatKey, session: SessionId | undefined): ImMessageKey | undefined {
    const part = handle.parts[0]
    if (part === undefined || session === undefined) return undefined
    const key = ImMessageKey(handle.bot, part.id)
    this.attribution.set(key, { session, chat })
    return key
  }

  /** The bounded publication deadline of one dispatch (its own alarm, fused with the caller's signal). */
  private deadline(caller: AbortSignal | undefined): { signal: AbortSignal; clear: () => void } {
    const controller = new AbortController()
    const forward = (): void => { controller.abort(caller?.reason) }
    if (caller?.aborted) forward()
    else caller?.addEventListener('abort', forward, { once: true })
    const timer = setTimeout(() => { controller.abort(new Error(TIMEOUT)) }, this.config.send.operationTimeoutMs)
    timer.unref()
    return {
      signal: controller.signal,
      clear: () => {
        clearTimeout(timer)
        caller?.removeEventListener('abort', forward)
      },
    }
  }

  /** The bot of a chat (`ImError('unavailable')` when it is not mounted). */
  private botOf(chat: ImChatKey): Bot {
    const { bot: id } = splitKey(chat)
    const bot = this.ctx.bots.find(candidate => candidate.id === id)
    if (bot === undefined) throw new ImError('unavailable', `No bot ${id} is mounted for chat ${chat}.`)
    return bot
  }

  /**
   * Resolve the platform-facing `<quote id>` for a quoted message key: uses the first recorded alias (e.g. QQ
   * `msg_idx`) when present, falling back to the key's message id. Rejects quotes belonging to another bot or not
   * stored in `chat` (except a thread chat quoting its parent chat's root message) so cross-chat/cross-bot quote
   * spoofing fails with `ImError('access')`.
   */
  private quoteId(chat: ImChatKey, quote: ImMessageKey | undefined): string | undefined {
    if (quote === undefined) return undefined
    if (splitKey(quote).bot !== splitKey(chat).bot) {
      throw new ImError('access', `Quoted message ${quote} belongs to another bot and cannot be quoted in ${chat}.`)
    }
    const targetChat = this.deps.store.chat(chat)
    const stored = this.deps.store.get(quote)
    if (targetChat === undefined || stored === undefined || !isQuotedInChat(targetChat, stored)) {
      throw new ImError('access', `Quoted message ${quote} is not stored in chat ${chat} and cannot be quoted.`)
    }
    return stored.aliases?.[0] ?? splitKey(quote).id
  }

  /**
   * Atomically bound the receipt table and persist `pending` inside one serialized write step: settled records are
   * dropped oldest-first, unresolved ones never are, and concurrent operations with distinct ids cannot both pass the
   * last slot before writing.
   * @throws ImError `capacity` when every record is still pending.
   */
  private reservePending(id: string, pending: StoredReceipt): Promise<void> {
    return this.writes.run(async () => {
      const table = this.domainOf().table('receipts')
      while (table.size >= this.config.maxRecords) {
        const victim = [...table.entries()]
          .filter(([, receipt]) => receipt.status !== 'pending')
          .sort(([, left], [, right]) => left.createdAt - right.createdAt)[0]
        if (victim === undefined) {
          throw new ImError('capacity', 'IM receipts are full of unresolved operations; inspect the chats before '
            + 'sending again.')
        }
        await table.delete(victim[0])
        this.forget(victim[0])
      }
      await table.put(id, pending)
      this.index(id, pending)
    })
  }

  private index(id: string, receipt: StoredReceipt): void {
    this.receipts.set(id, receipt)
    if (receipt.message !== undefined && receipt.session !== undefined) {
      this.attribution.set(receipt.message, { session: receipt.session, chat: receipt.chat })
    }
  }

  private forget(id: string): void {
    const receipt = this.receipts.get(id)
    this.receipts.delete(id)
    if (receipt?.message !== undefined) this.attribution.delete(receipt.message)
  }

  private put(id: string, receipt: StoredReceipt): Promise<void> {
    return this.writes.run(async () => {
      await this.domainOf().table('receipts').put(id, receipt)
      this.index(id, receipt)
    })
  }

  private serial<T>(id: string, operation: () => Promise<T>): Promise<T> {
    return runKeyed(this.chains, id, operation)
  }

  private domainOf(): ImReceiptsDomain {
    if (!this.domain) throw new ImError('unavailable', 'The IM receipt store is not open.')
    return this.domain
  }
}

/**
 * Receipt key tools use: `sha256(sessionId + '\0' + toolCallId)`.
 * @param sessionId - the session whose agent made the tool call.
 * @param toolCallId - the trusted call id of that tool invocation.
 * @returns the operation id that makes a replayed call return the recorded receipt instead of publishing again.
 */
export function operationId(sessionId: SessionId, toolCallId: string): string {
  return createHash('sha256').update(`${sessionId}\u0000${toolCallId}`).digest('hex')
}

/** Merge `directives` with any `<meta>` injected into `content`, strip `<meta>`, and attach `<quote>` if needed. */
function extractEffective(
  content: Element<'message'>,
  directives: ContentDirectives,
  quoteId: string | undefined,
): { content: Element<'message'>; directives: ContentDirectives } {
  const split = splitDirectives(content)
  const effectiveDirectives: ContentDirectives = {
    preferStreamableMode: directives.preferStreamableMode || split.directives.preferStreamableMode,
    preferExpressiveMode: directives.preferExpressiveMode || split.directives.preferExpressiveMode,
  }
  const baseChildren = Array.isArray(split.content) ? split.content as Element[] : content.children
  const hasQuote = quoteId === undefined || baseChildren.some(child => child.type === 'quote')
  if (hasQuote && !Array.isArray(split.content)) {
    return { content, directives: effectiveDirectives }
  }
  const children = hasQuote ? baseChildren : [h('quote', { id: quoteId }), ...baseChildren]
  return {
    content: h('message', ...children),
    directives: effectiveDirectives,
  }
}

/** Re-apply root directives and optional `<quote>` to a normalized `<message>` before platform dispatch. */
function assembleContent(
  content: Element<'message'>,
  directives: ContentDirectives,
  quoteId: string | undefined,
): Fragment {
  const effective = extractEffective(content, directives, quoteId)
  return applyDirectives(effective.content, effective.directives)
}

/**
 * Prepend the reply `<quote>` element to one publication's content (matching baseline v1 receipt digests).
 *
 * When `content` is already a `<message>` root (as output renderers produce), the `<quote>` element is inserted as its
 * first child rather than wrapping a second `<message>` around it, because `<message>` is only valid at the root.
 */
function withQuote(content: Fragment, quoteId: string | undefined): Fragment {
  if (quoteId === undefined) return content
  const quoted = h('quote', { id: quoteId })
  if (isElement(content) && content.type === 'message') return { ...content, children: [quoted, ...content.children] }
  return h('message', quoted, content)
}

/** Identity of one publication request: one operation id may not describe two different publications. */
function fingerprint(content: Fragment | undefined, options: ImSendOptions): string {
  // Preserve the trailing `null` slot from the pre-Thread-as-Chat 3-tuple (`[content, quote, thread]`) so persisted
  // v1 `im_receipts` records replay without a digest mismatch after upgrade.
  return createHash('sha256').update(JSON.stringify([
    content ?? null, options.quote ?? null, null,
  ])).digest('hex')
}

/** The text of one thrown value, for a receipt a human reads. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
