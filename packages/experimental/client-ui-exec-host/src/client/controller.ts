/** Per-Session state of the New Session execution-host option, read through the generated `execHostOption` Remote. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { ExecHostOptionListing, ExecHostOptionSelection, ExecHostOptionState } from '../types.ts'

/** What the option shows for one Session. */
export type ExecHostSnapshot =
  /** The Host has not answered yet; the option shows nothing. */
  | { readonly status: 'reading' }
  | { readonly status: 'ready'; readonly state: ExecHostOptionState }
  /** The Host cannot describe the Session's tool execution; the option shows nothing. */
  | { readonly status: 'unavailable' }

/** The face the option's slot entry injects. */
export interface ExecHostFace {
  /** Option state, bound by the renderer as `useExecHost`. */
  readonly hooks: { readonly execHost: SnapshotStore<ExecHostSnapshot> }
  /** Read the state unless a read already started. */
  readonly ensure: () => void
  /**
   * List one directory of an execution host.
   * @param handle - execution host handle from the state.
   * @param path - absolute directory to list, or undefined for the execution host's home directory.
   * @param signal - aborts the read.
   * @returns the listing, or the failure the menu reports.
   */
  readonly listDirectories: (handle: string, path: string | undefined, signal: AbortSignal) => Promise<RemoteResult<ExecHostOptionListing>>
  /**
   * Record the execution host and directory the Session's following tool calls run on, then publish the
   * committed selection.
   * @param handle - execution host handle from the state.
   * @param cwd - absolute directory on that execution host.
   * @returns the committed selection, or the failure the menu reports.
   */
  readonly select: (handle: string, cwd: string) => Promise<RemoteResult<ExecHostOptionSelection>>
  /**
   * Record that the Session's following tool calls run on the local machine, then publish the cleared selection.
   * @returns the failure, or success.
   */
  readonly clear: () => Promise<RemoteResult<void>>
}

/**
 * Reads one Session's execution hosts, selection, and directory listings through `ctx.remote.execHostOption`,
 * publishing what a selection call committed so the option needs no second read.
 */
export class ExecHostController {
  /** Option state published to the option. */
  readonly store: SnapshotStore<ExecHostSnapshot> = createSnapshotStore<ExecHostSnapshot>({ status: 'reading' })
  private started = false
  private disposed = false

  /**
   * @param ctx - the plugin context whose `remote.execHostOption` namespace answers.
   * @param sessionId - Session whose tool execution the option describes.
   */
  constructor(private readonly ctx: ClientContext, private readonly sessionId: SessionId) {}

  /** Stop publishing a late settlement. */
  dispose(): void {
    this.disposed = true
  }

  /**
   * Build the option's injected face.
   * @returns the option's state source and its calls.
   */
  face(): ExecHostFace {
    return {
      hooks: { execHost: this.store },
      ensure: () => {
        if (this.started) return
        this.started = true
        void this.load()
      },
      listDirectories: async (handle, path, signal) => await this.ctx.remote.execHostOption.listDirectories(handle, path, signal),
      select: async (handle, cwd) => {
        const answer = await this.ctx.remote.execHostOption.setSelection(this.sessionId, handle, cwd)
        if (answer.ok) this.publish(answer.value)
        return answer
      },
      clear: async () => {
        const answer = await this.ctx.remote.execHostOption.clearSelection(this.sessionId)
        if (answer.ok) this.publish(null)
        return answer
      },
    }
  }

  private async load(): Promise<void> {
    const answer = await this.ctx.remote.execHostOption.state(this.sessionId)
    if (this.disposed) return
    this.store.set(answer.ok ? { status: 'ready', state: answer.value } : { status: 'unavailable' })
  }

  /** Publish one committed selection beside the execution hosts the option already read. */
  private publish(selection: ExecHostOptionSelection | null): void {
    const snapshot = this.store.getSnapshot()
    if (this.disposed || snapshot.status !== 'ready') return
    this.store.set({ status: 'ready', state: { ...snapshot.state, selection } })
  }
}
