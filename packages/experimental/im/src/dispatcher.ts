/**
 * Dispatchers: the innermost `im/message` listener, which hands a message no other listener handled to a dispatcher
 * session, plus the `im/resolve-chat` relaxation letting that session access any chat admitted by its active source.
 *
 * Contract:
 * - **Scope.** Only a message no other listener handled reaches it. An own message (`sender.self`) or a message that
 *   does not address the bot is ignored, matching the default when no dispatcher is configured.
 * - **Selection.** A message goes to the dispatcher of its admitting source (`source.dispatch`, session key
 *   `im:dispatcher:<source id>`); a message whose source has none is ignored.
 * - **One session per dispatcher.** Every message a dispatcher takes goes to its one hosted session, owner
 *   {@link DISPATCHER_OWNER}, composed from its config, with `chat` set to the first chat it hears (kept on later
 *   messages). Access to every chat admitted by its active source is granted through {@link ImDispatchers.resolveChat}
 *   on the `im/resolve-chat` waterfall instead of mutating per-chat binding arrays. A session recorded with another
 *   composition (agent preset, model route, working directory, tool restriction) is reset with reason
 *   {@link COMPOSITION_RESET_REASON} before the next message, so that message starts a session on the new one.
 * - **Delivery.** `event.deliver` keeps the host defaults (id = message key, content = the message, trigger = the
 *   message) with `mode: config.delivery`, `media: true`, and a `<im-chat …/>` header naming the chat, so the model
 *   knows which chat each message came from.
 * - **Prompt.** {@link ImDispatchers.guidance} is the text of the one dispatcher prompt section: the guidance of the
 *   dispatcher whose session the agent runs, and empty for every other agent.
 */
import { isAbsolute } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  splitKey, type ImChat, type ImComposition, type ImMessageEvent, type ImOutcome, type ImResolveChatRequest,
  type ImSessionRecord, type ImSessions, type ImSourceConfig, type ImSourceDispatch,
} from './api.ts'
import { ImError } from './error.ts'
import { escapeAttribute } from './format.ts'
import { admitsChat } from './intake.ts'
import { findKnownChat, type ImKnownChats } from './store.ts'

/** Prefix of every dispatcher session key. */
const DISPATCHER_KEY_PREFIX = 'im:dispatcher'
/** Owner name of the dispatcher session (and the outcome attribution of a dispatched message). */
export const DISPATCHER_OWNER = 'dispatcher'

/**
 * The header placed before a dispatched message: `<im-chat key="…" source="…" type="…" />`.
 * @param chat - the chat the message arrived in.
 * @returns the header line naming the chat key, admitting source and chat type.
 */
export function chatHeader(chat: ImChat): string {
  return `<im-chat key="${escapeAttribute(chat.key)}" source="${escapeAttribute(String(chat.source))}" `
    + `type="${escapeAttribute(chat.ref.type)}" />`
}

/**
 * Session key of the dispatcher of one source.
 * @param source - the source id.
 * @returns `im:dispatcher:<source id>`.
 */
export function sourceDispatcherKey(source: string): string {
  return `${DISPATCHER_KEY_PREFIX}:${source}`
}

/**
 * Extract the source id from a dispatcher session key (`im:dispatcher:<sourceId>`), or undefined otherwise.
 * @param key - session key to parse.
 * @returns the source id when `key` has the dispatcher prefix, otherwise undefined.
 */
export function dispatcherSourceId(key: string): string | undefined {
  const prefix = `${DISPATCHER_KEY_PREFIX}:`
  return key.startsWith(prefix) && key.length > prefix.length ? key.slice(prefix.length) : undefined
}

/** The session host calls a dispatcher makes. */
export type ImDispatcherSessions = Pick<ImSessions, 'ensure' | 'get' | 'of' | 'deliveredTo' | 'reset'>

/** Known-chat lookup used by {@link ImDispatchers.resolveChat} to resolve explicit chat targets. */
export type ImDispatcherChats = ImKnownChats

/** Reset reason of a dispatcher session whose agent preset, model route, working directory or restriction changed. */
export const COMPOSITION_RESET_REASON = 'dispatcher:composition'

