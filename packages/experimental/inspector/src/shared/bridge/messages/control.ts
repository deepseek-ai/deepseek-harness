/** Host-to-Worker lifecycle messages and Worker readiness results. */

/** Fully resolved Worker configuration. */
export interface InspectorWorkerConfig {
  readonly host: '127.0.0.1'
  /** First port to bind; zero delegates selection to the operating system. */
  readonly startPort: number
  readonly targetId: string
  readonly clientToken: string
  readonly clientOrigins: readonly string[]
  readonly maxSourceFrameBytes: number
  readonly maxSourceRecordsPerFrame: number
  readonly maxRetainedRequests: number
  readonly maxJournalBytes: number
  readonly clientRuntimeTimeoutMs: number
  readonly maxClientSourceBytes: number
  readonly maxCordisNodes: number
  readonly maxDisconnectedCordisTrees: number
  /** Host main-thread stall profiling limits at startup; `null` starts with stall profiling off. */
  readonly stall: InspectorStallConfig | null
}

/** Stall profiling limits shared by the Host heartbeat and the Worker profiler. */
export interface InspectorStallConfig {
  /** Heartbeat gap, in milliseconds, that counts as a stall. */
  readonly thresholdMs: number
  /** Host heartbeat and Worker polling interval in milliseconds; smaller than `thresholdMs`. */
  readonly heartbeatIntervalMs: number
  /** V8 sampling interval in microseconds; applied when a profiler starts and fixed while it runs. */
  readonly samplingIntervalUs: number
  /** Stall-free profile length, in milliseconds, after which the profile is discarded and restarted. */
  readonly windowMs: number
  /** Stall length, in milliseconds, at which the profile is captured while the stall continues. */
  readonly maxCaptureMs: number
  /** Captured stall profiles retained for DevTools connections. */
  readonly maxProfiles: number
}

/** Structured-clone payload used to start the Inspector Worker. */
export interface InspectorWorkerBoot<Port> {
  readonly config: InspectorWorkerConfig
  readonly hostSourcePort: Port
  /** One `BigInt64Array` slot the Host main thread updates with `process.hrtime.bigint()` while stall profiling is on. */
  readonly stallHeartbeat: SharedArrayBuffer
}

/** Host request to stop accepting traffic and close every Worker-owned resource. */
export interface InspectorWorkerShutdown {
  readonly type: 'shutdown'
}

/** Host request to replace the stall profiling limits of the running Worker. */
export interface InspectorWorkerConfigureStalls {
  readonly type: 'configure-stalls'
  /** Complete limits for the running or next profiler; `null` stops stall profiling. */
  readonly stall: InspectorStallConfig | null
}

/** Every control message sent from Host to Worker after boot. */
export type InspectorHostControl = InspectorWorkerShutdown | InspectorWorkerConfigureStalls

/** Worker endpoint readiness. */
export interface InspectorWorkerReady {
  readonly type: 'ready'
  readonly host: string
  readonly port: number
  readonly targetId: string
}

/** Worker startup or runtime failure. */
export interface InspectorWorkerFailure {
  readonly type: 'failure'
  readonly message: string
}

/** Worker completed graceful shutdown. */
export interface InspectorWorkerStopped {
  readonly type: 'stopped'
}

/** Every control message sent from Worker to Host. */
export type InspectorWorkerControl = InspectorWorkerReady | InspectorWorkerFailure | InspectorWorkerStopped

/** Browser bootstrap injected by the Host plugin. */
export interface InspectorClientBootstrap {
  readonly endpoint: string
  readonly protocol: string
  readonly maxQueuedRecords: number
  readonly maxQueuedBytes: number
  readonly maxRecordsPerFrame: number
  readonly maxFrameBytes: number
  readonly reconnectBaseMs: number
  readonly reconnectMaxMs: number
  readonly queryTimeoutMs: number
  readonly maxRuntimeObjectsPerSession: number
  readonly maxRuntimePropertiesPerResult: number
  readonly maxClientSourceBytes: number
  readonly maxCordisNodes: number
}
