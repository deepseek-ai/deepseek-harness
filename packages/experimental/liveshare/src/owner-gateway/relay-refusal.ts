/**
 * Stop reconnecting on rejected credentials, missing shares or unsupported protocols. Bound retries for
 * transient failures by both elapsed time and attempt count.
 * @see [Understand the implementation](../../README.md#understand-the-implementation)
 */

/** The Relay handshake statuses that end a registration for good. */
const RELAY_REFUSAL_STATUSES: readonly number[] = [401, 403, 404, 410, 426]

/** Failed dials allowed without an intervening admission. */
export const RELAY_TRANSIENT_ATTEMPT_LIMIT = 20

/** Maximum time from the first unadmitted dial, including handshakes and backoff delays. */
export const RELAY_TRANSIENT_WINDOW_MS = 3_600_000

/**
 * Read one handshake status as a decision about the registration it carried.
 * @param status HTTP status the Relay answered the gateway handshake with, if it answered.
 * @returns The refusal to report, or undefined when the failure is worth retrying.
 */
export function relayRefusal(status: number | undefined): string | undefined {
  if (status !== undefined && RELAY_REFUSAL_STATUSES.includes(status)) {
    return `relay refused registration status=${String(status)}`
  }
  return undefined
}
