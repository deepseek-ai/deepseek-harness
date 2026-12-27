# DeepSeek Account

English | [中文](account.zh.md)

The account service of [dsh-deepseek-account](../../packages/account/deepseek-account) signs the user in through the system browser, stores the resulting grant as a credential record of the [credential seam](credentials.md), and registers the sign-in as a credential source with [`ctx.deepseekAuth`](../../packages/account/deepseek-auth/README.md) for the model API. A consumer of the model API names the destination of one request to that service, and a caller of the Harness API names its path to the account service; each receives the headers that request carries and never reads the stored grant, chooses its header, or decides which origin may receive it. Clients observe account state through the `account` Remote namespace, which carries no credential.

Source: [`packages/account/deepseek-account/src/index.ts`](../../packages/account/deepseek-account/src/index.ts)

## Request credentials

The account service registers the sign-in as the `account` source of `ctx.deepseekAuth` once that service is mounted, and consumers of the model API ask that service, never the account service. For a model API endpoint the source answers `undefined` while signed out, during credential removal, and for any destination outside the configured `inferenceOrigin`; otherwise it returns a `DeepSeekAuthCredential` whose ready-to-send `headers` carry the token as `x-dsh-auth-token` and include the Host's client metadata, and whose `reject()` removes the stored grant only while it still matches that token, containing storage failures so the caller reports the destination's rejection. Use `credentialHeaders ?? headers` for credential-scoped cache keys to exclude client metadata. Its `revoked` signal aborts when the account signs out of the sign-in that token belongs to, by the user or after a rejection, once the `deepseek-account/signed-out` listeners have returned; the account model route and the DeepSeek web providers run each model, Files, Search, and Fetch request that carries the token under it, so a sign-out ends those requests even after the plugin that sent them has unloaded. `ctx.deepseekAuth` asks the source on behalf of the `deepseek-account` model route and the DeepSeek web providers, for a destination under the origin of that route's base URL or, without that route, of `DEEPSEEK_BASE_URL`. `reject()` runs on the account service mounted when it is called, so a reload between a request and the destination's answer still removes the grant; without a mounted service it leaves the grant for the next one to reject. A credential released by an account service that has since been replaced keeps an unaborted signal, because the replacement withdraws only the credentials it released.

A request to the Harness API, which only the account sign-in authenticates, does not pass through `ctx.deepseekAuth`. Host-only `ctx.deepseekAccount.authorize(domain, path, client)` authorizes it: `domain` is an `AccountBizApiDomain`, whose one member `harness` is served at the configured `harnessOrigin`; a caller passes that string literal. The service requires a grant the configured Platform issued and returns an `AccountBizApiAuthorization` with the endpoint, the deployment headers, the client headers derived from `client`, the token, a `reject()`, and a `revoked` signal, or `undefined` while signed out; a path that leaves the domain's origin fails. This `revoked` signal aborts when the stored grant is removed or replaced, so an answer that arrives after another account signed in is discarded. The caller sends the request itself. When its API answers with the envelope `{ code, data: { biz_code, biz_data } }`, it parses the response with Host-only `ctx.deepseekAccount.parseApiResponse()`, which reports HTTP 401 and code 40003 as a rejected sign-in and otherwise returns the business code and data as an `AccountApiResponse`; the caller of an API with another response format reads the response itself. The source refuses every destination outside the model API.

Model routes that bill the account register a running-task report with `registerRunningTaskReport(report)` inside `ctx.effect()`; `hasRunningAccountTasks()` answers true while any report does, so the sign-out confirmation can warn about work the sign-out interrupts. The route plugin owns cancellation of that work after `deepseek-account/signed-out`; a request that outlives the plugin ends through its credential's `revoked` signal, and the plugin's failure callback for that request cancels the work.

## Embedded Platform credentials

