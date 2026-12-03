/**
 * Shared permission confirmation controller and persistent `skipConfirmations`
 * preference backed by the host `permission` settings namespace.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SettingsDescribeFace } from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  PERMISSION_SETTINGS_NS,
  readSkipConfirmations,
  skipConfirmationEdit,
} from './settings-store.ts'
import { resolveModeConfirmation, type PermissionModeRegistry } from './registry.ts'

/** One confirmation modal currently waiting for user acknowledgement. */
export interface PendingPermissionConfirmation {
  /** Machine preset id being confirmed. */
  readonly preset: string
  /** Whether the switch applies to a live session or the new-session default. */
  readonly target: 'session' | 'default'
  /** Invoked when the user confirms (or when confirmation is skipped). */
  readonly onConfirm: (remember: boolean) => void
  /**
   * When true, `onConfirm` persists `skipConfirmations` inside its own
   * `permission` settings mutation instead of issuing a second concurrent write.
   */
  readonly persistSkipInConfirm?: boolean | undefined
  /** Invoked when the user cancels or dismisses the confirmation without switching. */
  readonly onCancel?: (() => void) | undefined
}

/** Current skip-confirmation preference mirrored from the host `permission` settings namespace. */
export interface PermissionSkipState {
  /** Preset ids whose confirmation prompt is skipped. */
  readonly skipped: ReadonlySet<string>
  /** Whether this client may persist new opt-outs to host settings. */
  readonly writable: boolean
}

const EMPTY_SKIP_STATE: PermissionSkipState = {
  skipped: new Set(),
  writable: false,
}

/**
 * Owns the single active permission confirmation dialog and its persistent
 * `skipConfirmations` list on the host `permission` settings namespace.
 */
export class PermissionConfirmationController {
  /** Active confirmation waiting for user input, or null when closed. */
  readonly pending: SnapshotStore<PendingPermissionConfirmation | null> = createSnapshotStore(null)
  /** Mirrored `skipConfirmations` set and writability from host settings. */
  readonly skipState: SnapshotStore<PermissionSkipState> = createSnapshotStore(EMPTY_SKIP_STATE)

  private readonly stopDescribe: () => void
  private readonly stopRegistry: () => void
  private disposed = false

  /**
   * @param describeFace - shared settings describe mirror.
   * @param ctx - client context carrying `remote.settings`.
   * @param registry - mode UI registry supplying confirmation metadata.
   */
  constructor(
    private readonly describeFace: SettingsDescribeFace,
    private readonly ctx: ClientContext,
    private readonly registry: PermissionModeRegistry,
  ) {
    this.syncSkipState()
    this.stopDescribe = this.describeFace.subscribe(() => { this.syncSkipState() })
    this.stopRegistry = this.registry.store.subscribe(() => {
      this.clearIf(pending =>
        resolveModeConfirmation(this.registry.store.getSnapshot(), pending.preset, pending.target) === undefined)
    })
  }

  /** Observable view of the mirrored skip-confirmation preference. */
  get skipObservable(): HostObservable<PermissionSkipState> {
    return this.skipState
  }

  /**
   * Whether `preset` currently skips its risk confirmation prompt.
   * @param preset - machine preset id.
   * @returns true when `preset` is listed in `skipConfirmations`.
   */
  isSkipped(preset: string): boolean {
    return this.skipState.getSnapshot().skipped.has(preset)
  }

  /**
   * Gate a preset switch behind its registered confirmation when required.
   * When the preset has no confirmation or is skipped, `onConfirm` runs
   * immediately and `false` is returned.
   * @param request - target preset, surface, and settlement callbacks.
   * @returns true when a confirmation dialog was opened; false when settled immediately.
   */
  request(request: PendingPermissionConfirmation): boolean {
    const confirmation = resolveModeConfirmation(
      this.registry.store.getSnapshot(),
      request.preset,
      request.target,
    )
    if (confirmation === undefined || (confirmation.allowSkip !== false && this.isSkipped(request.preset))) {
      request.onConfirm(false)
      return false
    }
    this.pending.set(request)
    return true
  }

  /**
   * Confirm the active dialog, optionally persisting `skipConfirmations` for
   * its preset, then run its `onConfirm` callback.
   * @param remember - whether the user checked "Don't remind me next time".
   */
  confirm(remember: boolean): void {
    const current = this.pending.getSnapshot()
    if (current === null) return
    this.pending.set(null)
    if (remember && current.persistSkipInConfirm !== true) void this.persistSkip(current.preset)
    current.onConfirm(remember)
  }

  /** Cancel or dismiss the active dialog without switching modes. */
  cancel(): void {
    const current = this.pending.getSnapshot()
    if (current === null) return
    this.pending.set(null)
    current.onCancel?.()
  }

  /**
   * Dismiss the active dialog when `predicate` matches it (for example when
   * the catalog drops the pending preset or its surface locks).
   * @param predicate - matches the pending confirmation to clear.
   */
  clearIf(predicate: (pending: PendingPermissionConfirmation) => boolean): void {
    const current = this.pending.getSnapshot()
    if (current !== null && predicate(current)) {
      this.pending.set(null)
      current.onCancel?.()
    }
  }

  /**
   * Append `preset` to `permission.skipConfirmations` on the host settings document.
   * Transport or permission refusals are absorbed so the user's mode switch still runs.
   * @param preset - machine preset id to opt out of future confirmations.
   */
  async persistSkip(preset: string): Promise<void> {
    if (this.disposed) return
    const mirrored = this.describeFace.getSnapshot()
    const view = mirrored.view?.namespaces.find(entry => entry.ns === PERMISSION_SETTINGS_NS)
    if (view === undefined || mirrored.view?.writable !== true) return
    const edit = skipConfirmationEdit(view.value, preset)
    if (edit === undefined) return
    let response
    try {
      response = await this.ctx.remote.settings.mutate(
        PERMISSION_SETTINGS_NS,
        [edit],
        view.revision,
      )
    } catch (_transportFailure) {
      // A failed opt-out save leaves the confirmation enabled on future switches.
      return
    }
    if (!this.isDisposed() && response.ok) {
      this.describeFace.acceptView(response.value)
    }
  }

  /** Detach the settings and mode-registry subscriptions and clear any open dialog. */
  dispose(): void {
    this.disposed = true
    this.stopDescribe()
    this.stopRegistry()
    this.pending.set(null)
  }

  private isDisposed(): boolean {
    return this.disposed
  }

  private syncSkipState(): void {
    const mirrored = this.describeFace.getSnapshot()
    const view = mirrored.view?.namespaces.find(entry => entry.ns === PERMISSION_SETTINGS_NS)
    if (view === undefined) {
      this.skipState.set(EMPTY_SKIP_STATE)
      return
    }
    this.skipState.set({
      skipped: new Set(readSkipConfirmations(view.value)),
      writable: mirrored.view?.writable === true,
    })
  }
}
