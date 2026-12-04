/**
 * `@deepseek-ai/dsh-im-connector` — IM bots created at run time. Platform plugins register how a bot of
 * their platform runs; the connector stores each bot's record and secret, runs every enabled bot as one adapter
 * instance in the context of its platform's plugin, and provides the bot's admission rule to `ctx.im.sources`.
 *
 * Contract:
 * - **Records and secrets.** A bot record lives in the `im_connector` storage domain; its secret is the credential
 *   record `im-connector/<bot id>` (`{ kind: 'grant', payload: { secret } }`). Creation writes the secret first and
 *   removes it again when the record cannot be written; removal deletes the record first.
 * - **Admission.** Every enabled bot provides one rule (`id: im-connector:<bot id>`, `bot: <satori id>`) from its
 *   `access`, whether or not its platform is registered, so messages it admitted before a restart find their rule.
 * - **Running.** A bot runs while it is enabled and its platform is registered. Its adapter instance belongs to the
 *   context of the plugin that registered the platform: withdrawing the registration stops every bot of the platform.
 *   Changing a bot's options or secret restarts its adapter; changing its label or access does not.
 * - **Conflicts.** A bot whose Satori id another plugin already mounts does not start and reports `conflict`.
 * - **Provisioning.** A platform with a `provision` hook creates the platform application through a conversation with
 *   the human; the connector then stores the bot as `create` does. Withdrawing the registration aborts its runs.
 * - **Ordering.** Mutations and adapter starts and stops run one at a time, in call order; a provisioning run waits
 *   for the human outside that order and enters it only to store its bot.
 * - **Observation.** `observe` listeners run after each settled operation, when a bot starts loading, and when the
 *   Satori login of a stored bot is added, updated or removed; they reread the state themselves.
 */
import { randomBytes } from 'node:crypto'
import { type Context, type Fiber, Service } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-im-core'
import type {} from '@deepseek-ai/dsh-credentials'
import type { ImSourceInput } from '@deepseek-ai/dsh-im'
import type {} from '@deepseek-ai/dsh-storage-domain'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ImConnectorError } from './error.ts'
import { botCredentialKey, botSourceId } from './keys.ts'
import { connectorDomain, type ConnectorDomain } from './state.ts'
import type {
  ImBot, ImBotAccess, ImBotId, ImBotInput, ImBotPatch, ImBotReadiness, ImBotState, ImConnectorPlatform, ImProvisionRequest,
} from './types.ts'

export * from './types.ts'
export { ImConnectorError } from './error.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Run-time IM bots: platform registrations, bot records and secrets, adapters and admission rules. */
    imConnector: ImConnector
  }
}

/** One active platform registration and the context its bots run in. */
interface Registration {
  platform: ImConnectorPlatform
  ctx: Context
  /** Aborted when the registration is withdrawn; ends its provisioning runs and readiness checks. */
  controller: AbortController
}

/** The adapter instance of one running bot. */
interface Run {
  fiber: Fiber
  /** Revision of the bot's options and secret it started with. */
  revision: number
  registration: Registration
}

/** Everything the connector holds for one stored bot. */
interface Entry {
  bot: ImBot
  state: ImBotState
  /** Revision of the bot's options and secret; a run with an older revision restarts. */
  revision: number
  /** Withdraws the bot's admission rule; absent while the bot is disabled. */
  withdraw?: (() => void) | undefined
  run?: Run | undefined
}

/** Secret payload of a bot's credential record. */
interface SecretPayload {
  secret: string
}

/** Whether a credential payload is the one the connector writes. */
function isSecretPayload(value: unknown): value is SecretPayload {
  return typeof value === 'object' && value !== null && typeof (value as Record<string, unknown>).secret === 'string'
}

/** Run-time IM bots. */
export class ImConnector extends Service {
  static inject = ['im', 'satori', 'storageDomain', 'credentials']

  /** The service's own context; `this.ctx` inside a method is the caller's. */
  private readonly home: Context
  private domain: ConnectorDomain | undefined
  private readonly entries = new Map<ImBotId, Entry>()
  private readonly registrations = new Map<string, Registration>()
  private queue: Promise<unknown> = Promise.resolve()
  private readonly listeners = new Set<() => void>()

