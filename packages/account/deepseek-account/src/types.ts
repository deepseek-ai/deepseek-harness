/** Client-supplied request identity and client-safe account state; credentials never cross this projection. */
import type {} from '@deepseek-ai/cordis'
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/** Identity of the requesting UI for one account operation; the Host derives Platform request headers from it. */
export interface AccountClientMetadata {
  readonly version: string
  /** Active UI language; only its primary subtag selects the Platform wire locale. */
  readonly locale: string
  /** Offset from UTC in seconds, positive east of Greenwich. */
  readonly timezoneOffsetSeconds: number
}

/** Identity of one local login attempt, unrelated to the platform request ID. */
export type SignInAttemptId = Branded<'SignInAttemptId'>
/**
 * Safe failure codes rendered through the caller's locale dictionary.
 * `no-response`: fetch returned no Response; `network`: HTTP or account-detail retrieval failure.
 * `protocol`: invalid response or authorization data; `expired`: authorization expired;
 * `storage`: local credential access or commit failed.
 */
export type SignInErrorCode = 'no-response' | 'network' | 'protocol' | 'expired' | 'storage'
/** Latest login attempt, including terminal outcomes until the next attempt. */
export interface SignInAttemptView {
  readonly id: SignInAttemptId
  readonly phase: 'initializing' | 'waiting-browser' | 'exchanging' | 'committing' | 'succeeded' | 'cancelled' | 'expired' | 'failed'
  readonly authorizeUrl?: string
  readonly expiresAt?: number
  readonly errorCode?: SignInErrorCode
}
/** Browser destinations derived from the Host's platform configuration; never carry tokens. */
export interface AccountLinks {
  readonly usageUrl: string
  readonly topUpUrl: string
}
/** Stored-account presence is not a claim that the server has validated its token. */
export interface AccountView {
  readonly status: 'signed-out' | 'credential-stored'
  readonly links: AccountLinks
  readonly attempt: SignInAttemptView | null
}

/** Ordered account stream item; every item carries the latest safe state. */
export interface AccountUpdate {
  /** Initial state and progress use snapshot; credential writes and removal use credentials-changed. */
  readonly type: 'snapshot' | 'credentials-changed'
  readonly state: AccountView
}

/** Platform account identifier supplied by the current-user endpoint. */
export type AccountUserId = Branded<'AccountUserId'>
/** Display identity; contacts retain Platform masking. */
export interface AccountProfile {
  readonly id: AccountUserId | null
  readonly name: string | null
  readonly contact: string | null
  /** Profile image URL supplied by Platform, absent when no picture is configured. */
  readonly avatarUrl?: string | null
}
/** Platform recharge or bonus wallet balance; decimal strings retain server precision. */
export interface AccountWallet {
  readonly currency: 'CNY' | 'USD'
  readonly balance: string
}
/** Independent query outcomes allow profile and balance failures to render separately. */
export interface AccountDetails {
  readonly profile: { readonly status: 'ready'; readonly value: AccountProfile } | { readonly status: 'failed' }
  readonly balance: { readonly status: 'ready'; readonly value: readonly AccountWallet[]; readonly bonusWallets: readonly AccountWallet[] } | { readonly status: 'failed' }
}

/** Opaque string notification identity; stable across devices, sign-ins, and languages. */
export type AccountNotificationId = Branded<'AccountNotificationId'>
/** Presentation, any non-dismiss action click, or explicit dismissal; independent of backend consumption. */
export type AccountNotificationEvent = 'displayed' | 'cta_clicked' | 'dismissed'
/** Client action supported by the account notification presentation. */
export interface AccountNotificationAction {
  readonly label: string
  readonly style: 'primary' | 'secondary'
  readonly target: { readonly type: 'app_route'; readonly name: 'account' } | { readonly type: 'dismiss' }
}
/** One account notification with server-localized plain text and actions. */
export interface AccountNotification {
  readonly id: AccountNotificationId
  readonly createdAt: string
  /** Display deadline; null means the notification never expires. */
  readonly displayUntil: string | null
  readonly title: string
  readonly body: string
  readonly actions: readonly AccountNotificationAction[]
  /** Optional business data, retained independently of the localized copy. */
  readonly data?: JsonValue
}
/** Unconsumed notifications in server order, without account-profile data. */
export interface AccountNotificationBatch {
  /** Positive delay in seconds before querying again, within the browser timer range. */
  readonly nextPollAfterSeconds: number
  readonly notifications: readonly AccountNotification[]
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /** Server rejection removed the current account credential; this notification is not replayed.
     * @mode emit
     */
    'deepseek-account/session-expired'(): void
    /** An account model request requires the user to sign in.
     * @mode emit
     */
    'deepseek-account/model-sign-in-required'(): void
  }
}

