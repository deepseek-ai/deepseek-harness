/** Auto mode records and the client-visible projection shared by the Host plugin and the Web client. */
import type { MessageId, ToolCallId } from '@deepseek-ai/dsh-llm/types'
import type { SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'

/** Severity of one call's effects, independent of whether it was allowed. */
export type AutoReviewRisk = 'low' | 'medium' | 'high'

/**
 * Whether one call matches the user's command and goal: explicitly requested,
 * implied by the user's requests, forbidden by the user or relevant
 * instructions, or `null` when not mentioned or out of scope.
 */
export type AutoReviewUserApproval = 'direct' | 'indirect' | 'forbidden' | null

/** The reviewer's per-call decision. */
export type AutoReviewOutcome = 'allow' | 'deny'

/** One tool call of the reviewed response; the record's call list keeps the response order. */
export interface AutoReviewCallRef {
  readonly callId: ToolCallId
  readonly name: string
}

/** One call's verdict. */
export interface AutoReviewCallVerdict extends AutoReviewCallRef {
  readonly risk: AutoReviewRisk
  readonly userApproval: AutoReviewUserApproval
  readonly rationale?: string | undefined
  readonly outcome: AutoReviewOutcome
}

/** The model route that produced a verdict. */
export interface AutoReviewRoute {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string | undefined
}

/** A technical failure that prevented a verdict. */
export interface AutoReviewFailure {
  /** Failure code, such as an LLM failure code or `INVALID_VERDICT`. */
  readonly code: string
  /** User-facing cause, in English. */
  readonly message: string
}

/** The user's answer to the failure prompt, or `unavailable` when nobody could answer. */
export type AutoReviewUserDecision = 'allowed' | 'rejected' | 'cancelled' | 'unavailable'

/**
 * One durable Auto mode fact about a model response, keyed by its assistant
 * message id. `reviewed` carries a valid verdict, `exempt` marks a response
 * whose calls were all safe, `failed` a technical failure, and `user-decision`
 * the user's answer to the failure prompt that followed a `failed` record.
 */
export type AutoReviewRecord =
  | {
    readonly kind: 'reviewed'
    readonly message: MessageId
    readonly calls: readonly AutoReviewCallVerdict[]
    readonly route: AutoReviewRoute
    /** Model requests needed for a valid verdict: 1, or 2 after an invalid first answer. */
    readonly attempts: number
  }
  | { readonly kind: 'exempt'; readonly message: MessageId; readonly calls: readonly AutoReviewCallRef[] }
  | {
    readonly kind: 'failed'
    readonly message: MessageId
    readonly calls: readonly AutoReviewCallRef[]
    readonly failure: AutoReviewFailure
    /** Whether a person could be asked; `false` under the `never` approval policy. */
    readonly attended: boolean
  }
  | { readonly kind: 'user-decision'; readonly message: MessageId; readonly decision: AutoReviewUserDecision }

/** One reviewed, exempt, or failed response in the Session, in log order. */
export interface AutoReviewResponseView {
  /** Sequence of the record that settled this response. */
  readonly seq: SessionSeq
  /** Commit time of that record, in Unix epoch milliseconds. */
  readonly time: number
  readonly message: MessageId
  readonly kind: 'reviewed' | 'exempt' | 'failed'
  /** Verdicts for `reviewed`; plain references otherwise. */
  readonly calls: readonly (AutoReviewCallRef | AutoReviewCallVerdict)[]
  readonly route?: AutoReviewRoute | undefined
  readonly attempts?: number | undefined
  readonly failure?: AutoReviewFailure | undefined
  readonly attended?: boolean | undefined
  /** The user's answer to a failure prompt, once recorded. */
  readonly userDecision?: AutoReviewUserDecision | undefined
}

/** Client view of every Auto mode fact in the open Session. */
export interface AutoReviewView {
  readonly responses: readonly AutoReviewResponseView[]
}

/**
 * One durable auto-review compaction summary chained onto the previous compaction.
 * `compactionId` identifies the main compaction whose shadowed span was summarized;
 * `prevCompactionId` links to the preceding compaction (or `null` for the first).
 * When the compacted span held no trusted user or parent messages, `summary`
 * carries forward the previous summary (or `''`) with `attempts: 0` and no `route`.
 */
export interface AutoReviewCompactionRecord {
  readonly compactionId: string
  readonly prevCompactionId: string | null
  readonly summary: string
  readonly route?: AutoReviewRoute | undefined
  /** Model requests needed for the summary: 0 when carried forward without a model call, otherwise 1 or 2. */
  readonly attempts: number
}

/**
 * Durable context-fallback marker emitted when a review request exceeds the
 * review model's context window: tool results before this event are purged from
 * future review requests, while later steps add their own tool results.
 */
export interface AutoReviewContextFallbackRecord {
  readonly route: AutoReviewRoute
}

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** One Auto mode fact about a model response; never model-visible. */
    'plugin:auto-review/review': AutoReviewRecord
    /** One durable Auto mode compaction summary of trusted user instructions; never model-visible. */
    'plugin:auto-review/compaction': AutoReviewCompactionRecord
    /** Context-overflow tool-result clearing marker for future Auto mode reviews; never model-visible. */
    'plugin:auto-review/context-fallback': AutoReviewContextFallbackRecord
  }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** Auto mode facts of the open Session, for tool-card badges. */
    autoReview: SessionProjectionSummaryExcluded<AutoReviewView>
  }
}
