/** Bot list state of the IM bots page and the Remote actions it takes. */
import type { TypertClientRemote } from '@deepseek-ai/dsh-typert-protocol'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {
  ImBotCreateRequest, ImBotId, ImBotReadinessView, ImBotUpdateRequest, ImBotView, ImConnectorSnapshot,
  ImProvisionFrame, ImProvisionStart,
} from '../types.ts'

/** The generated `imConnector` Remote namespace. */
export type ImConnectorRemote = TypertClientRemote['imConnector']

/** What the bot page shows: the latest snapshot the Host streamed and whether the stream delivers. */
export interface ImBotsState {
  /**
   * `loading` before the first snapshot arrives, `ready` while the stream delivers, `failed` while its connection is
   * lost or after it ended for good.
   */
  readonly phase: 'loading' | 'ready' | 'failed'
  /** The latest snapshot, kept while the stream does not deliver. */
  readonly snapshot: ImConnectorSnapshot | undefined
}

/** One logical `watch` stream that reconnects across connection losses, as `ctx.remote.$stream` provides it. */
export interface ImBotsStream extends AsyncIterable<{ readonly value: ImConnectorSnapshot; accept(): void }> {
  /** Stop following; resolves once the stream closed. */
  dispose(): Promise<void>
}

/**
 * Open one logical `watch` stream.
 * @param open - opens one generation of the Host stream.
 * @param carrierFailed - called when a generation lost its connection, before the stream reconnects.
 * @returns the stream.
 */
export type ImBotsStreamOpener = (
  open: (signal: AbortSignal) => AsyncIterable<ImConnectorSnapshot>,
  carrierFailed: () => void,
) => ImBotsStream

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
 * Bot list state shared by every open bot page and the bundle summary. While at least one of them watches, the model
 * follows the Host's `watch` stream; mutations change the list through that stream, never by reading it again.
 */
export class ImBotsModel {
  /** The state pages render. */
  readonly store: SnapshotStore<ImBotsState> = createSnapshotStore<ImBotsState>({ phase: 'loading', snapshot: undefined })
  private readonly lifetime = new AbortController()
  private stream: ImBotsStream | undefined
  private watchers = 0

  /**
   * @param remote - the `imConnector` Remote namespace.
   * @param choices - readers of the dispatcher choices.
   * @param openStream - opens the logical `watch` stream.
   */
  constructor(
    private readonly remote: ImConnectorRemote,
    private readonly choices: DispatchChoiceReaders,
    private readonly openStream: ImBotsStreamOpener,
  ) {}

  /**
   * Follow the Host's bots while the caller shows them; the first watcher opens the stream and the last one closes it.
   * @returns the function that stops watching.
   */
  watch(): () => void {
    this.watchers += 1
    if (this.watchers === 1) this.follow()
    let watching = true
    return () => {
      if (!watching) return
      watching = false
      this.watchers -= 1
      if (this.watchers === 0) void this.close()
    }
  }

  /**
   * Follow the Host again after the stream ended for good, such as when the Remote was reloaded; does nothing while
   * nobody watches.
   * @returns settles once the previous stream closed and the new one opened.
   */
  async refresh(): Promise<void> {
    if (this.watchers === 0 || this.lifetime.signal.aborted) return
    await this.close()
    if (this.watchers > 0 && this.stream === undefined) this.follow()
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
        if (frame.kind === 'created') return frame.bot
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

  /** Stop following and cancel every pending request. */
  dispose(): void {
    this.lifetime.abort()
    void this.close()
  }

  private follow(): void {
    if (this.lifetime.signal.aborted) return
    const stream = this.openStream(signal => this.remote.watch(signal), () => { this.patch(stream, { phase: 'failed' }) })
    this.stream = stream
    void this.consume(stream)
  }

  private async consume(stream: ImBotsStream): Promise<void> {
    try {
      for await (const item of stream) {
        // An item the stream yielded just before it was closed must not reach the page.
        if (this.stream !== stream) return
        this.patch(stream, { phase: 'ready', snapshot: item.value })
        item.accept()
      }
    } catch {
      // A terminal failure keeps the last snapshot; the page offers to follow again.
      this.patch(stream, { phase: 'failed' })
      return
    }
    // The Host ended the stream, such as when its Remote was withdrawn.
    this.patch(stream, { phase: 'failed' })
  }

  private async close(): Promise<void> {
    const stream = this.stream
    this.stream = undefined
    await stream?.dispose()
  }

  /** Apply a change from one stream, unless another stream replaced it or the model was disposed. */
  private patch(stream: ImBotsStream, change: Partial<ImBotsState>): void {
    if (this.stream !== stream || this.lifetime.signal.aborted) return
    this.store.set({ ...this.store.getSnapshot(), ...change })
  }

  private async mutate<T>(operation: Promise<{ ok: true; value: T } | { ok: false; error: Error }>): Promise<T> {
    const result = await operation
    if (!result.ok) throw result.error
    return result.value
  }
}
