/** Independent task preferences over the conversation and one shared auxiliary model. */
import { addAbortListener } from 'node:events'
import { isDeepStrictEqual } from 'node:util'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { Context, Service, type Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { HarnessError, LlmError, type ConfigureCall, type LlmCallConfig } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-settings'
import { exact, reasoningEffort, SLOT_PREFIX } from './preference.ts'
import type { AuxiliarySlotDescriptor, AuxiliaryTaskPreference } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Live preferences for plugin-declared auxiliary tasks. */
    auxiliaryModel: AuxiliaryModel
  }
}

type Route = Pick<LlmCallConfig, 'provider' | 'model'>

type Conversation = Route | (() => Promise<Route | undefined>)

type AuxiliaryModelErrorCode = 'AUXILIARY_MODEL_UNAVAILABLE' | 'AUXILIARY_TASK_CONFLICT'

/** A missing conversation model or a duplicate task declaration. */
export class AuxiliaryModelError extends HarnessError {
  declare readonly code: AuxiliaryModelErrorCode

  constructor(message: string, code: AuxiliaryModelErrorCode) {
    super(message, code)
    this.name = 'AuxiliaryModelError'
  }
}

/** Shared default for all tasks that follow the auxiliary model. */
export interface Config {
  /** Automatic selects the first listed candidate, then the caller's conversation. */
  model: Volatile<Route | 'automatic'>
  /** Preferred level for tasks that inherit the shared model's effort. */
  reasoningEffort: Volatile<string | undefined>
  /** Deployment order for Automatic. Missing entries allow the next candidate. */
  candidates: readonly Route[]
}

/** A captured selection. Only the provider bound by prepareCall determines supported effort. */
export interface AuxiliarySelection {
  /** Exact provider and model, without conversation sampling controls. */
  readonly route: Route
  /** Requested preference for cache keys before a provider is contacted. */
  readonly requestedEffort?: string
  /** Compose with prepareCall controls. An unsupported task override rejects before dispatch. */
  readonly configure: ConfigureCall
}

/** A caller samples its current preference once per operation. */
export interface AuxiliarySlot {
  /**
   * Resolve a route without inheriting conversation sampling controls.
   * @param conversation - caller's current provider and model or a lazy reader used only on conversation routes.
   * @param signal - cancels model discovery.
   * @returns the route and effort policy to use during call preparation.
   * @throws If discovery fails, the required conversation is missing, or the caller cancels.
   */
  resolve(conversation?: Conversation, signal?: AbortSignal): Promise<AuxiliarySelection>
}

function conflict(id: string): AuxiliaryModelError {
  return new AuxiliaryModelError(`Conflicting declarations for auxiliary task "${id}"`, 'AUXILIARY_TASK_CONFLICT')
}

function capture(
  task: AuxiliarySlotDescriptor, target?: Route, effort?: string, inherited?: (message: string) => void,
): AuxiliarySelection {
  if (!target) throw new AuxiliaryModelError('Select a conversation model or set an auxiliary model.', 'AUXILIARY_MODEL_UNAVAILABLE')
  const { provider, model } = target
  return {
    route: { provider, model },
    ...effort === undefined ? {} : { requestedEffort: effort },
    configure(controls, info) {
      const levels = info.reasoning?.efforts
      if (effort !== undefined) {
        const supported = levels?.find(item => item.id === effort)
        if (supported) return { ...controls, reasoningEffort: supported.id }
        const message = `${task.id}: ${provider}/${model} does not support reasoning effort "${effort}"`
        if (!inherited) throw new LlmError(message, 'UNSUPPORTED_REASONING_EFFORT')
        inherited(message)
      }
      const lowest = task.defaultEffort === 'lowest' ? levels?.[0] : undefined
      return lowest ? { ...controls, reasoningEffort: lowest.id } : controls
    },
  }
}

/** Profile preferences and active declarations for auxiliary tasks. */
export class AuxiliaryModel extends Service {
  static inject = ['llm']
  static Config = z.object({
    model: z.union(['automatic', exact]).default('automatic').volatile(),
    reasoningEffort: reasoningEffort.volatile(),
    candidates: z.array(exact).default([
      { provider: 'deepseek-account', model: 'deepseek-flash' },
      { provider: 'deepseek-official', model: 'deepseek-flash' },
    ]),
  })

