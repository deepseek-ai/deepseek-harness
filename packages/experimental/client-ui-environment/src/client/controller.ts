/** Per-Session state of the New Session execution-environment option, read through the generated `environmentOption` Remote. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { EnvironmentListing, EnvironmentSelection, EnvironmentState } from '../types.ts'

/** What the option shows for one Session. */
export type EnvironmentSnapshot =
  /** The Host has not answered yet; the option shows nothing. */
  | { readonly status: 'reading' }
  | { readonly status: 'ready'; readonly state: EnvironmentState }
  /** The Host cannot describe the Session's tool execution; the option shows nothing. */
  | { readonly status: 'unavailable' }

/** The face the option's slot entry injects. */
export interface EnvironmentFace {
  /** Option state, bound by the renderer as `useEnvironment`. */
  readonly hooks: { readonly environment: SnapshotStore<EnvironmentSnapshot> }
  /** Read the state unless a read already started. */
  readonly ensure: () => void
  /**
   * List one directory of an execution environment.
   * @param handle - environment handle from the state.
   * @param path - absolute directory to list.
   * @param signal - aborts the read.
   * @returns the listing, or the failure the menu reports.
   */
  readonly listDirectories: (handle: string, path: string, signal: AbortSignal) => Promise<RemoteResult<EnvironmentListing>>
  /**
   * Record the execution environment and directory the Session's following tool calls run in, then publish the
   * committed selection.
   * @param handle - environment handle from the state.
   * @param cwd - absolute directory in that environment.
   * @returns the committed selection, or the failure the menu reports.
   */
  readonly select: (handle: string, cwd: string) => Promise<RemoteResult<EnvironmentSelection>>
  /**
   * Record that the Session's following tool calls run on the local machine, then publish the cleared selection.
   * @returns the failure, or success.
   */
  readonly clear: () => Promise<RemoteResult<void>>
}

/**
 * Reads one Session's execution environments, selection, and directory listings through `ctx.remote.environmentOption`,
 * publishing what a selection call committed so the option needs no second read.
 */
export class EnvironmentController {
  /** Option state published to the option. */
  readonly store: SnapshotStore<EnvironmentSnapshot> = createSnapshotStore<EnvironmentSnapshot>({ status: 'reading' })
  private started = false
  private disposed = false

  /**
   * @param ctx - the plugin context whose `remote.environmentOption` namespace answers.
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
  face(): EnvironmentFace {
    return {
      hooks: { environment: this.store },
      ensure: () => {
        if (this.started) return
        this.started = true
        void this.load()
      },
      listDirectories: async (handle, path, signal) => await this.ctx.remote.environmentOption.listDirectories(handle, path, signal),
      select: async (handle, cwd) => {
        const answer = await this.ctx.remote.environmentOption.setSelection(this.sessionId, handle, cwd)
        if (answer.ok) this.publish(answer.value)
        return answer
      },
      clear: async () => {
        const answer = await this.ctx.remote.environmentOption.clearSelection(this.sessionId)
        if (answer.ok) this.publish(null)
        return answer
      },
    }
  }

  private async load(): Promise<void> {
    const answer = await this.ctx.remote.environmentOption.state(this.sessionId)
    if (this.disposed) return
    this.store.set(answer.ok ? { status: 'ready', state: answer.value } : { status: 'unavailable' })
  }

  /** Publish one committed selection beside the environments the option already read. */
  private publish(selection: EnvironmentSelection | null): void {
    const snapshot = this.store.getSnapshot()
    if (this.disposed || snapshot.status !== 'ready') return
    this.store.set({ status: 'ready', state: { ...snapshot.state, selection } })
  }
}
