/** Bot list state of the IM bots page and the Remote actions it takes. */
import type { TypertClientRemote } from '@deepseek-ai/dsh-typert-protocol'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {
  ImBotCreateRequest, ImBotId, ImBotReadinessView, ImBotUpdateRequest, ImBotView, ImConnectorSnapshot,
  ImProvisionFrame, ImProvisionStart,
} from '../types.ts'

/** The generated `imConnector` Remote namespace. */
export type ImConnectorRemote = TypertClientRemote['imConnector']

/** What the bot page shows: the last snapshot read and how the latest read went. */
export interface ImBotsState {
  /** `loading` before the first read settles, `ready` after a successful read, `failed` after a failed one. */
  readonly phase: 'loading' | 'ready' | 'failed'
  /** The last snapshot read successfully, kept while a later read fails. */
  readonly snapshot: ImConnectorSnapshot | undefined
}

/** One named choice of a dispatcher field. */
export interface DispatchOption {
  readonly id: string
  readonly name: string
}

/** One provider route and its models. */
export interface DispatchProvider extends DispatchOption {
  readonly models: readonly DispatchOption[]
}

/**
 * The agent presets and models a dispatcher can use. A list is undefined when the Host could not report it; the page
 * then takes the value as typed text.
 */
export interface DispatchChoices {
  readonly presets: readonly DispatchOption[] | undefined
  readonly providers: readonly DispatchProvider[] | undefined
}

/** Readers of the Host's preset roster and model catalog. */
export interface DispatchChoiceReaders {
  /**
   * Read the agent presets.
   * @returns the presets, or undefined when the Host cannot list them.
   */
  presets(): Promise<readonly DispatchOption[] | undefined>
  /**
   * Read the routable models.
   * @returns the providers with their models, or undefined when the Host cannot list them.
   */
  providers(): Promise<readonly DispatchProvider[] | undefined>
}

/** One provisioning run the page started. */
export interface ProvisionRun {
  /** Resolves with the stored bot, or rejects with the run's failure. */
  readonly done: Promise<ImBotView>
  /** Abort the run; `done` then rejects. */
  cancel(): void
}

/**
 * Bot list state shared by every open bot page, refreshed after each mutation, on demand, and on the Host's interval
 * while a page watches it.
 */
export class ImBotsModel {
  /** The state pages render. */
  readonly store: SnapshotStore<ImBotsState> = createSnapshotStore<ImBotsState>({ phase: 'loading', snapshot: undefined })
  private readonly lifetime = new AbortController()
  private reading: Promise<void> | undefined
  /** Count of requested reads; a read that observed an older count reads again. */
  private requested = 0
  private watchers = 0
  private timer: ReturnType<typeof setTimeout> | undefined

  /**
   * @param remote - the `imConnector` Remote namespace.
   * @param choices - readers of the dispatcher choices.
   */
  constructor(private readonly remote: ImConnectorRemote, private readonly choices: DispatchChoiceReaders) {}

  /**
   * Read the snapshot again; a call during a read schedules one more read after it.
   * @returns settles once the latest requested read settled.
   */
  refresh(): Promise<void> {
    this.requested += 1
    if (this.reading !== undefined) return this.reading
    this.reading = this.read().finally(() => {
      this.reading = undefined
      this.schedule()
    })
    return this.reading
  }

  /**
   * Keep the snapshot fresh while the caller shows it.
   * @returns the function that stops watching.
   */
  watch(): () => void {
    this.watchers += 1
    if (this.watchers === 1) void this.refresh()
    let watching = true
    return () => {
      if (!watching) return
      watching = false
      this.watchers -= 1
      if (this.watchers === 0) clearTimeout(this.timer)
    }
  }

  /**
   * Store a bot from credentials.
   * @param request - the bot's fields and secret.
   * @returns the stored bot.
   * @throws the Remote failure.
   */
  async create(request: ImBotCreateRequest): Promise<ImBotView> {
    return await this.mutate(this.remote.create(request, this.lifetime.signal))
  }

  /**
   * Replace fields of one bot.
   * @param id - the bot id.
   * @param patch - the fields to replace.
   * @throws the Remote failure.
   */
  async update(id: ImBotId, patch: ImBotUpdateRequest): Promise<void> {
    await this.mutate(this.remote.update(id, patch, this.lifetime.signal))
  }

  /**
   * Replace the secret of one bot.
   * @param id - the bot id.
   * @param secret - the new application secret.
   * @throws the Remote failure.
   */
  async setSecret(id: ImBotId, secret: string): Promise<void> {
    await this.mutate(this.remote.setSecret(id, secret, this.lifetime.signal))
  }

  /**
   * Delete one bot.
   * @param id - the bot id.
   * @throws the Remote failure.
   */
  async remove(id: ImBotId): Promise<void> {
    await this.mutate(this.remote.removeBot(id, this.lifetime.signal))
  }

  /**
   * Ask the platform whether one bot's application is ready.
   * @param id - the bot id.
   * @param signal - aborts the inspection.
   * @returns the readiness report.
   * @throws the Remote failure.
   */
  async check(id: ImBotId, signal: AbortSignal): Promise<ImBotReadinessView> {
    const result = await this.remote.check(id, AbortSignal.any([signal, this.lifetime.signal]))
    if (!result.ok) throw result.error
    return result.value
  }

  /**
   * Start a provisioning run.
   * @param request - the bot's fields.
   * @param onNotice - receives each notice; a later one replaces an earlier one.
   * @returns the run.
   */
  provision(request: ImProvisionStart, onNotice: (notice: Extract<ImProvisionFrame, { kind: 'notice' }>) => void): ProvisionRun {
    const controller = new AbortController()
    const handle = this.remote.provision(request, AbortSignal.any([controller.signal, this.lifetime.signal]))
    const done = (async () => {
      for await (const frame of handle) {
        if (frame.kind === 'created') {
          await this.refresh()
          return frame.bot
        }
        onNotice(frame)
      }
      throw new Error('The provisioning stream ended without a bot.')
    })()
    return { done, cancel: () => { controller.abort(); handle.dispose() } }
  }

  /**
   * Read the agent presets and models a dispatcher can use.
   * @returns both lists; a list the Host cannot report is undefined.
   */
  async dispatchChoices(): Promise<DispatchChoices> {
    const [presets, providers] = await Promise.all([this.choices.presets(), this.choices.providers()])
    return { presets, providers }
  }

  /** Stop reading and cancel every pending request. */
  dispose(): void {
    this.lifetime.abort()
    clearTimeout(this.timer)
  }

  private async read(): Promise<void> {
    let observed: number
    do {
      observed = this.requested
      const result = await this.remote.snapshot(this.lifetime.signal)
      if (this.lifetime.signal.aborted) return
      const { snapshot } = this.store.getSnapshot()
      this.store.set(result.ok ? { phase: 'ready', snapshot: result.value } : { phase: 'failed', snapshot })
    } while (observed !== this.requested)
  }

  private schedule(): void {
    clearTimeout(this.timer)
    const { snapshot } = this.store.getSnapshot()
    if (this.watchers === 0 || snapshot === undefined || this.lifetime.signal.aborted) return
    this.timer = setTimeout(() => { void this.refresh() }, snapshot.refreshIntervalMs)
  }

  private async mutate<T>(operation: Promise<{ ok: true; value: T } | { ok: false; error: Error }>): Promise<T> {
    const result = await operation
    if (!result.ok) throw result.error
    await this.refresh()
    return result.value
  }
}
