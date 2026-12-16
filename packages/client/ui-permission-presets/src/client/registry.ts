/**
 * Browser-side permission mode UI registry: lets built-in and plugin-contributed
 * permission modes announce their selection presentation and risk confirmation
 * metadata without coupling `ui-permission-presets` to any specific plugin.
 */
import type { ComponentType } from 'react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import { displayPresetName } from './presentation.ts'

/** Host catalog option fields that a mode's presentation is resolved from. */
export interface PermissionModeOption {
  readonly value: string
  readonly name: string
  readonly description?: string | undefined
  /** The Host requires a risk acknowledgement before this mode is selected. */
  readonly requiresConfirmation?: boolean | undefined
}

/** Icon components rendered for one permission mode across menu rows and the composer trigger. */
export interface PermissionModeIcons {
  readonly menu: ComponentType
  readonly trigger: ComponentType
}

/** Localized risk confirmation copy declared by a gated permission mode. */
export interface PermissionModeConfirmation {
  readonly title: string
  readonly description: string
  /** Optional override for the acknowledgement checkbox label; defaults to permission's generic copy. */
  readonly acknowledgeLabel?: string | undefined
  /** Optional override for the cancel button label; defaults to permission's generic copy. */
  readonly cancelLabel?: string | undefined
  readonly confirmLabel: string
  /** Whether the "Don't remind me next time" opt-out checkbox is offered; defaults to true. */
  readonly allowSkip?: boolean | undefined
}

/** UI presentation for one permission mode across pickers, settings, and confirmations. */
export interface PermissionModePresentation {
  readonly label: string
  readonly badge?: string | undefined
  readonly description?: string | undefined
  readonly icons?: PermissionModeIcons | undefined
  /** Risk confirmation shown when switching a session to this mode. */
  readonly confirmation?: PermissionModeConfirmation | undefined
  /** Optional confirmation copy when choosing this mode as the new-session default (falls back to `confirmation`). */
  readonly defaultConfirmation?: PermissionModeConfirmation | undefined
}

/**
 * Presentation fields that one registration contributes for its mode. Called
 * with the Host catalog option on every render and confirmation, so a locale
 * switch needs no new registration. Omitted fields keep the Host's
 * conventional name and description.
 */
export type PermissionModeResolver = (option: PermissionModeOption) => Partial<PermissionModePresentation>

/** Immutable snapshot of registered mode resolvers keyed by preset id. */
export type PermissionModeMap = ReadonlyMap<string, PermissionModeResolver>

/** Browser service where permission modes announce their UI presentation. */
export interface PermissionModeRegistry {
  /**
   * Register UI presentation for one preset id and return its disposer.
   * Re-registering an existing id throws so two plugins cannot silently overwrite each other.
   * @param id - machine preset id (for example `'danger-full-access'` or `'auto'`).
   * @param resolve - presentation fields contributed for the mode.
   * @returns disposer that removes this registration.
   */
  register(id: string, resolve: PermissionModeResolver): () => void
  /** Observable snapshot that publishes a new map whenever registrations change. */
  readonly store: HostObservable<PermissionModeMap>
}

/**
 * Create a browser-side {@link PermissionModeRegistry}.
 * @returns a registry backed by a snapshot store.
 */
export function createPermissionModeRegistry(): PermissionModeRegistry {
  const entries = new Map<string, PermissionModeResolver>()
  const store = createSnapshotStore<PermissionModeMap>(new Map())
  const publish = (): void => {
    store.set(new Map(entries))
  }
  return {
    register(id: string, resolve: PermissionModeResolver): () => void {
      if (entries.has(id)) {
        throw /* plain-error: duplicate plugin registration invariant; callers do not branch on a code */ new Error(`permissionModes: preset "${id}" is already registered`)
      }
      entries.set(id, resolve)
      publish()
      let disposed = false
      return () => {
        if (disposed) return
        disposed = true
        entries.delete(id)
        publish()
      }
    },
    store,
  }
}

/**
 * Resolve display metadata for one Host catalog option: the Host's
 * conventional name and description, overridden by the fields its mode
 * registration contributes.
 * @param modes - current registered mode resolvers.
 * @param option - Host catalog option.
 * @returns presentation for pickers, settings rows, and confirmations.
 */
export function resolveModePresentation(
  modes: PermissionModeMap,
  option: PermissionModeOption,
): PermissionModePresentation {
  return {
    label: displayPresetName(option.name),
    ...(option.description === undefined ? {} : { description: option.description }),
    ...modes.get(option.value)?.(option),
  }
}

/**
 * Resolve the risk confirmation of one Host catalog option for a target surface.
 * @param modes - current registered mode resolvers.
 * @param option - Host catalog option.
 * @param target - whether switching a live session or the new-session default.
 * @returns confirmation copy, or undefined when no registration supplies one.
 */
export function resolveModeConfirmation(
  modes: PermissionModeMap,
  option: PermissionModeOption,
  target: 'session' | 'default',
): PermissionModeConfirmation | undefined {
  const mode = resolveModePresentation(modes, option)
  return target === 'default' ? (mode.defaultConfirmation ?? mode.confirmation) : mode.confirmation
}

/**
 * Whether a surface may offer one Host catalog option. A mode whose Host
 * requires a risk acknowledgement stays unavailable until a registration
 * supplies the warning to show.
 * @param modes - current registered mode resolvers.
 * @param option - Host catalog option.
 * @param target - whether switching a live session or the new-session default.
 * @returns false while a required confirmation has no registered copy.
 */
export function isModeSelectable(
  modes: PermissionModeMap,
  option: PermissionModeOption,
  target: 'session' | 'default',
): boolean {
  return option.requiresConfirmation !== true || resolveModeConfirmation(modes, option, target) !== undefined
}
