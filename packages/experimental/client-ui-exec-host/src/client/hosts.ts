/** The execution hosts the Host lists, followed through the generated `execHostOption` Remote's stream. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { RemoteStream } from '@deepseek-ai/dsh-api-gateway/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { ExecHostOptionHost } from '../types.ts'

/** Whether the Host's list of execution hosts is known. */
export type ExecHostListStatus =
  /** The Host has not sent a list yet. */
  | 'pending'
  /** The store holds the list the Host sent last. */
  | 'listed'
  /** The stream failed or ended, so the store is empty and stays so. */
  | 'failed'

/** The face that gives a component the page's list of execution hosts. */
export interface ExecHostListFace {
  readonly hooks: {
    /** The execution hosts the Host lists, bound by the renderer as `useExecHosts`. */
    readonly execHosts: SnapshotStore<readonly ExecHostOptionHost[]>
    /** Whether that list is known, bound by the renderer as `useExecHostsStatus`. */
    readonly execHostsStatus: SnapshotStore<ExecHostListStatus>
  }
}

/**
 * Follows the Host's execution hosts from construction until disposal. The stream reconnects after a lost
 * connection and keeps the last list meanwhile. A stream that fails or ends stays closed and leaves no host listed,
 * so nothing that depends on the list is offered.
 */
export class ExecHostList {
  /** The listed execution hosts, in registration order; empty until the Host answers. */
  readonly store: SnapshotStore<readonly ExecHostOptionHost[]> = createSnapshotStore<readonly ExecHostOptionHost[]>([])
  /** Whether {@link store} is still unanswered, holds the Host's list, or is empty because the stream failed. */
  readonly status: SnapshotStore<ExecHostListStatus> = createSnapshotStore<ExecHostListStatus>('pending')
  /** The list and its status, for every component that names a Session's host. */
  readonly face: ExecHostListFace = { hooks: { execHosts: this.store, execHostsStatus: this.status } }
  private readonly stream: RemoteStream<readonly ExecHostOptionHost[]>
  private readonly following: Promise<void>

  /** @param ctx - the plugin context whose `remote.execHostOption` namespace answers. */
  constructor(private readonly ctx: ClientContext) {
    this.stream = ctx.remote.$stream<readonly ExecHostOptionHost[]>({
      name: 'Execution hosts',
      open: signal => ctx.remote.execHostOption.watchHosts(signal),
      ended: () => new HarnessError('the execution hosts stream ended', 'EXEC_HOST_LIST_ENDED'),
    })
    this.following = this.follow()
  }

  /**
   * Close the stream.
   * @returns once the stream's consumer has stopped.
   */
  async dispose(): Promise<void> {
    await this.stream.dispose()
    await this.following
  }

  private async follow(): Promise<void> {
    try {
      for await (const item of this.stream) {
        this.store.set(item.value)
        this.status.set('listed')
        item.accept()
      }
    } catch (error) {
      // Disposal ends the stream without an error, so every caught failure is a live stream failure.
      this.store.set([])
      this.status.set('failed')
      this.ctx.logger.warn('execution hosts stream failed: %s', error)
    }
  }
}
