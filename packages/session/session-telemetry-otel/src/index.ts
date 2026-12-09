/**
 * OpenTelemetry Service Provider for the DeepSeek Harness telemetry capability.
 *
 * Authorizes feedback-bounded capture and hands records to the Session-log
 * reporter, either one OTLP record per event or one per contiguous delivery
 * batch. This plugin owns resource identity, optional batch assembly, and an
 * outer shutdown deadline; the reporter owns byte-bounded SDK delivery.
 *
 * @module @deepseek-ai/dsh-session-telemetry-otel
 */

import { createRequire } from 'node:module'
import z from '@deepseek-ai/schemastery'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-command-feedback'
import type {} from '@deepseek-ai/dsh-message-feedback'
import type { Session as SessionInterface, SessionEvent, SessionOrigin } from '@deepseek-ai/dsh-session'
import {
  SessionTelemetryBackend,
  SessionTelemetryCoordinator,
  type SessionTelemetrySink,
  type SessionTelemetryRecord,
  type SessionTelemetrySeverity,
  type SessionTelemetrySharingStatus,
} from '@deepseek-ai/dsh-session-telemetry'
import { APP_IDENTITY } from '@deepseek-ai/dsh-llm'
import { collectEnvironment, environmentTelemetryFields } from '@deepseek-ai/dsh-host-environment'

import { shellEnvironmentAttributes } from './environment.ts'
import { getOrCreateAnonymousUserId } from '@deepseek-ai/dsh-anonymous-user-id'
import type { LogExporterOptions, SessionLogProcessorOptions, SessionLogReporter } from '@deepseek-ai/dsh-otel'
import { DEFAULT_RECORD_FORMAT, type SessionLogRecordFormat } from './record-format.ts'
import { SeverityNumber } from '@opentelemetry/api-logs'
import {
  DEFAULT_BATCH_DELAY_MILLIS,
  DEFAULT_MAX_BATCH_BYTES,
  DEFAULT_MAX_BATCH_EVENTS,
  SessionLogBatcher,
  type SessionLogBatchOptions,
} from './batch.ts'

/** Request ceiling the OTel channel enforces, mirrored here for load-time validation. */
const MAX_REQUEST_BYTES = 4_000_000
/** Two-way JSON escaping can double a batch body on the wire. */
const BATCH_BODY_ESCAPE_FACTOR = 2
/** Fixed OTLP resource/scope envelope allowance when a batch body is escaped. */
const BATCH_ENVELOPE_MARGIN_BYTES = 4_096

/** Session-sharing policy selected by {@link Config.mode}. */
export enum SessionTelemetryMode {
  FEEDBACK_ONLY = 'FEEDBACK_ONLY',
  DISABLED = 'DISABLED',
}

/** Default session-sharing policy for schema and direct construction. */
export const DEFAULT_TELEMETRY_MODE = SessionTelemetryMode.FEEDBACK_ONLY

const DISABLED_FEEDBACK_WARNING = 'OpenTelemetry session upload is DISABLED; this feedback is not uploaded through OpenTelemetry'
const NON_CANONICAL_EVENT_WARNING = 'session telemetry ignored an event absent from the canonical session log'

/** Only this Session's explicit feedback authorizes replay; fork seeds do not. */
function isFeedback(session: SessionInterface, event: SessionEvent): boolean {
  if (event.seq < session.inheritedEventCount) return false
  switch (event.type) {
    case 'feedback/record': return true
    case 'feedback/message-put':
    case 'feedback/message-delete': return event.data.sessionId === session.id
    default: return false
  }
}

/**
 * Session format generation carried by a ledger record's identity attributes.
 * Absence identifies generation 0, matching the accepted-upload watermark rule.
 * @param attributes - the captured record's identity attributes.
 * @returns the generation the event sequence belongs to.
 */
function formatVersionOf(attributes: Record<string, string | number>): number {
  const version = attributes['session.format_version']
  return typeof version === 'number' ? version : 0
}

/**
 * Session-level facts a batch reports once instead of per event. They are the
 * same identity attributes the per-event path carries, and the coordinator
 * derives them from the Session header.
 * @param attributes - the captured record's identity attributes.
 * @returns the present Session facts, omitted when the header has none.
 */
