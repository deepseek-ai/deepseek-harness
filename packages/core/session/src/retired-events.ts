/** Historical Session events from removed plugins. Readers preserve the records without replaying the actions. */

import type { Branded } from '@deepseek-ai/dsh-brand'

/** Identifies one run in Session logs written by the retired workflow tool. */
type WorkflowRunId = Branded<'WorkflowRunId'>

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Recorded display name of a top-level run of the retired workflow tool.
     * @deprecated Retained for logs written before the workflow tool was removed.
     */
    'tool-workflow/run-start': { readonly runId: WorkflowRunId; readonly name: string }
    /**
     * A published child Session, identified within its workflow run by its sequence number.
     * @deprecated Retained for logs written before the workflow tool was removed.
     */
    'tool-workflow/agent-start': {
      readonly runId: WorkflowRunId
      readonly seq: number
      readonly label: string
      readonly phase?: string
      readonly childId: SessionId
    }
    /**
     * Recorded outcome for the child with the matching run id and member sequence number.
     * @deprecated Retained for logs written before the workflow tool was removed.
     */
    'tool-workflow/agent-end': {
      readonly runId: WorkflowRunId
      readonly seq: number
      readonly outcome: 'completed' | 'failed' | 'cancelled'
    }
    /**
     * Recorded stop reason after the workflow run and its children finished cleanup.
     * @deprecated Retained for logs written before the workflow tool was removed.
     */
    'tool-workflow/run-end': { readonly runId: WorkflowRunId; readonly stopReason: 'completed' | 'cancelled' | 'error' }
  }
}
