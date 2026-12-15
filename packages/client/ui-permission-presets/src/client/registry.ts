/**
 * Browser-side permission mode UI registry: lets built-in and plugin-contributed
 * permission modes announce their selection presentation and risk confirmation
 * metadata without coupling `ui-permission-presets` to any specific plugin.
 */
import type { ComponentType } from 'react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import { displayPresetName } from './presentation.ts'

/** Minimal host catalog option fields passed to a mode presentation resolver. */
export interface PermissionModeOption {
  readonly value: string
  readonly name: string
  readonly description?: string | undefined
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
 * Lazy resolver for one mode's presentation. Called on render and popup open so
 * locale switches take effect without re-registering.
 */
export type PermissionModeResolver = (option?: PermissionModeOption) => PermissionModePresentation

/** Immutable snapshot of registered mode resolvers keyed by preset id. */
export type PermissionModeMap = ReadonlyMap<string, PermissionModeResolver>

/** Browser service where permission modes announce their UI presentation. */
export interface PermissionModeRegistry {
  /**
   * Register UI presentation for one preset id and return its disposer.
   * Re-registering an existing id throws so two plugins cannot silently overwrite each other.
   * @param id - machine preset id (for example `'danger-full-access'` or `'auto'`).
   * @param resolve - lazy presentation resolver.
   * @returns disposer that removes this registration.
   */
  register(id: string, resolve: PermissionModeResolver): () => void
  /**
   * Resolve the registered presentation for one preset id, or undefined when unregistered.
   * @param id - machine preset id.
   * @param option - optional host catalog option for label/description fallback.
   * @returns the resolved presentation, or undefined.
   */
  resolve(id: string, option?: PermissionModeOption): PermissionModePresentation | undefined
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
    resolve(id: string, option?: PermissionModeOption): PermissionModePresentation | undefined {
      return entries.get(id)?.(option)
    },
    store,
  }
}

/**
 * Resolve display metadata for one host catalog option from a mode map, falling
 * back to the host's conventional name and description when unregistered.
 * @param modes - current registered mode resolvers.
 * @param option - host catalog option.
 * @returns presentation suitable for pickers and settings rows.
 */
export function resolveModePresentation(
  modes: PermissionModeMap,
  option: PermissionModeOption,
): PermissionModePresentation {
  const registered = modes.get(option.value)?.(option)
  if (registered !== undefined) return registered
  return {
    label: displayPresetName(option.name),
    ...(option.description === undefined ? {} : { description: option.description }),
  }
}

/**
 * Resolve confirmation metadata for one preset id and target surface.
 * @param modes - current registered mode resolvers.
 * @param preset - machine preset id.
 * @param target - whether switching a live session or the new-session default.
 * @returns confirmation descriptor, or undefined when the preset is ungated.
 */
export function resolveModeConfirmation(
  modes: PermissionModeMap,
  preset: string,
  target: 'session' | 'default',
): PermissionModeConfirmation | undefined {
  const mode = modes.get(preset)?.()
  if (mode === undefined) return undefined
  return target === 'default' ? (mode.defaultConfirmation ?? mode.confirmation) : mode.confirmation
}