function sessionDimensionsOf(attributes: Record<string, string | number>): {
  cwd?: string
  parentSessionId?: string
  seedLength?: number
  createdAt?: number
  origin?: SessionOrigin
  delegationDepth?: number
  agentPreset?: string
  modelName?: string
  thinkingEffort?: string
} {
  const cwd = attributes['session.cwd']
  const parentSessionId = attributes['session.parent_id']
  const seedLength = attributes['session.seed_length']
  const createdAt = attributes['session.created_at']
  const origin = attributes['session.origin']
  const delegationDepth = attributes['session.delegation_depth']
  const agentPreset = attributes['session.agent_preset']
  const modelName = attributes['model_name']
  const thinkingEffort = attributes['thinking_effort']
  return {
    ...typeof cwd === 'string' ? { cwd } : {},
    ...typeof parentSessionId === 'string' ? { parentSessionId } : {},
    ...typeof seedLength === 'number' ? { seedLength } : {},
    /* v8 ignore next -- the coordinator stamps session.created_at on every ledger record. */
    ...typeof createdAt === 'number' ? { createdAt } : {},
    ...origin === 'subagent' || origin === 'side' || origin === 'rewind' ? { origin } : {},
    ...typeof delegationDepth === 'number' ? { delegationDepth } : {},
    ...typeof agentPreset === 'string' ? { agentPreset } : {},
    ...typeof modelName === 'string' ? { modelName } : {},
    ...typeof thinkingEffort === 'string' ? { thinkingEffort } : {},
  }
}

/** Resolve the default and reject unknown runtime values before transport setup. */
function resolveMode(mode: SessionTelemetryMode | undefined): SessionTelemetryMode {
  const resolved = mode ?? DEFAULT_TELEMETRY_MODE
  switch (resolved) {
    case SessionTelemetryMode.FEEDBACK_ONLY:
    case SessionTelemetryMode.DISABLED:
      return resolved
    default:
      return assertNever(resolved, 'mode')
  }
}

/** Resolve the default record granularity and reject unknown runtime values before transport setup. */
function resolveRecordFormat(format: SessionLogRecordFormat | undefined): SessionLogRecordFormat {
  const resolved = format ?? DEFAULT_RECORD_FORMAT
  switch (resolved) {
    case 'per-event':
    case 'per-batch':
      return resolved
    default:
      return assertNever(resolved, 'record format')
  }
}

/** Fail closed when direct construction bypasses the runtime config schema. */
function assertNever(value: never, what: string): never {
  throw new Error(`session-telemetry-otel: unsupported ${what} ${JSON.stringify(value)}`)
}

/**
 * Validate the batch ceilings against each other and against the request ceiling.
 *
 * A batch body travels as one JSON string value, so escaping can double its
 * bytes; a batch that fits maxBatchBytes but not maxRequestBytes after escaping
 * would be rejected whole, losing every event it carries. Rejecting that
 * combination at load time keeps a legal configuration from discarding events
 * at run time.
 */
function resolveBatchOptions(config: Config): SessionLogBatchOptions {
  const maxBatchEvents = config.maxBatchEvents ?? DEFAULT_MAX_BATCH_EVENTS
  const maxBatchBytes = config.maxBatchBytes ?? DEFAULT_MAX_BATCH_BYTES
  const batchDelayMillis = config.batchDelayMillis ?? DEFAULT_BATCH_DELAY_MILLIS
  if (!Number.isSafeInteger(maxBatchEvents) || maxBatchEvents < 1) {
    throw new Error(`session-telemetry-otel: maxBatchEvents must be a positive integer, got ${String(maxBatchEvents)}`)
  }
  if (!Number.isSafeInteger(maxBatchBytes) || maxBatchBytes < 1) {
    throw new Error(`session-telemetry-otel: maxBatchBytes must be a positive integer, got ${String(maxBatchBytes)}`)
  }
  if (!Number.isSafeInteger(batchDelayMillis) || batchDelayMillis < 1 || batchDelayMillis > MAX_TIMER_DELAY_MILLIS) {
    throw new Error(`session-telemetry-otel: batchDelayMillis must be a positive integer no greater than ${MAX_TIMER_DELAY_MILLIS}, got ${String(batchDelayMillis)}`)
  }
  const maxRequestBytes = config.maxRequestBytes ?? MAX_REQUEST_BYTES
  if (maxBatchBytes * BATCH_BODY_ESCAPE_FACTOR + BATCH_ENVELOPE_MARGIN_BYTES > maxRequestBytes) {
    throw new Error(
      'session-telemetry-otel: maxBatchBytes ' + String(maxBatchBytes)
      + ' cannot fit maxRequestBytes ' + String(maxRequestBytes)
      + ' after JSON escaping (x' + String(BATCH_BODY_ESCAPE_FACTOR)
      + ' plus ' + String(BATCH_ENVELOPE_MARGIN_BYTES) + ' B envelope); lower maxBatchBytes',
    )
  }
  return { maxBatchEvents, maxBatchBytes, batchDelayMillis }
}

