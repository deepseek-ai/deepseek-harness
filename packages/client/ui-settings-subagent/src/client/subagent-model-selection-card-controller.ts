/** Staged editor for the Host-owned subagent default route and model allowlist. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ModelProviderGroup } from '@deepseek-ai/dsh-api-settings-controller/types'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SettingsFormScope, SettingsFormShell } from '@deepseek-ai/dsh-client-ui-primitives/client'

/** Namespace of the Host-owned subagent model-selection preference. */
export const SUBAGENT_MODEL_SELECTION_NS = 'subagent-model-selection-settings'

/** One exact provider/model route stored as user authorization. */
export interface AllowedSubagentModel {
  provider: string
  model: string
}

/** Settings fields stored for subagent model selection. */
export interface SubagentModelSelectionSettings {
  /** Whether model-facing child route selection is authorized; each delegation reads the saved value. */
  enabled: boolean
  /** Manually selected routes, independent of the current default. */
  allowedModels: AllowedSubagentModel[]
  /** Manual permission to use the calling Agent's model in addition to a fixed default. */
  allowParentModel?: boolean
  /** Route for children started without route fields; omission inherits the parent route. */
  defaultModel?: AllowedSubagentModel
}

/** One catalog row joined with a stored route that may no longer be advertised. */
export interface SubagentModelCandidate extends AllowedSubagentModel {
  /** Stable opaque identity used only for lookup. */
  key: string
  /** Adapter-owned provider display name. */
  providerName: string
  /** Adapter-owned model display name. */
  modelName: string
  /** Whether the current adapter catalog advertises this exact route. */
  available: boolean
  /** Whether the current draft authorizes this route. */
  selected: boolean
}

/** State rendered by the staged allowlist card. */
export interface SubagentModelSelectionCardState extends SettingsFormShell {
  /** Whether the draft enables model-facing child route selection. */
  enabled: boolean
  /** Whether the parent model is authorized, including when it is the default. */
  allowParentModel: boolean
  /** Live catalog joined with stored routes. */
  candidates: readonly SubagentModelCandidate[]
  /** Live catalog joined with the stored default route; `selected` marks the draft default. */
  defaultCandidates: readonly SubagentModelCandidate[]
  /** Key of the draft default route, or undefined to inherit the parent route. */
  defaultKey: string | undefined
  /** Adapter-directory request state. */
  catalogStatus: 'idle' | 'loading' | 'ready' | 'error'
  /** Whether any provider-local catalog request failed. */
  catalogPartial: boolean
  /** Whether a newer Host revision invalidated the current draft. */
  conflicted: boolean
}

/** Registration-side face for the subagent model-selection card. */
export interface SubagentModelSelectionCardFace {
  hooks: {
    /** Card snapshot bound by the renderer as useSubagentModelSelectionCard. */
    subagentModelSelectionCard: SnapshotStore<SubagentModelSelectionCardState>
  }
  /** Stage the enabled state. */
  toggleEnabled: () => void
  /** Toggle parent model authorization when the default is a fixed route. */
  toggleParentModel: () => void
  /** Stage one exact route as allowed or denied. */
  toggleModel: (key: string) => void
  /** Stage the selection of all currently available routes for one provider ID. */
  setProviderModels: (provider: string, selected: boolean) => void
  /** Stage the default route by candidate key, or undefined to inherit the parent route. */
  selectDefault: (key: string | undefined) => void
  /** Retry the adapter directory. */
  retryCatalog: () => void
  /** Persist the switch and exact routes as one revision-fenced mutation. */
  save: () => void
  /** Drop the staged enabled state and route choices. */
  discard: () => void
}

/**
 * Stable identity for one exact route; callers resolve it by lookup and never parse it.
 * @param route - Provider/model route to identify.
 * @returns Opaque key for lookup within the card.
 */
export function subagentModelKey(route: AllowedSubagentModel): string {
  return `${route.provider}\0${route.model}`
}

/**
 * Join live adapter metadata with stored routes that remain removable after disappearance.
 * @param groups - Current model directory grouped by provider.
 * @param stored - Routes in the effective settings value.
 * @param selected - Opaque route keys selected in the current draft.
 * @returns Candidate rows for the card.
 */
