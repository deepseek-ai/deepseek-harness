/** Client-supplied request identity and client-safe account state; credentials never cross this projection. */
import type {} from '@deepseek-ai/cordis'
import type { Branded } from '@deepseek-ai/dsh-brand'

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
 * A domain whose business APIs the account sign-in authenticates. The account service holds the origin of each
 * domain and the headers its requests carry; the paths, requests, and answers belong to the package that calls them.
 */
export type AccountBizApiDomain = 'harness'

/**
 * What the account service releases for one business API request. Host-only: `headers` holds the token and never
 * crosses the Remote. The caller sends the request and reads the answer itself.
 */
export interface AccountBizApiAuthorization {
  /** Absolute URL the request is sent to. */
  readonly endpoint: string
  /** Request headers ready to send: the deployment headers, the identity of the requesting UI, and the token. */
  readonly headers: Readonly<Record<string, string>>
  /**
   * Remove the stored token after the destination rejected it, unless a newer sign-in replaced it. The removal runs
   * on the account service mounted when this is called. Storage failures are contained: the caller reports the
   * destination's rejection, and the next rejection retries the removal.
   * @returns settlement after the removal attempt.
   */
  reject(): Promise<void>
  /**
   * Aborts when the stored grant is removed or replaced. The caller ends the request that carries the token and
   * discards an answer that arrives afterwards, which would belong to another sign-in.
   */
  readonly revoked: AbortSignal
}

/**
 * What one response in the envelope `{ code, data: { biz_code, biz_data } }` says. It describes only the APIs that
 * answer with this envelope; the caller of an API with another response format reads that response itself.
 * `rejected` means the destination refused the sign-in the request carried; otherwise the business code and data are
 * returned unvalidated, because their meaning belongs to the API that answered.
 */
export type AccountApiResponse =
  | { readonly rejected: true }
  | {
    readonly rejected: false
    /** `biz_code` of the answer; zero and the API's documented non-zero codes are all outcomes. */
    readonly bizCode: number
    /** `biz_data` of the answer. */
    readonly bizData: unknown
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
