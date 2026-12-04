/** Module-owned diagnostic vocabulary and a replaceable host logger bridge. */
import type { Logger } from '@deepseek-ai/cordis'
import type { RequestFailure } from './request.ts'

/** Structured diagnostics never include full configurations, URLs, or raw errors. */
export interface ConfigLogRecord {
  readonly time: number
  readonly level: 'info' | 'warn' | 'debug'
  readonly event: 'loaded' | 'updated' | 'recovered' | 'request-failed' | 'cache-failed' | 'cache-recovered' | 'subscriber-failed' | 'stopped'
  readonly source?: 'default' | 'cache'
  readonly revision?: string
  readonly reason?: RequestFailure | 'read' | 'write' | 'close'
  readonly status?: number
  readonly failures?: number
  readonly durationMs?: number
  readonly nextRequestAt?: number
}

/** Replaceable synchronous sink; implementations own their output destination. */
export interface ConfigLogger {
  /**
   * Accept one module diagnostic. Exceptions are contained by the module.
   * @param record Sanitized diagnostic fields.
   */
  write(record: ConfigLogRecord): void
}

/**
 * Adapt the host logger without requiring a particular output or file backend.
 * @param logger External logger supplied by the plugin owner.
 * @returns A sink forwarding records at their declared levels.
 */
export function bridgeLogger(logger: Pick<Logger, 'info' | 'warn' | 'debug'>): ConfigLogger {
  return { write: (record) => { logger[record.level]('Remote configuration: %o', record) } }
}
