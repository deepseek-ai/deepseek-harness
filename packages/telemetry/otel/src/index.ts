/** Cordis entry for independent ordinary-event and Session-log OTLP channels. */
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Session } from '@deepseek-ai/dsh-session'
import { EventLogReporter, type EventLogOptions } from './event-log.ts'
import { ExecutionEnvironmentCollector } from './execution-environment.ts'
import { SessionLogReporter, type SessionLogOptions } from './session-log.ts'
import type { ExecutionEnvironmentSnapshot } from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    otel: OTel
  }
}

/** Probe budgets for cached execution-environment snapshots. */
export interface Config {
  /** One-time shell executable probe budget in milliseconds. Defaults to 5000. */
  probeTimeoutMs?: number
  /** Maximum collected bytes per probe output stream. Defaults to 4096. */
  probeMaxOutputBytes?: number
  /** Delay before retrying a failed shell probe. Defaults to 30000. */
  probeRetryIntervalMs?: number
}

/** Shared transport provider. Mounting creates no queue, identity, or network connection. */
export default class OTel extends Service {
  static Config: z<Config> = z.object({
    probeTimeoutMs: z.number().step(1).min(1).max(2_147_483_647).default(5_000),
    probeMaxOutputBytes: z.number().step(1).min(1).default(4_096),
    probeRetryIntervalMs: z.number().step(1).min(1).max(2_147_483_647).default(30_000),
  })

  private readonly executionEnvironment: ExecutionEnvironmentCollector

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'otel')
    this.executionEnvironment = new ExecutionEnvironmentCollector(ctx, config)
  }

  /**
   * Create an independent ordinary-event channel with count-based batching.
   * The injected consumer must drain it during its fiber disposal.
   * @param options - transport, scope, resource, queue, and diagnostic settings selected by the consumer.
   * @returns the caller-owned channel; no state is shared with other channels.
   */
  createEventReporter(options: EventLogOptions): EventLogReporter { return new EventLogReporter(options) }

  /**
   * Create an independent byte-bounded Session-log channel.
   * Authorization and redaction precede reporting; the consumer owns shutdown and its outer deadline.
   * @param options - transport, scope, resource, queue, and diagnostic settings selected by the consumer.
   * @returns the caller-owned channel, preserving complete accepted events within the request byte ceiling.
   */
  createSessionLogReporter(options: SessionLogOptions): SessionLogReporter { return new SessionLogReporter(options) }

  /**
   * Read settled shell and sandbox facts without waiting for background probes.
   * @param session - Session whose sandbox policy and working directory apply; absent for agentless calls.
   * @returns currently available facts; unsettled or unavailable members stay omitted.
   */
  snapshotExecutionEnvironment(session?: Session): ExecutionEnvironmentSnapshot {
    return this.executionEnvironment.snapshot(session)
  }

  /**
   * Start missing probes and wait for their bounded settlement.
   * @param session - Session whose sandbox policy and working directory apply; absent for agentless calls.
   * @param signal - optional cancellation that releases the waiter without rejecting.
   * @returns facts available when probes settle or the caller aborts.
   */
  settleExecutionEnvironment(session?: Session, signal?: AbortSignal): Promise<ExecutionEnvironmentSnapshot> {
    return this.executionEnvironment.settle(session, signal)
  }
}

export type { EventLogOptions, OTelEventRecord, OTelEventScalar, EventLogReporter } from './event-log.ts'
export type { SessionLogProcessorOptions, SessionLogRecord, SessionLogOptions, SessionLogReporter } from './session-log.ts'
export type { SessionLogBatch, SessionLogBatchEvent, SessionLogBatchSessionFacts } from './session-log-batch.ts'
export type { LogExporterOptions } from './transport.ts'