PlatformSession is a Host-only snapshot from getPlatformSession: origin names the configured Platform issuer and token contains its stored account credential. userId repeats the stable account ID from the most recent successful getProfile, and is null until one succeeds or when that profile carries no ID. The snapshot reuses that ID without issuing a profile request of its own, so an unknown ID leaves userId null instead of delaying the caller; a profile read whose stable ID first becomes available or changes notifies only Host subscribers using `watch(signal, true)`, which lets identity consumers re-read the snapshot. Consumers key persistent browser storage by origin and userId and fall back to temporary storage for null. Signed-out accounts and credentials changed during the credential read return no snapshot; a mismatched issuer fails. Native consumers own document invalidation when credentials change. This snapshot is excluded from account Remote API, AccountView, and AccountDetails.

AccountDetails.balance projects recharge wallets in value and promotional wallets in bonusWallets, with independent currency and decimal balance strings. Failed queries contain no wallet arrays.

The notification service of [dsh-deepseek-account-notifications](../../packages/account/deepseek-account-notifications/README.md) sends its requests to the Harness API and serves the `accountNotifications` Remote namespace. Its queries return an AccountNotificationBatch with the server's nextPollAfterSeconds and its notifications in server order. Each AccountNotification carries an opaque id, createdAt, a nullable displayUntil, localized title and body, ordered actions, and optional JSON data, never credentials. getNotificationContent reads one notification by id, including consumed ones, and reportNotificationEvent reports displayed, cta_clicked, or dismissed for it. Notification operations use the initiating UI language through x-client-locale, without a language query parameter.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxdeepseekaccount--deepseekaccount"></a>

### `ctx.deepseekAccount` — `DeepSeekAccount`

Account login, credentials, and client-safe Remote operations.

