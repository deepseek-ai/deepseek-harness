/** One lifecycle owns cache loading, requests, retry scheduling and shutdown. */
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { DEFAULT_FEATURES, type Configuration, type RemoteConfigSnapshot } from './protocol.ts'
import { requestConfiguration, type RequestResult } from './request.ts'
import type { Config } from './config.ts'
import type { ConfigCache } from './cache.ts'
import type { ConfigLogger, ConfigLogRecord } from './logger.ts'

/** Request adapter uses the controller's cancellation signal. */
export type RequestConfiguration = (config: Config, signal: AbortSignal) => Promise<RequestResult>

/** Single-request controller; current values remain usable when networking or persistence fails. */
export class ConfigController {
  private readonly lifetime = new AbortController()
  private readonly task: Promise<void>
  private state: RemoteConfigSnapshot = Object.freeze({
    source: 'default', configuration: undefined, features: DEFAULT_FEATURES, lastSuccessAt: undefined,
  })
  private readonly listeners = new Set<(snapshot: RemoteConfigSnapshot) => void>()
  private persisted: Configuration | undefined
  private cacheFailure: 'read' | 'write' | 'close' | undefined
  private loggerFailed = false

  /**
   * Start cache loading and background retrieval without blocking the caller.
   * @param config Validated deployment settings.
   * @param cache Controller-owned persistence adapter, closed during shutdown.
   * @param logger External diagnostic sink; a thrown error cannot stop retrieval.
   * @param request Request implementation; omitted to use the bounded HTTP client.
   */
  constructor(
    private readonly config: Config,
    private readonly cache: ConfigCache,
    private readonly logger: ConfigLogger,
    private readonly request: RequestConfiguration = requestConfiguration,
  ) {
    this.task = this.run().catch((error: unknown) => {
      // Unexpected controller failures terminate this optional task, not the application.
      void error
      this.log({ level: 'warn', event: 'stopped' })
    })
  }

  /**
   * Read the immutable snapshot without disk or network I/O.
   * @returns Current effective configuration and retrieval metadata.
   */
  get(): RemoteConfigSnapshot { return this.state }

  /**
   * Observe the current snapshot and subsequent effective configuration changes.
   * @param listener Receives the current snapshot immediately while the controller is active.
   * @returns A disposer for this registration.
   */
  subscribe(listener: (snapshot: RemoteConfigSnapshot) => void | Promise<void>): () => void {
    const reportFailure = () => { this.log({ level: 'warn', event: 'subscriber-failed' }) }
    const notify = (snapshot: RemoteConfigSnapshot) => {
      try { void Promise.resolve(listener(snapshot)).catch(reportFailure) }
      catch (error) {
        // A subscriber failure must not interrupt retrieval or other subscribers.
        void error
        reportFailure()
      }
    }
    if (!this.lifetime.signal.aborted) {
      this.listeners.add(notify)
      notify(this.state)
    }
    return () => { this.listeners.delete(notify) }
  }

  /**
   * Cancel and await owned work, then release storage.
   * @returns Resolves after teardown, including cache close failure reporting.
   */
  async stop(): Promise<void> {
    this.listeners.clear()
    this.lifetime.abort()
    await this.task
  }

  private log(record: Omit<ConfigLogRecord, 'time'>): void {
    try { this.logger.write({ time: Date.now(), ...record }) }
    catch (error) {
      // A broken diagnostic sink must not recursively report to itself.
      void error
      if (!this.loggerFailed) {
        this.loggerFailed = true
        process.emitWarning('Remote configuration logger failed; check the configured diagnostic sink.')
      }
    }
  }

  private reportCacheFailure(reason: 'read' | 'write' | 'close'): void {
    if (this.cacheFailure !== reason) this.log({ level: 'warn', event: 'cache-failed', reason })
    this.cacheFailure = reason
  }

  private publish(configuration: Configuration, source: 'cache' | 'remote', time: number): void {
    const changed = this.state.configuration === undefined || !isDeepStrictEqual(this.state.features, configuration.features)
    this.state = Object.freeze({ source, configuration, features: configuration.features, lastSuccessAt: time })
    if (changed) {
      for (const notify of [...this.listeners]) {
        if (this.listeners.has(notify)) notify(this.state)
      }
    }
  }

  private async run(): Promise<void> {
    const { signal } = this.lifetime
    const cancelled = () => signal.aborted
    try {
      try {
        // TODO: Before serving account-specific values, scope cache reuse and in-flight responses to the requesting identity.
        const saved = await this.cache.load()
        if (saved?.endpoint === this.config.endpoint && !cancelled()) {
          this.persisted = saved.configuration
          this.publish(saved.configuration, 'cache', saved.fetchedAt)
        }
      } catch (error) {
        // Invalid/unreadable caches do not authorize replacing their data during loading.
        void error
        this.reportCacheFailure('read')
      }
      if (cancelled()) return
      this.log({ level: 'info', event: 'loaded', source: this.state.source === 'cache' ? 'cache' : 'default',
        ...(this.state.configuration ? { revision: this.state.configuration.revision } : {}) })
      let failures = 0
      let lastFailure: string | undefined
      while (!cancelled()) {
        const started = Date.now()
        const result = await this.request(this.config, signal)
        if (cancelled() || result.kind === 'cancelled') return
        let interval: number
        if (result.kind === 'success') {
          const changed = !isDeepStrictEqual(this.state.configuration, result.configuration)
          const fetchedAt = Date.now()
          this.publish(result.configuration, 'remote', fetchedAt)
          if (changed || failures > 0) this.log({ level: 'info', event: failures > 0 ? 'recovered' : 'updated',
            revision: result.configuration.revision, failures, durationMs: Date.now() - started })
          failures = 0
          lastFailure = undefined
          if (!isDeepStrictEqual(this.persisted, result.configuration)) {
            try {
              await this.cache.save({ endpoint: this.config.endpoint, fetchedAt, configuration: result.configuration })
              this.persisted = result.configuration
              if (this.cacheFailure !== undefined) this.log({ level: 'info', event: 'cache-recovered' })
              this.cacheFailure = undefined
            } catch (error) {
              // A failed save may already have replaced the file.
              this.persisted = undefined
              void error
              this.reportCacheFailure('write')
            }
          }
          interval = this.config.refreshIntervalMs
        } else {
          // Config validation guarantees a nonempty list; the index is capped to its last item.
          // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
          interval = this.config.retryIntervalsMs[Math.min(failures, this.config.retryIntervalsMs.length - 1)]!
          failures++
        }
        const wait = Math.max(1, Math.round(interval * (1 + (Math.random() * 2 - 1) * this.config.jitterRatio)))
        if (result.kind === 'failure') {
          const identity = `${result.reason}:${result.status ?? ''}`
          if (identity !== lastFailure) this.log({ level: 'warn', event: 'request-failed', reason: result.reason,
            ...(result.status === undefined ? {} : { status: result.status }), failures,
            durationMs: Date.now() - started, nextRequestAt: Date.now() + wait })
          lastFailure = identity
        }
        try { await delay(wait, undefined, { signal, ref: false }) }
        catch (error) {
          if (!cancelled()) throw error
        }
      }
    } finally {
      try { await this.cache.close() }
      catch (error) {
        void error
        this.reportCacheFailure('close')
      }
    }
  }
}
