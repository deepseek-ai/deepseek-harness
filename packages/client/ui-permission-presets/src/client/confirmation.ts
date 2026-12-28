/**
 * Shared permission confirmation controller and persistent `skipConfirmations`
 * preference backed by the host `permission` settings namespace.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-api-remotes/client'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SettingsDescribeFace } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { PermissionCatalogState } from './catalog.ts'
import {
  PERMISSION_SETTINGS_NS,
  readSkipConfirmations,
  skipConfirmationEdit,
} from './settings-store.ts'
import { resolveModeConfirmation, type PermissionModeOption, type PermissionModeRegistry } from './registry.ts'

/** One permission switch that may need the user's risk acknowledgement. */
export type PermissionSwitch =
  | {
    /** Machine preset id being selected. */
    readonly preset: string
    readonly target: 'session'
    /** Session whose permission the switch changes. */
    readonly sessionId: SessionId
  }
  | {
    /** Machine preset id being selected. */
    readonly preset: string
    readonly target: 'default'
  }

/** The confirmation dialog currently waiting for the user's answer. */
export interface PendingPermissionConfirmation {
  readonly request: PermissionSwitch
  /** Host catalog option of the preset when the dialog opened. */
  readonly option: PermissionModeOption
}

/** Outcome of one {@link PermissionConfirmationController.ask}. */
export interface PermissionConfirmationAnswer {
  /** Whether the switch may proceed. */
  readonly confirmed: boolean
  /** Whether the user asked to skip this preset's confirmation from now on; the asking surface saves it. */
  readonly remember: boolean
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

const DECLINED: PermissionConfirmationAnswer = { confirmed: false, remember: false }
const CONFIRMED: PermissionConfirmationAnswer = { confirmed: true, remember: false }

/**
 * Owns the single active permission confirmation dialog and the persistent
 * `skipConfirmations` list on the host `permission` settings namespace.
 */
export class PermissionConfirmationController {
  /** Active confirmation waiting for user input, or null when closed. */
  readonly pending: HostObservable<PendingPermissionConfirmation | null>
  /** Mirrored `skipConfirmations` set and writability from host settings. */
  readonly skipState: HostObservable<PermissionSkipState>

  private readonly pendingStore = createSnapshotStore<PendingPermissionConfirmation | null>(null)
  private readonly skipStore = createSnapshotStore(EMPTY_SKIP_STATE)
  /** Settles the promise of the open dialog; undefined while none is open. */
  private answer: ((answer: PermissionConfirmationAnswer) => void) | undefined
  private readonly stopDescribe: () => void
  private readonly stopGeneration: () => void
  private readonly stopRegistry: () => void
  private readonly stopCatalog: () => void
  private disposed = false

  /**
   * @param describeFace - shared settings describe mirror.
   * @param ctx - client context carrying `remote:settings`.
   * @param registry - mode UI registry supplying confirmation copy.
   * @param catalog - Host catalog whose options a switch may select.
   */
  constructor(
    private readonly describeFace: SettingsDescribeFace,
    private readonly ctx: ClientContext,
    private readonly registry: PermissionModeRegistry,
    private readonly catalog: HostObservable<PermissionCatalogState>,
  ) {
    this.pending = this.pendingStore
    this.skipState = this.skipStore
    this.syncSkipState()
    this.stopDescribe = this.describeFace.subscribe(() => { this.syncSkipState() })
    // The mirror keeps serving the previous Host's view until a refresh lands;
    // an opt-out from one Host must not authorize a switch on another.
    const connection = ctx.get('connection') as ConnectionHandle
    this.stopGeneration = connection.generation.subscribe(() => { this.skipStore.set(EMPTY_SKIP_STATE) })
    this.stopRegistry = this.registry.store.subscribe(() => { this.revalidate() })
    this.stopCatalog = this.catalog.subscribe(() => { this.revalidate() })
  }