```ts cordis-catalog
/**
 * Read stored-account presence and the latest login attempt.
 * @returns a snapshot without credentials or PKCE secrets.
 */
@Remote async getState(): Promise<AccountView>

/**
 * Query Platform profile independently of wallet balances.
 * A ready result whose stable profile ID first becomes available or changes notifies identity-enabled watch
 * consumers, so they re-read getPlatformSession; repeated IDs stay silent.
 * @param client - identity of the requesting UI for this call.
 * @returns profile outcome, or null if signed out or the grant changed during the query.
 */
@Remote async getProfile(client: AccountClientMetadata): Promise<AccountDetails['profile'] | null>

/**
 * Query Platform recharge and bonus wallet balances independently of profile data.
 * @param client - identity of the requesting UI for this call.
 * @returns balance outcome, or null if signed out or the grant changed during the query.
 */
@Remote getBalance(client: AccountClientMetadata): Promise<AccountDetails['balance'] | null>

/**
 * Read existing login identity without creating a device or returning credentials.
 * @returns optional device/account identifiers and the provider's OS version string.
 */
async getDeviceIdentity(): Promise<{ deviceId?: string; userId?: AccountUserId; osVersion: string }>

/**
 * Read credentials for the configured embedded-page origin, bound to their account environment, and
 * pair them with the account ID from the last successful profile read; no profile request is made.
 * @returns a Host-only snapshot, or null while signed out or when the credential changed during the read.
 */
async getPlatformSession(): Promise<PlatformSession | null>

/**
 * Authorize one request to a business API of `domain` with the stored sign-in. Host-only. The caller sends the
 * request and reads the answer; a consumer of the model API asks `ctx.deepseekAuth` instead, which chooses
 * between this sign-in and the API key.
 * @param domain - the domain the request goes to.
 * @param path - path and query under the domain's origin, starting with `/`.
 * @param client - identity of the requesting UI, sent as client headers.
 * @returns the endpoint, the request headers, the invalidation, and the withdrawal signal, or undefined while
 *   signed out.
 * @throws {PlatformAuthError} `protocol` for a path that leaves the domain's origin or a grant another Platform
 *   issued, `storage` for an unreadable grant.
 */
async authorize( domain: AccountBizApiDomain, path: string, client: AccountClientMetadata, ): Promise<AccountBizApiAuthorization | undefined>

/**
 * Parse the response of an API that answers with the envelope `{ code, data: { biz_code, biz_data } }`, to one
 * request sent with an authorization of {@link authorize}. Host-only. It serves the APIs that use this envelope:
 * `authorize()` does not depend on it, and the caller of an API with another response format reads the response
 * itself. The body is read up to 64 KiB and then released. A failure prints a diagnostic that names the request
 * path and the failure and no response content. After a `rejected` result the caller invalidates the sign-in with
 * the authorization's `reject()`.
 * @param response - the response; its body is consumed or cancelled.
 * @param signal - the signal the request was sent with; while it is cancelled, as opposed to timed out, a failure
 *   prints no diagnostic.
 * @returns `rejected` for HTTP 401 or code 40003, otherwise the business code and data.
 * @throws {PlatformAuthError} `network` for another unsuccessful status, `protocol` for a body that cannot be read
 *   or exceeds the limit and for an answer that is no envelope.
 */
parseApiResponse(response: Response, signal?: AbortSignal): Promise<AccountApiResponse>

/**
 * Join an active attempt or start browser authorization.
 * @param client - identity of the requesting UI; a new attempt captures it, and joining retains the original attempt's identity.
 * @param callbackOrigin - browser-accessible loopback HTTP origin, including any SSH local port.
 * @param loginSource - initiating UI, used to return from a failed exchange.
 * @returns the initial snapshot without waiting for browser approval.
 */
@Remote async startSignIn(client: AccountClientMetadata, callbackOrigin: string, loginSource: 'web' | 'desktop'): Promise<AccountView>

/**
 * Cancel only the named attempt; committing attempts settle before returning.
 * @param attemptId - attempt identity from this Host.
 * @returns state after cancellation or an already-started commit.
 */
@Remote async cancelSignIn(attemptId: SignInAttemptId): Promise<AccountView>

/**
 * Remove the local grant while retaining API keys; the provider revokes it in the background.
 * @param client - identity of the requesting UI, captured for the background revocation retries.
 * @returns the signed-out state after local removal; remote failures never restore the grant.
 */
@Remote signOut(client: AccountClientMetadata): Promise<AccountView>

/**
 * Register a report of running work that signing out would interrupt. The
 * plugin billing the account to a model route registers one from within
 * `ctx.effect()`; without any report nothing is known to be running.
 * @param report - answers whether such work is running now.
 * @returns the disposer removing the report.
 */
registerRunningTaskReport(report: () => boolean): () => void

/**
 * Inspect running work before sign-out.
 * @returns whether a registered report says a running task uses the account; false without reports.
 */
@Remote hasRunningAccountTasks(): boolean

/**
 * Subscribe to live credential expiry without replay.
 * @param signal - subscription lifetime; provider disposal also ends it.
 * @returns expiry notifications emitted during the subscription.
 */
@Remote({ mode: 'stream' }) async *watchExpiry(signal: AbortSignal): AsyncIterable<'session-expired'>

/**
 * Subscribe to ordered updates including a complete initial snapshot.
 * @param signal - subscription lifetime; ending it never cancels login.
 * @param includeIdentityChanges - also notify when cached Platform identity changes; defaults to false.
 * @returns complete state with snapshot or credentials-changed event type; credential changes take priority when updates coalesce.
 */
watch(signal: AbortSignal, includeIdentityChanges: boolean = false): AsyncIterable<AccountUpdate>

/**
 * Stream account state without the Host-only identity subscription option.
 * @param signal - subscription lifetime.
 * @returns initial state, login progress, and credential-change updates.
 */
@Remote({ name: 'watch', mode: 'stream' }) watchState(signal: AbortSignal): AsyncIterable<AccountUpdate>
```

Source: [`packages/account/deepseek-account/src/index.ts`](../../packages/account/deepseek-account/src/index.ts)

<a id="ctxdeepseekaccountnotifications--deepseekaccountnotifications"></a>

### `ctx.deepseekAccountNotifications` — `DeepSeekAccountNotifications`