/**
 * The serialized session updates of one dispatcher session: chats dispatch in parallel, so composition checks and
 * `ensure()` calls run one at a time. A rule provided again with the same id gets a new {@link ImDispatcher} on the
 * same queue.
 */
export class ImBindingQueue {
  private tail: Promise<unknown> = Promise.resolve()

  /**
   * Run one update after every earlier one settled.
   * @param update - the update.
   * @returns its result.
   */
  run<T>(update: () => Promise<T>): Promise<T> {
    const next = this.tail.then(update)
    this.tail = next.catch(() => {})
    return next
  }
}

/** One dispatcher: decides, ensures and delivers into its one session; owns no storage of its own. */
export class ImDispatcher {
  /**
   * @param key - the session key of its one session.
   * @param config - the resolved dispatcher configuration.
   * @param sessions - the session host the dispatcher session lives in.
   * @param bindings - the serialized update queue of the session, shared with earlier dispatchers for this key.
   * @throws ImError `configuration` when `cwd` is not absolute.
   */
  constructor(
    readonly key: string,
    readonly config: ImSourceDispatch,
    readonly sessions: ImDispatcherSessions,
    private readonly bindings: ImBindingQueue = new ImBindingQueue(),
  ) {
    if (!isAbsolute(config.cwd)) {
      throw new ImError('configuration', `The IM dispatcher cwd ${JSON.stringify(config.cwd)} must be an absolute path.`)
    }
  }

  /**
   * Dispatch one message no other listener handled.
   * @param event - the waterfall argument of the message.
   * @returns `handled by dispatcher` with the dispatcher session, or `ignored` for an own or unaddressed message.
   */
  async handle(event: ImMessageEvent): Promise<ImOutcome> {
    const { message } = event
    if (message.sender.self || !message.addressed) return { kind: 'ignored' }
    const record = await this.ensure(event)
    const prior = this.sessions.deliveredTo(this.key, message.key)
    if (prior !== undefined) return { kind: 'handled', by: DISPATCHER_OWNER, sessions: [prior] }
    await event.deliver(record.sessionId, {
      mode: this.config.delivery, media: true, header: chatHeader(message.chat),
    })
    return { kind: 'handled', by: DISPATCHER_OWNER, sessions: [record.sessionId] }
  }

  /**
   * Create or refresh the dispatcher session with its default chat (first heard chat or existing `record.chat`).
   * A session whose recorded composition differs from this dispatcher's is reset first, so the next message runs on
   * the new composition.
   */
  private ensure(event: ImMessageEvent): Promise<ImSessionRecord> {
    const composition: ImComposition = {
      agentPreset: this.config.agentPreset, cwd: this.config.cwd,
      provider: this.config.provider, model: this.config.model,
      ...this.config.restrict === undefined ? {} : { restrict: this.config.restrict },
    }
    return this.bindings.run(async () => {
      let known = this.sessions.get(this.key)
      if (known !== undefined && !isDeepStrictEqual(known.composition, composition)) {
        await this.sessions.reset(this.key, COMPOSITION_RESET_REASON, { expectedGeneration: known.generation })
        known = this.sessions.get(this.key)
      }
      return await this.sessions.ensure({
        key: this.key,
        owner: DISPATCHER_OWNER,
        composition,
        chat: known?.chat ?? event.message.chat.key,
        output: this.config.output,
      })
    })
  }
}

/**
 * The dispatchers of the sources that configure one.
 *
 * A source's dispatcher is created when the source is added and dropped when it is removed; the intake dispatches no
 * message whose source is absent, so a dropped dispatcher receives none.
 */
export class ImDispatchers {
  private readonly bySource = new Map<string, { runner: ImDispatcher; source: ImSourceConfig }>()
  /**
   * Session update queues by session key. A queue outlives the rule it served, so a rule withdrawn and provided again
   * keeps serializing with the updates its earlier dispatcher started; there is one per rule id the host has seen.
   */
  private readonly queues = new Map<string, ImBindingQueue>()

  /**
   * @param sessions - the session host the dispatcher sessions live in.
   * @param chats - known-chat store used to resolve explicit targets on `im/resolve-chat`.
   */
  constructor(
    private readonly sessions: ImDispatcherSessions,
    private readonly chats: ImDispatcherChats,
  ) {}