  /**
   * Decide one permission switch, opening the confirmation dialog when its
   * mode registers one and the user has not opted out. A dialog still open
   * for an earlier switch is declined first.
   * @param request - target preset and surface.
   * @param signal - declines the open dialog when aborted.
   * @returns the answer. A switch is declined without a dialog after
   * disposal, when the catalog does not offer the preset, or when the Host
   * requires a confirmation that no registration supplies.
   */
  ask(request: PermissionSwitch, signal?: AbortSignal): Promise<PermissionConfirmationAnswer> {
    if (this.disposed || signal?.aborted === true) return Promise.resolve(DECLINED)
    const option = this.optionOf(request)
    if (option === undefined) return Promise.resolve(DECLINED)
    const confirmation = resolveModeConfirmation(this.registry.store.getSnapshot(), option, request.target)
    if (confirmation === undefined) {
      return Promise.resolve(option.requiresConfirmation === true ? DECLINED : CONFIRMED)
    }
    if (confirmation.allowSkip !== false && this.skipStore.getSnapshot().skipped.has(request.preset)) {
      return Promise.resolve(CONFIRMED)
    }
    this.settle(DECLINED)
    return new Promise((resolve) => {
      const pending: PendingPermissionConfirmation = { request, option }
      const onAbort = (): void => {
        if (this.pendingStore.getSnapshot() === pending) this.settle(DECLINED)
      }
      this.answer = (answer) => {
        signal?.removeEventListener('abort', onAbort)
        resolve(answer)
      }
      this.pendingStore.set(pending)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  /**
   * Confirm the open dialog.
   * @param remember - whether the user checked "Don't remind me next time".
   */
  confirm(remember: boolean): void {
    this.settle({ confirmed: true, remember })
  }

  /**
   * Decline the open dialog without switching modes.
   * @param matches - limits the cancellation to a dialog for a matching switch; omitted, any open dialog is declined.
   */
  cancel(matches?: (request: PermissionSwitch) => boolean): void {
    const current = this.pendingStore.getSnapshot()
    if (current !== null && (matches === undefined || matches(current.request))) this.settle(DECLINED)
  }

  /**
   * Append `preset` to `permission.skipConfirmations` on the host settings document.
   * Transport or permission refusals are absorbed so the user's mode switch still runs.
   * @param preset - machine preset id to opt out of future confirmations.
   */
  async persistSkip(preset: string): Promise<void> {
    if (this.disposed) return
    const mirrored = this.describeFace.getSnapshot()
    if (mirrored.error !== null) return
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

  /** Detach the settings, registry, and catalog subscriptions and decline any open dialog. */
  dispose(): void {
    this.disposed = true
    this.stopDescribe()
    this.stopGeneration()
    this.stopRegistry()
    this.stopCatalog()
    this.settle(DECLINED)
  }

  private isDisposed(): boolean {
    return this.disposed
  }

  /** Close the open dialog, if any, and settle its promise. */
  private settle(answer: PermissionConfirmationAnswer): void {
    const resolve = this.answer
    if (resolve === undefined) return
    this.answer = undefined
    this.pendingStore.set(null)
    resolve(answer)
  }

  /** Host catalog option a switch selects, or undefined while the catalog does not offer it. */
  private optionOf(request: PermissionSwitch): PermissionModeOption | undefined {
    const catalog = this.catalog.getSnapshot().value
    if (catalog === null) return undefined
    const options = request.target === 'default' ? catalog.defaultOptions : catalog.options
    return options.find(option => option.value === request.preset)
  }

  /** Decline the open dialog once its preset left the catalog or lost its confirmation copy. */
  private revalidate(): void {
    const current = this.pendingStore.getSnapshot()
    if (current === null) return
    const option = this.optionOf(current.request)
    if (
      option === undefined
      || resolveModeConfirmation(this.registry.store.getSnapshot(), option, current.request.target) === undefined
    ) {
      this.settle(DECLINED)
    }
  }

  private syncSkipState(): void {
    const mirrored = this.describeFace.getSnapshot()
    // A failed refresh keeps serving the held view; only an error-free view backs a skip decision.
    const fresh = mirrored.error === null ? mirrored.view : undefined
    const view = fresh?.namespaces.find(entry => entry.ns === PERMISSION_SETTINGS_NS)
    if (fresh === undefined || view === undefined) {
      this.skipStore.set(EMPTY_SKIP_STATE)
      return
    }
    this.skipStore.set({
      skipped: new Set(readSkipConfirmations(view.value)),
      writable: fresh.writable,
    })
  }
}
