/**
 * Dispatchers: the innermost `im/message` listener, which hands a message no other listener handled to a dispatcher
 * session.
 *
 * Contract:
 * - **Scope.** Only a message no other listener handled reaches it. An own message (`sender.self`) or a message that
 *   does not address the bot is ignored, matching the default when no dispatcher is configured.
 * - **Selection.** A message goes to the dispatcher of its admitting source (`source.dispatch`, session key
 *   `im:dispatcher:<source id>`); a message whose source has none is ignored.
 * - **One session per dispatcher.** Every message a dispatcher takes goes to its one hosted session, owner
 *   {@link DISPATCHER_OWNER}, composed from its config. Its bindings accumulate: each chat it hears is added (writable
 *   when the admitting source is), the first chat being its home; a known chat refreshes only its write grant. The
 *   bindings live in the session record, so no other storage holds them. A session recorded with another composition
 *   (agent preset, model route, working directory, tool restriction) is reset with reason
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
import type {
  ImBinding, ImChat, ImComposition, ImMessageEvent, ImOutcome, ImSessionRecord, ImSessions, ImSourceConfig, ImSourceDispatch,
} from './api.ts'
import { ImError } from './error.ts'
import { escapeAttribute } from './format.ts'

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

/** The session host calls a dispatcher makes. */
export type ImDispatcherSessions = Pick<ImSessions, 'ensure' | 'get' | 'of' | 'deliveredTo' | 'reset'>

/** Reset reason of a dispatcher session whose agent preset, model route, working directory or restriction changed. */
export const COMPOSITION_RESET_REASON = 'dispatcher:composition'

/**
 * The serialized binding updates of one dispatcher session: chats dispatch in parallel, but each update reads the
 * record another update may be writing, so they run one at a time. A rule provided again with the same id gets a new
 * {@link ImDispatcher} on the same queue.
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

/** One dispatcher: decides, binds and delivers into its one session; owns no storage of its own. */
export class ImDispatcher {
  /**
   * @param key - the session key of its one session.
   * @param config - the resolved dispatcher configuration.
   * @param sessions - the session host the dispatcher session lives in.
   * @param bindings - the binding updates of the session, shared with the dispatchers that served it before.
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
   * Create or refresh the dispatcher session with the event's chat among its bindings. A session whose recorded
   * composition differs from this dispatcher's is reset first, so the next message runs on the new composition.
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
        bindings: bindingsWith(known?.bindings ?? [], event),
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
  private readonly bySource = new Map<string, ImDispatcher>()
  /**
   * Binding updates by session key. A queue outlives the rule it served, so a rule withdrawn and provided again keeps
   * serializing with the updates its earlier dispatcher started; there is one per rule id the host has seen.
   */
  private readonly queues = new Map<string, ImBindingQueue>()

  /** @param sessions - the session host the dispatcher sessions live in. */
  constructor(private readonly sessions: ImDispatcherSessions) {}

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
    const dispatcher = present ? this.build(source) : undefined
    if (dispatcher === undefined) this.bySource.delete(source.id)
    else this.bySource.set(source.id, dispatcher)
  }

  /**
   * Dispatch one message no other listener handled.
   * @param event - the waterfall argument of the message.
   * @returns the outcome of the source's dispatcher, else `ignored`.
   */
  handle(event: ImMessageEvent): Promise<ImOutcome> {
    const dispatcher = this.bySource.get(event.source.id)
    return dispatcher === undefined ? Promise.resolve({ kind: 'ignored' }) : dispatcher.handle(event)
  }

  /**
   * Text of the dispatcher prompt section for one agent.
   * @param agent - the agent of the assembly; absent on diagnostics.
   * @returns the guidance of the dispatcher whose session the agent runs, '' for every other agent.
   */
  guidance(agent: Agent | undefined): string {
    const key = agent === undefined ? undefined : this.sessions.of(agent.session.id)?.key
    if (key === undefined) return ''
    for (const dispatcher of this.bySource.values()) if (dispatcher.key === key) return dispatcher.config.prompt
    return ''
  }
}

/** The known bindings with the event's chat added (or its write grant refreshed); the first chat is the home. */
function bindingsWith(bindings: readonly ImBinding[], event: ImMessageEvent): ImBinding[] {
  const chat = event.message.chat.key
  const writable = event.source.writable
  if (bindings.some(binding => binding.chat === chat)) {
    return bindings.map(binding => (binding.chat === chat ? { ...binding, writable } : binding))
  }
  return [...bindings, { chat, writable, ...bindings.length === 0 ? { home: true } : {} }]
}
