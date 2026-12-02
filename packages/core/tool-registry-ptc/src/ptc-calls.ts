/** Cancellation and settlement of complete PTC calls, including nested tools. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-working-directory'
import { errorMessage } from '@deepseek-ai/dsh-error'
import { CodeRunFailedError } from './errors.ts'

/** A committed workspace switch interrupts program preparation or execution. */
export class WorkspaceRootChanged extends CodeRunFailedError {}

interface Call {
  policy: SandboxExecutionPolicy | undefined
  controller: AbortController
  workspace: AbortController
  signal: AbortSignal
  done: Promise<void>
}

interface Reset {
  done: Promise<void>
  settled: boolean
}

/** Serializes recovery with complete calls, including their nested-tool cleanup. */
export class PtcCalls {
  private readonly calls = new Map<SessionId, Set<Call>>()
  private readonly resets = new Map<SessionId, Reset>()
  private disposed = false

  /**
   * Observe policy changes for the owning registry.
   * @param ctx - Registry lifecycle and Session events.
   */
  constructor(ctx: Context) {
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'sandbox/mode' && event.type !== 'workspace-root/change') return
      for (const call of this.calls.get(session.id) ?? []) {
        if (call.policy === undefined) continue
        if (event.type === 'sandbox/mode') {
          if (call.policy.mode !== event.data.mode) call.controller.abort(new Error('sandbox mode changed'))
        } else if (call.policy.workspaceRoot !== event.data.cwd) {
          call.workspace.abort(new WorkspaceRootChanged(
            `The workspace root changed to ${JSON.stringify(event.data.cwd)}. The current program was stopped.`,
          ))
        }
      }
    }, { global: true })
    ctx.effect(() => async () => {
      this.disposed = true
      const calls = [...this.calls.values()].flatMap(calls => [...calls])
      for (const call of calls) call.controller.abort(new Error('PTC tool registry disposed'))
      // Reset callers report release failures; disposal still waits for every call.
      await Promise.allSettled([...calls.map(call => call.done), ...[...this.resets.values()].map(reset => reset.done)])
    }, 'PTC calls')
  }

  /**
   * Await canceled predecessors before resolving authority and admitting a call.
   * @param sessionId - Calling Session.
   * @param signal - Caller cancellation.
   * @param policy - Current standing file policy, if supported, read after preceding cleanup.
   * @param run - Receives the program signal, standing policy, and a tool signal that remains live across a workspace switch.
   * @returns The call result.
   */
  async run<T>(
    sessionId: SessionId, signal: AbortSignal, policy: () => SandboxExecutionPolicy | undefined,
    run: (signal: AbortSignal, standingPolicy: SandboxExecutionPolicy | undefined, toolSignal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    for (;;) {
      const reset = this.resets.get(sessionId)
      if (reset !== undefined) {
        try { await reset.done } catch (error) {
          throw new CodeRunFailedError(`Program environment unavailable: ${errorMessage(error)}. Ask the host to reset it before running more code.`)
        }
        continue
      }
      const pending = [...this.calls.get(sessionId) ?? []].filter(call => call.signal.aborted)
      if (pending.length === 0) break
      await Promise.all(pending.map(call => call.done))
    }
    signal.throwIfAborted()
    if (this.disposed) throw new CodeRunFailedError('PTC tool registry disposed', 'CODE_RUN_UNAVAILABLE')
    const controller = new AbortController()
    const workspace = new AbortController()
    const done = Promise.withResolvers<undefined>()
    const toolSignal = AbortSignal.any([signal, controller.signal])
    const currentSignal = AbortSignal.any([toolSignal, workspace.signal])
    const call = { policy: policy(), controller, workspace, signal: currentSignal, done: done.promise }
    let calls = this.calls.get(sessionId)
    if (calls === undefined) this.calls.set(sessionId, calls = new Set())
    calls.add(call)
    try { return await run(currentSignal, call.policy, toolSignal) } finally {
      calls.delete(call)
      if (calls.size === 0) this.calls.delete(sessionId)
      done.resolve(undefined)
    }
  }

  /**
   * Check whether a Session currently has an admitted or running call.
   * @param sessionId - Session to inspect.
   * @returns `true` when at least one call for `sessionId` is active.
   */
  isActive(sessionId: SessionId): boolean {
    return (this.calls.get(sessionId)?.size ?? 0) > 0
  }

  /**
   * Cancel calls and release their environment independently of program cooperation.
   * A failed release blocks new calls until a later reset succeeds.
   * @param sessionId - Calling Session.
   * @param release - Host operation that terminates and cleans the owned environment.
   * @returns Completion after release and all canceled calls settle; concurrent resets share it.
   */
  reset(sessionId: SessionId, release: () => Promise<void>): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('PTC tool registry disposed'))
    const previous = this.resets.get(sessionId)
    if (previous !== undefined && !previous.settled) return previous.done
    const done = Promise.withResolvers<undefined>()
    const reset = { done: done.promise, settled: false }
    this.resets.set(sessionId, reset)
    const calls = [...this.calls.get(sessionId) ?? []]
    for (const call of calls) call.controller.abort(new Error('PTC environment reset'))
    void Promise.allSettled([Promise.resolve().then(release), ...calls.map(call => call.done)]).then((results) => {
      const failure = results.find(result => result.status === 'rejected')
      if (failure !== undefined) throw failure.reason
    }).then(() => {
      reset.settled = true
      this.resets.delete(sessionId)
      done.resolve(undefined)
    }, (error: unknown) => {
      reset.settled = true
      done.reject(error)
    })
    return reset.done
  }
}