export function subagentModelCandidates(
  groups: readonly ModelProviderGroup[],
  stored: readonly AllowedSubagentModel[],
  selected: ReadonlySet<string>,
): SubagentModelCandidate[] {
  const storedByKey = new Map(stored.map(route => [subagentModelKey(route), route]))
  const candidates = groups.flatMap(group => group.models.map((model): SubagentModelCandidate => {
    const route = { provider: group.id, model: model.id }
    const key = subagentModelKey(route)
    storedByKey.delete(key)
    return {
      ...route,
      key,
      providerName: group.name,
      modelName: model.name,
      available: true,
      selected: selected.has(key),
    }
  }))
  for (const route of storedByKey.values()) {
    const key = subagentModelKey(route)
    candidates.push({
      ...route,
      key,
      providerName: route.provider,
      modelName: route.model,
      available: false,
      selected: selected.has(key),
    })
  }
  return candidates
}

function sameDefault(left: AllowedSubagentModel | undefined, right: AllowedSubagentModel | undefined): boolean {
  return left === undefined || right === undefined
    ? left === right
    : subagentModelKey(left) === subagentModelKey(right)
}

function sameRoutes(left: readonly AllowedSubagentModel[], right: readonly AllowedSubagentModel[]): boolean {
  if (left.length !== right.length) return false
  const rightKeys = new Set(right.map(subagentModelKey))
  return left.every(route => rightKeys.has(subagentModelKey(route)))
}

/** Bridges one configuration form and the live adapter directory onto a staged card. */
export class SubagentModelSelectionCardController {
  private catalogGroups: readonly ModelProviderGroup[] = []
  private catalogPartial = false
  private catalogStatus: SubagentModelSelectionCardState['catalogStatus'] = 'idle'
  private draftEnabled: boolean | undefined
  private draftAllowParentModel: boolean | undefined
  private draftRoutes: Map<string, AllowedSubagentModel> | undefined
  private draftDefault: AllowedSubagentModel | undefined
  private draftRevision: number | undefined
  private saving = false
  private failed = false
  private conflicted = false
  private disposed = false
  private saveGeneration = 0
  private catalogGeneration = 0
  private readonly store: SnapshotStore<SubagentModelSelectionCardState>
  private readonly unsubscribe: () => void

  /**
   * @param scope - bound `subagent-model-selection` configuration form.
   * @param ctx - the card plugin's context, whose `remote:models` namespace
   * answers the Host model catalog.
   */
  constructor(
    private readonly scope: SettingsFormScope<SubagentModelSelectionSettings>,
    private readonly ctx: ClientContext,
  ) {
    this.store = createSnapshotStore(this.projection())
    this.unsubscribe = scope.subscribe(() => {
      if (!this.saving && this.draftRoutes !== undefined
        && this.scope.getSnapshot().revision !== this.draftRevision) {
        if (this.matchesHost()) this.clearDraft()
        else this.conflicted = true
      }
      if (this.catalogWanted()) void this.loadCatalog()
      this.publish()
    })
    if (this.catalogWanted()) void this.loadCatalog()
  }

  /** Stop observing settings and suppress late directory/write settlements. */
  dispose(): void {
    this.disposed = true
    this.saveGeneration += 1
    this.catalogGeneration += 1
    this.unsubscribe()
  }

  /**
   * Build the renderer face for this card.
   * @returns The snapshot and staged card actions injected into the renderer.
   */
  inject(): SubagentModelSelectionCardFace {
    return {
      hooks: { subagentModelSelectionCard: this.store },
      toggleEnabled: () => { this.toggleEnabled() },
      toggleParentModel: () => { this.toggleParentModel() },
      toggleModel: (key) => { this.toggleModels(candidate => candidate.key === key) },
      setProviderModels: (provider, selected) => {
        this.toggleModels(candidate => candidate.available && candidate.provider === provider && candidate.selected !== selected)
      },
      selectDefault: (key) => { this.selectDefault(key) },
      retryCatalog: () => { void this.loadCatalog() },
      save: () => { void this.save() },
      discard: () => { this.discard() },
    }
  }

  private currentRoutes(): AllowedSubagentModel[] {
    return this.scope.getSnapshot().value?.allowedModels.map(route => ({ ...route })) ?? []
  }

  private currentDefault(): AllowedSubagentModel | undefined {
    const route = this.scope.getSnapshot().value?.defaultModel
    return route === undefined ? undefined : { provider: route.provider, model: route.model }
  }

  private desiredDefault(): AllowedSubagentModel | undefined {
    return this.draftRoutes === undefined ? this.currentDefault() : this.draftDefault
  }