  constructor(ctx: Context) {
    super(ctx, 'imConnector')
    this.home = ctx
    // A stored bot's adapter reports its connection status and its own user through its Satori login.
    for (const event of ['login-added', 'login-updated', 'login-removed'] as const) {
      ctx.on(event, (session) => {
        const { id } = session.bot
        if (this.list().some(bot => bot.satoriId === id)) this.changed()
      })
    }
  }

  async* [Service.init](): AsyncGenerator<() => Promise<void>, void> {
    const domain = await this.home.storageDomain.open(connectorDomain)
    this.domain = domain
    for (const [id, bot] of domain.table('bots').entries()) {
      const entry: Entry = { bot, state: bot.enabled ? { kind: 'unavailable' } : { kind: 'stopped' }, revision: 0 }
      this.entries.set(id, entry)
      try {
        this.provideSource(entry)
      } catch (error) {
        // A record the IM host refuses admits no chat; the other bots still start.
        this.home.logger.error('im-connector: the admission rule of bot %s was refused: %s', id, messageOf(error))
      }
    }
    yield async () => {
      this.domain = undefined
      await this.queue
      // A platform registered from a context that does not depend on this service outlives it.
      for (const entry of this.entries.values()) {
        await this.stop(entry)
        entry.withdraw?.()
        entry.withdraw = undefined
      }
      await domain.close()
    }
  }

  /**
   * Register one platform until the returned function withdraws it. Its enabled bots start in the caller's context;
   * withdrawing the registration stops them.
   * @param platform - the platform; its id is unique among active registrations.
   * @returns the function that withdraws the registration and resolves once its bots stopped.
   * @throws ImConnectorError `conflict` when a registration with the same id is active.
   */
  registerPlatform<O>(platform: ImConnectorPlatform<O>): () => Promise<void> {
    if (this.registrations.has(platform.id)) {
      throw new ImConnectorError('conflict', `IM connector platform ${platform.id} is already registered.`)
    }
    const registration: Registration = { platform, ctx: this.ctx, controller: new AbortController() }
    this.registrations.set(platform.id, registration)
    void this.enqueue(() => this.reconcilePlatform(platform.id))
    let withdrawn: Promise<void> | undefined
    return () => {
      if (withdrawn === undefined) {
        this.registrations.delete(platform.id)
        registration.controller.abort(new ImConnectorError('unavailable', `IM connector platform ${platform.id} was withdrawn.`))
        withdrawn = this.enqueue(() => this.reconcilePlatform(platform.id))
      }
      return withdrawn
    }
  }

  /**
   * Follow changes of the platforms, the stored bots and their run states.
   * @param listener - runs after each change; it reads the new state itself and must not throw.
   * @returns the function that stops following.
   */
  observe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Ids of the active platform registrations.
   * @returns the platform ids, in registration order.
   */
  platforms(): string[] {
    return [...this.registrations.keys()]
  }

  /**
   * Every stored bot.
   * @returns the bots, in creation order.
   */
  list(): ImBot[] {
    return [...this.entries.values()].map(entry => entry.bot)
  }

  /**
   * One stored bot.
   * @param id - the bot id.
   * @returns the bot, or undefined when none carries that id.
   */
  get(id: ImBotId): ImBot | undefined {
    return this.entries.get(id)?.bot
  }

  /**
   * Run state of one bot.
   * @param id - the bot id.
   * @returns its state; a running bot reports the current Satori status of its adapter and its own user's avatar.
   * @throws ImConnectorError `not-found` for an unknown bot.
   */
  state(id: ImBotId): ImBotState {
    const { bot, state } = this.require(id)
    if (state.kind !== 'running') return state
    const running = this.home.bots.find(candidate => candidate.id === bot.satoriId)
    const avatar = running?.user?.avatar
    return { kind: 'running', status: running?.status, ...avatar === undefined ? {} : { avatar } }
  }

  /**
   * Create and store one bot, and start it when it is enabled and its platform is registered.
   * @param input - the bot's fields and secret.
   * @returns the stored bot.
   * @throws ImConnectorError `unavailable` when the platform is not registered, `configuration` for an empty label,
   *   application id or secret, options the platform refuses or access the IM host refuses as an admission rule,
   *   `conflict` when a bot of the same Satori id exists. Nothing is stored when it throws.
   */
  create(input: ImBotInput): Promise<ImBot> {
    return this.store(input)
  }