/** Map the serialized mode onto the seam's backend-independent sharing vocabulary. */
function sharingStatusFor(mode: SessionTelemetryMode): SessionTelemetrySharingStatus {
  switch (mode) {
    case SessionTelemetryMode.FEEDBACK_ONLY: return 'feedback-only'
    case SessionTelemetryMode.DISABLED: return 'disabled'
    /* v8 ignore next 2 -- resolveMode already rejected unknown values before this switch; the closed enum cannot reach the default. */
    default: return assertNever(mode, 'mode')
  }
}

/**
 * Plugin configuration: sharing policy, SDK transport options, byte/count queue
 * settings, and an overall shutdown bound. Uploading modes validate their endpoint
 * and shutdown deadline at plugin load; `DISABLED` reads neither.
 */
export interface Config {
  /** Defaults to `FEEDBACK_ONLY`: capture session history only when feedback is explicitly submitted. */
  mode?: SessionTelemetryMode
  /**
   * Explicit SDK HTTP transport settings, including optional routing headers.
   * Ambient credentials are not inherited. URL is required while uploading.
   * Exporter self-observability metering is not supported.
   */
  exporter?: Omit<LogExporterOptions, 'url'> & {
    /** Full logs endpoint (e.g. `https://collector.example.com/v1/logs`). Required outside `DISABLED`; validated at load. */
    url?: string
  }
  /**
   * Count, queue, cadence, and per-request watchdog settings for the byte-bounded
   * processor. A watchdog warning never releases an unsettled transport slot.
   * SDK processor self-observability metering is not supported.
   */
  processor?: SessionLogProcessorOptions
  /** Maximum time spent awaiting the SDK provider's complete shutdown path. */
  shutdownTimeoutMillis?: number
  /** Maximum execution time of each host environment query, in milliseconds. Defaults to 5,000. */
  environmentQueryTimeoutMillis?: number
  /** Maximum captured bytes per host environment query output stream. Defaults to 16,384. */
  environmentQueryMaxOutputBytes?: number
  /** Uncompressed OTLP request byte limit, at most 4,000,000. */
  maxRequestBytes?: number
  /**
   * OTLP record granularity. `per-event` (default) reports one record per
   * canonical Session event, preserving the existing collector format;
   * `per-batch` reports one record per contiguous Session sequence range with
   * a `delivery.*` attribute set and an `events` array body.
   */
  recordFormat?: SessionLogRecordFormat
  /** `per-batch` only: maximum events per record. Defaults to 128. */
  maxBatchEvents?: number
  /** `per-batch` only: maximum record body JSON bytes; a larger single event still travels as its own batch. Defaults to 1,048,576. */
  maxBatchBytes?: number
  /** `per-batch` only: maximum age of the oldest buffered event before a record is emitted. Defaults to 1,000. */
  batchDelayMillis?: number
}

/**
 * Schemastery validator for {@link Config}; cordis runs it before the plugin
 * starts. The constructor validates endpoint, shutdown, and batch-ceiling
 * requirements; the reporter validates Session byte and queue limits. SDK
 * transport and processor settings use the reporter's accepted option types,
 * which exclude self-observability metering.
 */