  private matchesHost(): boolean {
    const { value, writable } = this.scope.getSnapshot()
    // An enabled legacy list does not authorize the locked default until the user saves.
    if (writable && value?.enabled && value.allowParentModel === undefined) return false
    return this.currentEnabled() === this.enabled()
      && this.currentAllowParentModel() === this.allowParentModel()
      && sameRoutes(this.currentRoutes(), this.desiredRoutes())
      && sameDefault(this.currentDefault(), this.desiredDefault())
  }

  /** The default-route choice is always shown, so the catalog loads once the form is ready. */
  private catalogWanted(): boolean {
    return this.catalogStatus === 'idle' && this.scope.getSnapshot().status === 'ready'
  }

  private currentEnabled(): boolean {
    return this.scope.getSnapshot().value?.enabled ?? false
  }

  private currentAllowParentModel(): boolean {
    return this.scope.getSnapshot().value?.allowParentModel ?? false
  }

  private allowParentModel(): boolean {
    return this.draftAllowParentModel ?? this.currentAllowParentModel()
  }

  private selected(): Set<string> {
    return new Set(this.draftRoutes?.keys() ?? this.currentRoutes().map(subagentModelKey))
  }

  private enabled(): boolean {
    return this.draftEnabled ?? this.currentEnabled()
  }

  private beginDraft(): Map<string, AllowedSubagentModel> {
    if (this.draftRoutes === undefined) {
      const snapshot = this.scope.getSnapshot()
      this.draftEnabled = snapshot.value?.enabled ?? false
      this.draftAllowParentModel = this.currentAllowParentModel()
      this.draftRoutes = new Map(
        snapshot.value?.allowedModels.map(route => [subagentModelKey(route), { ...route }]) ?? [],
      )
      this.draftDefault = this.currentDefault()
      this.draftRevision = snapshot.revision
    }
    return this.draftRoutes
  }

  private toggleEnabled(): void {
    const snapshot = this.scope.getSnapshot()
    if (this.disposed || snapshot.status !== 'ready' || !snapshot.writable || this.saving) return
    this.beginDraft()
    this.draftEnabled = !this.draftEnabled
    this.failed = false
    this.publish()
  }

  private selectDefault(key: string | undefined): void {
    const snapshot = this.scope.getSnapshot()
    if (this.disposed || snapshot.status !== 'ready' || !snapshot.writable || this.saving) return
    const candidate = key === undefined ? undefined : this.defaultCandidates().find(candidate => candidate.key === key)
    if (key !== undefined && candidate === undefined) return
    this.beginDraft()
    this.draftDefault = candidate === undefined ? undefined : { provider: candidate.provider, model: candidate.model }
    this.failed = false
    this.publish()
  }

  private canEditModels(): boolean {
    const snapshot = this.scope.getSnapshot()
    return !this.disposed && snapshot.status === 'ready' && snapshot.writable && this.enabled() && !this.saving
  }

  private toggleParentModel(): void {
    if (!this.canEditModels() || this.desiredDefault() === undefined) return
    this.beginDraft()
    this.draftAllowParentModel = !this.draftAllowParentModel
    this.failed = false
    this.publish()
  }

  private toggleModels(matches: (candidate: SubagentModelCandidate) => boolean): void {
    if (!this.canEditModels()) return
    const { candidates, defaultKey } = this.store.getSnapshot()
    const changes = candidates.filter(candidate => candidate.key !== defaultKey && matches(candidate))
    if (changes.length === 0) return
    const routes = this.beginDraft()
    for (const { key, provider, model, selected } of changes) {
      if (selected) routes.delete(key)
      else routes.set(key, { provider, model })
    }
    this.failed = false
    this.publish()
  }

  private clearDraft(): void {
    this.draftEnabled = undefined
    this.draftAllowParentModel = undefined
    this.draftRoutes = undefined
    this.draftDefault = undefined
    this.draftRevision = undefined
    this.failed = false
    this.conflicted = false
  }

  private discard(): void {
    if (this.saving) return
    this.clearDraft()
    this.publish()
  }

  private candidates(defaultRoute: AllowedSubagentModel | undefined): SubagentModelCandidate[] {
    const retained = new Map(this.currentRoutes().map(route => [subagentModelKey(route), route]))
    for (const [key, route] of this.draftRoutes ?? []) retained.set(key, route)
    const selected = this.selected()
    // A locked default contributes to the display only. Changing it restores the manual selections.
    if (defaultRoute !== undefined) {
      const key = subagentModelKey(defaultRoute)
      retained.set(key, defaultRoute)
      selected.add(key)
    }
    return subagentModelCandidates(this.catalogGroups, [...retained.values()], selected)
  }

