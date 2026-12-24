/**
 * Shares one lazily created ModelDirectory between the composer and /model for each Session ID. Release
 * the directory when its owning scope ends.
 * @see [Understand the implementation](../../README.md#understand-the-implementation)
 */
import type {} from '@deepseek-ai/dsh-client-product-analytics/client'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type { ModelProviderGroup } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { WeakMapWithValues } from '@deepseek-ai/dsh-util-values'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { ModelCatalogDirectory, type ModelCatalogState } from './catalog.ts'
import { ModelDirectory } from './directory.ts'
import { pickerGroups } from './provider-order.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    modelDirectories: ModelDirectoryResolver
  }
}

/** Live mutable state in one holder (service methods run behind the caller-ctx tracker). */
interface LiveState {
  /** Directories keyed by Client binding, removed by their scope disposer. */
  readonly directories: WeakMapWithValues<SessionBinding, ModelDirectory>
}

/** The `ctx.modelDirectories` session model-selection service. */
export class ModelDirectoryResolver extends Service {
  static inject = ['locale', 'sessions', 'remote', 'remote:session', 'remote:models', 'remote:subagents']

  private readonly live: LiveState = { directories: new WeakMapWithValues() }
  private readonly catalog: ModelCatalogDirectory

  /**
   * @param ctx - owning root context (the service registers itself as `models`).
   */
  constructor(ctx: Context) {
    super(ctx, 'modelDirectories')
    this.catalog = new ModelCatalogDirectory(ctx)
    void this.catalog.read()
    ctx.on('connection/reset', () => {
      this.catalog.resetGeneration()
      for (const directory of this.live.directories.values) directory.resetConnected()
    })
    const refresh = () => { void this.catalog.refresh() }
    ctx.remote.$on('auxiliary-model/changed', refresh)
    ctx.remote.$on('llm/adapters-updated', refresh)
    ctx.remote.$on('llm/models-updated', refresh)
    ctx.remote.$on('settings/document-updated', refresh)
    ctx.remote.$on('credentials/record-updated', refresh)
    ctx.remote.$on('credentials/reference-updated', refresh)
  }

  /**
   * Present the same catalog choices in settings and conversation controls.
   * @param groups - The catalog snapshot being rendered.
   * @returns Localized provider groups with each model's full reasoning capabilities.
   */
  pickerGroups(groups: readonly ModelProviderGroup[]): readonly ModelProviderGroup[] {
    return pickerGroups(groups, this.ctx.locale.bind('model')('provider.account'))
  }

  /** Shared provider catalog and active task declarations, independent of the current Session. */
  get catalogState(): ObservableSnapshot<ModelCatalogState> { return this.catalog.store }

  /**
   * Read the shared catalog without starting another discovery request.
   * @returns The current result or error after any in-flight refresh settles.
   */
  readCatalog(): Promise<ModelCatalogState> { return this.catalog.read() }

  /**
   * Retry discovery for model selectors and settings pages.
   * @returns Settlement once catalogState holds the latest result or failure.
   */
  refreshCatalog(): Promise<void> { return this.catalog.refresh() }

  /**
   * Resolve the per-session shared directory (lazy; the scope disposer
   * removes and disposes it). Unknown sessions fail loud.
   * @param sessionId - the owning session.
   * @returns the resident directory both entries share.
   */
  directoryFor(sessionId: SessionId): ModelDirectory {
    const { live } = this
    const sessions = this.ctx.sessions
    const actx = sessions.scope(sessionId)
    if (actx === undefined) throw new Error(`ui-model-selection: session "${String(sessionId)}" resolved no scope`)
    const binding = sessions.binding(sessionId)
    if (binding === undefined) throw new Error(`ui-model-selection: session "${String(sessionId)}" resolved no binding`)
    const existing = live.directories.get(binding)
    if (existing !== undefined) return existing
    const directory = new ModelDirectory(
      (selection) => {
        const address = sessions.subagentAddress(sessionId)
        return address === undefined
          ? this.ctx.remote.session.selectModel({ sessionId, ...selection })
          : this.ctx.remote.subagents.selectModelByUser({
            childSessionId: sessionId, ...selection,
          })
      },
      sessionId,
      () => sessions.subagentAddress(sessionId),
      this.catalog,
      binding.session.projections.faceOf('modelSelection'),
      () => binding.session.getSnapshot().blank,
      (name, attributes) => this.ctx.get('productAnalytics')?.track(name, attributes),
    )
    live.directories.set(binding, directory)
    actx.effect(() => () => {
      directory.dispose()
      live.directories.delete(binding)
    }, 'ui-model-selection: session directory')
    return directory
  }
}
