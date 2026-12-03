/** Read-only remote configuration service; consumers decide whether and how to use its values. */
import { Context, Service } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-deepseek-account'
import { getOrCreateAnonymousUserId } from '@deepseek-ai/dsh-anonymous-user-id'
import { requestConfiguration } from './request.ts'
import { DomainCache } from './cache.ts'
import { ConfigController } from './controller.ts'
import { bridgeLogger, type ConfigLogger } from './logger.ts'
import { Config } from './config.ts'
import type { RemoteConfigSnapshot } from './protocol.ts'

export type { Config } from './config.ts'
export type { Configuration, RemoteConfigSnapshot } from './protocol.ts'
export type { ConfigLogger, ConfigLogRecord } from './logger.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Cached remote settings; reads never change application features. */
    remoteConfig: RemoteConfig
  }
}

/** Background retrieval backed by a versioned storage domain. */
export class RemoteConfig extends Service {
  static inject = ['storageDomain']
  static Config = Config
  private controller!: ConfigController

  /**
   * @param ctx Host service and lifetime owner.
   * @param config Validated request and scheduling settings.
   * @param logger Optional diagnostic sink for direct construction. Cordis Loader supplies only ctx and config,
   * so loaded plugins forward module-defined records to the owning context's logger.
   */
  constructor(ctx: Context, config: Config, logger: ConfigLogger = bridgeLogger(ctx.logger)) {
    super(ctx, 'remoteConfig')
    ctx.effect(() => {
      this.controller = new ConfigController(config, new DomainCache(ctx.storageDomain), logger,
        (settings, signal) => requestConfiguration(settings, signal, {
          anonymousId: getOrCreateAnonymousUserId,
          userId: async () => (await ctx.get('deepseekAccount')?.getDeviceIdentity())?.userId,
        }))
      return () => this.controller.stop()
    })
  }

  /**
   * Read without I/O. Later reads may return different values; existing snapshots remain immutable.
   * @see [Reading and subscribing](https://github.com/deepseek-ai/deepseek-harness/blob/HEAD/packages/boot/remote-config/README.md#reading-and-subscribing)
   * @returns Current immutable snapshot. For cached settings, the fetch time comes from the saved record.
   */
  get(): RemoteConfigSnapshot { return this.controller.get() }

  /**
   * Deliver the current snapshot immediately, then the first usable configuration and changes to known feature values.
   * @param listener Receives an immutable snapshot. Delivery does not wait for asynchronous callbacks.
   * @returns A disposer that stops delivery for this subscription.
   * @see [Reading and subscribing](https://github.com/deepseek-ai/deepseek-harness/blob/HEAD/packages/boot/remote-config/README.md#reading-and-subscribing)
   */
  subscribe(listener: (snapshot: RemoteConfigSnapshot) => void | Promise<void>): () => void {
    return this.controller.subscribe(listener)
  }
}

export default RemoteConfig
