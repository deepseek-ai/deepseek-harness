/**
 * Permission default-settings controller. The permission descriptor comes
 * from the shared describe mirror and choices from the permission catalog; writes target
 * only `defaultPreset`, carry the descriptor revision, and fold their answer
 * back into the mirror.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SettingsNamespaceView } from '@deepseek-ai/dsh-api-remotes/client'
import {
  createSnapshotStore, type SnapshotStore,
} from '@deepseek-ai/dsh-client-store'
import type { SettingsDescribeFace } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { PermissionCatalog } from '@deepseek-ai/dsh-permission-presets/client'
import type { PermissionCatalogDirectory } from './catalog.ts'
import type { PermissionModeOption } from './registry.ts'

/** Permission's settings namespace on the host wire. */
export const PERMISSION_SETTINGS_NS = 'permission'

/**
 * Read a normalized string list from a settings view's `skipConfirmations` field.
 * @param value - raw `permission` namespace value from host settings.
 * @returns non-empty preset ids whose confirmation prompts are skipped.
 */
export function readSkipConfirmations(value: unknown): string[] {
  if (typeof value !== 'object' || value === null) return []
  const raw = (value as { readonly skipConfirmations?: unknown }).skipConfirmations
  if (!Array.isArray(raw)) return []
  return raw.filter((item): item is string => typeof item === 'string' && item.length > 0)
}

/**
 * Build a `skipConfirmations` settings edit appending `preset`, or undefined
 * when `preset` is already listed.
 * @param viewValue - raw `permission` namespace value from host settings.
 * @param preset - machine preset id to opt out of future confirmations.
 * @returns path edit to append `preset`, or undefined when already skipped.
 */
export function skipConfirmationEdit(
  viewValue: unknown,
  preset: string,
): { readonly op: 'set'; readonly path: string[]; readonly value: string[] } | undefined {
  const current = readSkipConfirmations(viewValue)
  if (current.includes(preset)) return undefined
  return { op: 'set', path: ['skipConfirmations'], value: [...current, preset] }
}

/** Permission settings-row snapshot. */
export interface PermissionSettingsState {
  status: 'idle' | 'loading' | 'ready' | 'saving' | 'unavailable' | 'error'
  error: string | null
  writable: boolean
  /** Effective default: the saved preset while the catalog offers it, otherwise the catalog's own default. */
  currentValue: string
  /** `defaultPreset` saved in Settings; it differs from `currentValue` while the catalog does not offer it. */
  savedValue: string | undefined
  /** Host catalog options eligible as the default. */
  options: readonly PermissionModeOption[]
  revision: number
}

/** Resolve the new-session choices from the permission domain's catalog.
 * @param view Live configuration descriptor.
 * @param catalog Configured permission options and effective default.
 * @returns Effective and saved choices and the allowed options.
 */
export function permissionDefaultOf(view: SettingsNamespaceView, catalog: PermissionCatalog): {
  currentValue: string
  savedValue: string | undefined
  options: readonly PermissionModeOption[]
} {
  const savedValue = (view.value as { defaultPreset?: string }).defaultPreset
  const options = catalog.defaultOptions
  const currentValue = savedValue !== undefined && options.some(option => option.value === savedValue)
    ? savedValue
    : catalog.defaultPreset
  if (!options.some(option => option.value === currentValue)) throw new Error('permission catalog does not advertise its current default')
  return { currentValue, savedValue, options }
}

/** Controller deriving the row from the shared mirror and writing the default through it. */
export class PermissionPresetSettingsController {
  /** Row snapshot consumed through a bound selector hook. */
  readonly store: SnapshotStore<PermissionSettingsState> = createSnapshotStore({
    status: 'idle',
    error: null,
    writable: false,
    currentValue: '',
    savedValue: undefined,
    options: [],
    revision: 0,
  })

  private following: (() => void) | undefined
  private followingCatalog: (() => void) | undefined
  private saving = false
  private disposed = false

  /**
   * @param describeFace - the shared mirror's read/fold face (descriptor and schema source).
   * @param ctx - the row plugin's context, whose `remote:settings` namespace
   * carries the `defaultPreset` write.
   * @param catalog - configured permission choices and their effective default.
   */
  constructor(
    private readonly describeFace: SettingsDescribeFace,
    private readonly ctx: ClientContext,
    private readonly catalog: Pick<PermissionCatalogDirectory, 'store' | 'load'>,
  ) {}

