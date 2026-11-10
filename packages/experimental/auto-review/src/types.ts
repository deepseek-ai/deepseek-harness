/** Auto review records and the client-visible projection shared by the Host plugin and the Web client. */
import type { MessageId, ToolCallId } from '@deepseek-ai/dsh-llm/brand'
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

/** One tool call of the reviewed response; `index` is its 1-based position in the response. */
export interface AutoReviewCallRef {
  readonly callId: ToolCallId
  readonly index: number
  readonly name: string
}

/** One call's verdict line. */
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
 * One durable Auto review fact about a model response, keyed by its assistant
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

/** Client view of every Auto review fact in the open Session. */
export interface AutoReviewView {
  readonly responses: readonly AutoReviewResponseView[]
}

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** One Auto review fact about a model response; never model-visible. */
    'plugin:auto-review/review': AutoReviewRecord
  }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** Auto review facts of the open Session, for tool-card badges and the review panel. */
    autoReview: SessionProjectionSummaryExcluded<AutoReviewView>
  }
}
