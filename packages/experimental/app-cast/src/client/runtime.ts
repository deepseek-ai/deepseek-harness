/** Viewer-owned subscription for the on-screen Session. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertClientRemote } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-app-cast/remote'
import type { AppCastId, AppCastState } from '../types.ts'

/** Keeps user dismissals local until the Host removes the capture or reports a newer visit. */
export class AppCastClient {
  /** Latest visible capture states for this client; empty while nothing is watched. */
  readonly windows = createSnapshotStore<readonly AppCastState[]>([])
  private session: SessionId | undefined
  private controller: AbortController | undefined
  private readonly dismissed = new Map<AppCastId, number>()
  private readonly pending = new Set<Promise<void>>()

  /** @param remote Application casting Remote. @param report Report transport errors. */
  constructor(private readonly remote: TypertClientRemote['appCast'], private readonly report: (error: unknown) => void) {}

  private track(task: Promise<void>): void {
    this.pending.add(task)
    void task.catch(this.report).finally(() => this.pending.delete(task))
  }

  /** Replace the current viewing subscription.
   * @param session Visible Session with automatic previews enabled, or undefined to stop. */
  watch(session: SessionId | undefined): void {
    if (this.session === session) return
    this.session = session
    this.controller?.abort()
    this.dismissed.clear()
    this.windows.set([])
    if (session) {
      const controller = new AbortController()
      this.controller = controller
      this.track(this.observe(session, controller.signal))
    }
  }

  private async observe(session: SessionId, signal: AbortSignal): Promise<void> {
    try {
      for await (const snapshot of this.remote.events(session, signal)) {
        if (signal.aborted) break
        for (const [id, visit] of this.dismissed) {
          if (!snapshot.some(state => state.id === id && state.visit <= visit)) this.dismissed.delete(id)
        }
        this.windows.set(snapshot.filter(state => !this.dismissed.has(state.id)))
      }
      if (!signal.aborted) throw new Error('Application preview connection ended.')
    } finally {
      if (!signal.aborted) this.windows.set([])
    }
  }

  /** Hide the displayed access and notify its capture owner.
   * @param state Capture visible when the user closed its panel. */
  dismiss(state: AppCastState): void {
    const { id, visit } = state
    this.dismissed.set(id, visit)
    this.windows.set(this.windows.getSnapshot().filter(state => state.id !== id))
    this.track(this.remote.dismiss(id, visit).then((result) => {
      if (!result.ok) throw new Error(result.error.message)
    }))
  }

  /** Restart a failed capture; the Host replaces it only while it still shows this visit.
   * @param state Capture whose failure the person asked to retry. */
  retry(state: AppCastState): void {
    const { id, visit } = state
    this.track(this.remote.retry(id, visit).then((result) => {
      if (!result.ok) throw new Error(result.error.message)
    }))
  }

  /** Stop watching and drain outstanding operations.
   * @returns Completion of subscription and outstanding close requests. */
  async dispose(): Promise<void> {
    this.watch(undefined)
    await Promise.allSettled(this.pending)
  }
}
