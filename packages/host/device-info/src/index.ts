/** On-demand local system collection owned by the Cordis plugin lifetime. */
import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { collectSystemInfo } from './system.ts'
import type { DeviceInfoCollector, SystemDeviceInfo } from './types.ts'

/** Bounds applied separately to each fixed operating-system query. */
export interface Config {
  /** Maximum execution time per query, in milliseconds. */
  queryTimeoutMillis: number
  /** Maximum bytes captured from a metadata file or either command output stream. */
  queryMaxOutputBytes: number
}

/** Collects the machine running this service, without recording or transmitting the result. */
export default class DeviceInfo extends Service implements DeviceInfoCollector {
  static Config = z.object({
    queryTimeoutMillis: z.number().step(1).min(1).max(2_147_483_647).default(5000),
    queryMaxOutputBytes: z.number().step(1).min(1).max(2_147_483_647).default(16384),
  })

  private readonly lifetime = new AbortController()
  private readonly pending = new Set<Promise<SystemDeviceInfo>>()

  /**
   * @param ctx - plugin context owning the service and its in-flight queries.
   * @param config - validated per-query limits.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'deviceInfo')
    ctx.effect(() => async () => {
      this.lifetime.abort()
      await Promise.allSettled(this.pending)
    }, 'device-info: system collection')
  }

  /**
   * Collect a fresh local system description within the configured query limits.
   * @param signal - caller cancellation, combined with service disposal.
   * @returns available system facts and reasons for missing fields.
   * @throws on cancellation, after started queries close their resources.
   */
  async collect(signal: AbortSignal): Promise<SystemDeviceInfo> {
    const collecting = AbortSignal.any([signal, this.lifetime.signal])
    collecting.throwIfAborted()
    const result = collectSystemInfo({
      timeoutMillis: this.config.queryTimeoutMillis,
      maxOutputBytes: this.config.queryMaxOutputBytes,
      signal: collecting,
    })
    this.pending.add(result)
    try { return await result } finally { this.pending.delete(result) }
  }
}
