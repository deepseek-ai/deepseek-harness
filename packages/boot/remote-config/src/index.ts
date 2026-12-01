/** Read-only remote configuration service; consumers decide whether and how to use its values. */
import { Context, Service } from '@deepseek-ai/cordis'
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
   * @param logger Optional sink; omitted to bridge the owning context's logger.
   */
  constructor(ctx: Context, config: Config, logger: ConfigLogger = bridgeLogger(ctx.logger)) {
    super(ctx, 'remoteConfig')
    ctx.effect(() => {
      this.controller = new ConfigController(config, new DomainCache(ctx.storageDomain), logger)
      return () => this.controller.stop()
    })
  }

  /**
   * Read without I/O; absent cache uses conservative defaults.
   * @returns Immutable current settings and last successful retrieval time.
   */
  get(): RemoteConfigSnapshot { return this.controller.get() }
}

export default RemoteConfig
