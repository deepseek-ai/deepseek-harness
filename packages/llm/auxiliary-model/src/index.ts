/** Independent task preferences over the conversation and one shared auxiliary model. */
import { addAbortListener } from 'node:events'
import { isDeepStrictEqual } from 'node:util'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { Context, Service, type Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { HarnessError, LlmError, type LlmCallConfig, type LlmResolvedModelInfo, type ReasoningEffortId } from '@deepseek-ai/dsh-llm'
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
  /** Shared model and optional effort for tasks that select auxiliary. */
  default: Volatile<{
    /** Automatic prefers account Flash, then API-key Flash, then the conversation. */
    model: Route | 'automatic'
    /** Model-specific effort inherited by tasks without their own effort. */
    reasoningEffort?: string
  }>
}

/** A captured selection. Only the provider bound by prepareCall determines supported effort. */
export interface AuxiliarySelection {
  /** Exact provider and model, without conversation sampling controls. */
  readonly route: Route
  /** Requested preference for cache keys before a provider is contacted. */
  readonly requestedEffort?: string
  /**
   * Select the configured effort against the prepared call's capabilities.
   * @param model - metadata passed to the configure callback by the bound adapter.
   * @returns the supported override, or undefined to use the caller's policy.
   * @throws If a task explicitly pins a model and an unsupported effort.
   */
  readonly effortFor: (model: Readonly<LlmResolvedModelInfo>) => ReasoningEffortId | undefined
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

function capture(task: string, target?: Route, effort?: string, pinned = false): AuxiliarySelection {
  if (!target) throw new AuxiliaryModelError('Select a conversation model or set an auxiliary model.', 'AUXILIARY_MODEL_UNAVAILABLE')
  const { provider, model } = target
  return {
    route: { provider, model },
    ...effort === undefined ? {} : { requestedEffort: effort },
    effortFor(info) {
      if (effort === undefined) return undefined
      const supported = info.reasoning?.efforts.find(item => item.id === effort)
      if (supported) return supported.id
      const message = `${task}: ${provider}/${model} does not support reasoning effort "${effort}"`
      if (pinned) throw new LlmError(message, 'UNSUPPORTED_REASONING_EFFORT')
      console.warn('[auxiliary-model]', message, 'Using the task default.')
      return undefined
    },
  }
}

/** Profile preferences and active declarations for auxiliary tasks. */
export class AuxiliaryModel extends Service {
  static inject = ['llm']
  static Config = z.object({
    default: z.object({ model: z.union(['automatic', exact]).default('automatic'), reasoningEffort })
      .default({ model: 'automatic' }).volatile(),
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
    const rowId = page === 'bundle' ? ctx.fiber.entry?.options.id : undefined
    const descriptor = { ...task, settingsNs: SLOT_PREFIX + task.id, ...rowId === undefined ? {} : { rowId } }
    ctx.get('auxiliaryModel')?.checkDeclaration(descriptor)
    const binding = ctx.inject(['auxiliaryModel'], (child) => {
      child.effect(() => child.auxiliaryModel.register(descriptor))
    })
    return {
      async resolve(conversation, signal) {
        signal?.throwIfAborted()
        const service = ctx.get('auxiliaryModel')
        if (!service) return capture(task.id, typeof conversation === 'function' ? await conversation() : conversation)
        // A service installed after its callers can reject an incompatible declaration during injection.
        if (!service.tasks.get(task.id)?.includes(descriptor)) await binding.await()
        return service.select(descriptor, conversation, signal)
      },
    }
  }

  /**
   * Read active task metadata without querying any provider.
   * @returns tasks in declaration order.
   */
  list(): AuxiliarySlotDescriptor[] { return [...this.tasks.values()].flatMap(owners => owners.slice(0, 1)) }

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

  private async select(task: AuxiliarySlotDescriptor, conversation?: Conversation, signal?: AbortSignal) {
    const active = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal
    active.throwIfAborted()
    const override = this.preferences.get(task.id)?.()
    const source = override?.model ?? task.defaultModel
    const shared = source === 'auxiliary' ? this.config.default.get() : undefined
    const selection = shared?.model ?? source
    const effort = override?.reasoningEffort ?? shared?.reasoningEffort
    if (typeof selection === 'object') return capture(task.id, selection, effort, typeof source === 'object')
    const fallback = typeof conversation === 'function' ? conversation : conversation && { ...conversation }
    if (selection === 'automatic') {
      for (const provider of ['deepseek-account', 'deepseek-official']) {
        const model = 'deepseek-flash'
        const listed = await this.wait(provider, model, active)
        active.throwIfAborted()
        if (listed) return capture(task.id, { provider, model }, effort)
      }
    }
    const route = typeof fallback === 'function' ? await fallback() : fallback
    active.throwIfAborted()
    return capture(task.id, route, effort)
  }

  /** Discovery can outlive a caller deadline. Drain outstanding provider work when the service stops. */
  private async wait(provider: string, model: string, signal: AbortSignal): Promise<boolean> {
    const started = this.lookups.get(provider)
    const work = started ?? this.ctx.llm.isModelInCatalog(provider, model)
    if (!started) {
      this.lookups.set(provider, work)
      this.pending.add(work)
      const forget = () => {
        this.pending.delete(work)
        if (this.lookups.get(provider) === work) this.lookups.delete(provider)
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
