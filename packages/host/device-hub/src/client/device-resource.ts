/** Subscribers share a read-only device directory for the current connection. */
import type { Context } from '@deepseek-ai/cordis'
import type { ResourceProvider } from '@deepseek-ai/dsh-client-resources/client'
import { RemoteError, remoteErrorOf, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-device-hub/remote'
import type { DeviceList } from '../types.ts'
import { hubRetryDelay } from './retry.ts'

export type { DeviceList } from '../types.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface ResourceProtocolMap {
    /** The Host identifier and read-only device directory for this connection. */
    'device-hub': DeviceList
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The device list request did not return a response. */
    'device-hub/read-failed': {}
  }
}

/**
 * Poll each held list at the Host's interval and keep polling while the Host replaces the Hub.
 * @param remote - authenticated directory reader.
 * @returns the provider and a callback that wakes waiting lists.
 */
export function deviceResource(remote: Pick<Context['remote']['deviceHub'], 'list'>): {
  provider: ResourceProvider<'device-hub'>
  refresh: () => void
} {
  const refreshes = new EventTarget()
  return {
    refresh: () => { refreshes.dispatchEvent(new Event('refresh')) },
    provider: {
      protocol: 'device-hub',
      async *open(_address, { signal }) {
        let pollIntervalMs: number | undefined
        while (!signal.aborted) {
          const wake = Promise.withResolvers<undefined>()
          const ready = (): void => { wake.resolve(undefined) }
          const reading = new AbortController()
          const readSignal = AbortSignal.any([reading.signal, signal])
          const refresh = (): void => { reading.abort(); ready() }
          let timer: ReturnType<typeof setTimeout> | undefined
          refreshes.addEventListener('refresh', refresh)
          signal.addEventListener('abort', ready, { once: true })
          try {
            let frame: RemoteResult<DeviceList>
            try {
              frame = await remote.list(readSignal)
            } catch (error) {
              frame = { ok: false, error: remoteErrorOf(error) ?? new RemoteError('device-hub/read-failed', 'Could not read devices.', {}) }
            }
            if (readSignal.aborted) continue
            pollIntervalMs = frame.ok ? frame.value.pollIntervalMs : hubRetryDelay(frame.error, pollIntervalMs)
            if (pollIntervalMs !== undefined) timer = setTimeout(ready, pollIntervalMs)
            yield frame
            await wake.promise
          } finally {
            clearTimeout(timer)
            refreshes.removeEventListener('refresh', refresh)
            signal.removeEventListener('abort', ready)
          }
        }
      },
    },
  }
}
