/** Browser-safe wire types of the DeepSeek chat export importer. */

import type {} from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Only the owner may import; every other principal is refused. */
    'deepseekChatImport/owner-only': {}
  }
}

/** Why an import stopped as a whole. */
export type DeepseekChatImportFailureReason =
  | 'too-large'
  | 'unreadable-archive'
  | 'missing-manifest'
  | 'missing-index'
  | 'unsupported-version'
  | 'no-conversations'
  | 'workspace-not-found'
  | 'busy'
  /** No DeepSeek account is signed in, or the sign-in ended during the import. */
  | 'signed-out'
  /** The signed-in account has never used DeepSeek chat. */
  | 'no-chat-account'
  /** A request to the DeepSeek account API failed. */
  | 'account-request-failed'
  /** The server could not write the export. */
  | 'export-failed'
  /** The server did not finish the export within the configured wait. */
  | 'export-timeout'
  /** The finished export could not be downloaded. */
  | 'download-failed'
  /** The Host could not store the archive in its staging directory. */
  | 'staging-failed'

/** One conversation that was not imported. */
export interface DeepseekChatImportSkip {
  /** Conversation id from the export index, or the entry name when the file could not be parsed. */
  conversationId: string
  /** Title from the conversation file when it was parsed, otherwise null. */
  title: string | null
  /** English diagnostic naming the defect. */
  reason: string
}

/** Summary of one completed import. */
export interface DeepseekChatImportResult {
  /** Workspace that received the imported Sessions. */
  workspaceId: string
  /** Canonical directory of that Workspace, the working directory of every imported Session. */
  workspacePath: string
  /** Imported Sessions, newest first by the export index. */
  sessionIds: string[]
  /** Conversations the export index lists. */
  conversationCount: number
  /** Conversations the index lists that no attempt reached. */
  omittedByLimit: number
  /** Chosen conversations that could not be imported. */
  skipped: DeepseekChatImportSkip[]
}

/** What the browser reads before it offers an import. */
export interface DeepseekChatImportLimits {
  /** Largest export archive, in bytes, one upload or account download may carry. */
  maxUploadBytes: number
  /** Most Sessions one import writes, choosing the conversations updated most recently. */
  maxSessions: number
  /** Whether the Host has the DeepSeek account service, which the account import asks for the export. */
  account: boolean
}

/** Final outcome of one import. */
export type DeepseekChatImportResponse =
  | {
    ok: true
    value: DeepseekChatImportResult
    /**
     * Account import only: when the server finished the export, in Unix milliseconds, present when the server
     * refused a new export and the import used the one it already had. Conversations changed after that time are
     * not in it.
     */
    reusedExportAt?: number
  }
  | { ok: false; error: { reason: DeepseekChatImportFailureReason; message: string } }

/**
 * One line of an import route's `application/x-ndjson` answer. The account route first reports the export and the
 * download; both routes then send progress lines while Sessions are written and exactly one outcome line. A response
 * that ends without an outcome line was interrupted.
 */
export type DeepseekChatImportLine =
  /** Account import: the export was requested, or the server is still writing it. */
  | { type: 'export'; state: 'requesting' | 'waiting' }
  | {
    type: 'download'
    /** Bytes of the export downloaded so far. */
    received: number
    /** Size the download declared, or null when it declared none. */
    total: number | null
  }
  | {
    type: 'progress'
    /** Sessions imported so far. */
    done: number
    /** Sessions the import tries to write: the configured limit or the number of valid conversations, whichever is smaller. */
    total: number
  }
  | { type: 'outcome'; outcome: DeepseekChatImportResponse }