/**
 * The account credential released for one request destination, as the request
 * carries it. Host-only: it holds the token and never crosses the Remote.
 */
export interface AccountRequestCredential {
  /** Request headers ready to send, including the account token and any client identity. */
  readonly headers: Readonly<Record<string, string>>
  /** Credential-only headers for cache scopes. When omitted, {@link headers} already contains only credentials. */
  readonly credentialHeaders?: Readonly<Record<string, string>> | undefined
  /**
   * Remove the stored token after the destination rejected it, unless a newer
   * sign-in replaced it. The removal runs on the account service mounted when
   * this is called, so a reload between the request and the rejection does
   * not keep the token; without a mounted service the token stays for the
   * next one to reject. Storage failures are contained: the caller reports
   * the destination's rejection, and the next rejection retries the removal.
   * @returns settlement after the removal attempt.
   */
  reject(): Promise<void>
  /**
   * Aborts when the account signs out of the sign-in this token belongs to, by the user or after a rejection, once
   * `deepseek-account/signed-out` listeners have run. A consumer ends the request that carries the token. It stays
   * unaborted when the account service that released it has been unloaded, because no sign-out reaches it then.
   */
  readonly revoked: AbortSignal
}

/**
 * What the server answered to a chat-history export request: `created` started a new export task, `exists` refused
 * because an earlier task is still running or its result is recent, and `no-chat-user` means the account has never
 * used DeepSeek chat.
 */
export type ChatHistoryExportRequestOutcome = 'created' | 'exists' | 'no-chat-user'

/** The account's latest chat-history export task on the server. */
export type ChatHistoryExport =
  /** The account has never used DeepSeek chat. */
  | { readonly status: 'no-chat-user' }
  /** No export was ever requested. */
  | { readonly status: 'none' }
  /** The latest export's result is past its retention. */
  | { readonly status: 'expired' }
  /** The latest export waits for a worker, is being written, or failed. */
  | { readonly status: 'queued' | 'running' | 'failed' }
  | {
    readonly status: 'finished'
    /** Signed link to the export ZIP; fetching it needs no credential. HTTPS, or loopback HTTP under `allowLoopbackHttp`. */
    readonly downloadUrl: string
    /** When the server finished the export, in Unix milliseconds. */
    readonly exportedAt: number
  }

/**
 * Chat-history export requests of one sign-in. Host-only. Both requests use the grant stored when the access was
 * opened and answer null once that grant is replaced or removed, without sending a request.
 */
export interface ChatHistoryExportAccess {
  /**
   * Ask the server to start a chat-history export.
   * @param signal - caller cancellation.
   * @returns what the server answered, or null if signed out or the grant changed.
   */
  request(signal: AbortSignal): Promise<ChatHistoryExportRequestOutcome | null>
  /**
   * Read the account's latest chat-history export task.
   * @param signal - caller cancellation.
   * @returns the task, or null if signed out or the grant changed.
   */
  read(signal: AbortSignal): Promise<ChatHistoryExport | null>
}

/** Host-only credentials for an embedded Platform document; never expose through account RPC. */
export interface PlatformSession {
  readonly origin: string
  readonly token: string
  /** Stable issuer account ID from the last successful profile read; null requires disposable browser storage. */
  readonly userId: AccountUserId | null
  /** Optional dist query value selecting the embedded frontend deployment. */
  readonly embeddedPageDist?: string
  /** Host-only deployment request headers; the consuming client adds its own dynamic identity, and neither reaches renderer bootstrap. */
  readonly requestHeaders?: Readonly<Record<string, string>>
}
