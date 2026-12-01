/** Deployment settings for bounded periodic configuration retrieval. */
import z from '@deepseek-ai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'

/** Public configuration endpoint; deployments may override it. */
export const CONFIG_ENDPOINT = 'https://harness.deepseek.com/api/v0/config'

/** Request limits and completion-based refresh scheduling. */
export interface Config {
  /** HTTP(S) endpoint without embedded credentials. */
  endpoint: string
  /** Interval after a successful retrieval. */
  refreshIntervalMs: number
  /** Failure delays in order; the last delay repeats. */
  retryIntervalsMs: number[]
  /** Symmetric fractional jitter applied to refresh and retry delays. */
  jitterRatio: number
  /** Deadline spanning connection, headers and the complete response body. */
  timeoutMs: number
  /** Maximum decompressed response bytes before parsing. */
  maxResponseBytes: number
}

// Reserve headroom for the maximum allowed positive jitter.
const delay = () => z.number().step(1).min(1).max(Math.floor(MAX_TIMER_DELAY_MS / 1.5))
/** Loader-validated deployment configuration. */
export const Config = z.object({
  endpoint: z.transform(z.string(), (value) => {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) {
      throw new Error('Configuration endpoint must use HTTP(S) without credentials or a fragment.')
    }
    return url.href
  }).default(CONFIG_ENDPOINT),
  refreshIntervalMs: delay().default(1_200_000),
  retryIntervalsMs: z.array(delay()).min(1).default([120_000, 300_000, 600_000, 1_200_000, 1_800_000]),
  jitterRatio: z.number().min(0).max(0.5).default(0.1),
  timeoutMs: z.number().step(1).min(1).max(MAX_TIMER_DELAY_MS).default(10_000),
  maxResponseBytes: z.number().step(1).min(1).max(1_048_576).default(65_536),
}) satisfies z<Config>
