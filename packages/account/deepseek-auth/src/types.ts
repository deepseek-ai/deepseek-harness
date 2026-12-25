/**
 * Types of DeepSeek request authentication. Host-only: an authorization carries a secret, so none of these values
 * crosses a Remote boundary or enters a log.
 * @module @deepseek-ai/dsh-deepseek-auth/types
 */
import type {} from '@deepseek-ai/cordis'
import type { CredentialRef } from '@deepseek-ai/dsh-credentials'

/** A way to authenticate a DeepSeek API request: the API key, or the account sign-in. */
export type DeepSeekAuthKind = 'api-key' | 'account'

/** Which credential pays for an operation: one kind only, or `auto`, which follows the conversation's model route. */
export type DeepSeekAuthBilling = 'auto' | DeepSeekAuthKind

/** Request header an API key is sent in: `authorization` as `Bearer <key>`, `x-api-key` as the bare key. */
export type DeepSeekApiKeyHeader = 'authorization' | 'x-api-key'

/** The deployment the credential of one kind belongs to and, for the API key, where the key is read. */
export interface DeepSeekAuthConnection {
  /** Base URL of the deployment; the credential is sent only to destinations under its origin. */
  readonly baseURL: string
  /** API key only: the credential reference the key is read under; `DEEPSEEK_API_KEY` when omitted. */
  readonly reference?: CredentialRef
  /**
   * API key only: the settings namespace or package name prefixed to the diagnostic of an unusable key; the
   * request's `consumer` when omitted.
   */
  readonly owner?: string
}

/**
 * A named deployment a registered source serves besides the model API deployment. The source that registers a name
 * supplies its origin and decides which credential goes there.
 */
export type DeepSeekAuthDeployment = 'harness'

/**
 * Where one request goes. `path` alone is appended to the origin of the chosen kind's model API deployment. `url` is
 * one absolute URL, which a kind serves only when the URL is under the origin of that deployment and embeds no
 * credentials. `deployment` with `path` names a deployment a registered source declared; a kind without a source
 * serving that name is no candidate.
 */
export type DeepSeekAuthDestination =
  | { readonly path: string }
  | { readonly url: string }
  | { readonly deployment: DeepSeekAuthDeployment; readonly path: string }

/** Identity of the UI a request is made for. A source that sends client identity derives its headers from it. */
export interface DeepSeekAuthClient {
  /** Version of the UI. */
  readonly version: string
  /** Active UI language, such as `zh-CN` or `en-US`. */
  readonly locale: string
  /** Offset from UTC in seconds, positive east of Greenwich. */
  readonly timezoneOffsetSeconds: number
}

/** One DeepSeek API request that needs authentication. */
export interface DeepSeekAuthRequest {
  /** Name of the requesting plugin, prefixed to the diagnostic of an unusable key whose connection names no owner. */
  readonly consumer: string
  /** Kinds the destination API accepts; a kind outside this list is never a candidate. */
  readonly accepts: readonly DeepSeekAuthKind[]
  /** Which credential pays; `auto` when omitted. */
  readonly billing?: DeepSeekAuthBilling
  /** Provider route of the model request this operation serves; only `auto` billing reads it. */
  readonly route?: string | undefined
  /** Where the request goes. */
  readonly destination: DeepSeekAuthDestination
  /**
   * The caller's own connection of a kind, used in place of the connected or default one: the configuration
   * generation a model route captured for one request, or a consumer's own endpoint and key.
   */
  readonly connections?: Readonly<Partial<Record<DeepSeekAuthKind, DeepSeekAuthConnection>>>
  /** Headers an API key is sent in; `authorization` when omitted. The account sign-in chooses its own header. */
  readonly apiKeyHeaders?: readonly DeepSeekApiKeyHeader[]
  /** The UI the request is made for, passed to the source; omitted for a request no UI started. An API key ignores it. */
  readonly client?: DeepSeekAuthClient
}

