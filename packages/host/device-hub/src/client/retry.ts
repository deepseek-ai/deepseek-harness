/** Retry timing for calls made while the Host replaces Device Hub. */
import type { RemoteFailure } from '@deepseek-ai/dsh-typert-protocol'
import { pollInterval } from '../timing.ts'

/**
 * Keep the last known Host interval when Gateway reports that the directory is unavailable.
 * @param failure - failure returned by the directory or Gateway.
 * @param lastInterval - most recent interval supplied by the Host.
 * @returns the retry delay for an unavailable Hub, or undefined for a terminal failure.
 */
export function hubRetryDelay(failure: RemoteFailure | undefined, lastInterval: number | undefined): number | undefined {
  switch (failure?.code) {
    case 'device-hub/disposed': {
      const delay = failure.details.retryAfterMs
      return Number.isInteger(delay) && delay >= pollInterval.min && delay <= pollInterval.max ? delay : pollInterval.default
    }
    case 'gateway/definition-unavailable':
    case 'gateway/invocation-unavailable':
    case 'gateway/service-unavailable':
      return lastInterval ?? pollInterval.default
    default:
      return undefined
  }
}
