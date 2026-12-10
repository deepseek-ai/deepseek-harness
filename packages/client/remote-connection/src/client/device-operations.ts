/** Immediate sign-out requests and their notices in the browser shell. */
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { RemoteResult, TypertClientRemote } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-device-hub/remote'
import type { DeviceId, DeviceLogoutResult } from '@deepseek-ai/dsh-device-hub/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'

type Outcome = Extract<DeviceLogoutResult, { status: 'rejected' }>['reason']
  | 'completed' | 'partial' | 'failed' | 'unknown' | 'current-device' | 'device-required'

interface Notice {
  readonly sequence: number
  readonly name: string
  readonly outcome: Outcome
}

interface LogoutState {
  readonly available: boolean
  readonly pending: ReadonlyMap<DeviceId, string>
  readonly notices: readonly Notice[]
}

/** Directory gestures and shell notices for the active owner. */
export interface DeviceOperationsFace {
  readonly hooks: { readonly deviceLogout: ObservableSnapshot<LogoutState> }
  /**
   * Submit one confirmed sign-out request.
   * @param id - selected directory device.
   * @param name - device name shown in the confirmation and resulting notice.
   * @returns once the Host replies or the connection ends.
   */
  logoutDevice(id: DeviceId, name: string): Promise<void>
  /**
   * Remove the notice whose display time elapsed.
   * @param sequence - displayed notice.
   */
  dismissDeviceNotice(this: void, sequence: number): void
}

function outcomeOf(frame: RemoteResult<DeviceLogoutResult>): Outcome {
  if (!frame.ok) {
    if (frame.error.code === 'device-hub/current-device') return 'current-device'
    if (frame.error.code === 'device-hub/device-required') return 'device-required'
    return 'unknown'
  }
  const result = frame.value
  const status = result.status
  switch (status) {
    case 'rejected': return result.reason
    case 'completed': return 'completed'
    case 'failed': return result.issuers.some(issuer => issuer.state === 'partial' || issuer.state === 'revoked')
      ? 'partial' : 'failed'
    /* v8 ignore next -- the generated Remote decodes this closed status union. */
    default: return assertNever(status, 'device logout status')
  }
}

/** Keeps outstanding device requests and their feedback alive after settings closes. */
export class DeviceOperations {
  private readonly state = createSnapshotStore<LogoutState>({ available: false, pending: new Map(), notices: [] })
  private grant?: AbortController
  private sequence = 0

  /** @param remote - the Device Hub's sign-out endpoint. */
  constructor(private readonly remote: Pick<TypertClientRemote['deviceHub'], 'requestLogout'>) {}

  /**
   * Connect the directory and its shell toast to the same request state.
   * @returns the actions and observable state injected into both slots.
   */
  inject(): DeviceOperationsFace {
    return {
      hooks: { deviceLogout: this.state },
      logoutDevice: (id, name) => this.logout(id, name),
      dismissDeviceNotice: (sequence) => {
        const state = this.state.getSnapshot()
        if (state.notices[0]?.sequence === sequence) this.state.set({ ...state, notices: state.notices.slice(1) })
      },
    }
  }

  /**
   * Activate the current grant or report interrupted requests when access ends.
   * @param available - whether the current connection grants device sign-out.
   */
  setAvailable(available: boolean): void {
    this.grant?.abort()
    if (available) this.grant = new AbortController()
    else delete this.grant
    const state = this.state.getSnapshot()
    const notices = Array.from(state.pending.values(), name => this.notice(name, 'unknown'))
    this.state.set({ available, pending: new Map(), notices: [...state.notices, ...notices] })
  }

  /** Cancel calls from the previous connection before accepting new confirmations. */
  reset(): void { this.setAvailable(this.grant !== undefined) }

  private notice(name: string, outcome: Outcome): Notice {
    return { sequence: ++this.sequence, name, outcome }
  }

  private async logout(id: DeviceId, name: string): Promise<void> {
    const signal = this.grant?.signal
    const state = this.state.getSnapshot()
    if (!signal || state.pending.has(id)) return
    this.state.set({ ...state, pending: new Map(state.pending).set(id, name) })
    let outcome: Outcome
    try {
      outcome = outcomeOf(await this.remote.requestLogout(id, signal))
    } catch (_requestError) {
      outcome = 'unknown'
    }
    if (signal.aborted) return
    const latest = this.state.getSnapshot()
    const pending = new Map(latest.pending)
    pending.delete(id)
    this.state.set({ ...latest, pending, notices: [...latest.notices, this.notice(name, outcome)] })
  }
}
