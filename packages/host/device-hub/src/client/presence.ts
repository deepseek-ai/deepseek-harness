/** The page holds one presence stream across Gateway reconnections. */
import type { RemoteStream, RemoteStreamOptions } from '@deepseek-ai/dsh-api-gateway/client'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { DevicePresence } from '../types.ts'
import { hubRetryDelay } from './retry.ts'

/**
 * Keep one device presence stream active and let the Gateway recover carrier failures.
 * Reopen on the same connection when the Host replaces the Hub. A terminal refusal waits for a new connection.
 * @param create - Gateway stream factory with the Host's connection-generation source.
 * @param open - authenticated presence stream for the calling Peer.
 * @param report - reports a terminal failure, including an unexpected end of the stream.
 * @returns reconnection notification and a disposer that drains the stream.
 */
export function followPresence(
  create: (options: RemoteStreamOptions<DevicePresence>) => RemoteStream<DevicePresence>,
  open: (signal: AbortSignal) => AsyncIterable<DevicePresence>,
  report: (error: unknown) => void,
): { connected: () => void; dispose(): Promise<void> } {
  let active: RemoteStream<DevicePresence> | undefined
  let closed = false
  let observing = Promise.resolve()
  let retryAfterMs: number | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  const connected = (): void => {
    if (closed || active !== undefined) return
    clearTimeout(retryTimer)
    const stream = create({
      name: 'Device presence',
      open,
      ended: () => new HarnessError('Device presence stream ended.', 'DEVICE_HUB_PRESENCE_ENDED'),
    })
    active = stream
    observing = (async () => {
      try {
        for await (const frame of stream) {
          frame.accept()
          retryAfterMs = undefined
        }
      } catch (error) {
        retryAfterMs = hubRetryDelay(remoteErrorOf(error), retryAfterMs)
        if (retryAfterMs === undefined) report(error)
        else retryTimer = setTimeout(connected, retryAfterMs)
      } finally {
        active = undefined
      }
    })()
  }
  connected()
  return {
    connected,
    async dispose() {
      closed = true
      await active?.dispose()
      await observing
      clearTimeout(retryTimer)
    },
  }
}