  /**
   * Build the dispatcher of one source without registering it.
   * @param source - the source; one without `dispatch` has none.
   * @returns the dispatcher, or undefined when the source configures none.
   * @throws ImError `configuration` when its `cwd` is not absolute.
   */
  build(source: ImSourceConfig): ImDispatcher | undefined {
    if (source.dispatch === undefined) return undefined
    const key = sourceDispatcherKey(source.id)
    let queue = this.queues.get(key)
    if (queue === undefined) {
      queue = new ImBindingQueue()
      this.queues.set(key, queue)
    }
    return new ImDispatcher(key, source.dispatch, this.sessions, queue)
  }

  /**
   * Register or drop the dispatcher of one source.
   * @param source - the source.
   * @param present - true when the source was added, false when it was removed.
   */
  update(source: ImSourceConfig, present: boolean): void {
    const runner = present ? this.build(source) : undefined
    if (runner === undefined) this.bySource.delete(source.id)
    else this.bySource.set(source.id, { runner, source })
  }

  /**
   * Dispatch one message no other listener handled.
   * @param event - the waterfall argument of the message.
   * @returns the outcome of the source's dispatcher, else `ignored`.
   */
  handle(event: ImMessageEvent): Promise<ImOutcome> {
    const entry = this.bySource.get(event.source.id)
    return entry === undefined ? Promise.resolve({ kind: 'ignored' }) : entry.runner.handle(event)
  }

  /**
   * Active source rule registered for a dispatcher source id, or `undefined` when absent.
   * @param sourceId - admission source id.
   * @returns the active dispatcher source rule, or `undefined`.
   */
  sourceFor(sourceId: string): ImSourceConfig | undefined {
    return this.bySource.get(sourceId)?.source
  }

  /**
   * `im/resolve-chat` handler for dispatcher sessions: relaxes a dispatcher session (`owner === 'dispatcher'`,
   * `key === 'im:dispatcher:<sourceId>'`) to access chats admitted by its active source while enforcing that source's
   * chat scope and `writable` flag on both explicit and default targets.
   * @param request - chat resolution request on the `im/resolve-chat` waterfall.
   * @param next - inner waterfall continuation.
   * @returns the resolved target chat.
   */
  async resolveChat(request: ImResolveChatRequest, next: () => Promise<ImChat>): Promise<ImChat> {
    if (request.session.owner !== DISPATCHER_OWNER) return await next()
    const sourceId = dispatcherSourceId(request.session.key)
    if (sourceId === undefined) return await next()
    const entry = this.bySource.get(sourceId)
    if (entry === undefined) return await next()
    let resolved: ImChat
    if (request.requested !== undefined) {
      let preferredBot: string | undefined
      if (request.session.chat !== undefined) preferredBot = splitKey(request.session.chat).bot
      else if (entry.source.bot !== '*') preferredBot = entry.source.bot
      const candidate = findKnownChat(
        this.chats, request.requested, preferredBot, chat => admitsChat(entry.source, chat.bot, chat.ref),
      )
      resolved = candidate ?? await next()
    } else if (request.kind === 'output' && request.trigger !== undefined) {
      resolved = this.chats.chat(request.trigger.chat.key) ?? request.trigger.chat
    } else {
      resolved = await next()
    }
    if (!admitsChat(entry.source, resolved.bot, resolved.ref)) {
      throw new ImError('access', `Chat ${resolved.key} is not admitted by dispatcher source ${entry.source.id}.`)
    }
    if ((request.kind === 'write' || request.kind === 'output') && !entry.source.writable) {
      throw new ImError('access', `Chat ${resolved.key} is read-only.`)
    }
    return resolved
  }

  /**
   * Text of the dispatcher prompt section for one agent.
   * @param agent - the agent of the assembly; absent on diagnostics.
   * @returns the guidance of the dispatcher whose session the agent runs, '' for every other agent.
   */
  guidance(agent: Agent | undefined): string {
    const key = agent === undefined ? undefined : this.sessions.of(agent.session.id)?.key
    if (key === undefined) return ''
    for (const { runner } of this.bySource.values()) if (runner.key === key) return runner.config.prompt
    return ''
  }
}