  private readonly preferences = new Map<string, () => AuxiliaryTaskPreference>()
  private readonly tasks = new Map<string, AuxiliarySlotDescriptor[]>()
  private readonly lifetime = new AbortController()
  private readonly pending = new Set<Promise<boolean>>()
  private readonly lookups = new Map<string, Promise<boolean>>()

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'auxiliaryModel')
    const invalidate = () => { this.lookups.clear() }
    ctx.on('llm/adapters-updated', invalidate)
    ctx.on('llm/models-updated', invalidate)
    ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
    ctx.effect(() => async () => {
      this.lifetime.abort()
      await Promise.allSettled(this.pending)
    })
  }

  /**
   * Declare one task for the caller's lifetime. Compositions without this service use the conversation.
   * @param ctx - declaring plugin context.
   * @param task - stable task name, display label and default source.
   * @param page - use a visible bundle's row or opt into a built-in page for standalone and hidden plugins.
   * @returns a handle that follows service replacement and live preference edits.
   * @throws If an active owner already declares different metadata or policy for this id.
   */
  static bindSlot(ctx: Context, task: Omit<AuxiliarySlotDescriptor, 'settingsNs' | 'rowId'>, page: 'bundle' | 'builtin' = 'bundle'): AuxiliarySlot {
    const owner = ctx.fiber.entry?.options.id
    const rowId = page === 'bundle' ? owner : undefined
    const descriptor = { ...task, settingsNs: SLOT_PREFIX + task.id, ...rowId === undefined ? {} : { rowId } }
    ctx.get('auxiliaryModel')?.checkDeclaration(descriptor)
    let lastWarning: string | undefined
    const warn = (message: string) => {
      if (lastWarning === message) return
      lastWarning = message
      ctx.logger.warn(message)
    }
    const binding = ctx.inject(['auxiliaryModel'], (child) => {
      child.effect(() => child.auxiliaryModel.register(descriptor))
    })
    return {
      async resolve(conversation, signal) {
        signal?.throwIfAborted()
        const service = ctx.get('auxiliaryModel')
        if (!service) return capture(descriptor, typeof conversation === 'function' ? await conversation() : conversation)
        // A service installed after its callers can reject an incompatible declaration during injection.
        if (!service.tasks.get(task.id)?.includes(descriptor)) await binding.await()
        if (owner && !service.preferences.has(task.id)) {
          warn(`Missing or disabled ${descriptor.settingsNs} row for ${owner}. Using the declared model policy.`)
        }
        return service.select(descriptor, warn, conversation, signal)
      },
    }
  }

  /**
   * Read active task metadata without querying any provider.
   * @returns tasks in declaration order.
   */
  list(): AuxiliarySlotDescriptor[] { return [...this.tasks.values()].flatMap(owners => owners.slice(0, 1)) }

  /**
   * Preview Automatic against already loaded provider listings without contacting a provider.
   * @param catalog - advertised models by provider. A null list marks a provider lookup failure.
   * @returns the first listed route, 'conversation' after exhausting the candidates, or null on a blocked lookup.
   */
  previewAutomatic(
    catalog: ReadonlyMap<string, readonly { id: string }[] | null>,
  ): { provider: string; model: string } | 'conversation' | null {
    for (const { provider, model } of this.config.candidates) {
      const listing = catalog.get(provider)
      if (listing === null) return null
      if (listing?.some(item => item.id === model)) return { provider, model }
    }
    return 'conversation'
  }

  /**
   * Attach one independently configured preference row. The task may load before or after it.
   * @param task - stable name passed to bindSlot.
   * @param read - read this row's current model and effort at the start of each operation.
   * @returns a disposer that restores the task's declared defaults.
   * @throws If another row already supplies preferences for the same task.
   */
  registerPreference(task: string, read: () => AuxiliaryTaskPreference): () => void {
    if (this.preferences.has(task)) throw new AuxiliaryModelError(`Duplicate preferences for "${task}"`, 'AUXILIARY_TASK_CONFLICT')
    this.preferences.set(task, read)
    return () => { this.preferences.delete(task) }
  }

  private checkDeclaration(task: AuxiliarySlotDescriptor): void {
    const first = this.tasks.get(task.id)?.[0]
    if (first && !isDeepStrictEqual({ ...first, rowId: undefined }, { ...task, rowId: undefined })) {
      throw conflict(task.id)
    }
  }

  private register(task: AuxiliarySlotDescriptor): () => void {
    this.checkDeclaration(task)
    const owners = this.tasks.get(task.id) ?? []
    owners.push(task)
    this.tasks.set(task.id, owners)
    if (owners.length === 1) this.notify()
    return () => {
      const index = owners.indexOf(task)
      owners.splice(index, 1)
      if (owners.length === 0) this.tasks.delete(task.id)
      if (!owners.length || (index === 0 && owners[0]?.rowId !== task.rowId)) this.notify()
    }
  }

  private notify(): void {
    for (const listener of this.ctx.events.dispatch('emit', ['auxiliary-model/changed']) as Array<() => unknown>) {
      try { void Promise.resolve(listener()).catch((error: unknown) => { this.ctx.logger.error(error) }) }
      catch (error) { this.ctx.logger.error(error) }
    }
  }

  private async select(task: AuxiliarySlotDescriptor, warn: (message: string) => void, conversation?: Conversation, signal?: AbortSignal) {
    const active = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal
    active.throwIfAborted()
    const override = this.preferences.get(task.id)?.()
    const source = override?.model ?? task.defaultModel
    const selection = source === 'auxiliary' ? this.config.model.get() : source
    const inherit = source === 'auxiliary' && task.defaultEffort === 'inherit' && override?.reasoningEffort === undefined
    const effort = inherit ? this.config.reasoningEffort.get() : override?.reasoningEffort
    const selectRoute = (route?: Route) => capture(task, route, effort, inherit ? warn : undefined)
    if (typeof selection === 'object') return selectRoute(selection)
    const fallback = typeof conversation === 'function' ? conversation : conversation && { ...conversation }
    if (selection === 'automatic') {
      for (const { provider, model } of this.config.candidates) {
        const listed = await this.wait(provider, model, active)
        active.throwIfAborted()
        if (listed) return selectRoute({ provider, model })
      }
    }
    const route = typeof fallback === 'function' ? await fallback() : fallback
    active.throwIfAborted()
    return selectRoute(route)
  }

  /** Discovery can outlive a caller deadline. Drain outstanding provider work when the service stops. */
  private async wait(provider: string, model: string, signal: AbortSignal): Promise<boolean> {
    const key = JSON.stringify([provider, model])
    const started = this.lookups.get(key)
    const work = started ?? this.ctx.llm.isModelInCatalog(provider, model)
    if (!started) {
      this.lookups.set(key, work)
      this.pending.add(work)
      const forget = () => {
        this.pending.delete(work)
        if (this.lookups.get(key) === work) this.lookups.delete(key)
      }
      void work.then(forget, forget)
    }
    const cancelled = Promise.withResolvers<never>()
    using _listener = addAbortListener(signal, () => {
      cancelled.reject(signal.reason)
    })
    return await Promise.race([work, cancelled.promise])
  }
}

export default AuxiliaryModel