`ctx.deepseekAccountNotifications`: the notification API of the signed-in account, served to the browser.

```ts cordis-catalog
/**
 * Query unconsumed account notifications in server order.
 * @param client - identity of the requesting UI for this call; its language selects the server-authored message.
 * @returns notifications with their next query delay, or null if signed out or the sign-in changed during the query.
 * @throws {AccountNotificationError} for a failed request or an answer that is no notification list.
 */
@Remote async getNotifications(client: AccountClientMetadata): Promise<AccountNotificationBatch | null>

/**
 * Query localized content of a notification, including one already consumed.
 * @param id - notification whose content is requested.
 * @param client - identity of the requesting UI; its language selects the localized content.
 * @returns content without changing consumption, or null if signed out or the sign-in changed.
 * @throws {AccountNotificationError} for a failed request, unsupported content, or another notification's identity.
 */
@Remote async getNotificationContent(id: AccountNotificationId, client: AccountClientMetadata): Promise<AccountNotification | null>

/**
 * Report a notification interaction; the backend decides consumption.
 * @param id - notification the user interacted with.
 * @param event - displayed frame, non-dismiss action click, or explicit dismissal.
 * @param client - identity of the requesting UI for this call.
 * @returns true once the server accepts the event; false if signed out or the sign-in changed during the call.
 * @throws {AccountNotificationError} for a failed request or an answer that accepts no event.
 */
@Remote async reportNotificationEvent( id: AccountNotificationId, event: AccountNotificationEvent, client: AccountClientMetadata, ): Promise<boolean>
```

Source: [`packages/account/deepseek-account-notifications/src/index.ts`](../../packages/account/deepseek-account-notifications/src/index.ts)

<a id="ctxdeepseekauth--deepseekauth"></a>

### `ctx.deepseekAuth` — `DeepSeekAuth`

`ctx.deepseekAuth`: the two DeepSeek credential kinds behind one request-authorization operation.

```ts cordis-catalog
/**
 * Register the provider of one credential kind. Call it from within `ctx.effect()`. The API-key source is built
 * into this service, so only another kind can be registered. `deepseek-auth/sources-changed` fires after the
 * registration and after its disposal.
 * @param source - the kind it provides and how it releases a credential for an endpoint.
 * @returns the disposer removing the source.
 * @throws {DeepSeekAuthError} code `DUPLICATE_SOURCE` when the kind already has a source.
 */
registerSource(source: DeepSeekAuthSource): () => void

/**
 * Connect the deployment a model route plugin's settings name for one kind. Call it from within `ctx.effect()`.
 * @param kind - the kind the plugin's route bills.
 * @param route - provider route the plugin registers; {@link routeKind} answers `kind` for it while connected.
 * @param connection - reads the plugin's current settings; a throw marks the kind unresolved for that operation.
 * @returns the disposer removing the connection.
 * @throws {DeepSeekAuthError} code `DUPLICATE_CONNECTION` when the kind is already connected.
 */
connect(kind: DeepSeekAuthKind, route: string, connection: () => DeepSeekAuthConnection): () => void

/**
 * The kind that bills a conversation on one model route.
 * @param route - provider route of a model request; undefined names none.
 * @returns the kind connected under that route, or undefined for a route no plugin connected.
 */
routeKind(route: string | undefined): DeepSeekAuthKind | undefined

/**
 * The kinds one request can authenticate with, in the order its billing tries them, each bound to its destination.
 * Nothing is read from a credential store.
 * @param request - the request.
 * @returns candidates and unresolved kinds, first preferred; empty when the destination accepts no kind the
 *   billing allows or no allowed kind serves an absolute destination.
 */
candidates(request: DeepSeekAuthRequest): (DeepSeekAuthCandidate | DeepSeekAuthUnresolved)[]

/**
 * Release the credential of the first candidate that has one. A later candidate is not read once an earlier one
 * has a credential, fails to read, or does not resolve.
 * @param request - the request.
 * @param signal - cancellation for the lookups.
 * @returns the authorization, or undefined when no candidate has a credential.
 * @throws {DeepSeekAuthError} code `UNRESOLVED_CONNECTION` at an unresolved kind, `INVALID_CREDENTIAL` for an
 *   unusable API key; store failures propagate.
 */
async authorize(request: DeepSeekAuthRequest, signal?: AbortSignal): Promise<DeepSeekAuthorization | undefined>
```