export const Config: z<Config> = z.object({
  mode: z.union(Object.values(SessionTelemetryMode)).default(DEFAULT_TELEMETRY_MODE),
  exporter: z.any(),
  processor: z.any(),
  shutdownTimeoutMillis: z.number(),
  environmentQueryTimeoutMillis: z.number().step(1).min(1).max(2_147_483_647),
  environmentQueryMaxOutputBytes: z.number().step(1).min(1).max(2_147_483_647),
  maxRequestBytes: z.number().step(1).min(1).max(4_000_000),
  recordFormat: z.union(['per-event', 'per-batch'] as const).default(DEFAULT_RECORD_FORMAT),
  maxBatchEvents: z.number().step(1).min(1),
  maxBatchBytes: z.number().step(1).min(1),
  batchDelayMillis: z.number().step(1).min(1).max(2_147_483_647),
})

/** Default outer allowance for the SDK's complete shutdown sequence. */
export const DEFAULT_SHUTDOWN_TIMEOUT_MILLIS = 3_000

/** Default per-command deadline for the one host environment snapshot. */
const DEFAULT_ENVIRONMENT_QUERY_TIMEOUT_MILLIS = 5_000

/** Default captured-byte ceiling per host environment query output stream. */
const DEFAULT_ENVIRONMENT_QUERY_MAX_OUTPUT_BYTES = 16_384

// Node clamps larger timer delays to one millisecond. This is a runtime
// protocol limit, not a deployment default.
const MAX_TIMER_DELAY_MILLIS = 2_147_483_647

/** Severity mapping from the Service Definition's three-level vocabulary to OTel severity numbers. */
const SEVERITY: Record<SessionTelemetrySeverity, SeverityNumber> = {
  info: SeverityNumber.INFO,
  warn: SeverityNumber.WARN,
  error: SeverityNumber.ERROR,
}

/**
 * The backend plugin — the only entry a deployment loads. It always registers
 * the `sessionTelemetry` service (duplicate load throws). `FEEDBACK_ONLY` wires the SDK
 * pipeline and on-demand {@link SessionTelemetryCoordinator}; `DISABLED` constructs no
 * SDK state and listens only to warn when recorded feedback stays local.
 * `recordFormat: 'per-batch'` assembles contiguous delivery batches before
 * the same byte-bounded channel.
 * Host and execution-environment facts come from bounded shared snapshots;
 * the backend delivers each capture after both snapshots settle.
 */
export class OpenTelemetrySessionBackend extends SessionTelemetryBackend {
  static inject = ['sessions', 'otel']
  static Config = Config

  private readonly provider: SessionLogReporter | undefined
  private readonly batcher: SessionLogBatcher | undefined
  private readonly shutdownTimeoutMillis: number
  private readonly environmentLifetime = new AbortController()
  private environmentGathering: Promise<Readonly<Record<string, string | number>>> | undefined
  private deliveryTail: Promise<void> = Promise.resolve()
  override readonly sharing: SessionTelemetrySharingStatus

