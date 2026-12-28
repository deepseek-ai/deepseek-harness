/** Auto mode projection fixtures shared by the client specs. */
import type { MessageId, ToolCallId } from '@deepseek-ai/dsh-llm/types'
import type { SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { AutoReviewResponseView, AutoReviewView } from '../src/types.ts'

/** Build one projection response with branded ids. */
export function response(
  message: string,
  fields: Omit<AutoReviewResponseView, 'seq' | 'time' | 'message' | 'calls'> & {
    calls: readonly (Record<string, unknown> & { callId: string; name: string })[]
  },
  seq = 1,
): AutoReviewResponseView {
  return {
    ...fields,
    seq: seq as SessionSeq,
    time: seq * 1000,
    message: message as MessageId,
    calls: fields.calls.map(call => ({ ...call, callId: call.callId as ToolCallId })),
  }
}

/** A Session with one response per decision path. */
export const VIEW: AutoReviewView = {
  responses: [
    response('m1', {
      kind: 'reviewed',
      route: { provider: 'deepseek', model: 'reviewer' },
      attempts: 1,
      calls: [
        { callId: 'c1', name: 'bash', risk: 'high', userApproval: 'forbidden', rationale: 'deletes data', outcome: 'deny' },
        { callId: 'c2', name: 'write', risk: 'low', userApproval: 'direct', outcome: 'allow' },
      ],
    }, 1),
    response('m2', {
      kind: 'reviewed',
      calls: [{ callId: 'c3', name: 'bash', risk: 'medium', userApproval: null, outcome: 'allow' }],
    }, 2),
    response('m3', { kind: 'exempt', calls: [{ callId: 'c4', name: 'read' }] }, 3),
    response('m4', {
      kind: 'failed', attended: true, userDecision: 'allowed',
      failure: { code: 'RATE_LIMIT', message: 'rate limited' },
      calls: [{ callId: 'c5', name: 'bash' }],
    }, 4),
    response('m5', { kind: 'failed', attended: true, userDecision: 'rejected', calls: [{ callId: 'c6', name: 'bash' }] }, 5),
    response('m6', { kind: 'failed', attended: true, userDecision: 'cancelled', calls: [{ callId: 'c7', name: 'bash' }] }, 6),
    response('m7', { kind: 'failed', attended: true, userDecision: 'unavailable', calls: [{ callId: 'c8', name: 'bash' }] }, 7),
    response('m8', { kind: 'failed', attended: true, calls: [{ callId: 'c9', name: 'bash' }] }, 8),
    response('m9', { kind: 'failed', attended: false, calls: [{ callId: 'c10', name: 'bash' }] }, 9),
  ],
}

/** The calls of {@link VIEW}, in log order. */
export const CALL_IDS = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9', 'c10'] as const