  /** Store and start one bot; a `signal` aborted before the bot is stored withdraws it. */
  private store(input: ImBotInput, signal?: AbortSignal): Promise<ImBot> {
    return this.enqueue(async () => {
      signal?.throwIfAborted()
      const registration = this.registrationOf(input.platform)
      if (!input.label.trim() || !input.appId.trim() || !input.secret) {
        throw new ImConnectorError('configuration', 'An IM connector bot requires a label, an application id and a secret.')
      }
      const options = input.options ?? {}
      resolveOptions(registration.platform, options)
      const satoriId = registration.platform.satoriId(input.appId)
      if (this.list().some(bot => bot.satoriId === satoriId)) {
        throw new ImConnectorError('conflict', `An IM connector bot for ${satoriId} already exists.`)
      }
      const domain = this.domainOf()
      const now = Date.now()
      const id = brandString<ImBotId>(`bot-${randomBytes(6).toString('hex')}`)
      this.checkAccess(id, satoriId, input.access)
      const bot: ImBot = {
        id, platform: input.platform, label: input.label, appId: input.appId, satoriId, options,
        ...input.owner === undefined ? {} : { owner: input.owner },
        enabled: input.enabled ?? true, access: input.access, createdAt: now, updatedAt: now,
      }
      await this.writeSecret(id, input.secret)
      try {
        // The secret write may outlast the caller; a withdrawn run leaves no bot and removes the secret below.
        signal?.throwIfAborted()
        await domain.table('bots').put(id, bot)
      } catch (error) {
        await this.deleteSecret(id)
        throw error
      }
      const entry: Entry = { bot, state: { kind: 'stopped' }, revision: 0 }
      this.entries.set(id, entry)
      this.provideSource(entry)
      await this.reconcile(entry)
      return bot
    })
  }

  /**
   * Create a platform application through the platform's provisioning conversation with the human, then store and
   * start a bot for it as {@link ImConnector.create} does. Other operations are not held back while the human answers.
   * @param request - the bot's fields, the surface that talks to the human, and the cancellation signal.
   * @returns the stored bot.
   * @throws ImConnectorError `unavailable` when the platform is not registered, is withdrawn during the run or
   *   provisions no applications, `configuration` for an empty label, options the platform refuses or an owner to
   *   admit that the platform did not report, and every
   *   error of {@link ImConnector.create}; the platform's own failure, a declined prompt or the aborted signal's
   *   reason otherwise.
   */
  async provision(request: ImProvisionRequest): Promise<ImBot> {
    const registration = this.registrationOf(request.platform)
    const { platform, controller } = registration
    if (platform.provision === undefined) {
      throw new ImConnectorError('unavailable', `IM connector platform ${platform.id} cannot create applications.`)
    }
    if (!request.label.trim()) throw new ImConnectorError('configuration', 'An IM connector bot requires a label.')
    const requested = request.options ?? {}
    const options = resolveOptions(platform, requested)
    const signal = request.signal === undefined ? controller.signal : AbortSignal.any([request.signal, controller.signal])
    signal.throwIfAborted()
    const { interaction } = request
    const logger = this.home.logger
    const provisioned = await platform.provision({
      options, label: request.label, signal,
      notify(notice) {
        try {
          interaction.notify(notice)
        } catch (error) {
          // A surface that cannot render a notice (its connection closed) loses the notice, never the run.
          logger.warn('im-connector: the interaction surface failed to render a notice: %s', messageOf(error))
        }
      },
      prompt: prompt => interaction.prompt(prompt),
    })
    signal.throwIfAborted()
    const { owner } = provisioned
    if (request.admitOwner === true && owner === undefined) {
      // Stored as given, the access would admit every sender rather than the person who scanned.
      throw new ImConnectorError('configuration', `IM connector platform ${platform.id} reported no owner to admit.`)
    }
    const admitted = request.admitOwner === true && owner !== undefined && !request.access.users.includes(owner)
    return await this.store({
      platform: request.platform, label: request.label, appId: provisioned.appId, secret: provisioned.secret,
      options: { ...requested, ...provisioned.options }, owner: provisioned.owner, enabled: request.enabled,
      access: admitted ? { ...request.access, users: [...request.access.users, owner] } : request.access,
    }, signal)
  }

  /**
   * Avatar of one platform user as a bot's application sees them.
   * @param id - the bot id.
   * @param userId - the user's platform id.
   * @returns the platform's image URL, or undefined when the platform is not registered or offers none.
   * @throws ImConnectorError `not-found` for an unknown bot.
   */
  userAvatar(id: ImBotId, userId: string): string | undefined {
    const { bot } = this.require(id)
    return this.registrations.get(bot.platform)?.platform.userAvatar?.(bot, userId)
  }