  /**
   * Begin following the mirror (idempotent) and reflect its current answer.
   * @returns settlement once the snapshot reflects the mirror.
   */
  async load(): Promise<void> {
    if (this.disposed) return
    this.following ??= this.describeFace.subscribe(() => { this.derive() })
    this.followingCatalog ??= this.catalog.store.subscribe(() => { this.derive() })
    this.store.update((state) => {
      state.status = 'loading'
      state.error = null
    })
    await this.describeFace.ensure()
    try { await this.catalog.load() } catch (error) { this.fail(error); return }
    this.derive()
  }

  /**
   * Persist one preset as the default for subsequently created sessions,
   * optionally appending it to `skipConfirmations` in the same settings
   * mutation so both fields share one optimistic-concurrency revision.
   * A selection made while one is already saving is ignored — the row's
   * control is disabled during the save, so this only drops programmatic
   * double-submits rather than user intent.
   * @param preset - advertised preset key.
   * @param options - optional `rememberSkip` flag to also persist `skipConfirmations`.
   * @returns nothing; {@link store} carries success or failure.
   */
  async select(preset: string, options?: { readonly rememberSkip?: boolean }): Promise<void> {
    const state = this.store.getSnapshot()
    const view = this.describeFace.getSnapshot().view?.namespaces
      .find(entry => entry.ns === PERMISSION_SETTINGS_NS)
    if (view === undefined || !state.writable || this.saving) return
    this.saving = true
    this.store.update((draft) => {
      draft.status = 'saving'
      draft.error = null
    })
    const edits: Array<{ op: 'set'; path: string[]; value: string | string[] }> = [
      { op: 'set', path: ['defaultPreset'], value: preset },
    ]
    if (options?.rememberSkip === true) {
      const skipEdit = skipConfirmationEdit(view.value, preset)
      if (skipEdit !== undefined) edits.push(skipEdit)
    }
    let response
    try {
      response = await this.ctx.remote.settings.mutate(
        PERMISSION_SETTINGS_NS,
        edits,
        view.revision,
      )
    } finally {
      // Cleared before the fold below, whose publish reaches `derive` through
      // this row's own subscription and is skipped while a save is pending.
      this.saving = false
    }
    if (this.disposed) return
    if (!response.ok) {
      this.fail(response.error)
      return
    }
    // The mirror publish reaches this row's own subscription, so the fold
    // is also what republishes the accepted value here.
    this.describeFace.acceptView(response.value)
  }

  /** Stop following the mirror; later publishes leave the snapshot alone. */
  dispose(): void {
    this.disposed = true
    this.following?.()
    this.following = undefined
    this.followingCatalog?.()
    this.followingCatalog = undefined
  }

  private derive(): void {
    if (this.disposed || this.saving) return
    const mirrored = this.describeFace.getSnapshot()
    if (mirrored.view === undefined) {
      // A held failure with no answer is a failed row; without one the read
      // is still in flight and the row keeps its loading state.
      if (mirrored.error !== null) this.fail(new Error(mirrored.error))
      return
    }
    const view = mirrored.view.namespaces.find(entry => entry.ns === PERMISSION_SETTINGS_NS)
    if (view === undefined) {
      this.store.update((state) => {
        state.status = 'unavailable'
        state.writable = false
        state.currentValue = ''
        state.savedValue = undefined
        state.options = []
      })
      return
    }
    try {
      const catalog = this.catalog.store.getSnapshot().value
      if (catalog === null) return
      const resolved = permissionDefaultOf(view, catalog)
      const { writable } = mirrored.view
      this.store.update((state) => {
        state.status = 'ready'
        state.error = null
        state.writable = writable
        state.currentValue = resolved.currentValue
        state.savedValue = resolved.savedValue
        state.options = resolved.options
        state.revision = view.revision
      })
    } catch (error) {
      this.fail(error)
    }
  }

  private fail(error: unknown): void {
    this.store.update((state) => {
      state.status = 'error'
      state.error = error instanceof Error ? error.message : String(error)
    })
  }
}
