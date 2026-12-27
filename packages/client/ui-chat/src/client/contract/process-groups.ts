/** Business data for Chat process groups; source Nodes remain in the Chat store. */
import type { MessageImageSource } from '@deepseek-ai/dsh-client-ui-conversation/client'

/** An image a process group previews: one a tool returned, or one on the web that a result names. */
export type ProcessImage = Exclude<MessageImageSource, { readonly preview: unknown }>

/** Process-group category ranked by distinct calls; `context` names a group whose members are all Context. */
export type ProcessActivity = 'read' | 'readImage' | 'search' | 'write' | 'edit' | 'commands' | 'code'
  | 'webSearch' | 'webFetch' | 'subagents' | 'plan' | 'questions' | 'tools' | 'context'

/** Categories a live tool call can report. */
export type RunningProcessActivity = Exclude<ProcessActivity, 'context'>

/** Category ranking by distinct calls, or by member count for an all-Context group, and the current live task detail. */
export interface ProcessActivitySummary {
  readonly counts: readonly { readonly kind: ProcessActivity; readonly count: number }[]
  readonly running: RunningProcessActivity | undefined
  readonly runningDetail: string
  /** Present only while the selected live activity has not reached tool/call. */
  readonly preparing?: true
  /**
   * Images that settled `read_image` calls returned and that settled `web_search` results name, in call order;
   * absent when there are none.
   */
  readonly images?: readonly ProcessImage[]
}

/** Presentation facts for one group between independent replies or input. */
export interface ProcessGroupData {
  readonly turn: number
  readonly closed: boolean
  readonly summary: ProcessActivitySummary
}

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface ConversationGroupDataMap {
    chat: ProcessGroupData
  }
}