/** The credential of one kind released for one request, ready to send. */
export interface DeepSeekAuthorization {
  /** Kind of the credential. */
  readonly kind: DeepSeekAuthKind
  /** Absolute URL the request is sent to. */
  readonly endpoint: string
  /** Request headers ready to send, including any account client identity. */
  readonly headers: Readonly<Record<string, string>>
  /** Credential-only headers for cache scopes. When omitted, {@link headers} already contains only credentials. */
  readonly credentialHeaders?: Readonly<Record<string, string>> | undefined
  /** API key only: the reference the key was read under, for diagnostics that tell the user where to configure it. */
  readonly reference?: CredentialRef
  /**
   * Invalidate this exact credential after the destination rejected it with HTTP 401, so no later request resends
   * it. Absent for kinds without invalidation. The owner contains storage failures: the caller reports the
   * destination's rejection, never a failure of this call.
   * @returns settlement after the invalidation attempt.
   */
  reject?(): Promise<void>
  /**
   * Aborts when the owner withdraws the credential while requests may carry it, as an account sign-out does. A
   * consumer ends each request it authenticated with this authorization and reports that end as its own failure,
   * not as the caller's cancellation. Absent for kinds that are never withdrawn.
   */
  readonly revoked?: AbortSignal
}

/** One credential a source is asked to release. */
export interface DeepSeekAuthRelease {
  /** Absolute URL the request is sent to. */
  readonly endpoint: string
  /** The named deployment the consumer asked for; absent for a destination under the model API deployment. */
  readonly deployment?: DeepSeekAuthDeployment
  /** The UI the request is made for, when the consumer named one. */
  readonly client?: DeepSeekAuthClient
}

/** The credential a source released for one endpoint, as the request carries it. */
export interface DeepSeekAuthCredential {
  /** Request headers ready to send, including the credential and any client identity. */
  readonly headers: Readonly<Record<string, string>>
  /** Credential-only headers for cache scopes. When omitted, {@link headers} already contains only credentials. */
  readonly credentialHeaders?: Readonly<Record<string, string>> | undefined
  /**
   * Invalidate this exact credential after the destination rejected it, unless a newer one replaced it. The source
   * contains its own storage failures: the caller reports the destination's rejection, never a failure of this call.
   * @returns settlement after the invalidation attempt.
   */
  reject(): Promise<void>
  /** Aborts when the source withdraws the credential while requests may carry it. */
  readonly revoked: AbortSignal
}

/**
 * A credential provider registered with `ctx.deepseekAuth`. The source decides which endpoints receive its
 * credential and which headers carry it; the service passes on the endpoint a consumer's request resolved to.
 */
export interface DeepSeekAuthSource {
  /** The kind of credential this source provides; a consumer selects it through `accepts`. */
  readonly kind: DeepSeekAuthKind
  /**
   * Origins of the named deployments this source serves; a consumer selects one through `destination.deployment`.
   * The model API deployment is not listed: a model route plugin connects it.
   */
  readonly deployments: Readonly<Partial<Record<DeepSeekAuthDeployment, string>>>
  /**
   * Release the credential for one endpoint. Store failures reject.
   * @param release - the endpoint the request is sent to, the named deployment it was asked under, and the UI.
   * @returns the credential, or `undefined` when none is stored or the source does not serve the endpoint.
   */
  resolve(release: DeepSeekAuthRelease): Promise<DeepSeekAuthCredential | undefined>
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * A credential source was registered with `ctx.deepseekAuth`, or its registration was disposed. Payload-free:
     * consumers re-read `ctx.deepseekAuth.candidates()`. It does not report a credential being stored or removed;
     * the credential store's own events report that.
     * @mode emit
     */
    'deepseek-auth/sources-changed'(): void
  }
}

/** One kind a request can authenticate with, in the order the billing chose. Nothing is read until asked. */
export interface DeepSeekAuthCandidate {
  /** Kind of the credential. */
  readonly kind: DeepSeekAuthKind
  /** Absolute URL a request authenticated with this kind is sent to. */
  readonly endpoint: string
  /** API key only: the reference the key is read under. */
  readonly reference?: CredentialRef
  /**
   * Whether {@link resolve} would release a credential, checked without validating it or contacting the
   * destination. Store failures reject.
   * @returns whether a credential of this kind is configured for the endpoint.
   */
  configured(): Promise<boolean>
  /**
   * Release the credential, or `undefined` when none is configured. Store failures and an unusable key reject.
   * @param signal - cancellation for the lookup.
   * @returns the authorization, or `undefined`.
   */
  resolve(signal?: AbortSignal): Promise<DeepSeekAuthorization | undefined>
}

/** A kind the billing chose whose connection does not resolve; an operation that reaches it stops there. */
export interface DeepSeekAuthUnresolved {
  /** Kind of the credential. */
  readonly kind: DeepSeekAuthKind
  /**
   * What did not resolve: the `connection` a model route plugin connected or the caller supplied, or the `deployment`
   * the launch environment names for the account sign-in without a connected account route.
   */
  readonly unresolved: 'connection' | 'deployment'
  /** The failure. */
  readonly error: unknown
}