  /**
   * Inspect whether one bot's platform application is set up to run it.
   * @param id - the bot id.
   * @param signal - aborts the inspection.
   * @returns the platform's report, or `unknown` when the platform does not inspect applications.
   * @throws ImConnectorError `not-found` for an unknown bot, `unavailable` when its platform is not registered,
   *   `configuration` when its options are refused or its secret is missing.
   */
  async check(id: ImBotId, signal?: AbortSignal): Promise<ImBotReadiness> {
    const { bot } = this.require(id)
    const { platform, controller } = this.registrationOf(bot.platform)
    if (platform.check === undefined) {
      return { kind: 'unknown', error: `IM connector platform ${platform.id} does not inspect applications.` }
    }
    const options = resolveOptions(platform, bot.options)
    const secret = await this.readSecret(id)
    const checked = signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal])
    return await platform.check(bot, options, secret, checked)
  }

  /**
   * Replace fields of one stored bot. New options restart its adapter; a new label or access does not.
   * @param id - the bot id.
   * @param patch - the fields to replace.
   * @returns the stored bot.
   * @throws ImConnectorError `not-found` for an unknown bot, `configuration` for an empty label, options its
   *   registered platform refuses or access the IM host refuses; nothing is stored when it throws.
   */
  update(id: ImBotId, patch: ImBotPatch): Promise<ImBot> {
    return this.enqueue(async () => {
      const entry = this.require(id)
      const next: ImBot = {
        ...entry.bot,
        ...patch.label === undefined ? {} : { label: patch.label },
        ...patch.options === undefined ? {} : { options: patch.options },
        ...patch.enabled === undefined ? {} : { enabled: patch.enabled },
        ...patch.access === undefined ? {} : { access: patch.access },
        updatedAt: Date.now(),
      }
      if (!next.label.trim()) throw new ImConnectorError('configuration', 'An IM connector bot requires a label.')
      const registration = this.registrations.get(next.platform)
      if (patch.options !== undefined && registration !== undefined) resolveOptions(registration.platform, next.options)
      if (patch.access !== undefined) this.checkAccess(id, next.satoriId, next.access)
      await this.domainOf().table('bots').put(id, next)
      entry.bot = next
      if (patch.options !== undefined) entry.revision += 1
      if (patch.access !== undefined || patch.enabled !== undefined) this.provideSource(entry)
      await this.reconcile(entry)
      return next
    })
  }

  /**
   * Replace the secret of one bot and restart its adapter.
   * @param id - the bot id.
   * @param secret - the new application secret.
   * @throws ImConnectorError `not-found` for an unknown bot, `configuration` for an empty secret.
   */
  setSecret(id: ImBotId, secret: string): Promise<void> {
    return this.enqueue(async () => {
      const entry = this.require(id)
      if (!secret) throw new ImConnectorError('configuration', 'An IM connector bot requires a secret.')
      await this.writeSecret(id, secret)
      entry.revision += 1
      await this.reconcile(entry)
    })
  }

  /**
   * Stop and delete one bot, its admission rule and its secret. The platform application is left as it is.
   * @param id - the bot id.
   * @throws ImConnectorError `not-found` for an unknown bot.
   */
  remove(id: ImBotId): Promise<void> {
    return this.enqueue(async () => {
      const entry = this.require(id)
      const domain = this.domainOf()
      await this.stop(entry)
      await domain.table('bots').delete(id)
      this.entries.delete(id)
      entry.withdraw?.()
      await this.deleteSecret(id)
    })
  }

  /** Run one operation after every earlier one settled. */
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation).finally(() => { this.changed() })
    this.queue = next.catch(() => {})
    return next
  }

  /** Tell every observer that the state may have changed. */
  private changed(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch (error) {
        this.home.logger.warn('im-connector: an observer failed: %s', messageOf(error))
      }
    }
  }

  private require(id: ImBotId): Entry {
    const entry = this.entries.get(id)
    if (entry === undefined) throw new ImConnectorError('not-found', `No IM connector bot ${id} exists.`)
    return entry
  }

  private registrationOf(platform: string): Registration {
    const registration = this.registrations.get(platform)
    if (registration === undefined) {
      throw new ImConnectorError('unavailable', `IM connector platform ${platform} is not registered.`)
    }
    return registration
  }

  private domainOf(): ConnectorDomain {
    const domain = this.domain
    if (domain === undefined) throw new ImConnectorError('unavailable', 'The IM connector is stopped.')
    return domain
  }

  /** Provide, replace or withdraw the admission rule of one bot from its current record. */
  private provideSource(entry: Entry): void {
    entry.withdraw?.()
    entry.withdraw = undefined
    const { bot } = entry
    if (!bot.enabled) return
    entry.withdraw = this.home.im.sources.provide(sourceOf(bot.id, bot.satoriId, bot.access))
  }

  /**
   * Refuse access the IM host would not accept as an admission rule, before anything is stored.
   * @throws ImConnectorError `configuration` with the host's reason.
   */
  private checkAccess(id: ImBotId, satoriId: string, access: ImBotAccess): void {
    try {
      this.home.im.sources.check(sourceOf(id, satoriId, access))
    } catch (error) {
      throw new ImConnectorError('configuration', `Invalid access for IM connector bot ${id}: ${messageOf(error)}`, { cause: error })
    }
  }

  private async reconcilePlatform(platform: string): Promise<void> {
    for (const entry of [...this.entries.values()]) if (entry.bot.platform === platform) await this.reconcile(entry)
  }

  /** Start or stop the adapter of one bot so it matches the bot's record and its platform's registration. */
  private async reconcile(entry: Entry): Promise<void> {
    const { bot, run } = entry
    const registration = this.registrations.get(bot.platform)
    if (run !== undefined && (run.registration !== registration || run.revision !== entry.revision || !bot.enabled)) {
      await this.stop(entry)
    }
    if (!bot.enabled) entry.state = { kind: 'stopped' }
    else if (registration === undefined) entry.state = { kind: 'unavailable' }
    else if (entry.run === undefined) await this.start(entry, registration)
  }

  private async start(entry: Entry, registration: Registration): Promise<void> {
    const { bot } = entry
    if (this.home.bots.some(candidate => candidate.id === bot.satoriId)) {
      entry.state = { kind: 'conflict' }
      return
    }
    let config: unknown
    try {
      const secret = await this.readSecret(bot.id)
      config = registration.platform.adapterConfig(bot, resolveOptions(registration.platform, bot.options), secret)
    } catch (error) {
      entry.state = { kind: 'failed', error: messageOf(error) }
      return
    }
    entry.state = { kind: 'starting' }
    this.changed()
    const fiber = registration.ctx.plugin(registration.platform.adapter, config)
    entry.run = { fiber, revision: entry.revision, registration }
    try {
      await fiber.await()
      entry.state = { kind: 'running', status: undefined }
    } catch (error) {
      entry.state = { kind: 'failed', error: messageOf(error) }
    }
  }

  private async stop(entry: Entry): Promise<void> {
    const run = entry.run
    entry.run = undefined
    await run?.fiber.dispose()
  }

  private async readSecret(id: ImBotId): Promise<string> {
    const record = await this.home.credentials.readRecord(botCredentialKey(id))
    if (record?.kind !== 'grant' || !isSecretPayload(record.payload)) {
      throw new ImConnectorError('configuration', `The secret of IM connector bot ${id} is missing.`)
    }
    return record.payload.secret
  }

  private async writeSecret(id: ImBotId, secret: string): Promise<void> {
    const payload: SecretPayload = { secret }
    await this.home.credentials.modifyRecord(botCredentialKey(id), () => Promise.resolve({ kind: 'grant', payload }))
  }

  private async deleteSecret(id: ImBotId): Promise<void> {
    await this.home.credentials.deleteRecord(botCredentialKey(id))
  }
}

/** The admission rule of one bot's access. */
function sourceOf(id: ImBotId, satoriId: string, access: ImBotAccess): ImSourceInput {
  const { chats, users, writable, dispatch } = access
  return { id: botSourceId(id), bot: satoriId, chats, users, writable, ...dispatch === undefined ? {} : { dispatch } }
}

/**
 * Resolve a bot's stored options with its platform's schema.
 * @throws ImConnectorError `configuration` when the schema refuses them.
 */
function resolveOptions<O>(platform: ImConnectorPlatform<O>, options: Record<string, unknown>): O {
  try {
    return platform.options(options)
  } catch (error) {
    throw new ImConnectorError('configuration', `Invalid options for IM connector platform ${platform.id}: ${messageOf(error)}`, { cause: error })
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export default ImConnector
