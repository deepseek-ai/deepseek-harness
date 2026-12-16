/** Per-Session state of the Session panel row, read through the generated `execHostOption` Remote. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ExecHostOptionState } from '../types.ts'

/** What the Host says about one Session's tool execution. */
export type ExecHostSnapshot =
  /** The Host has not answered yet; nothing is shown. */
  | { readonly status: 'reading' }
  | { readonly status: 'ready'; readonly state: ExecHostOptionState }
  /** The Host cannot describe the Session's tool execution; nothing is shown. */
  | { readonly status: 'unavailable' }

/** The face the Session panel row injects. */
export interface ExecHostFace {
  /** The Host's answer, bound by the renderer as `useExecHost`. */
  readonly hooks: { readonly execHost: SnapshotStore<ExecHostSnapshot> }
  /** Read the state unless a read already started. */
  readonly ensure: () => void
}

/** Reads the execution hosts and the selection of one Session once, through `ctx.remote.execHostOption`. */
export class ExecHostController {
  /** The Host's answer, published to the row. */
  readonly store: SnapshotStore<ExecHostSnapshot> = createSnapshotStore<ExecHostSnapshot>({ status: 'reading' })
  private started = false
  private disposed = false

  /**
   * @param ctx - the plugin context whose `remote.execHostOption` namespace answers.
   * @param sessionId - Session whose tool execution is described.
   */
  constructor(private readonly ctx: ClientContext, private readonly sessionId: SessionId) {}

  /** Stop publishing a late settlement. */
  dispose(): void {
    this.disposed = true
  }

  /**
   * Build the injected face.
   * @returns the state source and the call that starts its read.
   */
  face(): ExecHostFace {
    return {
      hooks: { execHost: this.store },
      ensure: () => {
        if (this.started) return
        this.started = true
        void this.load()
      },
    }
  }

  private async load(): Promise<void> {
    const answer = await this.ctx.remote.execHostOption.state(this.sessionId)
    if (this.disposed) return
    this.store.set(answer.ok ? { status: 'ready', state: answer.value } : { status: 'unavailable' })
  }
}
