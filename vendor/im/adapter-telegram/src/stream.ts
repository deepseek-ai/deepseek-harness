/**
 * The two stream drivers of the Telegram adapter.
 *
 * - **Draft** (`createDraftDriver`): a bot's private chat. Every intermediate state is a draft preview
 *   (`messages.setTyping` with `sendMessageTextDraftAction`, or `inputSendMessageRichMessageDraftAction` for a rich
 *   state): the reader watches the answer grow and nothing is published until `close`, which sends the final state
 *   as an ordinary message under the draft's `random_id`, so the client turns the preview into that message. A draft
 *   shows text only, so a text-mode media state previews its caption. When the platform refuses the draft action
 *   (an older client chat, a peer that does not take drafts), the driver publishes the state as a message and edits
 *   it from then on.
 * - **Edit** (`createMessageEditDriver`): groups, user accounts and a disabled `stream.draft`. The first state is sent,
 *   later states edit that message (`MESSAGE_NOT_MODIFIED` is a success). A state whose message kind differs from the
 *   published one (text becomes media, an album changes size) cannot be edited in place and raises a `shape`
 *   violation, which the core resolves at close by deleting the message and sending the final state.
 *
 * Both drivers replace the whole state on every tick (strategy `edit`) and keep their own minimum interval
 * (`stream.draftIntervalMs`, `stream.editIntervalMs`): a tick that comes earlier waits, and the scheduler coalesces
 * the states that arrive meanwhile.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-telegram/stream
 */

import {
  type MessageHandle, PlatformError, type SendContext, type SentPart, type StreamDriver, StreamLimitError,
  type StreamTickContext,
} from '@deepseek-ai/cordis-plugin-im-core'
import { Long } from '@mtcute/core'
import type { TelegramBot } from './bot.ts'
import type { TgPayload } from './modes/shared.ts'
import { editPayload, peerOf, sendPayload, threadOf } from './send.ts'

/** A platform draft of either kind. */
interface Draft {
  readonly randomId: Long
  readonly signal?: AbortSignal
  send(payload: TgPayload): Promise<void>
  dispose(): void
}

/** `handle.state` of a draft stream. */
export interface DraftState {
  kind: 'draft'
  /** The platform draft; absent once the stream fell back to edits. */
  draft?: Draft
  /** The platform refused drafts in this chat: the stream publishes and edits a message instead. */
  fallback: boolean
  /** When the last request finished (interval keeping). */
  last: number
}

/** `handle.state` of an edit stream. */
export interface EditState {
  kind: 'edit'
  last: number
}

/** Errors meaning "this chat does not take a draft": the draft driver falls back to publishing and editing. */
const DRAFT_REFUSED = new Set(['PEER_ID_INVALID', 'INPUT_USER_DEACTIVATED', 'USER_IS_BOT', 'BOT_METHOD_INVALID', 'TYPE_CONSTRUCTOR_INVALID', 'CHAT_ID_INVALID', 'RICH_MESSAGE_INVALID'])

/** Wait until `interval` after `last`, or until `signal` aborts. */
function pace(last: number, interval: number, signal: AbortSignal): Promise<void> {
  const wait = last + interval - Date.now()
  if (wait <= 0 || signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, wait)
    signal.addEventListener('abort', done, { once: true })
  })
}

/** The send context of the first (and only) part of a stream state. */
function sendContext(ctx: StreamTickContext): SendContext {
  return { index: 0, ...ctx.quote === undefined ? {} : { quote: ctx.quote }, options: ctx.options, previous: [] }
}

/** The handle a stream driver creates. */
function newHandle(bot: TelegramBot, ctx: StreamTickContext, parts: SentPart[], state: DraftState | EditState): MessageHandle {
  return { bot: bot.id, target: ctx.target, mode: ctx.mode, parts, createdAt: Date.now(), edits: 0, content: ctx.content, state }
}

/** A deep copy that keeps `Long` values and byte arrays (mtcute rewrites entities and blocks in place). */
function copy<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  if (value instanceof Uint8Array || Long.isLong(value)) return value
  if (Array.isArray(value)) return value.map(copy) as T
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = copy(item)
  return out as T
}

/**
 * Open the platform draft a payload's kind needs: a rich draft for a rich state, a text draft otherwise. A text-mode
 * media or album state previews its caption only, and a state without visible text sends nothing.
 *
 * @param bot - the adapter.
 * @param payload - the first state.
 * @param ctx - tick context (target).
 * @returns the draft.
 */
async function openDraft(bot: TelegramBot, payload: TgPayload, ctx: StreamTickContext): Promise<Draft> {
  const client = bot.client
  const chat = peerOf(ctx.target)
  const threadId = threadOf(ctx.target)
  const params = { ...threadId === undefined ? {} : { threadId }, ...bot.config.stream.canStop ? { canStop: true } : {} }
  if (payload.kind === 'rich') {
    const draft = await client.createRichStreamingDraft(chat, params)
    return {
      randomId: draft.randomId,
      ...draft.signal ? { signal: draft.signal } : {},
      send: async (state) => {
        if (state.kind !== 'rich') return
        await draft.send({ type: 'blocks', blocks: copy(state.blocks) as never })
      },
      dispose: () => draft.dispose(),
    }
  }
  const draft = await client.createStreamingDraft(chat, { ...params, mode: 'replace' })
  return {
    randomId: draft.randomId,
    ...draft.signal ? { signal: draft.signal } : {},
    send: async (state) => {
      if (state.kind === 'rich' || !state.text.trim()) return
      await draft.send({ text: state.text, entities: copy(state.entities) })
    },
    dispose: () => draft.dispose(),
  }
}