  private defaultCandidates(): SubagentModelCandidate[] {
    const retained = new Map<string, AllowedSubagentModel>()
    for (const route of [this.currentDefault(), this.desiredDefault()]) {
      if (route !== undefined) retained.set(subagentModelKey(route), route)
    }
    const desired = this.desiredDefault()
    return subagentModelCandidates(this.catalogGroups, [...retained.values()],
      new Set(desired === undefined ? [] : [subagentModelKey(desired)]))
  }

  private desiredRoutes(): AllowedSubagentModel[] {
    return [...this.draftRoutes?.values() ?? this.currentRoutes()].map(route => ({ ...route }))
  }

  private async save(): Promise<void> {
    const snapshot = this.scope.getSnapshot()
    const desiredEnabled = this.enabled()
    const desired = this.desiredRoutes()
    const desiredDefault = this.desiredDefault()
    const allowParentModel = this.allowParentModel()
    if (this.disposed || snapshot.status !== 'ready' || !snapshot.writable || this.saving
      || this.matchesHost()) return
    this.beginDraft()
    if (snapshot.revision !== this.draftRevision) {
      this.conflicted = true
      this.publish()
      return
    }
    const generation = this.saveGeneration
    this.saving = true
    this.failed = false
    this.conflicted = false
    this.publish()
    await this.scope.mutate([
      { op: 'set', path: ['enabled'], value: desiredEnabled },
      {
        op: 'set',
        path: ['allowedModels'],
        value: desired.map(route => ({ provider: route.provider, model: route.model })),
      },
      ...desiredEnabled || allowParentModel !== this.currentAllowParentModel()
        ? [{ op: 'set' as const, path: ['allowParentModel'], value: allowParentModel }]
        : [],
      ...sameDefault(this.currentDefault(), desiredDefault)
        ? []
        : [desiredDefault === undefined
          ? { op: 'unset' as const, path: ['defaultModel'] }
          : { op: 'set' as const, path: ['defaultModel'], value: { ...desiredDefault } }],
    ], this.draftRevision)
    if (generation !== this.saveGeneration) return
    const landed = this.matchesHost()
    this.saving = false
    this.failed = !landed
    if (landed) this.clearDraft()
    this.publish()
  }

  /** Invalidate and reload model candidates after a Host model input changes. */
  refreshCatalog(): void {
    if (this.disposed) return
    this.catalogGeneration += 1
    this.catalogStatus = 'idle'
    this.catalogPartial = false
    if (this.catalogWanted()) void this.loadCatalog()
    else this.publish()
  }

  /** Drop Host-specific candidates and drafts, then reload after reconnecting. */
  resetConnection(): void {
    if (this.disposed) return
    this.saveGeneration += 1
    this.saving = false
    this.clearDraft()
    this.catalogGroups = []
    this.refreshCatalog()
  }

  private async loadCatalog(): Promise<void> {
    if (this.disposed || this.catalogStatus === 'loading') return
    const generation = this.catalogGeneration
    this.catalogStatus = 'loading'
    this.catalogPartial = false
    this.publish()
    const response = await this.ctx.remote.models.catalog()
    if (generation !== this.catalogGeneration) return
    if (response.ok) {
      this.catalogGroups = response.value.groups
      this.catalogPartial = response.value.failures.length > 0
      this.catalogStatus = 'ready'
    } else {
      this.catalogStatus = 'error'
    }
    this.publish()
  }

  private projection(): SubagentModelSelectionCardState {
    const snapshot = this.scope.getSnapshot()
    const desiredDefault = this.desiredDefault()
    const enabled = this.enabled()
    return {
      available: snapshot.status === 'ready',
      writable: snapshot.writable,
      dirty: !this.matchesHost(),
      invalid: false,
      saving: this.saving,
      failed: this.failed,
      enabled,
      allowParentModel: desiredDefault === undefined || this.allowParentModel(),
      candidates: this.candidates(desiredDefault),
      defaultCandidates: this.defaultCandidates(),
      defaultKey: desiredDefault === undefined ? undefined : subagentModelKey(desiredDefault),
      catalogStatus: this.catalogStatus,
      catalogPartial: this.catalogPartial,
      conflicted: this.conflicted,
    }
  }

  private publish(): void {
    this.store.set(this.projection())
  }
}