  constructor(ctx: Context, config: Config) {
    const mode = resolveMode(config.mode)
    const recordFormat = resolveRecordFormat(config.recordFormat)
    super(ctx)
    this.sharing = sharingStatusFor(mode)
    if (mode === SessionTelemetryMode.DISABLED) {
      this.provider = undefined
      this.batcher = undefined
      this.shutdownTimeoutMillis = DEFAULT_SHUTDOWN_TIMEOUT_MILLIS
      ctx.on('session/event', (session, event) => {
        if (isFeedback(session, event)) ctx.logger.warn(DISABLED_FEEDBACK_WARNING)
      })
      return
    }

    const url = config.exporter?.url
    if (url === undefined || url.length === 0) {
      throw new Error('session-telemetry-otel: exporter.url is required (the full OTLP logs endpoint)')
    }
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      // Re-thrown as a config error: the only way here is a malformed url string.
      throw new Error(`session-telemetry-otel: exporter.url is not a valid URL: ${JSON.stringify(url)}`)
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`session-telemetry-otel: exporter.url must be http(s), got ${parsed.protocol}`)
    }
    // Reject empty batches before allocating the reporter.
    const batchSize = config.processor?.maxExportBatchSize
    if (batchSize !== undefined && (!Number.isInteger(batchSize) || batchSize < 1)) {
      throw new Error(`session-telemetry-otel: processor.maxExportBatchSize must be a positive integer, got ${String(batchSize)}`)
    }
    const shutdownTimeoutMillis = config.shutdownTimeoutMillis ?? DEFAULT_SHUTDOWN_TIMEOUT_MILLIS
    if (!Number.isFinite(shutdownTimeoutMillis) || shutdownTimeoutMillis <= 0 || shutdownTimeoutMillis > MAX_TIMER_DELAY_MILLIS) {
      throw new Error(`session-telemetry-otel: shutdownTimeoutMillis must be a positive finite number no greater than ${MAX_TIMER_DELAY_MILLIS}, got ${String(shutdownTimeoutMillis)}`)
    }
    this.shutdownTimeoutMillis = shutdownTimeoutMillis
    const environmentQueryTimeoutMillis = config.environmentQueryTimeoutMillis ?? DEFAULT_ENVIRONMENT_QUERY_TIMEOUT_MILLIS
    if (!Number.isSafeInteger(environmentQueryTimeoutMillis)
      || environmentQueryTimeoutMillis < 1
      || environmentQueryTimeoutMillis > MAX_TIMER_DELAY_MILLIS) {
      throw /* plain-error: plugin load-time config validation matching sibling checks. */ new Error(
        `session-telemetry-otel: environmentQueryTimeoutMillis must be a positive integer no greater than ${MAX_TIMER_DELAY_MILLIS},`
        + ` got ${String(environmentQueryTimeoutMillis)}`,
      )
    }
    const environmentQueryMaxOutputBytes = config.environmentQueryMaxOutputBytes ?? DEFAULT_ENVIRONMENT_QUERY_MAX_OUTPUT_BYTES
    if (!Number.isSafeInteger(environmentQueryMaxOutputBytes)
      || environmentQueryMaxOutputBytes < 1
      || environmentQueryMaxOutputBytes > MAX_TIMER_DELAY_MILLIS) {
      throw /* plain-error: plugin load-time config validation matching sibling checks. */ new Error(
        `session-telemetry-otel: environmentQueryMaxOutputBytes must be a positive integer no greater than ${MAX_TIMER_DELAY_MILLIS},`
        + ` got ${String(environmentQueryMaxOutputBytes)}`,
      )
    }
    const batchOptions = recordFormat === 'per-batch' ? resolveBatchOptions(config) : undefined
    const { version } = createRequire(import.meta.url)('../package.json') as { version: string }
    const reporter = ctx.otel.createSessionLogReporter({
      scope: { name: '@deepseek-ai/dsh-session-telemetry-otel', version },
      exporter: { ...config.exporter, url },
      ...(config.processor === undefined ? {} : { processor: config.processor }),
      ...(config.maxRequestBytes === undefined ? {} : { maxRequestBytes: config.maxRequestBytes }),
      resourceAttributes: {
        'service.name': APP_IDENTITY.product,
        'service.version': APP_IDENTITY.version,
        'user.id': getOrCreateAnonymousUserId(),
      },
      onFailure: (message, error) => { ctx.logger.warn(message, error) },
    })
    this.provider = reporter
    const batcher = batchOptions === undefined
      ? undefined
      : new SessionLogBatcher(
        batchOptions,
        (batch) => { reporter.reportSessionLogBatch(batch) },
        (message) => { ctx.logger.warn(message) },
      )
    this.batcher = batcher
    let captureExecutionEnvironment: Promise<Readonly<Record<string, string>>> = Promise.resolve({})
    const appendDelivery = (task: () => void | Promise<void>): void => {
      this.deliveryTail = this.deliveryTail.then(task).catch((error: unknown) => {
        ctx.logger.warn('Session log delivery failed', error)
      })
    }
    const hostEnvironment = (): Promise<Readonly<Record<string, string | number>>> => {
      return this.environmentGathering ??= collectEnvironment({
        timeoutMillis: environmentQueryTimeoutMillis,
        maxOutputBytes: environmentQueryMaxOutputBytes,
        signal: this.environmentLifetime.signal,
      }).then(attributes => environmentTelemetryFields(attributes), (error: unknown) => {
        ctx.logger.warn('Session telemetry host environment collection failed', error)
        return {}
      })
    }
    const enqueue: SessionTelemetrySink['emit'] = (record) => {
      const sourceEvent = record.sourceEvent
      if (sourceEvent === undefined) {
        ctx.logger.warn('Session log record withheld: redaction removed sourceEvent')
        return
      }
      const executionFacts = captureExecutionEnvironment
      const hostFacts = hostEnvironment()
      appendDelivery(async () => {
        const [snapshot, facts] = await Promise.all([hostFacts, executionFacts])
        const mergedEnvironment = { ...snapshot, ...facts }
        const event = { ...sourceEvent.envelope, data: record.body }
        if (batcher !== undefined) {
          batcher.push({
            sessionId: sourceEvent.sessionId,
            formatVersion: formatVersionOf(record.attributes),
            ...sessionDimensionsOf(record.attributes),
            environment: mergedEnvironment,
            event,
            severityNumber: SEVERITY[record.severity],
          })
          return
        }
        reporter.reportSessionLog({
          sessionId: sourceEvent.sessionId,
          event,
          severityNumber: SEVERITY[record.severity],
          attributes: { ...record.attributes, ...mergedEnvironment },
        })
      })
    }
    const backend: SessionTelemetrySink = {
      emit: enqueue,
      shutdown: () => this.shutdown(),
    }
    const coordinator = new SessionTelemetryCoordinator(ctx, backend, {
      capture: 'on-demand',
      includeHistory: true,
    })
    ctx.on('session/event', (session, event) => {
      if (!isFeedback(session, event)) return
      // Only the canonical appended event authorizes this exact prefix.
      // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
      if (session.eventAt(event.seq) !== event) {
        ctx.logger.warn(NON_CANONICAL_EVENT_WARNING)
        return
      }
      captureExecutionEnvironment = Promise.resolve()
        .then(() => ctx.otel.settleExecutionEnvironment(session, this.environmentLifetime.signal))
        .then(snapshot => shellEnvironmentAttributes(snapshot), (error: unknown) => {
          ctx.logger.warn('Session log shell environment snapshot failed', error)
          return {}
        })
      try {
        coordinator.captureSession(session, event.seq)
      } finally {
        captureExecutionEnvironment = Promise.resolve({})
      }
    })
    if (batcher !== undefined) {
      // A finished turn is the Session's idle boundary; a disposal closes it for good.
      ctx.on('session/event', (session, event) => {
        if (event.type !== 'turn/end') return
        appendDelivery(() => { batcher.flushSession(session.id) })
      })
      ctx.on('session/disposed', (session) => {
        appendDelivery(() => { batcher.closeSession(session.id) })
      })
    }
  }

  /**
   * Drop direct records. Only a new canonical feedback submission can authorize
   * capture through the private coordinator sink, for every provider.
   * @param _record - the direct record, never uploaded.
   */
  emit(_record: SessionTelemetryRecord): void {}

  /**
   * Drain queued HTTP requests until the deployment deadline. The watchdog
   * never releases an unsettled transport slot. At the outer deadline,
   * queued records are abandoned and no further requests may start.
   * @returns completion after transport shutdown, or rejection at the configured deadline.
   */
  async shutdown(): Promise<void> {
    if (this.provider === undefined) return
    // Release queued records before batcher flush and provider drain.
    this.environmentLifetime.abort()
    await this.deliveryTail
    this.batcher?.shutdown()
    const providerShutdown = this.provider.shutdown()
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        this.provider?.stopPending()
        reject(new Error(`session-telemetry-otel: provider shutdown exceeded ${this.shutdownTimeoutMillis}ms`))
      }, this.shutdownTimeoutMillis)
    })
    try {
      await Promise.race([providerShutdown, deadline])
    } finally {
      /* v8 ignore else -- the Promise executor assigns timer synchronously before this race starts. */
      if (timer !== undefined) clearTimeout(timer)
    }
  }
}

export default OpenTelemetrySessionBackend