/** The draft refusal of an error, if it is one. */
function refusesDraft(error: PlatformError): boolean {
  return typeof error.code === 'string' && DRAFT_REFUSED.has(error.code)
}

/**
 * Edit the published part, turning a kind change into the `shape` violation the scheduler resolves.
 *
 * @param bot - the adapter.
 * @param handle - the streamed message.
 * @param payload - the new state.
 */
async function editInPlace(bot: TelegramBot, handle: MessageHandle, payload: TgPayload): Promise<void> {
  const part = handle.parts[0]
  if (!part) throw new PlatformError('invalid', 'telegram: the stream has no published message', { published: 'no' })
  if (part.kind !== payload.kind) {
    throw new StreamLimitError({ kind: 'shape', message: `a ${part.kind} message cannot become a ${payload.kind} message in place` }, handle)
  }
  handle.edits += 1
  await editPayload(bot, part, payload, handle)
}

/** Detach functions for abort listeners bound to active draft states. */
const draftCleanups = new WeakMap<DraftState, () => void>()

/**
 * Dispose the platform draft of a stream state at most once and detach its abort listener.
 *
 * @param state - draft stream state.
 */
export function disposeDraft(state: DraftState): void {
  draftCleanups.get(state)?.()
  draftCleanups.delete(state)
  const draft = state.draft
  if (!draft) return
  delete state.draft
  draft.dispose()
}

/**
 * The draft driver of a bot's private chat.
 *
 * @param bot - the adapter.
 * @param onDraft - optional hook notified when a platform draft is opened, so the stream owner can guarantee disposal on every terminal path.
 * @returns the driver.
 */
export function createDraftDriver(bot: TelegramBot, onDraft?: (state: DraftState) => void): StreamDriver {
  const interval = () => bot.config.stream.draftIntervalMs
  return {
    strategy: 'edit',
    async open(_first, payload, ctx) {
      const state: DraftState = { kind: 'draft', fallback: false, last: 0 }
      const handle = newHandle(bot, ctx, [], state)
      const draft = await openDraft(bot, payload as TgPayload, ctx)
      try {
        await draft.send(payload as TgPayload)
        state.draft = draft
        onDraft?.(state)
        const onAbort = () => disposeDraft(state)
        if (ctx.signal.aborted) {
          disposeDraft(state)
        } else {
          ctx.signal.addEventListener('abort', onAbort, { once: true })
          draftCleanups.set(state, () => ctx.signal.removeEventListener('abort', onAbort))
        }
      } catch (error) {
        draft.dispose()
        if (!refusesDraft(bot.classify(error))) throw error
        bot.ctx.logger.warn('telegram: chat %s refused a draft, streaming by edits instead', ctx.target.chat.id)
        state.fallback = true
        handle.parts.push(await sendPayload(bot, payload as TgPayload, ctx.target, sendContext(ctx)))
      }
      state.last = Date.now()
      return handle
    },
    async tick(handle, change, ctx) {
      const state = handle.state as DraftState
      if (state.draft?.signal?.aborted) {
        disposeDraft(state)
        throw new StreamLimitError({ kind: 'budget', message: 'the reader stopped the draft' }, handle)
      }
      await pace(state.last, interval(), ctx.signal)
      try {
        if (state.fallback) await editInPlace(bot, handle, change.payload as TgPayload)
        else await state.draft!.send(change.payload as TgPayload)
      } finally {
        state.last = Date.now()
      }
    },
    async close(handle, last, ctx) {
      const state = handle.state as DraftState
      const payload = last.payload as TgPayload
      if (state.fallback) {
        await editInPlace(bot, handle, payload)
        return
      }
      // Settled already (`abort` closes on what is shown, after a close may have published).
      if (handle.parts.length) return
      // The final state: an ordinary message under the draft's random id, which replaces the preview.
      const randomId = payload.kind === 'album' ? undefined : state.draft?.randomId
      try {
        handle.parts.push(await sendPayload(bot, payload, ctx.target, sendContext(ctx), randomId))
        handle.createdAt = Date.now()
        disposeDraft(state)
      } catch (error) {
        const kind = bot.classify(error).kind
        if (kind !== 'retryable' && kind !== 'rate-limit') disposeDraft(state)
        throw error
      }
    },
    budget() {
      return {}
    },
  }
}

/**
 * The edit driver: send the first state, edit it with every later one.
 *
 * @param bot - the adapter.
 * @returns the driver.
 */
export function createMessageEditDriver(bot: TelegramBot): StreamDriver {
  const interval = () => bot.config.stream.editIntervalMs
  return {
    strategy: 'edit',
    async open(_first, payload, ctx) {
      const part = await sendPayload(bot, payload as TgPayload, ctx.target, sendContext(ctx))
      return newHandle(bot, ctx, [part], { kind: 'edit', last: Date.now() })
    },
    async tick(handle, change, ctx) {
      const state = handle.state as EditState
      await pace(state.last, interval(), ctx.signal)
      try {
        await editInPlace(bot, handle, change.payload as TgPayload)
      } finally {
        state.last = Date.now()
      }
    },
    async close(handle, last) {
      await editInPlace(bot, handle, last.payload as TgPayload)
    },
    budget() {
      return {}
    },
  }
}