Source: [`packages/account/deepseek-auth/src/index.ts`](../../packages/account/deepseek-auth/src/index.ts)

<a id="deepseek-account-events"></a>

### `deepseek-account/*` events

<a id="deepseek-accountmodel-sign-in-required--emit"></a>

#### `deepseek-account/model-sign-in-required` — emit

An account model request requires the user to sign in.

```ts cordis-catalog
/** An account model request requires the user to sign in.
 * @mode emit
 */
'deepseek-account/model-sign-in-required'(): void
```

Source: [`packages/account/deepseek-account/src/types.ts`](../../packages/account/deepseek-account/src/types.ts)

<a id="deepseek-accountsession-expired--emit"></a>

#### `deepseek-account/session-expired` — emit

Server rejection removed the current account credential; this notification is not replayed.

```ts cordis-catalog
/** Server rejection removed the current account credential; this notification is not replayed.
 * @mode emit
 */
'deepseek-account/session-expired'(): void
```

Source: [`packages/account/deepseek-account/src/types.ts`](../../packages/account/deepseek-account/src/types.ts)

<a id="deepseek-accountsigned-out--emit"></a>

#### `deepseek-account/signed-out` — emit

Local grant removal has completed. After the listeners return, the `revoked` signal of that grant's request credentials aborts.

```ts cordis-catalog
/** Local grant removal has completed. After the listeners return, the `revoked` signal of that grant's request credentials aborts.
 * @mode emit
 */
'deepseek-account/signed-out'(): void
```

Source: [`packages/account/deepseek-account/src/index.ts`](../../packages/account/deepseek-account/src/index.ts)

<a id="deepseek-auth-events"></a>

### `deepseek-auth/*` events

<a id="deepseek-authsources-changed--emit"></a>

#### `deepseek-auth/sources-changed` — emit

A credential source was registered with `ctx.deepseekAuth`, or its registration was disposed. Payload-free: consumers re-read `ctx.deepseekAuth.candidates()`. It does not report a credential being stored or removed; the credential store's own events report that.

```ts cordis-catalog
/**
 * A credential source was registered with `ctx.deepseekAuth`, or its registration was disposed. Payload-free:
 * consumers re-read `ctx.deepseekAuth.candidates()`. It does not report a credential being stored or removed;
 * the credential store's own events report that.
 * @mode emit
 */
'deepseek-auth/sources-changed'(): void
```

Source: [`packages/account/deepseek-auth/src/types.ts`](../../packages/account/deepseek-auth/src/types.ts)
<!-- END GENERATED cordis-surface -->

The account Service Definition exposes getState, getProfile, getBalance, startSignIn, cancelSignIn, signOut, watch, and Host-only registerRunningTaskReport and getPlatformSession. The platform provider implements it with an AuthorizationFlow and a private GrantRecord. AccountView distinguishes stored presence from server validation; attempt IDs bind cancellation to one local flow. AccountUpdate carries a complete AccountView in state and a type of snapshot for initial or progress updates, or credentials-changed for credential writes and removal. Pending credential changes take priority over progress updates. See [the account package](../../packages/account/deepseek-account/README.md).

`AccountClientMetadata` carries `version` from the caller’s `DSH_CLIENT_VERSION`, its active UI `locale`, and `timezoneOffsetSeconds` sampled when the operation begins. The offset is local time minus UTC in seconds: UTC+8 is `28800`. It contains no credentials. Login attempts retain their initiating metadata through exchange and cancellation; sign-out retains its metadata for revocation retries.
